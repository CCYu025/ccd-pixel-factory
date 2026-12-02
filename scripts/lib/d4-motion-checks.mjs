import { parentPort, workerData } from 'node:worker_threads';
import { createCompositor } from '../../src/d4/compose.js';
import { B1_CELLS, B2_GLASS, L, RAIN, TURN } from '../../src/d4/layout.js';
import { drawPhoto, PHOTO_KINDS } from '../../src/d4/photos.js';
import { createD4World, rnd } from '../../src/d4/state.js';
import { RGB } from '../../src/palette-d4.js';
import { W, getIndices } from '../../src/art/bg-plate.js';
import { DIM, OFF } from '../../src/art/bg-light.js';

const FPS = 12;
const TAU = 2 * Math.PI;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function turnAngles(frame) {
  const { cx, cy, a, b } = TURN;
  const angles = [];
  for (let y = cy - b; y <= cy + b; y++) for (let x = cx - a; x <= cx + a; x++) {
    const p = y * W + x;
    const shade = frame[p - W] === 55 ? [55, 47, 33] : [22, 34, 22];
    if (![0, 1, 2].every((row) => [-2, -1, 0, 1, 2].every((dx) =>
      frame[p + (row - 1) * W + dx] === shade[row === 0 && dx > 0 ? 1 : row]))) continue;
    const nx = (x - cx) / a;
    const ny = (y - cy) / b;
    if (Math.abs(nx) > 0.85 || Math.abs(nx * nx + ny * ny - 1) > 0.13) continue;
    // x 的解析度高於 y。上下半圈由 y 判定，角度由 x 反推。
    angles.push(Math.sign(ny) * Math.acos(nx));
  }
  return angles;
}

export function checkTurnRate(doc, render) {
  const limit = 0.02; // rad/s
  const varianceLimit = 0.01; // rad²/s²
  const out = {};
  for (const state of ['run', 'slow']) {
    const seg = doc.segments.find((s) => s.state === state && s.to - s.from >= 9);
    const angles = Array.from({ length: 9 * FPS }, (_, i) => turnAngles(render(seg.to - 9 + i / FPS).indices));
    const measure = (gap) => {
      const rates = [];
      for (let i = 0; i + gap < angles.length; i++) {
        const first = angles[i];
        const second = angles[i + gap];
        for (const angle of first) {
          // 只接受同半圈內互相唯一配對的零件。
          const near = second.filter((next) => Math.sign(next) === Math.sign(angle) && Math.abs(wrap(next - angle)) < 0.4);
          if (near.length !== 1 || first.filter((prev) => Math.abs(wrap(near[0] - prev)) < 0.4).length !== 1) continue;
          rates.push(wrap(near[0] - angle) * FPS / gap);
        }
      }
      return rates.sort((a, b) => a - b);
    };
    const rates = measure(3);
    const adjacent = measure(1);
    const mean = adjacent.reduce((sum, rate) => sum + rate, 0) / adjacent.length;
    const variance = adjacent.reduce((sum, rate) => sum + (rate - mean) ** 2, 0) / adjacent.length;
    out[state] = { rate: rates[rates.length >> 1] ?? 0, n: rates.length, adjacent: adjacent.length, variance };
  }
  const delta = Math.abs(out.run.rate - out.slow.rate);
  const varianceDelta = Math.abs(out.run.variance - out.slow.variance);
  return {
    pass: out.run.n >= 20 && out.slow.n >= 20 && out.run.rate > 0 && out.slow.rate > 0 && delta < limit &&
      out.run.adjacent >= 20 && out.slow.adjacent >= 20 && varianceDelta < varianceLimit,
    detail: `run ${out.run.rate.toFixed(4)} rad/s（${out.run.n} 條軌跡），slow ${out.slow.rate.toFixed(4)} rad/s（${out.slow.n} 條軌跡），差 ${delta.toFixed(4)}，須小於 ${limit} rad/s；相鄰格角速度變異度 run ${out.run.variance.toFixed(4)}、slow ${out.slow.variance.toFixed(4)}，差 ${varianceDelta.toFixed(4)}，須小於 ${varianceLimit} rad²/s²`,
  };
}

const rectOf = (g) => ({ x: 0, y: 0, w: g.x1 - g.x0, h: g.y1 - g.y0 });
const photoBackground = (y, h) => [13, 19, 13, 3][Math.floor(4 * y / h)];

function partOutline(kind, x, y) {
  const disc = (dx, dy, r) => dx * dx + dy * dy <= r * r + r * 0.6;
  const rect = (left, top, right, bottom) => left <= x && x <= right && top <= y && y <= bottom;
  switch (kind) {
    case 0: return disc(x, y, 10) || disc(x - 1, y - 1, 10);
    case 1: return Math.abs(y) <= 9 && Math.abs(x) <= 11 - Math.round(Math.max(0, Math.abs(y) - 4) * 2.2);
    case 2: return rect(-15, -6, -8, 5) || rect(-7, -3, 14, 2);
    case 3: return rect(-16, -10, 14, 8) || rect(-15, -9, 15, 9);
    case 4: return disc(x, y, 9) || ((Math.abs(x) <= 1 && Math.abs(Math.abs(y) - 10) <= 1) ||
      (Math.abs(y) <= 1 && Math.abs(Math.abs(x) - 10) <= 1) ||
      (Math.abs(Math.abs(x) - 7) <= 1 && Math.abs(Math.abs(y) - 7) <= 1));
    case 5: return rect(-16, -4, 14, 3) || rect(-15, -3, 15, 4);
    default: throw new Error(`缺少照片輪廓 ${kind}`);
  }
}

// 固定的零件像素樣板，相對中心左 16、上 11；點代表背景，字母對應材質色。
const PART_COLORS = { o: 3, s: 8, m: 27, l: 33, r: 47, g: 55 };
const PART_ROWS = [
  `................................
..............mmmmm.............
...........mmmmmmmmmmm..........
..........mmmmlllllmmmm.........
.........mmmlllllllllmmm........
........mmmrrrrrllllllmmm.......
.......mmmrglllllllllllmmm......
.......mmrlllllooollllllmms.....
.......mmllllooooooollllmms.....
......mmlllllooooooolllllmm.....
......mmllllooooooooollllmms....
......mmllllooooooooollllmms....
......mmllllooooooooollllmms....
......mmlllllooooooolllllmms....
.......mmllllooooooollllmmss....
.......mmllllllooollllllmms.....
.......mmmlllllllllllllmmms.....
........mmmlllllllllllmmmss.....
.........mmmlllllllllmmmss......
..........mmmmlllllmmmmss.......
...........mmmmmmmmmmmss........
............ssmmmmmssss.........
...............sssss............`,
  `................................
................................
................l...............
..............lllll.............
............lllllllll...........
.........lllllllllllllll........
.......glllllllooollllllll......
.....mrrrrrrmooooooommmmmmmm....
.....mmmmmmmooooooooommmmmmm....
.....mmmmmmmooooooooommmmmmm....
.....mmmmmmooooooooooommmmmm....
.....mmmmmmooooooooooommmmmm....
.....mmmmmmooooooooooommmmmm....
.....mmmmmmmooooooooommmmmmm....
.....mmmmmmmooooooooommmmmmm....
.....mmmmmmmmooooooommmmmmmm....
.......mmmmmmmmooommmmmmmm......
.........mmmmmmmmmmmmmmm........
............mmmmmmmmm...........
..............mmmmm.............
................m...............
................................
................................`,
  `................................
................................
................................
................................
................................
.llllllll.......................
.llglllll.......................
.mmmmmmmm.......................
.mmmmmmmmrrrrrrrrrrrrrrrrrrrrrr.
.mmmmmmmmllmllmllmllmllmllmllll.
.mmmmmmmmllmllmllmllmllmllmllll.
.mmmmmmmmllmllmllmllmllmllmllll.
.mmmmmmmmllmllmllmllmllmllmllll.
.mmmmmmmmllmllmllmllmllmllmllll.
.mmmmmmmm.......................
.mmmmmmmm.......................
.mmmmmmmm.......................
................................
................................
................................
................................
................................
................................`,
  `................................
lrrrrrrrrllllllllllllllllllllll.
llllllllllllllllllllllllllllllls
mmgmmmmmmmmmmmmmmmmmmmmmmmmmmmms
mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmms
mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmms
mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmms
mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmms
mmmmmmmooommmmmmmmmmmooommmmmmms
mmmmmmooooommmmmmmmmooooommmmmms
mmmmmooooooommmmmmmooooooommmmms
mmmmmooooooommmmmmmooooooommmmms
mmmmmooooooommmmmmmooooooommmmms
mmmmmmooooommmmmmmmmooooommmmmms
mmmmmmmooommmmmmmmmmmooommmmmmms
mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmms
mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmms
mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmms
mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmms
mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmms
.sssssssssssssssssssssssssssssss
................................
................................`,
  `...............lll..............
...............lll..............
..............mmmmm.............
........lll.mmmmmmmmm.lll.......
........llmmmmmmmmmmmmmll.......
........lmmmrmmlllmmmmmml.......
.........mmgmlllllllmmmm........
........mmmmlllllllllmmmm.......
........mmmlllllllllllmmm.......
.......mmmmllllooollllmmmm......
.....llmmmllllooooollllmmmll....
.....llmmmllllooooollllmmmll....
.....llmmmllllooooollllmmmll....
.......mmmmllllooollllmmmm......
........mmmlllllllllllmmm.......
........mmmmlllllllllmmmm.......
.........mmmmlllllllmmmm........
........lmmmmmmlllmmmmmml.......
........llmmmmmmmmmmmmmll.......
........lll.mmmmmmmmm.lll.......
..............mmmmm.............
...............lll..............
...............lll..............`,
  `................................
................................
................................
................................
................................
................................
................................
mmgggggggggggggggggggggggggggmm.
mmrrrrrrrrrrrrrrrrrrrrrrrrrrrmms
mmlllllllllllllllllllllllllllmms
mmlllllllllllllllllllllllllllmms
mmlllllllllllllllllllllllllllmms
mmlllllllllllllllllllllllllllmms
mmlllllllllllllllllllllllllllmms
mmlllllllllllllllllllllllllllmms
.sssssssssssssssssssssssssssssss
................................
................................
................................
................................
................................
................................
................................`,
].map((part) => part.split('\n'));

export function checkPhotoShapes() {
  let frames = 0;
  let bad = 0;
  let first;
  const palettes = new Set([3, 8, 27, 33, 47, 55]);
  for (const [name, glasses, jxMax, jyMax] of [['B1', B1_CELLS, 3, 2], ['B2', [B2_GLASS], 4, 1]]) {
    for (const glass of glasses) {
      const rect = rectOf(glass);
      const { w, h } = rect;
      for (let kind = 0; kind < PHOTO_KINDS; kind++) for (let jx = -jxMax; jx <= jxMax; jx++) for (let jy = -jyMax; jy <= jyMax; jy++) {
        const photo = new Uint8Array(w * h);
        drawPhoto(photo, w, rect, kind, jx, jy);
        frames++;
        let foreground = 0;
        let stray = 0;
        let structure = 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const c = photo[y * w + x];
          const dx = x - (w >> 1) - jx;
          const dy = y - (h >> 1) - jy;
          const expected = PART_COLORS[PART_ROWS[kind][dy + 11]?.[dx + 16]] ?? photoBackground(y, h);
          if (c !== expected) structure++;
          if (c === photoBackground(y, h)) continue;
          foreground++;
          if (!palettes.has(c) || !partOutline(kind, dx, dy)) stray++;
        }
        if (foreground > 0 && stray === 0 && structure === 0) continue;
        bad++;
        first ??= `${name} kind=${kind} jitter=(${jx},${jy})，輪廓外或未允許像素 ${stray}，前景 ${foreground}，結構不符 ${structure} 像素`;
      }
    }
  }
  return { pass: bad === 0, detail: bad ? `${bad}/${frames} 組失敗，首例 ${first}` : `${frames} 組照片符合背景色帶、零件輪廓與固定內部像素樣板` };
}

export function checkAnnotation(doc, render) {
  const { period, boxAt } = doc.annotate;
  if (!(period > boxAt && boxAt > 0 && period <= doc.cycle)) return { pass: false, detail: 'B2 週期或 boxAt 無效' };
  const { w, h } = rectOf(B2_GLASS);
  const { x0, y0 } = B2_GLASS;
  let frames = 0;
  let changes = 0;
  let prior;
  let firstBad;
  for (let cycle = 0; cycle * period < doc.cycle; cycle++) {
    const photo = new Uint8Array(w * h);
    const rawX = Math.floor(rnd(doc.seed, cycle, 6) * 9) - 4;
    const jx = (rawX & 1) === (cycle & 1) ? rawX : rawX + (rawX === 4 ? -1 : 1);
    const jy = Math.floor(rnd(doc.seed, cycle, 7) * 3) - 1;
    drawPhoto(photo, w, { x: 0, y: 0, w, h }, Math.floor(rnd(doc.seed, cycle, 8) * PHOTO_KINDS), jx, jy);
    if (prior && photo.some((color, i) => color !== prior[i])) changes++;
    prior = photo;
    const bx = (w >> 1) + jx - 19;
    const by = (h >> 1) + jy - 13;
    const boxed = photo.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if ((x >= bx && x < bx + 38 && (y === by || y === by + 25)) ||
          (y >= by && y < by + 26 && (x === bx || x === bx + 37))) boxed[y * w + x] = 52;
    }
    const start = cycle * period;
    const offsets = new Set([0, boxAt, ...Array.from({ length: Math.ceil(period * FPS) }, (_, i) => i / FPS)]);
    const edgeFrames = 6;
    for (let i = -edgeFrames; i <= edgeFrames; i++) {
      const offset = boxAt + i / 60;
      if (offset >= 0 && offset < period) offsets.add(offset);
    }
    for (let i = 1; i <= edgeFrames; i++) if (period - i / 60 > 0) offsets.add(period - i / 60);
    for (const offset of offsets) {
      const t = start + offset;
      const frame = render(t).indices;
      const expected = offset < boxAt ? photo : boxed;
      frames++;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const want = expected[y * w + x];
        const got = frame[(y0 + y) * W + x0 + x];
        if (got !== want) firstBad ??= `t=${t.toFixed(3)}，(${x},${y}) 預期色 ${want}、實際 ${got}`;
      }
    }
  }
  return { pass: !firstBad && changes === Math.ceil(doc.cycle / period) - 1, detail: firstBad ?? `${frames} 格，依週期換圖 ${changes} 次，boxAt 前後與週期尾端加密至 60fps，黃框依時序完整出現` };
}

export function motionRenderer(doc, numbers) {
  return createCompositor({ doc, world: createD4World({ doc, numbers }) }).render;
}

const lin = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = RGB.map(([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b));

function lightMeter(bounds, block) {
  const { x0, y0, x1, y1 } = bounds;
  const cols = x1 - x0;
  const rows = y1 - y0;
  const stride = cols + 1;
  const integral = new Float64Array(stride * (rows + 1));
  let peak = { delta: 0 };
  return {
    sample(old, now, oldBase, nowBase, t) {
      for (let y = 0; y < rows; y++) {
        let sum = 0;
        const start = (y0 + y) * W + x0;
        const row = (y + 1) * stride;
        for (let x = 0; x < cols; x++) {
          const p = start + x;
          if (old[p] !== now[p] || oldBase[p] !== nowBase[p]) {
            sum += luminance[now[p]] - luminance[nowBase[p]] - (luminance[old[p]] - luminance[oldBase[p]]);
          }
          integral[row + x + 1] = sum + integral[row - stride + x + 1];
        }
      }
      for (let y = block; y <= rows; y++) for (let x = block; x <= cols; x++) {
        const p = y * stride + x;
        const q = p - block * stride;
        const delta = Math.abs(integral[p] - integral[p - block] - integral[q] + integral[q - block]) / (block * block);
        if (delta > peak.delta) peak = { delta, t, x: x0 + x - block, y: y0 + y - block };
      }
    },
    peak: () => peak,
  };
}

export function checkAmbient(doc, numbers, render) {
  const dry = { ...doc, ambient: { ...doc.ambient, rainStreaks: 0 } };
  const dryWorld = createD4World({ doc: dry, numbers });
  const dryComp = createCompositor({ doc: dry, world: dryWorld });
  const windows = dryComp.info.windowPixels;
  const base = getIndices();
  const levels = [base, DIM, OFF];
  const windowStates = windows.map(() => ({ level: 0, stable: 0, transitions: 0 }));
  let missingDim;
  const windowLevel = (pixels, frame) => levels.findIndex((table, level) =>
    pixels.every((p) => frame[p] === (level === 0 ? table[p] : table[base[p]])));
  const machine = {
    x0: L.feeder.x0, y0: L.feeder.y0,
    x1: L.binNg.x1, y1: Math.max(L.binOk.y1, L.conveyor.y1, L.feeder.y1),
  };
  // ADR 0003：先 2×2 平均縮半，再量 5×5。原解析度的 10×10 平均等價，
  // 並掃描每個起點，含落在縮半格線之間的區塊。
  const skyMeter = lightMeter(RAIN, 10);
  const machineMeter = lightMeter(machine, 10);
  const colors = new Set();
  const speedLimit = 70;
  const columns = new Uint16Array(W);
  for (let i = 0; i < doc.ambient.rainStreaks; i++) columns[Math.floor(rnd(doc.seed, i, 10) * W)]++;
  const tops = new Int16Array(W);
  const bottoms = new Int16Array(W);
  const priorTop = new Int16Array(W).fill(-1);
  const priorBottom = new Int16Array(W);
  let speedSamples = 0;
  let maxAdvance = 0;
  const fps = 60;
  const windowFrames = Math.ceil(2 * windows.length * doc.ambient.windowEvery * fps);
  const weatherFrames = Math.ceil(doc.cycle * fps);
  let last;
  let lastDry;
  let lastClearParts;
  let mostWindows = 0;
  let changed = 0;
  let firstWindow;
  let mostRainPixels = 0;
  const changingWindows = new Set();
  for (let i = 0; i <= Math.max(windowFrames, weatherFrames); i++) {
    const t = i / fps;
    const clear = dryComp.render(t).indices;
    if (i <= weatherFrames) {
      const frame = render(t).indices;
      let rainPixels = 0;
      tops.fill(-1);
      for (let p = RAIN.y0 * W; p < RAIN.y1 * W; p++) {
        if (frame[p] === clear[p]) continue;
        colors.add(frame[p]);
        const x = p % W;
        if (columns[x] === 1) {
          const y = Math.floor(p / W);
          if (tops[x] === -1) tops[x] = y;
          bottoms[x] = y;
        }
        rainPixels++;
      }
      mostRainPixels = Math.max(mostRainPixels, rainPixels);
      for (let x = 0; x < W; x++) {
        if (tops[x] < 0 || priorTop[x] < 0 || bottoms[x] < priorTop[x] ||
            bottoms[x] - tops[x] !== 2 || priorBottom[x] - priorTop[x] !== 2) continue;
        // 兩格皆完整顯示三像素雨絲時，直接量同一條雨絲頂端的位移。
        maxAdvance = Math.max(maxAdvance, tops[x] - priorTop[x]);
        speedSamples++;
      }
      priorTop.set(tops);
      priorBottom.set(bottoms);
      const clearParts = dryComp.render(t, { omitParts: true }).indices;
      if (last) {
        skyMeter.sample(last, frame, lastDry, clear, t);
        machineMeter.sample(lastDry, clear, lastClearParts, clearParts, t);
      }
      lastClearParts = clearParts;
      last = frame;
    }
    if (lastDry) {
      let count = 0;
      windows.forEach((pixels, id) => {
        if (!pixels.some((p) => lastDry[p] !== clear[p])) return;
        const record = windowStates[id];
        const level = windowLevel(pixels, clear);
        if (level === 0 || level === 2) {
          if (record.level !== 1 || level === record.stable) missingDim ??= { t, id };
          record.stable = level;
          record.transitions++;
        } else if (level !== 1 || record.level === 1) missingDim ??= { t, id };
        record.level = level;
        changingWindows.add(id);
        count++;
      });
      if (count) changed++;
      if (count > 1) firstWindow ??= t;
      mostWindows = Math.max(count, mostWindows);
    } else {
      windows.forEach((pixels, id) => {
        const level = windowLevel(pixels, clear);
        if (level === 2 || level === -1) missingDim ??= { t, id };
        windowStates[id].level = level;
      });
    }
    lastDry = clear;
  }
  const peakText = ({ delta, t, x, y }) => `${delta.toFixed(5)}（t=${t?.toFixed(3)}，${x},${y}）`;
  const sky = skyMeter.peak();
  const parts = machineMeter.peak();
  const { rainStreaks, rainStreaksMax, rainLen } = doc.ambient;
  const streakLimit = 100;
  const lengthLimit = 3;
  const pixelLimit = 300;
  // 固定白名單：底色 OKLab L ≤ 0.50，向上選 ΔL 0.03–0.12 色相最接近的一階，
  // 且亮化後 L ≤ 0.52。色位 36、37 的 L 均超過 0.55。
  const allowed = new Set([1, 2, 4, 5, 6, 8, 11, 12, 16, 17, 18, 19, 20, 22, 24, 25, 28, 30, 32, 33]);
  const speeds = doc.ambient.rainSpeed;
  const configuredSpeed = speeds.length === 2 && speeds.every((speed) => Number.isFinite(speed) && speed > 0 && speed <= speedLimit);
  const advanceLimit = Math.ceil(speedLimit / fps);
  const invalid = [...colors].filter((color) => !allowed.has(color));
  return {
    flash: { pass: sky.delta < 0.1 && parts.delta < 0.1, detail: `60fps、縮半後 5×5 區塊最大亮度差：雨絲 ${peakText(sky)}、零件 ${peakText(parts)}，須小於 0.1` },
    windows: { pass: windows.length > 0 && changingWindows.size === windows.length && mostWindows <= 1 && !missingDim &&
      windowStates.every(({ transitions }) => transitions >= 2), detail: `連續 ${Math.max(windowFrames, weatherFrames) + 1} 格，${changed} 次變化（${changingWindows.size}/${windows.length} 個窗戶），最多同時 ${mostWindows} 格${firstWindow === undefined ? '' : `，首例 t=${firstWindow}`}；${missingDim ? `窗 ${missingDim.id} 於 t=${missingDim.t} 未依序經過 DIM` : '每次亮滅均經過 DIM'}` },
    rain: { pass: Number.isInteger(rainStreaks) && rainStreaks > 0 && Number.isInteger(rainStreaksMax) && rainStreaks <= rainStreaksMax &&
      rainStreaksMax <= streakLimit && Number.isInteger(rainLen) && rainLen > 0 && rainLen <= lengthLimit && mostRainPixels <= pixelLimit && colors.size > 0 && invalid.length === 0 &&
      configuredSpeed && speedSamples > 0 && maxAdvance <= advanceLimit,
      detail: `雨絲 ${rainStreaks} 條（設定上限 ${rainStreaksMax}、規格上限 ${streakLimit}），長度 ${rainLen}/${lengthLimit}，單格雨絲像素最多 ${mostRainPixels}/${pixelLimit}，實際色位 ${[...colors].sort((a, b) => a - b).join('、')}，未允許色位 ${invalid.join('、') || '無'}；白名單為天空既有允許色中符合 OKLab L ≤ 0.50 的底色向上選 ΔL 0.03–0.12、色相最接近且 L ≤ 0.52 的輸出；雨速設定 ${speeds.join('–')}，上限 ${speedLimit} px/s；${speedSamples} 組相鄰格中完整雨絲的最大下移距離 ${maxAdvance}/${advanceLimit} px` },
  };
}

if (workerData?.d4Ambient) {
  const { doc, numbers } = workerData.d4Ambient;
  parentPort.postMessage(checkAmbient(doc, numbers, motionRenderer(doc, numbers)));
}
