import { W, H } from '../art/bg-plate.js';
import { ROLE } from '../palette-d4.js';

export function validateCameras(cameras, phases) {
  for (const { camera } of phases) {
    const { scale, views } = cameras[camera] ?? {};
    if (!Number.isInteger(scale) || scale < 1 || !Array.isArray(views) || !views.length) {
      throw new Error('E21 鏡頭無效：' + camera);
    }
    let next = 0;
    for (const { x, y, w, h, top } of views) {
      if (![x, y, w, h, top].every(Number.isInteger) || top !== next ||
          x < 0 || y < 0 || x + w > W || y + h > H || h <= 0 || w * scale !== W) {
        throw new Error('E21 取景框超出畫布或無法以整數倍率鋪滿：' + camera);
      }
      next += h * scale;
    }
    if (next !== H) throw new Error('E21 取景框高度不等於畫布：' + camera);
  }
}

export function cameraAt(event, beat) {
  return event?.cameras[beat?.camera ?? 'full'];
}

export function cameraFrame(indices, camera, output) {
  if (!camera || camera.scale === 1) return indices;
  const { views, scale } = camera;
  for (const { x, y, w, h, top } of views) {
    for (let row = 0; row < h; row++) {
      const src = (y + row) * W + x;
      const dst = (top + row * scale) * W;
      for (let col = 0; col < w; col++) {
        const color = indices[src + col];
        for (let k = 0; k < scale; k++) output[dst + col * scale + k] = color;
      }
      for (let k = 1; k < scale; k++) output.copyWithin(dst + k * W, dst, dst + W);
    }
  }
  if (views.length === 2) output.fill(ROLE.ink, views[1].top * W, (views[1].top + 1) * W);
  return output;
}
