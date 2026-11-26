// 本地 JSON 存储：<dataDir>/store.json + settings.json。
//
// 一致性策略（对应 ACID）：
// - 原子性：每次修改都在数据副本上完成，写盘成功后才替换内存；失败则内存与磁盘都保持旧值。
// - 持久性：临时文件 fsync 后再 rename，并保留上一份 .bak；启动时主文件损坏可回退到 .bak。
// - 隔离性：所有写操作经同一队列串行；带 baseRev 的写入做乐观并发校验（版本冲突 409）。
// - 一致性：事务提交前统一校验涉及表格的 rev，任何一张被外部改过就整体拒绝。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildStoredData, normalize, toStoredV3, SHEET_START_COLS, SHEET_START_ROWS } from './sheet.js';
import { codedError, revConflict } from './errors.js';

function isoNow() {
  return new Date().toISOString();
}

function defaultData() {
  return { version: 1, nextId: 1, sheets: [], shares: [], active: null };
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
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
    const main = this.#tryRead(this.file);
    if (main.ok) {
      this.data = this.#adopt(main.value);
    } else {
      // 主文件损坏（例如写盘中途崩溃）时用上一份备份恢复，而不是清空数据。
      const backup = this.#tryRead(this.file + '.bak');
      if (backup.ok) {
        this.data = this.#adopt(backup.value);
        try {
          this.#writeJson(this.file, this.data, { backup: false });
        } catch {
          /* 恢复失败也先让内存可用，下一次写入会再尝试 */
        }
      } else {
        this.data = this.#adopt(defaultData());
      }
    }
    this.settings = { publicUrl: '', ...(this.#readJson(this.settingsFile, {}) || {}) };
    try {
      this.settings.publicUrl = normalizePublicUrl(this.settings.publicUrl);
    } catch {
      this.settings.publicUrl = '';
    }
    return this;
  }

  #adopt(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = defaultData();
    if (!Array.isArray(data.sheets)) data.sheets = [];
    if (!Array.isArray(data.shares)) data.shares = [];
    if (!Number.isInteger(data.nextId) || data.nextId < 1) {
      data.nextId = data.sheets.reduce((max, s) => Math.max(max, Number(s.id) || 0), 0) + 1;
    }
    return data;
  }

  #tryRead(file) {
    try {
      return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch {
      return { ok: false, value: null };
    }
  }

  #readJson(file, fallback) {
    const read = this.#tryRead(file);
    return read.ok ? read.value : fallback;
  }

  // 写临时文件 -> fsync -> 备份旧文件 -> rename。全程失败都不会破坏现有 store.json。
  #writeJson(file, value, { backup = true } = {}) {
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify(value);
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, text, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (backup) {
      try {
        if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
      } catch {
        /* 备份失败不阻止本次提交 */
      }
    }
    fs.renameSync(tmp, file);
  }

  // 串行执行一次修改：先改副本，写盘成功后才切换 this.data。
  // 写盘失败时内存与磁盘都保持修改前的状态，调用方收到 PERSIST_FAILED。
  mutate(fn) {
    const run = this.queue.then(() => {
      const draft = cloneJson(this.data);
      const result = fn(draft);
      try {
        this.#writeJson(this.file, draft);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw codedError('PERSIST_FAILED', '保存表格数据失败：' + message, { status: 500, cause: error });
      }
      this.data = draft;
      return result;
    });
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  // 事务/批量的快照：一次深拷贝，后续操作都在副本上完成。
  snapshotData() {
    return cloneJson(this.data);
  }

  // 事务开始时预留表格 id：持久化 nextId，回滚只会留下 id 空隙，不会撞号。
  reserveIds(count = 16) {
    const size = Math.max(1, Math.min(256, Number(count) || 16));
    return this.mutate((data) => {
      const start = data.nextId;
      data.nextId = start + size;
      return Array.from({ length: size }, (_, i) => start + i);
    });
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
      this.#writeJson(this.settingsFile, this.settings, { backup: false });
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

  // opts.baseRev：乐观并发校验；网页保存与工具写入都用它避免互相覆盖。
  updateSheet(id, patch = {}, opts = {}) {
    const baseRev = normalizeBaseRev(opts.baseRev);
    return this.mutate((data) => {
      const sheet = data.sheets.find((s) => s.id === Number(id));
      if (!sheet) throw codedError('SHEET_NOT_FOUND', '表格不存在：id=' + id, { status: 404 });
      if (baseRev !== null && baseRev !== sheet.rev) {
        throw revConflict(baseRev, sheet.rev, sheet.id);
      }
      const nextName = patch.name !== undefined ? normalizeName(patch.name) : sheet.name;
      let nextRows = sheet.rows;
      let nextCols = sheet.cols;
      let nextData = sheet.data;
      if (patch.data !== undefined) {
        if (typeof patch.data !== 'object' || patch.data === null || Array.isArray(patch.data)) {
          throw codedError('INVALID_ARGS', 'data 格式错误', { status: 400 });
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

  // 工具直接替换表格数据（工作表/行列操作已在 lib/sheet 中算好）。
  // opts.baseRev 与 updateSheet 一致：不匹配则整次写入被拒绝。
  // extra.activateWorksheet：同一次原子写入里顺带更新「当前工作表」，避免数据与活动表分两次写。
  replaceData(id, built, extra = {}, opts = {}) {
    const baseRev = normalizeBaseRev(opts.baseRev);
    return this.mutate((data) => {
      const sheet = data.sheets.find((s) => s.id === Number(id));
      if (!sheet) throw codedError('SHEET_NOT_FOUND', '表格不存在：id=' + id, { status: 404 });
      if (baseRev !== null && baseRev !== sheet.rev) {
        throw revConflict(baseRev, sheet.rev, sheet.id);
      }
      sheet.data = built.data;
      if (Number.isInteger(built.rows) && built.rows >= 1) sheet.rows = built.rows;
      if (Number.isInteger(built.cols) && built.cols >= 1) sheet.cols = built.cols;
      if (typeof extra.name === 'string' && extra.name.trim()) sheet.name = normalizeName(extra.name);
      sheet.updated_at = isoNow();
      sheet.rev = (sheet.rev || 1) + 1;
      if (extra.activateWorksheet && data.active && Number(data.active.sheet_id) === Number(sheet.id)) {
        data.active = { sheet_id: sheet.id, worksheet: String(extra.activateWorksheet), updated_at: isoNow() };
      }
      return cloneSheet(sheet);
    });
  }

  deleteSheet(id) {
    return this.mutate((data) => {
      const n = Number(id);
      const index = data.sheets.findIndex((s) => s.id === n);
      if (index < 0) throw codedError('SHEET_NOT_FOUND', '表格不存在：id=' + id, { status: 404 });
      const [removed] = data.sheets.splice(index, 1);
      data.shares = data.shares.filter((s) => s.sheet_id !== n);
      if (data.active && data.active.sheet_id === n) data.active = null;
      return { id: removed.id, name: removed.name };
    });
  }

  // 事务/批量提交：把副本中受影响的表格一次性写回。
  // 先校验所有 baseRevs，任一不匹配就整体拒绝（不写入任何一张表）。
  // touched 中的表格 rev+1（一次事务只增加一个版本号），created 的从 rev=1 开始。
  commitStaged({ staged, baseRevs = {}, touched = [], created = [], deleted = [], active } = {}) {
    const stagedById = new Map((staged && Array.isArray(staged.sheets) ? staged.sheets : []).map((s) => [Number(s.id), s]));
    const bases = new Map(Object.entries(baseRevs || {}).map(([key, value]) => [Number(key), Number(value)]));
    return this.mutate((data) => {
      const byId = new Map(data.sheets.map((s) => [Number(s.id), s]));
      for (const rawId of created) {
        const id = Number(rawId);
        if (byId.has(id)) throw codedError('TXN_CONFLICT', `提交冲突：表格 id=${id} 已被占用`, { status: 409 });
        if (!stagedById.has(id)) throw codedError('TXN_CONFLICT', `事务缺少表格 id=${id} 的数据`, { status: 409 });
      }
      const checkExisting = (rawId) => {
        const id = Number(rawId);
        const current = byId.get(id);
        if (!current) throw codedError('TXN_CONFLICT', `提交冲突：表格 id=${id} 已被删除`, { status: 409, sheetId: id });
        const base = bases.get(id);
        if (base !== undefined && current.rev !== base) {
          throw revConflict(base, current.rev, id);
        }
        return current;
      };
      for (const rawId of touched) checkExisting(rawId);
      for (const rawId of deleted) checkExisting(rawId);

      const now = isoNow();
      const summaries = [];
      const writeIds = new Set([...touched.map(Number), ...created.map(Number)]);
      for (const id of writeIds) {
        const source = stagedById.get(id);
        if (!source) throw codedError('TXN_CONFLICT', `事务缺少表格 id=${id} 的数据`, { status: 409 });
        const existing = byId.get(id);
        const next = {
          ...cloneJson(source),
          data: cloneJson(source.data),
          updated_at: now,
          rev: existing ? (existing.rev || 1) + 1 : 1
        };
        if (existing) {
          const index = data.sheets.findIndex((s) => Number(s.id) === id);
          data.sheets[index] = next;
        } else {
          data.sheets.push(next);
        }
        summaries.push({
          sheet_id: next.id,
          sheet_name: next.name,
          rev: next.rev,
          updated_at: now
        });
      }

      if (deleted.length) {
        const remove = new Set(deleted.map(Number));
        data.sheets = data.sheets.filter((s) => !remove.has(Number(s.id)));
        data.shares = data.shares.filter((s) => !remove.has(Number(s.sheet_id)));
        if (data.active && remove.has(Number(data.active.sheet_id))) data.active = null;
      }
      if (active !== undefined) data.active = active ? cloneJson(active) : null;
      return { sheets: summaries, active: data.active ? { ...data.active } : null };
    });
  }

  setActive(sheetId, worksheet) {
    return this.mutate((data) => {
      const n = Number(sheetId);
      const sheet = data.sheets.find((s) => s.id === n);
      if (!sheet) throw codedError('SHEET_NOT_FOUND', '表格不存在：id=' + sheetId, { status: 404 });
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
      if (!sheet) throw codedError('SHEET_NOT_FOUND', '表格不存在：id=' + id, { status: 404 });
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

function normalizeBaseRev(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw codedError('INVALID_ARGS', 'baseRev 需为非负整数', { status: 400 });
  return n;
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
