// 預覽頁的本機伺服器（只用 Node 內建 http，只綁 127.0.0.1，唯讀）。
// 啟動：node tools/art/serve.mjs [--port 8765]；結束：在該終端機按 Ctrl+C。
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
const arg = process.argv.indexOf('--port');
const port = arg > 0 ? Number(process.argv[arg + 1]) : 8765;

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end('method not allowed'); return; }
  const rel = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^[\\/]+/, '') || 'tools/art/preview.html';
  const full = resolve(ROOT, rel);
  const blocked = rel.split(/[\\/]/).some((p) => p === '.git' || p === 'node_modules');
  if (!full.startsWith(ROOT + sep) || blocked || !existsSync(full) || !statSync(full).isFile()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[extname(full)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : readFileSync(full));
});
server.listen(port, '127.0.0.1', () => {
  console.log(`預覽頁：http://127.0.0.1:${port}/tools/art/preview.html`);
  console.log('結束：按 Ctrl+C');
});
