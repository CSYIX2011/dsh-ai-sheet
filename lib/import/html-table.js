// HTML <table> -> 扁平单元格（docx 经 mammoth 转 HTML 后使用）。
import { parse } from 'node-html-parser';
import { addr } from '../cells.js';

function isNestedInOtherTable(node, table) {
  let current = node.parentNode;
  while (current) {
    if (current.tagName && current.tagName.toLowerCase() === 'table') return current !== table;
    current = current.parentNode;
  }
  return false;
}

function tableToCells(table) {
  const rows = (table.querySelectorAll ? table.querySelectorAll('tr') : []).filter((tr) => !isNestedInOtherTable(tr, table));
  const occupied = {};
  const cells = {};
  let maxR = 0;
  let maxC = 0;
  rows.forEach((tr, r) => {
    let c = 0;
    const tds = tr.childNodes.filter((node) => {
      const tag = node.tagName && node.tagName.toLowerCase();
      return tag === 'td' || tag === 'th';
    });
    for (const td of tds) {
      while (occupied[`${r},${c}`]) c++;
      const colSpan = Math.max(1, parseInt(td.getAttribute('colspan') || '1', 10) || 1);
      const rowSpan = Math.max(1, parseInt(td.getAttribute('rowspan') || '1', 10) || 1);
      const text = String(td.text || '').trim();
      if (text !== '') cells[addr(r, c)] = text;
      for (let i = 0; i < rowSpan; i++) {
        for (let j = 0; j < colSpan; j++) {
          if (!(i === 0 && j === 0)) occupied[`${r + i},${c + j}`] = true;
        }
      }
      if (r + rowSpan > maxR) maxR = r + rowSpan;
      if (c + colSpan > maxC) maxC = c + colSpan;
      c += colSpan;
    }
  });
  return { cells, maxR, maxC };
}

export function htmlToTables(html) {
  const root = parse(String(html || ''), { comment: false });
  return root.querySelectorAll('table').map(tableToCells);
}
