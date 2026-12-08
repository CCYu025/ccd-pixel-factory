import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { createCheckRunner, readJson } from './validate.mjs';
import { actorFrames, drawActor, opaqueActorPixels } from '../../src/d4/actor-sprites.js';
import { eventDoc } from '../../src/d4/e21.js';
import { actorsAt } from '../../src/d4/actors.js';
import { createCompositor } from '../../src/d4/compose.js';
import { checkRoutineSchedule, crossCheckRoutineEvents, checkRoutinePurity, checkRoutineFrequency, routineSync, sampledCycles, scanRoutines } from './d4-routine-checks.mjs';
import { createD4World } from '../../src/d4/state.js';
import { ACTOR_COLORS, PALETTE, RESERVED, RGB } from '../../src/palette-d4.js';
import { antennaRows, buildActors } from '../../tools/art/build-actors.mjs';
import { sha256 } from '../../tools/art/encode.mjs';
import { dist, hexToLab } from '../../tools/art/oklab.mjs';
import { checkPatrolRoute, checkPatrolOcclusion, checkPatrolElevator, checkPatrolTint } from './d4-patrol-checks.mjs';
import { textCandidates } from './d4-text-check.mjs';

const CAST = {
  eng: { floors: ['1F', 'B1', 'B2', 'B3'], frames: [4, 5], floor: '1F', x: 258, y: 229 },
  op: { floors: ['1F'], frames: [4, 5], floor: '1F', x: 712, y: 229 },
  insp: { floors: ['B1'], frames: [0, 1], floor: 'B1', x: 268, y: 336 },
  lab: { floors: ['B2'], frames: [0, 1], floor: 'B2', x: 410, y: 418 },
  robot: { floors: ['B3'], frames: [0, 1], floor: 'B3', x: 456, y: 500 },
};
const BANDS = { '1F': [82, 242], B1: [242, 345], B2: [345, 426], B3: [426, 505] };
const SCREENS = [[251, 288], [291, 328]].flatMap(([top, bottom]) =>
  [[382, 460], [468, 548], [555, 637], [644, 724]].map(([left, right]) => [left, top, right, bottom]));
const PANELS = [[450, 362, 534, 401], [246, 118, 272, 135],
  ...[[248, 293], [298, 342], [348, 393], [661, 705], [711, 755], [761, 805], [811, 855]]
    .map(([left, right]) => [left, 440, right, 498])];
const CONES = [[369, 144, 382, 182], [451, 140, 450, 179], [534, 144, 522, 180], [330, 173, 343, 190], [576, 174, 564, 186]];
const protectedAt = (x, y) =>
  ((x - 455) / 128) ** 2 + ((y - 192) / 14) ** 2 <= 1 ||
  [...SCREENS, ...PANELS].some(([l, t, r, b]) => x >= l && x < r && y >= t && y < b) ||
  CONES.some(([x0, y0, x1, y1]) => y >= y0 && y <= y1 && Math.abs(x - x0 - (x1 - x0) * (y - y0) / (y1 - y0)) <= 1);
const linear = (value) => value <= 10 ? value / 3294.6 : ((value / 255 + 0.055) / 1.055) ** 2.4;
const luminance = RGB.map(([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b));
const textHash = (value) => sha256(value.toString().replace(/\r\n/g, '\n'));
function assertSilhouette({ w, h, indices }, label) {
  const stride = w + 2;
  const area = stride * (h + 2);
  const foreground = new Set(Array.from(indices.keys())
    .filter((i) => indices[i] !== 255)
    .map((i) => (Math.floor(i / w) + 1) * stride + i % w + 1));
  const adjacent = (p) => [p - 1, p + 1, p - stride, p + stride]
    .filter((q, i) => q >= 0 && q < area && (i >= 2 || Math.floor(p / stride) === Math.floor(q / stride)));
  const touching = (p) => [...adjacent(p), ...adjacent(p).filter((q) => Math.abs(q - p) === 1)
    .flatMap((q) => adjacent(q).filter((r) => Math.abs(r - q) === stride))];
  const trace = (start, neighbors, take) => {
    const pixels = [start];
    for (const p of pixels) for (const q of neighbors(p)) if (take(q)) pixels.push(q);
    return pixels;
  };

  const remaining = new Set(foreground);
  let main = [];
  while (remaining.size) {
    const first = remaining.values().next().value;
    remaining.delete(first);
    const component = trace(first, touching, (q) => remaining.delete(q));
    if (component.length > main.length) main = component;
  }
  assert.ok(main.length >= foreground.size * 0.95, label + ' 缺少單一主要輪廓');

  const exterior = new Set([0]);
  trace(0, adjacent, (q) => {
    if (foreground.has(q) || exterior.has(q)) return false;
    exterior.add(q);
    return true;
  });
  const border = new Set(main.filter((p) => adjacent(p).some((q) => exterior.has(q))));
  const first = border.values().next().value;
  assert.ok(border.delete(first), label + ' 缺少外圍描邊');
  trace(first, touching, (q) => border.delete(q));
  assert.equal(border.size, 0, label + ' 外圍描邊斷開');
}

const keyOf = ({ x, y, width, height, color, shape }) => [x, y, width, height, color, shape].join(':');

function matchesCategory(category, { x, y, width, height, shape }, frame, id) {
  // 點列即使出現在已核可區域，也不能沿用筆畫的核可。
  if (shape.startsWith('dots.')) return false;
  const top = y / frame.h;
  const bottom = (y + height) / frame.h;
  const left = x / frame.w;
  const right = (x + width) / frame.w;
  switch (category) {
    case 'eye': {
      if (id !== 'robot') return top >= 0.23 && bottom <= 0.5 && left >= 0.35 && right <= 0.86;
      const { y: visorTop, centers, width: eyeWidth, height: eyeHeight } = visorEyes(frame);
      return y >= visorTop && y + height <= visorTop + eyeHeight &&
        x >= centers[0] - 1 && x + width <= centers.at(-1) - 1 + eyeWidth;
    }
    case 'tablet-edge': return id === 'eng' && top >= 0.6 && bottom <= 0.86;
    case 'clothing-fold': return id !== 'robot' && top >= 0.4 && bottom <= 0.8;
    case 'chair-back': return id === 'lab' && left >= 0.29 && right <= 0.45 && top >= 0.5 && bottom <= 0.79 && width <= 3 && height >= 4;
    case 'chair-leg': return (id === 'insp' || id === 'lab') && top >= 0.55;
    case 'antenna': return id === 'robot' && y + height <= antennaRows(frame.w, frame.h, (p) => frame.indices[p] !== 255).head;
    case 'hair': return (id === 'eng' || id === 'op') && top >= 0.25 && bottom <= 0.48 && right <= 0.45;
    case 'glove': return (id === 'op' || id === 'robot') && top >= 0.58 && bottom <= 0.83;
    case 'boot': return id === 'op' && top >= 0.75 && bottom <= 0.9 && right <= 0.45;
    case 'outline': return left < 0.2 || right > 0.8 || top < 0.38 || bottom > 0.88 || (id === 'robot' && top > 0.6) || (width >= 8 && height >= 8);
    default: return false;
  }
}

function visorEyes({ w, h, indices }) {
  const { head } = antennaRows(w, h, (p) => indices[p] !== 255);
  const cyan = PALETTE.indexOf('#0ec6ba');
  const top = indices.findIndex((color, p) => p >= head * w && color === cyan);
  assert.ok(top >= 0, 'robot visor eyes missing');
  const y = Math.floor(top / w);
  const row = (dy) => Array.from(indices.slice((y + dy) * w, (y + dy + 1) * w), (color) => color === cyan);
  const centers = row(0).flatMap((on, x, xs) => on && !xs[x - 1] ? [x] : []);
  assert.equal(centers.length, 2, 'robot needs two separate visor eyes');
  const width = row(0)[centers[0] + 2] ? 5 : 4;
  const height = width === 5 ? 3 : 5;
  for (let dy = 0; dy < height; dy++) {
    const inset = dy === 0 || dy === height - 1 ? 1 : 0;
    assert.deepEqual(row(dy), Array.from({ length: w }, (_, x) =>
      centers.some((center) => x >= center - 1 + inset && x < center - 1 + width - inset)),
    'robot visor eyes must be matching rounded rectangles');
  }
  assert.ok(!row(height).some(Boolean), 'robot visor eyes extend past their rounded edge');
  return { y, centers, width, height };
}

function frameFor(doc, actor) {
  return actorFrames[doc.actors.definitions[actor.id].atlas][actor.floor][actor.frame];
}

const idleDoc = (doc) => ({
  ...doc,
  actors: { ...doc.actors, script: doc.actors.script.map((entry) => ({ ...entry, action: 'idle' })) },
});

export function actorLight(doc, render, { cast = idleDoc(doc), classify = (actor) => [actor.id],
  include = () => true, cycle = 0, aligned = false } = {}) {
  const peaks = {};
  const from = cycle * doc.cycle;
  let previous = actorsAt(from, cast);
  for (let i = 1; i <= doc.cycle * 60; i++) {
    const t = from + i / 60;
    const next = actorsAt(t, cast);
    const changed = next.filter((actor, index) =>
      actor.frame !== previous[index].frame && include(previous[index], actor));
    if (changed.length) {
      const base = render(t, { omitActors: true }).indices;
      for (const actor of changed) {
        const before = previous.find(({ id }) => id === actor.id);
        const keys = new Set([...classify(actor), ...classify(before)]);
        const x0 = actor.x - 9, y0 = actor.y - 59;
        const w = 58, h = 68;
        const light = new Float64Array(w * h);
        function record(subject, sign) {
          drawActor((x, y, color) => {
            light[(y - y0) * w + x - x0] += sign * (luminance[color] - luminance[base[y * 960 + x]]);
          }, subject, frameFor(doc, subject));
        }
        record(before, -1);
        record(actor, 1);
        const stride = w + 1;
        const integral = new Float64Array(stride * (h + 1));
        for (let y = 1; y <= h; y++) {
          let sum = 0;
          for (let x = 1; x <= w; x++) {
            sum += light[(y - 1) * w + x - 1];
            const p = y * stride + x;
            integral[p] = integral[p - stride] + sum;
            if (x >= 10 && y >= 10 && (!aligned || ((x0 + x) % 2 === 0 && (y0 + y) % 2 === 0))) {
              const top = p - 10 * stride;
              const delta = Math.abs(integral[p] - integral[p - 10] - integral[top] + integral[top - 10]) / 100;
              for (const key of keys) peaks[key] = Math.max(peaks[key] ?? 0, delta);
            }
          }
        }
      }
    }
    previous = next;
  }
  return peaks;
}

export async function runActorChecks({ ROOT, add, guard, json }) {
  const doc = json('data/d4-world.json');
  const read = (path) => readFileSync(join(ROOT, path));
  const manifest = json('art/actors-manifest.json');
  await guard('D4-actor-sprites', () => {
    assert.deepEqual(Object.keys(actorFrames).sort(), Object.keys(CAST).sort());
    assert.equal(ACTOR_COLORS.length, manifest.colors);
    assert.doesNotMatch(read('tools/art/build-actors.mjs').toString(), /\b(?:softenRoutine|blendFrames?|mixFrames?|globalAlpha|opacity|weights)\b/);
    assert.ok(ACTOR_COLORS.length <= 32 && PALETTE.length <= 108, '人物調色盤超量');
    for (const hex of ACTOR_COLORS) for (const reserved of RESERVED) {
      assert.ok(dist(hexToLab(hex), hexToLab(reserved.hex)) >= 0.05, '人物色過於接近保留色');
    }
    for (const [id, spec] of Object.entries(CAST)) {
      assert.deepEqual(Object.keys(actorFrames[id]), spec.floors);
      for (const [floor, frames] of Object.entries(actorFrames[id])) {
        assert.equal(frames.length, id === "robot" ? 9 : 8);
        for (const [i, { w, h, indices }] of frames.entries()) {
          assert.ok(w >= 24 && w <= 40 && h >= 44 && h <= 50, id + ' ' + floor + ' 格 ' + i + ' 尺寸不符');
          const label = id + ' ' + floor + ' 格 ' + i;
          const cell = manifest.cells[id][floor][i];
          assert.equal(cell.sourceFrame, id === 'robot' && i === 8 ? 1 : i, label + ' 來源格號不符');
          assert.equal(sha256(Buffer.from([w, h, ...indices])), cell.sha256, label + ' 格內容雜湊不符');
          assert.ok(indices.every((color) => color === 255 || cell.colors.includes(color)), label + ' 使用核可集合外的顏色');
          const idle = CAST[id].frames.includes(i);
          if (!idle) assertSilhouette({ w, h, indices }, label);
          if (id === 'robot') {
            // Dark blue tones behind the robot in B3, including the old stem color.
            const background = [13, 14, 19].map((index) => hexToLab(PALETTE[index]));
            const visible = PALETTE.map((hex) => background.every((lab) => dist(lab, hexToLab(hex)) >= 0.11));
            const { tip, head } = antennaRows(w, h, (p) => indices[p] !== 255);
            const queue = Array.from({ length: w }, (_, x) => tip * w + x).filter((p) => visible[indices[p]]);
            const visited = new Set(queue);
            for (const p of queue) {
              const x = p % w, y = Math.floor(p / w);
              if (y === head) break;
              for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
                if (q < tip * w || !visible[indices[q]] || visited.has(q)) continue;
                visited.add(q);
                queue.push(q);
              }
            }
            assert.ok(queue.some((p) => p >= head * w), 'robot ' + i + ' antenna: no visible connection');
          }
          assert.ok(indices.some((color) => color !== 255), id + ' 有空白格');
          assert.ok(indices.every((color) => color < 56 || color >= 76 && color < PALETTE.length || color === 255),
            id + ' ' + floor + ' 格 ' + i + ' 使用禁止色位');
        }
      }
    }
    assert.equal(textHash(read('src/art/actors.js')), manifest.outputs.sprites);
    assert.equal(textHash(read('src/art/actor-colors.js')), manifest.outputs.palette);
    let present = 0;
    for (const id of Object.keys(CAST)) {
      const { path, sha256: hash, prompt, promptSha256, references } = manifest.sources[id];
      assert.equal(path, 'art/raw/chars/' + id + '.png');
      assert.equal(prompt, 'art/prompts/p-' + id + '.txt');
      assert.deepEqual(references, id === 'eng' ? ['plate/D4-b.png'] : ['plate/D4-b.png', 'chars/eng.png']);
      assert.equal(textHash(read(prompt)), promptSha256);
      if (!existsSync(join(ROOT, path))) continue;
      assert.equal(sha256(read(path)), hash, id + ' 原圖雜湊不符');
      present++;
    }
    if (present) {
      assert.equal(present, 5, '人物原圖只提供了一部分');
      for (const [path, output] of Object.entries(buildActors())) {
        assert.ok(read(path).equals(Buffer.from(output)), path + ' 重建內容有差異');
      }
    }
    add('D4-actor-sprites', true, Object.values(actorFrames).flatMap(Object.values).reduce((count, frames) => count + frames.length, 0) + ' 格，尺寸與色位合法。' + (present ? '五張原圖雜湊與重建內容相符' : '本機未提供人物原圖'));
  });

  await guard('D4-actor-text', () => {
    const reviews = json('art/actor-text-review.json');
    for (const [id, floors] of Object.entries(actorFrames)) {
      assert.equal(reviews[id].sourceSha256, manifest.sources[id].sha256, id + ' 核可來源雜湊不符');
      for (const [floor, frames] of Object.entries(floors)) for (const [i, frame] of frames.entries()) {
        const approved = reviews[id].features[floor][i];
        assert.ok(approved && typeof approved === 'object', id + ' 缺少逐格核可清單 ' + i);
        const observed = new Map(textCandidates(frame).map((feature) => [keyOf(feature), feature]));
        const label = id + ' ' + floor + ' 格 ' + i;
        for (const key of Object.keys(approved)) {
          assert.ok(observed.has(key), label + ' 核可項已過期 ' + key);
        }
        for (const [key, feature] of observed) {
          assert.ok(Object.hasOwn(approved, key), label + ' 未核可細筆畫 ' + key);
          assert.ok(matchesCategory(approved[key], feature, frame, id), label + ' 核可類別與形狀或位置不符 ' + key);
        }
      }
    }
    add('D4-actor-text', true, '逐格通用細筆畫掃描，核可項綁定原圖雜湊');
  });

  const render = () => {
    const numbers = json('data/numbers.json');
    return createCompositor({ doc, world: createD4World({ doc, numbers }) }).render;
  };
  await guard('D4-actor-placement', () => {
    const compose = render();
    for (const [t, state] of [[16, 'run'], [32, 'slow'], [64, 'stop']]) {
      const frame = compose(t);
      const background = compose(t, { omitActors: true }).indices;
      const cast = actorsAt(t, doc);
      assert.equal(frame.info.state, state);
      assert.deepEqual(cast.map(({ id }) => id).sort(), Object.keys(CAST).sort());
      for (const actor of cast) {
        const { id, floor, y } = actor;
        if (id !== 'eng') {
          assert.equal(floor, CAST[id].floor);
          assert.equal(y, CAST[id].y);
        }
        let visible = 0;
        drawActor((px, py, color) => {
          if (id !== 'eng') assert.ok(px >= 122 && px < 935 && py >= BANDS[floor][0] && py < BANDS[floor][1], id + ' 超出樓層');
          if (id !== 'eng') assert.ok(!protectedAt(px, py), id + ' 蓋住受保護區域 ' + px + ',' + py);
          const p = py * 960 + px;
          if (frame.indices[p] === color && background[p] !== color) visible++;
        }, actor, frameFor(doc, actor));
        assert.ok(visible > 0, id + ' 未出現在合成畫面');
      }
    }
    add('D4-actor-placement', true, '正常、降速、停機畫面皆有人物，受保護區域無重疊');
  });

  const stopStart = 60;
  const stopEnd = 72;
  const stopHz = 12;
  const stopTimes = Array.from({ length: (stopEnd - stopStart) * stopHz + 1 },
    (_, i) => stopStart + i / stopHz);
  let compositor;
  const compose = (...args) => (compositor ??= render())(...args);
  const sample = (t) => {
    const { indices: actual } = compose(t);
    const expected = compose(t, { omitActors: true }).indices;
    return { actual, expected, cast: actorsAt(t, doc) };
  };
  const canvasWidth = 960;
  for (const [id, check] of [
    ['D4-patrol-route', checkPatrolRoute],
    ['D4-patrol-elevator', checkPatrolElevator],
    ['D4-patrol-occlusion', checkPatrolOcclusion],
    ['D4-patrol-tint', checkPatrolTint],
  ]) await guard(id, () => add(id, true, check(doc, compose)));

  await guard('D4-actor-equipment', () => {
    const times = [4, 16, 25, 35, 49, 56, ...stopTimes];
    for (const t of times) {
      const { actual, expected, cast } = sample(t);
      for (const actor of cast) {
        drawActor((x, y) => {
          const p = y * canvasWidth + x;
          expected[p] = actual[p];
        }, actor, frameFor(doc, actor));
      }
      assert.equal(Buffer.compare(actual, expected), 0, '人物不透明範圍外的設備像素有變動，秒數 ' + t);
    }
    add('D4-actor-equipment', true, times.length + ' 個取樣點在人物不透明範圍外逐像素相符');
  });

  await guard('D4-actor-stop', () => {
    const visibleFrames = new Map(Object.keys(CAST).map((id) => [id, new Set()]));
    for (const t of stopTimes) {
      const { actual, expected, cast } = sample(t);
      const engineer = cast.find(({ id }) => id === 'eng');
      const foreground = opaqueActorPixels(engineer, frameFor(doc, engineer));
      for (const actor of cast) {
        const { id } = actor;
        const { floor, x, y } = id === 'eng' ? actor : CAST[id];
        assert.deepEqual([actor.floor, actor.x, actor.y], [floor, x, y], id + ' stop anchor');
        const frame = frameFor(doc, actor);
        let visible = false;
        drawActor((px, py, color) => {
          const index = py * canvasWidth + px;
          if (id !== 'eng' && foreground.has(index)) return;
          visible ||= expected[index] !== color;
          assert.equal(actual[index], color, id + ' sprite differs at t=' + t + ' (' + px + ',' + py + ')');
          expected[index] = color;
        }, { ...actor, x, y }, frame);
        assert.ok(visible, id + ' sprite not visible at t=' + t);
        visibleFrames.get(id).add(actor.frame);
      }
      assert.equal(Buffer.compare(actual, expected), 0, 'Unexpected pixels at t=' + t);
    }
    for (const [id, frames] of visibleFrames) assert.ok(frames.size >= 2, id + ' did not change frames');
    const travel = new Set(stopTimes.map((t) => actorsAt(t, doc).find(({ id }) => id === 'eng').position));
    assert.ok(travel.size > 10, '停機時工程師未繼續巡視');
    add('D4-actor-stop', true, stopTimes.length + ' 個停機取樣點，配角留在原地，工程師照常巡視，各自均有換格');
  });

  await guard('D4-actor-idle', () => {
    const [idle, breath] = actorFrames.robot.B3.slice(0, 2).map(visorEyes);
    assert.deepEqual(breath, idle, 'robot breathing changes the visor eyes');
    const idleWorld = idleDoc(doc);
    const transitions = new Map(Object.keys(CAST).map((id) => [id, []]));
    for (const start of [0, 61]) {
      let previous = new Map();
      for (let i = 0; i <= 600; i++) {
        for (const { id, frame } of actorsAt(start + i / 60, idleWorld)) {
          assert.ok(CAST[id].frames.includes(frame), id + ' 使用待機範圍以外的格號');
          if (i && previous.get(id) !== frame) transitions.get(id).push(start + i / 60);
          previous.set(id, frame);
        }
      }
    }
    for (const [id, times] of transitions) for (const start of [0, 61]) {
      const samples = times.filter((t) => t > start && t <= start + 10);
      assert.ok(samples.length >= 3, id + ' 呼吸未切換');
      assert.ok(samples.every((t, i) => samples.filter((u) => u >= t && u < t + 1).length <= 4 &&
        (i < 2 || t - samples[i - 2] >= 1.6 - 1 / 60 && t - samples[i - 2] <= 2.4 + 1 / 60)), id + ' 呼吸週期或頻率超標');
    }
    const normalizedPhases = [...transitions.values()].map(([a, b, c]) => a / (c - a));
    assert.ok(Math.max(...normalizedPhases) - Math.min(...normalizedPhases) > 0.05, '五個人物呼吸同相位');
    const patrolPeaks = [0, 1].map((cycle) => actorLight(doc, compose, {
      cast: doc,
      cycle,
      aligned: true,
      include: (before, after) => after.id === 'eng' && !after.riding && !before.riding &&
        before.mode === after.mode && before.x === after.x && before.y === after.y &&
        [4, 5].includes(before.frame) && [4, 5].includes(after.frame),
    }).eng);
    assert.ok(patrolPeaks.every((peak) => peak > 0 && peak < 0.06), '工程師巡視待機亮度差不符 ' + patrolPeaks);
    add('D4-actor-idle', true, '正常與停機各取樣 10 秒，格號、週期、頻率與相位均符合；工程師巡視待機亮度差最大 ' +
      Math.max(...patrolPeaks).toFixed(4));
  });

  await guard('D4-actor-interface', () => {
    const small = { actors: { definitions: { demo: { atlas: 'eng', floor: '1F', x: 10, y: 40,
      facing: 'right', idle: { pose: 'stand', frames: [4, 5], period: 2 } } },
    script: [{ actor: 'demo', action: 'idle', t0: 0, params: {} }] } };
    const [actor] = actorsAt(1.5, small);
    assert.deepEqual(Object.keys(actor).sort(), ['facing', 'floor', 'frame', 'id', 'pose', 'x', 'y']);
    assert.deepEqual(actorsAt(1.5, small), actorsAt(1.5, small));
    const numbers = json('data/numbers.json');
    const load = (doc) => createD4World({ doc, numbers });
    load(doc);
    const cases = [
      [(d) => { d.script[0].actor = 'missing'; }, /Unknown actor/],
      [(d) => { d.script[0].action = 'missing'; }, /Unknown action/],
      [(d) => { d.definitions.eng.facing = 'up'; }, /Invalid actor facing/],
      ...['x', 'y'].flatMap((axis) => [NaN, Infinity, '0', null].map((value) => [
        (d) => { d.definitions.eng[axis] = value; }, /Invalid actor coordinates/,
      ])),
      [(d) => { d.definitions.eng.floor = 'B9'; }, /Unknown floor/],
      [(d) => { d.definitions.eng.atlas = 'missing'; }, /Unknown atlas/],
      [(d) => { d.definitions.eng.idle.frames = [4, 99]; }, /Invalid frames/],
      [(d) => { d.definitions.eng.idle.period = 0; }, /Invalid period/],
      [(d) => { d.script.push({ ...d.script[0] }); }, /Duplicate t0/],
      ...[NaN, Infinity, '0', null].map((value) => [
        (d) => { d.script[0].t0 = value; }, /Invalid t0/,
      ]),
      ...[0, -1, 1.59, 2.41, NaN, Infinity, '2', null].map((value) => [
        (d) => { d.script[0].params.period = value; }, /Invalid period/,
      ]),
      ...[99, -1, 0.5, '4'].map((value) => [
        (d) => { d.script[0].params.frames = [4, value]; }, /Invalid frames/,
      ]),
      ...[null, '45', [4]].map((value) => [
        (d) => { d.script[0].params.frames = value; }, /Invalid frames/,
      ]),
    ];
    for (const [mutate, error] of cases) {
      const invalid = structuredClone(doc);
      mutate(invalid.actors);
      assert.throws(() => load(invalid), error);
    }
    for (const t of [NaN, Infinity, -Infinity, '0', null, undefined]) {
      assert.throws(() => actorsAt(t, small), /Invalid actor time/);
    }
    const nondeterminism = /\b(?:Math\s*(?:\.\s*random\b|\[\s*(['"])random\1\s*\])|globalThis\s*\.\s*Math\b|Date\b|performance\b)/;
    for (const path of ['src/d4/actors.js', 'src/d4/actor-sprites.js', 'src/d4/routines.js']) {
      assert.ok(!nondeterminism.test(read(path).toString()), path + ' 使用非決定性來源');
    }
    add('D4-actor-interface', true, '人物介面與無效的世界劇本均已驗證');

  });


  await guard('D4-routine-schedule', () => {
    const { peak, ranges, coldMs, visiblePeak, typing } = checkRoutineSchedule(doc);
    const summary = Object.entries(ranges).map(([action, [min, max]]) =>
      action + ' ' + min.toFixed(3) + '–' + max.toFixed(3) + ' 秒').join('、');
    add('D4-routine-schedule', true, '排程最多 ' + peak + ' 人；畫面最多 ' + visiblePeak + ' 人；完整打字畫面 ' +
      typing.map((seconds) => seconds.toFixed(3)).join('–') + ' 秒；冷啟動 ' + coldMs.toFixed(2) + ' 毫秒；' + summary);
  });
  await guard('D4-routine-event-match', () => {
    crossCheckRoutineEvents(doc);
    add('D4-routine-event-match', true, '短暫動作逐格核對人物格（60 fps），含覆蓋後回復與長時間抽樣');
  });
  await guard('D4-routine-pure', () => {
    checkRoutinePurity(doc);
    add('D4-routine-pure', true, '順序、倒序及亂序呼叫的人物動作一致');
  });
  await guard('D4-routine-frequency', () => {
    const summary = checkRoutineFrequency(doc);
    const formal = eventDoc(doc, json('data/d4-e21.json'));
    const formalRounds = [0, 1, 2, 3, 49, 2142, Math.floor(1e7 / formal.cycle) - 1];
    const formalSummary = formalRounds.map((round) => scanRoutines(formal, round).frequency());
    add('D4-routine-frequency', true, summary + '；正式 210 秒含跨圈，抽樣 ' + formalSummary.length + ' 圈');
  });
  await guard('D4-routine-sync', () => {
    add('D4-routine-sync', true, routineSync(doc, compose));
  });
  await guard('D4-routine-light', () => {
    const peaks = actorLight(doc, compose);
    const { definitions } = doc.actors;
    const typing = definitions.insp.routines.type.frames;
    const hands = [definitions.lab.routines.drag.frames[0], definitions.lab.routines.click.frames[0]];
    const samples = sampledCycles.map((cycle) => actorLight(doc, compose, {
      cycle,
      cast: doc,
      include: (before, after) => {
        const pair = after.id === 'insp' ? typing : after.id === 'lab' ? hands : [];
        return pair.includes(before.frame) && pair.includes(after.frame);
      },
    }));
    const alternating = {
      insp: Math.max(...samples.map(({ insp }) => insp)),
      lab: Math.max(...samples.map(({ lab }) => lab)),
    };
    assert.ok(alternating.insp < 0.1 && alternating.lab < 0.1,
      '交替格每區塊亮度差須小於 0.1，打字 ' + alternating.insp + '、拖曳與點擊 ' + alternating.lab);

    const closed = actorFrames.robot.B3[8];
    const { y, centers, width, height } = visorEyes(actorFrames.robot.B3[0]);
    const eyeLight = centers.flatMap((x) =>
      Array.from({ length: height + 2 }, (_, row) =>
        Array.from(closed.indices.slice((y - 1 + row) * closed.w + x - 2,
          (y - 1 + row) * closed.w + x + width + 1), (color) => luminance[color] ?? 0)).flat());
    const closedPeak = Math.max(...eyeLight);
    const closedLimit = 0.35;
    assert.ok(closedPeak < closedLimit, '閉眼線亮度 ' + closedPeak.toFixed(5) + ' 超過上限 ' + closedLimit);
    const summary = Object.entries(peaks).map(([action, delta]) => action + ' ' + delta.toFixed(5)).join(', ');
    assert.ok(Object.keys(peaks).length === 5 && Object.values(peaks).every((peak) => peak < 0.06), summary);
    add('D4-routine-light', true, summary + '；打字 ' + alternating.insp.toFixed(5) +
      '；拖曳與點擊 ' + alternating.lab.toFixed(5) + '；閉眼線 ' + closedPeak.toFixed(5));
  });

  await guard('D4-actor-brightest', () => {
    const sampleHz = 60;
    const requiredMargin = 0.01;
    const used = new Map();
    for (let i = 0; i <= 180 * sampleHz; i++) {
      for (const actor of actorsAt(i / sampleHz, doc)) {
        used.set([actor.id, actor.floor, actor.frame].join('/'), actor);
      }
    }
    let dimmestEngineer = Infinity;
    let brightestOther = -Infinity;
    const detail = [];
    for (const [label, actor] of used) {
      let total = 0, count = 0;
      drawActor((_x, _y, color) => {
        total += luminance[color];
        count++;
      }, actor, frameFor(doc, actor));
      const average = total / count;
      assert.ok(Number.isFinite(average), label + ' 無法量測格亮度');
      if (actor.id === 'eng') dimmestEngineer = Math.min(dimmestEngineer, average);
      else brightestOther = Math.max(brightestOther, average);
      detail.push(label + ' ' + average.toFixed(4));
    }
    const margin = dimmestEngineer - brightestOther;
    const summary = '工程師最暗格與其他人物最亮格的差值 ' + margin.toFixed(5) + '，下限 ' + requiredMargin;
    assert.ok(Number.isFinite(margin) && margin >= requiredMargin, summary + '。' + detail.join('、'));
    add('D4-actor-brightest', true, summary + '。' + detail.join('、'));
  });
}

if (workerData?.verifyActors) {
  const { ROOT, only } = workerData.verifyActors;
  const filter = only ? new RegExp(only) : null;
  const { checks, add, guard } = createCheckRunner((id) => !filter || filter.test(id));
  const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
  const json = (rel) => readJson(read, rel);
  try {
    await runActorChecks({ ROOT, add, guard, json });
    parentPort.postMessage({ checks });
  } catch (error) {
    parentPort.postMessage({ error: error.message });
  }
}
