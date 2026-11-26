// PDF -> 表格：按文本项坐标聚类成行、按间距切列（与网页端 utils/pdf.js 同一算法）。
import fs from 'node:fs';
import { addr } from '../cells.js';

const ROW_TOL = 2.5; // 同一行的 y 坐标容差（pt）
const COL_GAP = 10; // 列切分的最小间距（pt）

function pageToRows(items) {
  const rowsMap = [];
  for (const it of items || []) {
    const str = (it.str || '').trim();
    if (!str) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    let row = rowsMap.find((r) => Math.abs(r.y - y) <= ROW_TOL);
    if (!row) {
      row = { y, items: [] };
      rowsMap.push(row);
    }
    row.items.push({ x, w: it.width || 0, str });
  }
  rowsMap.sort((a, b) => b.y - a.y);
  return rowsMap.map((r) => {
    r.items.sort((a, b) => a.x - b.x);
    const cells = [];
    let curText = '';
    let curEnd = -Infinity;
    for (const it of r.items) {
      if (curText === '' || it.x - curEnd <= COL_GAP) {
        curText = curText === '' ? it.str : curText + ' ' + it.str;
      } else {
        cells.push(curText.trim());
        curText = it.str;
      }
      curEnd = Math.max(curEnd, it.x + it.w);
    }
    if (curText.trim()) cells.push(curText.trim());
    return cells;
  });
}

function rowsToTables(rows) {
  const tables = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) {
      const count = {};
      run.forEach((cells) => {
        count[cells.length] = (count[cells.length] || 0) + 1;
      });
      const colCount = Number(Object.entries(count).sort((a, b) => b[1] - a[1])[0][0]);
      if (colCount >= 2) {
        const cells = {};
        let maxC = 0;
        run.forEach((rowCells, r) => {
          for (let c = 0; c < Math.min(rowCells.length, colCount); c++) {
            if (rowCells[c] !== '') cells[addr(r, c)] = rowCells[c];
          }
          maxC = Math.max(maxC, Math.min(rowCells.length, colCount));
        });
        tables.push({ cells, maxR: run.length, maxC });
      }
    }
    run = [];
  };
  for (const cells of rows) {
    if (cells.length >= 2) run.push(cells);
    else flush();
  }
  flush();
  return tables;
}

let cachedPdfjs = null;

async function loadPdfjs() {
  if (cachedPdfjs) return cachedPdfjs;
  try {
    cachedPdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  } catch {
    cachedPdfjs = await import('pdfjs-dist');
  }
  return cachedPdfjs;
}

export async function readPdfTables(filePath) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(fs.readFileSync(filePath));
  let doc;
  try {
    doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false, disableFontFace: true }).promise;
  } catch (error) {
    throw new Error('读取 PDF 失败：' + (error instanceof Error ? error.message : String(error)));
  }
  const tables = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      tables.push(...rowsToTables(pageToRows(content.items || [])));
    }
  } finally {
    try {
      await doc.destroy();
    } catch {
      /* 忽略清理失败 */
    }
  }
  return tables;
}
