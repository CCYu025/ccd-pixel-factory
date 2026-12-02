import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BG, PALETTE, STEEL } from '../../src/palette-d4.js';
import { decodePng } from './png.mjs';
import { chroma, dist, hexToLab, rgbToOklab } from './oklab.mjs';
import { encodeRle, sha256 } from './encode.mjs';

const manifestPath = 'art/manifest.json';
const transparent = 127;
const green = (r, g, b) => g > Math.max(r, b) + 16;
const labs = PALETTE.map(hexToLab);
const allowed = [...BG, ...STEEL].map((hex) => PALETTE.indexOf(hex));
const neutrals = allowed.filter((i) => chroma(labs[i]) < 0.05);

function load(source) {
  if (!existsSync(source.file)) throw new Error('缺少原圖 ' + source.file);
  const raw = readFileSync(source.file);
  if (sha256(raw) !== source.sha256) throw new Error('原圖雜湊不符 ' + source.file);
  const image = decodePng(raw);
  if (image.width !== source.width || image.height !== source.height) throw new Error('原圖尺寸不符 ' + source.file);
  return image;
}

function pixel(image, x, y) {
  const p = (y * image.width + x) * image.channels;
  return image.data.subarray(p, p + 3);
}

function trimRing(image, bounds) {
  let [x0, y0, x1, y1] = [bounds[2], bounds[3], bounds[0], bounds[1]];
  for (let y = bounds[1]; y < bounds[3]; y += 1) for (let x = bounds[0]; x < bounds[2]; x += 1) {
    if (green(...pixel(image, x, y))) continue;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  return [x0, y0, x1, y1];
}

function sprite(image, bounds, w, h, kind) {
  const [x0, y0, x1, y1] = bounds;
  const indices = new Uint8Array(w * h);
  const leds = [];
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const p = y * w + x;
    const left = Math.floor(x0 + x * (x1 - x0) / w);
    const right = Math.floor(x0 + (x + 1) * (x1 - x0) / w);
    const top = Math.floor(y0 + y * (y1 - y0) / h);
    const bottom = Math.floor(y0 + (y + 1) * (y1 - y0) / h);
    let r = 0; let g = 0; let b = 0; let count = 0; let greenCount = 0;
    for (let sy = top; sy < bottom; sy += 1) for (let sx = left; sx < right; sx += 1) {
      const c = pixel(image, sx, sy);
      if (green(...c)) { greenCount += 1; continue; }
      r += c[0]; g += c[1]; b += c[2]; count += 1;
    }
    if (kind === 'rack' && x > 2 && x < w - 3 && y > 2 && y < h - 3 && greenCount >= (count + greenCount) * 0.24) {
      leds.push(p); indices[p] = 8; continue;
    }
    if (count <= greenCount) { indices[p] = kind === 'ring' ? transparent : 8; continue; }
    const lab = rgbToOklab(r / count, g / count, b / count);
    if (kind === 'ring') lab[0] = 0.14 + lab[0] * 0.49;
    if (kind === 'photo') lab[0] = 0.11 + lab[0] * 0.62;
    let best = Infinity;
    for (const i of kind === 'photo' ? neutrals : allowed) {
      const d = dist(lab, labs[i]);
      if (d < best) { best = d; indices[p] = i; }
    }
  }
  return [w, h, encodeRle(indices.map((i) => i & 63)), encodeRle(indices.map((i) => i >> 6)), leds];
}

export function buildSprites(sources) {
  const [ring, photo, rack] = sources.map(load);
  const rings = []; const smallRings = []; const stackedRings = [];
  for (let i = 0; i < 12; i += 1) {
    const x = i % 4; const y = Math.floor(i / 4);
    const box = trimRing(ring, [x * 384, Math.floor(y * 1024 / 3), (x + 1) * 384, Math.floor((y + 1) * 1024 / 3)]);
    if (y === 0) rings.push(sprite(ring, box, 20, 12, 'ring'));
    if (y === 1) smallRings.push(sprite(ring, box, 12, 7, 'ring'));
    if (y === 2) stackedRings.push(sprite(ring, box, 12, 3, 'ring'));
  }
  const columns = [[8, 440], [449, 882], [893, 1326], [1335, 1767]];
  const rows = [[8, 437], [450, 879]];
  const photoBounds = rows.flatMap(([y0, y1]) => columns.map(([x0, x1]) => [x0, y0, x1, y1]));
  const photos = photoBounds.map((box) => sprite(photo, box, 78, 33, 'photo'));
  const racks = [[176, 466], [477, 765], [774, 1061], [1072, 1360]].map(([x0, x1]) => sprite(rack, [x0, 134, x1, 890], 45, 58, 'rack'));
  const output = { rings, smallRings, stackedRings, photos, racks };
  const lines = Object.entries(output).map(([key, frames]) => 'export const ' + key + ' = decode([\n' + frames.map((frame) => '  ' + JSON.stringify(frame) + ',').join('\n') + '\n]);');
  return [
    '// 由 tools/art/build-sprites.mjs 產生。',
    "import { decodeRle } from './codec.js';",
    'export const TRANSPARENT = 127;',
    'const decode = (frames) => frames.map(([w, h, low, high, leds]) => {',
    '  const indices = decodeRle(low, w * h);',
    '  const upper = decodeRle(high, w * h);',
    '  return { w, h, indices: indices.map((i, p) => i + 64 * upper[p]), leds };',
    '});',
    ...lines, '',
  ].join('\n');
}

function atomicWrite(file, data) {
  const temp = file + '.' + process.pid + '.tmp';
  try {
    writeFileSync(temp, data, { flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const output = buildSprites(manifest.sprites.sources);
    manifest.sprites.output.sha256 = sha256(output);
    atomicWrite(manifest.sprites.output.file, output);
    atomicWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  } catch (error) {
    console.error('素材建置失敗：' + error.message);
    process.exitCode = 1;
  }
}
