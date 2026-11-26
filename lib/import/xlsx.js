// .xlsx / .xls -> 表格数据（按单元格显示文本，与网页端导入行为一致）。
import { addr, parseAddr } from '../cells.js';
import { assertReadableFile, detectFileKind, assertSupportedKind, clampTable, tablePreview } from './shared.js';

async function loadXlsx() {
  const mod = await import('xlsx');
  return mod.default || mod;
}

function sheetToCells(ws) {
  const cells = {};
  let maxR = 0;
  let maxC = 0;
  for (const key of Object.keys(ws || {})) {
    if (key.startsWith('!')) continue;
    const cell = ws[key];
    if (!cell) continue;
    const value = cell.w !== undefined ? cell.w : cell.v;
    if (value === null || value === undefined || value === '') continue;
    const p = parseAddr(key);
    if (!p) continue;
    cells[addr(p.r, p.c)] = String(value);
    if (p.r + 1 > maxR) maxR = p.r + 1;
    if (p.c + 1 > maxC) maxC = p.c + 1;
  }
  return { cells, maxR, maxC };
}

export async function readSpreadsheet(filePath) {
  const file = assertReadableFile(filePath);
  const kind = assertSupportedKind(detectFileKind(file));
  const XLSX = await loadXlsx();

  let wb;
  try {
    wb = XLSX.readFile(file.path);
  } catch (error) {
    throw new Error('读取 Excel 失败：' + (error instanceof Error ? error.message : String(error)));
  }
  const names = Array.isArray(wb.SheetNames) ? wb.SheetNames : [];
  if (!names.length) throw new Error('文件里没有任何工作表');

  const tables = [];
  for (const name of names) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const parsed = sheetToCells(ws);
    if (Object.keys(parsed.cells).length === 0) continue;
    const clamped = clampTable(parsed.cells, parsed.maxR, parsed.maxC);
    tables.push({
      name,
      cells: clamped.cells,
      maxR: clamped.maxR,
      maxC: clamped.maxC,
      truncated: clamped.truncated,
      preview: tablePreview(clamped.cells)
    });
  }
  if (!tables.length) throw new Error('文件里没有可导入的数据');
  return { kind, name: file.baseName || '导入表格', tables };
}
