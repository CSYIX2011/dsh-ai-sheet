// 导入公共工具：文件校验、格式识别、表格裁剪与工作表命名。
import fs from 'node:fs';
import path from 'node:path';
import { addr, parseAddr } from '../cells.js';
import { fitSize, usedRange } from '../sheet.js';

export const IMPORT_MAX_BYTES = 50 * 1024 * 1024;
// 导入安全上限：避免一个巨大文件把 Host 内存打满；超出部分截断并标注。
export const IMPORT_MAX_ROWS = 20000;
export const IMPORT_MAX_COLS = 512;
export const IMPORT_MAX_CELLS = 300000;

const SUPPORTED = new Set(['xlsx', 'xls', 'docx', 'pdf']);
const EXT_KIND = { '.xlsx': 'xlsx', '.xls': 'xls', '.docx': 'docx', '.pdf': 'pdf' };

export function assertReadableFile(filePath) {
  const abs = path.resolve(String(filePath || '').trim());
  if (!path.isAbsolute(abs)) throw new Error('需要文件的绝对路径');
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new Error('文件不存在或不可读：' + abs);
  }
  if (!stat.isFile()) throw new Error('路径不是文件：' + abs);
  if (stat.size === 0) throw new Error('文件是空的：' + abs);
  if (stat.size > IMPORT_MAX_BYTES) {
    throw new Error(`文件过大（${(stat.size / 1024 / 1024).toFixed(1)} MB），上限 ${IMPORT_MAX_BYTES / 1024 / 1024} MB`);
  }
  return { path: abs, size: stat.size, ext: path.extname(abs).toLowerCase(), baseName: path.basename(abs, path.extname(abs)) };
}

// 内容识别：上传文件保存在 DSH attachment 目录时可能没有扩展名。
export function detectFileKind(fileInfo) {
  const byExt = EXT_KIND[fileInfo.ext];
  if (byExt) return byExt;

  const fd = fs.openSync(fileInfo.path, 'r');
  try {
    const head = Buffer.alloc(8);
    fs.readSync(fd, head, 0, 8, 0);
    if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
    const isZip = head[0] === 0x50 && head[1] === 0x4b;
    const isOle = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;
    if (isZip) {
      // ZIP 中央目录里的条目名是明文，用文件名特征区分 xlsx / docx
      const size = fileInfo.size;
      const tailLen = Math.min(size, 128 * 1024);
      const tail = Buffer.alloc(tailLen);
      fs.readSync(fd, tail, 0, tailLen, size - tailLen);
      const text = tail.toString('latin1');
      if (text.includes('xl/workbook.xml') || text.includes('xl/worksheets/')) return 'xlsx';
      if (text.includes('word/document.xml')) return 'docx';
      return 'zip';
    }
    if (isOle) return 'xls'; // 也可能是 .doc，交给 xlsx 解析时报错
  } finally {
    fs.closeSync(fd);
  }
  return 'unknown';
}

export function assertSupportedKind(kind) {
  if (!SUPPORTED.has(kind)) {
    throw new Error(`无法识别的文件格式（支持 xlsx / xls / docx / pdf）：${kind === 'zip' ? 'ZIP 内容不是 Excel 或 Word' : kind}`);
  }
  return kind;
}

// 把任意表格解析结果裁剪到安全上限
export function clampTable(cells, maxR, maxC) {
  const out = {};
  let count = 0;
  let truncated = false;
  let usedR = 0;
  let usedC = 0;
  for (const [a, v] of Object.entries(cells || {})) {
    if (v === '' || v === null || v === undefined) continue;
    const p = parseAddr(a);
    if (!p) continue;
    if (p.r >= IMPORT_MAX_ROWS || p.c >= IMPORT_MAX_COLS) {
      truncated = true;
      continue;
    }
    if (count >= IMPORT_MAX_CELLS) {
      truncated = true;
      break;
    }
    out[a] = String(v);
    count++;
    if (p.r + 1 > usedR) usedR = p.r + 1;
    if (p.c + 1 > usedC) usedC = p.c + 1;
  }
  return {
    cells: out,
    maxR: Math.min(Math.max(usedR, Number(maxR) || 0), IMPORT_MAX_ROWS),
    maxC: Math.min(Math.max(usedC, Number(maxC) || 0), IMPORT_MAX_COLS),
    truncated
  };
}

// 表格首行前几个非空单元格，用于展示
export function tablePreview(cells) {
  const parts = [];
  for (let c = 0; c < 20 && parts.length < 3; c++) {
    const v = cells[addr(0, c)];
    if (v) parts.push(v);
  }
  return parts.join(' / ');
}

export function safeWorksheetName(name, fallback) {
  const raw = String(name || '').trim() || fallback || '工作表';
  return raw.slice(0, 64);
}

// 解析结果 -> 交给 buildStoredData 的工作表数组
export function buildImportWorksheets(tables) {
  const stamp = Date.now().toString(36);
  return (tables || []).map((t, i) => {
    const used = usedRange(t.cells);
    const fit = fitSize(used.rows, used.cols);
    return {
      id: `uws_imp_${stamp}_${i}`,
      name: safeWorksheetName(t.name, '表格' + (i + 1)),
      cells: t.cells,
      rows: fit.rows,
      cols: fit.cols
    };
  });
}
