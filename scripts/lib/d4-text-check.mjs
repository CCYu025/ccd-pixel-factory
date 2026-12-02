import { existsSync, readFileSync } from 'node:fs';
import { photos, racks } from '../../src/art/sprites.js';
import { PALETTE } from '../../src/palette-d4.js';
import { sha256 } from '../../tools/art/encode.mjs';
import { dist, hexToLab } from '../../tools/art/oklab.mjs';

export const RACK_RECTS = [[248, 293], [298, 342], [348, 393], [661, 705], [711, 755], [761, 805], [811, 855]]
  .map(([x0, x1]) => [x0, 440, x1, 498]);
const B1_RECTS = [[254, 285], [294, 325]].flatMap(([y0, y1]) =>
  [[385, 457], [471, 545], [558, 634], [647, 721]].map(([x0, x1]) => [x0, y0, x1, y1]));
const B2_RECT = [453, 365, 531, 398];
export const TEXT_TIMES = [2, 7, 12, 16, 18, 55, 82];
export const TEXT_RECTS = [...B1_RECTS, B2_RECT, ...RACK_RECTS];

const MIN_CONTRAST = 0.11;
const MIN_HEIGHT = 4;
const MAX_SPAN = 9;
const MAX_STROKE = 2;
const MAX_UNREVIEWED = 0;
const LAB = PALETTE.map(hexToLab);
const NEIGHBORS = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].filter((dx) => dx || dy).map((dx) => [dx, dy]));
const EDGES = NEIGHBORS.filter(([x, y]) => !x || !y);

export function textCandidates({ w, h, indices }, annotation = false) {
  const ignored = (x, y) => annotation && indices[y * w + x] === 52 &&
    (((x >= 15 && x <= 24 || x >= 52 && x <= 61) && y >= 2 && y <= 29) ||
     ((y >= 2 && y <= 4 || y >= 27 && y <= 29) && x >= 15 && x <= 61));
  const seen = new Uint8Array(indices.length);
  const features = [];
  const dots = new Uint8Array(indices.length);
  for (let p = 0; p < indices.length; p++) {
    const color = indices[p];
    if (seen[p] || !LAB[color] || ignored(p % w, Math.floor(p / w))) continue;
    const component = [p];
    seen[p] = 1;
    for (const q of component) {
      const x = q % w;
      const y = Math.floor(q / w);
      for (const [dx, dy] of NEIGHBORS) {
        const nx = x + dx;
        const ny = y + dy;
        const r = ny * w + nx;
        if (nx < 0 || nx >= w || ny < 0 || ny >= h || seen[r] || indices[r] !== color || ignored(nx, ny)) continue;
        seen[r] = 1;
        component.push(r);
      }
    }
    if (component.length === 1 && p % w > 0 && p % w < w - 1 && p >= w && p < w * (h - 1) &&
        [-1, 1, -w, w].every((offset) => LAB[indices[p + offset]] &&
          dist(LAB[color], LAB[indices[p + offset]]) >= MIN_CONTRAST)) dots[p] = 1;
    if (component.length < MIN_HEIGHT || component.length > MAX_SPAN ** 2) continue;
    const xs = component.map((q) => q % w);
    const ys = component.map((q) => Math.floor(q / w));
    const x0 = Math.min(...xs);
    const y0 = Math.min(...ys);
    const width = Math.max(...xs) - x0 + 1;
    const height = Math.max(...ys) - y0 + 1;
    if (height < MIN_HEIGHT || height > MAX_SPAN || width > MAX_SPAN) continue;
    const pixels = new Set(component);
    if (component.some((q) => Array.from({ length: MAX_STROKE + 1 }, (_, y) =>
      Array.from({ length: MAX_STROKE + 1 }, (_, x) => q % w + x < w && pixels.has(q + y * w + x)).every(Boolean)).every(Boolean))) continue;
    let boundary = 0;
    let contrasted = 0;
    for (const q of component) for (const [dx, dy] of EDGES) {
      const x = q % w + dx;
      const y = Math.floor(q / w) + dy;
      const neighbor = indices[y * w + x];
      if (x < 0 || x >= w || y < 0 || y >= h || neighbor === color || !LAB[neighbor] || ignored(x, y)) continue;
      boundary++;
      if (dist(LAB[color], LAB[neighbor]) >= MIN_CONTRAST) contrasted++;
    }
    if (boundary && contrasted / boundary >= 0.5) {
      const shape = component.map((q) => (Math.floor(q / w) - y0) * MAX_SPAN + q % w - x0).sort((a, b) => a - b);
      features.push({ x: x0, y: y0, width, height, color, shape: shape.join(',') });
    }
  }
  const minDots = 5;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!dots[p]) continue;
    for (const spacing of [2, 3, 4]) {
      const width = 1 + (minDots - 1) * spacing;
      if (x + width > w || x >= spacing && dots[p - spacing] && indices[p - spacing] === indices[p]) continue;
      if (Array.from({ length: minDots }, (_, i) => p + i * spacing).every((q) => dots[q] && indices[q] === indices[p])) {
        features.push({ x, y, width, height: 1, color: indices[p], shape: 'dots.' + spacing });
      }
    }
  }
  return features;
}

export function dataTextFrames() {
  return [...photos.map((frame, i) => ({ ...frame, kind: 'photo', label: '照片 ' + i })),
    ...racks.map((frame, i) => ({ ...frame, kind: 'rack', label: '機櫃 ' + i }))];
}

// Approved high-contrast features: ring texture, cabinet vents and panel seams.
// Keys record palette index and normalized component pixels, followed by the maximum count.
const REVIEWED = {
  photo: {
    hash: '156b2a1f77a1761f33428b96e588f2b066793016ae2a16c5b6687ddbae5a178e',
    signatures: {
      '67:0,1,2,3,11,12,13,14,15,23,24,25,34,35': 1,
      '67:0,10,11,12,21,22,23,24,32,33,34,43,44': 1,
      '67:0,10,19,20,30': 1,
      '67:0,10,19,27': 1,
      '67:0,9,10,11,12,20,21,31': 1,
      '67:0,9,10,20,29,30,40,49,50,51,61,62': 1,
      '67:0,9,10,20,29,39': 1,
      '67:0,9,18,28,29,30': 1,
      '67:0,9,18,28,29,30,31': 1,
      '67:2,11,19,27': 1,
      '67:2,3,10,11,19,27,36': 1,
      '67:3,12,20,28,36': 1,
      '67:8,14,15,16,21,22,23,29,30,37,38,46,54,63': 1,
      '68:0,10,11,12,20,21,22,32': 1,
      '68:0,9,10,18,19,27,28': 1,
      '68:0,9,18,27': 1,
      '68:0,9,18,28': 1,
      '69:0,1,2,3,4,5,10,19,28': 1,
      '72:0,9,19,29': 1,
      '74:1,2,9,10,18,19,28,29,38,39,49,50': 1,
      '74:1,9,18,28,37,38,48,49': 1,
      '74:5,12,13,19,20,27,28': 1,
    },
  },
  rack: {
    hash: 'a98f5075d6e01cbb2e0f8ed0ced9d1e96cf90825312540d6f8db9c5b1ca3560f',
    signatures: {
      '1:0,9,18,27,36': 1,
      '13:0,9,18,27': 1,
      '13:0,9,18,27,36,45': 1,
      '13:0,9,18,27,36,45,54,63': 1,
      '13:0,9,18,27,36,45,54,63,72': 1,
      '14:0,9,10,18,27': 1,
      '14:0,9,18,27': 1,
      '14:1,9,10,19,28': 1,
      '16:0,9,18,27': 1,
      '17:0,9,18,27,36,45,54': 1,
      '17:0,9,18,27,36,45,54,63': 1,
      '17:0,9,18,27,36,45,54,63,72': 1,
      '19:0,1,2,11,20,29,38': 1,
      '19:0,1,2,9,18,27,36': 1,
      '19:0,9,18,27': 2,
      '19:0,9,18,27,36,45': 1,
      '19:0,9,18,27,36,45,54': 1,
      '19:0,9,18,27,36,45,54,63,72': 1,
      '2:0,9,18,27': 1,
      '2:0,9,18,27,36': 1,
      '2:0,9,18,27,36,45': 2,
      '20:0,9,18,27': 1,
      '20:0,9,18,27,36,45,54,63,72': 1,
      '20:0,9,18,28': 1,
      '20:1,10,18,19,28': 1,
      '20:1,10,19,27': 1,
      '21:0,9,18,27': 1,
      '21:0,9,18,27,36': 3,
      '24:0,1,9,10,18,19,27,28,36,37,45,54': 1,
      '24:0,1,9,10,18,19,27,28,36,37,46,55': 1,
      '24:0,9,18,19,27,36,45,54': 1,
      '24:0,9,18,19,27,36,45,54,63': 1,
      '24:0,9,18,27,36,45,46,54,63': 1,
      '24:0,9,18,27,37': 1,
      '24:0,9,18,28': 2,
      '24:1,10,18,19,28,37,46,55,64': 1,
      '24:1,10,19,27': 2,
      '24:1,10,19,28,36': 1,
      '24:1,10,19,28,37,45,46,55,64': 1,
      '25:0,9,18,27,36,45,54,63': 1,
      '31:0,1,2,3,12,13,20,29,38,47': 1,
      '31:0,1,9,10,18,19,28,29,37': 1,
      '31:0,10,11,19,20,28,29,37,38': 1,
      '31:0,10,19,28,36': 1,
      '31:0,9,10,18,19,27,28': 1,
      '31:0,9,10,18,19,28,29': 1,
      '31:0,9,18,27,28,37': 1,
      '31:0,9,18,27,37': 2,
      '31:1,10,19,27,28,36': 1,
      '31:1,10,19,28,36': 2,
      '31:1,2,10,11,19,20,27,28': 1,
      '31:1,2,10,11,19,20,27,28,37': 1,
      '31:1,2,3,4,9,10,20,29,38,47': 1,
      '31:1,9,10,18,19,27,28': 1,
      '31:1,9,11,18,27,29,36,37': 1,
      '31:1,9,11,20,27,29,37,38': 1,
      '31:1,9,18,27,37': 1,
      '31:2,10,11,19,20,27,28': 1,
      '32:0,9,10,18,27': 1,
      '32:0,9,11,19,28,37': 1,
      '32:0,9,18,28': 1,
      '32:0,9,19,27,28': 1,
      '32:1,10,18,27,28': 1,
      '32:1,10,19,27': 1,
      '32:1,9,10,19,28': 1,
      '32:2,9,11,19,28,37': 1,
      '36:0,9,18,27': 1,
      '37:0,1,10,19,28': 1,
      '37:0,1,10,19,28,36': 2,
      '37:0,1,9,18,27': 1,
      '37:0,1,9,18,27,37': 1,
      '37:0,9,18,27': 2,
      '37:0,9,18,27,37': 1,
      '37:1,10,19,28,36': 1,
      '43:0,1,9,10,18,19,27,28': 1,
      '43:0,9,10,18,19,27,28': 2,
      '43:0,9,18,27': 3,
      '43:1,9,10,18,19,27,28': 2,
      '44:0,9,18,27,36,45': 1,
      '8:0,1,2,3,4,12,13,21,22,30': 1,
      '8:0,1,2,3,9,12,18,19,21,22,23,24,27,28,30,31,32,33,39,40': 1,
      '8:0,1,2,3,9,12,21,22,30,31,39,40': 1,
      '8:0,9,18,27': 1,
      '8:0,9,18,27,36': 1,
      '8:1,2,3,4,10,13,18,19,27,28,36,37': 1,
      '8:3,4,5,6,12,15,18,19,20,21,23,24,27,28,29,30,32,33,38,39': 1,
      '8:3,4,5,6,12,15,18,19,20,21,27,28,29,30,38,39': 1,
    },
  },
};

export function checkPhotoShapes(frames, root, manifest) {
  const problems = [];
  if (photos.length !== 8 || racks.length !== 4) problems.push('照片或機櫃素材數量不符');
  for (const [kind, { hash, signatures = {} }] of Object.entries(REVIEWED)) {
    if (!hash) continue;
    const file = 'art/raw/sprites/' + kind + '.png';
    const raw = new URL(file, root);
    if (manifest.sprites.sources.find((source) => source.file === file)?.sha256 !== hash ||
        (existsSync(raw) && sha256(readFileSync(raw)) !== hash)) {
      problems.push(kind + ' 原圖已變更，必須重新審查細筆畫');
    }
  }
  for (const frame of frames) {
    const counts = new Map();
    const candidates = textCandidates(frame, frame.annotation);
    const unexpected = candidates.filter(({ color, shape }) => {
      const key = color + ':' + shape;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count > (REVIEWED[frame.kind].signatures?.[key] ?? 0);
    });
    if (unexpected.length > MAX_UNREVIEWED) {
      problems.push(frame.label + ' 細筆畫 ' + unexpected.map(({ x, y, width, height, color }) =>
        `(${x},${y}) ${width}×${height} 色位 ${color}`).join('、'));
    }
  }
  return { pass: !problems.length, detail: problems.slice(0, 8).join('；') || `已檢查 ${frames.length} 個照片與機櫃面` };
}
