// AI 表格 · Host 半。
//
// 在 DSH 的 webServer 上提供：
//   /ai-sheet/*           无 AI 的表格网页（Vite 构建产物）
//   /api/ai-sheet/*       页面与面板使用的本地 API
// 数据目录默认 <DSH_HOME>/ai-sheet，端口始终读取 webServer.getOrigin()，不写死。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import z from '@deepseek-ai/schemastery';
import { configure } from './lib/app.js';

const WEB_DIR = path.resolve(fileURLToPath(new URL('./web/', import.meta.url)));
const API_PREFIX = '/api/ai-sheet';
const APP_PREFIX = '/ai-sheet';
const MAX_BODY_BYTES = 40 * 1024 * 1024;

export const name = 'ai-sheet';
export const inject = [];

export const Config = z.object({
  dataDir: z.string().default(''),
  openInBrowser: z.boolean().default(true)
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf'
};

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON'), { status: 400 });
  }
}

function openInBrowser(url) {
  const command = process.platform === 'win32' ? 'cmd.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

// 简单路由表：方法 + 路径模式（:param 占位）
function createRouter() {
  const routes = [];
  const add = (method, pattern, handler) => {
    const names = [];
    const regex = new RegExp(
      '^' +
        pattern.replace(/\/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, key) => {
          names.push(key);
          return '/([^/]+)';
        }) +
        '$'
    );
    routes.push({ method, regex, names, handler });
  };
  const match = (method, pathname) => {
    for (const route of routes) {
      if (route.method !== method) continue;
      const m = route.regex.exec(pathname);
      if (!m) continue;
      const params = {};
      route.names.forEach((name, i) => {
        params[name] = decodeURIComponent(m[i + 1]);
      });
      return { handler: route.handler, params };
    }
    return null;
  };
  return { add, match };
}

function buildState(webServer, store, config) {
  let origin = '';
  try {
    origin = typeof webServer.getOrigin === 'function' ? webServer.getOrigin() : '';
  } catch {
    origin = '';
  }
  const autoUrl = origin ? origin + APP_PREFIX + '/' : '';
  const settings = store.getSettings();
  const url = settings.publicUrl || autoUrl;
  return {
    origin,
    autoUrl,
    url,
    publicUrl: settings.publicUrl,
    dataDir: store.dataDir,
    openInBrowser: config.openInBrowser !== false,
    ...store.publicState()
  };
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' });
    res.end();
    return;
  }
  let rel = pathname.slice(APP_PREFIX.length) || '/';
  // 只把精确的 /ai-sheet 重定向到带斜杠的根；/ai-sheet/ 直接返回 index.html
  if (rel === '') {
    res.writeHead(302, { location: APP_PREFIX + '/' });
    res.end();
    return;
  }
  if (!rel.startsWith('/')) rel = '/' + rel;
  const candidate = path.resolve(WEB_DIR, rel === '/' ? './index.html' : '.' + rel);
  const inside = candidate === WEB_DIR || candidate.startsWith(WEB_DIR + path.sep);
  if (!inside) {
    res.writeHead(403);
    res.end();
    return;
  }
  let file = candidate;
  let stat = null;
  try {
    stat = await fsp.stat(file);
  } catch {
    stat = null;
  }
  // 深链（/ai-sheet/share/xxx 等）回退 index.html
  if (!stat || !stat.isFile()) {
    if (path.extname(rel)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    file = path.join(WEB_DIR, 'index.html');
    try {
      stat = await fsp.stat(file);
    } catch {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('AI 表格页面尚未构建：请先运行 npm run build:dsh');
      return;
    }
  }
  const ext = path.extname(file).toLowerCase();
  const isIndex = path.basename(file) === 'index.html';
  const hashed = rel.startsWith('/assets/');
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': hashed && !isIndex ? 'public, max-age=31536000, immutable' : 'no-cache'
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(file).pipe(res);
}

/**
 * 注册插件。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} rawConfig
 */
export function apply(ctx, rawConfig = {}) {
  const config = { dataDir: '', openInBrowser: true, ...rawConfig };
  const store = configure({ dataDir: config.dataDir ? String(config.dataDir) : undefined });
  const log = (message) => ctx.logger?.info?.(`ai-sheet: ${message}`);
  log(`data dir ${store.dataDir}`);

  const router = createRouter();

  router.add('GET', '/state', async (req, res) => {
    sendJson(res, 200, buildState(webServerRef, store, config));
  });

  router.add('POST', '/settings', async (req, res, _params, readBody) => {
    const body = await readBody();
    store.saveSettings({ publicUrl: body.publicUrl });
    sendJson(res, 200, buildState(webServerRef, store, config));
  });

  router.add('POST', '/open', async (req, res, _params, readBody) => {
    const body = await readBody();
    const state = buildState(webServerRef, store, config);
    if (!state.url) {
      sendJson(res, 503, { error: '还没有可用的访问地址：DSH webServer 尚未就绪' });
      return;
    }
    if (config.openInBrowser === false) {
      sendJson(res, 403, { error: '插件配置已关闭浏览器打开（openInBrowser=false）', url: state.url });
      return;
    }
    let target = state.url;
    if (body && body.sheet_id !== undefined && body.sheet_id !== null && body.sheet_id !== '') {
      const sheet = store.sheetById(body.sheet_id);
      if (!sheet) {
        sendJson(res, 404, { error: '表格不存在' });
        return;
      }
      try {
        const url = new URL(state.url);
        if (!url.pathname.endsWith('/')) url.pathname += '/';
        url.searchParams.set('sheet', String(sheet.id));
        target = url.toString();
      } catch {
        target = state.url.replace(/\/+$/, '') + '/?sheet=' + encodeURIComponent(sheet.id);
      }
    }
    try {
      openInBrowser(target);
      sendJson(res, 200, { opened: true, url: target });
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error), url: target });
    }
  });

  router.add('GET', '/sheets', async (req, res) => {
    sendJson(res, 200, { sheets: store.listSheets() });
  });

  router.add('POST', '/sheets', async (req, res, _params, readBody) => {
    const body = await readBody();
    const sheet = await store.createSheet(body.name);
    sendJson(res, 200, sheet);
  });

  router.add('GET', '/sheets/:id', async (req, res, params) => {
    const sheet = store.sheetById(params.id);
    if (!sheet) throw Object.assign(new Error('表格不存在'), { status: 404 });
    sendJson(res, 200, sheet);
  });

  router.add('PUT', '/sheets/:id', async (req, res, params, readBody) => {
    const body = await readBody();
    // baseRev：网页保存时的乐观并发校验。不匹配返回 409，避免覆盖 AI/其他标签页的写入。
    const sheet = await store.updateSheet(params.id, body || {}, {
      baseRev: body && body.baseRev !== undefined ? body.baseRev : undefined
    });
    sendJson(res, 200, sheet);
  });

  router.add('DELETE', '/sheets/:id', async (req, res, params) => {
    await store.deleteSheet(params.id);
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/sheets/:id/revision', async (req, res, params) => {
    const revision = store.revision(params.id);
    if (!revision) throw Object.assign(new Error('表格不存在'), { status: 404 });
    sendJson(res, 200, revision);
  });

  router.add('POST', '/sheets/:id/share', async (req, res, params) => {
    const share = await store.share(params.id);
    sendJson(res, 200, share);
  });

  router.add('DELETE', '/sheets/:id/share', async (req, res, params) => {
    await store.unshare(params.id);
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/share/:token', async (req, res, params) => {
    const found = store.getShared(params.token);
    if (!found) throw Object.assign(new Error('分享不存在或已取消'), { status: 404 });
    const { sheet } = found;
    sendJson(res, 200, {
      updated_at: sheet.updated_at,
      sheet: { name: sheet.name, rows: sheet.rows, cols: sheet.cols, data: sheet.data }
    });
  });

  router.add('POST', '/share/:token/save-copy', async (req, res, params) => {
    const copy = await store.saveCopy(params.token);
    if (!copy) throw Object.assign(new Error('分享不存在或已取消'), { status: 404 });
    sendJson(res, 200, { id: copy.id, name: copy.name });
  });

  router.add('POST', '/active', async (req, res, _params, readBody) => {
    const body = await readBody();
    if (body.sheet_id === undefined || body.sheet_id === null || body.sheet_id === '') {
      await store.clearActive();
      sendJson(res, 200, { active: null });
      return;
    }
    const active = await store.setActive(body.sheet_id, body.worksheet);
    sendJson(res, 200, { active });
  });

  // webServer 引用在 inject 回调里赋值，供 buildState 读取实时 origin
  let webServerRef = null;

  const disposeInject = ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer;
    webServerRef = webServer;

    webCtx.effect(
      () =>
        webServer.register({
          kind: 'prefix',
          path: APP_PREFIX,
          handler: async (req, res) => {
            try {
              const pathname = new URL(req.url ?? '/', 'http://x').pathname;
              await serveStatic(req, res, pathname);
            } catch (error) {
              ctx.logger?.warn?.(error instanceof Error ? error : new Error(String(error)));
              if (!res.headersSent) {
                res.writeHead(500);
                res.end();
              } else {
                res.destroy();
              }
            }
          }
        }),
      'ai-sheet: static app'
    );

    webCtx.effect(
      () =>
        webServer.register({
          kind: 'prefix',
          path: API_PREFIX,
          handler: async (req, res) => {
            const pathname = new URL(req.url ?? '/', 'http://x').pathname;
            const subPath = pathname.slice(API_PREFIX.length) || '/';
            const matched = router.match(req.method || 'GET', subPath);
            if (!matched) {
              sendJson(res, 404, { error: '接口不存在：' + req.method + ' ' + subPath });
              return;
            }
            try {
              await matched.handler(req, res, matched.params, () => readJsonBody(req));
            } catch (error) {
              const status = error && Number.isInteger(error.status) ? error.status : 400;
              if (status >= 500) ctx.logger?.warn?.(error instanceof Error ? error : new Error(String(error)));
              if (!res.headersSent) {
                const payload = { error: error instanceof Error ? error.message : String(error) };
                if (error && error.code) payload.code = error.code;
                if (error && error.currentRev !== undefined) payload.currentRev = error.currentRev;
                sendJson(res, status, payload);
              } else {
                res.destroy();
              }
            }
          }
        }),
      'ai-sheet: api routes'
    );

    try {
      log(`app at ${buildState(webServer, store, config).autoUrl}`);
    } catch {
      /* origin 在 listen 前可能不可读 */
    }
  });

  return () => {
    try {
      disposeInject?.();
    } catch {
      /* 忽略 */
    }
  };
}

Object.defineProperties(apply, {
  name: { value: name },
  inject: { value: inject },
  Config: { value: Config }
});

export default apply;
