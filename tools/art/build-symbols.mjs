import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BG, PALETTE, RESERVED, ROLE } from '../../src/palette-d4.js';
import { packBytes, sha256 } from './encode.mjs';
import { decodePng } from './png.mjs';
import { dist, hexToLab, rgbToHex } from './oklab.mjs';

export const symbolNames = ['q', 'ex', 'warn', 'look', 'fix', 'ok', 'no', 'gear', 'cam', 'tag', 'ai'];
const root = new URL('../../', import.meta.url);
const sourcePath = 'art/raw/symbols/symbols.png';
const promptPath = 'art/prompts/p-symbols.txt';
const outputPath = 'src/art/symbols.js';
const green = ([r, g, b]) => g > 150 && r < 130 && b < 130;
const colors = PALETTE.map((hex, index) => ({ index, lab: hexToLab(hex) }))
  .filter(({ index }) => index < BG.length || index >= BG.length + RESERVED.length);

function gridOrigin(edges, pitch, center) {
  const weights = Array(pitch).fill(0);
  for (const edge of edges) weights[edge % pitch]++;
  const phase = weights.indexOf(Math.max(...weights));
  return phase + Math.round((center - 8 * pitch - phase) / pitch) * pitch;
}

export function sampleSymbols(source) {
  const { width, height, data } = decodePng(source);
  const stride = data.length / (width * height);
  const at = (x, y) => data.subarray((y * width + x) * stride, (y * width + x) * stride + 3);
  return symbolNames.map((name, i) => {
    const col = i % 4, row = Math.floor(i / 4);
    const background = name === 'ok' ? ([r, g, b]) => g > 150 && r < 35 && b < 45 : green;
    const x0 = Math.floor(width * col / 4), x1 = Math.floor(width * (col + 1) / 4);
    const y0 = Math.floor(height * row / 3), y1 = Math.floor(height * (row + 1) / 3);
    let left = x1, right = x0, top = y1, bottom = y0;
    const horizontal = [], vertical = [];
    for (let y = y0 + 1; y < y1; y++) for (let x = x0 + 1; x < x1; x++) {
      const opaque = !background(at(x, y));
      if (opaque) {
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      if (opaque === background(at(x - 1, y))) horizontal.push(x);
      if (opaque === background(at(x, y - 1))) vertical.push(y);
    }
    if (left > right || top > bottom) throw new Error('符號原圖缺少 ' + name);
    // 以輪廓的水平／垂直轉折估計格距，再用前景外框限制取樣範圍。
    const minimum = Math.ceil(Math.max(right - left + 1, bottom - top + 1) / 16);
    const fit = (pitch) => [horizontal, vertical].reduce((score, edges) => {
      const counts = Array(pitch).fill(0);
      for (const x of edges) counts[x % pitch]++;
      return score + pitch * Math.max(...counts) / Math.max(1, edges.length);
    }, 0);
    const pitches = [16, 17, 18, 19, 20].filter((pitch) => pitch >= minimum);
    const pitch = pitches.reduce((best, next) => fit(next) > fit(best) ? next : best, pitches[0] ?? minimum);
    const origin = (edges, low, high) => Math.max(high + 1 - 16 * pitch,
      Math.min(low, gridOrigin(edges, pitch, (low + high + 1) / 2)));
    const ox = origin(horizontal, left, right), oy = origin(vertical, top, bottom);
    const pixels = Array.from({ length: 256 }, (_, p) => {
      const samples = new Map();
      for (const dy of [0.35, 0.5, 0.65]) for (const dx of [0.35, 0.5, 0.65]) {
        const x = Math.floor(ox + (p % 16 + dx) * pitch);
        const y = Math.floor(oy + (Math.floor(p / 16) + dy) * pitch);
        const q = x < x0 || x >= x1 || y < y0 || y >= y1 ? null : at(x, y);
        const hex = q && !background(q) ? rgbToHex(Array.from(q)) : null;
        samples.set(hex, (samples.get(hex) ?? 0) + 1);
      }
      return [...samples].reduce((a, b) => b[1] > a[1] ? b : a)[0];
    });
    return { name, pixels };
  });
}

function quantize(name, hex) {
  if (hex === null) return 255;
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [r, g, b] = rgb;
  const chroma = Math.max(...rgb) - Math.min(...rgb);
  if (name === 'ok' && chroma > 40 && g > b * 1.3 && g >= r) return ROLE.okGreen;
  if (name === 'gear' && chroma > 40 && r > b * 1.4 && g > b) return ROLE.amber;
  if (r > 100 && r > 1.4 * g && r > 1.4 * b) return ROLE.alarmRed;
  const lab = hexToLab(hex);
  return colors.reduce((a, b) => dist(a.lab, lab) <= dist(b.lab, lab) ? a : b).index;
}

export function buildSymbols(source) {
  const entries = sampleSymbols(source).map(({ name, pixels }) =>
    '  ' + name + ': ' + JSON.stringify(packBytes(pixels.map((hex) => quantize(name, hex)))) + ',');
  return '// 由 tools/art/build-symbols.mjs 產生，每格 16×16，255 為透明。\nexport const SYMBOLS = {\n' +
    entries.join('\n') + '\n};\n';
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const source = fs.readFileSync(new URL(sourcePath, root));
  const prompt = fs.readFileSync(new URL(promptPath, root), 'utf8').replace(/\r\n/g, '\n');
  const manifestPath = new URL('art/manifest.json', root);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const output = buildSymbols(source);
  manifest.symbols = {
    source: { file: sourcePath, sha256: sha256(source), promptFile: promptPath, promptSha256: sha256(prompt) },
    output: { file: outputPath, sha256: sha256(output) },
  };
  fs.writeFileSync(new URL(outputPath, root), output);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}
