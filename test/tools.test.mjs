import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply, PROMPT_SECTION } from '../tools.js';
import { configure, getStore } from '../lib/app.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, 'fixtures');

function fakeCtx() {
  const defs = [];
  const sections = [];
  const contexts = [];
  const ctx = {
    tools: {
      register(definition) {
        defs.push(definition);
        return () => {};
      }
    },
    systemPrompt: {
      section(section) {
        sections.push(section);
        return () => {};
      },
      context(context) {
        contexts.push(context);
        return () => {};
      }
    }
  };
  return { ctx, defs, sections, contexts };
}

function byName(defs, name) {
  const found = defs.find((d) => d.name === name);
  assert.ok(found, 'missing tool ' + name);
  return found;
}

// 最小 JSON Schema 校验（只覆盖工具 output.schema 用到的关键字），
// 用于确认 execute 返回值不会因 additionalProperties:false 被注册表拒绝。
function assertValid(schema, value, where = '$') {
  if (!schema || typeof schema !== 'object') return;
  const type = schema.type;
  if (type === 'object') {
    assert.equal(typeof value, 'object', where + ' should be object');
    assert.ok(value !== null && !Array.isArray(value), where + ' should be object');
    for (const key of schema.required || []) assert.ok(Object.hasOwn(value, key), `${where}.${key} is required`);
    for (const [key, child] of Object.entries(value)) {
      if (schema.properties && schema.properties[key]) assertValid(schema.properties[key], child, `${where}.${key}`);
      else if (schema.additionalProperties === false) assert.fail(`${where}.${key} is not allowed`);
    }
  } else if (type === 'array') {
    assert.ok(Array.isArray(value), where + ' should be array');
    for (let i = 0; i < value.length; i++) assertValid(schema.items, value[i], `${where}[${i}]`);
  } else if (type === 'integer') {
    assert.ok(Number.isInteger(value), where + ' should be integer, got ' + JSON.stringify(value));
  } else if (type === 'number') {
    assert.ok(typeof value === 'number' && Number.isFinite(value), where + ' should be number');
  } else if (type === 'boolean') {
    assert.equal(typeof value, 'boolean', where + ' should be boolean');
  } else if (type === 'string') {
    assert.equal(typeof value, 'string', where + ' should be string');
  }
}

test('注册 19 个工具 + 提示词 section + 上下文', () => {
  const { ctx, defs, sections, contexts } = fakeCtx();
  const dispose = apply(ctx);
  assert.equal(defs.length, 19);
  assert.equal(sections.length, 1);
  assert.equal(contexts.length, 1);
  assert.equal(sections[0].name, 'tool:ai-sheet');
  assert.ok(sections[0].text.includes('优先使用'));
  assert.ok(sections[0].text.includes('import_spreadsheet_file'));
  assert.equal(contexts[0].name, 'ai-sheet:active');
  assert.equal(typeof contexts[0].text, 'function');
  assert.equal(typeof dispose, 'function');
});

test('工具执行：增删改查、行列、工作表、导入', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-tools-'));
  try {
    configure({ dataDir: dir });
    const { ctx, defs, contexts } = fakeCtx();
    apply(ctx);
    const run = async (name, args) => {
      const tool = byName(defs, name);
      const value = await tool.execute(args);
      assertValid(tool.output.schema, value, name);
      return value;
    };

    const created = await run('create_sheet', { name: '工具测试' });
    assert.equal(created.sheet_id, 1);
    assert.equal(created.sheet_name, '工具测试');

    const sheet = getStore().sheetById(1);
    const wsName = sheet.data.worksheets[0].name;
    await getStore().setActive(1, wsName);

    const written = await run('set_cells', {
      cells: [
        { addr: 'A1', value: '姓名' },
        { addr: 'B1', value: '分数' },
        { addr: 'A2', value: '张三' },
        { addr: 'B2', value: '=1+1' }
      ]
    });
    assert.equal(written.written, 4);
    assert.equal(written.sheet_id, 1);

    const read = await run('get_sheet_data', { range: 'A1:B2' });
    assert.equal(read.total, 4);
    assert.equal(read.cells.find((c) => c.addr === 'B2').value, '=1+1');
    assert.equal(read.truncated, false);

    const listed = await run('list_sheets', {});
    assert.equal(listed.sheets.length, 1);
    assert.equal(listed.active.sheet_id, 1);

    const sheetsInfo = await run('list_worksheets', { sheet_id: 1 });
    assert.ok(sheetsInfo.worksheets.length >= 1);

    const rows = await run('insert_rows', { sheet_id: 1, start_row: 1, count: 1 });
    assert.equal(rows.count, 1);
    const afterRead = await run('get_sheet_data', { sheet_id: 1, range: 'A1:B3' });
    assert.equal(afterRead.cells.find((c) => c.addr === 'A2').value, '姓名');

    const cleared = await run('clear_range', { sheet_id: 1, range: 'B2:B3' });
    assert.ok(cleared.cleared >= 1);

    const createdWs = await run('create_worksheet', { sheet_id: 1, name: '第二表' });
    assert.equal(createdWs.worksheet, '第二表');

    // 省略 worksheet 时优先使用页面报告的当前工作表
    await getStore().setActive(1, '第二表');
    const activeWrite = await run('set_cells', { sheet_id: 1, cells: [{ addr: 'A1', value: '来自活动表' }] });
    assert.equal(activeWrite.worksheet, '第二表');
    const activeRead = await run('get_sheet_data', { sheet_id: 1 });
    assert.equal(activeRead.worksheet, '第二表');
    assert.equal(activeRead.cells.find((c) => c.addr === 'A1').value, '来自活动表');

    const deletedWs = await run('delete_worksheet', { sheet_id: 1, worksheet: '第二表' });
    assert.equal(deletedWs.worksheet, '第二表');

    const imported = await run('import_spreadsheet_file', { path: path.join(FIX, 'sample.xlsx') });
    assert.equal(imported.source_kind, 'xlsx');
    assert.equal(imported.worksheets.length, 2);
    assert.equal(imported.source_path, path.join(FIX, 'sample.xlsx'));

    const doc = await run('import_document_tables', { path: path.join(FIX, 'sample.docx'), tables: [1] });
    assert.equal(doc.detected_tables, 1);
    assert.equal(doc.tables.length, 1);
    assert.equal(doc.source_kind, 'docx');

    await getStore().setActive(imported.sheet_id, '成绩');
    const contextText = contexts[0].text();
    assert.ok(contextText.includes('最近打开的表格'));
    assert.ok(contextText.includes('sample'));
    assert.ok(contextText.includes('成绩'));

    const deleted = await run('delete_sheet', { sheet_id: imported.sheet_id });
    assert.equal(deleted.deleted, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('上下文在无表格时给出可用提示', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-sheet-context-'));
  try {
    configure({ dataDir: dir });
    const { ctx, contexts } = fakeCtx();
    apply(ctx);
    const text = contexts[0].text();
    assert.ok(text.includes('没有在浏览器中打开的表格'));
    assert.ok(text.includes('list_sheets'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('提示词覆盖全部工具名并强调优先使用', () => {
  for (const name of [
    'list_sheets',
    'get_sheet_data',
    'set_cells',
    'clear_range',
    'create_sheet',
    'delete_sheet',
    'list_worksheets',
    'create_worksheet',
    'delete_worksheet',
    'insert_rows',
    'delete_rows',
    'insert_columns',
    'delete_columns',
    'apply_sheet_changes',
    'begin_sheet_transaction',
    'commit_sheet_transaction',
    'rollback_sheet_transaction',
    'import_spreadsheet_file',
    'import_document_tables'
  ]) {
    assert.ok(PROMPT_SECTION.includes(name), 'prompt missing ' + name);
  }
  assert.ok(PROMPT_SECTION.includes('原子'));
  assert.ok(PROMPT_SECTION.includes('expect_rev'));
});
