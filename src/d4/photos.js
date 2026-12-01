// 程式繪製的零件特寫「照片」（示意，沒有任何文字）。畫在索引緩衝區上，所有顏色都是調色盤索引。
// 六種零件：墊圈、螺帽、螺栓、孔板、齒輪、銷。位置有小幅偏移（由整數雜湊決定），所以同一種零件每張不完全一樣。
export const PHOTO_KINDS = 6;
const BG_BANDS = [13, 19, 13, 3]; // 背景由上而下的色帶
const STEEL = 27; const LIGHT = 33; const SPEC = 47; const GLINT = 55; const SHADE = 8; const HOLE = 3;

export function drawPhoto(buf, W, rect, kind, jx, jy) {
  const { x, y, w, h } = rect;
  const set = (px, py, c) => { if (px >= x && px < x + w && py >= y && py < y + h) buf[py * W + px] = c; };
  const fill = (rx, ry, rw, rh, c) => { for (let j = ry; j < ry + rh; j += 1) for (let i = rx; i < rx + rw; i += 1) set(i, j, c); };
  const disc = (cx, cy, r, c) => { for (let j = -r; j <= r; j += 1) for (let i = -r; i <= r; i += 1) if (i * i + j * j <= r * r + r * 0.6) set(cx + i, cy + j, c); };
  // 背景
  for (let j = 0; j < h; j += 1) { const c = BG_BANDS[Math.min(BG_BANDS.length - 1, Math.floor((j * BG_BANDS.length) / h))]; for (let i = 0; i < w; i += 1) buf[(y + j) * W + x + i] = c; }
  const cx = x + (w >> 1) + jx; const cy = y + (h >> 1) + jy;
  switch (kind % PHOTO_KINDS) {
    case 0: // 墊圈
      disc(cx + 1, cy + 1, 10, SHADE); disc(cx, cy, 10, STEEL); disc(cx, cy, 8, LIGHT); disc(cx, cy, 4, HOLE);
      for (let k = 0; k < 7; k += 1) set(cx - 7 + k, cy - 6 + (k < 3 ? 2 - k : 0), SPEC);
      set(cx - 5, cy - 5, GLINT);
      break;
    case 1: // 螺帽
      for (let j = -9; j <= 9; j += 1) { const hw = Math.abs(j) <= 4 ? 11 : 11 - Math.round((Math.abs(j) - 4) * 2.2); fill(cx - hw, cy + j, hw * 2 + 1, 1, j < -4 ? LIGHT : STEEL); }
      disc(cx, cy, 5, HOLE); fill(cx - 10, cy - 4, 6, 1, SPEC); set(cx - 9, cy - 5, GLINT);
      break;
    case 2: // 螺栓
      fill(cx - 15, cy - 6, 8, 12, STEEL); fill(cx - 15, cy - 6, 8, 2, LIGHT); fill(cx - 7, cy - 3, 22, 6, LIGHT);
      for (let k = 0; k < 6; k += 1) fill(cx - 5 + k * 3, cy - 3, 1, 6, STEEL);
      fill(cx - 7, cy - 3, 22, 1, SPEC); set(cx - 13, cy - 5, GLINT);
      break;
    case 3: // 孔板
      fill(cx - 15, cy - 9, 31, 19, SHADE); fill(cx - 16, cy - 10, 31, 19, STEEL); fill(cx - 16, cy - 10, 31, 2, LIGHT);
      disc(cx - 8, cy, 3, HOLE); disc(cx + 6, cy, 3, HOLE); fill(cx - 15, cy - 10, 8, 1, SPEC); set(cx - 14, cy - 8, GLINT);
      break;
    case 4: // 齒輪
      for (let k = 0; k < 8; k += 1) { const a = (k / 8) * Math.PI * 2; fill(Math.round(cx + Math.cos(a) * 10) - 1, Math.round(cy + Math.sin(a) * 10) - 1, 3, 3, LIGHT); }
      disc(cx, cy, 9, STEEL); disc(cx, cy, 6, LIGHT); disc(cx, cy, 2, HOLE); set(cx - 5, cy - 5, GLINT); set(cx - 4, cy - 6, SPEC);
      break;
    default: // 銷
      fill(cx - 15, cy - 3, 31, 8, SHADE); fill(cx - 16, cy - 4, 31, 8, LIGHT); fill(cx - 16, cy - 4, 31, 2, SPEC); fill(cx - 16, cy - 4, 31, 1, GLINT);
      fill(cx - 16, cy - 4, 2, 8, STEEL); fill(cx + 13, cy - 4, 2, 8, STEEL);
  }
}

/** 標注框的外框範圍（黃色框，依零件種類大小粗估）。 */
export function boxOf(rect, jx, jy) {
  const cx = rect.x + (rect.w >> 1) + jx; const cy = rect.y + (rect.h >> 1) + jy;
  return { x: cx - 19, y: cy - 13, w: 38, h: 26 };
}
