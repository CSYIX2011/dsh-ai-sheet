import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as S from '../lib/sheet.js';
import { parseAddr, parseRange } from '../lib/cells.js';
import { SheetStore, normalizePublicUrl } from '../lib/store.js';

function tmpDir(prefix = 'ai-sheet-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSheet(overrides = {}) {
  const built = S.buildStoredData(7, '测试表', [
    { id: 'uws-a', name: 'Sheet1', cells: { A1: '姓名', B1: '分数', A2: '张三', B2: '=1+1' } },
    { id: 'uws-b', name: 'Sheet2', cells: { A1: 'x' } }
  ]);
  return {
    id: 7,
    name: '测试表',
    data: built.data,
    rows: built.rows,
    cols: built.cols,
    created_at: 't',
    updated_at: 't',
    rev: 1,
    ...overrides
  };
}

test('build/normalize 往返：工作表、活动表与快照一致', () => {
  const sheet = makeSheet();
  const norm = S.normalize(sheet.data, sheet.rows, sheet.cols);
  assert.equal(norm.worksheets.length, 2);
  assert.equal(norm.worksheets[0].name, 'Sheet1');
  assert.equal(norm.worksheets[0].cells.A1, '姓名');
  assert.equal(norm.worksheets[0].cells.B2, '=1+1');
  assert.ok(norm.snapshot.sheets['uws-a']);
  assert.equal(S.worksheetInfo(sheet)[0].active, true);
});

test('setCells：同步扁平与快照、保留样式、公式', () => {
  const sheet = makeSheet();
  // 预置一个带样式的单元格
  const sd = sheet.data.snapshot.sheets['uws-a'];
  sd.cellData['0']['0'] = { v: '样式文本', s: 'style-1' };
  const result = S.setCells(sheet, { worksheet: 'Sheet1', cells: [{ addr: 'A1', value: '新值' }] });
  assert.equal(result.written, 1);
  const cell = result.data.snapshot.sheets['uws-a'].cellData['0']['0'];
  assert.equal(cell.v, '新值');
  assert.equal(cell.s, 'style-1');
  assert.equal(result.data.worksheets[0].cells.A1, '新值');

  const formula = S.setCells(sheet, { worksheet: 'Sheet1', cells: [{ addr: 'C3', value: '=SUM(A1:B2)' }] });
  const fc = formula.data.snapshot.sheets['uws-a'].cellData['2']['2'];
  assert.equal(fc.f, '=SUM(A1:B2)');
  assert.equal(fc.v, undefined);
  assert.equal(formula.data.worksheets[0].cells.C3, '=SUM(A1:B2)');
});

test('clearRange：清空区域内数据与快照', () => {
  const sheet = makeSheet();
  const result = S.clearRange(sheet, { worksheet: 'Sheet1', range: 'A1:B2' });
  assert.equal(result.data.worksheets[0].cells.A1, undefined);
  assert.equal(result.data.worksheets[0].cells.B2, undefined);
  assert.equal(result.data.snapshot.sheets['uws-a'].cellData['0'], undefined);
});

test('行列插入/删除：扁平与快照同步平移', () => {
  const sheet = makeSheet();
  const ins = S.insertRowsBefore(sheet, 'Sheet1', 0, 1); // 在第 1 行前插入
  assert.equal(ins.data.worksheets[0].cells.A1, undefined);
  assert.equal(ins.data.worksheets[0].cells.A2, '姓名');
  assert.equal(ins.data.worksheets[0].cells.A3, '张三');
  const sd = ins.data.snapshot.sheets['uws-a'];
  assert.equal(sd.cellData['1']['0'].v, '姓名');
  assert.equal(sd.cellData['2']['0'].v, '张三');

  const del = S.deleteRows({ ...sheet, data: ins.data, rows: ins.rows, cols: ins.cols }, 'Sheet1', 1, 1);
  assert.equal(del.data.worksheets[0].cells.A1, undefined);
  assert.equal(del.data.worksheets[0].cells.A2, '张三');
  assert.equal(del.data.snapshot.sheets['uws-a'].cellData['1']['0'].v, '张三');

  const insC = S.insertColumnsBefore(sheet, 'Sheet1', 1, 1); // 在 B 列前插入
  assert.equal(insC.data.worksheets[0].cells.A1, '姓名');
  assert.equal(insC.data.worksheets[0].cells.B1, undefined);
  assert.equal(insC.data.worksheets[0].cells.C1, '分数');
  assert.equal(insC.data.snapshot.sheets['uws-a'].cellData['0']['2'].v, '分数');

  const delC = S.deleteColumns({ ...sheet, data: insC.data, rows: insC.rows, cols: insC.cols }, 'Sheet1', 1, 1);
  assert.equal(delC.data.worksheets[0].cells.A1, '姓名');
  assert.equal(delC.data.worksheets[0].cells.B1, '分数');
});

test('行列边界与上限校验', () => {
  const sheet = makeSheet();
  assert.throws(() => S.insertRowsBefore(sheet, 'Sheet1', -1, 1), /行号/);
  assert.throws(() => S.deleteRows(sheet, 'Sheet1', sheet.rows + 10, 1), /越界/);
  assert.throws(() => S.columnIndex('1A'), /列/);
  assert.throws(() => S.setCells(sheet, { worksheet: 'Sheet1', cells: [{ addr: 'ZZZ1', value: 'x' }] }), /无效的单元格地址|列号越界/);
});

test('工作表增删：重名拒绝、禁止删最后一个', () => {
  const sheet = makeSheet();
  assert.throws(() => S.createWorksheet(sheet, 'Sheet1'), /已存在/);
  const created = S.createWorksheet(sheet, '新表');
  assert.equal(created.worksheet, '新表');
  assert.ok(created.data.snapshot.sheets[created.worksheet_id]);
  const withNew = { ...sheet, data: created.data, rows: created.rows, cols: created.cols };
  const deleted = S.deleteWorksheet(withNew, '新表');
  assert.equal(deleted.data.worksheets.some((w) => w.name === '新表'), false);
  const single = S.buildStoredData(9, '单表', [{ id: 'uws-only', name: '唯一', cells: {} }]);
  assert.throws(() => S.deleteWorksheet({ id: 9, name: '单表', data: single.data, rows: single.rows, cols: single.cols }, '唯一'), /最后一个/);
});

test('v2 客户端数据在 PUT 时升级为 v3', () => {
  const sheet = makeSheet();
  const v2 = {
    v: 2,
    active: 'w1',
    worksheets: [{ id: 'w1', name: '导入表', cells: { A1: 'v' }, rows: 600, cols: 60 }]
  };
  const converted = S.toStoredV3(sheet, v2);
  assert.equal(converted.data.v, 3);
  assert.ok(converted.data.snapshot);
  assert.equal(converted.data.worksheets[0].cells.A1, 'v');
  assert.throws(() => S.normalize({ A1: 'v1' }), /不支持的表格数据格式/);
});

test('store：创建/更新/版本/活动表/分享/删除/原子落盘', async () => {
  const dir = tmpDir();
  try {
    const store = new SheetStore(dir).init();
    const created = await store.createSheet('第一张');
    assert.equal(created.id, 1);
    assert.equal(created.data.v, 3);
    assert.equal(fs.existsSync(path.join(dir, 'store.json')), true);
    assert.equal(store.listSheets().length, 1);

    const read = store.sheetById(1);
    const updated = await store.updateSheet(1, {
      data: {
        v: 3,
        active: 'uws-x',
        snapshot: { id: 'wb-1', name: 'x', appVersion: '1.0.0', sheetOrder: ['uws-x'], sheets: { 'uws-x': { id: 'uws-x', name: 'S', rowCount: 500, columnCount: 50, cellData: { 0: { 0: { v: 'hello' } } } } } },
        worksheets: [{ id: 'uws-x', name: 'S', cells: { A1: 'hello' }, rows: 500, cols: 50 }]
      }
    });
    assert.equal(updated.rev, 2);
    assert.equal(store.revision(1).rev, 2);

    await store.setActive(1, 'S');
    const summary = store.activeSummary();
    assert.equal(summary.sheet_id, 1);
    assert.equal(summary.worksheet, 'S');
    assert.equal(summary.worksheet_count, 1);

    const share = await store.share(1);
    assert.ok(share.token);
    assert.equal(store.getShared(share.token).sheet.id, 1);
    const copy = await store.saveCopy(share.token);
    assert.ok(copy.id !== 1);
    assert.ok(copy.name.endsWith('（副本）'));
    assert.equal(copy.data.worksheets.length, 1);
    assert.equal(copy.data.worksheets[0].cells.A1, 'hello');
    assert.equal(copy.data.snapshot.id, 'wb-' + copy.id);

    await store.deleteSheet(1);
    assert.equal(store.sheetById(1), null);
    assert.equal(store.getActive(), null);

    // 重新加载验证持久化
    const reloaded = new SheetStore(dir).init();
    assert.equal(reloaded.getShared(share.token), null);
    assert.equal(reloaded.listSheets().length, 1);
    assert.ok(read);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('设置：地址覆盖校验与持久化', async () => {
  const dir = tmpDir();
  try {
    const store = new SheetStore(dir).init();
    assert.equal(store.getSettings().publicUrl, '');
    store.saveSettings({ publicUrl: 'http://127.0.0.1:7000/' });
    assert.equal(store.getSettings().publicUrl, 'http://127.0.0.1:7000/ai-sheet');
    assert.equal(normalizePublicUrl(''), '');
    assert.equal(normalizePublicUrl('http://127.0.0.1:7000/ai-sheet/'), 'http://127.0.0.1:7000/ai-sheet');
    assert.equal(normalizePublicUrl('http://h/ai-sheet/?x=1#y'), 'http://h/ai-sheet');
    assert.throws(() => normalizePublicUrl('http://h/other'), /ai-sheet/);
    assert.throws(() => normalizePublicUrl('ftp://x'), /http/);
    assert.throws(() => normalizePublicUrl('不是地址'), /http/);
    const reloaded = new SheetStore(dir).init();
    assert.equal(reloaded.getSettings().publicUrl, 'http://127.0.0.1:7000/ai-sheet');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('地址与区域校验：拒绝 A0、越界地址与多余分段', () => {
  assert.equal(parseAddr('A1').r, 0);
  assert.equal(parseAddr('A0'), null);
  assert.equal(parseAddr('A1048577'), null);
  assert.equal(parseAddr('XFE1'), null);
  assert.equal(parseAddr('???'), null);
  assert.equal(parseRange('A0:B0'), null);
  assert.equal(parseRange('A1:B2:C3'), null);
  assert.equal(parseRange('A1:'), null);
  assert.equal(parseRange(':B2'), null);
  assert.deepEqual(parseRange('B2:A1'), { r1: 0, r2: 1, c1: 0, c2: 1 });
});

test('非法区域在 clearRange / readCells 里直接报错，不再静默返回 0', () => {
  const sheet = makeSheet();
  assert.throws(() => S.clearRange(sheet, { worksheet: 'Sheet1', range: 'A0:B0' }), /无效的区域/);
  assert.throws(() => S.readCells(sheet, { worksheet: 'Sheet1', range: 'A1:B2:C3' }), /无效的区域/);
});

test('插入/删除行列：count 越界或非整数直接报错，不静默截断', () => {
  const sheet = makeSheet();
  assert.throws(() => S.insertRowsBefore(sheet, 'Sheet1', 0, 51), /1–50/);
  assert.throws(() => S.insertRowsBefore(sheet, 'Sheet1', 0, 0), /1–50/);
  assert.throws(() => S.insertRowsBefore(sheet, 'Sheet1', 0, 1.5), /1–50/);
  assert.throws(() => S.deleteColumns(sheet, 'Sheet1', 0, 51), /1–50/);
  const inserted = S.insertRowsBefore(sheet, 'Sheet1', 0, 2);
  assert.equal(inserted.count, 2);
});
