// 像素繪圖工具：所有圖形都以整數座標 fillRect 繪製，只用調色盤顏色。
import { PALETTE, RGB } from './palette.js';
import { F3, SG, SEG_FULL, bitOn, segRects } from './glyphs.js';

export function createPen(W, H, bgCtx) {
  let G = bgCtx;
  const pen = {
    setTarget(ctx) { G = ctx; },
    get target() { return G; },
  };

  const r = (x, y, w, h, c) => {
    if (w <= 0 || h <= 0) return;
    G.fillStyle = PALETTE[c];
    G.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  };
  const p = (x, y, c) => r(x, y, 1, 1, c);

  // 抖色圖樣：1=25% 2=50% 3=75% 4=12.5%
  const pat = (i, j, l) => {
    if (l === 2) return ((i + j) & 1) === 0;
    if (l === 1) return (i & 1) === 0 && (j & 1) === 0;
    if (l === 3) return !((i & 1) === 1 && (j & 1) === 1);
    return ((i & 3) === 0 && (j & 3) === 0) || ((i & 3) === 2 && (j & 3) === 2);
  };
  const dz = (x, y, w, h, c, l, ph = 0) => {
    for (let j = y; j < y + h; j += 1) for (let i = x; i < x + w; i += 1) if (pat(i + ph, j, l)) p(i, j, c);
  };
  const halfW = (rx, ry, dy) => Math.round(rx * Math.sqrt(Math.max(0, 1 - (dy * dy) / ((ry + 0.4) * (ry + 0.4)))));
  const ell = (cx, cy, rx, ry, c) => {
    for (let dy = -ry; dy <= ry; dy += 1) { const w = halfW(rx, ry, dy); r(cx - w, cy + dy, 2 * w + 1, 1, c); }
  };
  const ellD = (cx, cy, rx, ry, c, l) => {
    for (let dy = -ry; dy <= ry; dy += 1) { const w = halfW(rx, ry, dy); dz(cx - w, cy + dy, 2 * w + 1, 1, c, l); }
  };
  const spr = (x, y, rows, map, flip = false) => {
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i += 1) {
        const ch = row[flip ? row.length - 1 - i : i];
        if (ch !== '.' && map[ch] !== undefined) p(x + i, y + j, map[ch]);
      }
    });
  };

  // 讀底圖，只在牆面色上放光點
  const glowList = (cx, cy, rad, l, okCols) => {
    const d = bgCtx.getImageData(0, 0, W, H).data;
    const out = [];
    for (let y = Math.max(0, cy - rad); y < Math.min(H, cy + rad); y += 1) {
      for (let x = Math.max(0, cx - rad); x < Math.min(W, cx + rad); x += 1) {
        const dd = Math.hypot(x - cx, (y - cy) * 1.3) / rad;
        if (dd > 1) continue;
        const lv = dd < 0.35 ? l : dd < 0.7 ? 1 : 4;
        if (!pat(x, y, lv)) continue;
        const k = (y * W + x) * 4;
        if (okCols.some((c) => RGB[c][0] === d[k] && RGB[c][1] === d[k + 1] && RGB[c][2] === d[k + 2])) out.push([x, y]);
      }
    }
    return out;
  };
  const glowStatic = (cx, cy, rad, c, l, okCols) => glowList(cx, cy, rad, l, okCols).forEach(([x, y]) => p(x, y, c));

  // 3×5 迷你字
  const tiny = (str, x, y, c) => {
    let cx = x;
    for (const ch of str) {
      const g = F3[ch] || F3[' '];
      for (let k = 0; k < 15; k += 1) if (bitOn(g, k)) p(cx + (k % 3), y + Math.floor(k / 3), c);
      cx += 4;
    }
    return cx - x;
  };

  const dashed = (x, y, w, h, c) => {
    for (let i = 0; i < w; i += 1) if ((i >> 1) % 2 === 0) { p(x + i, y, c); p(x + i, y + h - 1, c); }
    for (let j = 0; j < h; j += 1) if ((j >> 1) % 2 === 0) { p(x, y + j, c); p(x + w - 1, y + j, c); }
  };

  // 七段字：solid＝實心琥珀＋高光、hollow＝描邊黑芯。標準 9×15、段厚 3；small 為 5×9、段厚 1（資料櫃門上的小數字，無高光）。
  const segText = (str, x, y, mode, col, ghost = null, small = false) => {
    const Wd = small ? 5 : 9, Hd = small ? 9 : 15, T = small ? 1 : 3;
    let cx = x;
    for (const ch of str) {
      if (ch === ' ') { cx += Wd + 3; continue; }
      const m = new Uint8Array(Wd * Hd);
      const set = (a, b, w, h) => {
        for (let j = b; j < b + h; j += 1) for (let i = a; i < a + w; i += 1) if (i >= 0 && i < Wd && j >= 0 && j < Hd) m[j * Wd + i] = 1;
      };
      segRects(ch, Wd, Hd, T).forEach((q) => set(...q));
      if (ch === '%') for (let k = 0; k < Hd; k += 1) set(Math.round((Wd - 2) * (1 - k / (Hd - 1))), k, 2, 1);
      const at = (i, j) => i >= 0 && j >= 0 && i < Wd && j < Hd && m[j * Wd + i] === 1;
      if (ghost !== null && mode === 'solid' && ch !== '+' && ch !== '%') {
        const gm = new Uint8Array(Wd * Hd);
        segRects(SEG_FULL, Wd, Hd, T).forEach(([a, b, w, h]) => {
          for (let j = b; j < b + h; j += 1) for (let i = a; i < a + w; i += 1) gm[j * Wd + i] = 1;
        });
        for (let j = 0; j < Hd; j += 1) for (let i = 0; i < Wd; i += 1) if (gm[j * Wd + i] && !at(i, j)) p(cx + i, y + j, ghost);
      }
      for (let j = 0; j < Hd; j += 1) {
        for (let i = 0; i < Wd; i += 1) {
          if (!at(i, j)) continue;
          if (mode === 'hollow') {
            const inner = at(i - 1, j) && at(i + 1, j) && at(i, j - 1) && at(i, j + 1);
            p(cx + i, y + j, inner ? 0 : col);
          } else p(cx + i, y + j, !small && (!at(i, j - 1) || !at(i - 1, j)) ? 14 : col);
        }
      }
      cx += Wd + 3;
    }
    return cx - x;
  };

  return Object.assign(pen, { r, p, pat, dz, ell, ellD, spr, glowList, glowStatic, tiny, dashed, segText, SG });
}
