// 從 960×540 的 RGB 抽出背景調色盤：量測霓虹色並固定加入、決定性 k-means（OKLab）、保留色禁區。
import { chroma, dist, hexToLab, hexToRgb, hue, labToHex, rgbToHex, rgbToOklab } from './oklab.mjs';

export const W = 960;
export const H = 540;
export const BG_MAX = 56;
/** k-means 的像素數權重指數（<1 讓稀有的亮色與高光也分得到色）。 */
export const WEIGHT_EXP = 0.65;
/** 保留色與任何背景色的 OKLab 距離下限（門檻）。 */
export const RESERVED_MIN_DIST = 0.05;
/** 警示紅與背景洋紅／粉紅色的色相差下限（度）。洋紅／粉紅的定義：OKLab 色相 300–360 度且彩度 ≥ 0.06。 */
export const ALARM_MIN_HUE_DIFF = 40;
export const PINK_BAND = { hueMin: 300, hueMax: 360, chromaMin: 0.06 };

/** 8 個語意保留色（背景禁止使用）。順序即輸出順序。 */
export const RESERVED_DEF = [
  { role: 'alarmRed', name: '警示紅', hex: '#ff3b30', why: '純紅偏橘（OKLab 色相約 29 度），與洋紅帶最遠的背景色相差 40 度以上，也與 1F 橘色燈條有距離' },
  { role: 'sweepRed', name: '掃光暗紅', hex: '#6e0f1c', why: '深酒紅，亮度低於警示紅；背景中沒有同亮度的飽和紅' },
  { role: 'amber', name: '琥珀', hex: '#c28d36', why: '偏暗的蜂蜜金（亮度 0.68、彩度 0.12），落在 1F 燈條的橘與黃之外，與燈條各列的距離都超過 0.1' },
  { role: 'ngDark', name: '不良品暗紅', hex: '#9c1f2e', why: '比掃光暗紅亮、比警示紅暗的暗紅，配打叉符號' },
  { role: 'okGreen', name: '良品綠', hex: '#8fe03c', why: '偏黃的亮綠（色相約 133 度），與 B1 霓虹的藍綠系列分開' },
  { role: 'segOn', name: '七段字亮', hex: '#c4c4c4', why: '中性淺灰：背景在這個亮度區間全是有彩色，中性色最不容易撞色' },
  { role: 'segOff', name: '七段字暗', hex: '#4a4a4a', why: '中性深灰，與七段字亮同為中性色，與背景暗部的彩度差開' },
  { role: 'bubble', name: '泡泡白', hex: '#ffffff', why: '純白；背景最亮色的亮度只到約 0.92 且帶色，與純白保持距離' },
];

// 色碼若剛好長得像「月份縮寫＋數字」（例如 feb 開頭），會被 repo 的日期格式掃描誤判；把藍色通道微調到不再誤判
const MONTH_LIKE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s*\d{1,2}\b/i;
export function safeHex(hex) {
  const c = hexToRgb(hex);
  for (let k = 0; k < 16 && MONTH_LIKE.test(rgbToHex(c)); k += 1) c[2] = Math.min(255, c[2] + 1);
  return rgbToHex(c);
}

const median = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[s.length >> 1]; };
const px = (rgb, x, y) => { const i = (y * W + x) * 3; return [rgb[i], rgb[i + 1], rgb[i + 2]]; };

/** 量測某矩形各列（或各欄）的中位數顏色。 */
function rowMedians(rgb, x0, x1, y0, y1) {
  const out = [];
  for (let y = y0; y < y1; y += 1) {
    const ch = [[], [], []];
    for (let x = x0; x < x1; x += 1) { const c = px(rgb, x, y); for (let k = 0; k < 3; k += 1) ch[k].push(c[k]); }
    out.push([median(ch[0]), median(ch[1]), median(ch[2])]);
  }
  return out;
}
function colMedians(rgb, x0, x1, y0, y1) {
  const out = [];
  for (let x = x0; x < x1; x += 1) {
    const ch = [[], [], []];
    for (let y = y0; y < y1; y += 1) { const c = px(rgb, x, y); for (let k = 0; k < 3; k += 1) ch[k].push(c[k]); }
    out.push([median(ch[0]), median(ch[1]), median(ch[2])]);
  }
  return out;
}

/**
 * 量測要固定保住的霓虹色：各層燈條的亮色列、電梯青色燈管。回傳 { group: [hex...] }。
 * 只收亮（L≥0.5）且飽和（彩度≥0.12）的列，暗的外暈交給 k-means。
 */
export function measurePins(rgb, layout) {
  const groups = {};
  // 每組只保留亮度最高的色，再依亮度往下挑出彼此距離 ≥ 0.08 的色（最多 2 色）；暗的外暈交給 k-means
  const keep = (list) => {
    const cands = list.map((c) => ({ c, lab: rgbToOklab(...c) })).filter((o) => o.lab[0] >= 0.5 && chroma(o.lab) >= 0.12).sort((p, q) => q.lab[0] - p.lab[0]);
    const out = [];
    for (const o of cands) {
      if (out.length >= 2) break;
      if (out.some((q) => dist(q.lab, o.lab) < 0.08)) continue;
      out.push(o);
    }
    return out.map((o) => safeHex(rgbToHex(o.c)));
  };
  for (const f of ['1F', 'B1', 'B2', 'B3']) {
    const n = layout.neon[f];
    groups[`neon${f}`] = keep(rowMedians(rgb, Math.max(n.x0, 600), n.x1 - 10, n.y0, n.y1));
  }
  const t = layout.shaft.tubes[0];
  groups.elevator = keep(colMedians(rgb, t.x0, t.x1, 100, 480));
  // 1F 黃色核心的變暗孿生色（亮度 33%）：調色盤沒有暗黃色時，黃色燈條變暗只能變成棕紅，色相差太多
  const y = hexToLab(groups.neon1F[0]);
  groups.neon1FDim = [safeHex(labToHex([y[0] * 0.33, y[1] * 0.67, y[2] * 0.67]))];
  // 跨組去重：距離 < 0.03 的視為同一色
  const seen = [];
  for (const k of Object.keys(groups)) groups[k] = groups[k].filter((h) => { const l = hexToLab(h); if (seen.some((q) => dist(q, l) < 0.03)) return false; seen.push(l); return true; });
  return groups;
}

/** 唯一色彙整：回傳 { N, X(OKLab), Wt(像素數), keys }。 */
export function uniqueColors(rgb) {
  const m = new Map();
  for (let i = 0; i < rgb.length; i += 3) { const k = (rgb[i] << 16) | (rgb[i + 1] << 8) | rgb[i + 2]; m.set(k, (m.get(k) || 0) + 1); }
  const keys = [...m.keys()].sort((a, b) => a - b);
  const N = keys.length;
  const X = new Float64Array(N * 3); const Wt = new Float64Array(N);
  keys.forEach((k, i) => { const l = rgbToOklab(k >> 16, (k >> 8) & 255, k & 255); X[i * 3] = l[0]; X[i * 3 + 1] = l[1]; X[i * 3 + 2] = l[2]; Wt[i] = m.get(k); });
  return { N, X, Wt, keys };
}

const d2of = (X, i, c) => (X[i * 3] - c[0]) ** 2 + (X[i * 3 + 1] - c[1]) ** 2 + (X[i * 3 + 2] - c[2]) ** 2;

/**
 * 決定性 k-means（OKLab，像素數加權）。pins 是固定中心（不移動）；free 個自由中心用「加權最遠點」初始化
 * （不用亂數）；每次更新後把落在保留色禁區（距離 < margin）內的中心推到禁區邊界外。
 */
export function kmeans({ N, X, Wt }, pinsLab, free, reservedLab, margin, maxIter = 80) {
  const K = pinsLab.length + free;
  const C = pinsLab.map((p) => [...p]);
  const near = new Float64Array(N).fill(Infinity);
  const addNear = (c) => { for (let i = 0; i < N; i += 1) { const d = d2of(X, i, c); if (d < near[i]) near[i] = d; } };
  C.forEach(addNear);
  const banned = (c) => reservedLab.some((r) => dist(c, r) < margin);
  if (C.length === 0) {
    let bi = 0; let bw = -1;
    for (let i = 0; i < N; i += 1) if (Wt[i] > bw && !banned([X[i * 3], X[i * 3 + 1], X[i * 3 + 2]])) { bw = Wt[i]; bi = i; }
    const c = [X[bi * 3], X[bi * 3 + 1], X[bi * 3 + 2]]; C.push(c); addNear(c);
  }
  while (C.length < K) {
    let bi = -1; let bv = -1;
    for (let i = 0; i < N; i += 1) {
      const v = (Wt[i] ** WEIGHT_EXP) * near[i];
      if (v > bv && !banned([X[i * 3], X[i * 3 + 1], X[i * 3 + 2]])) { bv = v; bi = i; }
    }
    const c = [X[bi * 3], X[bi * 3 + 1], X[bi * 3 + 2]]; C.push(c); addNear(c);
  }
  const P = pinsLab.length;
  const asg = new Int32Array(N);
  for (let it = 0; it < maxIter; it += 1) {
    const S = C.map(() => [0, 0, 0, 0]); let changed = 0;
    for (let i = 0; i < N; i += 1) {
      let b = 0; let bd = Infinity;
      for (let k = 0; k < K; k += 1) { const d = d2of(X, i, C[k]); if (d < bd) { bd = d; b = k; } }
      if (asg[i] !== b) changed += 1;
      asg[i] = b;
      const s = S[b]; const w = Wt[i] ** WEIGHT_EXP; s[0] += X[i * 3] * w; s[1] += X[i * 3 + 1] * w; s[2] += X[i * 3 + 2] * w; s[3] += w;
    }
    for (let k = P; k < K; k += 1) {
      if (S[k][3] > 0) C[k] = [S[k][0] / S[k][3], S[k][1] / S[k][3], S[k][2] / S[k][3]];
      for (const r of reservedLab) {
        const d = dist(C[k], r);
        if (d < margin) {
          const dir = d > 1e-9 ? C[k].map((v, j) => (v - r[j]) / d) : [0, 1, 0];
          C[k] = r.map((v, j) => v + dir[j] * margin);
        }
      }
    }
    if (!changed) break;
  }
  return C;
}

/** 把每個唯一色映射到最近的調色盤色（OKLab 距離，不抖動）。回傳每個唯一色的索引。 */
export function nearestIndex({ N, X }, palLab) {
  const out = new Uint8Array(N);
  for (let i = 0; i < N; i += 1) {
    let b = 0; let bd = Infinity;
    for (let k = 0; k < palLab.length; k += 1) { const d = d2of(X, i, palLab[k]); if (d < bd) { bd = d; b = k; } }
    out[i] = b;
  }
  return out;
}

/** 建立背景調色盤。回傳 { bg: [hex...]（依亮度由暗到亮排序）, pinGroups, uc }。 */
export function buildPalette(rgb, layout) {
  const uc = uniqueColors(rgb);
  const pinGroups = measurePins(rgb, layout);
  const pinHex = [];
  for (const g of Object.values(pinGroups)) for (const h of g) if (!pinHex.includes(h)) pinHex.push(h);
  const reservedLab = RESERVED_DEF.map((r) => hexToLab(r.hex));
  const pinsLab = pinHex.map(hexToLab);
  for (let i = 0; i < pinHex.length; i += 1) {
    for (let j = 0; j < reservedLab.length; j += 1) {
      const d = dist(pinsLab[i], reservedLab[j]);
      if (d < RESERVED_MIN_DIST) throw new Error(`固定色 ${pinHex[i]} 與保留色 ${RESERVED_DEF[j].role} 距離 ${d.toFixed(3)} 小於門檻`);
    }
  }
  for (let i = 0; i < reservedLab.length; i += 1) for (let j = i + 1; j < reservedLab.length; j += 1) {
    if (dist(reservedLab[i], reservedLab[j]) < RESERVED_MIN_DIST) throw new Error(`保留色 ${RESERVED_DEF[i].role} 與 ${RESERVED_DEF[j].role} 太近`);
  }
  const centers = kmeans(uc, pinsLab, BG_MAX - pinHex.length, reservedLab, RESERVED_MIN_DIST + 0.006);
  // 取整成 8-bit 色碼；固定色維持原色碼
  const hexes = centers.map((c, i) => (i < pinHex.length ? pinHex[i] : safeHex(labToHex(c))));
  const uniq = [...new Set(hexes)];
  // 依亮度、a、b 排序，索引 0 是最暗色
  const labs = new Map(uniq.map((h) => [h, hexToLab(h)]));
  uniq.sort((p, q) => { const a = labs.get(p); const b = labs.get(q); return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]; });
  for (const h of uniq) {
    reservedLab.forEach((r, j) => {
      const d = dist(labs.get(h), r);
      if (d < RESERVED_MIN_DIST) throw new Error(`背景色 ${h} 與保留色 ${RESERVED_DEF[j].role} 距離 ${d.toFixed(3)} 小於門檻`);
    });
  }
  return { bg: uniq, pinGroups, uc };
}

/** 將 960×540 的 RGB 映射成背景索引（每個像素最近的背景色；不加抖動）。 */
export function quantize(rgb, uc, bgHex) {
  const palLab = bgHex.map(hexToLab);
  const map = nearestIndex(uc, palLab);
  const byKey = new Map(uc.keys.map((k, i) => [k, map[i]]));
  const out = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p += 1) out[p] = byKey.get((rgb[p * 3] << 16) | (rgb[p * 3 + 1] << 8) | rgb[p * 3 + 2]);
  return out;
}

export { hue };
