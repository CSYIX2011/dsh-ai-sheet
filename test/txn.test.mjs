import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../tools.js';
import { configure, getStore } from '../lib/app.js';
import { SheetStore } from '../lib/store.js';
import { normalize } from '../lib/sheet.js';
import { disposeTransactions } from '../lib/txn.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, 'fixtures');

function fakeCtx() {
  const defs = [];
  const ctx = {
    tools: {
      register(definition) {
        defs.push(definition);
        return () => {};
      }
    },
    systemPrompt: {
      section() {
        return () => {};
      },
      context() {
        return () => {};
      }
    }
  };
  return { ctx, defs };
}

function byName(defs, name) {
  const found = defs.find((d) => d.name === name);
  assert.ok(found, 'missing tool ' + name);
  return found;
}

// 只覆盖工具 output.schema 用到的关键字
function assertValid(schema, value, where = '$') {
  if (!schema || typeof schema !== 'object') return;
  const type = schema.type;
  if (type === 'object') {
    assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), where + ' should be object');
    for (const key of schema.required || []) assert.ok(Object.hasOwn(value, key), `${where}.${key} is required`);
    for (const [key, child] of Object.entries(value)) {
      if (schema.properties && schema.properties[key]) assertValid(schema.properties[key], child, `${where}.${key}`);
      else if (schema.additionalProperties === false) assert.fail(`${where}.${key} is not allowed`);
    }
  } else if (type === 'array') {
    assert.ok(Array.isArray(value), where + ' should be array');
    value.forEach((item, i) => assertValid(schema.items, item, `${where}[${i}]`));
  } else if (type === 'integer') {
    assert.ok(Number.isInteger(value), where + ' should be integer');
  } else if (type === 'boolean') {
    assert.equal(typeof value, 'boolean', where + ' should be boolean');
  } else if (type === 'string') {
    assert.equal(typeof value, 'string', where + ' should be string');
  }
}

function setup(dir) {
  configure({ dataDir: dir });
  const { ctx, defs } = fakeCtx();
  const dispose = apply(ctx);
  const run = async (name, args) => {
    const tool = byName(defs, name);
    const value = await tool.execute(args, {});
    assertValid(tool.output.schema, value, name);
    return value;
  };
  return { run, dispose };
}

function cellsOf(sheetId, worksheetName) {
  const sheet = getStore().sheetById(sheetId);
  const norm = normalize(sheet.data, sheet.rows, sheet.cols);
  const ws = worksheetName
    ? norm.worksheets.find((w) => w.name === worksheetName)
    : norm.worksheets.find((w) => w.id === norm.activeWsId) || norm.worksheets[0];
  return { ws, cells: ws ? ws.cells : {} };
}

// 建一张带一个工作表的表，并设为当前打开
async function newSheet(run, name) {
  const created = await run('create_sheet', { name });
  const sheet = getStore().sheetById(created.sheet_id);
  const wsName = sheet.data.worksheets[0].name;
  await getStore().setActive(created.sheet_id, wsName);
  return { id: created.sheet_id, wsName };
}

test('原子批量：依赖操作一次生效，只增加一个版本号', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '批量');
    const before = getStore().sheetById(id).rev;
    const result = await run('apply_sheet_changes', {
      sheet_id: id,
      expect_rev: before,
      ops: [
        { op: 'create_worksheet', name: '汇总' },
        { op: 'set_cells', worksheet: '汇总', cells: [{ addr: 'A1', value: '标题' }] },
        { op: 'insert_rows', worksheet: '汇总', start_row: 2, count: 1 }
      ]
    });
    assert.equal(result.applied, 3);
    assert.equal(result.outcomes.length, 3);
    assert.equal(result.sheets[0].sheet_id, id);
    const sheet = getStore().sheetById(id);
    assert.equal(sheet.rev, before + 1);
    const { ws, cells } = cellsOf(id, '汇总');
    assert.ok(ws, '应存在工作表「汇总」');
    assert.equal(cells.A1, '标题');
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('原子批量：中途失败整批回滚，表格与版本号都不变', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '回滚');
    const before = getStore().sheetById(id).rev;

    const error = await run('apply_sheet_changes', {
      sheet_id: id,
      ops: [
        { op: 'set_cells', cells: [{ addr: 'A1', value: '不该留下' }] },
        { op: 'create_worksheet', name: '第二表' },
        { op: 'set_cells', worksheet: '不存在的表', cells: [{ addr: 'A1', value: 'x' }] }
      ]
    }).then(
      () => null,
      (e) => e
    );
    assert.ok(error, '整批应失败');
    assert.equal(error.code, 'TXN_FAILED');
    assert.match(error.message, /已回滚/);
    const sheet = getStore().sheetById(id);
    assert.equal(sheet.rev, before, '失败不应产生新版本');
    assert.equal(cellsOf(id).cells.A1, undefined, '第一个操作也不应留下');
    assert.equal(getStore().sheetById(id).data.worksheets.length, 1, '工作表也不应留下');
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('跨调用事务：读写暂存、提交后一次生效', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '事务');
    const before = getStore().sheetById(id).rev;

    const begin = await run('begin_sheet_transaction', { sheet_id: id });
    assert.match(begin.txn_id, /^txn_/);
    assert.equal(begin.rev, before);
    const txn = begin.txn_id;

    const written = await run('set_cells', {
      txn,
      sheet_id: id,
      cells: [{ addr: 'B2', value: '事务内' }]
    });
    assert.equal(written.pending, true);
    assert.equal(written.txn, txn);

    const read = await run('get_sheet_data', { txn, sheet_id: id, range: 'B2' });
    assert.equal(read.cells[0].value, '事务内', '事务内应能读到自己刚写入的内容');
    assert.equal(read.pending, true);

    // 提交前存储里没有这次写入
    assert.equal(cellsOf(id, written.worksheet).cells.B2, undefined);

    const commit = await run('commit_sheet_transaction', { txn });
    assert.equal(commit.committed, true);
    assert.equal(commit.sheets[0].rev, before + 1);
    assert.equal(cellsOf(id, written.worksheet).cells.B2, '事务内');
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('事务失败即作废：后续调用与提交都被拒绝，数据不落盘', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '作废');
    const before = getStore().sheetById(id).rev;
    const begin = await run('begin_sheet_transaction', { sheet_id: id });
    const txn = begin.txn_id;

    await run('set_cells', { txn, sheet_id: id, cells: [{ addr: 'C3', value: '第一步' }] });
    const failure = await run('set_cells', {
      txn,
      sheet_id: id,
      worksheet: '不存在的表',
      cells: [{ addr: 'A1', value: 'x' }]
    }).then(
      () => null,
      (e) => e
    );
    assert.ok(failure);
    assert.match(failure.message, /事务已作废/);

    const blocked = await run('set_cells', {
      txn,
      sheet_id: id,
      cells: [{ addr: 'C4', value: '第三步' }]
    }).then(
      () => null,
      (e) => e
    );
    assert.ok(blocked, '事务作废后继续写入必须失败');
    assert.match(blocked.message, /事务已作废/);

    const commitError = await run('commit_sheet_transaction', { txn }).then(
      () => null,
      (e) => e
    );
    assert.ok(commitError, '作废事务不允许提交');
    assert.equal(getStore().sheetById(id).rev, before);

    await run('rollback_sheet_transaction', { txn });
    assert.equal(getStore().sheetById(id).rev, before);
    assert.equal(cellsOf(id).cells.C3, undefined);
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('回滚丢弃全部暂存修改；回滚后不能再提交', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '放弃');
    const before = getStore().sheetById(id).rev;
    const begin = await run('begin_sheet_transaction', { sheet_id: id });
    const txn = begin.txn_id;
    await run('set_cells', { txn, sheet_id: id, cells: [{ addr: 'A1', value: '临时' }] });
    await run('rollback_sheet_transaction', { txn });

    assert.equal(getStore().sheetById(id).rev, before);
    assert.equal(cellsOf(id).cells.A1, undefined);
    const commitError = await run('commit_sheet_transaction', { txn }).then(
      () => null,
      (e) => e
    );
    assert.equal(commitError.code, 'TXN_NOT_FOUND');
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('提交时版本冲突：期间被网页/其他写入修改过则整体拒绝，状态不变', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '冲突');
    const before = getStore().sheetById(id).rev;
    const begin = await run('begin_sheet_transaction', { sheet_id: id });
    const txn = begin.txn_id;
    await run('set_cells', { txn, sheet_id: id, cells: [{ addr: 'A1', value: '事务写入' }] });

    // 模拟事务期间网页保存：同一个 store 上发生一次外部写入
    const sheet = getStore().sheetById(id);
    await getStore().replaceData(id, { data: sheet.data, rows: sheet.rows, cols: sheet.cols });

    const error = await run('commit_sheet_transaction', { txn }).then(
      () => null,
      (e) => e
    );
    assert.equal(error.code, 'REV_CONFLICT');
    const after = getStore().sheetById(id);
    assert.equal(after.rev, before + 1, '只保留外部那次写入的版本');
    assert.equal(cellsOf(id).cells.A1, undefined, '事务内容不应写入');
    await run('rollback_sheet_transaction', { txn }).catch(() => {});
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('expect_rev：版本不匹配的写入被拒绝且不落盘', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '版本');
    const rev = getStore().sheetById(id).rev;
    const sheet = getStore().sheetById(id);
    await getStore().replaceData(id, { data: sheet.data, rows: sheet.rows, cols: sheet.cols });
    const revAfter = getStore().sheetById(id).rev;

    const error = await run('set_cells', {
      sheet_id: id,
      expect_rev: rev,
      cells: [{ addr: 'D4', value: '不应写入' }]
    }).then(
      () => null,
      (e) => e
    );
    assert.equal(error.code, 'REV_CONFLICT');
    assert.equal(getStore().sheetById(id).rev, revAfter);
    assert.equal(cellsOf(id).cells.D4, undefined);
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('事务进行中禁止绕过事务直接写入（TXN_OPEN）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '开事务');
    const begin = await run('begin_sheet_transaction', { sheet_id: id });
    const error = await run('set_cells', {
      sheet_id: id,
      cells: [{ addr: 'A1', value: '绕过' }]
    }).then(
      () => null,
      (e) => e
    );
    assert.equal(error.code, 'TXN_OPEN');
    assert.equal(cellsOf(id).cells.A1, undefined);
    await run('rollback_sheet_transaction', { txn: begin.txn_id });
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('存储持久性：写盘失败回滚内存状态；主文件损坏可从 .bak 恢复', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-store-'));
  try {
    const store = configure({ dataDir: dir });
    const created = await store.createSheet('备份表');
    await store.setActive(created.id, created.data.worksheets[0].name);

    // 1) rename 失败：内存与磁盘都保持旧状态
    const originalRename = fs.renameSync;
    fs.renameSync = () => {
      throw new Error('disk full');
    };
    const failed = await store.updateSheet(created.id, { name: '改名失败' }).then(
      () => null,
      (e) => e
    );
    fs.renameSync = originalRename;
    assert.ok(failed, '写盘失败应抛错');
    assert.match(failed.message, /保存表格数据失败/);
    assert.equal(store.sheetById(created.id).name, '备份表', '内存状态不能提前生效');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8')).sheets[0].name, '备份表');

    // 2) 主文件损坏时从 .bak 恢复
    fs.writeFileSync(path.join(dir, 'store.json'), '{broken', 'utf8');
    const recovered = new SheetStore(dir).init();
    assert.equal(recovered.listSheets().length, 1);
    assert.equal(recovered.listSheets()[0].name, '备份表');
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('原子批量：expect_rev 不匹配时整批拒绝', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '批量冲突');
    const rev = getStore().sheetById(id).rev;
    const sheet = getStore().sheetById(id);
    await getStore().replaceData(id, { data: sheet.data, rows: sheet.rows, cols: sheet.cols });

    const error = await run('apply_sheet_changes', {
      sheet_id: id,
      expect_rev: rev,
      ops: [{ op: 'set_cells', cells: [{ addr: 'A1', value: 'x' }] }]
    }).then(
      () => null,
      (e) => e
    );
    assert.equal(error.code, 'REV_CONFLICT');
    assert.equal(cellsOf(id).cells.A1, undefined);
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批量导入文件也是原子操作', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-txn-'));
  try {
    const { run } = setup(dir);
    const { id } = await newSheet(run, '导入');
    const beforeCount = getStore().listSheets().length;
    const result = await run('apply_sheet_changes', {
      sheet_id: id,
      ops: [
        { op: 'set_cells', sheet_id: id, cells: [{ addr: 'A1', value: '先写' }] },
        { op: 'import_spreadsheet_file', path: path.join(FIX, 'sample.xlsx') }
      ]
    });
    assert.equal(result.applied, 2);
    assert.equal(getStore().listSheets().length, beforeCount + 1);
    assert.ok(getStore().listSheets().some((s) => s.name.includes('sample')));
    assert.equal(cellsOf(id).cells.A1, '先写');
  } finally {
    disposeTransactions();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
