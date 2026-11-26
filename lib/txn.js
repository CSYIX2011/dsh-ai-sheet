// 事务与原子批量：解决「连续多个有依赖的工具调用，中间一步失败后后续调用写到错误状态」的问题。
//
// 两种用法（共享同一套实现）：
// 1. apply_sheet_changes：一次工具调用里按顺序执行多个操作，任一失败整批回滚（短事务，推荐）。
// 2. begin/commit/rollback：跨多次工具调用的事务。任一步失败后事务作废，
//    后续带同一 txn 的调用一律返回 TXN_ABORTED，commit 拒绝提交，表格保持事务开始前的状态。
//
// 实现方式：事务开始时深拷贝一份 store 快照，所有操作在副本上执行；
// 提交时在存储队列里重新校验涉及表格的 rev（乐观并发），全部匹配才一次性写盘。
// 因此事务之间、事务与网页保存之间不会互相覆盖：冲突的一方整体失败，状态不变。
import crypto from 'node:crypto';
import { getStore } from './app.js';
import * as ops from './sheet.js';
import { codedError, revConflict, STATE } from './errors.js';

const DEFAULT_TTL_SECONDS = 300;
const ID_POOL_SIZE = 16;
/** agentKey -> 进行中的事务（含已作废、等待 rollback 的事务） */
const open = new Map();

function isoNow() {
  return new Date().toISOString();
}

function normalizeTtl(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n)) return DEFAULT_TTL_SECONDS;
  return Math.max(30, Math.min(3600, Math.floor(n)));
}

function txnError(code, message, extra = {}) {
  return codedError(code, message, extra);
}

function expired(txn) {
  return Date.now() - txn.lastUsedAt > txn.ttlMs;
}

function sweep() {
  for (const [agentKey, txn] of open) {
    if (expired(txn)) open.delete(agentKey);
  }
}

function newTxn(agentKey, kind, ttlSeconds) {
  const store = getStore();
  return {
    id: 'txn_' + crypto.randomBytes(9).toString('base64url'),
    kind,
    agentKey,
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    ttlMs: normalizeTtl(ttlSeconds) * 1000,
    data: store.snapshotData(),
    baseRevs: {},
    touched: new Set(),
    created: new Set(),
    deleted: new Set(),
    reserved: [],
    aborted: null,
    opCount: 0
  };
}

function takeId(txn) {
  if (!txn.reserved.length) {
    throw txnError('INVALID_ARGS', '本次事务预分配的表格 id 已用尽');
  }
  return txn.reserved.shift();
}

function sheetOf(txn, id) {
  return txn.data.sheets.find((s) => Number(s.id) === Number(id)) || null;
}

// 与 app.resolveSheet 一致：显式 id > 当前打开 > 唯一表格；不做「最近更新」猜测。
function resolveSheet(txn, sheetId) {
  if (sheetId !== undefined && sheetId !== null && String(sheetId).trim() !== '') {
    const found = sheetOf(txn, sheetId);
    if (!found) throw txnError('SHEET_NOT_FOUND', '表格不存在：id=' + sheetId);
    return found;
  }
  const activeId = txn.data.active && txn.data.active.sheet_id;
  const active = activeId ? sheetOf(txn, activeId) : null;
  if (active) return active;
  if (txn.data.sheets.length === 1) return txn.data.sheets[0];
  throw txnError('SHEET_REQUIRED', '需要指定 sheet_id（当前没有在浏览器中打开的表格）');
}

function effectiveWorksheet(txn, sheet, worksheet) {
  if (worksheet !== undefined && worksheet !== null && String(worksheet).trim() !== '') return worksheet;
  const active = txn.data.active;
  if (active && Number(active.sheet_id) === Number(sheet.id) && active.worksheet) return active.worksheet;
  return undefined;
}

function markTouched(txn, sheet) {
  const id = Number(sheet.id);
  if (txn.created.has(id) || txn.touched.has(id)) return;
  txn.baseRevs[id] = sheet.rev;
  txn.touched.add(id);
}

function meta(txn, sheet, extra = {}) {
  return {
    sheet_id: sheet.id,
    sheet_name: sheet.name,
    updated_at: sheet.updated_at,
    rev: sheet.rev,
    txn: txn.id,
    pending: true,
    ...extra
  };
}

// 把 lib/sheet 的纯函数结果写回暂存的表格对象
function finish(txn, sheet, result, extra = {}) {
  sheet.data = result.data;
  if (Number.isInteger(result.rows) && result.rows >= 1) sheet.rows = result.rows;
  if (Number.isInteger(result.cols) && result.cols >= 1) sheet.cols = result.cols;
  const active = txn.data.active;
  if (active && Number(active.sheet_id) === Number(sheet.id)) {
    const ws = result.worksheet || result.active_worksheet;
    if (ws) txn.data.active = { sheet_id: sheet.id, worksheet: ws, updated_at: isoNow() };
  }
  markTouched(txn, sheet);
  return meta(txn, sheet, { ...extra, worksheet: result.worksheet || extra.worksheet });
}

function worksheetCount(sheet) {
  const snap = sheet.data && sheet.data.snapshot;
  if (snap && snap.sheets) return Object.keys(snap.sheets).length;
  if (sheet.data && Array.isArray(sheet.data.worksheets)) return sheet.data.worksheets.length;
  return 0;
}

function listSheetsFrom(data) {
  const active = data.active;
  return data.sheets.map((s) => ({
    id: s.id,
    name: s.name,
    rows: s.rows,
    cols: s.cols,
    created_at: s.created_at,
    updated_at: s.updated_at,
    rev: s.rev,
    worksheet_count: worksheetCount(s),
    is_active: !!active && Number(active.sheet_id) === Number(s.id)
  }));
}

function uniqueName(txn, name) {
  const base = String(name === undefined || name === null ? '' : name).trim().slice(0, 64) || '未命名表格';
  const names = new Set(txn.data.sheets.map((s) => s.name));
  let finalName = base;
  let n = 2;
  while (names.has(finalName)) finalName = `${base} (${n++})`;
  return finalName;
}

async function createStagedSheet(txn, name, worksheets) {
  const id = takeId(txn);
  const finalName = uniqueName(txn, name);
  const built = ops.buildStoredData(id, finalName, worksheets);
  const now = isoNow();
  const sheet = {
    id,
    name: finalName,
    data: built.data,
    rows: built.rows,
    cols: built.cols,
    created_at: now,
    updated_at: now,
    rev: 1
  };
  txn.data.sheets.push(sheet);
  txn.created.add(id);
  return sheet;
}

// ---------- 事务内操作 ----------

const OPS = {
  set_cells(txn, args) {
    const sheet = resolveSheet(txn, args.sheet_id);
    const result = ops.setCells(sheet, {
      worksheet: effectiveWorksheet(txn, sheet, args.worksheet),
      cells: args.cells
    });
    return finish(txn, sheet, result, { written: result.written, cleared: result.cleared });
  },

  clear_range(txn, args) {
    const sheet = resolveSheet(txn, args.sheet_id);
    const result = ops.clearRange(sheet, {
      worksheet: effectiveWorksheet(txn, sheet, args.worksheet),
      range: args.range
    });
    return finish(txn, sheet, result, { cleared: result.cleared, range: result.range });
  },

  create_worksheet(txn, args) {
    const sheet = resolveSheet(txn, args.sheet_id);
    const result = ops.createWorksheet(sheet, args.name);
    return finish(txn, sheet, result, { worksheet: result.worksheet, worksheet_id: result.worksheet_id });
  },

  delete_worksheet(txn, args) {
    const sheet = resolveSheet(txn, args.sheet_id);
    const result = ops.deleteWorksheet(sheet, args.worksheet);
    return finish(txn, sheet, result, { worksheet: result.worksheet });
  },

  insert_rows(txn, args) {
    const sheet = resolveSheet(txn, args.sheet_id);
    const start = Number(args.start_row);
    if (!Number.isInteger(start) || start < 1) throw txnError('INVALID_ARGS', '行号需为从 1 开始的整数');
    const result = ops.insertRowsBefore(sheet, effectiveWorksheet(txn, sheet, args.worksheet), start - 1, args.count);
    return finish(txn, sheet, result, { count: result.count, start: result.start, worksheet: result.worksheet });
  },

  delete_rows(txn, args) {
    const sheet = resolveSheet(txn, args.sheet_id);
    const start = Number(args.start_row);
    if (!Number.isInteger(start) || start < 1) throw txnError('INVALID_ARGS', '行号需为从 1 开始的整数');
    const result = ops.deleteRows(sheet, effectiveWorksheet(txn, sheet, args.worksheet), start - 1, args.count);
    return finish(txn, sheet, result, { count: result.count, start: result.start, worksheet: result.worksheet });
  },

  insert_columns(txn, args) {
    const sheet = resolveSheet(txn, args.sheet_id);
    const start = ops.columnIndex(args.start_col);
    const result = ops.insertColumnsBefore(sheet, effectiveWorksheet(txn, sheet, args.worksheet), start, args.count);
    return finish(txn, sheet, result, { count: result.count, start: result.start, worksheet: result.worksheet });
  },

  delete_columns(txn, args) {
    const sheet = resolveSheet(txn, args.sheet_id);
    const start = ops.columnIndex(args.start_col);
    const result = ops.deleteColumns(sheet, effectiveWorksheet(txn, sheet, args.worksheet), start, args.count);
    return finish(txn, sheet, result, { count: result.count, start: result.start, worksheet: result.worksheet });
  },

  create_sheet(txn, args) {
    const id = takeId(txn);
    const name = uniqueName(txn, args.name);
    const built = ops.buildStoredData(id, name, []);
    const now = isoNow();
    const sheet = {
      id,
      name,
      data: built.data,
      rows: built.rows,
      cols: built.cols,
      created_at: now,
      updated_at: now,
      rev: 1
    };
    txn.data.sheets.push(sheet);
    txn.created.add(id);
    return meta(txn, sheet);
  },

  delete_sheet(txn, args) {
    if (args.sheet_id === undefined || args.sheet_id === null || String(args.sheet_id).trim() === '') {
      throw txnError('INVALID_ARGS', '需要指定要删除的表格 id');
    }
    const sheet = resolveSheet(txn, args.sheet_id);
    const id = Number(sheet.id);
    const wasCreated = txn.created.delete(id);
    if (!wasCreated) {
      txn.baseRevs[id] = sheet.rev;
      txn.deleted.add(id);
      txn.touched.delete(id);
    }
    txn.data.sheets = txn.data.sheets.filter((s) => Number(s.id) !== id);
    txn.data.shares = txn.data.shares.filter((s) => Number(s.sheet_id) !== id);
    if (txn.data.active && Number(txn.data.active.sheet_id) === id) txn.data.active = null;
    return { sheet_id: id, sheet_name: sheet.name, deleted: true, txn: txn.id, pending: true };
  },

  async import_spreadsheet_file(txn, args) {
    const { readSpreadsheet } = await import('./import/xlsx.js');
    const { buildImportWorksheets } = await import('./import/shared.js');
    const parsed = await readSpreadsheet(args.path);
    const worksheets = buildImportWorksheets(parsed.tables);
    if (!worksheets.length) throw txnError('IMPORT_FAILED', '文件里没有可导入的工作表');
    const sheet = await createStagedSheet(txn, args.name || parsed.name, worksheets);
    return meta(txn, sheet, {
      source_path: String(args.path),
      source_kind: parsed.kind,
      truncated: parsed.tables.some((t) => t.truncated),
      worksheets: parsed.tables.map((t, i) => ({
        name: worksheets[i].name,
        rows: worksheets[i].rows,
        cols: worksheets[i].cols,
        source_rows: t.maxR,
        source_cols: t.maxC,
        truncated: !!t.truncated
      }))
    });
  },

  async import_document_tables(txn, args) {
    const { readDocumentTables } = await import('./import/document.js');
    const { buildImportWorksheets } = await import('./import/shared.js');
    const parsed = await readDocumentTables(args.path);
    if (!parsed.tables.length) throw txnError('IMPORT_FAILED', '文件里没有检测到表格');
    let selected = parsed.tables.map((t, i) => ({ ...t, index: i + 1 }));
    if (Array.isArray(args.tables) && args.tables.length) {
      const wanted = new Set(args.tables.map((n) => Number(n)));
      selected = selected.filter((t) => wanted.has(t.index));
      if (!selected.length) throw txnError('IMPORT_FAILED', '指定的表格编号不存在：' + args.tables.join(', '));
    }
    const worksheets = buildImportWorksheets(selected.map((t) => ({ ...t, name: `表格${t.index}` })));
    const sheet = await createStagedSheet(txn, args.name || parsed.name, worksheets);
    return meta(txn, sheet, {
      source_path: String(args.path),
      source_kind: parsed.kind,
      detected_tables: parsed.tables.length,
      truncated: selected.some((t) => t.truncated),
      tables: selected.map((t, i) => ({
        index: t.index,
        name: worksheets[i].name,
        rows: worksheets[i].rows,
        cols: worksheets[i].cols,
        source_rows: t.maxR,
        source_cols: t.maxC,
        preview: t.preview || '',
        truncated: !!t.truncated
      }))
    });
  }
};

export const BATCH_OP_NAMES = Object.keys(OPS);

async function applyOp(txn, op) {
  if (!op || typeof op !== 'object' || Array.isArray(op)) {
    throw txnError('INVALID_ARGS', '操作必须是对象，例如 {"op":"set_cells", ...}');
  }
  const name = String(op.op || '').trim();
  const handler = OPS[name];
  if (!handler) throw txnError('INVALID_ARGS', `未知操作：${name || '(缺少 op)'}`);
  txn.opCount += 1;
  const index = txn.opCount;
  try {
    return await handler(txn, op);
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    const code = (error && error.code) || 'TXN_FAILED';
    txn.aborted = { code, message, index, op: name };
    throw codedError(code, message, {
      status: error && error.status,
      opIndex: index,
      op: name,
      state: STATE.TXN_ABORTED
    });
  }
}

function describeOutcome(index, result) {
  const parts = [];
  if (Number.isInteger(result.written)) parts.push('写入 ' + result.written);
  if (Number.isInteger(result.cleared)) parts.push('清除 ' + result.cleared);
  if (result.worksheet) parts.push('工作表「' + result.worksheet + '」');
  if (result.deleted) parts.push('已删除表格「' + result.sheet_name + '」');
  if (result.source_path) parts.push('导入 ' + result.source_path);
  if (Number.isInteger(result.count) && Number.isInteger(result.start)) {
    parts.push(`${result.count} 行/列（从 ${result.start} 起）`);
  }
  return parts.length ? parts.join('，') : '完成';
}

// ---------- 跨调用事务 ----------

export async function beginTransaction(agentKey, { sheet_id, ttl_seconds } = {}) {
  sweep();
  const previous = open.get(agentKey);
  if (previous) open.delete(agentKey);
  const store = getStore();
  const txn = newTxn(agentKey, 'across', ttl_seconds);
  txn.reserved = await store.reserveIds(ID_POOL_SIZE);
  open.set(agentKey, txn);
  const payload = {
    txn_id: txn.id,
    expires_at: new Date(txn.lastUsedAt + txn.ttlMs).toISOString(),
    replaced_previous: !!previous
  };
  if (sheet_id !== undefined && sheet_id !== null && String(sheet_id).trim() !== '') {
    const sheet = resolveSheet(txn, sheet_id);
    payload.sheet_id = sheet.id;
    payload.sheet_name = sheet.name;
    payload.rev = sheet.rev;
    payload.updated_at = sheet.updated_at;
  }
  return payload;
}

function requireTxn(agentKey, txnId, { allowAborted = false } = {}) {
  sweep();
  const current = open.get(agentKey);
  if (!current || !txnId || current.id !== String(txnId)) {
    throw txnError('TXN_NOT_FOUND', '事务不存在或已结束（可能已提交、回滚、超时或被新事务替换）；请重新开始事务');
  }
  if (current.aborted && !allowAborted) {
    throw txnError(current.aborted.code, `事务已作废：${current.aborted.message}`, {
      txnId: current.id,
      state: STATE.TXN_ABORTED
    });
  }
  current.lastUsedAt = Date.now();
  return current;
}

export async function txnOp(agentKey, txnId, opName, args) {
  const txn = requireTxn(agentKey, txnId);
  return applyOp(txn, { ...args, op: opName });
}

export async function txnRead(agentKey, txnId, kind, args) {
  const txn = requireTxn(agentKey, txnId);
  const base = { txn: txn.id, pending: true };
  if (kind === 'list_sheets') {
    return { sheets: listSheetsFrom(txn.data), active: txn.data.active ? { ...txn.data.active } : {}, ...base };
  }
  const sheet = resolveSheet(txn, args.sheet_id);
  if (kind === 'list_worksheets') {
    return {
      ...meta(txn, sheet, { worksheets: ops.worksheetInfo(sheet) })
    };
  }
  // read_cells
  const data = ops.readCells(sheet, {
    worksheet: effectiveWorksheet(txn, sheet, args.worksheet),
    range: args.range,
    maxCells: args.max_cells
  });
  return meta(txn, sheet, { ...data, range: data.range || '' });
}

export async function commitTransaction(agentKey, txnId) {
  const txn = requireTxn(agentKey, txnId);
  const store = getStore();
  const touched = [...txn.touched];
  const created = [...txn.created];
  const deleted = [...txn.deleted];
  if (!touched.length && !created.length && !deleted.length) {
    open.delete(agentKey);
    return { txn_id: txn.id, committed: true, sheets: [] };
  }
  try {
    const result = await store.commitStaged({
      staged: txn.data,
      baseRevs: txn.baseRevs,
      touched,
      created,
      deleted,
      active: txn.data.active
    });
    open.delete(agentKey);
    return { txn_id: txn.id, committed: true, sheets: result.sheets };
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    const code = (error && error.code) || 'TXN_CONFLICT';
    txn.aborted = { code, message, index: txn.opCount, op: 'commit' };
    throw codedError(code, message, { status: error && error.status, state: STATE.UNCHANGED, txnId: txn.id });
  }
}

export function rollbackTransaction(agentKey, txnId) {
  const current = open.get(agentKey);
  if (!current || !txnId || current.id !== String(txnId)) {
    throw txnError('TXN_NOT_FOUND', '事务不存在或已结束；无需回滚');
  }
  open.delete(agentKey);
  return { txn_id: current.id, rolled_back: true };
}

// 立即写入路径的保护：有未提交事务时拒绝绕过事务直接改数据。
export function assertNoOpenTransaction(agentKey, txnId) {
  sweep();
  const current = open.get(agentKey);
  if (!current) return;
  if (txnId && current.id === String(txnId)) return;
  if (current.aborted) {
    open.delete(agentKey);
    return;
  }
  throw txnError(
    'TXN_OPEN',
    `当前有未提交的事务 ${current.id}：本次调用的目标不明确。请给修改类工具传入 txn=${current.id}，或先调用 commit_sheet_transaction / rollback_sheet_transaction；也可以重新 begin_sheet_transaction 放弃旧事务`,
    { state: STATE.UNCHANGED, txnId: current.id }
  );
}

export function describeTransaction(agentKey) {
  sweep();
  const txn = open.get(agentKey);
  if (!txn) return null;
  return { txn_id: txn.id, aborted: txn.aborted, touched: [...txn.touched], created: [...txn.created], deleted: [...txn.deleted] };
}

export function disposeTransactions() {
  open.clear();
}

// ---------- 单次调用内的原子批量 ----------

export async function runBatch(agentKey, { ops: opList, sheet_id, expect_rev } = {}) {
  if (!Array.isArray(opList) || opList.length === 0) {
    throw txnError('INVALID_ARGS', 'ops 不能为空');
  }
  if (opList.length > 100) {
    throw txnError('INVALID_ARGS', '一次最多执行 100 个操作');
  }
  const store = getStore();
  const txn = newTxn(agentKey, 'batch');
  txn.reserved = await store.reserveIds(ID_POOL_SIZE);
  if (expect_rev !== undefined && expect_rev !== null) {
    const sheet = resolveSheet(txn, sheet_id);
    const expected = Number(expect_rev);
    if (!Number.isInteger(expected)) throw txnError('INVALID_ARGS', 'expect_rev 需为整数');
    if (sheet.rev !== expected) {
      throw revConflict(expected, sheet.rev, sheet.id);
    }
  }
  const results = [];
  try {
    for (const rawOp of opList) {
      // 批量级别的 sheet_id 作为每个操作省略 sheet_id 时的默认目标
      const op =
        rawOp && typeof rawOp === 'object' && rawOp.sheet_id === undefined && sheet_id !== undefined && sheet_id !== null
          ? { ...rawOp, sheet_id }
          : rawOp;
      results.push(await applyOp(txn, op));
    }
  } catch (error) {
    const index = error && Number.isInteger(error.opIndex) ? error.opIndex : results.length + 1;
    throw codedError(error.code || 'TXN_FAILED', error.message, {
      status: error.status,
      opIndex: index,
      op: error.op,
      state: STATE.ROLLED_BACK,
      rolledBack: true
    });
  }
  try {
    const committed = await store.commitStaged({
      staged: txn.data,
      baseRevs: txn.baseRevs,
      touched: [...txn.touched],
      created: [...txn.created],
      deleted: [...txn.deleted],
      active: txn.data.active
    });
    return {
      applied: opList.length,
      sheets: committed.sheets,
      outcomes: results.map((result, index) => ({
        index: index + 1,
        op: opList[index].op,
        detail: describeOutcome(index + 1, result)
      }))
    };
  } catch (error) {
    throw codedError(error.code || 'TXN_CONFLICT', error.message, {
      status: error.status,
      state: STATE.ROLLED_BACK,
      rolledBack: true
    });
  }
}

// 工具层使用的名字
export const applySheetBatch = runBatch;
