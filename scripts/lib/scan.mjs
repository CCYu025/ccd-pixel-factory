// 去識別化掃描：敏感字串只以雜湊存在 scripts/sensitive.sha256，以 n-gram 滑動視窗比對。
// 掃描前先還原常見的繞過手法（零寬字元、\u 跳脫、HTML 實體、全形字），並掃檔名與所有非二進位檔。
// 格式規則一律用泛化描述，不寫出任何真實編號、料號或日期。
import { hash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', shy: '' };

/** 還原：\uXXXX、\u{…}、&#…;、&#x…;、具名實體；再 NFKC、去除格式字元（零寬、軟連字號等）。 */
export function decode(s) {
  let t = s;
  for (let i = 0; i < 2; i += 1) {
    t = t
      .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (m, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
      .replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENTITIES ? ENTITIES[n.toLowerCase()] : m));
  }
  return t.normalize('NFKC').replace(/[\p{Cf}­]/gu, '');
}

export const norm = (s) => decode(s).toLowerCase().replace(/\s+/g, '');
export const hashTerm = (s) => hash('sha256', norm(s));

/** 檔案格式：每行「類別 長度 雜湊」，# 開頭為註解。類別 path＝個人路徑類，content＝內容類。 */
export function parseHashFile(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const [cls, len, hash] = t.split(/\s+/);
    out.push({ cls, len: Number(len), hash });
  }
  return out;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'screenshots']);
const SKIP_FILES = new Set(['verify-result.json', 'scripts/sensitive.sha256']);
const BINARY_EXT = new Set(['.woff2', '.woff', '.ttf', '.otf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz', '.mp4', '.webm']);

export function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const rel = relative(root, full).split(sep).join('/');
      if (name === '.git') continue; // worktree 的 .git 是檔案（含本機路徑），本來就不會被提交
      const st = statSync(full);
      if (st.isDirectory()) { if (!SKIP_DIRS.has(name)) walk(full); continue; }
      if (SKIP_FILES.has(rel)) continue;
      out.push({ full, rel, binary: BINARY_EXT.has(name.slice(name.lastIndexOf('.')).toLowerCase()) });
    }
  };
  walk(root);
  return out;
}

const MONTHS = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
// 格式規則（泛化，不含任何真實值）
const FORMAT_RULES = [
  ['part-number', /\b[A-Z]{2,3}[\s-]?\d{2,}[A-Z0-9]{3,}\b/],
  ['part-number-mixed', /\b[A-Z]{2}\d{3}[A-Z]\d{2}[A-Z]?\b/],
  ['size-spec', /\b\d\.\d\s*[x×]\s*\d\.\d\b/i],
  ['date-slash', /\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\b/],
  ['date-dot', /\b(?:0[1-9]|1[0-2])\.(?:0[1-9]|[12]\d|3[01])\b/],
  ['date-iso', /\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/],
  ['date-zh', /\d{1,2}\s*[月年]/],
  // 國字數字的月與日（日至少兩個國字，避免誤傷「一日」這類一般說法）
  ['date-zh-numeral-month', /[一二三四五六七八九十〇零廿卅]{1,3}\s*月/],
  ['date-zh-numeral-day', /[一二三四五六七八九十〇零廿卅]{2,3}\s*[日號号](?![誌志期])/],
  // 日在前、月在後的斜線日期
  ['date-slash-dm', /\b(?:0?[1-9]|[12]\d|3[01])\/(?:0?[1-9]|1[0-2])\b/],
  // 個人 email（noreply 位址在比對前先移除，見 scanText）
  ['email', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/],
  ['date-en', new RegExp(`\\b${MONTHS}\\s*\\d{1,2}\\b`, 'i')],
  ['ip', /\b\d{1,3}(?:\.\d{1,3}){3}\b/],
  ['hostname', /\b[\w-]+\.(?:local|lan|internal|corp|intranet)\b/i],
  ['unc-path', /\\\\[\w.-]+\\[\w$]/],
  ['drive-path', /\b[A-Za-z]:[\\/]/],
  ['user-path', /(?:^|[\s"'(=:])\/(?:users|home)\/[\w.-]+/i],
  ['machine-zh', /(?:\d|[一二三四五六七八九十〇零兩])\s*(?:號|号)\s*(?:機|机)/],
  ['machine-label-zh', /(?:機台|机台|機號)\s*[#＃]?\s*(?:\d|[一二三四五六七八九十〇零兩])/],
  ['machine-en', /\b(?:machine|mach)\s*[#.]?\s*\d\b/i],
  ['machine-no-en', /\bno\.?\s*\d\s*(?:機|机|machine)/i],
];

const NOREPLY = /[\w.+-]*noreply[\w.+-]*@[\w-]+(?:\.[\w-]+)+/gi;
const stripWs = (t) => t.toLowerCase().replace(/\s+/g, '');
const stripWsUnderscore = (t) => t.toLowerCase().replace(/[\s_]+/g, '');
const stripSeparators = (t) => stripWsUnderscore(t).replace(/[\p{Pd}.·・\/\\]+/gu, '');

function indexEntries(entries) {
  const byLen = new Map();
  for (const e of entries) {
    if (!byLen.has(e.len)) byLen.set(e.len, new Map());
    byLen.get(e.len).set(e.hash, e.cls);
  }
  return byLen;
}

// 滑動視窗比對雜湊
function windowHits(rel, str, byLen, tag, digests) {
  const hits = [];
  // BMP 文字可直接切片。補充平面的字元仍以 Unicode 碼點計算位置和長度。
  const cps = /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(str) ? Array.from(str) : null;
  const length = cps?.length ?? str.length;
  for (const [len, hashes] of byLen) {
    for (let i = 0; i + len <= length; i += 1) {
      const fragment = cps ? cps.slice(i, i + len).join('') : str.slice(i, i + len);
      let h = digests.get(fragment);
      if (h === undefined) {
        h = hash('sha256', fragment);
        if (digests.size >= 65536) digests.clear();
        digests.set(fragment, h);
      }
      if (hashes.has(h)) hits.push({ file: rel, kind: `${tag}hash:${hashes.get(h)}`, at: i });
    }
  }
  return hits;
}

const PRINTABLE = /[\x20-\x7e　-鿿＀-￯]/g;
const printableRatio = (t) => (t.length ? (t.match(PRINTABLE) || []).length / t.length : 0);

/** 找出疑似 base64（含網址安全版）的片段，四種對齊方式各解一次，回傳解出的字串。 */
export function base64Decodes(text) {
  const out = [];
  for (const m of text.matchAll(/[A-Za-z0-9+/_-]{8,}={0,2}/g)) {
    const tok = m[0].replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    for (let k = 0; k < 4 && tok.length - k >= 8; k += 1) {
      const d = Buffer.from(tok.slice(k), 'base64').toString('utf8');
      if (printableRatio(d) >= 0.6) out.push(d);
    }
  }
  return out;
}

export function scanText(rel, rawText, entries, digests = new Map()) {
  const hits = [];
  const text = decode(rawText).replace(/127\.0\.0\.1|0\.0\.0\.0/g, '');
  const byLen = indexEntries(entries);
  // 直接比對（保留底線，供本來就含底線的詞）＋去除底線再比對（名稱中間夾底線）
  const direct = stripWs(text);
  const withoutUnderscores = stripWsUnderscore(text);
  const directHits = windowHits(rel, direct, byLen, '', digests);
  hits.push(...directHits);
  const underscoreHits = direct === withoutUnderscores
    ? directHits.map((hit) => ({ ...hit, kind: 'underscore:' + hit.kind }))
    : windowHits(rel, withoutUnderscores, byLen, 'underscore:', digests);
  hits.push(...underscoreHits);
  const compact = stripSeparators(text);
  if (compact !== withoutUnderscores) {
    hits.push(...windowHits(rel, compact, byLen, "separator:", digests));
  }
  // base64 編碼的名稱：解碼後同樣比對雜湊與格式規則
  for (const d of base64Decodes(text)) {
    const dec = decode(d);
    const base64Text = stripWsUnderscore(dec);
    hits.push(...windowHits(rel, base64Text, byLen, 'base64:', digests));
    const compactDecoded = stripSeparators(dec);
    if (compactDecoded !== base64Text) hits.push(...windowHits(rel, compactDecoded, byLen, 'base64:separator:', digests));
    if (printableRatio(dec) >= 0.9 && dec.length >= 8) {
      for (const [name, re] of FORMAT_RULES) if (re.test(dec)) hits.push({ file: rel, kind: `base64:format:${name}` });
    }
  }
  const forFormat = text.replace(NOREPLY, '');
  for (const [name, re] of FORMAT_RULES) if (re.test(forFormat)) hits.push({ file: rel, kind: `format:${name}` });
  return hits;
}

// 專有名詞（人名、公司、供應商、料號…）只存在這台電腦的 repo 外檔案，明文一行一個。
// 路徑用程式組出，不在 repo 內留下實際路徑字串。
export function localTermsPath() {
  return join(homedir(), ['.ccd', 'pixel', 'factory'].join('-'), ['sensitive', 'local', 'txt'].join('.'));
}

export function loadLocalTerms() {
  const p = localTermsPath();
  if (!existsSync(p)) return null;
  return readFileSync(p, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

export const entriesFromTerms = (terms) => terms.map((t) => ({ cls: 'local', len: Array.from(norm(t)).length, hash: hashTerm(t) }));

export function scanRepo(root, hashFileText, extraEntries = []) {
  const entries = [...parseHashFile(hashFileText), ...extraEntries];
  const files = listFiles(root);
  const hits = [];
  const digests = new Map();
  for (const f of files) {
    hits.push(...scanText(`${f.rel}（檔名）`, f.rel, entries, digests));
    if (f.binary) continue;
    const buf = readFileSync(f.full);
    if (buf.includes(0)) continue; // 含 NUL 視為二進位
    hits.push(...scanText(f.rel, buf.toString('utf8'), entries, digests));
  }
  return { hits, files: files.length, terms: entries.length };
}
