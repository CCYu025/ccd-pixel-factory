// 一個指令重建 D4-b 固定背景的全部輸出：node tools/art/build-bg.mjs
// 讀 art/raw/plate/plate-b.png（本機素材，不進 repo），輸出：
//   src/palette-d4.js   主視覺調色盤（背景色、保留色、角色表）
//   src/art/bg-plate.js 背景索引資料（960×540，只含背景色索引）
//   src/art/bg-light.js 照明區域遮罩、變暗對照表與 applyLighting
//   art/manifest.json   出處與雜湊（不含絕對路徑與日期）
//   art/raw/plate/palette-swatch.png 色票與縮圖比較（不進 repo）
// 零依賴、決定性：連跑兩次輸出的位元組完全相同。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STEEL } from '../../src/art/steel.js';
import { LAYOUT } from '../../src/art/bg-layout.js';
import { encodePacked, encodeRle, sha256 } from './encode.mjs';
import { ALARM_MIN_HUE_DIFF, BG_MAX, PINK_BAND, RESERVED_DEF, RESERVED_MIN_DIST, WEIGHT_EXP, buildPalette, quantize } from './extract-palette.mjs';
import { chroma, dist, hexToLab, hexToRgb, hue, hueDiff } from './oklab.mjs';
import { OUT_H, OUT_W, loadPlate } from './plate.mjs';
import { decodePng, encodePng } from './png.mjs';
import { ZONE_DEFS, buildDimTables, buildMask } from './zones.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RLE_LIMIT = 400 * 1024; // RLE 字串超過這個長度就改用 deflate＋字母表編碼
const W = OUT_W; const H = OUT_H;

// 輸出先全部算好放進 pending，最後才一起寫檔；中途任何一步失敗都不會改到任何檔案
const pending = new Map();
const out = (rel, text) => { pending.set(rel, text); return sha256(text.replace(/\r\n/g, '\n')); };
const arr = (list) => `[${list.join(', ')}]`;

// ---------- 0. 參數與原圖驗證（任何一步失敗都不寫任何檔案） ----------
process.on('uncaughtException', (e) => { console.error(`錯誤：${e.message}\n（沒有修改任何檔案）`); process.exit(1); });
const args = process.argv.slice(2);
const NEW_SOURCE = args.includes('--new-source');
const srcArg = args.indexOf('--source');
const RAW = srcArg >= 0 ? resolve(args[srcArg + 1] || '') : join(ROOT, 'art', 'raw', 'plate', 'plate-b.png');
const PROMPT = join(dirname(RAW), 'prompt.txt');
if (!existsSync(RAW)) throw new Error(`找不到原圖 ${srcArg >= 0 ? RAW : 'art/raw/plate/plate-b.png'}。原圖是本機素材，不進 repo，請放回該位置後再建置`);
const rawBuf = readFileSync(RAW);
if (!existsSync(PROMPT)) throw new Error('找不到同資料夾的 prompt.txt（提示詞），manifest 需要它的雜湊');
const prevManifest = existsSync(join(ROOT, 'art', 'manifest.json')) ? JSON.parse(readFileSync(join(ROOT, 'art', 'manifest.json'), 'utf8')) : null;
const rawHash = sha256(rawBuf);
if (prevManifest && !NEW_SOURCE && prevManifest.source.sha256 !== rawHash) {
  throw new Error(`原圖的 sha256 與 art/manifest.json 記錄的不同（記錄 ${prevManifest.source.sha256.slice(0, 12)}…，實際 ${rawHash.slice(0, 12)}…）。這不是已定案的空景版。若確定要換新原圖，請加 --new-source 旗標`);
}
if (prevManifest && !NEW_SOURCE && prevManifest.source.promptSha256 !== sha256(readFileSync(PROMPT))) {
  throw new Error('提示詞的 sha256 與 art/manifest.json 記錄的不同。若確定要換提示詞，請加 --new-source 旗標');
}
const probe = decodePng(rawBuf);
if (probe.width < OUT_W || probe.height < OUT_H) throw new Error(`原圖尺寸 ${probe.width}×${probe.height} 小於 ${OUT_W}×${OUT_H}`);
if (Math.abs(probe.width / probe.height - 16 / 9) > 0.02) throw new Error(`原圖尺寸 ${probe.width}×${probe.height} 不是 16:9（容許誤差 2%）`);
if (prevManifest && !NEW_SOURCE && (prevManifest.source.width !== probe.width || prevManifest.source.height !== probe.height)) throw new Error(`原圖尺寸 ${probe.width}×${probe.height} 與 manifest 記錄的 ${prevManifest.source.width}×${prevManifest.source.height} 不同`);

// ---------- 1–2. 讀取、裁切、縮小 ----------
const plate = loadPlate(RAW);
console.log(`原圖 ${plate.srcW}×${plate.srcH}，裁切 ${plate.box.w}×${plate.box.h}（左上 ${plate.box.x},${plate.box.y}），面積平均縮到 ${W}×${H}`);

// ---------- 3. 調色盤 ----------
const { bg, pinGroups, uc } = buildPalette(plate.rgb, LAYOUT);
const bgLab = bg.map(hexToLab);
const PALETTE = [...bg, ...RESERVED_DEF.map((r) => r.hex), ...STEEL];
if (PALETTE.length > 76) throw new Error(`調色盤 ${PALETTE.length} 色，超過 76`);

// 規則檢查（建置期，verify 會再獨立檢查一次）
const resLab = RESERVED_DEF.map((r) => hexToLab(r.hex));
let minDist = Infinity; let minPair = '';
bg.forEach((h, i) => resLab.forEach((r, j) => { const d = dist(bgLab[i], r); if (d < minDist) { minDist = d; minPair = `${h} ↔ ${RESERVED_DEF[j].role}`; } }));
if (minDist < RESERVED_MIN_DIST) throw new Error(`保留色與背景色最近距離 ${minDist.toFixed(4)} 小於門檻`);
const pinkHues = bgLab.filter((l) => chroma(l) >= PINK_BAND.chromaMin && hue(l) >= PINK_BAND.hueMin && hue(l) <= PINK_BAND.hueMax).map(hue);
const alarmHue = hue(resLab[0]);
const minHueGap = Math.min(...pinkHues.map((h) => hueDiff(h, alarmHue)));
if (minHueGap < ALARM_MIN_HUE_DIFF) throw new Error(`警示紅與洋紅帶最近色相差 ${minHueGap.toFixed(1)} 度，小於 ${ALARM_MIN_HUE_DIFF}`);

// ---------- 4. 量化（最近背景色，不抖動） ----------
const idx = quantize(plate.rgb, uc, bg);
let sumErr = 0;
for (let p = 0; p < W * H; p += 1) sumErr += dist(hexToLab(`#${[...plate.rgb.slice(p * 3, p * 3 + 3)].map((v) => v.toString(16).padStart(2, '0')).join('')}`), bgLab[idx[p]]);

// ---------- palette-d4.js ----------
const roleBg = (hexes) => arr(hexes.map((h) => bg.indexOf(h)));
for (const g of Object.values(pinGroups)) for (const h of g) if (bg.indexOf(h) < 0) throw new Error(`固定色 ${h} 不在背景色中`);
const paletteJs = `// 主視覺調色盤（ADR 0003）：由 tools/art/build-bg.mjs 從背景空景版自動產生，請勿手改。
// 背景色（BG）可被背景與照明使用；保留色（RESERVED）背景禁止使用，只給精靈與警示元素。
export const BG = [
${bg.map((h) => `  '${h}',`).join('\n')}
];

// 8 個語意保留色：警示紅、掃光暗紅、琥珀、不良品暗紅、良品綠、七段字亮、七段字暗、泡泡白
export const RESERVED = [
${RESERVED_DEF.map((r) => `  { role: '${r.role}', name: '${r.name}', hex: '${r.hex}' },`).join('\n')}
];

import { STEEL } from './art/steel.js';
import { ACTOR_COLORS } from './art/actor-colors.js';

export { STEEL, ACTOR_COLORS };
export const PALETTE = [...BG, ...RESERVED.map((r) => r.hex), ...STEEL, ...ACTOR_COLORS];

export const RGB = PALETTE.map((h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
]);

// 規則（verify 依這些值檢查）：保留色與任何背景色的 OKLab 距離不得低於 MIN_RESERVED_DIST；
// 警示紅與背景洋紅／粉紅色（OKLab 色相 300–360 度、彩度 ≥ 0.06）的色相差不得低於 MIN_ALARM_HUE_DIFF 度。
export const MIN_RESERVED_DIST = ${RESERVED_MIN_DIST};
export const MIN_ALARM_HUE_DIFF = ${ALARM_MIN_HUE_DIFF};
export const PINK_BAND = { hueMin: ${PINK_BAND.hueMin}, hueMax: ${PINK_BAND.hueMax}, chromaMin: ${PINK_BAND.chromaMin} };

// 角色表：背景色索引（BG 內）與保留色索引（PALETTE 內，從 BG.length 起）
export const ROLE = {
  ink: 0, // 最暗的背景色
  neon1F: ${roleBg(pinGroups.neon1F)}, // 1F 橘色燈條（亮黃核心與橘）
  neon1FDim: ${roleBg(pinGroups.neon1FDim)}, // 1F 黃色核心的變暗孿生色
  neonB1: ${roleBg(pinGroups.neonB1)}, // B1 綠
  neonB2: ${roleBg(pinGroups.neonB2)}, // B2 紫
  neonB3: ${roleBg(pinGroups.neonB3)}, // B3 藍青
  elevator: ${roleBg(pinGroups.elevator)}, // 電梯青光
${RESERVED_DEF.map((r, i) => `  ${r.role}: ${bg.length + i},`).join('\n')}
};
`;
const hPalette = out('src/palette-d4.js', paletteJs);

// ---------- 5. bg-plate.js ----------
function payload(values, label) {
  const rle = encodeRle(values);
  if (rle.length <= RLE_LIMIT) return { format: 'rle', rle, size: rle.length };
  const p = encodePacked(values);
  return { format: 'deflate', ...p, size: p.text.length };
}
const pl = payload(idx, 'plate');
const plateJs = pl.format === 'rle'
  ? `// D4-b 空景背景的索引資料（960×540，每個像素是 BG 的索引，保留色像素為 0）。由 tools/art/build-bg.mjs 自動產生，請勿手改。
// 格式：RLE（每段「索引字元＋長度字元」），同步解碼。
import { decodeRle } from './codec.js';

export const W = ${W};
export const H = ${H};
export const FORMAT = 'rle';
const DATA = '${pl.rle}';
const INDICES = decodeRle(DATA, W * H);

/** 取得背景索引（Uint8Array，長度 W×H，列優先）。每次回傳新的複本，呼叫者可以自由修改。 */
export function getIndices() {
  return INDICES.slice();
}
`
  : `// D4-b 空景背景的索引資料（960×540，每個像素是 BG 的索引，保留色像素為 0）。由 tools/art/build-bg.mjs 自動產生，請勿手改。
// 格式：deflate＋字母表編碼；模組頂層用 await 搭配 DecompressionStream 解碼，第一格之前已解碼完成。
import { decodePacked } from './codec.js';

export const W = ${W};
export const H = ${H};
export const FORMAT = 'deflate';
const DATA = '${pl.text}';
const INDICES = await decodePacked(DATA, ${pl.packedLength}, W * H);

/** 取得背景索引（Uint8Array，長度 W×H，列優先）。每次回傳新的複本，呼叫者可以自由修改。 */
export function getIndices() {
  return INDICES.slice();
}
`;
const hPlate = out('src/art/bg-plate.js', plateJs);

// ---------- 6. bg-light.js ----------
const mask = buildMask(idx, bg, LAYOUT);
const zoneCount = new Array(ZONE_DEFS.length + 1).fill(0);
for (const m of mask) zoneCount[m] += 1;
const tab = buildDimTables(bg);
const mk = payload(mask, 'mask');
const zonesJs = ZONE_DEFS.map((z, i) => `  { id: ${i + 1}, key: '${z.key}', floor: '${z.floor}', kind: '${z.kind}', name: '${z.name}' },`).join('\n');
const maskDecl = mk.format === 'rle'
  ? `import { decodeRle } from './codec.js';\n`
  : `import { decodePacked } from './codec.js';\n`;
const maskInit = mk.format === 'rle'
  ? `const MASK = decodeRle('${mk.rle}', W * H);`
  : `const MASK = await decodePacked('${mk.text}', ${mk.packedLength}, W * H);`;
const lightJs = `// 照明遮罩與變暗對照表（ADR 0003 第 5b 條）。由 tools/art/build-bg.mjs 自動產生，請勿手改。
// 遮罩：每個像素的照明區域編號，0 代表不屬於任何照明區；區域宣告見 ZONES。
// DIM／OFF：把每個背景色映射到更暗的背景色（目標亮度約 45%、15%；亮度不增、只映射到背景色）。
${maskDecl}import { H, W } from './bg-plate.js';

export const FLOORS = ['1F', 'B1', 'B2', 'B3', 'elevator', 'roof'];
export const ZONES = [
${zonesJs}
];
export const DIM = ${arr(tab.DIM)};
export const OFF = ${arr(tab.OFF)};
${maskInit}

/** 取得照明遮罩（Uint8Array，長度 W×H）。每次回傳新的複本。 */
export function getMask() {
  return MASK.slice();
}

/** 某一層（FLOORS 之一）的所有區域編號。 */
export function zonesOfFloor(floor) {
  return ZONES.filter((z) => z.floor === floor).map((z) => z.id);
}

const ZONE_BY_KEY = new Map(ZONES.map((z) => [z.key, z.id]));

/**
 * 套用照明狀態。純函式：輸入索引（長度 W×H，每個值必須小於背景色數）與狀態，輸出新的 Uint8Array；
 * 相同輸入永遠得到相同輸出，不修改輸入。
 * state 是物件：鍵是區域 key（例如 '1F-cone1'）或標準寫法的區域編號（'1'…，不接受 '0x1'、' 2'、'0'、'1.0'），
 * 值只接受小寫的 'on' | 'dim' | 'off'；沒寫的區域視為 'on'。其餘輸入一律丟例外。
 */
export function applyLighting(indices, state) {
  if (!indices || indices.length !== W * H) throw new RangeError('indices 長度必須是 W×H');
  if (state !== undefined && (state === null || typeof state !== 'object' || Array.isArray(state))) throw new TypeError('state 必須是物件');
  // 複製自有可列舉的字串鍵，防止誤用。這不是防止惡意呼叫。
  const snapshot = Object.create(null);
  if (state !== undefined) {
    // 只接受普通物件：原型必須是 Object.prototype 或 null（拒絕 Map、Date、繼承鍵），且不得有 Symbol 鍵
    const proto = Object.getPrototypeOf(state);
    if (proto !== Object.prototype && proto !== null) throw new TypeError('state 必須是普通物件');
    for (const key of Reflect.ownKeys(state)) {
      if (typeof key === 'symbol') throw new TypeError('state 不得有 Symbol 鍵');
      if (Object.getOwnPropertyDescriptor(state, key)?.enumerable) snapshot[key] = state[key];
    }
  }
  const tables = new Array(ZONES.length + 1).fill(null);
  const seen = new Set();
  for (const [k, v] of Object.entries(snapshot)) {
    let id = ZONE_BY_KEY.get(k);
    if (id === undefined) { const n = Number(k); id = Number.isInteger(n) && n >= 1 && n <= ZONES.length && String(n) === k ? n : undefined; }
    if (id === undefined) throw new RangeError(\`未知的照明區域：\${k}\`);
    if (seen.has(id)) throw new RangeError(\`照明區域重複指定：\${k}\`);
    seen.add(id);
    if (v !== 'on' && v !== 'dim' && v !== 'off') throw new RangeError(\`未知的狀態：\${String(v)}\`);
    tables[id] = v === 'dim' ? DIM : v === 'off' ? OFF : null;
  }
  const n = DIM.length;
  const out = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p += 1) {
    const v = indices[p];
    if (!(v < n)) throw new RangeError('indices 含有超出背景色數的值');
    const t = tables[MASK[p]];
    out[p] = t ? t[v] : v;
  }
  return out;
}
`;
const hLight = out('src/art/bg-light.js', lightJs);

// ---------- 7. manifest ----------
const hText = (rel) => sha256(readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n'));
const manifest = {
  schema: 1,
  note: '背景底圖由 AI 生成；已提交的模組才是唯一真相，manifest 只證明出處，不保證能重新生成同一張圖。',
  source: {
    file: 'art/raw/plate/plate-b.png',
    sha256: sha256(rawBuf),
    width: plate.srcW,
    height: plate.srcH,
    promptFile: 'art/raw/plate/prompt.txt',
    promptSha256: sha256(readFileSync(PROMPT)),
    generation: '以 Codex CLI 產圖（使用 ChatGPT 帳號登入），以本專案自己生成的主視覺為參考圖編輯而成的空景版',
  },
  processing: {
    crop: { x: plate.box.x, y: plate.box.y, w: plate.box.w, h: plate.box.h, rule: '置中裁成 16:9' },
    resample: { w: W, h: H, method: '面積平均（含分數覆蓋）' },
    quantize: {
      colorSpace: 'OKLab',
      method: '決定性 k-means（固定初始值：加權最遠點，無亂數），霓虹色先量測並固定',
      weightExponent: WEIGHT_EXP,
      bgMax: BG_MAX,
      bgColors: bg.length,
      reservedColors: RESERVED_DEF.length,
      reservedMinDist: RESERVED_MIN_DIST,
      alarmMinHueDiffDeg: ALARM_MIN_HUE_DIFF,
      mapping: '每個像素映射到最近的背景色（OKLab 距離），不加抖動',
    },
    plateFormat: pl.format,
    lightMaskFormat: mk.format,
    dim: { dim: 0.45, off: 0.15 },
  },
  inputs: { 'src/art/bg-layout.js': hText('src/art/bg-layout.js'), 'src/art/codec.js': hText('src/art/codec.js') },
  outputs: { 'src/palette-d4.js': hPalette, 'src/art/bg-plate.js': hPlate, 'src/art/bg-light.js': hLight },
};
if (prevManifest?.sprites) manifest.sprites = prevManifest.sprites;
const hManifest = out('art/manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);

// ---------- 8. 色票與縮圖比較（art/raw，不提交） ----------
{
  const sw = 40; const gap = 2; const cols = 16;
  const rows = Math.ceil(PALETTE.length / cols);
  const wTot = Math.max(cols * (sw + gap) + gap, 2 * 480 + 3 * 8);
  const hSw = rows * (sw + gap) + gap;
  const hTot = hSw + 270 + 16;
  const img = new Uint8Array(wTot * hTot * 3).fill(24);
  const put = (x, y, c) => { const i = (y * wTot + x) * 3; img[i] = c[0]; img[i + 1] = c[1]; img[i + 2] = c[2]; };
  PALETTE.forEach((h, k) => {
    const c = hexToRgb(h); const x0 = gap + (k % cols) * (sw + gap); const y0 = gap + Math.floor(k / cols) * (sw + gap);
    const reserved = k >= bg.length && k < bg.length + RESERVED_DEF.length;
    for (let y = 0; y < sw; y += 1) for (let x = 0; x < sw; x += 1) {
      // 保留色的格子加白色外框，方便辨認
      const edge = reserved && (x < 2 || y < 2 || x >= sw - 2 || y >= sw - 2);
      put(x0 + x, y0 + y, edge ? [255, 255, 255] : c);
    }
  });
  const palRgb = bg.map(hexToRgb);
  const half = (src, ox, oy, getter) => {
    for (let y = 0; y < 270; y += 1) for (let x = 0; x < 480; x += 1) {
      let r = 0; let g = 0; let b = 0;
      for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) { const c = getter((y * 2 + dy) * W + x * 2 + dx); r += c[0]; g += c[1]; b += c[2]; }
      put(ox + x, oy + y, [Math.round(r / 4), Math.round(g / 4), Math.round(b / 4)]);
    }
  };
  half(null, 8, hSw + 8, (p) => [plate.rgb[p * 3], plate.rgb[p * 3 + 1], plate.rgb[p * 3 + 2]]);
  half(null, 480 + 16, hSw + 8, (p) => palRgb[idx[p]]);
  pending.set('art/raw/plate/palette-swatch.png', encodePng(wTot, hTot, img));
}

// ---------- 全部算完才寫檔 ----------
for (const [rel, data] of pending) {
  const p = join(ROOT, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
}

// ---------- 摘要 ----------
console.log(`背景色 ${bg.length}、保留色 ${RESERVED_DEF.length}、調色盤共 ${PALETTE.length} 色；平均量化誤差（OKLab）${(sumErr / (W * H)).toFixed(4)}`);
console.log(`保留色與背景色最近距離 ${minDist.toFixed(4)}（${minPair}），門檻 ${RESERVED_MIN_DIST}；洋紅帶最高色相 ${Math.max(...pinkHues).toFixed(1)} 度、警示紅 ${alarmHue.toFixed(1)} 度，最近色相差 ${minHueGap.toFixed(1)} 度`);
console.log(`bg-plate：${pl.format}，${pl.size} 字元；bg-light 遮罩：${mk.format}，${mk.size} 字元`);
console.log(`照明區域像素數：${ZONE_DEFS.map((z, i) => `${z.key}=${zoneCount[i + 1]}`).join('、')}；未入區 ${zoneCount[0]}`);
console.log(`變暗亮度比（中位數）：DIM ${[...tab.ratioDim].sort((a, b) => a - b)[bg.length >> 1].toFixed(2)}、OFF ${[...tab.ratioOff].sort((a, b) => a - b)[bg.length >> 1].toFixed(2)}`);
console.log(`輸出雜湊：palette-d4 ${hPalette.slice(0, 12)}、bg-plate ${hPlate.slice(0, 12)}、bg-light ${hLight.slice(0, 12)}、manifest ${hManifest.slice(0, 12)}`);
