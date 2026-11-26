// 本地 JSON 存储：<dataDir>/store.json + settings.json。
// 单用户、原子写、写操作串行，避免工具与网页并发保存互相覆盖。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildStoredData, normalize, toStoredV3, SHEET_START_COLS, SHEET_START_ROWS } from './sheet.js';

function isoNow() {
  return new Date().toISOString();
}

function defaultData() {
  return { version: 1, nextId: 1, sheets: [], shares: [], active: null };
}

function normalizeName(name) {
  const value = String(name === undefined || name === null ? '' : name).trim();
  return value.slice(0, 64) || '未命名表格';
}

// 允许留空（自动）或一个指向 /ai-sheet/ 的 http(s) 地址。
// 覆盖只影响浏览器打开/复制，不改变 DSH 的 webServer 端口。
export function normalizePublicUrl(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (raw === '') return '';
  if (raw.length > 2048) throw new Error('地址过长（最多 2048 字符）');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('地址需要是完整的 http(s) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('地址只支持 http 或 https');
  const pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname === '') parsed.pathname = '/ai-sheet';
  else if (!/\/ai-sheet$/.test(pathname)) {
    throw new Error('地址需要指向 /ai-sheet/ 应用路径（例如 http://host:port/ai-sheet/）');
  } else parsed.pathname = pathname;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/, '');
}

export class SheetStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'store.json');
    this.settingsFile = path.join(dataDir, 'settings.json');
    this.data = defaultData();
    this.settings = { publicUrl: '' };
    this.queue = Promise.resolve();
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.data = this.#readJson(this.file, defaultData());
    if (!this.data || typeof this.data !== 'object') this.data = defaultData();
    if (!Array.isArray(this.data.sheets)) this.data.sheets = [];
    if (!Array.isArray(this.data.shares)) this.data.shares = [];
    if (!Number.isInteger(this.data.nextId) || this.data.nextId < 1) {
      this.data.nextId = this.data.sheets.reduce((max, s) => Math.max(max, Number(s.id) || 0), 0) + 1;
    }
    this.settings = { publicUrl: '', ...(this.#readJson(this.settingsFile, {}) || {}) };
    try {
      this.settings.publicUrl = normalizePublicUrl(this.settings.publicUrl);
    } catch {
      this.settings.publicUrl = '';
    }
    return this;
  }

  #readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  #writeJson(file, value) {
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
    fs.renameSync(tmp, file);
  }

  #persist() {
    this.#writeJson(this.file, this.data);
  }

  // 串行执行一次修改；fn 内同步修改 this.data 并返回结果
  mutate(fn) {
    const run = this.queue.then(() => {
      const result = fn(this.data);
      this.#persist();
      return result;
    });
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  // ---- 读取 ----

  sheetById(id) {
    const n = Number(id);
    if (!Number.isInteger(n)) return null;
    return this.data.sheets.find((s) => s.id === n) || null;
  }

  listSheets() {
    const active = this.data.active;
    return this.data.sheets.map((s) => ({
      id: s.id,
      name: s.name,
      rows: s.rows,
      cols: s.cols,
      created_at: s.created_at,
      updated_at: s.updated_at,
      rev: s.rev,
      worksheet_count: worksheetCount(s),
      is_active: !!active && active.sheet_id === s.id
    }));
  }

  revision(id) {
    const sheet = this.sheetById(id);
    if (!sheet) return null;
    return { id: sheet.id, rev: sheet.rev, updated_at: sheet.updated_at };
  }

  getActive() {
    return this.data.active ? { ...this.data.active } : null;
  }

  activeSummary() {
    const active = this.data.active;
    if (!active) return null;
    const sheet = this.sheetById(active.sheet_id);
    if (!sheet) return null;
    let worksheets = [];
    let current = null;
    try {
      const norm = normalize(sheet.data, sheet.rows, sheet.cols);
      worksheets = norm.worksheets.map((w) => ({ name: w.name, rows: w.rows, cols: w.cols, active: w.id === norm.activeWsId }));
      current =
        norm.worksheets.find((w) => w.name === active.worksheet) ||
        norm.worksheets.find((w) => w.id === norm.activeWsId) ||
        norm.worksheets[0];
    } catch {
      return { sheet_id: sheet.id, sheet_name: sheet.name, worksheet: active.worksheet || '', error: '表格数据损坏' };
    }
    return {
      sheet_id: sheet.id,
      sheet_name: sheet.name,
      worksheet: current ? current.name : active.worksheet || '',
      worksheet_rows: current ? current.rows : sheet.rows,
      worksheet_cols: current ? current.cols : sheet.cols,
      worksheet_count: worksheets.length,
      worksheets,
      reported_at: active.updated_at || null
    };
  }

  getSettings() {
    return { ...this.settings };
  }

  saveSettings(patch = {}) {
    if (patch && Object.hasOwn(patch, 'publicUrl')) {
      this.settings.publicUrl = normalizePublicUrl(patch.publicUrl);
      this.#writeJson(this.settingsFile, this.settings);
    }
    return this.getSettings();
  }

  // ---- 修改 ----

  createSheet(name, worksheets) {
    return this.mutate((data) => {
      const finalName = normalizeName(name);
      const id = data.nextId++;
      const built = buildStoredData(id, finalName, worksheets);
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
      data.sheets.push(sheet);
      return cloneSheet(sheet);
    });
  }

  // 导入/复制用：在现有名称中自动去重
  createUniqueSheet(name, worksheets) {
    const base = normalizeName(name);
    const names = new Set(this.data.sheets.map((s) => s.name));
    let finalName = base;
    let n = 2;
    while (names.has(finalName)) finalName = `${base} (${n++})`;
    return this.createSheet(finalName, worksheets);
  }

  updateSheet(id, patch = {}) {
    return this.mutate((data) => {
      const sheet = data.sheets.find((s) => s.id === Number(id));
      if (!sheet) throw Object.assign(new Error('表格不存在'), { status: 404 });
      const nextName = patch.name !== undefined ? normalizeName(patch.name) : sheet.name;
      let nextRows = sheet.rows;
      let nextCols = sheet.cols;
      let nextData = sheet.data;
      if (patch.data !== undefined) {
        if (typeof patch.data !== 'object' || patch.data === null || Array.isArray(patch.data)) {
          throw Object.assign(new Error('data 格式错误'), { status: 400 });
        }
        const converted = toStoredV3({ ...sheet, name: nextName }, patch.data);
        nextData = converted.data;
        nextRows = converted.rows;
        nextCols = converted.cols;
      } else {
        if (Number.isInteger(patch.rows) && patch.rows >= 1) nextRows = Math.min(patch.rows, 1048576);
        if (Number.isInteger(patch.cols) && patch.cols >= 1) nextCols = Math.min(patch.cols, 16384);
      }
      sheet.name = nextName;
      sheet.data = nextData;
      sheet.rows = nextRows;
      sheet.cols = nextCols;
      sheet.updated_at = isoNow();
      sheet.rev = (sheet.rev || 1) + 1;
      return cloneSheet(sheet);
    });
  }

  // 工具直接替换表格数据（工作表/行列操作已在 lib/sheet 中算好）
  replaceData(id, built, extra = {}) {
    return this.mutate((data) => {
      const sheet = data.sheets.find((s) => s.id === Number(id));
      if (!sheet) throw Object.assign(new Error('表格不存在'), { status: 404 });
      sheet.data = built.data;
      if (Number.isInteger(built.rows) && built.rows >= 1) sheet.rows = built.rows;
      if (Number.isInteger(built.cols) && built.cols >= 1) sheet.cols = built.cols;
      if (typeof extra.name === 'string' && extra.name.trim()) sheet.name = normalizeName(extra.name);
      sheet.updated_at = isoNow();
      sheet.rev = (sheet.rev || 1) + 1;
      return cloneSheet(sheet);
    });
  }

  deleteSheet(id) {
    return this.mutate((data) => {
      const n = Number(id);
      const index = data.sheets.findIndex((s) => s.id === n);
      if (index < 0) throw Object.assign(new Error('表格不存在'), { status: 404 });
      const [removed] = data.sheets.splice(index, 1);
      data.shares = data.shares.filter((s) => s.sheet_id !== n);
      if (data.active && data.active.sheet_id === n) data.active = null;
      return { id: removed.id, name: removed.name };
    });
  }

  setActive(sheetId, worksheet) {
    return this.mutate((data) => {
      const n = Number(sheetId);
      const sheet = data.sheets.find((s) => s.id === n);
      if (!sheet) throw Object.assign(new Error('表格不存在'), { status: 404 });
      let wsName = String(worksheet || '').trim();
      if (!wsName) {
        try {
          const norm = normalize(sheet.data, sheet.rows, sheet.cols);
          wsName = (norm.worksheets.find((w) => w.id === norm.activeWsId) || norm.worksheets[0]).name;
        } catch {
          wsName = '';
        }
      }
      data.active = { sheet_id: n, worksheet: wsName, updated_at: isoNow() };
      return { ...data.active };
    });
  }

  clearActive() {
    return this.mutate((data) => {
      data.active = null;
      return null;
    });
  }

  // ---- 分享 ----

  share(id) {
    return this.mutate((data) => {
      const n = Number(id);
      const sheet = data.sheets.find((s) => s.id === n);
      if (!sheet) throw Object.assign(new Error('表格不存在'), { status: 404 });
      let share = data.shares.find((s) => s.sheet_id === n);
      if (!share) {
        share = { token: crypto.randomBytes(12).toString('base64url'), sheet_id: n, created_at: isoNow() };
        data.shares.push(share);
      }
      return { token: share.token, url: '/ai-sheet/share/' + share.token };
    });
  }

  unshare(id) {
    return this.mutate((data) => {
      const n = Number(id);
      data.shares = data.shares.filter((s) => s.sheet_id !== n);
      return { ok: true };
    });
  }

  getShared(token) {
    const share = this.data.shares.find((s) => s.token === token);
    if (!share) return null;
    const sheet = this.sheetById(share.sheet_id);
    if (!sheet) return null;
    return { share, sheet };
  }

  saveCopy(token) {
    const found = this.getShared(token);
    if (!found) return null;
    const source = found.sheet;
    return this.mutate((data) => {
      const base = source.name + '（副本）';
      const names = new Set(data.sheets.map((s) => s.name));
      let finalName = base;
      let n = 2;
      while (names.has(finalName)) finalName = `${base} (${n++})`;
      const id = data.nextId++;
      // 完整复制（含全部工作表、快照与样式），只换工作簿 id/名称
      const copy = JSON.parse(JSON.stringify(source.data));
      if (copy && copy.snapshot) {
        copy.snapshot.id = 'wb-' + id;
        copy.snapshot.name = finalName;
      }
      const now = isoNow();
      const sheet = {
        id,
        name: finalName,
        data: copy,
        rows: source.rows,
        cols: source.cols,
        created_at: now,
        updated_at: now,
        rev: 1
      };
      data.sheets.push(sheet);
      return cloneSheet(sheet);
    });
  }

  // 供 /state 使用
  publicState() {
    return {
      sheets: this.listSheets(),
      count: this.data.sheets.length,
      active: this.activeSummary(),
      settings: this.getSettings()
    };
  }
}

function worksheetCount(sheet) {
  const snap = sheet.data && sheet.data.snapshot;
  if (snap && snap.sheets) return Object.keys(snap.sheets).length;
  if (sheet.data && Array.isArray(sheet.data.worksheets)) return sheet.data.worksheets.length;
  return 0;
}

function cloneSheet(sheet) {
  return { ...sheet, data: JSON.parse(JSON.stringify(sheet.data)) };
}

export { SHEET_START_ROWS, SHEET_START_COLS };
