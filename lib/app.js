// 插件内共享的单例：数据目录、store 与表格操作。Host 路由与预设工具都走这里。
import path from 'node:path';
import os from 'node:os';
import { SheetStore } from './store.js';
import * as ops from './sheet.js';

let store = null;

export function defaultDataDir() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.length > 0 ? process.env.DSH_HOME : path.join(os.homedir(), '.dsh');
  return path.join(home, 'ai-sheet');
}

export function configure(options = {}) {
  const dir = options && typeof options.dataDir === 'string' && options.dataDir.trim() ? options.dataDir.trim() : defaultDataDir();
  if (store && store.dataDir === dir) return store;
  store = new SheetStore(dir).init();
  return store;
}

export function getStore() {
  return store || configure();
}

// 解析目标表格：显式 id > 页面活动表格 > 最近更新
export function resolveSheet(sheetId) {
  const st = getStore();
  if (sheetId !== undefined && sheetId !== null && String(sheetId).trim() !== '') {
    const found = st.sheetById(sheetId);
    if (!found) throw new Error('表格不存在：id=' + sheetId);
    return found;
  }
  const active = st.getActive();
  if (active) {
    const found = st.sheetById(active.sheet_id);
    if (found) return found;
  }
  const list = st.listSheets();
  if (!list.length) throw new Error('还没有任何表格；可用 create_sheet 新建一个');
  const most = list.slice().sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0];
  const found = st.sheetById(most.id);
  if (!found) throw new Error('表格不存在');
  return found;
}

function sheetMeta(sheet, extra = {}) {
  return {
    sheet_id: sheet.id,
    sheet_name: sheet.name,
    updated_at: sheet.updated_at,
    rev: sheet.rev,
    ...extra
  };
}

// 省略 worksheet 时优先用浏览器页面报告的当前工作表（比持久化的 active 更新），
// 没有报告时再交给 sheet.js 用存储里的活动工作表。
function effectiveWorksheet(sheet, worksheet) {
  if (worksheet !== undefined && worksheet !== null && String(worksheet).trim() !== '') return worksheet;
  const active = getStore().getActive();
  if (active && active.sheet_id === sheet.id && active.worksheet) return active.worksheet;
  return undefined;
}

async function commit(sheet, result, extra = {}) {
  const st = getStore();
  await st.replaceData(sheet.id, { data: result.data, rows: result.rows, cols: result.cols });
  const updated = st.sheetById(sheet.id);
  if (st.getActive() && st.getActive().sheet_id === sheet.id) {
    const ws = result.worksheet || (result.active_worksheet ?? '');
    if (ws) await st.setActive(sheet.id, ws);
  }
  return sheetMeta(updated || sheet, { ...extra, worksheet: result.worksheet || extra.worksheet });
}

// ---- 读取类 ----

export function opListSheets() {
  const st = getStore();
  return { sheets: st.listSheets(), active: st.getActive() || {} };
}

export function opListWorksheets(sheetId) {
  const sheet = resolveSheet(sheetId);
  return sheetMeta(sheet, { worksheets: ops.worksheetInfo(sheet) });
}

export function opReadCells({ sheet_id, worksheet, range, max_cells } = {}) {
  const sheet = resolveSheet(sheet_id);
  const data = ops.readCells(sheet, { worksheet: effectiveWorksheet(sheet, worksheet), range, maxCells: max_cells });
  return sheetMeta(sheet, { ...data, range: data.range || '' });
}

// ---- 写入类 ----

export function opSetCells({ sheet_id, worksheet, cells } = {}) {
  const sheet = resolveSheet(sheet_id);
  const result = ops.setCells(sheet, { worksheet: effectiveWorksheet(sheet, worksheet), cells });
  return commit(sheet, result, { written: result.written, cleared: result.cleared });
}

export function opClearRange({ sheet_id, worksheet, range } = {}) {
  const sheet = resolveSheet(sheet_id);
  const result = ops.clearRange(sheet, { worksheet: effectiveWorksheet(sheet, worksheet), range });
  return commit(sheet, result, { cleared: result.cleared, range: result.range });
}

export function opCreateWorksheet({ sheet_id, name } = {}) {
  const sheet = resolveSheet(sheet_id);
  const result = ops.createWorksheet(sheet, name);
  return commit(sheet, result, { worksheet: result.worksheet, worksheet_id: result.worksheet_id });
}

export function opDeleteWorksheet({ sheet_id, worksheet } = {}) {
  const sheet = resolveSheet(sheet_id);
  const result = ops.deleteWorksheet(sheet, worksheet);
  return commit(sheet, result, { worksheet: result.worksheet });
}

export function opInsertRows({ sheet_id, worksheet, start_row, count } = {}) {
  const sheet = resolveSheet(sheet_id);
  const start = Number(start_row);
  if (!Number.isInteger(start) || start < 1) throw new Error('行号需为从 1 开始的整数');
  const result = ops.insertRowsBefore(sheet, effectiveWorksheet(sheet, worksheet), start - 1, count);
  return commit(sheet, result, { count: result.count, start: result.start });
}

export function opDeleteRows({ sheet_id, worksheet, start_row, count } = {}) {
  const sheet = resolveSheet(sheet_id);
  const start = Number(start_row);
  if (!Number.isInteger(start) || start < 1) throw new Error('行号需为从 1 开始的整数');
  const result = ops.deleteRows(sheet, effectiveWorksheet(sheet, worksheet), start - 1, count);
  return commit(sheet, result, { count: result.count, start: result.start });
}

export function opInsertColumns({ sheet_id, worksheet, start_col, count } = {}) {
  const sheet = resolveSheet(sheet_id);
  const start = ops.columnIndex(start_col);
  const result = ops.insertColumnsBefore(sheet, effectiveWorksheet(sheet, worksheet), start, count);
  return commit(sheet, result, { count: result.count, start: result.start });
}

export function opDeleteColumns({ sheet_id, worksheet, start_col, count } = {}) {
  const sheet = resolveSheet(sheet_id);
  const start = ops.columnIndex(start_col);
  const result = ops.deleteColumns(sheet, effectiveWorksheet(sheet, worksheet), start, count);
  return commit(sheet, result, { count: result.count, start: result.start });
}

export async function opCreateSheet({ name } = {}) {
  const sheet = await getStore().createSheet(name);
  return sheetMeta(sheet);
}

export async function opDeleteSheet({ sheet_id } = {}) {
  if (sheet_id === undefined || sheet_id === null || String(sheet_id).trim() === '') throw new Error('需要指定要删除的表格 id');
  const removed = await getStore().deleteSheet(sheet_id);
  return { deleted: true, sheet_id: removed.id, sheet_name: removed.name };
}

// ---- 导入 ----

export async function opImportSpreadsheet({ path: filePath, name } = {}) {
  const { readSpreadsheet } = await import('./import/xlsx.js');
  const { buildImportWorksheets } = await import('./import/shared.js');
  const parsed = await readSpreadsheet(filePath);
  const worksheets = buildImportWorksheets(parsed.tables);
  if (!worksheets.length) throw new Error('文件里没有可导入的工作表');
  const sheet = await getStore().createUniqueSheet(name || parsed.name, worksheets);
  return {
    ...sheetMeta(sheet),
    source_path: String(filePath),
    source_kind: parsed.kind,
    worksheets: parsed.tables.map((t, i) => ({
      name: worksheets[i].name,
      rows: worksheets[i].rows,
      cols: worksheets[i].cols,
      source_rows: t.maxR,
      source_cols: t.maxC,
      truncated: !!t.truncated
    })),
    truncated: parsed.tables.some((t) => t.truncated)
  };
}

export async function opImportDocumentTables({ path: filePath, name, tables } = {}) {
  const { readDocumentTables } = await import('./import/document.js');
  const { buildImportWorksheets } = await import('./import/shared.js');
  const parsed = await readDocumentTables(filePath);
  if (!parsed.tables.length) throw new Error('文件里没有检测到表格（可先用其他方式转换后再导入）');
  let selected = parsed.tables.map((t, i) => ({ ...t, index: i + 1 }));
  if (Array.isArray(tables) && tables.length) {
    const wanted = new Set(tables.map((n) => Number(n)));
    selected = selected.filter((t) => wanted.has(t.index));
    if (!selected.length) throw new Error('指定的表格编号不存在：' + tables.join(', '));
  }
  const worksheets = buildImportWorksheets(selected.map((t) => ({ ...t, name: `表格${t.index}` })));
  const sheet = await getStore().createUniqueSheet(name || parsed.name, worksheets);
  return {
    ...sheetMeta(sheet),
    source_path: String(filePath),
    source_kind: parsed.kind,
    detected_tables: parsed.tables.length,
    tables: selected.map((t, i) => ({
      index: t.index,
      name: worksheets[i].name,
      rows: worksheets[i].rows,
      cols: worksheets[i].cols,
      source_rows: t.maxR,
      source_cols: t.maxC,
      preview: t.preview || '',
      truncated: !!t.truncated
    })),
    truncated: selected.some((t) => t.truncated)
  };
}

export { ops as sheetOps };
