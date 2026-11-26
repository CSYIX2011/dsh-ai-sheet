// 单元格地址工具：A1 记法与行列索引互转（与 client/src/utils/cells.js 保持一致）

// Excel 的硬上限，parseAddr 用它拒绝越界地址（例如 A0、XFE1）。
export const ADDR_MAX_ROWS = 1048576;
export const ADDR_MAX_COLS = 16384;

// 0-based 列号 -> 列名（0=A, 25=Z, 26=AA）
export function colLabel(c) {
  let s = '';
  let n = c + 1;
  while (n > 0) {
    n -= 1;
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26);
  }
  return s;
}

// 0-based 行列 -> "A1"
export const addr = (r, c) => colLabel(c) + (r + 1);

// "A1" -> { r, c }（0-based）；非法或越界返回 null。
// 行号从 1 开始，列最多 XFD：A0、A1048577、XFE1 都视为非法，而不是静默算成负下标。
export function parseAddr(a) {
  const m = /^([A-Za-z]{1,3})(\d+)$/.exec(String(a).trim());
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64;
  const r = parseInt(m[2], 10) - 1;
  const col = c - 1;
  if (r < 0 || r >= ADDR_MAX_ROWS) return null;
  if (col < 0 || col >= ADDR_MAX_COLS) return null;
  return { r, c: col };
}

// "A1:C10" 或 "A1" -> { r1, r2, c1, c2 }（0-based，含边界），非法返回 null。
// 多余的分段（如 "A1:B2:C3"）也判为非法，避免只取前两段造成误解。
export function parseRange(range) {
  const parts = String(range).trim().split(':');
  if (parts.length > 2 || parts.length === 0) return null;
  if (parts.some((part) => part.trim() === '')) return null;
  const p1 = parseAddr(parts[0]);
  if (!p1) return null;
  const p2 = parts[1] ? parseAddr(parts[1]) : p1;
  if (!p2) return null;
  return {
    r1: Math.min(p1.r, p2.r),
    r2: Math.max(p1.r, p2.r),
    c1: Math.min(p1.c, p2.c),
    c2: Math.max(p1.c, p2.c)
  };
}

// 选区描述文本："A1" 或 "A1:C3"
export function selLabel(sel) {
  const a = addr(sel.r1, sel.c1);
  if (sel.r1 === sel.r2 && sel.c1 === sel.c2) return a;
  return a + ':' + addr(sel.r2, sel.c2);
}
