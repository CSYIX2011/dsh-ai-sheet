// v3 数据模型与表格操作（纯函数，可在 Node 中单测）。
//
// 存储格式固定为 v3：
//   { v: 3, active: wsId, snapshot: <Univer workbook snapshot>,
//     worksheets: [{ id, name, cells, rows, cols, widths }] }
// snapshot 是渲染/样式的事实来源，worksheets 是便于工具读写的扁平镜像。
// DSH 版不再兼容 v1；只在 PUT 时接受客户端 saveNow 的 v2 回退并立即换算成 v3。
import { addr, parseAddr, parseRange, selLabel, ADDR_MAX_ROWS, ADDR_MAX_COLS } from './cells.js';

// 行列上限对齐 Excel（与 client/src/utils/univer.js 一致）
export const SHEET_MAX_ROWS = ADDR_MAX_ROWS;
export const SHEET_MAX_COLS = ADDR_MAX_COLS;
export const SHEET_MIN_ROWS = 500;
export const SHEET_MIN_COLS = 50;
export const SHEET_GROW_ROWS = 200;
export const SHEET_GROW_COLS = 20;
export const SHEET_START_ROWS = SHEET_MIN_ROWS;
export const SHEET_START_COLS = SHEET_MIN_COLS;

// 单元格值 -> 纯文本
export function cellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object' && v.p !== undefined) return String(v.p); // 富文本
  return String(v);
}

// 从扁平 cells 推断已用行列数
export function usedRange(cells) {
  let rows = 0;
  let cols = 0;
  for (const a of Object.keys(cells || {})) {
    const p = parseAddr(a);
    if (!p) continue;
    if (p.r + 1 > rows) rows = p.r + 1;
    if (p.c + 1 > cols) cols = p.c + 1;
  }
  return { rows, cols };
}

// 按已用区域计算合适的 rowCount/columnCount（已用 + 余量，夹在起步值与上限之间）
export function fitSize(usedRows, usedCols, curRows, curCols) {
  const wantRows = Math.max((usedRows || 0) + SHEET_GROW_ROWS, SHEET_MIN_ROWS, curRows || 0);
  const wantCols = Math.max((usedCols || 0) + SHEET_GROW_COLS, SHEET_MIN_COLS, curCols || 0);
  return {
    rows: Math.min(wantRows, SHEET_MAX_ROWS),
    cols: Math.min(wantCols, SHEET_MAX_COLS)
  };
}

// 快照 cellData -> 扁平 {A1: 值}（公式保留原文）
function flattenCellData(cellData) {
  const cells = {};
  for (const r of Object.keys(cellData || {})) {
    const row = cellData[r];
    for (const c of Object.keys(row || {})) {
      const cell = row[c];
      if (!cell) continue;
      let val = '';
      if (cell.f) val = String(cell.f).startsWith('=') ? String(cell.f) : '=' + String(cell.f);
      else if (cell.v !== null && cell.v !== undefined) val = cellText(cell.v);
      if (val !== '') cells[addr(Number(r), Number(c))] = val;
    }
  }
  return cells;
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// 写操作必须在副本上计算，避免 normalize 返回的 snapshot 引用直接改动 store 里的原对象
function mutableNorm(sheet) {
  return normalize(cloneJson(sheet.data), sheet.rows, sheet.cols);
}

// 由工作表数组合成一张合法的 v3 快照（结构同 client flatToWorkbook）
export function buildSnapshot(sheetId, sheetName, worksheets) {
  const sheets = {};
  const sheetOrder = [];
  (worksheets || []).forEach((w, i) => {
    // 快照键就是工作表 id：v3 里 normalize 返回的 id 即快照键，保持一致避免叠加前缀。
    const uid = w.id || `uws_${Date.now().toString(36)}_${i}`;
    const cellData = {};
    for (const [a, v] of Object.entries(w.cells || {})) {
      const p = parseAddr(a);
      if (!p || v === '' || v === null || v === undefined) continue;
      if (!cellData[p.r]) cellData[p.r] = {};
      cellData[p.r][p.c] = typeof v === 'string' && v.startsWith('=') ? { f: v } : { v };
    }
    const columnData = {};
    for (const [c, width] of Object.entries(w.widths || {})) {
      if (Number(width) > 0) columnData[c] = { w: Number(width) };
    }
    const fit = fitSize(usedRange(w.cells).rows, usedRange(w.cells).cols, w.rows, w.cols);
    sheets[uid] = {
      id: uid,
      name: w.name || '工作表' + (i + 1),
      rowCount: fit.rows,
      columnCount: fit.cols,
      cellData,
      columnData
    };
    sheetOrder.push(uid);
  });
  return {
    id: 'wb-' + sheetId,
    name: sheetName || '未命名表格',
    appVersion: '1.0.0',
    sheetOrder,
    sheets
  };
}

function serializeWorksheets(worksheets) {
  return (worksheets || []).map((w) => ({
    id: w.id,
    name: w.name,
    cells: w.cells || {},
    rows: w.rows,
    cols: w.cols,
    widths: w.widths || {}
  }));
}

// 任意受支持的持久化数据 -> { worksheets, activeWsId, snapshot, fromV2 }
export function normalize(raw, defRows = SHEET_START_ROWS, defCols = SHEET_START_COLS) {
  if (raw && raw.v === 3 && raw.snapshot && raw.snapshot.sheets) {
    const snap = raw.snapshot;
    const order = snap.sheetOrder && snap.sheetOrder.length ? snap.sheetOrder : Object.keys(snap.sheets);
    const worksheets = order
      .map((sid) => {
        const sd = snap.sheets[sid];
        if (!sd) return null;
        return {
          id: sid,
          name: sd.name || '工作表',
          cells: flattenCellData(sd.cellData),
          rows: sd.rowCount || defRows,
          cols: sd.columnCount || defCols
        };
      })
      .filter(Boolean);
    if (!worksheets.length) throw new Error('表格数据损坏：没有工作表');
    const activeWsId = worksheets.some((w) => w.id === raw.active) ? raw.active : worksheets[0].id;
    return { worksheets, activeWsId, snapshot: snap, fromV2: false };
  }
  if (raw && raw.v === 2 && Array.isArray(raw.worksheets) && raw.worksheets.length) {
    const worksheets = raw.worksheets.map((w, i) => ({
      id: w.id || 'ws' + (i + 1),
      name: w.name || '工作表' + (i + 1),
      cells: w.cells || {},
      rows: w.rows || defRows,
      cols: w.cols || defCols,
      widths: w.widths || {}
    }));
    const activeWsId = worksheets.some((w) => w.id === raw.active) ? raw.active : worksheets[0].id;
    return { worksheets, activeWsId, snapshot: null, fromV2: true };
  }
  throw new Error('不支持的表格数据格式（DSH 版只接受 v3，客户端保存的 v2 会自动升级）');
}

// 把 PUT 进来的 data 规范化成可持久化的 v3
export function toStoredV3(sheet, raw) {
  const norm = normalize(raw, sheet.rows, sheet.cols);
  const snapshot = norm.snapshot || buildSnapshot(sheet.id, sheet.name, norm.worksheets);
  const active = norm.worksheets.find((w) => w.id === norm.activeWsId) || norm.worksheets[0];
  return {
    data: {
      v: 3,
      active: norm.activeWsId,
      snapshot,
      worksheets: serializeWorksheets(norm.worksheets)
    },
    rows: active.rows,
    cols: active.cols
  };
}

// 由工作表数组构造一份全新的存储数据（新建/导入）
export function buildStoredData(sheetId, sheetName, worksheets) {
  const wsList = (worksheets && worksheets.length ? worksheets : [{}]).map((w, i) => {
    const cells = w.cells || {};
    const used = usedRange(cells);
    const fit = fitSize(used.rows, used.cols, w.rows, w.cols);
    return {
      id: w.id || `uws_${Date.now().toString(36)}_${i}`,
      name: w.name || '工作表' + (i + 1),
      cells,
      rows: fit.rows,
      cols: fit.cols,
      widths: w.widths || {}
    };
  });
  const snapshot = buildSnapshot(sheetId, sheetName, wsList);
  return {
    data: { v: 3, active: wsList[0].id, snapshot, worksheets: serializeWorksheets(wsList) },
    rows: wsList[0].rows,
    cols: wsList[0].cols
  };
}

// 解析目标工作表：按名称，省略时取活动工作表
export function resolveWorksheet(norm, name) {
  if (name === undefined || name === null || String(name).trim() === '') {
    return norm.worksheets.find((w) => w.id === norm.activeWsId) || norm.worksheets[0];
  }
  const target = norm.worksheets.find((w) => w.name === String(name).trim());
  if (!target) throw new Error('工作表不存在：' + name);
  return target;
}

export function worksheetInfo(sheet) {
  const norm = normalize(sheet.data, sheet.rows, sheet.cols);
  return norm.worksheets.map((w) => ({
    id: w.id,
    name: w.name,
    rows: w.rows,
    cols: w.cols,
    active: w.id === norm.activeWsId
  }));
}

// 快照中与工作表名称对应的 sheet 对象（快照优先按名称匹配，避免 id 错位）
function snapshotSheet(snapshot, wsName) {
  if (!snapshot || !snapshot.sheets) return null;
  const order = snapshot.sheetOrder && snapshot.sheetOrder.length ? snapshot.sheetOrder : Object.keys(snapshot.sheets);
  for (const sid of order) {
    const sd = snapshot.sheets[sid];
    if (sd && sd.name === wsName) return sd;
  }
  return null;
}

function pruneEmptyRow(sd, rowKey) {
  const row = sd.cellData[rowKey];
  if (row && Object.keys(row).length === 0) delete sd.cellData[rowKey];
}

function setSnapshotCell(sd, r, c, value) {
  if (!sd) return;
  const rowKey = String(r);
  const colKey = String(c);
  const isEmpty = value === '' || value === null || value === undefined;
  if (isEmpty) {
    if (sd.cellData[rowKey]) {
      delete sd.cellData[rowKey][colKey];
      pruneEmptyRow(sd, rowKey);
    }
    return;
  }
  if (!sd.cellData[rowKey]) sd.cellData[rowKey] = {};
  const prev = sd.cellData[rowKey][colKey] || {};
  const next = { ...prev };
  if (typeof value === 'string' && value.startsWith('=')) {
    next.f = value;
    delete next.v;
  } else {
    next.v = value;
    delete next.f;
  }
  sd.cellData[rowKey][colKey] = next;
}

// 单元格读写
export function sheetInfo(sheet) {
  const norm = normalize(sheet.data, sheet.rows, sheet.cols);
  const map = {};
  for (const w of norm.worksheets) map[w.name] = w;
  return { norm, active: map[resolveWorksheet(norm).name], map };
}

export function readCells(sheet, { worksheet, range, maxCells = 800 } = {}) {
  const norm = normalize(sheet.data, sheet.rows, sheet.cols);
  const ws = resolveWorksheet(norm, worksheet);
  let rg = null;
  if (range) {
    rg = parseRange(range);
    if (!rg) throw new Error('无效的区域：' + range);
  }
  const entries = [];
  for (const [a, v] of Object.entries(ws.cells || {})) {
    if (v === '' || v === null || v === undefined) continue;
    const p = parseAddr(a);
    if (!p) continue;
    if (rg && (p.r < rg.r1 || p.r > rg.r2 || p.c < rg.c1 || p.c > rg.c2)) continue;
    entries.push({ r: p.r, c: p.c, addr: a, value: v });
  }
  entries.sort((a, b) => (a.r - b.r) || (a.c - b.c));
  const total = entries.length;
  const limit = Math.max(1, Math.min(Number(maxCells) || 800, 5000));
  const cells = entries.slice(0, limit).map((e) => ({ addr: e.addr, value: e.value }));
  return {
    worksheet: ws.name,
    range: range || null,
    total,
    returned: cells.length,
    truncated: total > cells.length,
    cells,
    sheet_rows: ws.rows,
    sheet_cols: ws.cols
  };
}

// 写入单元格：entries = [{addr, value}]
export function setCells(sheet, { worksheet, cells } = {}) {
  if (!Array.isArray(cells) || cells.length === 0) throw new Error('cells 不能为空');
  const norm = mutableNorm(sheet);
  const ws = resolveWorksheet(norm, worksheet);
  const flat = { ...ws.cells };
  const sd = snapshotSheet(norm.snapshot, ws.name);
  let written = 0;
  let cleared = 0;
  for (const item of cells) {
    if (!item || typeof item.addr !== 'string') throw new Error('cells 中存在无效项（需要 addr/value）');
    const p = parseAddr(item.addr);
    if (!p) throw new Error('无效的单元格地址：' + item.addr);
    if (p.r < 0 || p.r >= SHEET_MAX_ROWS) throw new Error(`行号越界：${item.addr}`);
    if (p.c < 0 || p.c >= SHEET_MAX_COLS) throw new Error(`列号越界：${item.addr}`);
    const value = item.value === null || item.value === undefined ? '' : String(item.value);
    if (value === '') {
      delete flat[addr(p.r, p.c)];
      cleared++;
    } else {
      flat[addr(p.r, p.c)] = value;
      written++;
    }
    setSnapshotCell(sd, p.r, p.c, value === '' ? '' : value);
  }
  ws.cells = flat;
  const used = usedRange(flat);
  const fit = fitSize(used.rows, used.cols, ws.rows, ws.cols);
  ws.rows = fit.rows;
  ws.cols = fit.cols;
  if (sd) {
    sd.rowCount = fit.rows;
    sd.columnCount = fit.cols;
  }
  return commitSheet(sheet, norm, ws, { written, cleared, worksheet: ws.name });
}

export function clearRange(sheet, { worksheet, range } = {}) {
  const rg = parseRange(range);
  if (!rg) throw new Error('无效的区域：' + range);
  const norm = mutableNorm(sheet);
  const ws = resolveWorksheet(norm, worksheet);
  const sd = snapshotSheet(norm.snapshot, ws.name);
  const flat = { ...ws.cells };
  let count = 0;
  for (const a of Object.keys(flat)) {
    const p = parseAddr(a);
    if (!p) continue;
    if (p.r >= rg.r1 && p.r <= rg.r2 && p.c >= rg.c1 && p.c <= rg.c2) {
      delete flat[a];
      count++;
      if (sd && sd.cellData[p.r] && sd.cellData[p.r][p.c] !== undefined) {
        delete sd.cellData[p.r][p.c];
        pruneEmptyRow(sd, String(p.r));
      }
    }
  }
  // 区域内即使扁平数据没有、快照还有的单元格也一并清掉
  if (sd && sd.cellData) {
    for (let r = rg.r1; r <= rg.r2; r++) {
      const rowKey = String(r);
      const row = sd.cellData[rowKey];
      if (!row) continue;
      for (let c = rg.c1; c <= rg.c2; c++) {
        if (row[String(c)] !== undefined) {
          if (flat[addr(r, c)] === undefined) count++;
          delete row[String(c)];
        }
      }
      pruneEmptyRow(sd, rowKey);
    }
  }
  ws.cells = flat;
  return commitSheet(sheet, norm, ws, { cleared: count, range: selLabel(rg), worksheet: ws.name });
}

// 提交：把 norm 中的工作表与快照写回存储结构
function commitSheet(sheet, norm, activeWs, extra) {
  const active = norm.worksheets.find((w) => w.id === norm.activeWsId) || norm.worksheets[0];
  const data = {
    v: 3,
    active: norm.activeWsId,
    snapshot: norm.snapshot,
    worksheets: serializeWorksheets(norm.worksheets)
  };
  return {
    data,
    rows: active.rows,
    cols: active.cols,
    active_worksheet: activeWs ? activeWs.name : active.name,
    ...extra
  };
}

function shiftIndex(idx, start, count, insert) {
  if (insert) return idx >= start ? idx + count : idx;
  if (idx >= start && idx < start + count) return null; // 被删除
  return idx >= start + count ? idx - count : idx;
}

function shiftCellData(sd, axis, start, count, insert) {
  if (!sd || !sd.cellData) return;
  const out = {};
  for (const [rk, row] of Object.entries(sd.cellData)) {
    for (const [ck, cell] of Object.entries(row || {})) {
      const r = Number(rk);
      const c = Number(ck);
      const idx = axis === 'row' ? r : c;
      const next = shiftIndex(idx, start, count, insert);
      if (next === null || next < 0) continue;
      const nr = axis === 'row' ? next : r;
      const nc = axis === 'col' ? next : c;
      if (nr >= SHEET_MAX_ROWS || nc >= SHEET_MAX_COLS) continue;
      if (!out[String(nr)]) out[String(nr)] = {};
      out[String(nr)][String(nc)] = cell;
    }
  }
  sd.cellData = out;
}

function shiftMerges(sd, axis, start, count, insert) {
  if (!sd || !Array.isArray(sd.mergeData)) return;
  const startKey = axis === 'row' ? 'startRow' : 'startColumn';
  const endKey = axis === 'row' ? 'endRow' : 'endColumn';
  const out = [];
  for (const m of sd.mergeData) {
    if (!m || typeof m !== 'object') continue;
    const s = Number(m[startKey]);
    const e = Number(m[endKey]);
    if (!Number.isInteger(s) || !Number.isInteger(e)) continue;
    if (!insert && s <= start + count - 1 && e >= start) continue; // 与删除区间相交，放弃该合并
    const ns = shiftIndex(s, start, count, insert);
    const ne = shiftIndex(e, start, count, insert);
    if (ns === null || ne === null || ne < ns) continue;
    out.push({ ...m, [startKey]: ns, [endKey]: ne });
  }
  sd.mergeData = out;
}

function shiftRowsOrCols(sheet, { axis, start, count, insert, worksheet }) {
  const norm = mutableNorm(sheet);
  const ws = resolveWorksheet(norm, worksheet);
  const isRow = axis === 'row';
  const limit = isRow ? SHEET_MAX_ROWS : SHEET_MAX_COLS;
  const curCount = isRow ? ws.rows : ws.cols;
  if (!Number.isInteger(start) || start < 0) throw new Error(isRow ? '行号需为从 1 开始的整数' : '列需用字母表示，如 "B"');
  if (insert && start > curCount) throw new Error(`${isRow ? '行号' : '列号'}越界（当前 ${curCount} ${isRow ? '行' : '列'}）`);
  if (!insert && start >= curCount) throw new Error(`${isRow ? '行号' : '列号'}越界（当前 ${curCount} ${isRow ? '行' : '列'}）`);
  // count 显式传入时必须是 1–50 的整数；不要静默夹到范围内，否则模型会以为插入了 100 行。
  const rawCount = count === undefined || count === null || count === '' ? 1 : Number(count);
  if (!Number.isInteger(rawCount) || rawCount < 1 || rawCount > 50) {
    throw new Error(`${isRow ? '行' : '列'}数需为 1–50 的整数（收到 ${JSON.stringify(count)}）`);
  }
  const n = rawCount;
  if (insert && curCount + n > limit) throw new Error(`${isRow ? '行' : '列'}数超过上限 ${limit}`);
  const flat = {};
  for (const [a, v] of Object.entries(ws.cells || {})) {
    const p = parseAddr(a);
    if (!p) continue;
    const idx = isRow ? p.r : p.c;
    const next = shiftIndex(idx, start, n, insert);
    if (next === null) continue;
    const nr = isRow ? next : p.r;
    const nc = isRow ? p.c : next;
    if (nr >= SHEET_MAX_ROWS || nc >= SHEET_MAX_COLS) continue;
    flat[addr(nr, nc)] = v;
  }
  ws.cells = flat;
  if (isRow) ws.rows = Math.max(1, Math.min(limit, ws.rows + (insert ? n : -n)));
  else ws.cols = Math.max(1, Math.min(limit, ws.cols + (insert ? n : -n)));
  const sd = snapshotSheet(norm.snapshot, ws.name);
  if (sd) {
    shiftCellData(sd, axis, start, n, insert);
    shiftMerges(sd, axis, start, n, insert);
    sd.rowCount = ws.rows;
    sd.columnCount = ws.cols;
  }
  const active = norm.worksheets.find((w) => w.id === norm.activeWsId) || norm.worksheets[0];
  const data = { v: 3, active: norm.activeWsId, snapshot: norm.snapshot, worksheets: serializeWorksheets(norm.worksheets) };
  return {
    data,
    rows: active.rows,
    cols: active.cols,
    worksheet: ws.name,
    action: insert ? 'insert' : 'delete',
    axis,
    count: n,
    start: start + 1
  };
}

export function insertRowsBefore(sheet, workshop, start, count) {
  return shiftRowsOrCols(sheet, { axis: 'row', start, count, insert: true, worksheet: workshop });
}

export function deleteRows(sheet, workshop, start, count) {
  return shiftRowsOrCols(sheet, { axis: 'row', start, count, insert: false, worksheet: workshop });
}

export function insertColumnsBefore(sheet, workshop, start, count) {
  return shiftRowsOrCols(sheet, { axis: 'col', start, count, insert: true, worksheet: workshop });
}

export function deleteColumns(sheet, workshop, start, count) {
  return shiftRowsOrCols(sheet, { axis: 'col', start, count, insert: false, worksheet: workshop });
}

export function createWorksheet(sheet, name) {
  const wsName = String(name || '').trim();
  if (!wsName) throw new Error('工作表名称不能为空');
  if (wsName.length > 64) throw new Error('工作表名称过长（最多 64 字符）');
  const norm = mutableNorm(sheet);
  if (norm.worksheets.some((w) => w.name === wsName)) throw new Error('工作表已存在：' + wsName);
  const id = `uws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const ws = { id, name: wsName, cells: {}, rows: SHEET_START_ROWS, cols: SHEET_START_COLS, widths: {} };
  norm.worksheets.push(ws);
  if (norm.snapshot && norm.snapshot.sheets && norm.snapshot.sheetOrder) {
    const uid = id;
    norm.snapshot.sheets[uid] = {
      id: uid,
      name: wsName,
      rowCount: SHEET_START_ROWS,
      columnCount: SHEET_START_COLS,
      cellData: {},
      columnData: {}
    };
    norm.snapshot.sheetOrder.push(uid);
  }
  const active = norm.worksheets.find((w) => w.id === norm.activeWsId) || norm.worksheets[0];
  return {
    data: { v: 3, active: norm.activeWsId, snapshot: norm.snapshot, worksheets: serializeWorksheets(norm.worksheets) },
    rows: active.rows,
    cols: active.cols,
    worksheet: wsName,
    worksheet_id: id
  };
}

export function deleteWorksheet(sheet, name) {
  const wsName = String(name || '').trim();
  if (!wsName) throw new Error('需要指定要删除的工作表名称');
  const norm = mutableNorm(sheet);
  const target = norm.worksheets.find((w) => w.name === wsName);
  if (!target) throw new Error('工作表不存在：' + wsName);
  if (norm.worksheets.length <= 1) throw new Error('不能删除最后一个工作表');
  norm.worksheets = norm.worksheets.filter((w) => w.id !== target.id);
  if (norm.activeWsId === target.id) norm.activeWsId = norm.worksheets[0].id;
  if (norm.snapshot && norm.snapshot.sheets) {
    for (const [sid, sd] of Object.entries(norm.snapshot.sheets)) {
      if (sd && sd.name === wsName) {
        delete norm.snapshot.sheets[sid];
        if (Array.isArray(norm.snapshot.sheetOrder)) {
          norm.snapshot.sheetOrder = norm.snapshot.sheetOrder.filter((x) => x !== sid);
        }
        break;
      }
    }
  }
  const active = norm.worksheets.find((w) => w.id === norm.activeWsId) || norm.worksheets[0];
  return {
    data: { v: 3, active: norm.activeWsId, snapshot: norm.snapshot, worksheets: serializeWorksheets(norm.worksheets) },
    rows: active.rows,
    cols: active.cols,
    worksheet: wsName
  };
}

// 列字母 -> 0-based 列号
export function columnIndex(letter) {
  const s = String(letter || '').trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(s)) throw new Error('列需用字母表示，如 "B"');
  let c = 0;
  for (const ch of s) c = c * 26 + ch.charCodeAt(0) - 64;
  return c - 1;
}
