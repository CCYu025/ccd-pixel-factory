// 場景幾何：座標與鏡頭範圍（純資料與純函式，不碰 DOM；verify 也引用）。
export const W = 480;
export const H = 270;
export const FL = [{ t: 20, f: 73 }, { t: 86, f: 131 }, { t: 136, f: 181 }, { t: 186, f: 231 }];
export const CAR_Y = [44, 102, 152, 202];
export const CAR_X = 17;                       // 人在電梯廂內的位置（左緣）
export const FLOOR_COL = [13, 19, 23, 22];
export const FEET = FL.map((f) => f.f);         // 腳底 y
export const FOOT_Y = (i) => FEET[i] - 18;      // 人物頂端 y（12×18）
export const LIT = [[42, 20, 432, 58], [42, 86, 432, 50], [42, 136, 432, 50], [42, 186, 432, 50]];
export const BEACON_X = 186;
export const BEACON_Y = [20, 86, 136, 186];
export const ROOF_BEACON = { x: 30, y: 0 };
export const BEACON_W = 7;
export const BEACON_H = 5;
export const ROBOT_POS = { x: 330, y: FEET[3] - 19 };
export const SPEED_AT = { x: 145, y: 25, digits: 3 };
export const ANN_POS = { x: 178, y: FOOT_Y(2) };

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** 鏡頭範圍：full＝全景 ×1；floor＝樓層鏡 240×135 ×2；verdict＝判決鏡 160×90 ×3（B3 機器人）。倍率由資料給定。 */
export function camRect(cam, scales) {
  const k = cam && cam.k ? cam.k : 'full';
  if (k === 'full') return { x: 0, y: 0, w: W, h: H, s: scales.full };
  if (k === 'floor') {
    const s = scales.floor;
    const w = W / s; const h = H / s;
    const f = FL[cam.f];
    const cy = Math.round((f.t + f.f) / 2) - 8;
    return { x: clamp(Math.round((cam.cx === undefined ? W / 2 : cam.cx) - w / 2), 0, W - w), y: clamp(cy - Math.round(h / 2), 0, H - h), w, h, s };
  }
  if (k === 'stack') {
    // 縱向雙層鏡：上半是 1F（轉盤），下半是 B3（機器人），各自整數倍放大，同框看見因果
    const s = scales.stack;
    const w = W / s; const h = H / s;
    const x = clamp(Math.round((cam.cx === undefined ? W / 2 : cam.cx) - w / 2), 0, W - w);
    const h1 = Math.ceil(h / 2); const h2 = h - h1;
    const parts = [{ x, y: clamp(cam.y1, 0, H - h1), w, h: h1, dy: 0 }, { x, y: clamp(cam.y2, 0, H - h2), w, h: h2, dy: h1 * s }];
    return { x, y: parts[0].y, w, h: h1, s, parts };
  }
  const s = scales.verdict;
  const w = W / s; const h = H / s;
  return { x: clamp(ROBOT_POS.x + 6 - Math.round(w / 2), 0, W - w), y: clamp(ROBOT_POS.y - 36, 0, H - h), w, h, s };
}
