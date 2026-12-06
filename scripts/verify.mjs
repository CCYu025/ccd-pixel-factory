// 一鍵驗證：npm run verify
// 輸出 JSON（{pass, checks:[{id, pass, detail, ms}]}）到 stdout，並寫入 verify-result.json；結束碼反映結果。
import { createServer } from 'node:http';
import { Worker } from 'node:worker_threads';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Browser, Page } from './lib/cdp.mjs';
import { createCheckRunner, readJson, validate } from './lib/validate.mjs';
import { entriesFromTerms, parseHashFile, scanRepo, scanText } from './lib/scan.mjs';
import { previewCheck, runStatic } from './lib/a3-art.mjs';
import { checkSprites } from './lib/d4-sprite-checks.mjs';
import { runD4, startD4Ambient } from './lib/d4-checks.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const json = (rel) => readJson(read, rel);

const started = performance.now();
// VERIFY_ONLY=正規表示式：只跑符合的檢查（突變測試時加速用；CI 與一般使用不設定）
const ONLY = process.env.VERIFY_ONLY ? new RegExp(process.env.VERIFY_ONLY) : null;
const ambientIds = ['D4-motion-light', 'D4-patrol-flicker', 'D4-rain', 'D4-window-step'];
const selected = (id) => !ONLY || ONLY.test(id) ||
  (id === 'D4-ambient' && ambientIds.some((child) => ONLY.test(child)));
const runner = createCheckRunner(selected, started);
const { checks, add, guard } = runner;
// 總 watchdog：300 秒仍未結束就印出失敗結果並結束（只關自己啟動的瀏覽器），不讓 verify 無限等待
const WATCHDOG_MS = 300000;
let watchdogBrowser = null;
// 在獨立執行緒記錄時間，避免主執行緒同步掃描被誤判為系統暫停。
const heartbeat = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
const pauseMonitor = new Worker(`
  const { parentPort, workerData } = require('node:worker_threads');
  let previous = Date.now();
  setInterval(() => {
    const now = Date.now();
    if (now - previous > 30000) {
      Atomics.store(workerData, 0, 1);
      parentPort.postMessage(null);
    }
    previous = now;
  }, 5000);
`, { eval: true, workerData: heartbeat });
function finish(extra = {}) {
  const pass = checks.every((check) => check.pass);
  const result = { pass, ms: Math.round(performance.now() - started), checks, ...extra };
  try { writeFileSync(join(ROOT, 'verify-result.json'), JSON.stringify(result, null, 2)); } catch { /* 仍輸出到 stdout */ }
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = pass ? 0 : 1;
}
function detectPause() {
  if (Atomics.load(heartbeat, 0)) {
    add('watchdog', false, '偵測到系統暫停，本次結果無效，請重跑');
    watchdogBrowser?.kill();
    finish({ invalid: true });
    process.exit(1);
  }
}
pauseMonitor.on('message', detectPause);
pauseMonitor.unref();
setTimeout(() => {
  detectPause();
  const lastId = checks.at(-1)?.id ?? '無';
  add('watchdog', false, '驗證逾時。進行中的檢查：' + (runner.active?.id ?? '無') + '，上一條輸出：' + lastId);
  watchdogBrowser?.kill();
  finish();
  process.exit(1);
}, WATCHDOG_MS);

async function scanWithDeadline(pg, step, limit, expression) {
  const budget = Math.max(0, Math.min(limit, WATCHDOG_MS - (performance.now() - started) - 10000));
  let frames = 0;
  let timer;
  const unsubscribe = pg.browser.onEvent(({ sessionId, method, params }) => {
    if (sessionId !== pg.sessionId || method !== 'Runtime.consoleAPICalled' || params.args[0]?.value !== 'verify-frame-progress') return;
    frames = params.args[1].value;
    console.error(step + '：已量測 ' + frames + ' 格');
  });
  try {
    return await Promise.race([
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(step + '逾時，已回報 ' + frames + ' 格')), budget);
      }),
      pg.eval(expression),
    ]);
  } finally {
    clearTimeout(timer);
    unsubscribe();
  }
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

let events, numbers, schema;
try {
  events = json('data/events.json');
  numbers = json('data/numbers.json');
  schema = json('data/schema.json');
} catch (err) {
  add('verify-load', false, '載入資料失敗：' + (err.code ?? err.message));
  finish();
  process.exit(1);
}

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
  const files = readdirSync(join(ROOT, 'src')).filter((f) => f.endsWith('.js'));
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
// V1：活工廠的資料與時間軸（Node 端，不需要瀏覽器）。事件劇本、世界設定、日常巡檢、浮動數字的性質。
// ============================================================
let worldDoc, scriptsDoc;
try {
  worldDoc = json('data/world.json');
  scriptsDoc = json('data/event-scripts.json');
} catch (err) {
  add('verify-load', false, '載入資料失敗：' + err.message);
  finish();
  process.exit(1);
}
const geo = await import(pathToFileURL(join(ROOT, 'src/geometry.js')).href);
const pix = await import(pathToFileURL(join(ROOT, 'src/pixel.js')).href);
const worldMod = await import(pathToFileURL(join(ROOT, 'src/world.js')).href);
const makeWorld = () => worldMod.createWorld({ numbers, world: worldDoc, scripts: scriptsDoc });
const { STEP: FRAME } = await import(pathToFileURL(join(ROOT, 'src/engine.js')).href);
const evOf = (id) => events.find((e) => e.id === id);

await guard('V-1 world-schema', () => {
  const probs = [...validate(schema.world, worldDoc), ...validate(schema.scripts, scriptsDoc)];
  const sc = worldDoc.camera.scales;
  for (const k of ['full', 'floor', 'stack', 'verdict']) if (![1, 2, 3].includes(sc[k])) probs.push(`鏡頭倍率 ${k}＝${sc[k]}，只能是 1、2、3`);
  if (sc.full !== 1 || sc.floor !== 2 || sc.stack !== 2 || sc.verdict !== 3) probs.push('三級鏡頭倍率應為 全景 1／樓層 2（含雙層鏡 2）／判決 3');
  // 判決鏡的取景範圍內不得出現警示燈或掃光（光敏安全；日後改座標也不能破壞）
  { const vr = geo.camRect({ k: 'verdict' }, sc); const hit = (x0, y0, x1, y1) => x0 < vr.x + vr.w && x1 > vr.x && y0 < vr.y + vr.h && y1 > vr.y;
    for (let f = 0; f < 4; f += 1) { if (hit(geo.BEACON_X, geo.BEACON_Y[f], geo.BEACON_X + 7, geo.BEACON_Y[f] + 5)) probs.push(`判決鏡取景範圍內有樓層 ${f} 的警示燈`); if (hit(geo.BEACON_X - 45, geo.BEACON_Y[f] + 5, geo.BEACON_X + 52, geo.FL[f].f)) probs.push(`判決鏡取景範圍內有樓層 ${f} 的掃光範圍`); }
    if (hit(geo.ROOF_BEACON.x, geo.ROOF_BEACON.y, geo.ROOF_BEACON.x + 7, geo.ROOF_BEACON.y + 5)) probs.push('判決鏡取景範圍內有機房燈'); }
  const sch = worldDoc.schedule;
  for (const id of sch.events) if (!scriptsDoc.scripts.some((s) => s.id === id)) probs.push(`排程的事件 ${id} 沒有劇本`);
  add('V-1 world-schema', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `world.json 與 event-scripts.json 符合 schema；鏡頭倍率 ${sc.full}／${sc.floor}／${sc.verdict}；排程事件 ${sch.events.join('、')}`);
});

// 誠實：懷疑與查找只演日誌記載的內容。劇本的樓層、燈、泡泡、出處逐拍對照 events.json；
// 實線泡泡分兩種：logged（日誌記載）與 routine（合理動作、不宣稱日誌）；任何與「懷疑 AI」有關的泡泡，非虛線就必須對應到 events.json 的 suspected。
await guard('V-2 honest-scripts', () => {
  const probs = [];
  let nBeats = 0; let nBubbles = 0; let nDashed = 0; let nLogged = 0; let nRoutine = 0; let nIllu = 0;
  const FLOOR_OF = { '1F': 0, B1: 1, B2: 2, B3: 3 };
  const SYMPTOM_FLOOR = { speed: 0, jam: 0, mechanical: 0, drift: 1, hardware: 1, software: 1, misjudge: 3, network: 3, stats: 3 }; // 症狀出現在哪個元件所在的樓層
  const SRC_OK = ['symptom', 'suspected:none', 'rootCause', 'fix', 'fix:jig', 'fix:valve', 'fix:selfmade-jig', 'fix:frequency'];
  const OUTCOME = /沒有變|沒變|不變|仍|依舊|還是|無效|沒用|沒效|有效|改善|起色|變密|回升|回到(正常|常態)/;
  const OVERCLAIM = /證明|一定|完全|百分之百|絕對/; // 播報句不得過度斷言（日誌沒寫明原因時尤其如此）
  // 泡泡內容白名單：日誌記載的動作只能是「調整」或「調整＋送料」；發現只能是「發現＋送料＋好了」；日常與查找的動作是「查看＋站點符號」
  const LOGGED_ACTION_IDS = [['fix'], ['fix', 'gear']].map((x) => x.join());
  const DISCOVER_IDS = [['ex', 'gear', 'ok']].map((x) => x.join());
  const STATION_SYM = ['gear', 'cam', 'tag', 'brain'];
  const VERDICT_MAX = 2.0; // 判決鏡（×3，AI 機器人特寫）每次最長 2.0 秒、每個事件只能一次
  // 對策拍的播報句逐字固定（只描述動作，不得加入位置、來源、結果等日誌沒有的細節）
  const FIX_SR = { 'fix:jig': '工程師蹲下，調整直振治具。', 'fix:valve': '工程師調整氣閥。', 'fix:selfmade-jig': '工程師裝上一塊自製的簡易治具。', 'fix:frequency': '工程師撥動頻率旋鈕。' };
  const hasTurn = (b) => JSON.stringify(b.robot).includes('headTurn');
  const isDisc = (b) => b.bubbles.some((q) => q.kind === 'discover');
  const beaconKey = (b) => JSON.stringify(b.beacons.map((q) => [q.floor, q.state]).sort());
  for (const sc of scriptsDoc.scripts) {
    const ev = evOf(sc.eventId);
    if (!ev) { probs.push(`${sc.id}：事件 ${sc.eventId} 不在 events.json`); continue; }
    if (sc.suspect === null && ev.suspected) probs.push(`${sc.id}：events.json 記載了懷疑（${ev.suspected}），劇本卻寫 suspect:null`);
    if (sc.suspect === 'model' && !(ev.suspected && ev.suspectedFloor === 'B3')) probs.push(`${sc.id}：劇本寫「日誌記載懷疑 AI 模型」，但 events.json 沒有對應的 suspected（B3）`);
    const wantRoot = ev.floor in FLOOR_OF ? FLOOR_OF[ev.floor] : null;
    if (sc.rootFloor !== wantRoot) probs.push(`${sc.id}：rootFloor＝${sc.rootFloor}，events.json 的樓層 ${ev.floor} 應對應 ${wantRoot}`);
    if (sc.symptomFloor !== SYMPTOM_FLOOR[ev.symptomClass]) probs.push(`${sc.id}：symptomFloor＝${sc.symptomFloor}，症狀類別 ${ev.symptomClass} 應對應 ${SYMPTOM_FLOOR[ev.symptomClass]}`);
    if (sc.beats.filter((b) => b.cam.k === 'verdict').length > 1) probs.push(`${sc.id}：判決鏡每個事件只能出現一次`);
    const names = new Set();
    const discoverAt = sc.beats.findIndex(isDisc);
    const allowedLamp = [sc.symptomFloor, sc.rootFloor].filter((x) => x !== null);
    let prevSpin = null;
    sc.beats.forEach((b, i) => {
      nBeats += 1;
      if (names.has(b.id)) probs.push(`${sc.id}：拍 id 重複 ${b.id}`);
      names.add(b.id);
      const src = b.source.startsWith(`${sc.eventId}.`) ? b.source.slice(sc.eventId.length + 1) : null;
      if (src === null || !SRC_OK.includes(src)) probs.push(`${sc.id}.${b.id}：出處 ${b.source} 不在白名單（${sc.eventId}.${SRC_OK.join('／')}）`);
      if (b.illustrative) {
        nIllu += 1;
        if (b.illustrative.eventId !== sc.eventId) probs.push(`${sc.id}.${b.id}：illustrative 的 eventId 必須是 ${sc.eventId}`);
        if (b.illustrative.from !== 'rootCause' || !ev.rootCause) probs.push(`${sc.id}.${b.id}：機制示意必須從日誌記載的根因推得`);
      }
      if (b.speed === 'low' && !isDisc(b) && OUTCOME.test(b.sr)) probs.push(`${sc.id}.${b.id}：sr 宣稱了日誌沒有的結果「${b.sr}」`);
      if (src && /^fix\d/.test(b.id) && FIX_SR[src] && b.sr !== FIX_SR[src]) probs.push(`${sc.id}.${b.id}：對策拍的播報句必須逐字等於固定句「${FIX_SR[src]}」，實際「${b.sr}」`);
      if (b.cam.k === 'verdict' && b.dur > VERDICT_MAX + 1e-9) probs.push(`${sc.id}.${b.id}：判決鏡 ${b.dur} 秒，上限 ${VERDICT_MAX} 秒`);
      if (OVERCLAIM.test(b.sr)) probs.push(`${sc.id}.${b.id}：sr 過度斷言「${b.sr}」`);
      // 畫面演了機制示意（零件流稀疏、轉盤空、機器人等待）就必須標 illustrative 並涵蓋對應項
      { const need = []; if (b.flow === 'sparse') need.push('flow-gap'); if (b.turnParts === 0) need.push('platter-empty'); if (JSON.stringify(b.robot).includes('"wait"') || b.robot === 'wait') need.push('robot-wait');
        for (const n of need) if (!(b.illustrative && b.illustrative.what.includes(n))) probs.push(`${sc.id}.${b.id}：畫面演了機制示意 ${n}，但沒有標 illustrative`); }
      const spins = b.beacons.filter((q) => q.state === 'spin');
      if (spins.length > 1) probs.push(`${sc.id}.${b.id}：同一拍有 ${spins.length} 盞燈在轉`);
      for (const q of b.beacons) {
        if (!['spin', 'steady', 'green'].includes(q.state)) probs.push(`${sc.id}.${b.id}：燈狀態 ${q.state} 不合法`);
        if (!(q.floor === 'roof' || [0, 1, 2, 3].includes(q.floor))) probs.push(`${sc.id}.${b.id}：燈位置 ${q.floor} 不合法`);
        else if (q.floor !== 'roof' && !allowedLamp.includes(q.floor)) probs.push(`${sc.id}.${b.id}：燈亮在樓層 ${q.floor}，只能是症狀層或根因層（${allowedLamp.join('、')}）`);
      }
      // 燈只在「出事、發現、修好」改變：懷疑與查找拍的燈必須與前一拍相同
      if (i > 0 && beaconKey(b) !== beaconKey(sc.beats[i - 1]) && !(isDisc(b) || isDisc(sc.beats[i - 1]))) probs.push(`${sc.id}.${b.id}：燈的狀態在非出事、發現、修好的拍改變`);
      for (const q of b.bubbles) {
        nBubbles += 1;
        const ai = q.ids.includes('brain') || q.ids.includes('q');
        if (!['logged', 'routine', 'bystander'].includes(q.basis)) probs.push(`${sc.id}.${b.id}：泡泡 basis ${q.basis} 不合法`);
        if (q.ids.length < 1 || q.ids.length > 3) probs.push(`${sc.id}.${b.id}：泡泡格數 ${q.ids.length}（1 到 3）`);
        if (q.basis === 'bystander') { nDashed += 1; if (q.kind !== 'suspect' || !q.ids.includes('brain')) probs.push(`${sc.id}.${b.id}：虛線泡泡只能是旁觀者對 AI 的懷疑`); }
        if (q.basis === 'routine') {
          nRoutine += 1;
          if (q.kind !== 'action' || ai) probs.push(`${sc.id}.${b.id}：routine 泡泡只能是動作，不能含 AI 或問號`);
          if (!(q.ids.length === 2 && q.ids[0] === 'look' && STATION_SYM.includes(q.ids[1]))) probs.push(`${sc.id}.${b.id}：routine 泡泡只能是「查看＋站點符號」，實際 ${q.ids.join('＋')}`);
        }
        if (q.basis === 'logged') {
          nLogged += 1;
          if (q.kind === 'suspect' && !(sc.suspect === 'model' && ev.suspected)) probs.push(`${sc.id}.${b.id}：實線的懷疑只能用在 events.json 有 suspected 的事件`);
          if (ai && !(sc.suspect === 'model' && ev.suspected)) probs.push(`${sc.id}.${b.id}：實線泡泡含 AI 或問號，但 events.json 沒有記載懷疑`);
          if (q.kind === 'action' && !/^[^.]+\.fix:/.test(b.source)) probs.push(`${sc.id}.${b.id}：日誌記載的動作泡泡必須掛在對策拍（fix:*）`);
          if (q.kind === 'action' && !LOGGED_ACTION_IDS.includes(q.ids.join())) probs.push(`${sc.id}.${b.id}：日誌記載的動作泡泡內容 ${q.ids.join('＋')} 不在白名單（調整／調整＋送料）`);
          if (q.kind === 'discover' && !DISCOVER_IDS.includes(q.ids.join())) probs.push(`${sc.id}.${b.id}：發現泡泡內容 ${q.ids.join('＋')} 不在白名單`);
          if (q.kind === 'discover' && !/\.(rootCause|fix:frequency)$/.test(b.source)) probs.push(`${sc.id}.${b.id}：發現泡泡的出處必須是根因或最後的對策`);
        }
        if (q.kind === 'suspect' && q.basis !== 'bystander' && q.basis !== 'logged') probs.push(`${sc.id}.${b.id}：懷疑泡泡的 basis 只能是 logged 或 bystander`);
        if (q.at === 'robot' && b.cam.k !== 'stack') probs.push(`${sc.id}.${b.id}：機器人的泡泡必須用雙層鏡，讓 1F 的空隙與機器人同框`);
      }
      // 換位（旋轉的樓層改變）必須發生在發現那一拍，且根因樓層已知
      const spinF = spins.length ? spins[0].floor : null;
      if (spinF !== null && prevSpin === null && spinF !== sc.symptomFloor) probs.push(`${sc.id}.${b.id}：出事時亮的燈必須在症狀層 ${sc.symptomFloor}，實際 ${spinF}`);
      if (spinF !== null && prevSpin !== null && spinF !== prevSpin) {
        if (!isDisc(b)) probs.push(`${sc.id}.${b.id}：燈換位不在發現拍`);
        if (sc.rootFloor === null) probs.push(`${sc.id}.${b.id}：根因樓層未知（null）卻有換位`);
      }
      if (spinF !== null) prevSpin = spinF;
      if (b.cam.k === 'verdict' && !(i > 0 && isDisc(sc.beats[i - 1]))) probs.push(`${sc.id}.${b.id}：判決鏡的前一拍必須是發現拍`);
      if (hasTurn(b)) {
        if (!(discoverAt >= 0 && i > discoverAt)) probs.push(`${sc.id}.${b.id}：搖頭必須晚於發現拍`);
        if (!(i > 0 && isDisc(sc.beats[i - 1]))) probs.push(`${sc.id}.${b.id}：搖頭的前一拍必須是發現拍`);
        if ([2, 3].includes(sc.rootFloor)) probs.push(`${sc.id}.${b.id}：根因在 B2／B3 時不搖頭`);
        if (!JSON.stringify(b.robot).includes('lookUp')) probs.push(`${sc.id}.${b.id}：搖頭之後必須抬頭看向送料機構`);
      }
      // 播報句要和這一拍的畫面特徵一致（句子互換、亂寫都抓得到）
      const kw = [];
      if (b.bubbles.some((q) => q.basis === 'bystander')) kw.push(/直覺/);
      if (hasTurn(b)) kw.push(/搖頭/);
      if (i === discoverAt) kw.push(/發現/);
      if (b.speed === 'dots') kw.push(/速度/);
      if (i === 0) kw.push(/速度/, /警示燈/);
      for (const re of kw) if (!re.test(b.sr)) probs.push(`${sc.id}.${b.id}：播報句缺少這一拍的特徵詞 ${re}（句子與畫面不一致）`);
    });
    if ([0, 1, null].includes(sc.rootFloor) && !sc.beats.some(hasTurn)) probs.push(`${sc.id}：根因不在 B2／B3，發現之後必須有搖頭拍`);
    if (new Set(sc.beats.map((b) => b.sr)).size !== sc.beats.length) probs.push(`${sc.id}：有兩拍的播報句完全相同`);
    // 修好：發現泡泡必須先於數字開始回升至少 0.5 秒；回升後不再掉回卡住；事件結束時速度為常態
    if (discoverAt >= 0) {
      const start = (idx) => sc.beats.slice(0, idx).reduce((a, x) => a + x.dur, 0);
      const rec = sc.beats.findIndex((b, i) => i > 0 && b.speed !== 'low');
      if (rec < 0) probs.push(`${sc.id}：速度從沒有回升`);
      else {
        if (start(rec) - start(discoverAt) < 0.5 - 1e-9) probs.push(`${sc.id}：發現泡泡只比速度回升早 ${(start(rec) - start(discoverAt)).toFixed(2)} 秒（至少 0.5）`);
        if (rec < discoverAt) probs.push(`${sc.id}：速度在發現拍之前就開始回升`);
        if (sc.beats.slice(rec).some((b) => b.speed === 'low')) probs.push(`${sc.id}：速度回升後又掉回卡住`);
      }
      if (sc.beats[sc.beats.length - 1].speed !== 'normal') probs.push(`${sc.id}：事件結束時速度不是常態`);
    }
    // 對策步驟數必須等於 events.json 的對策項目數
    const nFix = new Set(sc.beats.map((b) => b.source).filter((s) => s.startsWith(`${sc.eventId}.fix:`))).size;
    const nFixBeats = sc.beats.filter((b) => b.source.startsWith(`${sc.eventId}.fix:`) && b.bubbles.every((q) => q.kind !== 'discover') && /^(fix\d|fix_)/.test(b.id)).length;
    if (nFix && nFixBeats && nFixBeats !== nFix) probs.push(`${sc.id}：修理拍 ${nFixBeats} 個、對策出處 ${nFix} 種，不一致`);
    const wantFix = ev.fix.split(/、|與/).filter((x) => x.trim()).length;
    if (nFix && nFix !== wantFix) probs.push(`${sc.id}：對策拍 ${nFix} 個，events.json 的對策有 ${wantFix} 項（不得刪減或多編）`);
    const dashedHere = sc.beats.flatMap((b) => b.bubbles).filter((q) => q.basis === 'bystander').length;
    if (dashedHere > 1) probs.push(`${sc.id}：虛線泡泡每個事件最多 1 次，實際 ${dashedHere}`);
    if (sc.symptomFloor === sc.rootFloor) {
      const floors = new Set(sc.beats.flatMap((b) => b.beacons.filter((q) => q.state === 'spin').map((q) => q.floor)));
      if (floors.size > 1) probs.push(`${sc.id}：症狀層與根因層相同，燈不該換位（${[...floors].join('、')}）`);
    }
  }
  // 日常巡檢泡泡：實線、動作、出處 routine，不得冒用日誌
  if (worldDoc.routine.basis !== 'routine' || worldDoc.routine.source !== 'routine') probs.push('日常巡檢的泡泡 basis／source 必須是 routine，不得冒用日誌出處');
  for (const st of worldDoc.routine.stations) if (st.sym === 'q') probs.push('日常巡檢站不得用問號');
  add('V-2 honest-scripts', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 6).join('；') : `${scriptsDoc.scripts.length} 個劇本、${nBeats} 拍：rootFloor／symptomFloor 對照 events.json、出處在白名單、對策拍數＝events.json 項數；${nBubbles} 個泡泡（日誌 ${nLogged}、routine ${nRoutine}、虛線 ${nDashed}）；懷疑 AI 的實線泡泡 0（泡泡內容白名單）；機制示意 ${nIllu} 拍皆標 illustrative 並附 eventId；燈只在出事、發現、修好改變；搖頭晚於發現且之後抬頭；發現泡泡先於回升至少 0.5 秒、事件結束速度為常態；播報句含該拍特徵詞`);
});

// 排程、日常巡檢與浮動數字的性質（純函式，Node 直接算）
await guard('V-3 schedule-routine', () => {
  const probs = [];
  const w = makeWorld();
  const { info } = w;
  const sch = worldDoc.schedule;
  const len = info.eventLen(0);
  const D = sch.replayEvery - len;
  if (D < worldDoc.routine.settle + 10) probs.push(`日常段只有 ${D} 秒，太短`);
  const f8 = w.at(8);
  if (!(f8.phase === 'event' && f8.event === 'e21')) probs.push(`t=8 應在 E21 進行中，實際 ${f8.phase}`);
  if (!(sch.firstAt >= 6 && sch.firstAt <= 8)) probs.push(`首輪觸發時間 ${sch.firstAt} 不在約第 8 秒（6 到 8）`);
  // 事件每 replayEvery 秒重播，且兩次事件之間一定是日常
  for (const k of [0, 1, 2, 5]) {
    const s = info.startOf(k);
    if (w.at(s + 1).phase !== 'event') probs.push(`第 ${k + 1} 次事件沒有在 ${s} 秒觸發`);
    if (w.at(s + len + 1).phase !== 'routine') probs.push(`第 ${k + 1} 次事件結束後不是日常`);
  }
  // 日常巡檢：每一輪的路線連續、剛好填滿、結束時工程師回到 1F 電梯；四層都會去；順序有變化
  const orders = new Set(); const visited = new Set();
  for (let k = 0; k < 60; k += 1) {
    const legs = info.routine(k);
    let prev = 0;
    for (const l of legs) { if (Math.abs(l.t0 - prev) > 1e-9) probs.push(`第 ${k} 輪路線不連續`); prev = l.t1; }
    if (Math.abs(prev - D) > 1e-6) probs.push(`第 ${k} 輪路線長度 ${prev}，應為 ${D}`);
    const last = legs[legs.length - 1];
    if (last.kind !== 'idle' || last.floor !== 0 || last.t1 - last.t0 < worldDoc.routine.settle - 1e-6) probs.push(`第 ${k} 輪沒有回到 1F 電梯並留出 ${worldDoc.routine.settle} 秒`);
    const seq = legs.filter((l) => l.kind === 'dwell').map((l) => l.floor);
    seq.forEach((f) => visited.add(f));
    orders.add(seq.join());
  }
  if (visited.size !== 4) probs.push(`60 輪巡檢只去過 ${visited.size} 層`);
  if (orders.size < 4) probs.push(`60 輪巡檢的路線只有 ${orders.size} 種，重複感過高`);
  // 逐格掃描：日常中人與電梯的移動連續（沒有瞬移）；事件結束與日常開始接得上
  let jumps = 0; let maxDx = 0; let frames = 0; let walkFrames = 0;
  let pe = null;
  for (let t = sch.firstAt + len; t < sch.firstAt + sch.replayEvery * 6; t += FRAME) {
    const F = w.at(t);
    if (F.phase !== 'routine') { pe = null; continue; }
    frames += 1;
    if (pe) {
      if (F.eng && pe.eng && F.eng.floor === pe.eng.floor) { const dx = Math.abs(F.eng.x - pe.eng.x); maxDx = Math.max(maxDx, dx); if (dx > 6) jumps += 1; if (dx > 0.5) walkFrames += 1; }
      if (Math.abs(F.car.y - pe.car.y) > 10) jumps += 1;
    }
    pe = F;
  }
  if (jumps) probs.push(`日常中有 ${jumps} 次瞬移（單格移動超過上限）`);
  if (walkFrames < 200) probs.push(`日常中走動的格數只有 ${walkFrames}，工程師幾乎沒在巡檢`);
  const start = w.at(sch.firstAt + len + 0.01);
  if (!start.eng || Math.abs(start.eng.x - geo.CAR_X) > 1.5 || start.car.y !== geo.CAR_Y[0] || start.car.open !== 2) probs.push('事件結束時工程師與電梯沒有停在 1F 開門處，接不上日常');
  const end = w.at(sch.firstAt + sch.replayEvery - 0.01);
  if (!end.eng || Math.abs(end.eng.x - geo.CAR_X) > 1.5 || end.car.y !== geo.CAR_Y[0] || end.car.open !== 2) probs.push('日常結束時工程師與電梯沒有停在 1F 開門處，接不上下一次事件');
  add('V-3 schedule-routine', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `E21 在 ${sch.firstAt} 秒首發，每 ${sch.replayEvery} 秒重播；t=8 進行中；60 輪巡檢 ${orders.size} 種路線、四層都去、剛好填滿且回到 1F 電梯；日常 ${frames} 格最大單格位移 ${maxDx.toFixed(1)}px 無瞬移；事件與日常首尾接得上`);
});

// 浮動數字（Node 逐格）：常態 [805, 850]、卡住 [385, 415]、每次變化 ≤ 上限、更新間隔 1.2–2.0 秒；所有顯示的數字都在資料範圍內
await guard('V-4 floating-numbers-data', () => {
  const probs = [];
  const w = makeWorld();
  const NV = (k) => numbers[k].value;
  const FIXED = { normal: [805, 850], low: [385, 415] }; // 使用者決定第 11 條與 E21 的卡住範圍（守門常數；資料檔只准在其內）
  if (NV('speed.floatMin') < FIXED.normal[0] || NV('speed.floatMax') > FIXED.normal[1]) probs.push(`常態浮動範圍 ${NV('speed.floatMin')}–${NV('speed.floatMax')} 超出 ${FIXED.normal.join('–')}`);
  if (NV('speed.floatMin') <= NV('speed.after')) probs.push('常態下限必須高於日誌的 800+');
  if (NV('speed.lowMin') < FIXED.low[0] || NV('speed.lowMax') > FIXED.low[1]) probs.push(`卡住浮動範圍 ${NV('speed.lowMin')}–${NV('speed.lowMax')} 超出 ${FIXED.low.join('–')}`);
  let nNormal = 0; let nLow = 0; let minLow = Infinity; let maxLow = -Infinity; let minN = Infinity; let maxN = -Infinity; let stepMax = 0;
  const changes = []; let lastV = null; let lastT = 0; let fresh = true;
  const T1 = worldDoc.schedule.firstAt + worldDoc.schedule.replayEvery * 8;
  for (let k = 0; k * FRAME < T1; k += 1) {
    const t = k * FRAME + 1e-6;
    const F = w.at(t);
    for (const n of F.numbers) {
      const lo = NV(n.range[0]); const hi = NV(n.range[1]);
      if (n.value < lo || n.value > hi) probs.push(`t=${t.toFixed(1)} ${n.key}＝${n.value} 超出資料範圍 ${lo}–${hi}`);
      if (n.anchor && !numbers[n.anchor]) probs.push(`${n.key} 的錨點 ${n.anchor} 不在資料表`);
      if (n.anchor && (numbers[n.anchor].tier !== 'hollow' || numbers[n.anchor].source !== 'log')) probs.push(`${n.key} 的錨點 ${n.anchor} 不是日誌（hollow／log）`);
    }
    if (F.speedMode === 'normal') { const v = Number(F.speed.text); nNormal += 1; minN = Math.min(minN, v); maxN = Math.max(maxN, v); if (v < FIXED.normal[0] || v > FIXED.normal[1]) probs.push(`t=${t.toFixed(1)} 常態速度 ${v} 不在 ${FIXED.normal.join('–')}`); }
    if (F.speedMode === 'low') { const v = Number(F.speed.text); nLow += 1; minLow = Math.min(minLow, v); maxLow = Math.max(maxLow, v); if (v < FIXED.low[0] || v > FIXED.low[1]) probs.push(`t=${t.toFixed(1)} 卡住速度 ${v} 不在 ${FIXED.low.join('–')}`); }
    if (F.phase !== 'event' && F.speedMode !== 'normal') probs.push(`t=${t.toFixed(1)} 日常卻不是常態速度`);
    if (F.speedMode === 'normal') {
      const v = Number(F.speed.text);
      if (lastV !== null && v !== lastV) { stepMax = Math.max(stepMax, Math.abs(v - lastV)); if (!fresh) changes.push(t - lastT); fresh = false; lastT = t; }
      lastV = v;
    } else { lastV = null; fresh = true; }
  }
  if (stepMax > NV('speed.stepMax')) probs.push(`常態速度單次變化 ${stepMax} > 上限 ${NV('speed.stepMax')}`);
  const shortGap = changes.filter((g) => g < 1.0 || g > 2.2).length;
  if (shortGap > changes.length * 0.02) probs.push(`常態速度更新間隔不在 1.2–2.0 秒：${shortGap}/${changes.length}`);
  if (Math.abs(minLow - NV('speed.before')) > 20 || Math.abs(maxLow - NV('speed.before')) > 20) probs.push(`卡住速度 ${minLow}–${maxLow} 離日誌錨點 ${NV('speed.before')} 太遠`);
  if (nLow === 0 || nNormal === 0) probs.push('沒有同時取到常態與卡住的取樣');
  if (maxN - minN < 20) probs.push(`常態速度只在 ${minN}–${maxN} 之間動，浮動太小`);
  add('V-4 floating-numbers-data', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `逐格 ${Math.round(T1 / FRAME)} 格：常態 ${nNormal} 格落在 ${minN}–${maxN}（限 ${FIXED.normal.join('–')}）、卡住 ${nLow} 格落在 ${minLow}–${maxLow}（錨點 ${NV('speed.before')}）；單次變化 ≤${stepMax}（上限 ${NV('speed.stepMax')}）；所有顯示數字都在資料範圍內且錨點為日誌`);
});

// 因果同框：懷疑拍的雙層鏡必須同時框到「1F 轉盤」與「B3 機器人」，且那一拍畫的是轉盤沒有零件、機器人在等
await guard('V-6 causal-frame', () => {
  const probs = [];
  const sc0 = scriptsDoc.scripts[0];
  let n = 0;
  for (const sc of scriptsDoc.scripts) for (const b of sc.beats) {
    if (b.cam.k !== 'stack') continue;
    n += 1;
    const r = geo.camRect(b.cam, worldDoc.camera.scales);
    const inside = (p, x, y, w, h) => x >= p.x && x + w <= p.x + p.w && y >= p.y && y + h <= p.y + p.h;
    if (!inside(r.parts[0], 208, 38, 60, 36)) probs.push(`${sc.id}.${b.id}：上半沒有完整框到 1F 的玻璃轉盤`);
    if (!inside(r.parts[1], geo.ROBOT_POS.x - 2, geo.ROBOT_POS.y - 17, 16, 36)) probs.push(`${sc.id}.${b.id}：下半沒有完整框到 B3 機器人與它的泡泡`);
    if (b.turnParts !== 0 || b.flow !== 'sparse') probs.push(`${sc.id}.${b.id}：同框的那一拍轉盤應是空的、零件流稀疏`);
    if (!/^(wait|lookL)$/.test(JSON.stringify(b.robot).replace(/.*"wait".*/, 'wait'))) probs.push(`${sc.id}.${b.id}：同框的那一拍機器人應在等待`);
    if (b.dur < 2) probs.push(`${sc.id}.${b.id}：同框至少 2 秒，實際 ${b.dur}`);
  }
  if (!n) probs.push('沒有任何雙層鏡的拍（因果同框檢查失效）');
  const w = makeWorld();
  const f = w.at(worldDoc.schedule.firstAt + 3 + 1.5);
  if (f.cam.k !== 'stack' || f.turnParts !== 0 || f.robot.pose !== 'wait' && f.robot.pose !== 'lookL') probs.push('懷疑拍中段的世界狀態不是「轉盤空、機器人等」');
  void sc0;
  add('V-6 causal-frame', probs.length === 0, probs.length ? probs.join('；') : `${n} 個雙層鏡的拍：上半框到 1F 玻璃轉盤、下半框到 B3 機器人與泡泡，倍率 ${worldDoc.camera.scales.stack}（整數）；那一拍轉盤無零件、零件流稀疏、機器人等待；至少 2 秒`);
});

// 日常巡檢泡泡（走時間軸逐格檢查）：每次停留的前 bubbleFor 秒必出「查看＋該層站點符號」實線泡泡（類型 action、出處 routine）；其餘時間沒有泡泡；日常中的泡泡不得是懷疑、不得含問號
await guard('V-K routine-bubbles', () => {
  const probs = [];
  const w = makeWorld();
  const R = worldDoc.routine;
  const SYM_OF = ['gear', 'cam', 'tag', 'brain']; // 站點符號與樓層招牌同形（守門常數）
  const sch = worldDoc.schedule; const len = w.info.eventLen(0);
  let dwells = 0; let shown = 0; let stray = 0;
  if (R.basis !== 'routine' || R.source !== 'routine') probs.push('日常泡泡的 basis／source 必須是 routine');
  if (!(R.bubbleFor >= 1.5) || !(R.dwell[0] >= R.bubbleFor)) probs.push(`巡檢泡泡停留 ${R.bubbleFor} 秒不足（守門下限 1.5 秒，且不得長於最短停留 ${R.dwell[0]} 秒）`);
  for (let k = 0; k < 60; k += 1) {
    const legs = w.info.routine(k);
    const base = w.info.startOf(k) + len;
    for (const l of legs.filter((x) => x.kind === 'dwell')) {
      dwells += 1;
      for (let t = base + l.t0 + 0.02; t < base + l.t1; t += FRAME) {
        const F = w.at(t);
        const early = t - (base + l.t0) < R.bubbleFor - 0.05;
        if (early) {
          const b = F.bubbles;
          if (b.length !== 1) { probs.push(`第 ${k} 輪停留（樓層 ${l.floor}）前 ${R.bubbleFor} 秒沒有恰好 1 個泡泡（${b.length}）`); break; }
          const q = b[0];
          if (q.ids.join() !== ['look', SYM_OF[l.floor]].join()) probs.push(`第 ${k} 輪樓層 ${l.floor} 的巡檢泡泡是 ${q.ids.join('＋')}，應為 look＋${SYM_OF[l.floor]}`);
          if (q.owner !== 'eng' || !F.eng || F.eng.walking) probs.push(`第 ${k} 輪巡檢泡泡必須掛在停下來的工程師頭上（${q.owner}／走路 ${F.eng && F.eng.walking}）`);
          if (q.basis !== 'routine' || q.kind !== 'action' || q.dashed) probs.push(`第 ${k} 輪巡檢泡泡的 basis／kind 不是 routine／action 實線（${q.basis}／${q.kind}）`);
          shown += 1;
        } else if (t - (base + l.t0) > R.bubbleFor + 0.05 && F.bubbles.length) stray += 1;
      }
    }
    // 日常中任何時刻的泡泡都必須是巡檢泡泡
    for (let t = base + 0.01; t < base + (sch.replayEvery - len) - 0.01; t += FRAME) {
      const F = w.at(t);
      // 逐格：泡泡只能在「停下來查看」的前 bubbleFor 秒出現；走路、電梯移動、開關門、待命各段都必須是 0 個
      { const rt = t - base; const leg = legs.find((l) => rt >= l.t0 && rt < l.t1);
        const allowed = leg && leg.kind === 'dwell' && rt - leg.t0 < R.bubbleFor + 0.05;
        if (F.bubbles.length && !allowed) { probs.push(`第 ${k} 輪在「${leg ? leg.kind : '?'}」段出現泡泡（只能在停下來查看的前 ${R.bubbleFor} 秒）`); break; } }
      for (const q of F.bubbles) {
        if (q.basis !== 'routine' || q.kind !== 'action' || q.ids.includes('q') || q.ids[0] !== 'look') { probs.push(`第 ${k} 輪日常出現非巡檢泡泡 ${q.ids.join('＋')}（${q.basis}／${q.kind}）`); break; }
        if (q.owner !== 'eng') { probs.push(`第 ${k} 輪日常泡泡掛在 ${q.owner} 頭上（只能掛在人物頭上，不得掛在 AI 機器人）`); break; }
        if (!F.eng || F.eng.walking) { probs.push(`第 ${k} 輪日常泡泡在走路途中出現（只能在角色停下來時出現）`); break; }
      }
    }
    if (probs.length > 5) break;
  }
  if (stray) probs.push(`停留的 ${R.bubbleFor} 秒之後仍有泡泡（${stray} 格）`);
  if (dwells < 100) probs.push(`60 輪只有 ${dwells} 次停留，檢查失效`);
  add('V-K routine-bubbles', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `60 輪 ${dwells} 次停留：每次前 ${R.bubbleFor} 秒都出「查看＋站點符號」（符號與樓層招牌同形，${shown} 格），basis＝routine、kind＝action、實線；其餘時間沒有泡泡；日常中沒有任何懷疑或問號泡泡`);
});

// 光敏設計層（輔助，不是保證）：已登記的閃爍與明暗切換週期在 world.json 的 flicker；每一個的有效頻率（1／週期）必須 ≤2Hz（對 WCAG 的 3Hz 留餘裕）。
// 短暫出現的元素（例如黃框只亮 2.5 秒）也一樣檢查。另以靜態掃描抓常見的寫死頻率寫法，抓不到的寫法要靠 V-D 的輸出量測。
await guard('V-D2 flicker-design', () => {
  const probs = [];
  const FL = worldDoc.flicker;
  const KEYS = ['beaconPeriod', 'speedPeriod', 'warnPeriod', 'hiPeriod', 'eyePeriod', 'labelPeriod', 'walkPeriod', 'headTurnPeriod', 'lampPeriod', 'cardPeriod'];
  const HZ_DESIGN = 2;
  const rows = [];
  for (const k of KEYS) {
    if (!(k in FL)) { probs.push(`flicker 缺少 ${k}`); continue; }
    const hz = 1 / FL[k]; rows.push(`${k.replace('Period', '')} ${hz.toFixed(2)}Hz`);
    if (!(FL[k] > 0) || hz > HZ_DESIGN + 1e-9) probs.push(`${k}＝${FL[k]} 秒，有效頻率 ${hz.toFixed(2)}Hz > 設計上限 ${HZ_DESIGN}Hz`);
  }
  for (const k of Object.keys(FL)) if (!KEYS.includes(k)) probs.push(`flicker 有未登記的項目 ${k}（新增閃爍元素必須先登記並納入輸出量測）`);
  for (const f of ['src/world.js', 'src/scene.js', 'src/render.js']) {
    const code = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    // 輔助靜態掃描（只能抓常見寫法，無法保證抓到所有寫法；主要把關是 V-D 的全週期全畫面輸出量測）
    if (/Math\.floor\(\s*(?:S\.)?t\s*\*\s*[\d.]+\s*\)\s*(?:%\s*2|&\s*1)/.test(code)) probs.push(`${f} 內有寫死頻率的明暗切換（Math.floor(t * N) % 2 或 & 1），週期請放在 world.json 的 flicker`);
    if (/Math\.(?:sin|cos)\(\s*(?:S\.)?t\s*\*/.test(code)) probs.push(`${f} 內有以時間直接取 sin／cos 的亮度調變`);
    for (const m of code.matchAll(/\bhalf\(\s*[^,()]+,\s*([^)]*)\)/g)) if (!m[1].trim().startsWith('FLK.')) probs.push(`${f} 的 half(…, ${m[1].trim()}) 週期不是讀自 world.json 的 flicker`);
  }
  add('V-D2 flicker-design', probs.length === 0, probs.length ? probs.join('；') : `world.json 登記的 ${KEYS.length} 個閃爍／旋轉定義，有效頻率皆 ≤${HZ_DESIGN}Hz（${rows.join('、')}）；輔助靜態掃描未發現寫死頻率的明暗切換（掃描只涵蓋常見寫法）`);
});

// 世界是純函式：同一個時間在任何存取順序、任何執行個體下結果都一樣（沒有任何執行期亂數）
await guard('V-5 world-pure', () => {
  const probs = [];
  const A = makeWorld(); const B = makeWorld();
  const ts = [];
  for (let k = 0; k < 400; k += 1) ts.push(k * 1.37 + 0.01);
  ts.push(1800.5, 3600.25, 86400.1);
  const key = (F) => JSON.stringify({ ...F, numbers: F.numbers });
  const ra = ts.map((t) => key(A.at(t)));
  const order = ts.map((t, i) => [t, i]).reverse();
  const rb = new Array(ts.length);
  for (const [t, i] of order) rb[i] = key(B.at(t));
  let diff = 0;
  ts.forEach((t, i) => { if (ra[i] !== rb[i]) diff += 1; });
  if (diff) probs.push(`${diff}/${ts.length} 個時間點在不同存取順序下結果不同`);
  const again = ts.filter((t, i) => key(A.at(t)) !== ra[i]).length;
  if (again) probs.push(`${again} 個時間點重複查詢結果不同`);
  add('V-5 world-pure', probs.length === 0, probs.length ? probs.join('；') : `${ts.length} 個時間點（含 1 小時、1 天後）：兩個執行個體、正序與倒序存取，結果逐欄相同`);
});

// 資料表數字必須與 content-audit 核可的值一致（白名單；改資料表的值就會被抓到）
await guard('L1-S15 numbers-audit', () => {
  const AUDIT = {
    'speed.before': [400, 'hollow'], 'speed.after': [800, 'hollow'], 'dataset.ok': [56, 'solid'], 'case.misjudgePct': [90, 'hollow'],
    'records.optimize': [28, 'hollow'], 'sop.steps': [7, 'hollow'], 'cls.0': [2, 'solid'], 'cls.1': [3, 'solid'], 'cls.2': [4, 'solid'], 'cls.3': [6, 'solid'], 'cls.4': [7, 'solid'],
    'scope.dMin': [1, 'hollow'], 'scope.dMax': [30, 'hollow'],
    // V1 新增的示意數字（mock）：常態速度浮動是使用者決定（第 11 條），其餘為示意幅度
    'speed.floatMin': [805, 'mock'], 'speed.floatMax': [850, 'mock'], 'speed.lowMin': [385, 'mock'], 'speed.lowMax': [415, 'mock'], 'speed.stepMax': [8, 'mock'],
    'count.ok.min': [100, 'mock'], 'count.ok.max': [999, 'mock'], 'count.ng.min': [0, 'mock'], 'count.ng.max': [99, 'mock'], 'count.ng.every': [20, 'mock'],
    'grid.cams.cols': [4, 'mock'], 'grid.cams.rows': [3, 'mock'], 'grid.cells': [8, 'mock'],
  };
  const probs = [];
  for (const [k, [v, tier]] of Object.entries(AUDIT)) {
    const n = numbers[k];
    if (!n) { probs.push(`缺少 ${k}`); continue; }
    if (n.value !== v) probs.push(`${k}＝${n.value}，核可值為 ${v}`);
    if (n.tier !== tier) probs.push(`${k} tier＝${n.tier}，應為 ${tier}`);
  }
  for (const k of Object.keys(numbers)) if (!AUDIT[k]) probs.push(`${k} 不在核可清單`);
  add('L1-S15 numbers-audit', probs.length === 0, probs.length ? probs.join('；') : `${Object.keys(AUDIT).length} 個資料表數字都與核可值（日誌 400、800；常態浮動 805–850、卡住 385–415 為示意）及 tier 一致`);
});

// 資料檔與程式碼的文字用詞：ML 的「資料」一律「訓練資料」（或「資料集」），機構一律「送料機構」；資料檔文字不得寫死阿拉伯數字
await guard('L1-S19 terms', () => {
  const probs = [];
  const strs = [];
  const walk = (o) => { if (typeof o === 'string') strs.push(o); else if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (!['$comment', 'label', 'id', 'eventId', 'events', 'source', 'kind', 'at', 'ids', 'basis', 'sym', 'state', 'k', 'hi', 'speed', 'flow', 'robot', 'pose', 'view'].includes(k)) walk(v); };
  walk(worldDoc); walk(scriptsDoc);
  const dataTexts = strs.length;
  for (const e of events) for (const k of ['symptom', 'rootCause', 'fix', 'suspected']) if (e[k]) strs.push(e[k]);
  strs.push(read('index.html').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ''));
  for (const f of readdirSync(join(ROOT, 'src')).filter((x) => x.endsWith('.js'))) strs.push(...stringLiterals(read(`src/${f}`)));
  for (const t of strs) {
    if (t.replace(/訓練資料|資料集/g, '').includes('資料')) probs.push(`單獨的「資料」：${t.slice(0, 16)}`);
    if (/(?<!送料)機構/.test(t)) probs.push(`單獨的「機構」：${t.slice(0, 16)}`);
  }
  for (const t of strs.slice(0, dataTexts)) if (/\d/.test(t.replace(TOKENS, '').replace(/\{[^}]+\}/g, ''))) probs.push(`資料檔文字含阿拉伯數字：${t.slice(0, 14)}`);
  for (const t of strs.slice(0, dataTexts)) if (/證明|一定|完全|百分之百|絕對/.test(t)) probs.push(`文字過度斷言：${t.slice(0, 14)}`);
  for (const t of strs.slice(0, dataTexts)) if (/主因/.test(t)) probs.push(`出現「主因」（日誌沒寫明原因時不得宣稱）：${t.slice(0, 14)}`);
  if (/600/.test(JSON.stringify([worldDoc, scriptsDoc, numbers]))) probs.push('資料含 600（稽核找不到出處）');
  add('L1-S19 terms', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `掃描 ${strs.length} 個字串：沒有單獨的「資料」或「機構」；world.json 與劇本的 ${dataTexts} 個文字沒有阿拉伯數字`);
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
// 名稱掃描與其他檢查共用同一份檔案規則，並行執行以減少等待。
const localNamesId = 'L1-4b local-names';
let scanSelfTestError;
if (selected(localNamesId)) {
  const fixture = mkdtempSync(join(ROOT, '.scan-fixture-'));
  const file = join(fixture, 'fixture.txt');
  try {
    const term = 'syntheticquartzneedle';
    writeFileSync(file, term, 'utf8');
    const { hits } = scanRepo(fixture, '', entriesFromTerms([term]));
    if (!hits.some(({ file, kind }) => file === 'fixture.txt' && kind === 'hash:local')) {
      scanSelfTestError = '合成詞未經同一條 repo 掃描路徑命中';
    }
  } finally {
    if (existsSync(file)) unlinkSync(file);
    rmdirSync(fixture);
  }
}
const localNames = selected(localNamesId) && !scanSelfTestError ? new Promise((done) => {
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { readFileSync } = require('node:fs');
    const { join } = require('node:path');
    (async () => {
      const start = performance.now();
      const { root, scanner } = workerData;
      const { loadLocalTerms, scanRepo, entriesFromTerms } = await import(scanner);
      const terms = loadLocalTerms();
      if (terms === null) { parentPort.postMessage({ skipped: true }); return; }
      const hashes = readFileSync(join(root, 'scripts/sensitive.sha256'), 'utf8');
      const { hits, files } = scanRepo(root, hashes, entriesFromTerms(terms));
      const localHits = hits.filter(({ kind }) => kind === 'hash:local' || kind.endsWith(':hash:local'));
      parentPort.postMessage({
        count: terms.length, files, hitCount: localHits.length,
        hitFiles: localHits.slice(0, 5).map(({ file }) => file),
        ms: Math.round(performance.now() - start),
      });
    })().catch((error) => parentPort.postMessage({ error: error.message }));
  `, { eval: true, workerData: { root: ROOT, scanner: new URL('./lib/scan.mjs', import.meta.url).href } });
  worker.once('message', done);
  worker.once('error', (error) => done({ error: error.message }));
  worker.once('exit', (code) => done({ error: '名稱掃描執行緒未回傳結果（結束碼 ' + code + '）' }));
}) : null;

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
// A3：D4-b 固定背景資料（ADR 0003 第 1 期；靜態檢查，瀏覽器端的 A3-7 在下方）
// ============================================================
const skip = (id, detail) => { if (!ONLY || ONLY.test(id)) checks.push({ id, pass: true, skipped: true, detail }); };
await runStatic({ ROOT, add, guard, skip });
const actorIndex = checks.length;
const actorChecks = new Promise((resolve) => {
  const worker = new Worker(new URL('./lib/d4-actor-checks.mjs', import.meta.url), {
    workerData: { verifyActors: { ROOT, only: ONLY?.source } },
  });
  worker.once('message', resolve);
  worker.once('error', (error) => resolve({ error: error.message }));
  worker.once('exit', (code) => resolve({ error: '人物驗證執行緒未回傳結果，結束碼 ' + code }));
}).catch((error) => ({ error: error.message }));

// ============================================================
// 瀏覽器相關
// ============================================================
const d4Doc = json('data/d4-world.json');
const ambient = selected('D4-ambient') ? startD4Ambient(d4Doc, numbers) : null;
const fxIds = ['symbols', 'script', 'default', 'bubble', 'beacon', 'flicker'].map((id) => 'D4-fx-' + id);
const fxChecks = fxIds.some(selected) ? new Promise((resolve) => {
  const worker = new Worker(new URL('./lib/d4-fx-checks.mjs', import.meta.url), {
    workerData: { fx: { ROOT, pattern: process.env.VERIFY_ONLY } },
  });
  worker.once('message', resolve);
  worker.once('error', (error) => resolve({ error: error.message }));
  worker.once('exit', (code) => resolve({ error: '效果檢查未回傳結果，結束碼 ' + code }));
}).catch((error) => ({ error: error.message })) : null;
const { server, origin } = await serve();
let browser = null;
const allRequests = [];
const allFailed = [];
const collect = (pg) => { allRequests.push(...pg.requests); allFailed.push(...pg.failed); };
async function withPage(query, opts, fn) {
  const pg = await Page.open(browser, `${origin}/index.html${query}`, opts);
  try { return await fn(pg); } finally { collect(pg); await pg.close(); }
}

async function withIsolatedPage(query, opts, fn) {
  const { browserContextId } = await browser.send('Target.createBrowserContext', { disposeOnDetach: true });
  try {
    return await withPage(query, { ...opts, browserContextId }, fn);
  } finally {
    await browser.send('Target.disposeBrowserContext', { browserContextId });
  }
}

const GRAB = `(() => { const c = document.getElementById('c'); return c.getContext('2d').getImageData(0, 0, c.width, c.height).data; })()`;
const FRAME_HASH = `(async () => {
  const digest = await crypto.subtle.digest('SHA-256', ${GRAB});
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
})()`;

// L1-8b kiosk 長跑：加速時鐘 1 小時，每 15 分鐘量一次記憶體；總成長 ≤1MB，且最後 15 分鐘的成長（斜率）≤0.1MB，抓得到緩慢洩漏
async function measureKioskSoak(pg) {
  await pg.send('HeapProfiler.collectGarbage');
  const before = (await pg.send('Runtime.getHeapUsage')).usedSize;
  const t0 = await pg.eval('__pf.engine?.ticks ?? __pf.ticks()');
  const chunks = [];
  let prev = before;
  for (let i = 0; i < 4; i += 1) {
    await pg.eval(`__pf.engine ? __pf.engine.advance(${15 * 60}) : __pf.advance(${15 * 60})`);
    await pg.send('HeapProfiler.collectGarbage');
    const now = (await pg.send('Runtime.getHeapUsage')).usedSize;
    chunks.push((now - prev) / 1048576);
    prev = now;
  }
  const t1 = await pg.eval('__pf.engine?.ticks ?? __pf.ticks()');
  const growthMB = (prev - before) / 1048576;
  const stepsExpected = Math.floor((3600) / (1 / 12));
  const probs = [];
  if (pg.errors.length) probs.push(`主控台錯誤 ${pg.errors.length}：${pg.errors[0]}`);
  if (growthMB > 1) probs.push(`記憶體成長 ${growthMB.toFixed(2)}MB 超過 1MB`);
  if (chunks[3] > 0.1) probs.push(`最後 15 分鐘仍成長 ${chunks[3].toFixed(2)}MB（斜率超過 0.1MB，疑似洩漏）`);
  if (t1 - t0 < stepsExpected) probs.push(`時鐘只走了 ${t1 - t0} 步（應 ${stepsExpected}）`);
  return { pass: probs.length === 0, detail: probs.length ? probs.join('；') : `加速時鐘 1 小時（${t1 - t0} 步），主控台錯誤 0，記憶體總成長 ${growthMB.toFixed(2)}MB（門檻 1MB），每 15 分鐘 ${chunks.map((c) => c.toFixed(2)).join('／')}MB（最後一段門檻 0.1MB）` };
}

try {
  browser = await Browser.launch(); watchdogBrowser = browser;

  // ?????????????????????????????
  const startKioskSoak = (query, width, height) => (async () => {
    const began = performance.now();
    const { browserContextId } = await browser.send('Target.createBrowserContext', { disposeOnDetach: true });
    let page;
    try {
      page = await Page.open(browser, `${origin}/index.html${query}`, { width, height, browserContextId });
      const result = await measureKioskSoak(page);
      return { result, page, ms: Math.round(performance.now() - began) };
    } finally {
      if (page) await page.close();
      await browser.send('Target.disposeBrowserContext', { browserContextId });
    }
  })().catch((error) => ({ error }));
  const kioskSoak = selected('L1-8b kiosk-soak') ? Promise.all([
    startKioskSoak('?kiosk', 1280, 720),
    startKioskSoak('?d4&kiosk&fx=demo', 960, 600),
  ]) : null;



  // ============================================================
  // 瀏覽器端的共用工具：在頁面內逐格渲染並量測「畫出來的像素」（獨立於資料模型）
  // ============================================================
  const PALINT = PALETTE_HEX.map((h) => parseInt(h.slice(1), 16));
  const SEG_INV = Object.fromEntries(Object.entries(pix.SEG).map(([d, s]) => [[...s].sort().join(''), d]));
  const HELPERS = `(() => {
    const PAL = ${JSON.stringify(PALINT)};
    const SEGI = ${JSON.stringify(SEG_INV)};
    const OFF = { a: [4, 0], b: [6, 4], c: [6, 10], d: [4, 12], e: [0, 10], f: [0, 4], g: [4, 6] };
    const LIT = ${JSON.stringify(geo.LIT)};
    const BX = ${geo.BEACON_X}; const BY = ${JSON.stringify(geo.BEACON_Y)}; const ROOF = ${JSON.stringify(geo.ROOF_BEACON)};
    const g = () => __pf.sceneCanvas().getContext('2d');
    const col = (d, i) => (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    window.__v = {
      at(k) { __pf.seek(k / 12 + 1e-6); return __pf.frame(); },
      atT(t) { __pf.renderAt(t); return __pf.frame(); },
      decodeSpeed() {
        const d = g().getImageData(${geo.SPEED_AT.x}, ${geo.SPEED_AT.y}, 36, 15).data;
        let s = ''; let lit = -1;
        for (let i = 0; i < 3; i++) {
          let bits = '';
          for (const seg of 'abcdefg') { const [ox, oy] = OFF[seg]; const c = col(d, (oy * 36 + i * 12 + ox) * 4); if (c === PAL[6] || c === PAL[3]) { bits += seg; lit = c; } }
          s += SEGI[bits] !== undefined ? SEGI[bits] : (bits === '' ? '' : '?');
        }
        if (s === '') { const c = col(d, (7 * 36 + 4) * 4); return { s: c === PAL[4] ? 'dots' : '', lit }; }
        return { s, lit };
      },
      lamp(f) {
        const X = f === 'roof' ? ROOF.x : BX; const Y = f === 'roof' ? ROOF.y : BY[f];
        const d = g().getImageData(X, Y, 7, 5).data; const set = new Set(); let bright = 0; let sum = 0;
        for (let i = 0; i < d.length; i += 4) {
          const c = col(d, i); const px = (i / 4) % 7; const py = Math.floor(i / 28);
          if (c === PAL[16]) bright += 1;
          sum += d[i] + d[i + 1] + d[i + 2];
          if ((py >= 1 && py <= 3 && px >= 1 && px <= 5) || py === 4) set.add(PAL.indexOf(c)); // 只看燈本體的像素，不含背景
        }
        return { colors: [...set], bright, lum: sum / 35 };
      },
      count15(f) { const r = LIT[f]; const d = g().getImageData(r[0], r[1], r[2], r[3]).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (col(d, i) === PAL[15]) n += 1; return n; },
      area(f) { return LIT[f][2] * LIT[f][3]; },
      lum(x, y, w, h) { const d = g().getImageData(x, y, w, h).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return s / (w * h); },
      blocksUniform(s) {
        const c = document.getElementById('c'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let bad = 0;
        for (let by = 0; by + s <= c.height; by += s) for (let bx = 0; bx + s <= c.width; bx += s) {
          const a = col(d, (by * c.width + bx) * 4);
          for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) if (col(d, ((by + j) * c.width + bx + i) * 4) !== a) { bad += 1; j = s; break; }
        }
        return bad;
      },
      findEng(out) {
        const d = (out ? document.getElementById('c').getContext('2d') : g()).getImageData(0, 0, 480, 270).data; const Wd = 480;
        const run = (y, x, c) => { let n = 0; while (x + n < Wd && col(d, (y * Wd + x + n) * 4) === PAL[c]) n++; return n; };
        for (let y = 0; y < 269; y++) for (let x = 0; x < Wd; x++) {
          if (col(d, (y * Wd + x) * 4) !== PAL[14] || (x > 0 && col(d, (y * Wd + x - 1) * 4) === PAL[14])) continue;
          if (run(y, x, 14) < 4) continue;
          for (let dy = 1; dy <= 3; dy++) for (let xx = Math.max(0, x - 6); xx < x + 24; xx++) if (col(d, ((y + dy) * Wd + xx) * 4) === PAL[13] && run(y + dy, xx, 13) >= 7) return { x: xx, y };
        }
        return null;
      },
      bubblePx(b) { const d = g().getImageData(b.X + 2, b.Y + 1, 1, 1).data; const c = col(d, 0); return c === PAL[7] ? 'solid' : c === PAL[3] ? 'dashed' : 'other'; },
    };
    return true;
  })()`;
  const FRAMES_PER_CYCLE = Math.round(worldDoc.schedule.replayEvery * 12);

  // ---------- L1-5 縮放：整數倍、無水平捲軸、可見文字都 ≥14px ----------
  await guard('L1-5 viewport', async () => {
    const probs = [];
    const detail = [];
    for (const [w, h, want] of [[1920, 1080, 3], [1280, 720, 2], [1366, 768, 2]]) { // 標題在畫布上方，要留出一行的高度
      await withPage('?static', { width: w, height: h }, async (pg) => {
        const m = await pg.eval(`(() => { const c = document.getElementById('c'); const r = c.getBoundingClientRect(); return { cw: c.width, ch: c.height, rw: r.width, rh: r.height, sw: document.documentElement.scrollWidth, iw: innerWidth }; })()`);
        const scale = m.rw / 480;
        detail.push(`${w}×${h}＝×${scale}`);
        if (m.cw !== 480 || m.ch !== 270) probs.push(`${w}×${h} Canvas 非 480×270`);
        if (!Number.isInteger(scale) || scale !== want || m.rh / 270 !== scale) probs.push(`${w}×${h} 倍率應為整數 ${want}，實際 ${scale}`);
        if (m.sw > m.iw) probs.push(`${w}×${h} 有水平捲軸（${m.sw}>${m.iw}）`);
      });
    }
    const SIZES = [[2560, 1440, false], [960, 540, false], [959, 540, false], [844, 390, true], [667, 375, true], [768, 1024, false], [767, 1024, true], [390, 844, true], [360, 640, true]];
    for (const [w, h, mobile] of SIZES) {
      await withPage('?static', { width: w, height: h, mobile }, async (pg) => {
        const m = await pg.eval(`(() => {
          const c = document.getElementById('c'); const r = c.getBoundingClientRect();
          const small = []; let seen = 0;
          const vis = (n) => { for (let e = n; e && e !== document.body; e = e.parentElement) { if (getComputedStyle(e).display === 'none') return false; const b = e.getBoundingClientRect(); if (b.width <= 1 && b.height <= 1) return false; } return true; };
          document.body.querySelectorAll('*').forEach((n) => {
            if (!vis(n) || ![...n.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim())) return;
            seen += 1; const fs = parseFloat(getComputedStyle(n).fontSize); if (fs < 14) small.push(n.tagName + ':' + fs);
          });
          const tr = document.getElementById('title').getBoundingClientRect();
          return { rw: r.width, rb: r.bottom, rt: r.top, tb: tr.bottom, tt: tr.top, ih: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth, compact: document.body.classList.contains('compact'), small, seen };
        })()`);
        if (m.tb > m.rt + 0.5) probs.push(`${w}×${h} 標題壓在畫布上（標題底 ${Math.round(m.tb)}＞畫布頂 ${Math.round(m.rt)}）`);
        if (w > h && (m.rb > m.ih + 0.5 || m.tt < -0.5)) probs.push(`${w}×${h} 橫向時畫布或標題超出視窗（畫布底 ${Math.round(m.rb)}／視窗高 ${m.ih}）`);
        detail.push(`${w}×${h}＝${m.compact ? '手機版面' : '整數倍'}（畫布 ${Math.round(m.rw)}px）`);
        if (m.sw > m.iw) probs.push(`${w}×${h} 有水平捲軸（${m.sw}>${m.iw}）`);
        if (m.rw > w) probs.push(`${w}×${h} 畫布過寬`);
        if (m.small.length) probs.push(`${w}×${h} 字級不足 14px：${m.small.slice(0, 3).join('、')}`);
        if (m.seen !== 1) probs.push(`${w}×${h} 可見文字節點應只有標題 1 個，實際 ${m.seen}`);
        if (!m.compact && Number.isInteger(m.rw / 480) === false) probs.push(`${w}×${h} 桌面版面倍率非整數`);
      });
    }
    add('L1-5 viewport', probs.length === 0, probs.length ? probs.join('；') : detail.join('；'));
  });

  // ---------- L1-6 調色盤（含動畫各時間點、鏡頭三級、kiosk、靜態分格） ----------
  await guard('L1-6 palette', async () => {
    const allowed = new Set(PALETTE_HEX.map((h) => (parseInt(h.slice(1), 16))));
    const bad = new Set();
    let frames = 0;
    const times = [null, 0, 1.7, 3.4, 5.0, 8.0, 10.5, 13.2, 16.0, 19.0, 22.0, 25.0, 28.5, 31.0, 33.5, 36.0, 60.0, 98.0, 120.0];
    for (const q of ['?static', '?static&kiosk']) await withPage(q, { width: 1280, height: 720 }, async (pg) => {
      for (const t of times) {
        if (t !== null) await pg.eval(`__pf.seek(${t})`);
        const colors = await pg.eval(`(() => {
          const allowed = new Set(${JSON.stringify([...allowed])});
          const bad = new Set();
          const pixels = ${GRAB};
          for (let i = 0; i < pixels.length; i += 4) {
            const v = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
            if (pixels[i + 3] !== 255 || !allowed.has(v)) {
              bad.add('#' + v.toString(16).padStart(6, '0') + '/a' + pixels[i + 3]);
            }
          }
          return [...bad];
        })()`);
        frames += 1;
        for (const color of colors) bad.add(color);
      }
    });
    add('L1-6 palette', bad.size === 0, bad.size ? `非調色盤像素：${[...bad].slice(0, 5).join('、')}` : `${frames} 張畫面（序幕、事件各拍的三級鏡頭、日常），所有像素屬於 ${PALETTE_HEX.length} 色調色盤`);
  });

  // ---------- L1-10 設定守門：24 色、pixelated、kiosk ----------
  await guard('L1-10 config', () => withPage('?static&kiosk', { width: 1280, height: 720 }, async (pg) => {
    const probs = [];
    if (PALETTE_HEX.length !== 24 || new Set(PALETTE_HEX.map((h) => h.toLowerCase())).size !== 24) probs.push(`調色盤應為 24 個相異顏色，實際 ${PALETTE_HEX.length}`);
    const m = await pg.eval(`(() => ({ ir: getComputedStyle(document.getElementById('c')).imageRendering, kiosk: document.body.classList.contains('kiosk') }))()`);
    if (!['pixelated', 'crisp-edges'].includes(m.ir)) probs.push(`image-rendering 應為 pixelated，實際 ${m.ir}`);
    if (!m.kiosk) probs.push('?kiosk 未加上 kiosk class');
    add('L1-10 config', probs.length === 0, probs.length ? probs.join('；') : `24 個相異顏色、image-rendering=${m.ir}、kiosk class 正確`);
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

  // ============================================================
  // 光敏安全（WCAG 2.3.1）：主要依據是「全週期（序幕＋完整 90 秒重播週期）、全畫面」的輸出量測，60fps 渲染（__pf.renderAt），
  // 以 5×5 像素區塊為單位（96×54 格）對整張最終輸出畫布分析，不依賴任何元素清單。
  //  - 一般閃爍：區塊平均相對亮度的一組方向相反的變化，各 ≥0.1，且較暗者 <0.80。
  //  - 紅色閃爍：區塊平均的線性 RGB，R/(R+G+B)≥0.8 為飽和紅；任一端是飽和紅，且 (R−G−B)×320 的變化 >20。
  //  - 任一區塊在任意 1 秒內超過 3 次閃爍（＞6 次變化）即「閃爍中」；若同一時刻閃爍中的合併面積不超過任一 160×90 像素矩形的 25%（＝3600 像素，
  //    相當於 1024×768 下 341×256 的 25%，依 480×270 比例換算）則依標準不算違規。
  // 限制：區塊平均會稀釋單像素細節；面積門檻照標準計算，所以人物走路、小燈等小面積切換不會被這一層判定；
  // 另有「元素層（保守）」V-D elements-strict：對已知會閃的元素不含面積豁免，這是本專案的設計規則，不是 WCAG。
  // ============================================================
  const DET_SRC = `function (n, YTH, RTH) {
    const g = { ext: new Float32Array(n), dir: new Int8Array(n), has: new Uint8Array(n), ch: new Array(n) };
    const r = { ext: new Float32Array(n), dir: new Int8Array(n), has: new Uint8Array(n), sat: new Uint8Array(n), ch: new Array(n) };
    const add = (o, b, i) => { (o.ch[b] || (o.ch[b] = [])).push(i); };
    function step(i, b, Y, R, G, B) {
      if (!g.has[b]) { g.has[b] = 1; g.ext[b] = Y; }
      else if (g.dir[b] === 0) { if (Math.abs(Y - g.ext[b]) >= YTH && Math.min(Y, g.ext[b]) < 0.8) { g.dir[b] = Y > g.ext[b] ? 1 : -1; g.ext[b] = Y; add(g, b, i); } }
      else if (g.dir[b] > 0) { if (Y > g.ext[b]) g.ext[b] = Y; else if (g.ext[b] - Y >= YTH) { g.dir[b] = -1; g.ext[b] = Y; add(g, b, i); } }
      else if (Y < g.ext[b]) g.ext[b] = Y; else if (Y - g.ext[b] >= YTH) { g.dir[b] = 1; g.ext[b] = Y; add(g, b, i); }
      const s = R + G + B; const sat = s > 0 && R / s >= 0.8 ? 1 : 0; const v = Math.max(0, (R - G - B) * 320);
      if (!r.has[b]) { r.has[b] = 1; r.ext[b] = v; r.sat[b] = sat; }
      else if (r.dir[b] === 0) { if (Math.abs(v - r.ext[b]) > RTH) { if (sat || r.sat[b]) add(r, b, i); r.dir[b] = v > r.ext[b] ? 1 : -1; r.ext[b] = v; r.sat[b] = sat; } }
      else if (r.dir[b] > 0) { if (v > r.ext[b]) { r.ext[b] = v; r.sat[b] = sat; } else if (r.ext[b] - v > RTH) { if (sat || r.sat[b]) add(r, b, i); r.dir[b] = -1; r.ext[b] = v; r.sat[b] = sat; } }
      else if (v < r.ext[b]) { r.ext[b] = v; r.sat[b] = sat; } else if (v - r.ext[b] > RTH) { if (sat || r.sat[b]) add(r, b, i); r.dir[b] = 1; r.ext[b] = v; r.sat[b] = sat; }
    }
    return { g, r, step };
  }`;
  const mkDet = new Function(`return (${DET_SRC});`)();
  const GW = 96; const GH = 54; const BW = 5; const FPS_W = 60;
  const AREA_PX = 3600; const RECT_W = 32; const RECT_H = 18; // 160×90 像素矩形（以區塊計）
  // 逐格掃描一張 480×270 RGBA：查調色盤表、累加到區塊。查不到（非調色盤像素）就計數並記錄第一個位置，量測判失敗（不讓它變成 NaN 而靜默通過）。
  const SCAN_SRC = `function (d, LUT, Rl, Gl, Bl, Yl, sY, sR, sG, sB, np, frame) {
    sY.fill(0); sR.fill(0); sG.fill(0); sB.fill(0);
    for (let y = 0; y < 270; y++) { const by = ((y / ${BW}) | 0) * ${GW}; for (let x = 0; x < 480; x++) {
      const q = (y * 480 + x) * 4; let k = LUT[(d[q] << 16) | (d[q + 1] << 8) | d[q + 2]];
      if (k < 0) { np.count += 1; if (!np.first) np.first = [frame, x, y]; k = 0; }
      const b = by + ((x / ${BW}) | 0); sY[b] += Yl[k]; sR[b] += Rl[k]; sG[b] += Gl[k]; sB[b] += Bl[k];
    } }
  }`;
  // 只保留「曾在 1 秒內變化 >6 次」的區塊的變化序列（相同序列合併）；總量超過上限就標記 overflow（極端閃爍，直接判失敗），不把大量資料傳出頁面。
  const COMPACT_SRC = `function (det, LIMIT) {
    const out = { overflow: false };
    for (const key of ['g', 'r']) {
      const m = new Map(); let total = 0; let over = false;
      det[key].ch.forEach((a, b) => {
        if (!a || over) return;
        let hot = false; for (let i = 0; i + 6 < a.length; i++) if (a[i + 6] - a[i] < 60) { hot = true; break; }
        if (!hot) return;
        total += a.length; if (total > LIMIT) { over = true; return; }
        const k = a.join(','); let o = m.get(k); if (!o) { o = { a, bs: [] }; m.set(k, o); } o.bs.push(b);
      });
      out[key] = over ? [] : [...m.values()]; if (over) out.overflow = true;
    }
    return out;
  }`;
  const COMPACT_LIMIT = 300000;
  const mkScan = new Function(`return (${SCAN_SRC});`)();
  const mkCompact = new Function(`return (${COMPACT_SRC});`)();
  const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const hexLin = (hex) => { const v = parseInt(hex.slice(1), 16); const R = lin((v >> 16) & 255); const G = lin((v >> 8) & 255); const B = lin(v & 255); return { R, G, B, Y: 0.2126 * R + 0.7152 * G + 0.0722 * B }; };
  // 分析：events[type] = { 區塊編號: [發生變化的幀編號…] }；回傳最差面積（像素）與是否違規
  const wcagAnalyze = (map) => {
    const hot = [];
    for (const [b, a] of Object.entries(map)) { for (let i = 0; i + 6 < a.length; i += 1) if (a[i + 6] - a[i] < FPS_W) { hot.push([Number(b), a]); break; } }
    if (!hot.length) return { worst: 0, bad: false, hot: 0, where: null };
    const starts = new Set();
    for (const [, a] of hot) for (let i = 0; i + 6 < a.length; i += 1) if (a[i + 6] - a[i] < FPS_W) starts.add(a[i]);
    let worst = 0; let where = null;
    const cnt = (a, s) => { let lo = 0; let hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < s) lo = m + 1; else hi = m; } let n = 0; for (let k = lo; k < a.length && a[k] < s + FPS_W; k += 1) n += 1; return n; };
    let lastS = -1e9;
    for (const s of [...starts].sort((p, q) => p - q)) {
      if (s - lastS < 3) continue; // 相鄰視窗幾乎相同，每 3 幀取一個起點即可
      lastS = s;
      const grid = new Uint8Array(GW * GH); let any = false;
      for (const [b, a] of hot) if (cnt(a, s) > 6) { grid[b] = 1; any = true; }
      if (!any) continue;
      const P = new Int32Array((GW + 1) * (GH + 1));
      for (let y = 0; y < GH; y += 1) for (let x = 0; x < GW; x += 1) P[(y + 1) * (GW + 1) + x + 1] = grid[y * GW + x] + P[y * (GW + 1) + x + 1] + P[(y + 1) * (GW + 1) + x] - P[y * (GW + 1) + x];
      for (let y = 0; y + RECT_H <= GH; y += 1) for (let x = 0; x + RECT_W <= GW; x += 1) {
        const sum = P[(y + RECT_H) * (GW + 1) + x + RECT_W] - P[y * (GW + 1) + x + RECT_W] - P[(y + RECT_H) * (GW + 1) + x] + P[y * (GW + 1) + x];
        if (sum * BW * BW > worst) { worst = sum * BW * BW; where = [x * BW, y * BW, Math.round(s / FPS_W * 100) / 100]; }
      }
    }
    return { worst, bad: worst > AREA_PX, hot: hot.length, where };
  };
  const analyzeAll = (ev) => { const g = wcagAnalyze(ev.g); const r = wcagAnalyze(ev.r); return { g, r, bad: g.bad || r.bad }; };
  // 合成測試：區域 rw×rh 個區塊，以 hz 在兩種顏色間交替（8 秒、60fps），其餘區塊靜止
  const synthWcag = (rw, rh, hz, A, B, secs = 8) => {
    const n = GW * GH; const det = mkDet(n, 0.1, 20); const bg = hexLin('#262b44');
    const blocks = []; for (let y = 0; y < rh; y += 1) for (let x = 0; x < rw; x += 1) blocks.push((y + 2) * GW + x + 2);
    for (let i = 0; i < secs * FPS_W; i += 1) {
      const on = Math.floor((i / FPS_W) * hz * 2 + 1e-9) % 2 === 1; const c = on ? A : B;
      for (const b of blocks) det.step(i, b, c.Y, c.R, c.G, c.B);
    }
    void bg;
    const ev = { g: {}, r: {} };
    det.g.ch.forEach((a, b) => { if (a) ev.g[b] = a; }); det.r.ch.forEach((a, b) => { if (a) ev.r[b] = a; });
    return analyzeAll(ev);
  };
  const grayLin = (Y) => { const s = Math.max(0, Math.min(1, 1.055 * Y ** (1 / 2.4) - 0.055)); const c = Math.round(s * 255); return hexLin(`#${[c, c, c].map((x) => x.toString(16).padStart(2, '0')).join('')}`); };
  const RED = hexLin('#e43b44'); const DARK = hexLin('#262b44'); const WHITE = hexLin('#ffffff'); const BLACK = hexLin('#0b0b12');
  const GRAY_HI = grayLin(0.2);
  const WCAG_CASES = [
    ['紅色 2Hz（大面積）', () => synthWcag(30, 20, 2, RED, DARK), false],
    ['紅色 6Hz（大面積）', () => synthWcag(30, 20, 6, RED, DARK), true],
    ['紅色 ⚠ 6Hz（小面積，依標準面積豁免）', () => synthWcag(2, 2, 6, RED, DARK), false],
    ['一般 4Hz 面積 3600 像素（剛好 25%）', () => synthWcag(12, 12, 4, WHITE, BLACK), false],
    ['一般 4Hz 面積 3900 像素（超過 25%）', () => synthWcag(13, 12, 4, WHITE, BLACK), true],
    ['一般 6Hz 亮度差 0.09（不足 0.1）', () => synthWcag(30, 20, 6, GRAY_HI, grayLin(0.11)), false],
    ['一般 6Hz 亮度差 0.11', () => synthWcag(30, 20, 6, GRAY_HI, grayLin(0.09)), true],
    ['一般 2.9Hz（大面積）', () => synthWcag(30, 20, 2.9, WHITE, BLACK), false],
    ['一般 3.5Hz（大面積）', () => synthWcag(30, 20, 3.5, WHITE, BLACK), true],
  ];

  // ---------- 全週期輸出量測（只跑一次，兩條檢查共用） ----------
  const FLICK_T0 = 0; const FLICK_T1 = worldDoc.schedule.firstAt + worldDoc.schedule.replayEvery;
  let flickPass = null;
  const runFlickPass = () => {
    if (flickPass) return flickPass;
    flickPass = (async () => {
      const t0 = Date.now();
      const res = await withIsolatedPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
        await pg.eval(HELPERS);
        return scanWithDeadline(pg, 'V-D 全週期光敏量測', 240000, `(() => {
          const PALc = ${JSON.stringify(PALINT)};
          const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
          const LUT = new Int8Array(1 << 24).fill(-1); PALc.forEach((v, i) => { LUT[v] = i; });
          const Rl = PALc.map((v) => lin((v >> 16) & 255)); const Gl = PALc.map((v) => lin((v >> 8) & 255)); const Bl = PALc.map((v) => lin(v & 255));
          const Yl = PALc.map((v, i) => 0.2126 * Rl[i] + 0.7152 * Gl[i] + 0.0722 * Bl[i]);
          const mk = (${DET_SRC}); const scan = (${SCAN_SRC}); const compact = (${COMPACT_SRC}); const np = { count: 0, first: null };
          const n = ${GW * GH}; const det = mk(n, 0.1, 20);
          const sY = new Float64Array(n); const sR = new Float64Array(n); const sG = new Float64Array(n); const sB = new Float64Array(n);
          const BX = ${geo.BEACON_X}; const BY = ${JSON.stringify(geo.BEACON_Y)}; const FLs = ${JSON.stringify(geo.FL)}; const RB = ${JSON.stringify(geo.ROBOT_POS)};
          const els = [];
          [0, 1, 2, 3].forEach((f) => els.push({ n: '燈罩' + f, r: [BX, BY[f], 7, 5], m: 'lum' }));
          els.push({ n: '機房燈', r: [${geo.ROOF_BEACON.x}, ${geo.ROOF_BEACON.y}, 7, 5], m: 'lum' });
          [0, 1, 2, 3].forEach((f) => els.push({ n: '掃光' + f, r: [BX - 45, BY[f] + 5, 98, FLs[f].f - BY[f] - 5], m: 15 }));
          els.push({ n: '警示符號', r: [187, 33, 10, 10], m: 'lum' });
          els.push({ n: '七段字', r: [140, 22, 44, 21], m: 'lum' });
          els.push({ n: '標注框', r: [199, 155, 10, 8], m: 'lum' });
          els.push({ n: '黃框頻率', r: [195, 54, 18, 16], m: 14 });
          els.push({ n: '黃框治具', r: [146, 43, 30, 6], m: 14 });
          els.push({ n: '黃框氣閥', r: [111, 55, 12, 10], m: 14 });
          els.push({ n: '黃框接口', r: [101, 43, 11, 8], m: 14 });
          els.push({ n: '機器人眼燈', r: [RB.x + 2, RB.y + 5, 10, 4], m: 'lum' });
          const series = Object.fromEntries(els.map((e) => [e.n, []]));
          const cg = document.getElementById('c').getContext('2d');
          const N = Math.round((${FLICK_T1} - ${FLICK_T0}) * 60);
          for (let i = 0; i < N; i++) {
            const F = __v.atT(${FLICK_T0} + i / 60); const rc = F.camRect; const s = rc.s;
            const d = cg.getImageData(0, 0, 480, 270).data;
            scan(d, LUT, Rl, Gl, Bl, Yl, sY, sR, sG, sB, np, i);
            for (let b = 0; b < n; b++) det.step(i, b, sY[b] / ${BW * BW}, sR[b] / ${BW * BW}, sG[b] / ${BW * BW}, sB[b] / ${BW * BW});
            const parts = rc.parts || [{ x: rc.x, y: rc.y, w: rc.w, h: rc.h, dy: 0 }];
            for (const e of els) {
              const [x, y, w, h] = e.r; let o = null;
              for (const p of parts) if (x >= p.x && y >= p.y && x + w <= p.x + p.w && y + h <= p.y + p.h) o = [(x - p.x) * s, p.dy + (y - p.y) * s, w * s, h * s];
              if (!o) { series[e.n].push(null); continue; }
              let v = 0;
              for (let j = o[1]; j < o[1] + o[3]; j++) for (let k = o[0]; k < o[0] + o[2]; k++) { const q = (j * 480 + k) * 4; const cc = (d[q] << 16) | (d[q + 1] << 8) | d[q + 2]; if (e.m === 'lum') v += Yl[LUT[cc]]; else if (cc === PALc[e.m]) v += Yl[LUT[cc]]; }
              series[e.n].push(v / (o[2] * o[3]));
            }
            if ((i + 1) % 600 === 0) console.info('verify-frame-progress', i + 1);
          }
          // 頁內只回傳彙總：曾閃爍的區塊（相同序列合併）；極端閃爍超過上限就只回 overflow 旗標
          const cp = compact(det, ${COMPACT_LIMIT});
          return { ev: { g: cp.g, r: cp.r }, overflow: cp.overflow, nonPal: np, series, frames: N };
        })()`);
      });
      const dec = (list) => { const o = {}; for (const { a, bs } of list) for (const b of bs) o[b] = a; return o; };
      res.ev = { g: dec(res.ev.g), r: dec(res.ev.r) };
      res.sec = Math.round((Date.now() - t0) / 1000);
      return res;
    })();
    return flickPass;
  };

  if (selected('V-D wcag-flash') || selected('V-D elements-strict')) {
    // The original check awaits this same promise and reports any failure.
    runFlickPass().catch(() => {});
  }

  // ---------- L1-8 決定性渲染與 kiosk 長跑 ----------
  await guard('L1-8a static-deterministic', async () => {
    const hashes = [];
    for (let i = 0; i < 2; i += 1) {
      await withPage('?static', { width: 1280, height: 720 }, async (pg) => {
        hashes.push(await pg.eval(FRAME_HASH));
      });
    }
    add('L1-8a static-deterministic', hashes[0] === hashes[1], `兩次 ?static 畫面雜湊${hashes[0] === hashes[1] ? '相同' : '不同'}：${hashes[0].slice(0, 12)} / ${hashes[1].slice(0, 12)}`);
  });
  await guard('L1-8b kiosk-soak', async () => {
    const results = await kioskSoak;
    for (const { page } of results) if (page) collect(page);
    for (const { error } of results) if (error) throw error;
    const [standard, demo] = results;
    add('L1-8b kiosk-soak', standard.result.pass && demo.result.pass,
      '一般展示：' + standard.result.detail + '；D4 示範：' + demo.result.detail, Math.max(standard.ms, demo.ms));
  });



  // ---------- L1-9 場景確實會動（零件、電梯、人物） ----------
  await guard('L1-9 motion', () => withPage('?static&t=3', { width: 1280, height: 720 }, async (pg) => {
    await pg.eval(HELPERS);
    const diff = await pg.eval(`(() => {
      const a = ${GRAB};
      __pf.seek(4);
      const b = ${GRAB};
      let count = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) count++;
      }
      return count;
    })()`);
    const THRESH = 150;
    const f1 = await pg.eval('(() => { const F = __v.at(40); return { x: F.eng && F.eng.x, car: F.car.y }; })()');
    const f2 = await pg.eval('(() => { const F = __v.at(52); return { x: F.eng && F.eng.x, car: F.car.y }; })()');
    add('L1-9 motion', diff > THRESH && f1.x !== f2.x, `t=3 與 t=4 秒差異像素 ${diff}（門檻 ${THRESH}）；序幕中工程師 x ${f1.x}→${f2.x}`);
  }));

  // ---------- L1-12 kiosk：沒有可聚焦元素、游標隱藏 ----------
  await guard('L1-12 kiosk', async () => {
    const probs = [];
    let kio = null;
    await withPage('?static&kiosk', { width: 1920, height: 1080 }, async (pg) => {
      kio = await pg.eval(`({ focus: document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]').length, kiosk: document.body.classList.contains('kiosk'), cursor: getComputedStyle(document.body).cursor })`);
    });
    if (!kio.kiosk) probs.push('kiosk class 缺失');
    if (kio.focus !== 0) probs.push(`kiosk 有 ${kio.focus} 個可聚焦元素`);
    if (kio.cursor !== 'none') probs.push(`kiosk 游標應隱藏，實際 ${kio.cursor}`);
    add('L1-12 kiosk', probs.length === 0, probs.length ? probs.join('；') : 'kiosk：可聚焦元素 0、游標隱藏');
  });

  // ---------- L1-13 調色盤角色：琥珀色只准畫在「實測」數字上；V1 畫面上沒有實測數字，所以整個畫面不得出現琥珀 ----------
  await guard('L1-13 amber-role', async () => {
    const probs = [];
    const AMBER = [0xfe, 0xae, 0x34];
    let frames = 0; let amber = 0;
    for (const q of ['?static', '?static&kiosk']) {
      await withPage(q, { width: 1280, height: 720 }, async (pg) => {
        for (const t of [null, 0, 2.5, 4.9, 8.3, 14, 20, 26, 30, 33, 70]) {
          if (t !== null) await pg.eval(`__pf.seek(${t})`);
          amber += await pg.eval(`(() => {
            const [r, g, b] = ${JSON.stringify(AMBER)};
            const pixels = ${GRAB};
            let count = 0;
            for (let i = 0; i < pixels.length; i += 4) {
              if (pixels[i] === r && pixels[i + 1] === g && pixels[i + 2] === b) count++;
            }
            return count;
          })()`);
          frames += 1;
        }
        const titleAmber = await pg.eval(`getComputedStyle(document.getElementById('title')).color === 'rgb(254, 174, 52)'`);
        if (titleAmber) probs.push(`${q} 標題用了琥珀色`);
      });
    }
    const solid = Object.values(numbers).filter((n) => n.tier === 'solid').length;
    if (amber) probs.push(`琥珀色出現在 ${amber} 個像素（V1 畫面上沒有實測數字）`);
    add('L1-13 amber-role', probs.length === 0, probs.length ? probs.slice(0, 3).join('；') : `${frames} 張畫面琥珀像素 0（資料表有 ${solid} 個 solid 數字，V1 都不在畫面上）；標題不是琥珀色`);
  });

  // ---------- V-A 沒有任何操作：沒有可聚焦或可點擊的元素，沒有 click／key 事件處理器，輸入不影響畫面 ----------
  await guard('V-A no-interaction', async () => {
    const probs = [];
    let nTargets = 0;
    for (const q of ['?static&t=8', '?kiosk', '']) {
      await withPage(q, { width: 1280, height: 720 }, async (pg) => {
        const m = await pg.eval(`(() => ({
          focus: document.querySelectorAll('a[href],button,input,select,textarea,summary,iframe,label,[tabindex],[contenteditable],[draggable="true"],[role="button"],[role="link"],[role="menuitem"],[accesskey]').length,
          inline: /on(click|dblclick|key|mouse|pointer|touch|drag|wheel)[a-z]*=/i.test(document.documentElement.outerHTML),
          active: document.activeElement ? document.activeElement.tagName : null,
        }))()`);
        if (m.focus) probs.push(`${q || '預設'}：有 ${m.focus} 個可聚焦或可點擊的元素`);
        if (m.inline) probs.push(`${q || '預設'}：HTML 內有 on* 事件屬性`);
        // 事件監聽：逐一檢查 window、document 與所有元素
        const { root } = await pg.send('DOM.getDocument', { depth: -1 });
        const { nodeIds } = await pg.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '*' });
        const ids = [];
        for (const nodeId of nodeIds) { const { object } = await pg.send('DOM.resolveNode', { nodeId }); ids.push(object.objectId); }
        for (const expr of ['window', 'document']) { const r = await pg.send('Runtime.evaluate', { expression: expr }); ids.push(r.result.objectId); }
        // 白名單：只有這幾種與互動無關的監聽可以存在，其餘（含 mousemove、mouseover、pointerenter 等 hover 類）一律失敗
        const ALLOWED = new Set(['resize', 'visibilitychange', 'load', 'DOMContentLoaded', 'error', 'unhandledrejection', 'pageshow', 'pagehide']);
        for (const objectId of ids) {
          const { listeners } = await pg.send('DOMDebugger.getEventListeners', { objectId });
          for (const l of listeners) if (!ALLOWED.has(l.type)) probs.push(`${q || '預設'}：有 ${l.type} 事件處理器（只允許 ${[...ALLOWED].join('、')}）`);
        }
        nTargets += ids.length;
        // CSS：不得有 :hover／:focus／:active／:focus-within／:focus-visible 規則（沒有 hover 依賴）
        const css = await pg.eval(`(() => { const bad = []; for (const sh of document.styleSheets) { let rules = []; try { rules = [...sh.cssRules]; } catch (e) { continue; } const walk = (rs) => { for (const r of rs) { if (r.selectorText && /:(hover|focus|active|focus-within|focus-visible)/.test(r.selectorText)) bad.push(r.selectorText); if (r.cssRules) walk([...r.cssRules]); } }; walk(rules); } return bad; })()`);
        if (css.length) probs.push(`${q || '預設'}：CSS 有互動偽類規則 ${css.slice(0, 2).join('、')}`);
      });
    }
    // 真實輸入（滑鼠點擊、Tab、空白鍵、Enter、Esc、方向鍵、數字鍵）不改變任何東西
    await withPage('?static&t=8', { width: 1280, height: 720 }, async (pg) => {
      await pg.eval(HELPERS);
      const snap = () => pg.eval(`JSON.stringify([__pf.frame().t, __pf.frame().beat, document.getElementById('live').textContent, document.body.innerHTML.length, document.activeElement && document.activeElement.tagName, __pf.engine.paused])`);
      const before = await snap();
      await pg.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 640, y: 360, button: 'left', clickCount: 1 });
      await pg.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 640, y: 360, button: 'left', clickCount: 1 });
      for (const [key, code] of [['Tab', 'Tab'], [' ', 'Space'], ['Enter', 'Enter'], ['Escape', 'Escape'], ['ArrowRight', 'ArrowRight'], ['ArrowLeft', 'ArrowLeft'], ['1', 'Digit1'], ['p', 'KeyP']]) {
        await pg.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code });
        await pg.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
      }
      await pg.eval(`(() => { for (const t of [document, document.body, document.getElementById('c'), window]) { t.dispatchEvent(new MouseEvent('click', { bubbles: true })); for (const k of [' ', 'Enter', 'Escape', 'ArrowRight', '1']) t.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); } })()`);
      const after = await snap();
      if (before !== after) probs.push(`輸入後畫面或狀態改變：${before} → ${after}`);
      if (JSON.parse(after)[4] !== 'BODY') probs.push(`Tab 之後焦點落在 ${JSON.parse(after)[4]}（應為 BODY，沒有可聚焦元素）`);
    });
    add('V-A no-interaction', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `網頁、kiosk、?static：可聚焦或可點擊元素 0、on* 屬性 0；逐一檢查 ${nTargets} 個目標（window、document、所有元素）沒有 click／key／pointer／wheel 等事件處理器；真實滑鼠點擊與 Tab、空白、Enter、Esc、方向鍵、數字鍵之後畫面與焦點不變`);
  });

  // ---------- V-B 可見文字：只有網站標題一行；描述與 aria-live 是視覺隱藏的 ----------
  await guard('V-B visible-text', async () => {
    const probs = [];
    const detail = [];
    const SCAN = `(() => {
      const hidden = (n) => { for (let e = n; e && e !== document.documentElement; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') return true; const b = e.getBoundingClientRect(); if (b.width <= 1 && b.height <= 1) return true; } return false; };
      const vis = []; const hid = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const t = n.textContent.trim(); if (!t) continue;
        const p = n.parentElement; if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(p.tagName)) continue;
        (hidden(p) ? hid : vis).push(t);
      }
      const pseudo = [];
      for (const e of document.querySelectorAll('*')) for (const ps of ['::before', '::after']) { const c = getComputedStyle(e, ps).content; if (c && c !== 'none' && c !== 'normal') pseudo.push(e.tagName + ps + ':' + c); }
      return { pseudo, vis, hid, title: document.getElementById('title').textContent, live: { role: document.getElementById('live').getAttribute('role'), al: document.getElementById('live').getAttribute('aria-live') } };
    })()`;
    for (const [q, opts, label] of [['?static&t=8', { width: 1280, height: 720 }, '桌面事件中'], ['?static&t=40', { width: 1280, height: 720 }, '桌面日常'], ['?static&t=8', { width: 390, height: 844, mobile: true }, '手機'], ['?static&kiosk&t=8', { width: 1920, height: 1080 }, 'kiosk'], ['', { width: 1280, height: 720, reducedMotion: true }, '減少動態']]) {
      await withPage(q, opts, async (pg) => {
        const r = await pg.eval(SCAN);
        if (r.vis.length !== 1 || r.vis[0] !== r.title) probs.push(`${label}：可見文字應只有標題「${r.title}」，實際 ${r.vis.length} 段：${r.vis.slice(0, 3).join('｜')}`);
        if (/\d/.test(r.vis.join(''))) probs.push(`${label}：可見文字含阿拉伯數字`);
        if (r.pseudo.length) probs.push(`${label}：有 ::before／::after 生成的文字 ${r.pseudo.slice(0, 2).join('、')}`);
        if (r.hid.length < 1) probs.push(`${label}：找不到視覺隱藏的描述（檢查失效）`);
        if (r.live.role !== 'status' || r.live.al !== 'polite') probs.push(`${label}：aria-live 區域不是 role=status／polite`);
        detail.push(`${label}：可見 1 段、隱藏 ${r.hid.length} 段`);
      });
    }
    add('V-B visible-text', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `${detail.join('；')}；可見文字節點只有網站標題`);
  });

  // ---------- V-C 浮動數字（畫面像素）：從畫出來的七段字解碼，逐格抽樣 ----------
  await guard('V-C floating-numbers-pixels', () => withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
    await pg.eval(HELPERS);
    const NV = (k) => numbers[k].value;
    const run = (k0, k1) => pg.eval(`(() => {
      const o = { normal: 0, low: 0, dots: 0, bad: [], minN: 1e9, maxN: -1, minL: 1e9, maxL: -1, dimSeen: 0, litSeen: 0, tierBad: 0 };
      for (let k = ${k0}; k < ${k1}; k++) {
        const F = __v.at(k); const d = __v.decodeSpeed();
        if (F.bubbles.some((b) => b.X < 181 && b.X + b.w > 145 && b.Y < 40 && b.Y + 18 > 25)) { o.skipped = (o.skipped || 0) + 1; continue; } // 泡泡蓋住數字時不解碼
        if (F.speedMode === 'dots') { o.dots += 1; if (d.s !== 'dots') o.bad.push('t=' + F.t.toFixed(2) + ' 灰點過場畫出 ' + d.s); continue; }
        if (d.s !== F.speed.text) { o.bad.push('t=' + F.t.toFixed(2) + ' 畫面 ' + d.s + ' 資料 ' + F.speed.text); continue; }
        const v = Number(d.s);
        if (F.speedMode === 'low') { o.low += 1; o.minL = Math.min(o.minL, v); o.maxL = Math.max(o.maxL, v); } else { o.normal += 1; o.minN = Math.min(o.minN, v); o.maxN = Math.max(o.maxN, v); if (F.phase === 'event') o.recover = (o.recover || 0) + 1; }
        if (F.speedMode === 'low') { if (d.lit === ${PALINT[3]}) o.dimSeen += 1; else o.litSeen += 1; }
      }
      return o;
    })()`);
    const r1 = await run(0, FRAMES_PER_CYCLE + 400);
    const r2 = await run(FRAMES_PER_CYCLE * 4, FRAMES_PER_CYCLE * 4 + 700);
    const probs = [];
    for (const r of [r1, r2]) {
      probs.push(...r.bad.slice(0, 3));
      if (r.normal && (r.minN < 805 || r.maxN > 850)) probs.push(`畫面上的常態速度 ${r.minN}–${r.maxN} 超出 805–850`);
      if (r.normal && (r.minN < NV('speed.floatMin') || r.maxN > NV('speed.floatMax'))) probs.push(`常態速度超出資料範圍 ${NV('speed.floatMin')}–${NV('speed.floatMax')}`);
      if (r.low && (r.minL < NV('speed.lowMin') || r.maxL > NV('speed.lowMax'))) probs.push(`卡住速度 ${r.minL}–${r.maxL} 超出資料範圍 ${NV('speed.lowMin')}–${NV('speed.lowMax')}`);
      if (r.low && Math.abs(r.minL - NV('speed.before')) > 20) probs.push(`卡住時最低值 ${r.minL} 離 400 太遠`);
    }
    if (!r1.low || !r1.normal || !r1.dots) probs.push('第一輪沒有同時取到常態、卡住與灰點過場');
    if (!r1.dimSeen || !r1.litSeen) probs.push(`卡住時沒有閃動（亮相 ${r1.litSeen}、暗相 ${r1.dimSeen}）`);
    add('V-C floating-numbers-pixels', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `逐格解碼畫面上的七段字（${r1.normal + r1.low + r1.dots + r2.normal + r2.low + r2.dots} 格，含第 5 輪）：常態 ${r1.minN}–${r1.maxN} 落在 [805, 850]；卡住 ${r1.minL}–${r1.maxL}（錨點 400）；閃動亮相 ${r1.litSeen} 格／暗相 ${r1.dimSeen} 格；灰點過場 ${r1.dots} 格；畫面與資料逐格一致`);
  }));

  // ---------- V-D 警示燈：同時最多一盞在轉、掃光 ≤ 該層四分之一、平常全部熄滅 ----------
  await guard('V-D beacon', () => withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
    await pg.eval(HELPERS);
    const probs = [];
    const info = await pg.eval(`(() => {
      const base15 = [0, 1, 2, 3].map((f) => { __v.at(12); return __v.count15(f); });
      const o = { base15, maxSpin: 0, spinFrames: 0, normalFrames: 0, offBad: [], leakBad: [], sweepMax: 0, sweepMin: 1e9, sweepFrames: 0, greenFrames: 0, framesSeen: 0 };
      const tTest0 = ${worldDoc.prologue.beaconTest[0]}; const tTest1 = ${worldDoc.prologue.beaconTest[1]};
      for (let k = 0; k < ${FRAMES_PER_CYCLE + 300}; k += 2) {
        const F = __v.at(k);
        const lamps = [0, 1, 2, 3, 'roof'].map((f) => __v.lamp(f));
        const spinning = lamps.filter((l) => l.bright >= 2).length;
        o.maxSpin = Math.max(o.maxSpin, spinning); o.framesSeen += 1;
        if (spinning) o.spinFrames += 1;
        if (lamps.some((l) => l.colors.includes(${PALINT.indexOf(0x63c74d)}) && l.colors.length === 1)) o.greenFrames += 1;
        const normal = F.phase === 'routine' || (F.phase === 'prologue' && (F.t < tTest0 || F.t >= tTest1));
        if (normal) {
          o.normalFrames += 1;
          lamps.forEach((l, i) => { if (l.colors.some((c) => c !== 0 && c !== 3 && c !== 4 && c !== 6)) o.offBad.push('t=' + F.t.toFixed(2) + ' 燈' + i + ' 色位 ' + l.colors.join(',')); });
          if (k % 6 === 0) [0, 1, 2, 3].forEach((f) => { if (__v.count15(f) !== base15[f]) o.leakBad.push('t=' + F.t.toFixed(2) + ' 樓層' + f + ' 暗紅像素 ' + __v.count15(f) + ' ≠ 基準 ' + base15[f]); });
        }
        const sp = F.beacons.filter((b) => b.state === 'spin');
        for (const b of sp) { if (typeof b.f !== 'number') continue; const extra = __v.count15(b.f) - base15[b.f]; const ratio = extra / __v.area(b.f); o.sweepFrames += 1; o.sweepMax = Math.max(o.sweepMax, ratio); if (extra > 0) o.sweepMin = Math.min(o.sweepMin, ratio); }
      }
      return o;
    })()`);
    if (info.maxSpin > 1) probs.push(`同一時間最多 ${info.maxSpin} 盞燈在轉（應 ≤1）`);
    if (!info.spinFrames) probs.push('整輪都沒有看到燈在轉（檢查失效）');
    if (info.offBad.length) probs.push(`平常狀態有燈沒有熄滅：${info.offBad.slice(0, 2).join('；')}`);
    if (info.leakBad.length) probs.push(`平常狀態牆面出現掃光暗紅：${info.leakBad.slice(0, 2).join('；')}`);
    if (!info.normalFrames) probs.push('沒有取到平常狀態的取樣');
    if (info.sweepMax > 0.25) probs.push(`紅色掃光占該層 ${(info.sweepMax * 100).toFixed(1)}% > 25%`);
    if (!info.sweepFrames || info.sweepMax <= 0) probs.push('沒有量到任何掃光像素（檢查失效）');
    // 閃爍頻率：以像素亮度量測（燈罩、速度數字、警示符號各自的亮度時間序列），上升緣次數 ÷ 秒數

    add('V-D beacon', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `取樣 ${info.framesSeen} 格：同時旋轉的燈最多 ${info.maxSpin} 盞（旋轉出現在 ${info.spinFrames} 格）；平常 ${info.normalFrames} 格五盞燈全部熄滅、牆面無暗紅；掃光最大占該層 ${(info.sweepMax * 100).toFixed(1)}%（上限 25%，${info.sweepFrames} 格量測）；閃爍頻率改由 V-D wcag-flash（全週期全畫面）與 V-D elements-strict 量測`);
  }));

  // ---------- V-E 鏡頭：倍率只能是 1、2、3（整數）；畫面逐格驗證是整數倍放大 ----------
  await guard('V-E camera-scale', async () => {
    const probs = [];
    const seen = {};
    let nFrames = 0; let badBlocks = 0;
    for (const [opts, label] of [[{ width: 1280, height: 720 }, '桌面'], [{ width: 390, height: 844, mobile: true }, '手機']]) {
      await withPage('?static&t=0', opts, async (pg) => {
        await pg.eval(HELPERS);
        const r = await pg.eval(`(() => {
          const o = { scales: {}, bad: 0, n: 0, nonInt: 0 };
          const ks = [];
          for (let k = 0; k < ${Math.round((worldDoc.schedule.firstAt + 40) * 12)}; k += 6) ks.push(k);
          for (let k = ${FRAMES_PER_CYCLE}; k < ${FRAMES_PER_CYCLE + 300}; k += 12) ks.push(k);
          for (const k of ks) {
            const F = __v.at(k); const r = F.camRect; const s = r.s;
            o.n += 1; o.scales[s] = (o.scales[s] || 0) + 1;
            if (![1, 2, 3].includes(s) || !Number.isInteger(s)) o.nonInt += 1;
            const geoOk = r.parts ? (r.parts.every((p) => p.w * s === 480 && Number.isInteger(p.x) && Number.isInteger(p.y) && Number.isInteger(p.dy)) && r.parts.reduce((a, p) => a + p.h * s, 0) === 270) : (r.w * s === 480 && r.h * s === 270 && r.x === Math.round(r.x) && r.y === Math.round(r.y));
            if (!geoOk) o.nonInt += 1;
            if (r.parts) o.stack = (o.stack || 0) + 1;
            if (s > 1) o.bad += __v.blocksUniform(s);
          }
          return o;
        })()`);
        nFrames += r.n; badBlocks += r.bad;
        for (const [s, n] of Object.entries(r.scales)) seen[`${label}×${s}`] = n;
        if (r.nonInt) probs.push(`${label}：${r.nonInt} 格的鏡頭倍率或裁切範圍不是整數`);
        if (r.bad) probs.push(`${label}：${r.bad} 個放大區塊不是均勻的整數倍像素`);
        if (!mobileSeen(r.scales, label)) probs.push(`${label}：沒有取到預期的鏡頭倍率`);
      });
    }
    function mobileSeen(scales, label) { return label === '桌面' ? scales[1] && scales[2] && scales[3] : scales[2]; }
    add('V-E camera-scale', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `${nFrames} 格（桌面含全景 ×1、樓層鏡 ×2、判決鏡 ×3；手機全景時跟著工程師用樓層鏡 ×2）：倍率只有 1、2、3；每個放大區塊都是均勻的整數倍像素（不均勻 ${badBlocks}）；取樣分布 ${Object.entries(seen).map(([k, n]) => `${k}:${n}`).join('、')}`);
  });

  // ---------- V-F E21：t≈8 秒進行中、每 N 秒重播；泡泡的實線／虛線畫出來的樣子與資料一致 ----------
  await guard('V-F e21-and-bubbles', () => withPage('?static&t=8', { width: 1280, height: 720 }, async (pg) => {
    await pg.eval(HELPERS);
    const probs = [];
    const NV = (k) => numbers[k].value;
    const at8 = await pg.eval(`(() => { const F = __v.at(96); return { phase: F.phase, event: F.event, beat: F.beat, speed: __v.decodeSpeed().s, warnLum: __v.lum(188, 34, 8, 8), lamp: __v.lamp(0).bright }; })()`);
    if (!(at8.phase === 'event' && at8.event === 'e21')) probs.push(`t=8 秒不是 E21 進行中（${at8.phase}/${at8.event}）`);
    if (!(Number(at8.speed) >= NV('speed.lowMin') && Number(at8.speed) <= NV('speed.lowMax'))) probs.push(`t=8 秒畫面上的速度 ${at8.speed} 不在卡住範圍`);
    const again = await pg.eval(`(() => { const F = __v.at(${Math.round((worldDoc.schedule.firstAt + worldDoc.schedule.replayEvery + 1.5) * 12)}); return { phase: F.phase, event: F.event, beat: F.beat, speed: __v.decodeSpeed().s }; })()`);
    if (!(again.phase === 'event' && again.event === 'e21')) probs.push(`第二輪沒有重播 E21（${again.phase}）`);
    if (!(Number(again.speed) >= NV('speed.lowMin') && Number(again.speed) <= NV('speed.lowMax'))) probs.push(`第二輪畫面上的速度 ${again.speed} 不在卡住範圍`);
    const rr = await pg.eval(`(() => {
      const o = { frames: 0, solid: 0, dashed: 0, mismatch: [], solidAiQ: 0, ids: [] };
      for (let k = ${Math.round(worldDoc.schedule.firstAt * 12)}; k < ${Math.round((worldDoc.schedule.firstAt + 40) * 12)}; k++) {
        const F = __v.at(k); o.frames += 1;
        for (const b of F.bubbles) {
          const px = __v.bubblePx(b); const want = b.basis === 'bystander' ? 'dashed' : 'solid';
          if (px !== want) o.mismatch.push('t=' + F.t.toFixed(2) + ' 資料 ' + b.basis + ' 畫面 ' + px);
          if (px === 'solid') { o.solid += 1; if (b.ids.includes('brain') && b.ids.includes('q')) o.solidAiQ += 1; } else if (px === 'dashed') o.dashed += 1;
          const key = b.ids.join('+') + ':' + px; if (!o.ids.includes(key)) o.ids.push(key);
        }
      }
      return o;
    })()`);
    if (rr.mismatch.length) probs.push(`泡泡畫出來的樣子與資料 basis 不一致：${rr.mismatch.slice(0, 2).join('；')}`);
    if (rr.solidAiQ) probs.push(`畫面上出現 ${rr.solidAiQ} 格實線的「懷疑 AI」泡泡（E21 日誌沒有記載懷疑）`);
    if (!rr.solid || !rr.dashed) probs.push(`E21 沒有同時取到實線（${rr.solid}）與虛線（${rr.dashed}）泡泡`);
    add('V-F e21-and-bubbles', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `t=8 秒 E21 進行中（${at8.beat} 拍，速度 ${at8.speed}）；第二輪 ${worldDoc.schedule.firstAt + worldDoc.schedule.replayEvery} 秒重播；事件 ${rr.frames} 格：實線泡泡 ${rr.solid} 格、虛線 ${rr.dashed} 格，畫出來的樣子逐格等於資料 basis；實線「懷疑 AI」0 格；泡泡種類 ${rr.ids.join('、')}`);
  }));

  // ---------- V-G 決定性：?static&t= 在相同時間點的畫面雜湊必須一致（不同載入、不同視窗大小） ----------
  await guard('V-G static-deterministic', async () => {
    const probs = [];
    const ts = [0.5, 3.4, 8.0, 12.5, 18.0, 25.5, 31.0, 40.0, 75.0, 100.0, 160.0];
    const run = async (opts) => {
      const hs = [];
      for (const t of ts) {
        await withPage(`?static&t=${t}`, opts, async (pg) => {
          hs.push(await pg.eval(FRAME_HASH));
        });
      }
      return hs;
    };
    const batches = await Promise.allSettled([
      run({ width: 1280, height: 720 }),
      run({ width: 1366, height: 768 }),
    ]);
    for (const batch of batches) if (batch.status === 'rejected') throw batch.reason;
    const [a, b] = batches.map(({ value }) => value);
    ts.forEach((t, i) => { if (a[i] !== b[i]) probs.push(`t=${t} 兩次載入的畫面雜湊不同`); });
    if (new Set(a).size < ts.length - 1) probs.push(`不同時間點的畫面雜湊幾乎相同（${new Set(a).size}/${ts.length}），檢查失效`);
    add('V-G static-deterministic', probs.length === 0, probs.length ? probs.slice(0, 4).join('；') : `${ts.length} 個時間點各載入兩次（不同視窗大小），雜湊逐一相同；各時間點的畫面互不相同（${new Set(a).size} 種）`);
  });

  // ---------- V-H 減少動態：沒有動畫、沒有閃爍，改顯示靜態故事分格；描述與標題仍在 ----------
  await guard('V-H reduced-motion', () => withPage('', { width: 1280, height: 720, reducedMotion: true }, async (pg) => {
    const probs = [];
    const want = scriptsDoc.scripts[0].beats.filter((b) => b.panel !== undefined).length;
    const snap = () => pg.eval(`(() => {
      const cs = [...document.querySelectorAll('#panels canvas')];
      const hash = (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 2166136261; for (let i = 0; i < d.length; i++) { h = Math.imul(h ^ d[i], 16777619) >>> 0; } return h; };
      const anim = [...document.querySelectorAll('*')].filter((e) => { const s = getComputedStyle(e); return s.animationName !== 'none' || parseFloat(s.transitionDuration) > 0; }).length;
      return { n: cs.length, hashes: cs.map(hash), vis: cs.every((c) => c.getBoundingClientRect().width > 100), anims: document.getAnimations().length, animCss: anim, ticks: __pf.ticks(), mainHidden: getComputedStyle(document.getElementById('c')).display === 'none', desc: document.getElementById('desc').textContent.length };
    })()`);
    // 不得有 JS 計時器造成的閃爍：註冊 MutationObserver，並每 100 毫秒取樣一次 #panels 與各分格的可見性、透明度
    await pg.eval(`(() => { window.__muts = 0; new MutationObserver((l) => { window.__muts += l.length; }).observe(document.documentElement, { attributes: true, childList: true, subtree: true, characterData: true }); window.__vis = new Set(); const probe = () => { const p = document.getElementById('panels'); const c = getComputedStyle(p); window.__vis.add([c.visibility, c.opacity, c.display, ...[...p.children].map((x) => getComputedStyle(x).visibility + getComputedStyle(x).opacity + getComputedStyle(x).display)].join()); }; probe(); window.__probeT = setInterval(probe, 100); })()`);
    const a = await snap();
    await new Promise((r) => setTimeout(r, 900));
    const b = await snap();
    const dyn = await pg.eval('(() => { clearInterval(window.__probeT); return { muts: window.__muts, vis: window.__vis.size }; })()');
    if (dyn.muts) probs.push(`減少動態下 DOM 在 0.9 秒內被改了 ${dyn.muts} 次（有 JS 計時器在動）`);
    if (dyn.vis !== 1) probs.push(`減少動態下分格的可見性或透明度隨時間變化（${dyn.vis} 種狀態）`);
    if (a.n !== want) probs.push(`靜態分格應有 ${want} 張（劇本標記 panel 的拍），實際 ${a.n}`);
    if (!a.vis) probs.push('靜態分格沒有顯示');
    if (JSON.stringify(a.hashes) !== JSON.stringify(b.hashes)) probs.push('靜態分格的畫面隨時間改變（有閃爍或動畫）');
    if (new Set(a.hashes).size !== a.n) probs.push('靜態分格互相重複');
    if (a.anims || a.animCss) probs.push(`有 CSS 動畫或轉場（${a.anims}／${a.animCss}）`);
    if (b.ticks !== 0 || a.ticks !== 0) probs.push(`時鐘在減少動態下仍在走（${b.ticks} 步）`);
    if (!a.mainHidden) probs.push('減少動態下動畫畫布仍顯示');
    if (!a.desc) probs.push('減少動態下沒有文字描述');
    add('V-H reduced-motion', probs.length === 0, probs.length ? probs.join('；') : `靜態分格 ${a.n} 張（互不相同），0.9 秒後逐張雜湊不變；CSS 動畫 0、時鐘步數 0、動畫畫布隱藏；文字描述 ${a.desc} 字仍在`);
  }));

  // ---------- V-I 無障礙：視覺隱藏的描述、aria-live 在事件各拍播報資料裡的那一句 ----------
  await guard('V-I aria', async () => {
    const probs = [];
    const first = scriptsDoc.scripts[0];
    const t0 = worldDoc.schedule.firstAt;
    const cases = [[0.5, worldDoc.prologue.sr]];
    let s = 0;
    for (const b of first.beats) { cases.push([t0 + s + b.dur * 0.5, b.sr]); s += b.dur; }
    await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
      for (const [t, want] of cases) {
        await pg.eval(`__pf.seek(${t})`);
        const got = await pg.eval('__pf.live()');
        if (got !== want) probs.push(`t=${t} aria-live 應為「${want.slice(0, 12)}…」，實際「${(got || '').slice(0, 12)}」`);
      }
      const d = await pg.eval(`(() => ({ desc: document.getElementById('desc').textContent, live: document.getElementById('live').getAttribute('aria-live'), canvasLabel: document.getElementById('c').getAttribute('aria-label') }))()`);
      if (d.desc !== worldDoc.sr.description) probs.push('描述不等於 world.json 的文字');
      if (d.live !== 'polite') probs.push('aria-live 不是 polite');
    });
    // 日常巡檢也會播報（進入各層時換句）
    await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
      const seen = new Set();
      for (let t = t0 + first.beats.reduce((a, b) => a + b.dur, 0) + 1; t < t0 + worldDoc.schedule.replayEvery; t += 1) { await pg.eval(`__pf.seek(${t})`); seen.add(await pg.eval('__pf.live()')); }
      if (seen.size < 3) probs.push(`日常巡檢的播報只有 ${seen.size} 種句子`);
    });
    add('V-I aria', probs.length === 0, probs.length ? probs.slice(0, 4).join('；') : `序幕與 E21 的 ${first.beats.length} 拍，aria-live 逐一等於資料裡的那一句；日常巡檢播報多種句子；隱藏描述與 world.json 一致`);
  });



  await guard('V-D wcag-flash', async () => {
    const probs = [];
    const selfTest = [];
    for (const [name, fn, shouldFail] of WCAG_CASES) {
      const a = fn(); selfTest.push(`${name}→${a.bad ? '失敗' : '通過'}（面積 ${Math.max(a.g.worst, a.r.worst)} 像素）`);
      if (a.bad !== shouldFail) probs.push(`V-D 自測：${name} 應${shouldFail ? '失敗' : '通過'}，卻${a.bad ? '失敗' : '通過'}`);
    }
    // a8：t30–40 全畫面 30Hz、10 秒（極端閃爍），必須在 60 秒內判失敗（超過上限直接失敗，不能卡住）
    { const t0 = Date.now(); const n = GW * GH; const det = mkDet(n, 0.1, 20);
      for (let i = 0; i < 600; i += 1) { const c = i % 2 ? WHITE : BLACK; for (let b = 0; b < n; b += 1) det.step(i, b, c.Y, c.R, c.G, c.B); }
      const cp = mkCompact(det, COMPACT_LIMIT); const fail = cp.overflow || analyzeAll({ g: Object.fromEntries(cp.g.flatMap(({ a, bs }) => bs.map((b) => [b, a]))), r: {} }).bad;
      const sec = (Date.now() - t0) / 1000; selfTest.push(`a8 全畫面 30Hz×10 秒→${fail ? '失敗' : '通過'}（${sec.toFixed(1)} 秒）`);
      if (!fail || sec > 60) probs.push(`V-D 自測：a8 全畫面 30Hz 應在 60 秒內判失敗，實際${fail ? '失敗' : '通過'}、耗時 ${sec.toFixed(1)} 秒`); }
    // d2b／d2c：非調色盤像素（#123456／#654321 交替；半透明疊層混出的顏色）必須被掃描計數而判失敗
    { const lut = new Int8Array(1 << 24).fill(-1); PALINT.forEach((v, i) => { lut[v] = i; });
      const Rl = PALINT.map((v) => lin((v >> 16) & 255)); const Gl = PALINT.map((v) => lin((v >> 8) & 255)); const Bl = PALINT.map((v) => lin(v & 255)); const Yl = PALINT.map((_, i) => 0.2126 * Rl[i] + 0.7152 * Gl[i] + 0.0722 * Bl[i]);
      const mkF = (px) => { const d = new Uint8ClampedArray(480 * 270 * 4); for (let q = 0; q < d.length; q += 4) { const v = px(q / 4); d[q] = v >> 16 & 255; d[q + 1] = v >> 8 & 255; d[q + 2] = v & 255; d[q + 3] = 255; } return d; };
      const scanTest = (px) => { const np = { count: 0, first: null }; const nn = GW * GH; mkScan(mkF(px), lut, Rl, Gl, Bl, Yl, new Float64Array(nn), new Float64Array(nn), new Float64Array(nn), new Float64Array(nn), np, 0); return np; };
      const base = PALINT[3]; const inBox = (p) => (p % 480) >= 330 && Math.floor(p / 480) < 90;
      const blend = (c) => { const f = (s) => Math.round(0.9 * 255 + 0.1 * s); return (f((c >> 16) & 255) << 16) | (f((c >> 8) & 255) << 8) | f(c & 255); };
      for (const [name, px] of [['d2b #123456 交替', (p) => (inBox(p) ? 0x123456 : base)], ['d2c globalAlpha 疊層', (p) => (inBox(p) ? blend(base) : base)]]) {
        const np = scanTest(px); selfTest.push(`${name}→${np.count ? '失敗' : '通過'}`); if (!np.count) probs.push(`V-D 自測：${name}的非調色盤像素應被掃描計數而判失敗`);
      }
      if (scanTest(() => base).count) probs.push('V-D 自測：純調色盤畫面不應有非調色盤像素'); }
    const res = await runFlickPass();
    if (res.nonPal && res.nonPal.count > 0) probs.push(`非調色盤像素 ${res.nonPal.count} 個（量測失效），第一個在約第 ${(res.nonPal.first[0] / FPS_W).toFixed(2)} 秒 x=${res.nonPal.first[1]} y=${res.nonPal.first[2]}`);
    if (res.overflow) probs.push('極端閃爍：曾閃爍的區塊與變化次數超過上限，直接判失敗');
    const a = analyzeAll(res.ev);
    if (a.g.bad) probs.push(`一般閃爍：任意 1 秒內超過 3 次，且合併面積 ${a.g.worst} 像素 > ${AREA_PX}（位置 x=${a.g.where[0]} y=${a.g.where[1]}，約第 ${a.g.where[2]} 秒）`);
    if (a.r.bad) probs.push(`紅色閃爍：任意 1 秒內超過 3 次，且合併面積 ${a.r.worst} 像素 > ${AREA_PX}（位置 x=${a.r.where[0]} y=${a.r.where[1]}，約第 ${a.r.where[2]} 秒）`);
    add('V-D wcag-flash', probs.length === 0, probs.length ? probs.join('；') : `全週期 ${FLICK_T1} 秒（${res.frames} 格，60fps，整張輸出畫布 ${GW}×${GH} 個 ${BW}×${BW} 區塊，耗時 ${res.sec} 秒）：一般閃爍與紅色閃爍都沒有「任意 1 秒內超過 3 次且合併面積 >${AREA_PX} 像素」的區域（一般：最大閃爍中面積 ${a.g.worst} 像素、有 ${a.g.hot} 個區塊曾超過 3 次／秒；紅色：${a.r.worst} 像素、${a.r.hot} 個區塊）；自測 ${selfTest.join('；')}`);
  });

  await guard('V-D elements-strict', async () => {
    const probs = [];
    // 元素層（保守，不含面積豁免）：對已知會閃的元素，以該元素自己最大相對亮度的 10% 為變化門檻；任意 1 秒內超過 6 次變化（＞3 次閃爍）即失敗
    const strictStats = (a, fps = FPS_W) => {
      const vals = a.filter((v) => v !== null);
      if (vals.length < fps / 2) return null;
      const peak = Math.max(...vals);
      if (!(peak > 1e-9)) return { changes: 0, flashes: 0 };
      const th = peak * 0.1; const ch = []; let dir = 0; let ext = null;
      a.forEach((v, i) => {
        if (v === null) { dir = 0; ext = null; return; }
        if (ext === null) { ext = v; return; }
        if (dir === 0) { if (Math.abs(v - ext) >= th) { dir = Math.sign(v - ext); ext = v; ch.push(i); } }
        else if (dir > 0) { if (v > ext) ext = v; else if (ext - v >= th) { dir = -1; ext = v; ch.push(i); } }
        else if (v < ext) ext = v; else if (v - ext >= th) { dir = 1; ext = v; ch.push(i); }
      });
      const changes = ch.reduce((best, c) => Math.max(best, ch.filter((x) => x >= c && x < c + fps).length), 0);
      return { changes, flashes: changes / 2 };
    };
    const square = (fn, secs = 8) => Array.from({ length: secs * FPS_W }, (_, i) => (Math.floor(fn(i / FPS_W) * 2 + 1e-9) % 2 ? 100 : 0));
    const phaseF = (segs) => (t) => { let acc = 0; let last = 0; for (const [until, f] of segs) { if (t < until) return acc + (t - last) * f; acc += (until - last) * f; last = until; } return acc; };
    const cases = [
      ['1Hz', square(phaseF([[8, 1]])), true], ['2Hz', square(phaseF([[8, 2]])), true], ['2.9Hz', square(phaseF([[8, 2.9]])), true],
      ['3.5Hz', square(phaseF([[8, 3.5]])), false], ['4Hz', square(phaseF([[8, 4]])), false], ['6Hz', square(phaseF([[8, 6]])), false], ['10Hz', square(phaseF([[8, 10]])), false],
      ['只閃 2.5 秒的 3.5Hz', square(phaseF([[2, 0], [4.5, 3.5], [8, 0]])), false],
      ['平均 2.5Hz、某一秒 5Hz', square(phaseF([[3, 1], [4, 5], [8, 2.5]])), false],
    ];
    const selfTest = [];
    for (const [name, a, shouldPass] of cases) { const st = strictStats(a); const ok = st.changes <= 6; selfTest.push(`${name}→${st.flashes}`); if (ok !== shouldPass) probs.push(`V-D 元素層自測：${name} 應${shouldPass ? '通過' : '失敗'}，卻${ok ? '通過' : '失敗'}`); }
    const res = await runFlickPass();
    const fr = {};
    for (const [name, a] of Object.entries(res.series)) { const st = strictStats(a); if (st !== null) { fr[name] = st.flashes; if (st.changes > 6) probs.push(`${name}在任意 1 秒內閃爍 ${st.flashes} 次（>3 次）`); } }
    const varies = (n) => { const v = (res.series[n] || []).filter((x) => x !== null); return v.length > 30 && Math.max(...v) - Math.min(...v) > 1e-9; };
    for (const need of ['燈罩0', '掃光0', '警示符號', '七段字', '標注框', '機器人眼燈']) if (!varies(need)) probs.push(`${need}沒有量到閃動或旋轉（檢查失效）`);
    if (!Object.keys(res.series).some((k) => k.startsWith('黃框') && varies(k))) probs.push('強調黃框沒有量到閃動（檢查失效）');
    add('V-D elements-strict', probs.length === 0, probs.length ? probs.join('；') : `全週期 ${FLICK_T1} 秒、60fps、元素層（保守，不含面積豁免，非 WCAG 條文）：${Object.entries(fr).map(([k, v]) => `${k} ${v}`).join('、')}（次／秒最大值，皆 ≤3）；自測 ${selfTest.join('、')}：1、2、2.9Hz 通過，3.5、4、6、10Hz、短暫 3.5Hz、忽快忽慢失敗`);
  });


  // ---------- V-J 論點的關鍵拍（畫面像素）：工程師全程可見、發現泡泡先於回升、速度回到常態、搖頭是頭部左右轉、判決鏡沒有紅光 ----------
  await guard('V-J engineer-visible', () => withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
    await pg.eval(HELPERS);
    const probs = [];
    const r = await pg.eval(`(() => {
      const o = { n: 0, missing: [], inCar: 0, exempt: 0, kinds: {} };
      for (let k = 0; k < ${FRAMES_PER_CYCLE * 2}; k += 3) {
        const F = __v.at(k);
        if (F.cam.k === 'verdict') { o.exempt += 1; continue; } // 判決鏡是 AI 機器人特寫（1.5–2 秒），工程師可以不入鏡（設計上的例外）
        o.n += 1; o.kinds[F.cam.k] = (o.kinds[F.cam.k] || 0) + 1;
        const hit = __v.findEng(true); // 量最終輸出畫布（鏡頭裁切放大之後）
        if (!hit) o.missing.push(F.t.toFixed(2) + '(' + F.phase + '/' + F.cam.k + ')'); else if (F.cam.k === 'full' && hit.x < 40) o.inCar += 1;
      }
      return o;
    })()`);
    if (r.missing.length) probs.push(`${r.missing.length} 個取樣點在最終畫面上找不到工程師的像素：${r.missing.slice(0, 4).join('、')}`);
    if (!r.inCar) probs.push('沒有任何一個取樣點工程師在電梯內（檢查失效）');
    for (const k of ['full', 'floor', 'stack']) if (!r.kinds[k]) probs.push(`沒有取到 ${k} 鏡頭的取樣（檢查失效）`);
    if (!r.exempt) probs.push('沒有取到判決鏡的取樣（例外規則的檢查失效）');
    add('V-J engineer-visible', probs.length === 0, probs.length ? probs.join('；') : `在最終輸出畫布上，序幕、事件（×1、×2、雙層鏡）、日常共 ${r.n} 個取樣點（每 0.25 秒）入鏡率 100%（含 ${r.inCar} 點在電梯廂內）；判決鏡 ×3（${r.exempt} 點）是機器人特寫，設計上的例外`);
  }));

  await guard('V-J recovery-order', () => withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
    await pg.eval(HELPERS);
    const probs = [];
    const t0 = worldDoc.schedule.firstAt; const len = scriptsDoc.scripts[0].beats.reduce((a, b) => a + b.dur, 0);
    const r = await pg.eval(`(() => {
      const o = { bubble: null, recover: null, lowAfter: [], endSpeed: null, tail: [] };
      for (let k = ${Math.round(t0 * 12)}; k < ${Math.round((t0 + len) * 12)}; k++) {
        const F = __v.at(k); const d = __v.decodeSpeed();
        const bub = F.bubbles.some((b) => b.kind === 'discover' && __v.bubblePx(b) === 'solid');
        if (bub && o.bubble === null) o.bubble = F.t;
        const num = Number(d.s);
        const rising = d.s === 'dots' || (d.s !== '' && num >= 805);
        if (rising && o.recover === null) o.recover = F.t;
        if (o.recover !== null && d.s !== '' && d.s !== 'dots' && num < 805 && !F.bubbles.some((b) => b.X < 181 && b.X + b.w > 145 && b.Y < 40 && b.Y + 18 > 25)) o.lowAfter.push(F.t.toFixed(2));
      }
      const E = __v.at(${Math.round((t0 + len + 0.5) * 12)}); const d = __v.decodeSpeed(); o.endSpeed = { text: d.s, mode: E.speedMode, phase: E.phase };
      for (let k = ${Math.round((t0 + len + 1) * 12)}; k < ${Math.round((t0 + len + 20) * 12)}; k += 3) { const F = __v.at(k); if (F.bubbles.some((b) => b.X < 181 && b.X + b.w > 145 && b.Y < 40 && b.Y + 18 > 25)) continue; const x = Number(__v.decodeSpeed().s); o.tail.push(x); }
      return o;
    })()`);
    if (r.bubble === null) probs.push('事件中沒有畫出「發現」泡泡');
    if (r.recover === null) probs.push('速度從沒有開始回升');
    if (r.bubble !== null && r.recover !== null && r.recover - r.bubble < 0.5 - 1e-6) probs.push(`發現泡泡（${r.bubble.toFixed(2)} 秒）比速度開始回升（${r.recover.toFixed(2)} 秒）只早 ${(r.recover - r.bubble).toFixed(2)} 秒（至少 0.5）`);
    if (r.lowAfter.length) probs.push(`速度回升後又出現卡住的數字（${r.lowAfter.slice(0, 3).join('、')}）`);
    if (!(r.endSpeed.mode === 'normal' && Number(r.endSpeed.text) >= 805 && Number(r.endSpeed.text) <= 850)) probs.push(`事件結束後速度沒有回到常態：${r.endSpeed.text}／${r.endSpeed.mode}`);
    if (r.tail.some((x) => !(x >= 805 && x <= 850))) probs.push(`事件結束後的日常速度有不在 805–850 的值：${r.tail.filter((x) => !(x >= 805 && x <= 850)).slice(0, 3).join('、')}`);
    add('V-J recovery-order', probs.length === 0, probs.length ? probs.join('；') : `「發現」泡泡在 ${r.bubble.toFixed(2)} 秒出現，速度在 ${r.recover.toFixed(2)} 秒開始回升（早 ${(r.recover - r.bubble).toFixed(2)} 秒，≥0.5）；回升後沒有再掉回卡住；事件結束速度 ${r.endSpeed.text} 在 805–850，之後日常 ${r.tail.length} 個取樣都在範圍內`);
  }));

  // 判決鏡（×3）的例外有硬上限：每次最長 2.0 秒、每個事件只能出現一次。從最終輸出畫布量測（整張畫面是 ×3 均勻區塊、不是 ×2 或 ×1）
  await guard('V-J verdict-limit', () => withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
    await pg.eval(HELPERS);
    const probs = [];
    const t0 = worldDoc.schedule.firstAt; const len = scriptsDoc.scripts[0].beats.reduce((a, b) => a + b.dur, 0); const every = worldDoc.schedule.replayEvery;
    const r = await pg.eval(`(() => {
      const out = [];
      for (const base of [${t0}, ${t0 + every}]) {
        const runs = []; let cur = 0;
        for (let k = Math.round((base - 1) * 12); k < Math.round((base + ${len} + 4) * 12); k++) {
          __v.at(k);
          const is3 = __v.blocksUniform(3) === 0 && __v.blocksUniform(2) > 0;
          if (is3) cur += 1; else if (cur) { runs.push(cur); cur = 0; }
        }
        if (cur) runs.push(cur);
        out.push(runs);
      }
      return out;
    })()`);
    r.forEach((runs, i) => {
      if (runs.length > 1) probs.push(`第 ${i + 1} 次事件出現 ${runs.length} 次判決鏡（只能 1 次）`);
      for (const n of runs) if (n / 12 > 2.0 + 1e-9) probs.push(`第 ${i + 1} 次事件的判決鏡持續 ${(n / 12).toFixed(2)} 秒，超過上限 2.0 秒`);
      if (!runs.length) probs.push(`第 ${i + 1} 次事件沒有量到判決鏡（檢查失效）`);
    });
    add('V-J verdict-limit', probs.length === 0, probs.length ? probs.join('；') : `最終輸出畫布上，連續兩次事件各出現 1 次判決鏡 ×3，持續 ${r.map((x) => (x[0] / 12).toFixed(2)).join('、')} 秒（上限 2.0 秒、每個事件 1 次）`);
  }));

  await guard('V-J verdict-headturn', () => withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
    await pg.eval(HELPERS);
    const probs = [];
    const sc = scriptsDoc.scripts[0]; const t0 = worldDoc.schedule.firstAt;
    const vi = sc.beats.findIndex((b) => b.cam.k === 'verdict');
    if (vi < 0) { add('V-J verdict-headturn', false, '劇本沒有判決鏡的拍'); return; }
    const vs = t0 + sc.beats.slice(0, vi).reduce((a, b) => a + b.dur, 0); const ve = vs + sc.beats[vi].dur;
    const r = await pg.eval(`(() => {
      const o = { poses: [], hashes: new Set(), marks: 0, red: 0, scales: new Set(), frames: 0, camKinds: new Set() };
      const RX = ${geo.ROBOT_POS.x}; const RY = ${geo.ROBOT_POS.y};
      for (let k = ${Math.round(vs * 12)}; k < ${Math.round(ve * 12)}; k++) {
        const F = __v.at(k); o.frames += 1; o.camKinds.add(F.cam.k); o.scales.add(F.camRect.s);
        o.poses.push(F.robot.pose);
        const g = __pf.sceneCanvas().getContext('2d');
        const d = g.getImageData(RX - 8, RY - 4, 28, 28).data;
        let h = 17; for (let i = 0; i < d.length; i++) h = (Math.imul(h, 31) + d[i]) >>> 0; o.hashes.add(h);
        for (let y = 0; y < 28; y++) for (let x = 0; x < 28; x++) { const gx = RX - 8 + x; if (gx >= RX && gx < RX + 12) continue; const i = (y * 28 + x) * 4; if (d[i] === 0xc0 && d[i + 1] === 0xcb && d[i + 2] === 0xdc) o.marks += 1; }
        const m = document.getElementById('c').getContext('2d').getImageData(0, 0, 480, 270).data;
        for (let i = 0; i < m.length; i += 4) { const c = (m[i] << 16) | (m[i + 1] << 8) | m[i + 2]; if (c === ${PALINT[15]} || c === ${PALINT[16]}) o.red += 1; }
      }
      return { poses: o.poses, hashes: o.hashes.size, marks: o.marks, red: o.red, scales: [...o.scales], frames: o.frames, camKinds: [...o.camKinds] };
    })()`);
    const set = new Set(r.poses);
    for (const need of ['turnL', 'turnR', 'lookUp']) if (!set.has(need)) probs.push(`判決拍沒有出現頭部姿勢 ${need}`);
    if (r.hashes < 4) probs.push(`判決拍機器人只有 ${r.hashes} 種畫面（頭部左、右、正面、抬頭至少 4 種）`);
    if (r.marks) probs.push(`機器人兩側有 ${r.marks} 個震動線像素（搖頭不准加震動線）`);
    if (r.red) probs.push(`判決鏡畫面內出現紅色像素 ${r.red} 個（警示燈或掃光）`);
    if (r.camKinds.join() !== 'verdict' || r.scales.join() !== String(worldDoc.camera.scales.verdict)) probs.push(`判決拍的鏡頭不是判決鏡 ×${worldDoc.camera.scales.verdict}：${r.camKinds}／${r.scales}`);
    const iL = r.poses.indexOf('turnL'); const iR = r.poses.indexOf('turnR'); const iU = r.poses.indexOf('lookUp');
    if (!(iL >= 0 && iR >= 0 && iU > iL && iU > iR)) probs.push('抬頭必須在左右轉之後');
    add('V-J verdict-headturn', probs.length === 0, probs.length ? probs.join('；') : `判決拍 ${r.frames} 格：頭部依序出現 左轉、右轉、抬頭（姿勢 ${[...set].join('／')}），機器人區域 ${r.hashes} 種畫面；兩側沒有震動線；判決鏡 ×${r.scales[0]} 畫面內紅色像素 0`);
  }));


  // ---------- D4-*：?d4 模式（第 2a 期）。預設網頁的檢查不變；這裡只針對 ?d4 ----------
  const actors = await actorChecks;
  if (actors.error) {
    add('verify-load', false, '載入人物資料失敗：' + actors.error);
  } else {
    checks.splice(actorIndex, 0, ...actors.checks);
  }

  const fxIndex = checks.length;
  await runD4({ ROOT, add, guard, selected, withPage, withIsolatedPage, json, numbers, SEG_INV, flash: { mkDet, analyzeAll, WCAG_CASES, DET_SRC, COMPACT_SRC, COMPACT_LIMIT, GW, GH, BW, AREA_PX, FPS_W, scanWithDeadline }, allRequests, allFailed, origin, ambient, doc: d4Doc });

  if (fxChecks) {
    const fx = await fxChecks;
    if (fx.error) {
      add('D4-fx', false, fx.error);
    } else {
      const defaultCheck = fx.checks.find(({ id }) => id === 'D4-fx-default');
      if (defaultCheck?.pass) {
        const started = performance.now();
        try {
          await withPage('?d4&fx=demo&static&t=4', { width: 960, height: 600 }, async (pg) => {
            const loaded = await pg.eval('({ effects: __pf.doc.effects, time: __pf.frame().info.t })');
            if (JSON.stringify(loaded.effects) !== JSON.stringify(json('data/d4-fx-demo.json')) || loaded.time !== 4) {
              throw new Error('瀏覽器未在指定時間載入示範劇本');
            }
          });
        } catch (error) {
          defaultCheck.pass = false;
          defaultCheck.detail = error.message;
        } finally {
          defaultCheck.ms += Math.round(performance.now() - started);
        }
      }
      checks.splice(fxIndex, 0, ...fx.checks);
    }
  }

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
  await previewCheck({ ROOT, add, guard, Page, browser, origin });
} catch (err) {
  add('browser', false, `瀏覽器驅動失敗：${err.message}`);
} finally {
  if (browser) await browser.close();
  server.close();
}

await guard(localNamesId, async () => {
  if (scanSelfTestError) { add(localNamesId, false, scanSelfTestError); return; }
  const parts = ['虛構', '詞彙', '樣本'];
  const entries = entriesFromTerms([parts.join('')]);
  const separators = ['-', '.', '　', '·', '・', '/', '\\'];
  const missed = separators.filter((separator) =>
    !scanText('selftest', parts.join(separator), entries).some(({ kind }) => kind.endsWith('hash:local')));
  if (missed.length) throw new Error('合成名稱漏報，分隔符：' + missed.join('、'));
  const { error, skipped, count, files, hitCount, hitFiles, ms } = await localNames;
  if (error) throw new Error(error);
  if (skipped) {
    checks.push({ id: localNamesId, pass: true, skipped: true, detail: '合成名稱分隔符測試通過。此機器沒有本機名稱清單，略過清單掃描。' });
    return;
  }
  add(localNamesId, count > 0 && hitCount === 0, hitCount
    ? `命中本機名稱 ${hitCount} 處：${hitFiles.join('、')}`
    : `以 ${count} 個本機專有名詞（明文只在本機）掃描 ${files} 個檔案與檔名，命中 0`, ms);
});

// ---------- 套件零依賴 ----------
await guard('P-1 no-dependencies', () => {
  const pkg = json('package.json');
  const keys = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].filter((k) => pkg[k] && Object.keys(pkg[k]).length);
  add('P-1 no-dependencies', keys.length === 0 && !existsSync(join(ROOT, 'node_modules')), keys.length ? `有依賴欄位：${keys.join('、')}` : 'package.json 無任何依賴，也沒有 node_modules');
});

await checkSprites({ guard, add, skip });

await guard('A3-readme-disclosure', () => {
  const lines = read('README.md').split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+AI 生成素材揭露\s*$/.test(line));
  const following = lines.slice(start + 1);
  const end = following.findIndex((line) => /^#{1,2}\s/.test(line));
  const body = following.slice(0, end < 0 ? following.length : end).join('\n');
  const required = ['ChatGPT', 'art/prompts/', '金屬環', '檢測照片', '機櫃'];
  const missing = start < 0 ? ['AI 生成素材揭露'] : required.filter((term) => !body.includes(term));
  add('A3-readme-disclosure', missing.length === 0, missing.length ? 'README 揭露缺少 ' + missing.join('、') : 'README 有 AI 素材揭露與提示詞位置');
});

const EXPECTED_CHECK_IDS = [
  'A3-1 bg-plate',
  'A3-10 codec-errors',
  'A3-11 layout-bounds',
  'A3-12 layout-refs',
  'A3-readme-disclosure',
  'A3-2 palette-d4',
  'A3-3 dim-tables',
  'A3-4 light-mask',
  'A3-5 apply-lighting',
  'A3-6 manifest',
  'A3-6b source-hash',
  'A3-7 preview-render',
  'A3-8 png-tool',
  'A3-9 serve-guard',
  'D4-B2 annotation',
  'D4-clock source',
  'D4-data demo-timeline',
  'D4-deterministic',
  'D4-fit viewport',
  'D4-flash wcag',
  'D4-flicker registry',
  'D4-geometry sprite-layout',
  'D4-actor-sprites',
  'D4-actor-text',
  'D4-actor-placement',
  'D4-actor-equipment',
  'D4-actor-stop',
  'D4-actor-idle',
  'D4-patrol-route',
  'D4-patrol-elevator',
  'D4-patrol-occlusion',
  'D4-patrol-tint',
  'D4-routine-schedule',
  'D4-routine-event-match',
  'D4-routine-pure',
  'D4-routine-frequency',
  'D4-routine-sync',
  'D4-routine-light',
  'D4-actor-interface',
  'D4-actor-brightest',
  'D4-motion-light',
  'D4-fx-symbols',
  'D4-fx-bubble',
  'D4-fx-beacon',
  'D4-fx-flicker',
  'D4-fx-default',
  'D4-fx-script',
  'D4-patrol-flicker',
  'D4-palette',
  'D4-paths data-lines',
  'D4-perf render-time',
  'D4-photo-shapes',
  'D4-ring-coverage',
  'D4-cone-continuity',
  'D4-rain',
  'D4-seg placement',
  'D4-seg speed-decode',
  'D4-sprite-colors',
  'D4-sprite-manifest',
  'D4-sprite-rebuild',
  'D4-state run',
  'D4-state slow',
  'D4-state stop',
  'D4-turn-rate',
  'D4-ui text-input-requests',
  'D4-window-step',
  'E-1 delta-clamp',
  'E-2 reduced-motion',
  'L1-1 events-schema',
  'L1-10 config',
  'L1-12 kiosk',
  'L1-13 amber-role',
  'L1-2 scoreboard',
  'L1-3a tier-source',
  'L1-3b scene-bare-digits',
  'L1-4 deidentify',
  'L1-4b local-names',
  'L1-4c scanner-selftest',
  'L1-4d workflow-guard',
  'L1-5 viewport',
  'L1-6 palette',
  'L1-7 fonts',
  'L1-7b no-external-requests',
  'L1-8a static-deterministic',
  'L1-8b kiosk-soak',
  'L1-9 motion',
  'L1-S15 numbers-audit',
  'L1-S19 terms',
  'P-1 no-dependencies',
  'V-1 world-schema',
  'V-2 honest-scripts',
  'V-3 schedule-routine',
  'V-4 floating-numbers-data',
  'V-5 world-pure',
  'V-6 causal-frame',
  'V-A no-interaction',
  'V-B visible-text',
  'V-C floating-numbers-pixels',
  'V-D beacon',
  'V-D elements-strict',
  'V-D wcag-flash',
  'V-D2 flicker-design',
  'V-E camera-scale',
  'V-F e21-and-bubbles',
  'V-G static-deterministic',
  'V-H reduced-motion',
  'V-I aria',
  'V-J engineer-visible',
  'V-J recovery-order',
  'V-J verdict-headturn',
  'V-J verdict-limit',
  'V-K routine-bubbles',
];
if (!process.env.VERIFY_ONLY) {
  await guard('verify-check-ids', () => {
    const unexpected = checks.map((row) => row.id);
    const missing = EXPECTED_CHECK_IDS.filter((id) => {
      const i = unexpected.indexOf(id);
      if (i < 0) return true;
      unexpected.splice(i, 1);
      return false;
    });
    const pass = !missing.length && !unexpected.length;
    add('verify-check-ids', pass, pass ? '檢查清單與預期完全相符' : '缺少：' + missing.join('、') + '；多出：' + unexpected.join('、'));
  });
}

detectPause();
finish();
process.exit(process.exitCode);
