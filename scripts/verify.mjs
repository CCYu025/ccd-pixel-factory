// 一鍵驗證：npm run verify
// 輸出 JSON（{pass, checks:[{id, pass, detail}]}）到 stdout，並寫入 verify-result.json；結束碼反映結果。
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Browser, Page } from './lib/cdp.mjs';
import { validate } from './lib/validate.mjs';
import { entriesFromTerms, loadLocalTerms, parseHashFile, scanRepo, scanText } from './lib/scan.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const json = (rel) => JSON.parse(read(rel));

const checks = [];
const add = (id, pass, detail) => checks.push({ id, pass: !!pass, detail });
async function guard(id, fn) {
  try { await fn(); } catch (err) { add(id, false, `例外：${err.message}`); }
}

// ---------- 靜態伺服器 ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
function serve() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let rel = normalize(decodeURIComponent(url.pathname)).replace(/^[\\/]+/, '');
    if (rel === '') rel = 'index.html';
    const full = resolve(ROOT, rel);
    if (!full.startsWith(ROOT + sep) || !existsSync(full) || rel.startsWith('.git') || rel.startsWith('node_modules')) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(full)] || 'application/octet-stream' });
    res.end(readFileSync(full));
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, origin: `http://127.0.0.1:${server.address().port}` })));
}

const PALETTE_HEX = (await import(pathToFileURL(join(ROOT, 'src/palette.js')).href)).PALETTE;
const stats = await import(pathToFileURL(join(ROOT, 'src/stats.js')).href);

const events = json('data/events.json');
const numbers = json('data/numbers.json');
const schema = json('data/schema.json');

// ============================================================
// L1-1 事件資料符合 schema
// ============================================================
await guard('L1-1 events-schema', () => {
  const errs = [...validate(schema.events, events), ...validate(schema.numbers, numbers)];
  const n30 = events.filter((e) => e.d >= 1 && e.d <= 30).length;
  const ids = new Set(events.map((e) => e.id));
  const probs = [...errs];
  if (events.length !== 33) probs.push(`事件應為 33 件，實際 ${events.length}`);
  if (n30 !== 27) probs.push(`D1–D30 應為 27 件，實際 ${n30}`);
  if (ids.size !== events.length) probs.push('事件 id 重複');
  add('L1-1 events-schema', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `共 ${events.length} 件；D1–D30 ${n30} 件；schema 錯誤 0`);
});

// ============================================================
// L1-2 計分板由事件計算（對照 storyboards-review-v3 第 7 節）
// ============================================================
const ORDER = ['1F', 'B1', 'B2', 'B2B3', 'B3', 'other', 'unknown'];
const EXPECT = {
  30: [14, 4, 1, 3, 0, 3, 2],
  40: [16, 6, 1, 3, 0, 3, 4],
};
await guard('L1-2 scoreboard', () => {
  const probs = [];
  const detail = [];
  for (const dMax of [30, 40]) {
    const sb = stats.computeScoreboard(events, dMax);
    const got = ORDER.map((k) => sb.counts[k]);
    detail.push(`D1–D${dMax}＝${got.join('/')}（合計 ${sb.total}）`);
    if (got.join() !== EXPECT[dMax].join()) probs.push(`D1–D${dMax} 應為 ${EXPECT[dMax].join('/')}，實際 ${got.join('/')}`);
  }
  const sb30 = stats.computeScoreboard(events, 30);
  const pct = Math.round((18 / 27) * 100);
  detail.push(`1F+B1 占比＝${sb30.hardwarePct}%`);
  if (sb30.hardwarePct !== pct) probs.push(`占比應為 ${pct}%，實際 ${sb30.hardwarePct}%`);
  const mj = stats.computeMisjudge(events, 30);
  detail.push(`誤判 ${mj.total}＝資料 ${mj.viaData}＋送料 ${mj.viaFeed}`);
  if (mj.total !== 5 || mj.viaData !== 4 || mj.viaFeed !== 1) probs.push(`論點 2 應為 5＝4＋1，實際 ${mj.total}＝${mj.viaData}＋${mj.viaFeed}`);
  add('L1-2 scoreboard', probs.length === 0, probs.length ? probs.join('；') : detail.join('；'));
});

// ============================================================
// L1-3 tier 與出處相符；畫面上每個數字都來自資料；場景字串不得有裸數字
// ============================================================
function stringLiterals(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 2; continue; }
    if (c === '\'' || c === '"') {
      let j = i + 1; let s = '';
      while (j < src.length && src[j] !== c) { if (src[j] === '\\') j += 1; s += src[j]; j += 1; }
      out.push(s); i = j + 1; continue;
    }
    if (c === '`') {
      let j = i + 1; let s = '';
      while (j < src.length && src[j] !== '`') {
        if (src[j] === '$' && src[j + 1] === '{') { let d = 1; j += 2; while (j < src.length && d > 0) { if (src[j] === '{') d += 1; if (src[j] === '}') d -= 1; j += 1; } s += ' '; continue; }
        if (src[j] === '\\') j += 1;
        s += src[j]; j += 1;
      }
      out.push(s); i = j + 1; continue;
    }
    i += 1;
  }
  return out;
}
const TOKENS = /(1F|B[123]|D\d+)/g; // 白名單：樓層代號與 D 序號
const bareDigits = (s) => {
  // 白名單：px 尺寸、色碼、Canvas 脈絡名稱（2d）、HTML 標題標籤（h1–h6）
  if (/px\b/.test(s) || /^#[0-9a-fA-F]{6}$/.test(s) || s === '2d' || /^h[1-6]$/.test(s)) return false;
  return /\d/.test(s.replace(TOKENS, ''));
};
const TIER_OK = schema.tierSources;
const tierMatches = (tier, source) => (TIER_OK[tier] || []).includes(source);

await guard('L1-3a tier-source', () => {
  const bad = Object.entries(numbers).filter(([, n]) => !tierMatches(n.tier, n.source)).map(([k, n]) => `${k}(${n.tier}/${n.source})`);
  const badEv = events.filter((e) => !['log', 'screenshot', 'manual'].includes(e.sourceType)).map((e) => e.id);
  add('L1-3a tier-source', bad.length + badEv.length === 0, bad.length + badEv.length ? `不符：${[...bad, ...badEv].join('、')}` : `numbers ${Object.keys(numbers).length} 筆，tier 與出處皆相符（solid 僅對應 screenshot）`);
});
await guard('L1-3b scene-bare-digits', async () => {
  const files = readdirSync(join(ROOT, 'src')).filter((f) => f.endsWith('.js') && f !== 'glyphs.js');
  const offenders = [];
  // 數字字面量被轉成字串的寫法：String(<數字>)、${<數字>}、<數字> + ''、textContent = <數字>、<數字>.toString 等
  const CONVERSIONS = [
    /String\(\s*-?\d/, /\$\{\s*-?\d+(?:\.\d+)?\s*\}/, /\b\d+(?:\.\d+)?\s*\+\s*(?:''|"")/, /(?:''|"")\s*\+\s*-?\d/,
    /textContent\s*=\s*-?\d/, /\d\)?\.toString\(/, /\b(?:tiny|segText|segNum|lbl)\(\s*-?\d/, /\.toFixed\(/,
  ];
  for (const f of files) {
    const src = read(`src/${f}`);
    for (const s of stringLiterals(src)) if (bareDigits(s)) offenders.push(`${f}:「${s.slice(0, 24)}」`);
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const re of CONVERSIONS) { const m = code.match(re); if (m) offenders.push(`${f}:數字轉字串 ${m[0].slice(0, 20)}`); }
  }
  add('L1-3b scene-bare-digits', offenders.length === 0, offenders.length ? `裸數字字串 ${offenders.length} 個：${offenders.slice(0, 5).join('、')}` : `掃描 ${files.length} 個 src 檔，裸數字字串 0 個（白名單：樓層代號、D 序號、px、色碼）`);
});

// ============================================================
// L1-4 去識別化
// ============================================================
await guard('L1-4 deidentify', () => {
  const hashFile = join(ROOT, 'scripts/sensitive.sha256');
  if (!existsSync(hashFile)) { add('L1-4 deidentify', false, '缺少 scripts/sensitive.sha256'); return; }
  const text = readFileSync(hashFile, 'utf8');
  const { hits, files, terms } = scanRepo(ROOT, text);
  const entries = parseHashFile(text);
  // repo 內的雜湊只准是通用規則：非 path 類或過短（可被字典還原）的一律不准
  const weak = entries.filter((e) => e.cls !== 'path' || e.len < 7);
  const ok = hits.length === 0 && terms > 0 && weak.length === 0;
  add('L1-4 deidentify', ok, weak.length ? `repo 雜湊檔含不該公開的條目 ${weak.length} 筆（專有名詞或過短）` : hits.length ? `命中 ${hits.length} 處：${hits.slice(0, 5).map((h) => `${h.file}[${h.kind}]`).join('、')}` : `掃描 ${files} 個檔案、${terms} 筆通用雜湊與格式規則，命中 0（含個人路徑類）`);
});
await guard('L1-4b local-names', () => {
  const local = loadLocalTerms();
  if (!local) {
    checks.push({ id: 'L1-4b local-names', pass: true, skipped: true, detail: '略過：此機器沒有本機名稱清單（例如在 CI）。專有名詞只存在本機，不進 repo。' });
    return;
  }
  const { hits, files } = scanRepo(ROOT, readFileSync(join(ROOT, 'scripts/sensitive.sha256'), 'utf8'), entriesFromTerms(local));
  const localHits = hits.filter((h) => h.kind === 'hash:local');
  add('L1-4b local-names', local.length > 0 && localHits.length === 0, localHits.length ? `命中本機名稱 ${localHits.length} 處：${localHits.slice(0, 5).map((h) => h.file).join('、')}` : `以 ${local.length} 個本機專有名詞（明文只在本機）掃描 ${files} 個檔案與檔名，命中 0`);
});

// ============================================================
// L1-4c 掃描器自我測試：L2 漏網的七種寫法都必須被抓到；乾淨文字不能被誤報
// （測試字串在執行時組合，不把可被命中的字面寫在原始碼裡，否則掃描器會掃到自己）
// ============================================================
await guard('L1-4c scanner-selftest', () => {
  const dummy = ['測試', '人名', '甲'].join('');
  const entries = entriesFromTerms([dummy]);
  const b64 = (str, pad) => Buffer.from(`${pad}${str}`, 'utf8').toString('base64');
  const cases = [
    ['國字日期（月）', ['十', '月', '二十八', '日'].join('')],
    ['國字日期（日）', ['二十', '八', '日'].join('')],
    ['日在前月在後的斜線', [28, 10].join('/')],
    ['月在前日在後的斜線', [10, 28].join('/')],
    ['個人 email', ['someone', ['gmail', 'com'].join('.')].join('@')],
    ['名稱夾底線', Array.from(dummy).join('_')],
    ['名稱夾空白與底線', Array.from(dummy).join(' _ ')],
    ['base64（對齊 0）', `x = "${b64(dummy, '')}"`],
    ['base64（對齊 1）', `x = "${b64(dummy, 'a')}"`],
    ['base64（對齊 2）', `x = "${b64(dummy, 'ab')}"`],
    ['base64（網址安全）', b64(dummy, 'abc').replace(/\+/g, '-').replace(/\//g, '_')],
    ['全形與零寬字元', Array.from(dummy).join('​')],
  ];
  const clean = [
    ['乾淨：樓層與 D 序號', 'D26 1F B1 1F+B1 D1-D30'],
    ['乾淨：日誌歸類', '日誌歸類 根因計分板 件誤判'],
    ['乾淨：noreply 位址', ['noreply', ['anthropic', 'com'].join('.')].join('@')],
    ['乾淨：一般程式碼', 'const q = (t * 0.8) % 1; r(x, y, 9, 15, 12);'],
  ];
  const probs = [];
  for (const [name, text] of cases) if (scanText('selftest', text, entries).length === 0) probs.push(`沒抓到：${name}`);
  for (const [name, text] of clean) { const h = scanText('selftest', text, entries); if (h.length) probs.push(`誤報：${name}（${h[0].kind}）`); }
  add('L1-4c scanner-selftest', probs.length === 0, probs.length ? probs.join('；') : `${cases.length} 種漏網寫法全數被抓到，${clean.length} 個乾淨樣本零誤報`);
});

// ============================================================
// L1-4d workflow 與 Pages 守門：權限、觸發條件、固定版本、發佈清單
// ============================================================
await guard('L1-4d workflow-guard', () => {
  const probs = [];
  const rd = (f) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n'); // Windows 工作樹可能是 CRLF
  const dir = join(ROOT, '.github/workflows');
  const files = existsSync(dir) ? readdirSync(dir).sort() : [];
  if (files.join() !== 'pages.yml,verify.yml') probs.push(`workflow 檔案應只有 pages.yml、verify.yml，實際：${files.join('、') || '（無）'}`);
  const perms = (txt) => {
    const m = txt.match(/^permissions:\s*\n((?:[ \t]+\S.*\n?)+)/m);
    return m ? m[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean).sort().join('|') : null;
  };
  for (const f of files) {
    const txt = rd(join(dir, f));
    if (/pull_request_target|workflow_run|self-hosted/.test(txt)) probs.push(`${f} 含高風險觸發或 runner`);
    if (/secrets\./.test(txt)) probs.push(`${f} 引用 secrets`);
    for (const u of txt.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      if (!/@[0-9a-f]{40}\b/.test(u[1]) && !u[1].startsWith('./')) probs.push(`${f} 的 ${u[1].split('@')[0]} 未固定到完整 commit`);
    }
    if (/\$\{\{\s*github\.(?:event|head_ref)/.test(txt)) probs.push(`${f} 在腳本中直接展開 github.event（注入風險）`);
  }
  const pagesTxt = existsSync(join(dir, 'pages.yml')) ? rd(join(dir, 'pages.yml')) : '';
  const verifyTxt = existsSync(join(dir, 'verify.yml')) ? rd(join(dir, 'verify.yml')) : '';
  if (perms(pagesTxt) !== 'contents: read|id-token: write|pages: write') probs.push(`pages.yml 權限不是預期的三項：${perms(pagesTxt)}`);
  if (perms(verifyTxt) !== 'contents: read') probs.push(`verify.yml 權限應只有 contents: read：${perms(verifyTxt)}`);
  if (!/^on:\s*\n\s+push:\s*\n\s+branches:\s*\[main\]\s*\n\s+workflow_dispatch:\s*$/m.test(pagesTxt)) probs.push('pages.yml 觸發條件應只有 push 到 main 與手動');
  // Pages 發佈清單：只複製站台檔案
  const cps = [...pagesTxt.matchAll(/^\s*cp\s+(?:-\w+\s+)?(.+?)\s+_site\/?\s*$/gm)];
  const SITE = ['index.html', 'src', 'data', 'assets'];
  if (cps.length !== 1) probs.push(`pages.yml 應有且只有一行 cp 到 _site，實際 ${cps.length} 行`);
  else {
    const list = cps[0][1].split(/\s+/);
    if (list.join() !== SITE.join()) probs.push(`Pages 發佈清單應為 ${SITE.join(' ')}，實際：${list.join(' ')}`);
  }
  const pubExt = new Set(['.html', '.js', '.css', '.json', '.woff2', '.txt']);
  const walkPub = (rel) => {
    const full = join(ROOT, rel);
    if (statSync(full).isDirectory()) return readdirSync(full).flatMap((n) => walkPub(`${rel}/${n}`));
    return [rel];
  };
  const pub = SITE.flatMap((p) => (existsSync(join(ROOT, p)) ? walkPub(p) : []));
  const oddExt = pub.filter((f) => !pubExt.has(extname(f).toLowerCase()));
  if (oddExt.length) probs.push(`發佈目錄內有非預期檔案類型：${oddExt.slice(0, 3).join('、')}`);
  add('L1-4d workflow-guard', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `workflow 2 個、權限與觸發正確、所有 action 固定到 commit、Pages 發佈清單＝${SITE.join(' ')}（${pub.length} 個檔案，類型皆為站台檔）`);
});

// ============================================================
// 瀏覽器相關
// ============================================================
const { server, origin } = await serve();
let browser = null;
const allRequests = [];
const allFailed = [];
const collect = (pg) => { allRequests.push(...pg.requests); allFailed.push(...pg.failed); };
async function withPage(query, opts, fn) {
  const pg = await Page.open(browser, `${origin}/index.html${query}`, opts);
  try { return await fn(pg); } finally { collect(pg); await pg.close(); }
}

const GRAB = `(() => { const c = document.getElementById('c'); return c.getContext('2d').getImageData(0, 0, c.width, c.height).data; })()`;

try {
  browser = await Browser.launch();

  // ---------- L1-5 縮放：整數倍、無水平捲軸 ----------
  await guard('L1-5 viewport', async () => {
    const probs = [];
    const detail = [];
    for (const [w, h, want] of [[1920, 1080, 4], [1280, 720, 2], [1366, 768, 2]]) {
      await withPage('?static', { width: w, height: h }, async (pg) => {
        const m = await pg.eval(`(() => { const c = document.getElementById('c'); const r = c.getBoundingClientRect(); return { cw: c.width, ch: c.height, rw: r.width, rh: r.height, sw: document.documentElement.scrollWidth, iw: innerWidth, labels: document.querySelectorAll('#labels .lbl').length }; })()`);
        const scale = m.rw / 480;
        detail.push(`${w}×${h}＝×${scale}`);
        if (m.cw !== 480 || m.ch !== 270) probs.push(`${w}×${h} Canvas 非 480×270`);
        if (!Number.isInteger(scale) || scale !== want || m.rh / 270 !== scale) probs.push(`${w}×${h} 倍率應為整數 ${want}，實際 ${scale}`);
        if (m.sw > m.iw) probs.push(`${w}×${h} 有水平捲軸（${m.sw}>${m.iw}）`);
        if (m.labels < 10) probs.push(`${w}×${h} 疊層標籤過少（${m.labels}）`);
      });
    }
    // 手機 390：圖形可非整數縮放；文字面板字級 ≥14px，無水平捲軸
    // 所有寬度：畫面上可見的每段文字都 ≥14px、無水平捲軸；疊層與面板二選一，不得同時缺席
    const SIZES = [[2560, 1440, false], [960, 540, false], [959, 540, false], [844, 390, true], [768, 1024, false], [767, 1024, true], [390, 844, true], [360, 640, true]];
    for (const [w, h, mobile] of SIZES) {
      await withPage('?static', { width: w, height: h, mobile }, async (pg) => {
        const m = await pg.eval(`(() => {
          const c = document.getElementById('c'); const r = c.getBoundingClientRect();
          const small = []; let seen = 0;
          const vis = (n) => { for (let e = n; e && e !== document.body; e = e.parentElement) { if (getComputedStyle(e).display === 'none') return false; } return true; };
          document.body.querySelectorAll('*').forEach((n) => {
            if (!vis(n) || !n.childNodes.length || ![...n.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim())) return;
            seen += 1; const fs = parseFloat(getComputedStyle(n).fontSize); if (fs < 14) small.push(n.tagName + ':' + fs);
          });
          return { rw: r.width, sw: document.documentElement.scrollWidth, iw: innerWidth, compact: document.body.classList.contains('compact'), labelsShown: vis(document.getElementById('labels')) && document.querySelectorAll('#labels .lbl').length > 0, panelShown: vis(document.getElementById('panel')), small, seen };
        })()`);
        detail.push(`${w}×${h}＝${m.compact ? '面板' : '疊層'}（畫布 ${Math.round(m.rw)}px，文字節點 ${m.seen}）`);
        if (m.sw > m.iw) probs.push(`${w}×${h} 有水平捲軸（${m.sw}>${m.iw}）`);
        if (m.rw > w) probs.push(`${w}×${h} 畫布過寬`);
        if (m.small.length) probs.push(`${w}×${h} 字級不足 14px：${m.small.slice(0, 3).join('、')}`);
        if (m.compact && (!m.panelShown || m.labelsShown)) probs.push(`${w}×${h} 面板版面狀態錯誤`);
        if (!m.compact && (!m.labelsShown || m.panelShown)) probs.push(`${w}×${h} 疊層版面狀態錯誤`);
        if (!m.compact && Number.isInteger(m.rw / 480) === false) probs.push(`${w}×${h} 疊層版面倍率非整數`);
      });
    }
    add('L1-5 viewport', probs.length === 0, probs.length ? probs.join('；') : detail.join('；'));
  });

  // ---------- L1-3c／L1-2b 畫面數字與計分板（頁面端） ----------
  await guard('L1-3c page-numbers', () => withPage('?static', { width: 1280, height: 720 }, async (pg) => {
    const probs = [];
    const info = await pg.eval(`(() => {
      const nums = [...document.querySelectorAll('.num')].map((n) => ({ key: n.dataset.key, tier: n.dataset.tier, source: n.dataset.source, value: n.dataset.value }));
      const strip = (root) => { const c = root.cloneNode(true); c.querySelectorAll('.num').forEach((n) => n.remove()); return c.textContent; };
      const bodyClone = document.body.cloneNode(true); bodyClone.querySelectorAll('.num, script, style').forEach((n) => n.remove());
      return { nums, bodyText: bodyClone.textContent, labelsText: strip(document.getElementById('labels')), panelText: strip(document.getElementById('panel')), shown: __pf.shown(), sb: __pf.scoreboard() };
    })()`);
    const computedKeys = new Set(['score.1F', 'score.B1', 'score.dataModel', 'score.other', 'score.unknown', 'score.total', 'score.hardwarePct', 'thesis.misjudge', 'thesis.viaData', 'thesis.viaFeed']);
    for (const s of info.shown) {
      if (!tierMatches(s.tier, s.source)) probs.push(`${s.key} tier/出處不符`);
      if (numbers[s.key]) { if (numbers[s.key].value !== s.value || numbers[s.key].tier !== s.tier) probs.push(`${s.key} 與資料表不符`); }
      else if (computedKeys.has(s.key)) { if (s.tier !== 'hollow' || s.source !== 'manual') probs.push(`${s.key} 計算值應為 hollow/manual`); }
      else probs.push(`${s.key} 不在資料表也不是計算值`);
    }
    for (const n of info.nums) if (!['solid', 'hollow', 'mock'].includes(n.tier) || !n.source || !tierMatches(n.tier, n.source)) probs.push(`DOM 數字 ${n.key} 缺 tier/source`);
    for (const [name, text] of [['labels', info.labelsText], ['panel', info.panelText], ['body', info.bodyText]]) {
      if (/\d/.test(text.replace(TOKENS, ''))) probs.push(`${name} 文字含非資料來源的數字`);
    }
    // 英雄畫面預設值（簡報第 7 節）：預設範圍必須是 D1–D30，關鍵數值由資料提供
    const EXPECT_SHOWN = {
      'scope.dMin': 1, 'scope.dMax': 30, 'score.1F': 14, 'score.B1': 4, 'score.dataModel': 4, 'score.other': 3, 'score.unknown': 2,
      'score.total': 27, 'score.hardwarePct': 67, 'thesis.misjudge': 5, 'thesis.viaData': 4, 'thesis.viaFeed': 1,
      'dataset.ok': 56, 'records.optimize': 28, 'speed.after': 800, 'sop.steps': 7,
      'cls.0': 2, 'cls.1': 3, 'cls.2': 4, 'cls.3': 6, 'cls.4': 7,
    };
    const shownByKey = Object.fromEntries(info.shown.map((s) => [s.key, s.value]));
    for (const [k, v] of Object.entries(EXPECT_SHOWN)) if (shownByKey[k] !== v) probs.push(`預設畫面 ${k}＝${shownByKey[k]}，應為 ${v}`);
    // 實測（solid）的數字一律以實心琥珀七段字繪製：scene 內每個 solid 項目都必須走 segNum
    const solidKeys = info.shown.filter((s) => s.tier === 'solid').map((s) => s.key);
    if (!solidKeys.every((k) => /^(dataset\.ok|cls\.\d)$/.test(k))) probs.push(`出現未預期的 solid 項目：${solidKeys.join('、')}`);
    const sb = stats.computeScoreboard(events, numbers['scope.dMax'].value, numbers['scope.dMin'].value);
    const byKey = Object.fromEntries(info.shown.map((s) => [s.key, s.value]));
    const exp = { 'score.1F': sb.counts['1F'], 'score.B1': sb.counts.B1, 'score.dataModel': sb.dataModel, 'score.other': sb.counts.other, 'score.unknown': sb.counts.unknown, 'score.total': sb.total, 'score.hardwarePct': sb.hardwarePct };
    for (const [k, v] of Object.entries(exp)) if (byKey[k] !== v) probs.push(`頁面 ${k}＝${byKey[k]}，資料計算＝${v}`);
    add('L1-3c page-numbers', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `畫面登記數字 ${info.shown.length} 個、DOM 數字 ${info.nums.length} 個，皆有 tier/source 且與資料一致`);
  }));

  // ---------- L1-6 調色盤 ----------
  await guard('L1-6 palette', async () => {
    const allowed = new Set(PALETTE_HEX.map((h) => (parseInt(h.slice(1), 16))));
    const bad = new Set();
    let frames = 0;
    for (const q of ['?static', '?static&kiosk']) await withPage(q, { width: 1280, height: 720 }, async (pg) => {
      for (const t of [null, 0, 1.7, 3.4, 5.0, 6.1, 11.3]) {
        if (t !== null) await pg.eval(`__pf.seek(${t})`);
        const arr = await pg.eval(`Array.from(${GRAB})`);
        frames += 1;
        for (let i = 0; i < arr.length; i += 4) {
          const v = (arr[i] << 16) | (arr[i + 1] << 8) | arr[i + 2];
          if (arr[i + 3] !== 255 || !allowed.has(v)) bad.add(`#${v.toString(16).padStart(6, '0')}/a${arr[i + 3]}`);
        }
      }
    });
    add('L1-6 palette', bad.size === 0, bad.size ? `非調色盤像素：${[...bad].slice(0, 5).join('、')}` : `${frames} 張畫面，所有像素屬於 ${PALETTE_HEX.length} 色調色盤`);
  });

  // ---------- L1-10 設定守門：24 色、pixelated、kiosk、示意標示 ----------
  await guard('L1-10 config', () => withPage('?static&kiosk', { width: 1280, height: 720 }, async (pg) => {
    const probs = [];
    if (PALETTE_HEX.length !== 24 || new Set(PALETTE_HEX.map((h) => h.toLowerCase())).size !== 24) probs.push(`調色盤應為 24 個相異顏色，實際 ${PALETTE_HEX.length}`);
    const m = await pg.eval(`(() => ({ ir: getComputedStyle(document.getElementById('c')).imageRendering, kiosk: document.body.classList.contains('kiosk'), mockLabels: [...document.querySelectorAll('#labels .lbl')].filter((l) => l.textContent === '示意').length }))()`);
    if (!['pixelated', 'crisp-edges'].includes(m.ir)) probs.push(`image-rendering 應為 pixelated，實際 ${m.ir}`);
    if (!m.kiosk) probs.push('?kiosk 未加上 kiosk class');
    const mockDrawn = Object.values(numbers).filter((n) => n.tier === 'mock').length > 0;
    if (mockDrawn && m.mockLabels < 3) probs.push(`mock 物件的「示意」標示不足（${m.mockLabels}）`);
    add('L1-10 config', probs.length === 0, probs.length ? probs.join('；') : `24 個相異顏色、image-rendering=${m.ir}、kiosk class 正確、示意標示 ${m.mockLabels} 處`);
  }));

  // ---------- L1-7 字型覆蓋與外部請求 ----------
  await guard('L1-7 fonts', async () => {
    const probs = [];
    let glyphs = 0; let nodes = 0;
    const fontFile = join(ROOT, 'assets/fonts/Cubic_11.woff2');
    if (!existsSync(fontFile)) probs.push('缺少 assets/fonts/Cubic_11.woff2');
    for (const opts of [{ width: 1280, height: 720 }, { width: 390, height: 844, mobile: true }]) {
      await withPage('?static', opts, async (pg) => {
        const ok = await pg.eval(`document.fonts.check('11px "Cubic 11"') && [...document.fonts].some((f) => f.family.includes('Cubic') && f.status === 'loaded')`);
        if (!ok) probs.push(`${opts.width} 寬：Cubic 11 未載入`);
        const { root } = await pg.send('DOM.getDocument', { depth: 0 });
        const { nodeIds } = await pg.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '.lbl, .px' });
        for (const nodeId of nodeIds) {
          const { fonts } = await pg.send('CSS.getPlatformFontsForNode', { nodeId });
          if (!fonts.length) continue;
          nodes += 1;
          for (const f of fonts) {
            glyphs += f.glyphCount;
            if (!/cubic/i.test(f.familyName)) probs.push(`有字退回系統字型「${f.familyName}」${f.glyphCount} 字`);
          }
        }
      });
    }
    add('L1-7 fonts', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 4).join('；') : `${nodes} 個像素字節點、${glyphs} 個字全部由 Cubic 11 渲染`);
  });
  await guard('L1-7b no-external-requests', () => {
    const bad = allRequests.filter((u) => !(u.startsWith(origin) || u.startsWith('data:')));
    add('L1-7b no-external-requests', bad.length === 0 && allFailed.length === 0, bad.length || allFailed.length ? `外部請求 ${bad.length}：${bad.slice(0, 3).join('、')}；失敗載入 ${allFailed.length}：${allFailed.slice(0, 3).join('、')}` : `共 ${allRequests.length} 個請求，外部請求 0，失敗載入 0`);
  });

  // ---------- L1-8 決定性渲染與 kiosk 長跑 ----------
  await guard('L1-8a static-deterministic', async () => {
    const hashes = [];
    for (let i = 0; i < 2; i += 1) {
      await withPage('?static', { width: 1280, height: 720 }, async (pg) => {
        const arr = await pg.eval(`Array.from(${GRAB})`);
        hashes.push(createHash('sha256').update(Buffer.from(arr)).digest('hex'));
      });
    }
    add('L1-8a static-deterministic', hashes[0] === hashes[1], `兩次 ?static 畫面雜湊${hashes[0] === hashes[1] ? '相同' : '不同'}：${hashes[0].slice(0, 12)} / ${hashes[1].slice(0, 12)}`);
  });
  await guard('L1-8b kiosk-soak', () => withPage('?kiosk', { width: 1280, height: 720 }, async (pg) => {
    await pg.send('HeapProfiler.collectGarbage');
    const before = (await pg.send('Runtime.getHeapUsage')).usedSize;
    const t0 = await pg.eval('__pf.ticks()');
    const hours = 0.5;
    await pg.eval(`__pf.advance(${hours * 3600})`);
    const t1 = await pg.eval('__pf.ticks()');
    await pg.send('HeapProfiler.collectGarbage');
    const after = (await pg.send('Runtime.getHeapUsage')).usedSize;
    const growthMB = (after - before) / 1048576;
    const stepsExpected = Math.floor((hours * 3600) / (1 / 12));
    const probs = [];
    if (pg.errors.length) probs.push(`主控台錯誤 ${pg.errors.length}：${pg.errors[0]}`);
    if (growthMB > 1) probs.push(`記憶體成長 ${growthMB.toFixed(2)}MB 超過 1MB`);
    if (t1 - t0 < stepsExpected) probs.push(`時鐘只走了 ${t1 - t0} 步（應 ${stepsExpected}）`);
    add('L1-8b kiosk-soak', probs.length === 0, probs.length ? probs.join('；') : `加速時鐘 30 分鐘（${t1 - t0} 步），主控台錯誤 0，記憶體成長 ${growthMB.toFixed(2)}MB（逐幀渲染，門檻 1MB）`);
  }));

  // ---------- L1-9 場景確實會動 ----------
  await guard('L1-9 motion', () => withPage('?static', { width: 1280, height: 720 }, async (pg) => {
    await pg.eval('__pf.seek(0)');
    const a = await pg.eval(`Array.from(${GRAB})`);
    await pg.eval('__pf.seek(1)');
    const b = await pg.eval(`Array.from(${GRAB})`);
    let diff = 0;
    for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) diff += 1;
    const p0 = await pg.eval('__pf.probe(0)');
    const p1 = await pg.eval('__pf.probe(1)');
    const moved = p0.rail.filter((x, i) => x !== p1.rail[i]).length;
    const THRESH = 150; // 待機只剩一條動線（第二期起），門檻從 300 降為 150；L1-14 另外要求動線內像素確實在動
    add('L1-9 motion', diff > THRESH && moved > 0, `t=0 與 t=1 秒差異像素 ${diff}（門檻 ${THRESH}），零件位置改變 ${moved}/${p0.rail.length} 個；電梯 ${p0.car}→${p1.car}`);
  }));

  // ---------- L1-11 文字不重疊、不超出畫布（1920／1366／1280／960，預設與 kiosk；390 看面板） ----------
  const OVERLAP = `(() => {
    const st = document.getElementById('stage').getBoundingClientRect();
    const items = [...document.querySelectorAll('#labels .lbl')].map((n) => { const b = n.getBoundingClientRect(); return { t: n.textContent, l: b.left, t0: b.top, r: b.right, b: b.bottom }; });
    const hit = []; const out = [];
    const u = st.width / 480;
    for (const a of items) {
      for (const q of __pf.layout().ink) {
        const ql = st.left + q.x * u; const qt = st.top + q.y * u; const qr = ql + q.w * u; const qb = qt + q.h * u;
        if (Math.min(a.r, qr) - Math.max(a.l, ql) > 0.5 && Math.min(a.b, qb) - Math.max(a.t0, qt) > 0.5) hit.push(a.t + '×畫布數字');
      }
    }
    for (let i = 0; i < items.length; i += 1) {
      const a = items[i];
      if (a.l < st.left - 0.5 || a.r > st.right + 0.5 || a.t0 < st.top - 0.5 || a.b > st.bottom + 0.5) out.push(a.t);
      for (let j = i + 1; j < items.length; j += 1) {
        const c = items[j];
        if (Math.min(a.r, c.r) - Math.max(a.l, c.l) > 0.5 && Math.min(a.b, c.b) - Math.max(a.t0, c.t0) > 0.5) hit.push(a.t + '×' + c.t);
      }
    }
    return { n: items.length, hit, out };
  })()`;
  await guard('L1-11 text-overlap', async () => {
    const probs = [];
    let nodes = 0; let runs = 0;
    for (const [w, h] of [[1920, 1080], [1366, 768], [1280, 720], [960, 540]]) {
      for (const q of ['?static', '?static&kiosk']) {
        await withPage(q, { width: w, height: h }, async (pg) => {
          const m = await pg.eval(OVERLAP);
          nodes += m.n; runs += 1;
          if (m.hit.length) probs.push(`${w}×${h}${q} 文字重疊：${m.hit.slice(0, 3).join('、')}`);
          if (m.out.length) probs.push(`${w}×${h}${q} 超出畫布：${m.out.slice(0, 3).join('、')}`);
          if (m.n < 10) probs.push(`${w}×${h}${q} 疊層標籤過少（${m.n}）`);
        });
      }
    }
    // 390 面板：葉節點文字互不重疊
    await withPage('?static', { width: 390, height: 844, mobile: true }, async (pg) => {
      const m = await pg.eval(`(() => {
        const leaves = [...document.querySelectorAll('#panel *')].filter((n) => !n.children.length && n.textContent.trim()).map((n) => { const b = n.getBoundingClientRect(); return { t: n.textContent.trim(), l: b.left, t0: b.top, r: b.right, b: b.bottom }; });
        const hit = [];
        for (let i = 0; i < leaves.length; i += 1) for (let j = i + 1; j < leaves.length; j += 1) { const a = leaves[i]; const c = leaves[j]; if (Math.min(a.r, c.r) - Math.max(a.l, c.l) > 0.5 && Math.min(a.b, c.b) - Math.max(a.t0, c.t0) > 0.5) hit.push(a.t + '×' + c.t); }
        return { n: leaves.length, hit, sw: document.documentElement.scrollWidth, iw: innerWidth };
      })()`);
      nodes += m.n; runs += 1;
      if (m.hit.length) probs.push(`390 面板文字重疊：${m.hit.slice(0, 3).join('、')}`);
      if (m.sw > m.iw) probs.push('390 有水平捲軸');
    });
    add('L1-11 text-overlap', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `${runs} 種尺寸與模式、${nodes} 個文字節點，重疊 0、超出畫布 0`);
  });

  // ---------- L1-12 kiosk：字級放大 1.5 倍以上、沒有可聚焦元素 ----------
  await guard('L1-12 kiosk', async () => {
    const probs = [];
    const FS = `(() => ({ fs: [...document.querySelectorAll('#labels .lbl')].map((n) => parseFloat(getComputedStyle(n).fontSize)), focus: document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]').length, kiosk: document.body.classList.contains('kiosk') }))()`;
    let base = null; let kio = null;
    await withPage('?static', { width: 1920, height: 1080 }, async (pg) => { base = await pg.eval(FS); });
    await withPage('?static&kiosk', { width: 1920, height: 1080 }, async (pg) => { kio = await pg.eval(FS); });
    const baseMax = Math.max(...base.fs); const baseMin = Math.min(...base.fs);
    const kioMin = Math.min(...kio.fs);
    if (!kio.kiosk) probs.push('kiosk class 缺失');
    if (baseMax !== baseMin) probs.push(`預設版字級不一致（${baseMin}–${baseMax}）`);
    if (kioMin < baseMax * 1.5 - 0.01) probs.push(`kiosk 最小字級 ${kioMin}px 未達預設 ${baseMax}px 的 1.5 倍`);
    if (kio.focus !== 0) probs.push(`kiosk 有 ${kio.focus} 個可聚焦元素`);
    add('L1-12 kiosk', probs.length === 0, probs.length ? probs.join('；') : `預設字級 ${baseMax}px，kiosk 最小字級 ${kioMin}px（${(kioMin / baseMax).toFixed(2)} 倍，門檻 1.5），kiosk 可聚焦元素 0`);
  });

  // ---------- L1-13 調色盤角色：琥珀色只准出現在已登記的「實測」數字範圍內 ----------
  await guard('L1-13 amber-role', async () => {
    const probs = [];
    const detail = [];
    const AMBER = [0xfe, 0xae, 0x34];
    for (const q of ['?static', '?static&kiosk']) {
      await withPage(q, { width: 1280, height: 720 }, async (pg) => {
        const rects = (await pg.eval('__pf.layout()')).amber;
        const solid = Object.entries(numbers).filter(([, n]) => n.tier === 'solid').length;
        let inside = 0; let outside = 0; const spots = [];
        for (const t of [null, 0, 2.5, 4.9, 8.3]) {
          if (t !== null) await pg.eval(`__pf.seek(${t})`);
          const arr = await pg.eval(`Array.from(${GRAB})`);
          for (let i = 0; i < arr.length; i += 4) {
            if (arr[i] !== AMBER[0] || arr[i + 1] !== AMBER[1] || arr[i + 2] !== AMBER[2]) continue;
            const px = (i / 4) % 480; const py = Math.floor(i / 4 / 480);
            if (rects.some((c) => px >= c.x && px < c.x + c.w && py >= c.y && py < c.y + c.h)) inside += 1;
            else { outside += 1; if (spots.length < 3) spots.push(`(${px},${py})`); }
          }
        }
        if (rects.length < solid) probs.push(`${q} 登記的實測數字範圍只有 ${rects.length} 個，資料表有 ${solid} 個 solid`);
        if (inside === 0) probs.push(`${q} 畫面上沒有任何琥珀色數字`);
        if (outside) probs.push(`${q} 琥珀色出現在數字以外的 ${outside} 個像素：${spots.join('')}`);
        const labelAmber = await pg.eval(`[...document.querySelectorAll('#labels .lbl')].filter((n) => getComputedStyle(n).color === 'rgb(254, 174, 52)').length`);
        if (labelAmber) probs.push(`${q} 有 ${labelAmber} 個疊層文字用了琥珀色`);
        detail.push(`${q}：登記 ${rects.length} 個數字範圍，琥珀像素範圍內 ${inside}、範圍外 ${outside}`);
      });
    }
    add('L1-13 amber-role', probs.length === 0, probs.length ? probs.slice(0, 4).join('；') : detail.join('；'));
  });

  // ---------- L1-14 計分板待機低亮度、可點亮；待機只有一條動線；偵查員 16×24；資料櫃分開 ----------
  await guard('L1-14 hero-composition', () => withPage('?static', { width: 1280, height: 720 }, async (pg) => {
    const probs = [];
    const lum = async () => pg.eval(`(() => { const c = document.getElementById('c'); const L = __pf.layout().scoreboard; const d = c.getContext('2d').getImageData(L.x, L.y, L.w, L.h).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return s; })()`);
    const labelOpacity = () => pg.eval(`Math.max(...[...document.querySelectorAll('#labels .g-sb')].map((n) => parseFloat(getComputedStyle(n).opacity)))`);
    const lit0 = await pg.eval('__pf.scoreboardLit()');
    const dim = await lum(); const dimOp = await labelOpacity();
    await pg.eval('__pf.setScoreboardLit(true)');
    const bright = await lum(); const brightOp = await labelOpacity();
    await pg.eval('__pf.setScoreboardLit(false)');
    const back = await lum();
    if (lit0 !== false) probs.push('計分板預設不是待機低亮度');
    if (!(dim < bright * 0.8)) probs.push(`待機亮度 ${dim} 未低於點亮後 ${bright} 的 80%`);
    if (dimOp >= 1 || brightOp !== 1) probs.push(`計分板文字亮度未隨狀態切換（${dimOp}→${brightOp}）`);
    if (back !== dim) probs.push('熄滅後畫面與待機不一致');
    // 待機只有一條動線：兩個時間點的差異像素，全部落在動線範圍內
    const lay = await pg.eval('__pf.layout()');
    const ML = lay.mainLine;
    const diffOutside = async () => {
      let worst = 0; let inLine = 0;
      for (const [a, b] of [[0, 1], [1, 2.3], [2.3, 4.1], [4.1, 6.2], [6.2, 9.7]]) {
        await pg.eval(`__pf.seek(${a})`); const A = await pg.eval(`Array.from(${GRAB})`);
        await pg.eval(`__pf.seek(${b})`); const B = await pg.eval(`Array.from(${GRAB})`);
        let outside = 0;
        for (let i = 0; i < A.length; i += 4) {
          if (A[i] === B[i] && A[i + 1] === B[i + 1] && A[i + 2] === B[i + 2]) continue;
          const px = (i / 4) % 480; const py = Math.floor(i / 4 / 480);
          if (px >= ML.x && px < ML.x + ML.w && py >= ML.y && py < ML.y + ML.h) inLine += 1; else outside += 1;
        }
        worst = Math.max(worst, outside);
      }
      return { worst, inLine };
    };
    const standby = await diffOutside();
    if (standby.worst !== 0) probs.push(`待機時動線範圍外有 ${standby.worst} 個像素在變動`);
    if (standby.inLine < 100) probs.push(`待機的主動線幾乎沒動（${standby.inLine}）`);
    await pg.eval('__pf.setStandby(false)');
    const live = await diffOutside();
    if (live.worst === 0) probs.push('關閉待機後動線外仍不動：此檢查抓不到違規');
    await pg.eval('__pf.setStandby(true)');
    // 偵查員 16×24；資料櫃彼此分開 ≥4px；底欄論點與圖例不重疊
    if (lay.scout.w !== 16 || lay.scout.h !== 24 || !lay.rowsOk) probs.push(`偵查員精靈應為 16×24，實際 ${lay.scout.w}×${lay.scout.h}`);
    const cab = lay.cabinets;
    if (cab.length !== 5) probs.push(`資料櫃應為 5 個，實際 ${cab.length}`);
    for (let i = 1; i < cab.length; i += 1) if (cab[i].x - (cab[i - 1].x + cab[i - 1].w) < 4) probs.push(`資料櫃 ${i} 與 ${i + 1} 間距不足 4px`);
    if (lay.thesisEnd + 6 > lay.legendStart && lay.legendStart > 100) probs.push(`底欄論點（到 ${lay.thesisEnd}）與圖例（從 ${lay.legendStart}）太近`);
    add('L1-14 hero-composition', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `計分板亮度 待機 ${dim} < 點亮 ${bright}；待機動線外變動像素 0（動線內 ${standby.inLine}；關閉待機後動線外 ${live.worst}）；偵查員 ${lay.scout.w}×${lay.scout.h}；資料櫃 ${cab.length} 個、間距 ≥4px`);
  }));

  // ---------- 引擎行為：delta 夾住、reduced-motion、?static ----------
  await guard('E-1 delta-clamp', () => withPage('', { width: 1280, height: 720 }, async (pg) => {
    const r = await pg.eval(`(() => { const a = __pf.ticks(); const n = __pf.feed(600); return { n, d: __pf.ticks() - a }; })()`);
    add('E-1 delta-clamp', r.n <= 3 && r.d <= 3, `餵入 600 秒的 delta，時鐘只走 ${r.d} 步（上限 3 步）`);
  }));
  await guard('E-2 reduced-motion', () => withPage('', { width: 1280, height: 720, reducedMotion: true }, async (pg) => {
    const m = await pg.eval('__pf.mode.static');
    await new Promise((r) => setTimeout(r, 600));
    const ticks = await pg.eval('__pf.ticks()');
    add('E-2 reduced-motion', m === true && ticks === 0, `prefers-reduced-motion 下 static=${m}，600ms 後時鐘步數 ${ticks}（應為 0）`);
  }));
} catch (err) {
  add('browser', false, `瀏覽器驅動失敗：${err.message}`);
} finally {
  if (browser) await browser.close();
  server.close();
}

// ---------- 套件零依賴 ----------
await guard('P-1 no-dependencies', () => {
  const pkg = json('package.json');
  const keys = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].filter((k) => pkg[k] && Object.keys(pkg[k]).length);
  add('P-1 no-dependencies', keys.length === 0 && !existsSync(join(ROOT, 'node_modules')), keys.length ? `有依賴欄位：${keys.join('、')}` : 'package.json 無任何依賴，也沒有 node_modules');
});

const pass = checks.every((c) => c.pass);
const result = { pass, checks };
writeFileSync(join(ROOT, 'verify-result.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exit(pass ? 0 : 1);
