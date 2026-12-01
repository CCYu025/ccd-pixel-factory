// 照明區域遮罩與變暗對照表的產生器。
// 輸入：背景索引（960×540）、背景色碼、佈局量測；輸出：每個像素的區域編號，以及 DIM／OFF 對照表。
import { chroma, dist, hexToLab, hue, hueDiff } from './oklab.mjs';

const W = 960;
const H = 540;

/** 區域宣告（編號 = 陣列位置 + 1）。floor 是預覽頁的切換單位；kind 是照明種類。 */
export const ZONE_DEFS = [
  { key: '1F-neon', floor: '1F', kind: 'neon', name: '1F 霓虹燈條與橘光' },
  { key: '1F-cone1', floor: '1F', kind: 'cone', name: '1F 相機光錐 1' },
  { key: '1F-cone2', floor: '1F', kind: 'cone', name: '1F 相機光錐 2' },
  { key: '1F-cone3', floor: '1F', kind: 'cone', name: '1F 相機光錐 3' },
  { key: '1F-cone4', floor: '1F', kind: 'cone', name: '1F 相機光錐 4' },
  { key: '1F-cone5', floor: '1F', kind: 'cone', name: '1F 相機光錐 5' },
  { key: 'B1-neon', floor: 'B1', kind: 'neon', name: 'B1 霓虹燈條與綠光' },
  { key: 'B1-lamp', floor: 'B1', kind: 'lamp', name: 'B1 檯燈與光錐' },
  { key: 'B1-screen', floor: 'B1', kind: 'screen', name: 'B1 螢幕光（8 格）' },
  { key: 'B2-neon', floor: 'B2', kind: 'neon', name: 'B2 霓虹燈條與紫光' },
  { key: 'B2-screen', floor: 'B2', kind: 'screen', name: 'B2 螢幕光' },
  { key: 'B3-neon', floor: 'B3', kind: 'neon', name: 'B3 霓虹燈條與藍光' },
  { key: 'elevator-cyan', floor: 'elevator', kind: 'cyan', name: '電梯青光' },
  { key: 'roof-skyline', floor: 'roof', kind: 'skyline', name: '天際線' },
  { key: 'roof-lampL', floor: 'roof', kind: 'streetlamp', name: '左路燈' },
  { key: 'roof-lampR', floor: 'roof', kind: 'streetlamp', name: '右路燈' },
];
export const zoneId = (key) => ZONE_DEFS.findIndex((z) => z.key === key) + 1;

const inRect = (r, x, y) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;
const inEllipse = (e, x, y) => ((x + 0.5 - e.cx) / e.rx) ** 2 + ((y + 0.5 - e.cy) / e.ry) ** 2 <= 1;
function inPoly(poly, x, y) {
  const px = x + 0.5; const py = y + 0.5; let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i]; const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const hueIn = (h, a, b) => h >= a && h <= b;

/** 形態學開運算（2×2 方塊）：去掉 1 像素寬的雨絲，留下成塊的亮窗與燈。 */
function open2(mask) {
  const er = new Uint8Array(W * H);
  for (let y = 0; y < H - 1; y += 1) for (let x = 0; x < W - 1; x += 1) {
    const i = y * W + x;
    if (mask[i] && mask[i + 1] && mask[i + W] && mask[i + W + 1]) er[i] = 1;
  }
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    if (er[y * W + x] || (x > 0 && er[y * W + x - 1]) || (y > 0 && er[(y - 1) * W + x]) || (x > 0 && y > 0 && er[(y - 1) * W + x - 1])) out[y * W + x] = 1;
  }
  return out;
}

/** 產生照明遮罩。依亮度與色相規則在各區的範圍（ROI）內挑像素；先宣告的區域優先。 */
export function buildMask(idx, bgHex, L) {
  const labs = bgHex.map(hexToLab);
  const Lc = labs.map((l) => l[0]); const Cc = labs.map(chroma); const Hc = labs.map(hue);
  const mask = new Uint8Array(W * H);
  const pixelRule = (key) => ({
    warm: (i) => (Cc[i] >= 0.085 && Lc[i] >= 0.33 && hueIn(Hc[i], 5, 95)) || (Lc[i] >= 0.8 && Cc[i] < 0.12 && Hc[i] < 100),
    warmCone: (i) => (Cc[i] >= 0.07 && Lc[i] >= 0.3 && hueIn(Hc[i], 5, 95)) || (Lc[i] >= 0.8 && Hc[i] < 100),
    green: (i) => Cc[i] >= 0.07 && Lc[i] >= 0.33 && hueIn(Hc[i], 115, 185),
    greenLamp: (i) => (Cc[i] >= 0.07 && Lc[i] >= 0.33 && hueIn(Hc[i], 115, 185)) || (Lc[i] >= 0.85 && Hc[i] > 100 && Hc[i] < 200),
    purple: (i) => Cc[i] >= 0.07 && Lc[i] >= 0.3 && hueIn(Hc[i], 280, 345),
    blue: (i) => Cc[i] >= 0.07 && Lc[i] >= 0.28 && hueIn(Hc[i], 195, 270),
    cyan: (i) => Cc[i] >= 0.09 && Lc[i] >= 0.4 && hueIn(Hc[i], 170, 235),
    lit: (i) => (Cc[i] >= 0.15 && Lc[i] >= 0.5) || (Cc[i] >= 0.1 && Lc[i] >= 0.7),
    lampHead: (i) => Lc[i] >= 0.8,
    lampCone: (i) => Cc[i] >= 0.06 && Lc[i] >= 0.3,
    any: () => true,
  }[key]);

  const claim = (id, roi, rule, { open = false } = {}) => {
    const test = typeof rule === 'function' ? rule : pixelRule(rule);
    const sel = new Uint8Array(W * H);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
      const p = y * W + x;
      if (mask[p] || !roi(x, y)) continue;
      if (test(idx[p], x, y)) sel[p] = 1;
    }
    const fin = open ? open2(sel) : sel;
    for (let p = 0; p < W * H; p += 1) if (fin[p] && !mask[p]) mask[p] = id;
  };
  const rects = (list) => (x, y) => list.some((r) => inRect(r, x, y));
  const L_ = L;
  const ix0 = 157; const ix1 = 880;
  const cableB1 = { x0: 726, y0: 276, x1: 902, y1: 326 };
  const notRoofObjs = (x, y) => !L_.streetLamps.some((s) => inRect(s.head, x, y) || inPoly(s.cone, x, y)) && !inRect(L_.roofHut, x, y);

  // 1. 相機光錐（含環形光）優先於 1F 燈條
  L_.cameras.forEach((cam) => {
    const ringBox = { x0: cam.ring.cx - cam.ring.rx - 2, x1: cam.ring.cx + cam.ring.rx + 2, y0: cam.ring.cy - cam.ring.ry - 2, y1: cam.ring.cy + cam.ring.ry + 2 };
    claim(zoneId(`1F-cone${cam.id}`), (x, y) => inPoly(cam.cone, x, y) || (inRect(ringBox, x, y) && inEllipse({ cx: cam.ring.cx, cy: cam.ring.cy, rx: cam.ring.rx + 2, ry: cam.ring.ry + 2 }, x, y)), 'warmCone');
  });
  // 2. B1 檯燈、螢幕
  claim(zoneId('B1-lamp'), (x, y) => inRect(L_.b1Lamp.head, x, y) || inPoly(L_.b1Lamp.cone, x, y), 'greenLamp');
  claim(zoneId('B1-screen'), rects(L_.screens.map((s) => s.glass)), 'any');
  claim(zoneId('B2-screen'), rects([L_.b2Screen.glass]), 'any');
  // 3. 各層霓虹燈條與同色光：整層內部（燈條、光束、牆面、機台）都受該層燈光影響，亮度 ≥ 0.12 的像素都算；
  //    資料線（青色管線、B1 的綠色線）不算，維持發光
  const floorRoi = (f) => (x, y) => x >= L_.interior.x0 && x < L_.interior.x1 && y >= L_.floors[f].y0 && y < L_.floors[f].y1;
  const pipe1F = { x0: 495, y0: 88, x1: 916, y1: 96 };
  const cableCols = { x0: 893, y0: 90, x1: 925, y1: 505 };
  const isCyan = (i) => Cc[i] >= 0.07 && hueIn(Hc[i], 150, 230);
  const floorAll = (i, x, y) => {
    if (Lc[i] < 0.12) return false;
    if (inRect(cableCols, x, y) && isCyan(i)) return false;
    if (inRect(pipe1F, x, y) && isCyan(i)) return false;
    if (inRect(cableB1, x, y) && Lc[i] >= 0.5) return false;
    return true;
  };
  for (const f of ['1F', 'B1', 'B2', 'B3']) claim(zoneId(f + '-neon'), floorRoi(f), floorAll);
  // 4. 電梯青光
  claim(zoneId('elevator-cyan'), rects([L_.shaft]), 'cyan');
  // 5. 屋頂：路燈（燈頭與光錐）、天際線
  L_.streetLamps.forEach((s, k) => {
    const id = zoneId(k === 0 ? 'roof-lampL' : 'roof-lampR');
    claim(id, (x, y) => inRect(s.head, x, y), 'lampHead');
    claim(id, (x, y) => inPoly(s.cone, x, y), 'lampCone');
  });
  claim(zoneId('roof-skyline'), (x, y) => inRect(L_.skyline, x, y) && notRoofObjs(x, y), 'lit', { open: true });
  return mask;
}

/** 變暗後保留色相的規則：原色彩度 ≥ HUE_MIN_CHROMA 時，DIM 結果色的色相差 ≤ maxDiff 度、OFF 結果色 ≤ maxDiffOff 度（且結果色彩度 ≥ HUE_RESULT_CHROMA，色相才有意義）。 */
export const DIM_HUE = { minChroma: 0.08, maxDiff: 30, maxDiffOff: 45, resultChroma: 0.012 };

/**
 * 變暗對照表：DIM[i]、OFF[i] 是「亮度約為原來 45%、15%」的最近背景色。
 * 規則：只能映射到背景色；亮度（OKLab L）不增；OFF 的亮度不高於 DIM；
 * 原色彩度夠高時，結果色的色相要接近原色（橘色不能變暗成青色）。
 * 目標色 = (L×f, a×g, b×g)，g = f 的平方根；在合格的候選中挑加權距離最小者（亮度誤差加權 2 倍）。
 * 註：調色盤最暗的幾色亮度已接近底，所以暗色的 DIM 與 OFF 可能是同一色（暗色無法再更暗），這是預期的。
 */
export function buildDimTables(bgHex) {
  const labs = bgHex.map(hexToLab);
  const pick = (i, f, cap, maxDiff) => {
    const [Li, ai, bi] = labs[i];
    const g = Math.sqrt(f);
    const t = [Li * f, ai * g, bi * g];
    const needHue = chroma(labs[i]) >= DIM_HUE.minChroma;
    let best = i; let bd = Infinity;
    for (let k = 0; k < labs.length; k += 1) {
      if (labs[k][0] > cap + 1e-12) continue;
      if (needHue && (chroma(labs[k]) < DIM_HUE.resultChroma || hueDiff(hue(labs[k]), hue(labs[i])) > maxDiff)) continue;
      const d = Math.hypot(2 * (labs[k][0] - t[0]), labs[k][1] - t[1], labs[k][2] - t[2]);
      if (d < bd - 1e-12) { bd = d; best = k; }
    }
    return best;
  };
  const DIM = []; const OFF = [];
  for (let i = 0; i < labs.length; i += 1) {
    DIM.push(pick(i, 0.45, labs[i][0], DIM_HUE.maxDiff));
    OFF.push(pick(i, 0.15, labs[DIM[i]][0], DIM_HUE.maxDiffOff));
  }
  return { DIM, OFF, labs, dist, ratioDim: DIM.map((d, i) => (labs[i][0] > 0 ? labs[d][0] / labs[i][0] : 1)), ratioOff: OFF.map((d, i) => (labs[i][0] > 0 ? labs[d][0] / labs[i][0] : 1)) };
}
