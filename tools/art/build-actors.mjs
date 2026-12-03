import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BG, RESERVED, STEEL } from '../../src/palette-d4.js';
import { sha256, packBytes } from './encode.mjs';
import { decodePng } from './png.mjs';
import { dist, hexToLab, rgbToHex } from './oklab.mjs';

const root = new URL('../../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root));
const refs = { eng: 4, op: 4, insp: 6, lab: 6, robot: 0 };
const homes = { op: '1F', insp: 'B1', lab: 'B2', robot: 'B3' };
const lights = { '1F': [255, 140, 60], B1: [60, 255, 120], B2: [210, 80, 255], B3: [60, 160, 255] };
const luminance = (q) => q[0] * 0.3 + q[1] * 0.59 + q[2] * 0.11;
const rgbDistance = (a, b) => a.reduce((sum, value, i) => sum + (value - b[i]) ** 2, 0);
const green = ([r, g, b]) => g > 150 && r < 130 && b < 130;
const pixel = ({ w, h, pixels }, x, y) => x < 0 || y < 0 || x >= w || y >= h ? null : pixels[y * w + x];

function mode(values, key, tie = () => 0) {
  const counts = new Map();
  for (const value of values) {
    const id = key(value);
    if (!counts.has(id)) counts.set(id, { value, count: 0 });
    counts.get(id).count++;
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || tie(a.value, b.value))[0].value;
}

function sampleFrames(source, standing) {
  const { width, height, data } = decodePng(source);
  const channels = data.length / (width * height);
  const at = (x, y) => Array.from(data.subarray((y * width + x) * channels, (y * width + x) * channels + 3));
  const boxes = Array.from({ length: 8 }, (_, i) => {
    const col = i % 4;
    const row = Math.floor(i / 4);
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = Math.floor(row * height / 2) + 2; y < Math.floor((row + 1) * height / 2) - 2; y++) {
      for (let x = Math.floor(col * width / 4) + 2; x < Math.floor((col + 1) * width / 4) - 2; x++) {
        if (green(at(x, y))) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
    if (right < left) throw new Error('人物圖集有空格，格號 ' + i);
    return { left, top, width: right - left + 1, height: bottom - top + 1 };
  });
  const unit = boxes[standing].height / 32;
  return boxes.map((box) => {
    const w = Math.max(1, Math.round(box.width / unit));
    const h = Math.max(1, Math.round(box.height / unit));
    const pixels = Array.from({ length: w * h }, (_, i) => {
      const samples = [];
      for (const dx of [0.3, 0.5, 0.7]) for (const dy of [0.3, 0.5, 0.7]) {
        const q = at(Math.floor(box.left + (i % w + dx) * box.width / w),
          Math.floor(box.top + (Math.floor(i / w) + dy) * box.height / h));
        samples.push(green(q) ? null : q);
      }
      return mode(samples, (q) => q?.map((v) => v >> 3).join(','));
    });
    return { w, h, pixels };
  });
}

function sharedColors(frames) {
  const groups = [];
  for (const frame of frames) for (const q of frame.pixels) {
    if (!q) continue;
    const group = groups.find(({ seed }) => rgbDistance(seed, q) < 28 ** 2);
    if (!group) groups.push({ seed: q, sum: q.slice(), count: 1 });
    else {
      group.count++;
      q.forEach((value, i) => { group.sum[i] += value; });
    }
  }
  const colors = groups.filter(({ count }) => count >= 6)
    .map(({ sum, count }) => sum.map((value) => Math.round(value / count)));
  if (!colors.length) throw new Error('人物圖集缺少可取樣的前景色');
  for (const frame of frames) {
    frame.pixels = frame.pixels.map((q) => q && colors.reduce((a, b) => rgbDistance(a, q) <= rgbDistance(b, q) ? a : b));
  }
  return colors.reduce((a, b) => luminance(a) < luminance(b) ? a : b);
}

function scale3x(frame) {
  const w = frame.w * 3, h = frame.h * 3;
  const pixels = new Array(w * h);
  for (let y = 0; y < frame.h; y++) for (let x = 0; x < frame.w; x++) {
    const p = (dx, dy) => pixel(frame, x + dx, y + dy);
    const a = p(-1, -1), b = p(0, -1), c = p(1, -1);
    const d = p(-1, 0), e = p(0, 0), f = p(1, 0);
    const g = p(-1, 1), j = p(0, 1), k = p(1, 1);
    const block = b === j || d === f ? Array(9).fill(e) : [
      d === b ? d : e, (d === b && e !== c) || (b === f && e !== a) ? b : e, b === f ? f : e,
      (d === b && e !== g) || (d === j && e !== a) ? d : e, e, (b === f && e !== k) || (j === f && e !== c) ? f : e,
      d === j ? d : e, (d === j && e !== k) || (j === f && e !== g) ? j : e, j === f ? f : e,
    ];
    for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) pixels[(3 * y + row) * w + 3 * x + col] = block[row * 3 + col];
  }
  return { w, h, pixels };
}

const cardinal = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const diagonals = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
const neighbors = (frame, i, offsets) => offsets.map(([dx, dy]) =>
  pixel(frame, i % frame.w + dx, Math.floor(i / frame.w) + dy));

function finishFrame(frame, ink) {
  const scaled = scale3x(frame);
  const w = Math.floor(scaled.w / 2), h = Math.floor(scaled.h / 2);
  const pixels = Array.from({ length: w * h }, (_, i) => {
    const x = 2 * (i % w), y = 2 * Math.floor(i / w);
    return mode([pixel(scaled, x, y), pixel(scaled, x + 1, y), pixel(scaled, x, y + 1), pixel(scaled, x + 1, y + 1)],
      (q) => q, (a, b) => (a ? luminance(a) : Infinity) - (b ? luminance(b) : Infinity));
  });
  const sampled = { w, h, pixels };
  const cleaned = pixels.map((q, i) => {
    if (!q) return q;
    const adjacent = neighbors(sampled, i, cardinal);
    if (adjacent.filter(Boolean).length <= 1 && neighbors(sampled, i, diagonals).every((color) => !color)) return null;
    if (adjacent[0] && adjacent.every((color) => color === adjacent[0])) return adjacent[0];
    return q;
  });
  const shape = { w, h, pixels: cleaned };
  const outlined = cleaned.map((q, i) => q && (neighbors(shape, i, cardinal).includes(null) ? ink : q));
  return { w, h, pixels: outlined };
}

function fitFrame(frame) {
  const w = Math.max(24, Math.min(40, frame.w));
  const h = Math.max(44, Math.min(50, frame.h));
  const xOffset = Math.floor((w - frame.w) / 2);
  const yOffset = h - frame.h;
  const pixels = Array.from({ length: w * h }, (_, i) => {
    const x = i % w, y = Math.floor(i / w);
    return pixel(frame, frame.w > w ? Math.floor((x + 0.5) * frame.w / w) : x - xOffset,
      frame.h > h ? Math.floor((y + 0.5) * frame.h / h) : y - yOffset);
  });
  return { w, h, pixels };
}

function tint(q, light) {
  return q.map((value, i) => Math.max(0, Math.min(255,
    Math.round(value * 0.86 + light[i] * 0.14 * (value / 255 + 0.35)))));
}

function quantize(variants) {
  const base = BG.map((hex) => ({ hex, lab: hexToLab(hex) }));
  const reserved = RESERVED.map(({ hex }) => hexToLab(hex));
  const excluded = new Set([...BG, ...STEEL, ...RESERVED.map(({ hex }) => hex)]);
  const samples = new Map();
  for (const { frames } of variants) for (const frame of frames) for (const hex of frame.pixels) {
    if (hex && !samples.has(hex)) samples.set(hex, { hex, lab: hexToLab(hex) });
  }
  const extra = [];
  for (const sample of samples.values()) {
    sample.index = base.reduce((best, color, i) => dist(color.lab, sample.lab) < dist(base[best].lab, sample.lab) ? i : best, 0);
    sample.error = dist(base[sample.index].lab, sample.lab);
  }
  for (let i = 0; i < 32; i++) {
    const worst = [...samples.values()].filter(({ hex, lab }) =>
      !excluded.has(hex) && reserved.every((r) => dist(r, lab) >= 0.05))
      .reduce((best, sample) => !best || sample.error > best.error ? sample : best, null);
    if (!worst || worst.error === 0) break;
    const index = BG.length + RESERVED.length + STEEL.length + extra.length;
    excluded.add(worst.hex);
    extra.push(worst.hex);
    for (const sample of samples.values()) {
      const error = dist(sample.lab, worst.lab);
      if (error < sample.error) Object.assign(sample, { index, error });
    }
  }
  return { samples, extra };
}

export function buildActors() {
  const sources = {};
  const variants = [];
  for (const [id, standing] of Object.entries(refs)) {
    const path = 'art/raw/chars/' + id + '.png';
    const prompt = 'art/prompts/p-' + id + '.txt';
    if (!fs.existsSync(new URL(path, root))) throw new Error('缺少人物原圖 ' + path);
    const source = read(path);
    sources[id] = { path, sha256: sha256(source), prompt, promptSha256: sha256(read(prompt).toString().replace(/\r\n/g, '\n')),
      references: id === 'eng' ? ['plate/D4-b.png'] : ['plate/D4-b.png', 'chars/eng.png'] };
    const frames = sampleFrames(source, standing);
    const ink = sharedColors(frames);
    const finished = frames.map((f) => fitFrame(finishFrame(f, ink)));
    const idleFrame = id === "eng" || id === "op" ? 4 : 0;
    const standingFrame = finished[idleFrame];
    const breath = finished[idleFrame + 1];
    const torsoTop = Math.floor(standingFrame.h * 0.55);
    // 工程師保留頭盔，機器人只動天線，其餘人物只取軀幹中段的呼吸變化。
    const [from, to] = id === 'eng' ? [15, standingFrame.h] :
      id === 'robot' ? [0, 10] : [torsoTop, torsoTop + 4];
    finished[idleFrame + 1] = { ...standingFrame, pixels: standingFrame.pixels.map((q, i) => {
      const y = Math.floor(i / standingFrame.w);
      return y >= from && y < to ? pixel(breath, i % standingFrame.w, y) : q;
    }) };
    for (const floor of id === 'eng' ? Object.keys(lights) : [homes[id]]) {
      const colorize = (q) => rgbToHex(tint(id === 'robot' ? q.map((value) => value * 0.85) : q, lights[floor]));
      variants.push({ id, floor, ink: colorize(ink), frames: finished.map(({ w, h, pixels }) => ({
        w, h, pixels: pixels.map((q) => q && colorize(q)),
      })) });
    }
  }
  const { samples, extra } = quantize(variants);
  const sheets = {};
  for (const { id, floor, frames, ink } of variants) {
    sheets[id] ??= {};
    const inkIndex = samples.get(ink).index;
    sheets[id][floor] = frames.map((frame) => {
      const { w, h, pixels } = frame;
      const indices = pixels.map((hex, i) => {
        if (!hex) return 255;
        const { index } = samples.get(hex);
        return index < BG.length && neighbors(frame, i, cardinal).includes(null) ? inkIndex : index;
      });
      return { w, h, packed: packBytes(indices) };
    });
  }
  const palette = 'export const ACTOR_COLORS = ' + JSON.stringify(extra, null, 2) + ';\n';
  const sprites = 'export const ACTOR_SHEETS = ' + JSON.stringify(sheets, null, 2) + ';\n';
  const manifest = { sources, outputs: { palette: sha256(palette), sprites: sha256(sprites) },
    colors: extra.length, maxError: Math.max(...[...samples.values()].map(({ error }) => error)) };
  return { 'src/art/actor-colors.js': palette, 'src/art/actors.js': sprites,
    'art/actors-manifest.json': JSON.stringify(manifest, null, 2) + '\n' };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const outputs = buildActors();
    for (const [path, value] of Object.entries(outputs)) {
      const temp = new URL(path + '.' + process.pid + '.tmp', root);
      try {
        fs.writeFileSync(temp, value, { flag: 'wx' });
        fs.renameSync(temp, new URL(path, root));
      } finally {
        fs.rmSync(temp, { force: true });
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
