import { parentPort, workerData } from 'node:worker_threads';
import { createCompositor } from '../../src/d4/compose.js';
import { B1_CELLS, B2_GLASS, L, RAIN } from '../../src/d4/layout.js';
import { drawPhoto, PHOTO_KINDS } from '../../src/d4/photos.js';
import { createD4World, rnd } from '../../src/d4/state.js';
import { patrolFlicker } from './d4-patrol-checks.mjs';
import { actorLight } from './d4-actor-checks.mjs';
import { PALETTE, RGB, STEEL } from '../../src/palette-d4.js';
import { W, getIndices } from '../../src/art/bg-plate.js';
import { DIM, OFF, getMask } from '../../src/art/bg-light.js';

const FPS = 12;
const TAU = 2 * Math.PI;
const TURN = { cx: 455, cy: 192, a: 112, b: 9 };
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function turnRings(frame, base) {
  const { cx, cy, a, b } = TURN;
  const points = new Set();
  for (let y = cy - b - 6; y <= cy + b + 6; y++) for (let x = cx - a - 10; x <= cx + a + 10; x++) {
    const p = y * W + x;
    if (frame[p] !== base[p]) points.add(p);
  }
  const rings = [];
  while (points.size) {
    const p = points.values().next().value;
    points.delete(p);
    const component = [p];
    for (let i = 0; i < component.length; i++) {
      for (const d of [-1, 1, -W, W]) if (points.delete(component[i] + d)) component.push(component[i] + d);
    }
    const xs = component.map((i) => i % W);
    const ys = component.map((i) => Math.floor(i / W));
    const minX = Math.min(...xs); const maxX = Math.max(...xs);
    const minY = Math.min(...ys); const maxY = Math.max(...ys);
    if (maxX - minX !== 19 || maxY - minY !== 11) continue;
    const nx = (Math.ceil((minX + maxX) / 2) - cx) / a;
    const ny = (Math.ceil((minY + maxY) / 2) - cy) / b;
    if (Math.abs(nx) > 0.85 || Math.abs(nx * nx + ny * ny - 1) > 0.13) continue;
    const highlight = component.filter((i) => frame[i] === 74 || frame[i] === 75)
      .map((i) => (Math.floor(i / W) - minY) * 20 + i % W - minX).sort((a, b) => a - b).join(',');
    rings.push({ angle: Math.sign(ny) * Math.acos(nx), x: minX + 10, y: minY + 6, highlight });
  }
  return rings;
}

export function checkTurnRate(doc, render) {
  const limit = 0.02; // rad/s
  const meanGapLimit = 0.05; // rad/s
  const varianceLimit = 0.01; // rad²/s²
  const out = {};
  for (const state of ['run', 'slow']) {
    const seg = doc.segments.find((s) => s.state === state && s.to - s.from >= 9);
    const angles = Array.from({ length: 9 * FPS }, (_, i) => {
      const t = seg.to - 9 + i / FPS;
      return turnRings(render(t).indices, render(t, { omitParts: true }).indices).map(({ angle }) => angle);
    });
    const measure = (gap) => {
      const rates = [];
      const maxDisplacement = gap === 1 ? 0.15 : 0.4;
      for (let i = 0; i + gap < angles.length; i++) {
        const first = angles[i];
        const second = angles[i + gap];
        for (const angle of first) {
          // 只接受同半圈內互相唯一配對的零件。
          const near = second.filter((next) => Math.sign(next) === Math.sign(angle) && Math.abs(wrap(next - angle)) < maxDisplacement);
          if (near.length !== 1 || first.filter((prev) => Math.abs(wrap(near[0] - prev)) < maxDisplacement).length !== 1) continue;
          rates.push(wrap(near[0] - angle) * FPS / gap);
        }
      }
      return rates.sort((a, b) => a - b);
    };
    const rates = measure(3);
    const adjacent = measure(1);
    const mean = adjacent.reduce((sum, rate) => sum + rate, 0) / adjacent.length;
    const variance = adjacent.reduce((sum, rate) => sum + (rate - mean) ** 2, 0) / adjacent.length;
    out[state] = { rate: rates[rates.length >> 1] ?? 0, n: rates.length, adjacent: adjacent.length, mean, variance };
  }
  const delta = Math.abs(out.run.rate - out.slow.rate);
  const meanGaps = [out.run, out.slow].map(({ rate, mean }) => Math.abs(rate - mean));
  const varianceDelta = Math.abs(out.run.variance - out.slow.variance);
  return {
    pass: out.run.n >= 20 && out.slow.n >= 20 && out.run.rate > 0 && out.slow.rate > 0 && delta < limit &&
      out.run.adjacent >= 20 && out.slow.adjacent >= 20 && varianceDelta < varianceLimit && meanGaps.every((gap) => gap < meanGapLimit),
    detail: `run ${out.run.rate.toFixed(4)} rad/s（${out.run.n} 條軌跡），slow ${out.slow.rate.toFixed(4)} rad/s（${out.slow.n} 條軌跡），差 ${delta.toFixed(4)}，須小於 ${limit} rad/s；相鄰格角速度變異度 run ${out.run.variance.toFixed(4)}、slow ${out.slow.variance.toFixed(4)}，差 ${varianceDelta.toFixed(4)}，須小於 ${varianceLimit} rad²/s²；相鄰格平均與三格中位角速度之差 run ${meanGaps[0].toFixed(4)}、slow ${meanGaps[1].toFixed(4)}，須小於 ${meanGapLimit} rad/s`,
  };
}

function checkRingHighlights(render) {
  const mask = getMask();
  const inCone = ({ x, y }) => {
    const zone = mask[(y - 16) * W + x];
    return zone >= 2 && zone <= 6;
  };
  const fps = 24;
  let compared = 0;
  let lit = 0;
  for (const start of [12, 35, 62, 82]) {
    let previous = [];
    for (let i = 0; i <= fps * 2; i++) {
      const t = start + i / fps;
      const current = turnRings(render(t).indices, render(t, { omitParts: true }).indices);
      for (const ring of current) {
        const near = (other) => Math.abs(wrap(ring.angle - other.angle)) < 0.15;
        const matches = previous.filter(near);
        if (matches.length !== 1) continue;
        const before = matches[0];
        if (current.filter((other) => Math.abs(wrap(before.angle - other.angle)) < 0.15).length !== 1) continue;
        // 進出固定光錐會切換明暗，只比較同一照明條件的相鄰格。
        if (inCone(ring) !== inCone(before)) continue;
        compared++;
        if (inCone(ring)) lit++;
        if (ring.highlight !== before.highlight) {
          return { pass: false, detail: `t=${t.toFixed(3)} 環高光相對位置 ${before.highlight || '無'} → ${ring.highlight || '無'}` };
        }
      }
      previous = current;
    }
  }
  return { pass: compared > 0 && lit > 0, detail: `相鄰格比較 ${compared} 對轉盤環（${lit} 對在光錐內）` };
}

export function checkRingCoverage(render) {
  // 固定示範時間與工件數。這批 20×12 樣本的完整金屬面應遠高於每顆 60 像素。
  const samples = [[12, 10], [16, 10], [18, 10], [28, 8], [35, 3], [40, 2], [48, 3], [82, 10]];
  const measurements = samples.map(([t, parts]) => {
    const { indices } = render(t);
    let steel = 0;
    for (let y = 177; y <= 206; y++) for (let x = 333; x <= 576; x++) {
      const color = indices[y * 960 + x];
      if (color >= 64 && color <= 75) steel++;
    }
    return { t, average: steel / parts };
  });
  const highlights = checkRingHighlights(render);
  return {
    pass: highlights.pass && measurements.every(({ average }) => average >= 110),
    detail: '固定樣本每顆轉盤工件至少 110 個物件灰像素，實測 ' +
      measurements.map(({ t, average }) => `t=${t}：${average.toFixed(1)}`).join('、') + '；' + highlights.detail,
  };
}
const rectOf = (g) => ({ x: 0, y: 0, w: g.x1 - g.x0, h: g.y1 - g.y0 });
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

export function checkConeContinuity(render) {
  const samples = [[12, 'run'], [16, 'run'], [35, 'slow']];
  const results = samples.map(([t, state]) => measureConeContinuity(render, t, state));
  return { pass: results.every(({ pass }) => pass), detail: results.map(({ detail }) => detail).join('；') };
}

function measureConeContinuity(render, t, state) {
  const limit = 0.15;
  const steelStart = PALETTE.indexOf(STEEL[0]);
  const { indices, info } = render(t);
  const plate = L.turntable;
  const results = L.cameras.map(({ id, ring, cone: [a, b, c, d] }) => {
    const top = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const bottom = [(c[0] + d[0]) / 2, (c[1] + d[1]) / 2];
    // 略過燈罩的亮邊，沿光錐中軸往下取樣至盤面上緣。
    // 中央燈罩的底圖亮邊比橢圓下緣再低兩列。
    const headEdge = ring.cy + ring.ry;
    const start = Math.max(Math.ceil(top[1]), headEdge + (id === 2 ? 3 : 0));
    let previous;
    let pairs = 0;
    let maxDrop = 0;
    let edge;
    for (let y = start; y <= Math.floor(bottom[1]); y++) {
      const u = (y - top[1]) / (bottom[1] - top[1]);
      const x = Math.round(top[0] + u * (bottom[0] - top[0]));
      if (((x - plate.cx) / plate.rx) ** 2 + ((y - plate.cy) / plate.ry) ** 2 <= 1) break;
      const color = indices[y * W + x];
      if (color >= steelStart && color < steelStart + STEEL.length) {
        previous = undefined;
        continue;
      }
      const current = luminance[color];
      if (previous !== undefined) {
        pairs++;
        const drop = previous - current;
        if (drop > maxDrop) {
          maxDrop = drop;
          edge = [x, y];
        }
      }
      previous = current;
    }
    return { id, pairs, maxDrop, edge };
  });
  return {
    pass: info.state === state && results.length === 5 &&
      results.every(({ pairs, maxDrop }) => pairs > 0 && maxDrop < limit),
    detail: 't=' + t + '（' + info.state + '），五道光錐中心線的相鄰非工件像素對與最大向下亮度降幅（須小於 ' + limit + '）｜' +
      results.map(({ id, pairs, maxDrop, edge }) =>
        '光錐 ' + id + '：' + pairs + ' 對，' + maxDrop.toFixed(5) + (edge ? '（' + edge.join('、') + '）' : '')).join('；'),
  };
}

function lightMeter(bounds, block) {
  const { x0, y0, x1, y1 } = bounds;
  const cols = x1 - x0;
  const rows = y1 - y0;
  const stride = cols + 1;
  const integral = new Float64Array(stride * (rows + 1));
  let peak = { delta: 0 };
  return {
    sample(old, now, oldBase, nowBase, t, lightingCut = false) {
      for (let y = 0; y < rows; y++) {
        let sum = 0;
        const start = (y0 + y) * W + x0;
        const row = (y + 1) * stride;
        for (let x = 0; x < cols; x++) {
          const p = start + x;
          if (old[p] !== now[p] || oldBase[p] !== nowBase[p]) {
            const oldBackground = lightingCut ? nowBase[p] : oldBase[p];
            const oldLayer = old[p] === oldBase[p] ? 0 : luminance[old[p]] - luminance[oldBackground];
            sum += luminance[now[p]] - luminance[nowBase[p]] - oldLayer;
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

export function checkAmbient(doc, numbers, render, formal) {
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
  let lastStopped;
  let mostWindows = 0;
  let changed = 0;
  let firstWindow;
  let mostRainPixels = 0;
  const changingWindows = new Set();
  for (let i = 0; i <= Math.max(windowFrames, weatherFrames); i++) {
    const t = i / fps;
    const clear = dryComp.render(t, { omitActors: true }).indices;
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
      const clearParts = dryComp.render(t, { omitParts: true, omitActors: true }).indices;
      const stopped = dryWorld.at(t).state === 'stop';
      if (last) {
        skyMeter.sample(last, frame, lastDry, clear, t);
        // 停機切換前後以同一底色比較零件，排除一次性的光源變化。
        machineMeter.sample(lastDry, clear, lastClearParts, clearParts, t, stopped !== lastStopped);
      }
      lastClearParts = clearParts;
      lastStopped = stopped;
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
  const idleBudget = 0.06;
  const idlePeaks = actorLight(doc, render);
  const actors = Math.max(...Object.values(idlePeaks));
  const idleDetail = Object.entries(idlePeaks).map(([id, delta]) => id + " " + delta.toFixed(5)).join("、");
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
    patrolFlicker: formal ? patrolFlicker(formal, motionRenderer(formal, numbers)) : patrolFlicker(doc, render),
    patrolFlickerDemo: patrolFlicker(doc, render, doc.cycle),
    flash: { pass: sky.delta < 0.1 && parts.delta < 0.1 && actors < 0.1 && actors < idleBudget, detail: `60fps、縮半後 5×5 區塊最大亮度差：雨絲 ${peakText(sky)}、零件 ${peakText(parts)}、人物 ${actors.toFixed(5)}，須小於 0.1。待機預算 < ${idleBudget}：${idleDetail}` },
    windows: { pass: windows.length > 0 && changingWindows.size === windows.length && mostWindows <= 1 && !missingDim &&
      windowStates.every(({ transitions }) => transitions >= 2), detail: `連續 ${Math.max(windowFrames, weatherFrames) + 1} 格，${changed} 次變化（${changingWindows.size}/${windows.length} 個窗戶），最多同時 ${mostWindows} 格${firstWindow === undefined ? '' : `，首例 t=${firstWindow}`}；${missingDim ? `窗 ${missingDim.id} 於 t=${missingDim.t} 未依序經過 DIM` : '每次亮滅均經過 DIM'}` },
    rain: { pass: Number.isInteger(rainStreaks) && rainStreaks > 0 && Number.isInteger(rainStreaksMax) && rainStreaks <= rainStreaksMax &&
      rainStreaksMax <= streakLimit && Number.isInteger(rainLen) && rainLen > 0 && rainLen <= lengthLimit && mostRainPixels <= pixelLimit && colors.size > 0 && invalid.length === 0 &&
      configuredSpeed && speedSamples > 0 && maxAdvance <= advanceLimit,
      detail: `雨絲 ${rainStreaks} 條（設定上限 ${rainStreaksMax}、規格上限 ${streakLimit}），長度 ${rainLen}/${lengthLimit}，單格雨絲像素最多 ${mostRainPixels}/${pixelLimit}，實際色位 ${[...colors].sort((a, b) => a - b).join('、')}，未允許色位 ${invalid.join('、') || '無'}；白名單為天空既有允許色中符合 OKLab L ≤ 0.50 的底色向上選 ΔL 0.03–0.12、色相最接近且 L ≤ 0.52 的輸出；雨速設定 ${speeds.join('–')}，上限 ${speedLimit} px/s；${speedSamples} 組相鄰格中完整雨絲的最大下移距離 ${maxAdvance}/${advanceLimit} px` },
  };
}

if (workerData?.d4Ambient) {
  const { doc, numbers, formal } = workerData.d4Ambient;
  parentPort.postMessage(checkAmbient(doc, numbers, motionRenderer(doc, numbers), formal));
}
