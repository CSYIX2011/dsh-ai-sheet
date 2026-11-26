import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSpreadsheet } from '../lib/import/xlsx.js';
import { readDocumentTables } from '../lib/import/document.js';
import { configure, opImportSpreadsheet, opImportDocumentTables, opListSheets, opReadCells } from '../lib/app.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, 'fixtures');
const XLSX_FILE = path.join(FIX, 'sample.xlsx');
const DOCX_FILE = path.join(FIX, 'sample.docx');
const PDF_FILE = path.join(FIX, 'sample.pdf');

function tmpDir(prefix = 'ai-sheet-import-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function copyWithoutExtension(source, dir) {
  const target = path.join(dir, 'attachment_' + Date.now().toString(36));
  fs.copyFileSync(source, target);
  return target;
}

test('xlsx：读取全部工作表与格式化文本', async () => {
  const parsed = await readSpreadsheet(XLSX_FILE);
  assert.equal(parsed.kind, 'xlsx');
  assert.equal(parsed.tables.length, 2);
  const score = parsed.tables.find((t) => t.name === '成绩');
  assert.ok(score);
  assert.equal(score.cells.A1, '姓名');
  assert.equal(score.cells.B1, '分数');
  assert.equal(score.cells.A2, '张三');
  assert.equal(score.cells.B2, '90');
  assert.equal(parsed.tables.find((t) => t.name === '备注').cells.A2, '这是一个测试');
});

test('xlsx：无扩展名（DSH 附件存储）也能按内容识别', async () => {
  const dir = tmpDir();
  try {
    const noExt = copyWithoutExtension(XLSX_FILE, dir);
    const parsed = await readSpreadsheet(noExt);
    assert.equal(parsed.kind, 'xlsx');
    assert.equal(parsed.tables.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('docx：提取表格与合并单元格占位', async () => {
  const parsed = await readDocumentTables(DOCX_FILE);
  assert.equal(parsed.kind, 'docx');
  assert.equal(parsed.tables.length, 1);
  const t = parsed.tables[0];
  assert.equal(t.cells.A1, '项目');
  assert.equal(t.cells.C1, '单价');
  assert.equal(t.cells.B3, '2');
  assert.ok(t.preview.includes('项目'));
});

test('pdf：按文本位置聚类识别表格', async () => {
  const parsed = await readDocumentTables(PDF_FILE);
  assert.equal(parsed.kind, 'pdf');
  assert.ok(parsed.tables.length >= 1);
  const cells = parsed.tables[0].cells;
  assert.equal(cells.A1, 'Name');
  assert.equal(cells.B1, 'Qty');
  assert.equal(cells.A2, 'Apple');
  assert.equal(cells.B2, '3');
});

test('无扩展名 docx/pdf 也能识别', async () => {
  const dir = tmpDir();
  try {
    const docx = await readDocumentTables(copyWithoutExtension(DOCX_FILE, dir));
    assert.equal(docx.kind, 'docx');
    assert.equal(docx.tables.length, 1);
    const pdf = await readDocumentTables(copyWithoutExtension(PDF_FILE, dir));
    assert.equal(pdf.kind, 'pdf');
    assert.ok(pdf.tables.length >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('错误分支：不存在 / 不支持 / 无表格', async () => {
  await assert.rejects(() => readSpreadsheet(path.join(FIX, 'missing.xlsx')), /不存在/);
  const dir = tmpDir();
  try {
    const txt = path.join(dir, 'note.txt');
    fs.writeFileSync(txt, 'hello');
    await assert.rejects(() => readSpreadsheet(txt), /无法识别/);
    const empty = path.join(dir, 'empty.docx');
    fs.writeFileSync(empty, '');
    await assert.rejects(() => readDocumentTables(empty), /空的/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('导入操作：写入 store、返回表格 ID 与来源路径', async () => {
  const dir = tmpDir();
  try {
    configure({ dataDir: dir });
    const imported = await opImportSpreadsheet({ path: XLSX_FILE });
    assert.equal(imported.sheet_id, 1);
    assert.equal(imported.sheet_name, 'sample');
    assert.equal(imported.source_path, XLSX_FILE);
    assert.equal(imported.source_kind, 'xlsx');
    assert.equal(imported.worksheets.length, 2);
    assert.ok(imported.rev >= 1);

    const read = opReadCells({ sheet_id: 1, worksheet: '成绩', range: 'A1:B3' });
    assert.equal(read.cells.find((c) => c.addr === 'B2').value, '90');

    const doc = await opImportDocumentTables({ path: DOCX_FILE, name: 'Word 表格' });
    assert.equal(doc.sheet_id, 2);
    assert.equal(doc.detected_tables, 1);
    assert.equal(doc.source_path, DOCX_FILE);
    assert.equal(doc.tables[0].index, 1);

    const pdf = await opImportDocumentTables({ path: PDF_FILE });
    assert.equal(pdf.source_kind, 'pdf');
    assert.ok(pdf.tables.length >= 1);

    const listed = opListSheets();
    assert.equal(listed.sheets.length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
