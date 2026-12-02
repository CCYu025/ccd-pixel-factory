// 預覽頁的本機伺服器（只用 Node 內建 http，只綁 127.0.0.1，唯讀，只提供白名單內的檔案）。
// 啟動：node tools/art/serve.mjs [--port 8765]；結束：在該終端機按 Ctrl+C。
// verify 會 import 本模組的 startServer，用隨機埠自己啟動一份來測試擋下的請求。
import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
// 白名單（小寫、以 / 分隔、相對於 repo 根）：目錄以 / 結尾，檔案為完整路徑；其餘一律 404
const ALLOW_DIRS = ['tools/art/', 'src/', 'data/', 'assets/'];
const ALLOW_FILES = ['art/manifest.json', 'art/raw/d4/d4-b.png', 'index.html'];
// 副檔名白名單：目錄放行之外再擋一層（.env、備份檔等一律不送）
const ALLOW_EXT = new Set(['.html', '.js', '.json', '.png', '.css', '.woff2']);

/** 把請求路徑轉成相對路徑；不合格（含 : 或 ~、空段、.、..、.git 開頭、或不在白名單）回傳 null。 */
export function resolveRequest(rawPath) {
  let p;
  try { p = decodeURIComponent(rawPath); } catch { return null; }
  if (p === '/') p = '/tools/art/preview.html';
  if (!p.startsWith('/') || p.includes('\\') || p.includes('\0')) return null;
  const segs = p.slice(1).split('/');
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..' || s.includes(':') || s.includes('~')) return null;
    if (s.toLowerCase().startsWith('.git')) return null;
  }
  if (segs.some((s) => s.startsWith('.'))) return null; // 任何點開頭的目錄或檔名一律不送
  const last = segs[segs.length - 1].toLowerCase();
  if (/\.local(\.|$)/.test(last)) return null; // *.local.* 一律不送
  if (!ALLOW_EXT.has(extname(last))) return null;
  const lower = segs.join('/').toLowerCase();
  if (!(ALLOW_FILES.includes(lower) || ALLOW_DIRS.some((d) => lower.startsWith(d)))) return null;
  return segs.join('/');
}

export function startServer(port = 8765) {
  const server = createServer((req, res) => {
    const deny = (code, msg) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(msg); };
    const addr = server.address();
    const okHost = [`127.0.0.1:${addr.port}`, `localhost:${addr.port}`];
    if (!okHost.includes(String(req.headers.host || '').toLowerCase())) { deny(421, 'bad host'); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { deny(405, 'method not allowed'); return; }
    const rel = resolveRequest(new URL(req.url, 'http://x').pathname);
    if (!rel) { deny(404, 'not found'); return; }
    const full = resolve(ROOT, rel);
    if (!existsSync(full) || !statSync(full).isFile()) { deny(404, 'not found'); return; }
    const real = realpathSync(full);
    if (!real.startsWith(realpathSync(ROOT) + sep)) { deny(404, 'not found'); return; }
    res.writeHead(200, { 'content-type': MIME[extname(full).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : readFileSync(real));
  });
  return new Promise((ok, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', () => ok(server)); });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv.indexOf('--port');
  const port = arg > 0 ? Number(process.argv[arg + 1]) : 8765;
  const server = await startServer(port);
  console.log(`預覽頁：http://127.0.0.1:${server.address().port}/tools/art/preview.html`);
  console.log('結束：按 Ctrl+C');
}
