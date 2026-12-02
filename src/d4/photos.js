import { photos } from '../art/sprites.js';

export const PHOTO_KINDS = photos.length;

export function drawPhoto(buf, stride, rect, kind, jx, jy) {
  const image = photos[kind];
  for (let y = 0; y < rect.h; y += 1) {
    const sy = Math.max(0, Math.min(image.h - 1, Math.floor((y - jy + 0.5) * image.h / rect.h)));
    for (let x = 0; x < rect.w; x += 1) {
      const sx = Math.max(0, Math.min(image.w - 1, Math.floor((x - jx + 0.5) * image.w / rect.w)));
      buf[(rect.y + y) * stride + rect.x + x] = image.indices[sy * image.w + sx];
    }
  }
}

/** 標注框的外框範圍（黃色框，依零件種類大小粗估）。 */
export function boxOf(rect, jx, jy) {
  const cx = rect.x + (rect.w >> 1) + jx; const cy = rect.y + (rect.h >> 1) + jy;
  return { x: cx - 19, y: cy - 13, w: 38, h: 26 };
}
