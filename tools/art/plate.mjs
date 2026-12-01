// 讀取空景版原圖：置中裁成 16:9，再用面積平均（含分數覆蓋）縮到 960×540。
import { readFileSync } from 'node:fs';
import { decodePng } from './png.mjs';

export const OUT_W = 960;
export const OUT_H = 540;

export function cropBox(w, h) {
  // 置中裁成 16:9：先取高度（不超過原圖），再依高度算寬度，皆取整數下界
  const ch = Math.min(h, Math.floor((w * 9) / 16));
  const cw = Math.min(w, Math.floor((ch * 16) / 9));
  return { x: Math.floor((w - cw) / 2), y: Math.floor((h - ch) / 2), w: cw, h: ch };
}

/** 面積平均：每個輸出像素是來源矩形（含分數邊界）的加權平均。 */
export function areaAverage(src, sw, sh, ch, box, ow, oh) {
  const out = new Uint8Array(ow * oh * 3);
  const sx = box.w / ow; const sy = box.h / oh;
  for (let oy = 0; oy < oh; oy += 1) {
    const y0 = box.y + oy * sy; const y1 = y0 + sy;
    for (let ox = 0; ox < ow; ox += 1) {
      const x0 = box.x + ox * sx; const x1 = x0 + sx;
      let r = 0; let g = 0; let b = 0; let wsum = 0;
      for (let y = Math.floor(y0); y < Math.ceil(y1); y += 1) {
        const wy = Math.min(y + 1, y1) - Math.max(y, y0);
        for (let x = Math.floor(x0); x < Math.ceil(x1); x += 1) {
          const wx = Math.min(x + 1, x1) - Math.max(x, x0);
          const w = wx * wy; const i = (y * sw + x) * ch;
          r += src[i] * w; g += src[i + 1] * w; b += src[i + 2] * w; wsum += w;
        }
      }
      const o = (oy * ow + ox) * 3;
      out[o] = Math.round(r / wsum); out[o + 1] = Math.round(g / wsum); out[o + 2] = Math.round(b / wsum);
    }
  }
  return out;
}

export function loadPlate(path) {
  const buf = readFileSync(path);
  const png = decodePng(buf);
  const box = cropBox(png.width, png.height);
  const rgb = areaAverage(png.data, png.width, png.height, png.channels, box, OUT_W, OUT_H);
  return { rgb, box, srcW: png.width, srcH: png.height };
}
