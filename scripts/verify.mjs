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
// VERIFY_ONLY=正規表示式：只跑符合的檢查（突變測試時加速用；CI 與一般使用不設定）
const ONLY = process.env.VERIFY_ONLY ? new RegExp(process.env.VERIFY_ONLY) : null;
async function guard(id, fn) {
  if (ONLY && !ONLY.test(id)) return;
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
// 第二期 b：敘事層（資料面）。腳本、案件、字幕、巡查全部來自資料檔，這裡只驗資料。
// ============================================================
const story = json('data/story.json');
const casesDoc = json('data/cases.json');
const S = await import(pathToFileURL(join(ROOT, 'src/story.js')).href);
const cases = casesDoc.cases;
const extraFor = (n) => S.computedExtra(events, numbers, cases.length, n);
const evById = (id) => events.find((e) => e.id === id);
const quotes = json('data/audit-quotes.json').quotes;
const wn = (c) => Object.values(c.whyNot || {}).map((v) => (v === 'partial' ? story.ui.partial : typeof v === 'string' ? story.ui.noRecord : story.ui.logPrefix + ((quotes.find((q) => q.id === v.quote) || {}).text || '')));
const allCaseStrings = () => cases.flatMap((c) => [c.title, c.subtitle, c.symptom, c.body, c.followUp || '', c.resolvedLabel || '', ...wn(c)]);
const THESIS_TPL = story.closing.theses;

await guard('L1-S1 story-lengths', () => {
  const probs = [];
  const web = S.buildPlan({ story, cases, events, numbers }, false);
  const kio = S.buildPlan({ story, cases, events, numbers }, true);
  const [wl, wh] = story.lengths.web; const [kl, kh] = story.lengths.kiosk;
  if (web.cycle < wl || web.cycle > wh) probs.push(`網頁版一輪 ${web.cycle.toFixed(1)} 秒，應在 ${wl}–${wh}`);
  kio.rounds.forEach((r, i) => { if (r.length < kl || r.length > kh) probs.push(`kiosk 第 ${i + 1} 輪 ${r.length.toFixed(1)} 秒，應在 ${kl}–${kh}`); });
  const shown = new Set(kio.rounds.flatMap((r) => r.segs.filter((s) => s.ci !== undefined).map((s) => s.ci)));
  if (shown.size !== cases.length) probs.push(`kiosk 輪替只涵蓋 ${shown.size}/${cases.length} 件案件`);
  const g = web.rounds[0].segs.filter((s) => s.kind === 'guess');
  for (const s of g) if (Math.abs(s.end - s.start - 3.0) > 0.1) probs.push('猜題時長不是 3.0 秒');
  add('L1-S1 story-lengths', probs.length === 0, probs.length ? probs.join('；') : `網頁版一輪 ${web.cycle.toFixed(1)} 秒（${wl}–${wh}）；kiosk ${kio.rounds.map((r) => r.length.toFixed(1)).join('／')} 秒（${kl}–${kh}），5 件案件都會輪到`);
});

await guard('L1-S2 cases', () => {
  const probs = [];
  probs.push(...validate(schema.cases, casesDoc));
  if (cases.length < 5 || cases.length > 6) probs.push(`案件應為 5 或 6 件，實際 ${cases.length}`);
  const ids = cases.map((c) => c.eventId);
  for (const need of ['E21', 'E10']) if (!ids.includes(need)) probs.push(`缺少必要案件 ${need}`);
  const floors = [];
  for (const c of cases) {
    const ev = evById(c.eventId);
    if (!ev) { probs.push(`${c.id}：事件 ${c.eventId} 不存在`); continue; }
    floors.push(ev.floor);
    // 數字：每個 token 都要有對應的 {key, tier, source}，並與資料表一致
    const toks = new Set([c.title, c.subtitle, c.symptom, c.body].flatMap((s) => S.tokensOf(s)));
    for (const k of toks) {
      const n = numbers[k];
      const reg = c.numbers.find((q) => q.key === k);
      if (!n) { probs.push(`${c.id}：token ${k} 不在資料表`); continue; }
      if (!reg) probs.push(`${c.id}：數字 ${k} 沒有登記 tier/source`);
      else if (reg.tier !== n.tier || reg.source !== n.source) probs.push(`${c.id}：${k} 的 tier/source 與資料表不符`);
      if (!tierMatches(n.tier, n.source)) probs.push(`${c.id}：${k} tier 與出處類型不符`);
    }
    for (const reg of c.numbers) if (!toks.has(reg.key)) probs.push(`${c.id}：登記了沒用到的數字 ${reg.key}`);
    // 裸數字：把 token 與樓層代號拿掉後不得再有數字
    for (const s of [c.title, c.subtitle, c.symptom, c.body, c.followUp || '', ...wn(c)]) {
      if (/\d/.test(s.replace(/\{[^}]+\}/g, '').replace(TOKENS, ''))) probs.push(`${c.id}：文字含裸數字「${s.slice(0, 12)}」`);
    }
    if (c.guess) for (const f of ['1F', 'B1', 'B2', 'B3', 'out']) {
      if (!S.answerFloors(ev.floor).includes(f) && !(c.whyNot && c.whyNot[f])) probs.push(`${c.id}：答錯 ${f} 沒有「為什麼不是這一層」`);
    }
  }
  const prim = floors; // 事件資料裡的根因樓層（B2B3＝資料與模型未分，和 B2 不同）
  if (new Set(prim).size !== prim.length) probs.push(`根因樓層不是兩兩不同：${prim.join('、')}`);
  add('L1-S2 cases', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `${cases.length} 件案件，含 E21 與 E10，根因樓層 ${prim.join('／')} 兩兩不同，所有數字都帶 tier 與 source 且與資料表一致`);
});

await guard('L1-S3 card-text', () => {
  const probs = [];
  const L = story.limits;
  const detail = [];
  cases.forEach((c, i) => {
    const t = S.cardText(c, numbers, extraFor(i + 1));
    if (S.len(t.title) > L.title) probs.push(`${c.id} 標題 ${S.len(t.title)} 字 > ${L.title}`);
    if (S.len(t.subtitle) > L.subtitle) probs.push(`${c.id} 副標 ${S.len(t.subtitle)} 字 > ${L.subtitle}`);
    if (S.len(t.body) > L.body) probs.push(`${c.id} 正文 ${S.len(t.body)} 字 > ${L.body}`);
    if (t.total > L.total) probs.push(`${c.id} 總字數 ${t.total} > ${L.total}`);
    // 停留秒數：獨立重算公式（1.5 + 字數÷7，夾在 6–14 秒）
    const want = Math.min(14, Math.max(6, 1.5 + t.total / 7));
    const seg = S.buildPlan({ story, cases, events, numbers }, false).rounds[0].segs.find((s) => s.kind === 'card' && s.ci === i);
    if (Math.abs(seg.end - seg.start - want) > 0.1) probs.push(`${c.id} 停留 ${(seg.end - seg.start).toFixed(2)} 秒，公式 ${want.toFixed(2)}`);
    detail.push(`${c.id}:${t.total}字/${want.toFixed(1)}秒`);
  });
  const ct = S.closingText(story, numbers, extraFor(0));
  if (ct.total > L.total) probs.push(`結尾卡總字數 ${ct.total} > ${L.total}`);
  add('L1-S3 card-text', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `標題 ≤${L.title}、副標 ≤${L.subtitle}、正文 ≤${L.body}、總數 ≤${L.total}；${detail.join('、')}；停留皆符合公式`);
});

await guard('L1-S4 forbidden-strings', () => {
  const probs = [];
  const strs = allCaseStrings();
  const ex = extraFor(1);
  const plainAll = strs.map((s) => S.plain(s, numbers, ex));
  const hookCaps = story.hook.captions.map((c) => S.plain(c.thesis !== undefined ? THESIS_TPL[c.thesis] : c.text, numbers, ex));
  const everyText = [...plainAll, ...hookCaps, ...Object.values(story.floors.names), ...Object.values(story.floors.plates), story.ui.prompt, story.ui.hint, story.ui.correct, story.closing.title, story.closing.subtitle, ...THESIS_TPL];
  const everyJson = JSON.stringify([story, casesDoc, numbers]);
  if (/補\s*56/.test(everyText.join('\n'))) probs.push('出現「補 56」');
  cases.forEach((c, i) => {
    const t = S.plain([c.title, c.subtitle, c.symptom, c.body, c.followUp || ''].join('\n'), numbers, extraFor(i + 1));
    if (/\b56\b/.test(t) && !/資料集/.test(t)) probs.push(`${c.id}：出現 56 但沒有「資料集」`);
  });
  // 論點只出現在結尾卡：其他卡片文字不得包含論點的句子（由資料取出，拆成片段比對）
  const frags = THESIS_TPL.flatMap((t) => t.split(/\{[^}]+\}/).map((x) => x.replace(/[，。：]/g, '|')).flatMap((x) => x.split('|'))).filter((x) => S.len(x.trim()) >= 6).map((x) => x.trim());
  for (const [i, s] of plainAll.entries()) for (const f of frags) if (s.includes(f)) probs.push(`案件文字含論點片段「${f}」（第 ${i} 段）`);
  // ✗ 只能用在事件資料有 triedSteps 的案件
  cases.forEach((c) => {
    const ev = evById(c.eventId);
    const txt = [c.title, c.subtitle, c.symptom, c.body, c.followUp || '', c.resolvedLabel || '', ...wn(c)].join('');
    if (txt.includes('✗') && !(ev.triedSteps && ev.triedSteps.length)) probs.push(`${c.id}：用了 ✗，但事件 ${ev.id} 沒有 triedSteps`);
  });
  if ([story.hook, story.ui, story.floors, story.captions].some((o) => JSON.stringify(o).includes('✗'))) probs.push('鉤子、介面或名牌文字含 ✗');
  // 不得宣稱「主因」：案件、字幕、介面、結尾論點一律不准（日誌沒寫明原因）
  for (const s of [...plainAll, ...hookCaps, ...THESIS_TPL, story.ui.prompt, story.ui.hint, story.ui.correct, story.closing.title, story.closing.subtitle]) if (/主因/.test(s)) probs.push(`出現「主因」：${s.slice(0, 14)}`);
  // ✗ 的數量必須等於事件資料的 triedSteps 筆數
  for (const c of cases) {
    const ev = evById(c.eventId);
    const n = (c.body.match(/✗/g) || []).length;
    const want = ev.triedSteps ? ev.triedSteps.length : 0;
    if (n !== want) probs.push(`${c.id}：✗ 有 ${n} 個，triedSteps 有 ${want} 筆`);
  }
  if (/600/.test(everyJson)) probs.push('資料或腳本含 600（稽核找不到出處）');
  add('L1-S4 forbidden-strings', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 6).join('；') : '無「補 56」；56 都有「資料集」；論點片段只在結尾卡；✗ 只在有 triedSteps 的案件；無「主因」（含結尾論點）；✗ 數量＝triedSteps；無 600');
});

await guard('L1-S7 caption-dwell', () => {
  const probs = [];
  const ex = extraFor(0);
  // 字幕停留規則是守門常數：資料檔只准更嚴，不准放寬
  const CAP_PER_CHAR = 0.12; const CAP_MIN = 0.8;
  if (story.captionRule.perChar < CAP_PER_CHAR || story.captionRule.min < CAP_MIN) probs.push(`captionRule 被放寬（每字 ${story.captionRule.perChar}、下限 ${story.captionRule.min}）`);
  const R = { perChar: CAP_PER_CHAR, min: CAP_MIN };
  if (!/（日誌記載）/.test(story.hook.captions[0].text) || !/{speed.before}/.test(story.hook.captions[0].text)) probs.push('鉤子第一句必須是「產能卡在 400（日誌記載）」（含標示）');
  let prevEnd = 0;
  const rows = [];
  for (const c of story.hook.captions) {
    const text = S.plain(c.thesis !== undefined ? THESIS_TPL[c.thesis] : c.text, numbers, ex);
    const need = Math.max(R.min, R.perChar * S.len(text));
    const dwell = c.end - c.start;
    if (dwell + 1e-9 < need) probs.push(`「${text}」停留 ${dwell.toFixed(2)} 秒 < ${need.toFixed(2)}`);
    if (Math.abs(c.start - prevEnd) > 1e-9) probs.push(`「${text}」與前一句不連續`);
    prevEnd = c.end;
    rows.push(`${S.len(text)}字/${dwell.toFixed(2)}s`);
  }
  if (prevEnd > story.hook.end + 1e-9) probs.push('字幕超出鉤子長度');
  for (const c of cases.filter((q) => q.hunch)) { const need = Math.max(R.min, R.perChar * S.len(c.hunch)); if (story.hunch.seconds + 1e-9 < need) probs.push(`${c.id} 直覺字幕停留 ${story.hunch.seconds} 秒 < ${need.toFixed(2)}`); if (!/AI 模型/.test(c.hunch)) probs.push(`${c.id} 直覺字幕未寫「AI 模型」`); }
  // 巡查字幕要放得進每一站的時間
  const stop = S.tourLen(story);
  for (const c of cases) for (const s of c.tour) {
    const sev = evById(s.eventId);
    const t = S.plain(s.kind === 'suspected' ? story.captions.suspected : story.captions.root, numbers, ex, { suspected: sev.suspected || '', floor: story.floors.names[s.floor] });
    if (R.perChar * S.len(t) > stop) probs.push(`${c.id} 巡查字幕「${t}」超出一站時間`);
  }
  // 「模型」第一次出現（鉤子字幕順序）必須寫成「AI 模型」；案件文字中的「模型」一律前綴 AI
  const firstCap = story.hook.captions.map((c) => S.plain(c.thesis !== undefined ? THESIS_TPL[c.thesis] : c.text, numbers, ex)).find((t) => t.includes('模型'));
  if (firstCap && !/AI 模型/.test(firstCap)) probs.push(`鉤子第一次出現「模型」未寫成「AI 模型」：${firstCap}`);
  for (const s of allCaseStrings()) if (/模型/.test(s.replace(/AI 模型/g, ''))) probs.push(`案件文字有未加「AI」的「模型」：${s.slice(0, 14)}`);
  for (const [k, v] of Object.entries(story.floors.names)) if (/模型/.test(v.replace(/AI 模型/g, ''))) probs.push(`樓層名稱 ${k} 的「模型」未加 AI`);
  if (/模型/.test(story.floors.plates.ai.replace(/AI 模型/g, ''))) probs.push('B3 名牌（鉤子）未寫成「AI 模型」');
  add('L1-S7 caption-dwell', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `鉤子字幕 ${rows.join('、')}，皆 ≥ max(0.8s, 字數×120ms)；第一次「模型」＝「AI 模型」`);
});

await guard('L1-S8 honest-tour', () => {
  const probs = [];
  let stops = 0;
  const spotAll = story.hook.spot.filter((s) => s.spotlight === 'all').length;
  if (spotAll !== 1) probs.push(`spotlight:"all" 的段落應只有 1 個，實際 ${spotAll}`);
  if (story.hook.spot.find((s) => s.spotlight === 'all').start !== story.hook.split.start) probs.push('spotlight:"all" 的段落不是剖開那一拍');
  for (const c of cases) for (const s of c.tour) {
    stops += 1;
    const ev = evById(s.eventId);
    if (!ev) { probs.push(`${c.id}：巡查站的事件 ${s.eventId} 不存在`); continue; }
    if (s.kind === 'suspected') {
      if (!ev.suspected) probs.push(`${c.id}：${s.eventId} 沒有 suspected 欄位，不能當作「先懷疑」的一站`);
      else if (ev.suspectedFloor !== s.floor) probs.push(`${c.id}：${s.eventId} 的懷疑樓層是 ${ev.suspectedFloor}，不是 ${s.floor}`);
    } else if (!S.answerFloors(ev.floor).includes(s.floor === 'other' ? 'out' : s.floor)) probs.push(`${c.id}：${s.eventId} 的根因樓層是 ${ev.floor}，不是 ${s.floor}`);
  }
  add('L1-S8 honest-tour', probs.length === 0, probs.length ? probs.join('；') : `${stops} 站巡查都對應到 events.json 的 suspected 欄位或根因樓層；spotlight:"all" 全站只有剖開那 1 段`);
});

await guard('L1-S9 data-driven', () => {
  const files = readdirSync(join(ROOT, 'src')).filter((f) => f.endsWith('.js'));
  // 以數字 token 為界拆成片段，每個 ≥4 字的片段（含短句）都不得出現在程式碼裡（論點句是第一期就在底欄與面板的固定文字，不在此列）
  const strs = [...allCaseStrings(), ...story.hook.captions.map((c) => c.text || ''), story.ui.prompt, story.ui.hint].flatMap((t) => t.split(/{[^}]+}|[，。；：、？！（）→＝s]/)).map((t) => t.trim()).filter((t) => Array.from(t).length >= 4 && !THESIS_TPL.some((x) => x.includes(t)) && t !== '日誌記載'); // 第一期就有的固定文字（論點句、三級圖例名稱）不在此列
  const hits = [];
  for (const f of files) { const src = read(`src/${f}`); for (const s of strs) if (src.includes(s)) hits.push(`${f}:「${s.slice(0, 10)}」`); }
  add('L1-S9 data-driven', hits.length === 0, hits.length ? `場景或敘事程式碼內有寫死的案件文字：${hits.slice(0, 4).join('、')}` : `掃描 ${files.length} 個 src 檔，沒有任何案件、字幕或論點文字寫死在程式碼裡`);
});

// 資料檔的文字不得寫死阿拉伯數字（數字一律從資料計算並帶 tier）；story／cases 的所有字串都要掃，D 序號與樓層代號除外
await guard('L1-S23 story-bare-digits', () => {
  const probs = [];
  const strs = [];
  const walk = (o) => { if (typeof o === 'string') strs.push(o); else if (o && typeof o === 'object') Object.values(o).forEach(walk); };
  const walkText = (o) => { if (typeof o === 'string') strs.push(o); else if (Array.isArray(o)) o.forEach(walkText); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (!['id', 'eventId', 'quote'].includes(k)) walkText(v); };
  walkText(story); walkText(casesDoc); walkText(quotes);
  for (const t of strs) if (/\d/.test(t.replace(/\{[^}]+\}/g, '').replace(TOKENS, ''))) probs.push(`裸數字：${t.slice(0, 20)}`);
  add('L1-S23 story-bare-digits', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `story.json、cases.json、audit-quotes.json 共 ${strs.length} 個字串：除 {數字 token}、樓層代號、D 序號外沒有任何阿拉伯數字（論點與字幕的數字一律從資料計算）`);
});

// 資料表數字必須與 content-audit 核可的值一致（白名單；改資料表的值就會被抓到）
await guard('L1-S15 numbers-audit', () => {
  const AUDIT = {
    'speed.before': [400, 'hollow'], 'speed.after': [800, 'hollow'], 'dataset.ok': [56, 'solid'], 'case.misjudgePct': [90, 'hollow'],
    'records.optimize': [28, 'hollow'], 'sop.steps': [7, 'hollow'], 'cls.0': [2, 'solid'], 'cls.1': [3, 'solid'], 'cls.2': [4, 'solid'], 'cls.3': [6, 'solid'], 'cls.4': [7, 'solid'],
    'scope.dMin': [1, 'hollow'], 'scope.dMax': [30, 'hollow'],
  };
  const probs = [];
  for (const [k, [v, tier]] of Object.entries(AUDIT)) {
    const n = numbers[k];
    if (!n) { probs.push(`缺少 ${k}`); continue; }
    if (n.value !== v) probs.push(`${k}＝${n.value}，稽核核可值為 ${v}`);
    if (n.tier !== tier) probs.push(`${k} tier＝${n.tier}，應為 ${tier}`);
  }
  for (const k of Object.keys(numbers)) if (!AUDIT[k] && numbers[k].tier !== 'mock') probs.push(`${k} 不在稽核核可清單`);
  add('L1-S15 numbers-audit', probs.length === 0, probs.length ? probs.join('；') : `${Object.keys(AUDIT).length} 個資料表數字都與稽核核可值（400、800、56、90、28 等）及 tier 一致`);
});

// 猜錯的說明：只能是固定模板，或「日誌記載：」接核可清單（content-audit 逐字摘錄）裡的原文，文字必須逐字相同
await guard('L1-S16 whynot-source', () => {
  const APPROVED = { 'q-e08-root': '4c56285b11cec6063058aa942497ff121506db690ce8de19f26d55279969d02c', 'q-e14-root': '9396834bc89a90af845b7f474b9a01d3be4da4c10b3499325d348841d77f7efc' };
  const probs = [];
  let n = 0; let tpl = 0; let quoted = 0;
  if (story.ui.noRecord !== '日誌沒有這一層的異常紀錄') probs.push('固定模板必須是「日誌沒有這一層的異常紀錄」');
  if (story.ui.partial !== '部分對：殘餘誤判在這一層，見揭曉') probs.push('第三種模板必須是「部分對：殘餘誤判在這一層，見揭曉」');
  const e10p = cases.find((c) => c.eventId === 'E10');
  if (JSON.stringify(e10p.partialFloors) !== '["1F"]') probs.push('E10 的 partialFloors 應為 [1F]');
  if (story.ui.logPrefix !== '日誌記載：') probs.push('引用前綴必須是「日誌記載：」');
  for (const q of quotes) {
    const h = createHash('sha256').update(q.text).digest('hex');
    if (APPROVED[q.id] !== h) probs.push(`audit-quotes ${q.id} 的文字不在核可清單（必須與 content-audit 逐字相同）`);
    if (!evById(q.eventId)) probs.push(`audit-quotes ${q.id} 的事件 ${q.eventId} 不存在`);
  }
  if (quotes.length !== Object.keys(APPROVED).length) probs.push('audit-quotes 的筆數與核可清單不同');
  for (const c of cases) {
    for (const [f, v] of Object.entries(c.whyNot || {})) {
      n += 1;
      if (v === 'partial') { if (!(c.partialFloors || []).includes(f)) probs.push(`${c.id}.${f}：「部分對」模板只能用在 partialFloors`); tpl += 1; continue; }
      if ((c.partialFloors || []).includes(f)) { probs.push(`${c.id}.${f}：partialFloors 的樓層必須用「部分對」模板`); continue; }
      if (v === 'noRecord') { tpl += 1; continue; }
      const q = v && typeof v === 'object' ? quotes.find((x) => x.id === v.quote) : null;
      if (!q) { probs.push(`${c.id}.${f}：既不是固定模板也不是 audit-quotes 的引用`); continue; }
      if (q.eventId !== c.eventId && !c.tour.some((t) => t.eventId === q.eventId)) probs.push(`${c.id}.${f}：引用的 ${q.id} 與本案無關`);
      if (Object.keys(v).length !== 1) probs.push(`${c.id}.${f}：引用不得夾帶自己加的文字`);
      quoted += 1;
    }
  }
  const e10 = cases.find((c) => c.eventId === 'E10');
  if (e10.tour[0].floor !== 'B2' || e10.tour[1].floor !== '1F') probs.push('E10 的電梯應先停 B2，再到 1F');
  if (e10.resolvedLabel !== '✓ 補訓練資料重訓') probs.push('E10 揭曉應為「✓ 補訓練資料重訓」');
  if (JSON.stringify(e10.okFloors) !== '["B2"]') probs.push('E10 揭曉只有 B2 打 ✓');
  if (!e10.neutral || !/AI 模型沒換/.test(e10.neutral.B3 || '') || /✓/.test(e10.neutral.B3)) probs.push('E10 的 B3 應是中性標示「AI 模型沒換」（不打 ✓）');
  if (!e10.hunch || !/AI 模型/.test(e10.hunch)) probs.push('E10 案件內要有「直覺：AI 模型壞了？」那一拍');
  if (!e10.followUp || !/1F/.test(e10.followUp)) probs.push('E10 缺少「殘餘誤判 → 1F」另起一拍');
  if (story.guess.followDelay < 0.5) probs.push('另起一拍的延遲過短');
  for (const k of ['hint', 'hintStatic']) if (!story.ui[k].includes('數字鍵')) probs.push(`提示 ${k} 沒有說明數字鍵`);
  add('L1-S16 whynot-source', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `${n} 句猜錯說明：${tpl} 句固定模板、${quoted} 句為 audit-quotes 逐字引用（雜湊核可）；E10：直覺一拍、電梯 B2→1F、只有 B2 打 ✓、B3「AI 模型沒換」、另起一拍`);
});

// 用詞：ML 的「資料」一律寫「訓練資料」（或「資料集」），機構一律寫「送料機構」
await guard('L1-S19 terms', () => {
  const probs = [];
  const strs = [];
  const walk = (o) => { if (typeof o === 'string') strs.push(o); else if (o && typeof o === 'object') Object.values(o).forEach(walk); };
  walk(story); walk(casesDoc);
  // 所有會發佈的文字：事件資料的文字欄位、index.html 的可見文字與屬性、程式碼字串
  for (const e of events) for (const k of ['symptom', 'rootCause', 'fix', 'suspected']) if (e[k]) strs.push(e[k]);
  strs.push(read('index.html').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ''));
  for (const f of readdirSync(join(ROOT, 'src')).filter((x) => x.endsWith('.js') && x !== 'glyphs.js')) strs.push(...stringLiterals(read(`src/${f}`)));
  for (const t of strs) {
    if (t.replace(/訓練資料|資料集/g, '').includes('資料')) probs.push(`單獨的「資料」：${t.slice(0, 16)}`);
    if (/(?<!送料)機構/.test(t)) probs.push(`單獨的「機構」：${t.slice(0, 16)}`);
  }
  add('L1-S19 terms', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `掃描 ${strs.length} 個字串：沒有單獨的「資料」（一律訓練資料／資料集）或單獨的「機構」（一律送料機構）`);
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
  // 待機場景的檢查：關閉敘事層（?nostory），敘事層的狀態由 L1-S 系列檢查
  await guard('L1-14 hero-composition', () => withPage('?static&nostory', { width: 1280, height: 720 }, async (pg) => {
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


  // ============================================================
  // 第二期 b：敘事層（瀏覽器面）
  // ============================================================
  const webPlan = S.buildPlan({ story, cases, events, numbers }, false);
  const kioPlan = S.buildPlan({ story, cases, events, numbers }, true);
  const segOf = (plan, ri, kind, ci, si) => plan.rounds[ri].segs.find((s) => s.kind === kind && (ci === undefined || s.ci === ci) && (si === undefined || s.si === si));
  const absStart = (plan, ri, seg) => plan.rounds[ri].offset + seg.start;
  const bodyText = `document.body.innerText`;
  const speedAfterText = String(numbers['speed.after'].value) + (numbers['speed.after'].suffix || '');
  const speedBeforeText = String(numbers['speed.before'].value) + (numbers['speed.before'].suffix || '');

  // ---------- L1-S5 鉤子狀態（?static&t=） ----------
  await guard('L1-S5 hook-states', () => withPage('?static&t=0.5', { width: 1280, height: 720 }, async (pg) => {
    const probs = [];
    const at = async (t) => { await pg.eval(`__pf.seek(${t})`); return pg.eval(`({ n: __pf.narr(), sb: __pf.scoreboardLit(), text: ${bodyText}, labels: document.getElementById('labels').className })`); };
    const hasScore = (n) => n.litNums.some((k) => k.startsWith('score.') || k.startsWith('thesis.'));
    const a = await at(0.5);
    if (hasScore(a.n) || a.sb) probs.push('t=0.5 計分板不是暗的');
    if (a.n.meter.text !== speedBeforeText || a.n.meter.tier !== 'hollow') probs.push(`t=0.5 計速器應為空心 ${speedBeforeText}`);
    const f = await at(2.3);
    if (f.n.b3 !== 'flash' || !f.n.litFloors[3]) probs.push('t=2.3 B3 整層沒有亮起（flash）');
    const d = await at(2.9);
    if (d.n.b3 !== 'dimmed' || d.n.litFloors[3]) probs.push('t=2.9 B3 整層沒有變暗（dimmed）');
    for (const t of [2.3, 2.9, 1.2, 3.6, 4.9, 6.2]) { const x = await at(t); if (/[✗✘×]/.test(x.text)) probs.push(`t=${t} 畫面出現 ✗`); }
    const e = await at(5.0);
    if (hasScore(e.n) || e.sb) probs.push('t=5.0 計分板必須維持暗（鉤子期間）');
    const g = await at(7.0);
    if (hasScore(g.n) || g.sb) probs.push('t=7.0 論點 1 停留中，計分板仍應暗');
    const h = await at(story.hook.scoreboardLitAt + 0.1);
    if (!h.sb) probs.push('論點 1 停留結束後計分板沒有點亮');
    // B3 整層先亮再暗：以像素亮度證明（暗了至少 15%）
    const lumB3 = async (t) => { await pg.eval(`__pf.seek(${t})`); return pg.eval("(() => { const d = document.getElementById('c').getContext('2d').getImageData(44, 186, 436, 50).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return s; })()"); };
    const lumLit = await lumB3(2.3); const lumDim = await lumB3(2.9);
    if (!(lumDim <= lumLit * 0.85)) probs.push(`B3 整層亮度 2.3 秒 ${lumLit}、2.9 秒 ${lumDim}，變暗不足 15%`);
    const m = await at(5.6);
    if (m.n.meter.text !== speedAfterText || m.n.meter.tier !== 'hollow') probs.push(`t=5.6 計速器應為空心 ${speedAfterText}，實際 ${m.n.meter.text}／${m.n.meter.tier}`);
    add('L1-S5 hook-states', probs.length === 0, probs.length ? probs.join('；') : `t=0.5 計分板暗、計速器空心 ${speedBeforeText}；t=2.3 B3 flash；t=2.9 B3 dimmed；全程沒有 ✗；t=5.0／7.0 計分板仍暗；${story.hook.scoreboardLitAt} 秒後點亮；t=5.6 計速器空心 ${speedAfterText}`);
  }));

  // ---------- L1-S6 計速器白名單（每 15 分之 1 秒逐格抽樣）＋全站無 600 ----------
  await guard('L1-S6 meter-whitelist', () => withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
    const probs = [];
    const allowed = new Set([speedBeforeText, speedAfterText, '…', '']);
    const seen = new Set();
    let n = 0;
    for (let t = 0; t < story.hook.end; t += 1 / 15) {
      await pg.eval(`__pf.seek(${t})`);
      const r = await pg.eval(`({ m: __pf.narr().meter, body: ${bodyText} })`);
      n += 1;
      seen.add(r.m.text === '' ? '（空白）' : r.m.text);
      if (!allowed.has(r.m.text)) probs.push(`t=${t.toFixed(2)} 計速器出現 ${r.m.text}`);
      if (r.m.text && r.m.text !== '…' && r.m.tier !== 'hollow') probs.push(`t=${t.toFixed(2)} 計速器 tier 不是 hollow`);
      if (/600/.test(r.body)) probs.push(`t=${t.toFixed(2)} DOM 文字出現 600`);
    }
    add('L1-S6 meter-whitelist', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 4).join('；') : `鉤子 ${n} 個取樣點，計速器只出現 ${[...seen].join('、')}，tier 全程 hollow，DOM 無 600`);
  }));

  // ---------- L1-S10 聚光燈：每個取樣點全亮樓層 ≤1、全亮數字組 ≤1（例外：flag 的段落） ----------
  await guard('L1-S10 spotlight', () => withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
    const probs = [];
    let n = 0; let relaxed = 0;
    const plan = webPlan;
    for (let m = 0.1; m < plan.cycle; m += 0.25) {
      await pg.eval(`__pf.seek(${m})`);
      const r = await pg.eval('__pf.narr()');
      const st = await pg.eval('__pf.story()');
      n += 1;
      const hs = st.kind === 'hook' ? story.hook.spot.find((s) => st.at >= s.start && st.at < s.end) : null;
      const flagged = (hs && hs.spotlight) || st.kind === 'closing';
      if (flagged) { relaxed += 1; continue; }
      if (r.litFloorCount > 1) probs.push(`t=${m.toFixed(2)}（${st.kind}）全亮樓層 ${r.litFloorCount}`);
      if (r.litNums.length > 1) probs.push(`t=${m.toFixed(2)}（${st.kind}）全亮數字組 ${r.litNums.length}：${r.litNums.join('、')}`);
    }
    add('L1-S10 spotlight', probs.length === 0, probs.length ? probs.slice(0, 4).join('；') : `一輪 ${n} 個取樣點，全亮樓層 ≤1、全亮數字組 ≤1（${relaxed} 個點屬於 spotlight 旗標段落：剖開、計分板點亮、結尾）`);
  }));

  // ---------- L1-S11 猜樓層時序、輸入、kiosk 不可聚焦 ----------
  await guard('L1-S11 guess', async () => {
    const probs = [];
    const detail = [];
    const ci = cases.findIndex((c) => c.guess);
    const gseg = segOf(webPlan, 0, 'guess', ci);
    const g0 = absStart(webPlan, 0, gseg);
    await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
      const kindAt = async (t) => { await pg.eval(`__pf.seek(${t})`); return (await pg.eval('__pf.story()')).kind; };
      if ((await kindAt(g0 + 0.5)) !== 'guess') probs.push('猜題開始時不是 guess 階段');
      if ((await kindAt(g0 + 2.9)) !== 'guess') probs.push('2.9 秒時已經揭曉（應為 3.0±0.1）');
      if ((await kindAt(g0 + 3.1)) !== 'tour') probs.push('3.1 秒時還沒揭曉（應為 3.0±0.1）');
      detail.push('不點擊：3.0 秒自動揭曉');
      // 模擬點擊：同步揭曉，揭曉畫面在同一個 render 內就更新（<100ms）
      await pg.eval(`__pf.seek(${g0 + 1.0})`);
      const t0 = Date.now();
      const ok = await pg.eval(`(() => { const a = performance.now(); const r = __pf.guess('1F'); return { r, dt: performance.now() - a, kind: __pf.story().kind, card: __pf.texts().card }; })()`);
      const wall = Date.now() - t0;
      if (!ok.r || ok.kind !== 'tour') probs.push('點擊後沒有立刻揭曉');
      if (ok.dt > 100) probs.push(`點擊到揭曉 ${ok.dt.toFixed(0)}ms > 100ms`);
      if (!/✓/.test(ok.card)) probs.push('揭曉畫面沒有 ✓');
      const wv = (cases[ci].whyNot || {})['1F']; const wrongTxt = wv === 'partial' ? story.ui.partial : typeof wv === 'string' ? story.ui.noRecord : wv && story.ui.logPrefix + quotes.find((q) => q.id === wv.quote).text;
      if (cases[ci].eventId !== 'E21' && S.answerFloors(evById(cases[ci].eventId).floor).includes('1F') === false && wrongTxt && !ok.card.includes(wrongTxt)) probs.push('猜錯時沒有說明「為什麼不是這一層」');
      const again = await pg.eval(`__pf.guess('B2')`);
      if (again) probs.push('揭曉後再點擊仍被接受（連點）');
      detail.push(`點擊 ${ok.dt.toFixed(0)}ms 內揭曉（含牆上時間 ${wall}ms）`);
      // 鍵盤
      await pg.eval(`__pf.seek(${g0 + 1.0})`);
      await pg.eval(`dispatchEvent(new KeyboardEvent('keydown', { key: '2' }))`);
      if ((await pg.eval('__pf.story().kind')) !== 'tour') probs.push('鍵盤 2 沒有觸發猜題');
      await pg.eval(`__pf.seek(${g0 + 1.0})`);
      const nbtn = await pg.eval(`document.querySelectorAll('#card button.opt').length`);
      if (nbtn !== 5) probs.push(`猜題按鈕應為 5 顆，實際 ${nbtn}`);
    });
    // 最後一個猜題的後揭曉倒數條：猜題階段的倒數寬度隨時間遞減
    await withPage('?static&kiosk&t=0', { width: 1920, height: 1080 }, async (pg) => {
      const kg = kioPlan.rounds[0].segs.find((s) => s.kind === 'guess');
      await pg.eval(`__pf.seek(${kioPlan.rounds[0].offset + kg.start + 1.0})`);
      const r = await pg.eval(`({ focus: document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]').length, opts: document.querySelectorAll('#card .opt').length, kind: __pf.story().kind })`);
      if (r.kind !== 'guess') probs.push('kiosk 猜題取樣點不在 guess 階段');
      if (r.focus !== 0) probs.push(`kiosk 猜題畫面有 ${r.focus} 個可聚焦元素`);
      if (r.opts !== 5) probs.push('kiosk 沒有顯示 5 個提示選項');
      detail.push(`kiosk 猜題可聚焦元素 ${r.focus}`);
    });
    add('L1-S11 guess', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : detail.join('；'));
  });

  // ---------- L1-S12 卡片不溢出、字級、卡片編號、aria-live、暫停鍵 ----------
  await guard('L1-S12 cards-dom', async () => {
    const probs = [];
    const detail = [];
    const BOX = `(() => { const st = document.getElementById('stage').getBoundingClientRect(); const out = []; for (const sel of ['#card', '#cap']) { const n = document.querySelector(sel); if (!n || n.classList.contains('off')) continue; const b = n.getBoundingClientRect(); if (!n.textContent.trim()) continue; if (b.left < st.left - 0.5 || b.right > st.right + 0.5 || b.top < st.top - 0.5 || b.bottom > st.bottom + 0.5) out.push(sel + ':' + [b.left, b.top, b.right, b.bottom].map(Math.round).join(',')); } const capn = document.querySelector('#cap'); const cb = capn.getBoundingClientRect(); if (capn.textContent.trim()) for (const l of document.querySelectorAll('#labels .lbl')) { if (getComputedStyle(l).visibility === 'hidden') continue; const b = l.getBoundingClientRect(); if (Math.min(cb.right, b.right) - Math.max(cb.left, b.left) > 0.5 && Math.min(cb.bottom, b.bottom) - Math.max(cb.top, b.top) > 0.5) out.push('字幕×' + l.textContent); } const card = document.querySelector('#card'); return { out, fs: card.classList.contains('off') ? 0 : parseFloat(getComputedStyle(card.querySelector('.body, .prompt, .line') || card).fontSize), meta: (card.querySelector('.meta .ma') || {}).textContent || '', live: card.getAttribute('aria-live') }; })()`;
    for (const [q, w, h, minFs] of [['?static&kiosk', 1920, 1080, 32], ['?static', 1920, 1080, 14], ['?static', 1280, 720, 14], ['?static&kiosk', 1280, 720, 14]]) {
      const plan = q.includes('kiosk') ? kioPlan : webPlan;
      await withPage(`${q}&t=0`, { width: w, height: h }, async (pg) => {
        let nCards = 0;
        for (const r of plan.rounds.keys()) {
          for (const s of plan.rounds[r].segs.filter((x) => x.kind === 'card' || x.kind === 'guess' || (x.kind === 'tour' && cases[x.ci].guess) || x.kind === 'closing')) {
            await pg.eval(`__pf.seek(${plan.rounds[r].offset + s.start + 1.0})`);
            const m = await pg.eval(BOX);
            nCards += 1;
            if (m.out.length) probs.push(`${w}×${h}${q} ${s.kind}${s.ci ?? ''} 超出畫布：${m.out.join('、')}`);
            if (s.kind === 'card' && m.fs && m.fs < minFs) probs.push(`${w}×${h}${q} 卡片正文字級 ${m.fs}px < ${minFs}px`);
            if (s.kind === 'card' && m.live !== 'polite') probs.push('案件卡沒有 aria-live="polite"');
            if (s.kind === 'card') {
              const mm = m.meta.match(/(\d+)／(\d+)/);
              if (!mm || Number(mm[2]) !== cases.length) probs.push(`卡片編號「${m.meta}」的分母不等於案件數 ${cases.length}`);
            }
          }
        }
        detail.push(`${w}×${h}${q}：${nCards} 個畫面`);
      });
    }
    // 字幕字級：kiosk 必須是預設版的 1.5 倍以上
    const capFs = async (q) => { let v = 0; await withPage(`${q}&t=0.5`, { width: 1920, height: 1080 }, async (pg) => { v = await pg.eval("parseFloat(getComputedStyle(document.getElementById('cap')).fontSize)"); }); return v; };
    const fsBase = await capFs('?static'); const fsKiosk = await capFs('?static&kiosk');
    if (fsKiosk < fsBase * 1.5 - 0.01) probs.push(`kiosk 字幕字級 ${fsKiosk}px 未達預設 ${fsBase}px 的 1.5 倍`);
    detail.push(`字幕字級 預設 ${fsBase}px／kiosk ${fsKiosk}px`);
    // 字幕與案件卡都要能被螢幕閱讀器播報；案件卡的 live region 不用 hidden 切換
    await withPage('?static&t=0.5', { width: 1280, height: 720 }, async (pg) => {
      const r = await pg.eval("(() => { const c = document.getElementById('cap'); const k = document.getElementById('card'); return { role: c.getAttribute('role'), live: c.getAttribute('aria-live'), kh: k.hasAttribute('hidden'), kl: k.getAttribute('aria-live') }; })()");
      if (r.role !== 'status' || r.live !== 'polite') probs.push('字幕沒有 role=status／aria-live=polite');
      if (r.kh || r.kl !== 'polite') probs.push('案件卡的 live region 不可用 hidden 切換');
    });
    // 網頁版有暫停鍵，且可用鍵盤操作（button 預設可聚焦）
    await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
      const r = await pg.eval(`(() => { const b = document.querySelector('button[data-act="pause"]'); if (!b) return null; b.focus(); const e = __pf.engine; b.click(); const p1 = e.paused; b.click(); return { focused: document.activeElement === b, p1, p2: e.paused, tab: b.tabIndex }; })()`);
      if (!r || !r.focused || !r.p1 || r.p2) probs.push('暫停鍵缺失或無法操作');
    });
    add('L1-S12 cards-dom', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `${detail.join('；')}；皆在畫布內；kiosk 卡片正文 ≥32px；編號分母＝${cases.length}；aria-live=polite；暫停鍵可操作`);
  });

  // ---------- L1-S13 決定性：每段開頭的畫面截兩次雜湊相同，且只用調色盤 ----------
  await guard('L1-S13 story-deterministic', async () => {
    const probs = [];
    const allowed = new Set(PALETTE_HEX.map((h) => parseInt(h.slice(1), 16)));
    const keys = [];
    for (const s of webPlan.rounds[0].segs) {
      keys.push(s.start + 0.5);
      if (s.kind === 'hook') keys.push(1.2, 1.4, 1.6, 2.3, 4.7, 7.6);
    }
    const hashes = [];
    let bad = 0;
    for (let i = 0; i < 2; i += 1) {
      await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
        const hs = [];
        for (const t of keys) {
          await pg.eval(`__pf.seek(${t})`);
          const arr = await pg.eval(`Array.from(${GRAB})`);
          hs.push(createHash('sha256').update(Buffer.from(arr)).digest('hex'));
          if (i === 0) for (let k = 0; k < arr.length; k += 4) { const v = (arr[k] << 16) | (arr[k + 1] << 8) | arr[k + 2]; if (arr[k + 3] !== 255 || !allowed.has(v)) bad += 1; }
        }
        hashes.push(hs.join());
      });
    }
    if (hashes[0] !== hashes[1]) probs.push('同一時間點兩次渲染的畫面不一致');
    if (bad) probs.push(`${bad} 個像素不在調色盤`);
    add('L1-S13 story-deterministic', probs.length === 0, probs.length ? probs.join('；') : `${keys.length} 個關鍵時間點各渲染兩次，雜湊相同；全部像素屬於 ${PALETTE_HEX.length} 色調色盤`);
  });

  // ---------- L1-S14 手機 390×844：無水平捲軸、字級、點擊目標、點一下前進 ----------
  await guard('L1-S14 mobile-story', async () => {
    const probs = [];
    const detail = [];
    const ci = cases.findIndex((c) => c.guess);
    const g0 = absStart(webPlan, 0, segOf(webPlan, 0, 'guess', ci));
    const cardSeg = segOf(webPlan, 0, 'card', ci);
    for (const [name, t] of [['鉤子', 2.6], ['猜題', g0 + 1], ['卡片', absStart(webPlan, 0, cardSeg) + 1], ['結尾', absStart(webPlan, 0, segOf(webPlan, 0, 'closing')) + 1]]) {
      await withPage(`?static&t=${t}`, { width: 390, height: 844, mobile: true }, async (pg) => {
        const m = await pg.eval(`(() => {
          const vis = (n) => { for (let e = n; e && e !== document.body; e = e.parentElement) { if (getComputedStyle(e).display === 'none' || e.hidden) return false; } return true; };
          const small = [];
          document.body.querySelectorAll('*').forEach((n) => { if (!vis(n) || ![...n.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim())) return; const fs = parseFloat(getComputedStyle(n).fontSize); if (fs < 14) small.push(n.tagName + ':' + fs); });
          const tiny = [...document.querySelectorAll('#narr button')].filter(vis).map((b) => b.getBoundingClientRect()).filter((r) => r.width < 44 || r.height < 44).length;
          return { sw: document.documentElement.scrollWidth, iw: innerWidth, small, tiny, btns: [...document.querySelectorAll('#narr button')].filter(vis).length, compact: document.body.classList.contains('compact') };
        })()`);
        if (m.sw > m.iw) probs.push(`${name}：有水平捲軸`);
        if (m.small.length) probs.push(`${name}：字級不足 14px ${m.small.slice(0, 2).join('、')}`);
        if (m.tiny) probs.push(`${name}：${m.tiny} 個按鈕小於 44×44`);
        if (!m.compact) probs.push(`${name}：沒有走手機版面`);
        detail.push(`${name}（按鈕 ${m.btns}）`);
      });
    }
    // 點一下前進
    await withPage(`?static&t=${g0 + 1}`, { width: 390, height: 844, mobile: true }, async (pg) => {
      const before = await pg.eval('__pf.story().kind');
      await pg.eval(`document.querySelector('#narr #cap').click()`);
      const after = await pg.eval('__pf.story().kind');
      if (before === after) probs.push('手機版點一下沒有前進');
    });
    // 鉤子不劇透：手機版開頭（鉤子期間）畫面上不得出現論點 2 與計分板文字
    for (const t of [0.5, 2.6, 5.0, 7.0]) {
      await withPage(`?static&t=${t}`, { width: 390, height: 844, mobile: true }, async (pg) => {
        const txt = await pg.eval('document.body.innerText');
        for (const w of ['靠修補訓練資料重訓', '根因計分板', '件異常', 'B2+B3', '計分板']) if (txt.includes(w)) probs.push(`手機 t=${t} 出現「${w}」（鉤子期間不可劇透）`);
      });
    }
    add('L1-S14 mobile-story', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `390×844：${detail.join('、')} 皆無水平捲軸、字級 ≥14px、按鈕 ≥44×44；點一下前進`);
  });


  // ---------- L1-S17 僅靠按鈕走完整個敘事（?static／減少動態）；鉤子逐句可進；猜題鍵盤與修飾鍵 ----------
  await guard('L1-S17 step-through', async () => {
    const probs = [];
    for (const q of ['?static&t=0', '?static&kiosk&t=0']) {
      if (q.includes('kiosk')) continue; // kiosk 沒有任何可操作元件
      await withPage(q, { width: 1280, height: 720 }, async (pg) => {
        const seenCap = new Set(); const seenKinds = new Set(); const seenTitles = new Set();
        for (let i = 0; i < 80; i += 1) {
          const r = await pg.eval("(() => { const b = document.querySelector('button[data-act=\"step\"]'); if (!b) return null; const st = __pf.story(); const tx = __pf.texts(); return { kind: st.kind, cap: tx.caption, card: tx.card, cyc: st.cycleIndex }; })()");
          if (!r) { probs.push('沒有「下一步」按鈕'); break; }
          if (r.cyc > 0) break;
          seenKinds.add(r.kind); if (r.kind === 'hook') seenCap.add(r.cap);
          for (const c of cases) if (r.kind === 'card' && r.card.includes(S.plain(c.title, numbers, extraFor(1)))) seenTitles.add(c.id);
          await pg.eval("document.querySelector('button[data-act=\"step\"]').click()");
        }
        if (seenCap.size < story.hook.captions.length) probs.push(`鉤子只能走到 ${seenCap.size}/${story.hook.captions.length} 句字幕（不可凍住）`);
        if (seenTitles.size !== cases.length) probs.push(`只用「下一步」只看得到 ${seenTitles.size}/${cases.length} 張案件卡本文`);
        for (const k of ['hook', 'guess', 'tour', 'card', 'closing']) if (!seenKinds.has(k)) probs.push(`走不到 ${k} 段`);
      });
    }
    // 猜題：焦點落在第一個選項；Ctrl／Meta／Alt 加數字不當作作答
    await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
      const ci = cases.findIndex((c) => c.guess);
      const g0 = absStart(webPlan, 0, segOf(webPlan, 0, 'guess', ci));
      await pg.eval(`__pf.seek(${g0 + 1})`);
      const f = await pg.eval("(() => { const a = document.activeElement; return { opt: a && a.classList.contains('opt'), key: a && a.dataset.key }; })()");
      if (!f.opt || f.key !== '1') probs.push('猜題出現時焦點沒有落在第一個選項');
      for (const m of ['ctrlKey', 'metaKey', 'altKey']) {
        await pg.eval(`dispatchEvent(new KeyboardEvent('keydown', { key: '3', ${m}: true }))`);
        if ((await pg.eval('__pf.story().kind')) !== 'guess') probs.push(`${m} 加數字被當成作答`);
      }
      const hint = await pg.eval("document.querySelector('#card .hint').textContent");
      if (!/按/.test(hint) || /自動/.test(hint) && /static/.test('')) probs.push('提示沒有說明鍵盤操作');
    });
    add('L1-S17 step-through', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : '靜態模式只用「下一步」可走完鉤子逐句字幕與全部 5 張案件卡；猜題焦點在第一個選項，修飾鍵不當作作答');
  });


  // ---------- L1-S20 計分板可見性：獨立量測第一次可見的時間，必須等於「論點 1 字幕結束」 ----------
  // 鉤子＝0 秒到論點 1 停留結束；計分板整段鉤子保持暗，在論點 1 結束那一刻（鉤子最後一拍）才點亮。
  // 這裡不讀 scoreboardLitAt：只用 DOM 可見性與畫布像素逐幀量測，再和字幕結束時間比對（誤差 ≤1 幀）。
  await guard('L1-S20 scoreboard-hidden', async () => {
    const probs = [];
    const FRAME = 1 / 12;
    const thesisCap = story.hook.captions.find((c) => c.thesis === 0);
    if (!thesisCap) { add('L1-S20 scoreboard-hidden', false, '鉤子沒有論點 1 字幕'); return; }
    const PIX = "(() => { const L = __pf.layout().scoreboard; const d = document.getElementById('c').getContext('2d').getImageData(L.x, L.y, L.w, L.h).data; let o = 0; for (let i = 0; i < d.length; i += 4) if (d[i] !== 11 || d[i + 1] !== 11 || d[i + 2] !== 18) o += 1; return o; })()";
    const PROBE = "(() => { const labs = [...document.querySelectorAll('#labels .g-sb')]; return { vis: labs.filter((l) => getComputedStyle(l).visibility !== 'hidden' && getComputedStyle(l).display !== 'none').length, total: labs.length, aria: document.getElementById('labels').getAttribute('aria-hidden') }; })()";
    let first = null; let n = 0;
    await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
      for (let k = 0; k * FRAME < story.hook.end - 1e-6; k += 1) {
        const t = k * FRAME + 1e-6;
        await pg.eval(`__pf.seek(${t})`);
        const r = await pg.eval(PROBE);
        const other = await pg.eval(PIX);
        n += 1;
        if (r.total === 0) { probs.push('找不到計分板標籤（檢查失效）'); break; }
        if (r.aria !== 'true') probs.push('標籤層不在無障礙樹外');
        const visible = r.vis > 0 || other > 0;
        if (visible && first === null) first = { t, labels: r.vis > 0, pixels: other > 0 };
        if (first !== null && !(r.vis > 0 && other > 0)) probs.push(`t=${t.toFixed(2)} 計分板點亮後文字與畫布沒有同時可見`);
      }
    });
    if (first === null) probs.push('鉤子期間計分板從未點亮');
    else {
      if (Math.abs(first.t - thesisCap.end) > FRAME + 1e-6) probs.push(`計分板第一次可見在 ${first.t.toFixed(2)} 秒，論點 1 字幕結束在 ${thesisCap.end} 秒（差超過 1 幀）`);
      if (first.labels !== first.pixels) probs.push('第一次可見時，文字標籤與畫布像素不是同一幀出現');
    }
    for (const t of [0.5, 2.6, 5.0, 7.0]) {
      await withPage(`?static&t=${t}`, { width: 390, height: 844, mobile: true }, async (pg) => {
        const r = await pg.eval("(() => ({ gated: [...document.querySelectorAll('#panel .story-gated')].filter((n) => getComputedStyle(n).display !== 'none').length, total: document.querySelectorAll('#panel .story-gated').length, board: [...document.querySelectorAll('#panel .board, #panel .board *')].filter((n) => n.getClientRects().length).length }))()");
        const px = await pg.eval(PIX);
        if (!r.total) probs.push('手機面板找不到計分板區塊（檢查失效）');
        if (r.gated || r.board) probs.push(`手機 t=${t} 計分板區塊可見（${r.gated}／${r.board}）`);
        if (px) probs.push(`手機 t=${t} 畫布上的計分板有 ${px} 個非墨色像素`);
      });
    }
    add('L1-S20 scoreboard-hidden', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `逐幀（${n} 幀）獨立量測：計分板第一次可見在 ${first.t.toFixed(2)} 秒，等於論點 1 字幕結束 ${thesisCap.end} 秒（≤1 幀）；之前文字標籤全 hidden、畫布區全為墨色、標籤層 aria-hidden；手機面板與畫布同樣不可見`);
  });

  // ---------- L1-S21 E10 的敘事：直覺一拍、揭曉只有 B2 打 ✓、另起一拍；數字鍵對應 ----------
  await guard('L1-S21 e10-and-keys', async () => {
    const probs = [];
    const ci = cases.findIndex((c) => c.eventId === 'E10');
    const hs = segOf(webPlan, 0, 'hunch', ci);
    const ts = segOf(webPlan, 0, 'tour', ci, 0);
    const gs = segOf(webPlan, 0, 'guess', ci);
    if (!hs) { add('L1-S21 e10-and-keys', false, 'E10 沒有直覺那一拍'); return; }
    await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
      const b3At = async (t) => { await pg.eval(`__pf.seek(${t})`); return pg.eval('__pf.narr()'); };
      const a = await b3At(absStart(webPlan, 0, hs) + 0.3);
      if (a.b3 !== 'flash' || !a.litFloors[3]) probs.push('直覺那一拍：B3 沒有先亮');
      const b = await b3At(absStart(webPlan, 0, hs) + 1.0);
      if (b.b3 !== 'dimmed' || b.litFloors[3]) probs.push('直覺那一拍：B3 沒有變暗');
      const cap = (await pg.eval('__pf.texts().caption'));
      if (!/AI 模型壞了/.test(cap)) probs.push(`直覺那一拍字幕不對：${cap}`);
      // 揭曉：只有 B2 是 ✓（ok），B3 是中性標示
      await pg.eval(`__pf.seek(${absStart(webPlan, 0, ts) + 1.0})`);
      const r = await pg.eval("(() => ({ ok: [...document.querySelectorAll('#card .opt.ok')].map((b) => b.dataset.floor), neutral: [...document.querySelectorAll('#card .opt.neutral')].map((b) => b.dataset.floor + ':' + b.textContent), follow: [...document.querySelectorAll('#card [data-follow]')].map((n) => getComputedStyle(n).visibility), label: document.querySelector('#card .line b').textContent }))()");
      if (r.ok.join() !== 'B2') probs.push(`揭曉打 ✓ 的樓層應只有 B2，實際 ${r.ok.join('、')}`);
      if (!r.neutral.some((x) => x.startsWith('B3') && x.includes('AI 模型沒換'))) probs.push('B3 沒有中性標示「AI 模型沒換」');
      if (r.label !== '✓ 補訓練資料重訓') probs.push(`揭曉文字不對：${r.label}`);
      if (r.follow[0] !== 'visible') probs.push('揭曉 1.0 秒後「殘餘誤判 → 1F」沒有出現');
      await pg.eval(`__pf.seek(${absStart(webPlan, 0, ts) + 0.2})`);
      const early = await pg.eval("[...document.querySelectorAll('#card [data-follow]')].map((n) => getComputedStyle(n).visibility)");
      if (early[0] !== 'hidden') probs.push('「殘餘誤判 → 1F」不是另起一拍（揭曉一開始就出現）');
      // 數字鍵：按鈕上顯示 1 到 5，且按下去選到對應的樓層
      const want = ['1F', 'B1', 'B2', 'B3', 'out'];
      await pg.eval(`__pf.seek(${absStart(webPlan, 0, gs) + 1})`);
      const btns = await pg.eval("[...document.querySelectorAll('#card button.opt')].map((b) => [b.dataset.floor, b.dataset.key, getComputedStyle(b, '::before').content])");
      btns.forEach(([f, k, content], i) => { if (f !== want[i] || k !== String(i + 1) || !content.includes(k)) probs.push(`第 ${i + 1} 顆按鈕對應錯誤或沒有顯示數字（${f}／${k}／${content}）`); });
    });
    for (let k = 1; k <= 5; k += 1) {
      await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
        await pg.eval(`__pf.seek(${absStart(webPlan, 0, gs) + 1})`);
        await pg.eval(`dispatchEvent(new KeyboardEvent('keydown', { key: '${k}' }))`);
        const got = await pg.eval('__pf.director().picked()');
        if (got !== ['1F', 'B1', 'B2', 'B3', 'out'][k - 1]) probs.push(`數字鍵 ${k} 選到 ${got}`);
      });
    }
    add('L1-S21 e10-and-keys', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : 'E10：直覺那一拍 B3 先亮後暗；揭曉只有 B2 打 ✓、B3 中性「AI 模型沒換」；「殘餘誤判 → 1F」另起一拍；按鈕顯示 1–5 且數字鍵對應正確');
  });


  // ---------- L1-S22 live region 在任何狀態都不是 visibility:hidden／display:none；whyNot 的渲染結果逐字驗證 ----------
  await guard('L1-S22 live-and-whynot', async () => {
    const probs = [];
    const LIVE = "(() => { const out = []; for (const id of ['card', 'cap']) { const n = document.getElementById(id); const c = getComputedStyle(n); if (c.visibility === 'hidden' || c.display === 'none') out.push(id + ':' + c.visibility + '/' + c.display); if (n.hasAttribute('hidden')) out.push(id + ':hidden attr'); } return out; })()";
    let samples = 0;
    for (const [w, h, mobile] of [[1280, 720, false], [390, 844, true]]) {
      await withPage('?static&t=0', { width: w, height: h, mobile }, async (pg) => {
        for (const r of webPlan.rounds) for (const sg of r.segs) {
          for (const dt of [0.3, Math.min(1.5, (sg.end - sg.start) * 0.8)]) {
            await pg.eval(`__pf.seek(${r.offset + sg.start + dt})`);
            const bad = await pg.eval(LIVE);
            samples += 1;
            if (bad.length) probs.push(`${w}×${h} ${sg.kind} 的 live region 被隱藏：${bad.join('、')}`);
          }
        }
      });
    }
    // 猜錯說明：對每個案件、每個樓層下 guess，渲染後的 .why 必須逐字等於模板或「日誌記載：」＋核可引文
    let whys = 0;
    for (const [ci, c] of cases.entries()) {
      if (!c.guess) continue;
      const ev = evById(c.eventId);
      const answers = S.answerFloors(ev.floor);
      const gs = segOf(webPlan, 0, 'guess', ci);
      for (const f of ['1F', 'B1', 'B2', 'B3', 'out']) {
        if (answers.includes(f)) continue;
        const v = (c.whyNot || {})[f];
        let want = null;
        if (v === 'partial') want = story.ui.partial;
        else if (v === 'noRecord') want = story.ui.noRecord;
        else if (v && v.quote) want = story.ui.logPrefix + quotes.find((q) => q.id === v.quote).text;
        await withPage('?static&t=0', { width: 1280, height: 720 }, async (pg) => {
          await pg.eval(`__pf.seek(${absStart(webPlan, 0, gs) + 1})`);
          await pg.eval(`__pf.guess('${f}')`);
          const got = await pg.eval("(() => { const n = document.querySelector('#card .why'); return n ? n.textContent : null; })()");
          whys += 1;
          if (got !== want) probs.push(`${c.id} 猜 ${f}：畫面上的說明「${got}」不等於模板或核可引文「${want}」`);
        });
      }
    }
    add('L1-S22 live-and-whynot', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `${samples} 個取樣（桌面與手機、每一段）：#card 與 #cap 的 live region 都不是 visibility:hidden／display:none；${whys} 種猜錯情境，渲染後的說明逐字等於模板或核可引文`);
  });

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
