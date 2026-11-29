// 去識別化掃描：敏感字串只以雜湊存在 scripts/sensitive.sha256，以 n-gram 滑動視窗比對。
// 掃描前先還原常見的繞過手法（零寬字元、\u 跳脫、HTML 實體、全形字），並掃檔名與所有非二進位檔。
// 格式規則一律用泛化描述，不寫出任何真實編號、料號或日期。
import { createHash } from 'node:crypto';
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
export const hashTerm = (s) => createHash('sha256').update(norm(s), 'utf8').digest('hex');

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

export function scanText(rel, rawText, entries) {
  const hits = [];
  const text = decode(rawText).replace(/127\.0\.0\.1|0\.0\.0\.0/g, '');
  const cps = Array.from(text.toLowerCase().replace(/\s+/g, ''));
  const byLen = new Map();
  for (const e of entries) {
    if (!byLen.has(e.len)) byLen.set(e.len, new Map());
    byLen.get(e.len).set(e.hash, e.cls);
  }
  for (const [len, hashes] of byLen) {
    for (let i = 0; i + len <= cps.length; i += 1) {
      const h = createHash('sha256').update(cps.slice(i, i + len).join(''), 'utf8').digest('hex');
      if (hashes.has(h)) hits.push({ file: rel, kind: `hash:${hashes.get(h)}`, at: i });
    }
  }
  for (const [name, re] of FORMAT_RULES) if (re.test(text)) hits.push({ file: rel, kind: `format:${name}` });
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
  for (const f of files) {
    hits.push(...scanText(`${f.rel}（檔名）`, f.rel, entries));
    if (f.binary) continue;
    const buf = readFileSync(f.full);
    if (buf.includes(0)) continue; // 含 NUL 視為二進位
    hits.push(...scanText(f.rel, buf.toString('utf8'), entries));
  }
  return { hits, files: files.length, terms: entries.length };
}
