import { measureFxFlicker } from './d4-fx-flicker.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parentPort, workerData } from 'node:worker_threads';
import { createCheckRunner, readJson } from './validate.mjs';
import { actorsAt } from '../../src/d4/actors.js';
import { actorFrames } from '../../src/d4/actor-sprites.js';
import { createCompositor } from '../../src/d4/compose.js';
import { createD4World } from '../../src/d4/state.js';
import { drawBubble, effectsAt, lamps } from '../../src/d4/effects.js';
import { LAYOUT as L } from '../../src/art/bg-layout.js';
import { racks } from '../../src/art/sprites.js';
import { DIM, getMask, ZONES } from '../../src/art/bg-light.js';
import { SYMBOLS } from '../../src/art/symbols.js';
import { unpackBytes } from '../../src/art/codec.js';
import { PALETTE } from '../../src/palette-d4.js';
import { buildSymbols } from '../../tools/art/build-symbols.mjs';
import { sha256 } from '../../tools/art/encode.mjs';
import { textCandidates } from './d4-text-check.mjs';

const names = ['q', 'ex', 'warn', 'look', 'fix', 'ok', 'no', 'gear', 'cam', 'tag', 'ai'];
const floors = ['1F', 'B1', 'B2', 'B3'];
const tops = [106, 252, 357, 438];
const frames = 180 * 60;
const housingX = 886;
const housingWidth = 9;
const housingHeight = 7;
const offHousing = [
  '..ddddd..',
  '.ddddddd.',
  'ddddddddd',
  'ddddddddd',
  'ddddddddd',
  'bbbbbbbbb',
  'bbbbbbbbb',
];
const litHousings = [
  '..rrrrr.. .rrrgrrr. rrrrwrrrr rrrrwrrrr rrrrrrrrr bbbbbbbbb bbbbbbbbb',
  '..rrrrr.. .rrrrrgr. rrrrwrrrr rrrrwrrrr rrrrrrrrr bbbbbbbbb bbbbbbbbb',
  '..rrrrr.. .rrrrrrr. rrrrwrrgr rrrrwrrrr rrrrrrrrr bbbbbbbbb bbbbbbbbb',
  '..rrrrr.. .rrrrrrr. rrrrwrrrr rrrrwrgrr rrrrrrrrr bbbbbbbbb bbbbbbbbb',
  '..rrrrr.. .rrrrrrr. rrrrwrrrr rrrrwrrrr rrrrgrrrr bbbbbbbbb bbbbbbbbb',
  '..rrrrr.. .rrrrrrr. rrrrwrrrr rrgrwrrrr rrrrrrrrr bbbbbbbbb bbbbbbbbb',
  '..rrrrr.. .rrrrrrr. rgrrwrrrr rrrrwrrrr rrrrrrrrr bbbbbbbbb bbbbbbbbb',
  '..rrrrr.. .rgrrrrr. rrrrwrrrr rrrrwrrrr rrrrrrrrr bbbbbbbbb bbbbbbbbb',
].map((rows) => rows.split(' '));
const housingColors = { d: 65, b: 64, r: 56, w: 63, g: 59 };
function assertHousing(frame, background, top, pattern, t) {
  for (let y = 0; y < housingHeight; y++) for (let x = 0; x < housingWidth; x++) {
    const p = pos(housingX + x, top + y);
    const mark = pattern[y][x];
    assert.equal(frame[p], mark === '.' ? background[p] : housingColors[mark], '燈罩圖樣 ' + t);
  }
}
const pos = (x, y) => y * 960 + x;
const raster = (draw) => {
  const pixels = new Map();
  draw((x, y, color) => pixels.set(pos(x, y), color));
  return pixels;
};
const on = (e, t) => e.t0 <= t && t < e.t1;
const has = (x, y, b) => x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1;
// 判決鏡取 320×154，中心從機器人站位 x 與腳底往上 37 像素推算。
const verdictCenter = { x: 456 + 20, y: 500 - 37 };
const verdict = { x0: verdictCenter.x - 160, x1: verdictCenter.x + 160,
  y0: verdictCenter.y - 77, y1: verdictCenter.y + 77 };
const expectedSweep = (floor, frame) => {
  const { y0, y1 } = L.floors[floor];
  const originY = tops[floors.indexOf(floor)] + 3;
  const angle = 0.06 + frame * (0.52 / 7);
  const pixels = new Set();
  for (let x = 782; x < 886; x++) {
    const distance = 890 - x;
    for (let y = Math.max(y0, Math.ceil(originY + distance * (angle - 0.09)));
      y < y1 && y <= Math.floor(originY + distance * (angle + 0.09)); y++) pixels.add(pos(x, y));
  }
  return pixels;
};
const key = ({ x, y, width, height, color, shape }) => [x, y, width, height, color, shape].join(':');

function checkText(name, indices, approvals) {
  const candidates = textCandidates({ w: 16, h: 16, indices });
  assert.deepEqual(candidates.map(key).sort(), Object.keys(approvals).sort(), name + ' 含未核可筆畫或過期核可');
  for (const { category, reason } of Object.values(approvals)) {
    assert.ok(category === 'pictogram' && typeof reason === 'string' &&
      Array.from(reason.trim()).length >= 4 && /[^?？\uFFFD\s]/u.test(reason), name + ' 的符號核可理由無效');
  }
}

function actorPixels(actor, doc) {
  const atlas = doc.actors.definitions[actor.id].atlas;
  const { indices, w, h } = actorFrames[atlas][actor.floor][actor.frame];
  const out = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const col = actor.facing === 'left' ? w - 1 - x : x;
    if (indices[y * w + col] !== 255) out.push([actor.x + x, actor.y - h + y]);
  }
  return out;
}

export async function runFxChecks({ ROOT, add, guard, json }) {
  const base = json('data/d4-world.json');
  const demo = { ...base, effects: json('data/d4-fx-demo.json') };
  const numbers = json('data/numbers.json');
  const worldFor = (doc) => createD4World({ doc, numbers });
  const script = demo.effects.script;
  const bubbles = script.filter((e) => e.kind === 'bubble');
  const beacons = script.filter((e) => e.kind === 'beacon');
  const roof = script.find((e) => e.kind === 'roof');
  let world;
  const setup = () => world ??= worldFor(demo);

  await guard('D4-fx-symbols', () => {
    const manifest = json('art/manifest.json').symbols;
    const review = json('art/symbol-text-review.json');
    assert.equal(review.sourceSha256, manifest.source.sha256);
    assert.equal(PALETTE.length, 108);
    assert.deepEqual(Object.keys(SYMBOLS), names);
    for (const name of names) {
      const indices = unpackBytes(SYMBOLS[name], 256);
      assert.equal(SYMBOLS[name].length, 342);
      assert.ok(indices.every((color) => color === 255 || color < 108));
      const feature = { warn: 56, no: 56, ok: 60, gear: 58 }[name];
      if (feature !== undefined) assert.ok(indices.includes(feature), name + ' 缺少辨識色');
      checkText(name, indices, review.features[name]);
    }
    const letter = Uint8Array.from({ length: 256 }, (_, i) => {
      const x = i % 16, y = Math.floor(i / 16);
      return (x === 4 && y >= 4 && y <= 10) || (y === 10 && x >= 4 && x <= 9) ? 0 : 55;
    });
    assert.throws(() => checkText('新增字母圖', letter, {}), /未核可/);
    const file = path.join(ROOT, manifest.source.file);
    if (!fs.existsSync(file)) {
      add('D4-fx-symbols', true, '符號尺寸、保留色與逐格文字核可通過；原圖重建 skipped');
      return;
    }
    const source = fs.readFileSync(file);
    const result = buildSymbols(source);
    assert.equal(sha256(source), manifest.source.sha256);
    assert.equal(result, buildSymbols(source));
    assert.equal(sha256(result), manifest.output.sha256);
    assert.equal(result, fs.readFileSync(path.join(ROOT, manifest.output.file), 'utf8').replace(/\r\n/g, '\n'));
    add('D4-fx-symbols', true, '11 格尺寸、保留色、文字核可、字母自測與原圖重建通過');
  });

  await guard('D4-fx-script', () => {
    const bubble = { kind: 'bubble', t0: 4, t1: 6, symbols: ['q'], basis: 'routine' };
    const beacon = { kind: 'beacon', t0: 3, t1: 8, floor: 'B1' };
    const cases = [
      [[beacon, { ...beacon, floor: '1F' }], /重疊/],
      [[{ ...beacon, extra: true }], /燈光欄位無效/],
      [[{ kind: 'roof', t0: 4, t1: 6, floor: 'B1' }], /燈光欄位無效/],
      [[{ ...bubble, t1: 4.8 }], /過短/],
      [[bubble, { ...bubble, t0: 6.3, t1: 8 }], /間隔/],
      [[{ ...bubble, symbols: ['q', 'ex', 'warn', 'ok'] }], /符號/],
      [[{ ...bubble, actor: 'op' }], /只接受工程師/],
      [[{ ...bubble, symbols: ['unknown'] }], /符號/],
      [[{ ...bubble, t0: 141, t1: 143, symbols: ['fix', 'ok'] }], /第 1 筆 141\.000 秒無泡泡位置/],
    ];
    for (const [bad, message] of cases) assert.throws(() => worldFor({ ...base, effects: { period: 180, script: bad } }), message);
    setup();
    add('D4-fx-script', true, '九份錯誤劇本皆在建立世界時被拒絕');
  });

  await guard('D4-fx-default', async () => {
    assert.deepEqual(base.effects, { period: 90, script: [] });
    const w = worldFor(base);
    const comp = createCompositor({ doc: base, world: w });
    for (const t of [0, 45, 90, 133.5, 179.9, 1e5, 9.99e6]) {
      const frame = comp.render(t).indices;
      const background = comp.render(t, { omitEffects: true }).indices;
      for (const top of tops) assertHousing(frame, background, top, offHousing, t);
      for (let p = 0; p < frame.length; p++) {
        if (frame[p] === background[p]) continue;
        const x = p % 960, y = Math.floor(p / 960);
        assert.ok(x >= housingX && x < housingX + housingWidth &&
          tops.some((top) => y >= top && y < top + housingHeight), '燈罩矩形外像素不同 ' + t);
      }
    }
    const cold = performance.now();
    assert.equal(effectsAt(1e7, w).bubble, null);
    assert.ok(performance.now() - cold < 50);
    add('D4-fx-default', true, '七個取樣時間的四盞熄滅燈罩逐像素符合圖樣，矩形外無差異');
  });

  await guard('D4-fx-bubble', () => {
    const walk = { ...base, effects: { period: 180, script: [
      { kind: 'bubble', t0: 0.8, t1: 2.5, symbols: ['q'], basis: 'routine' },
    ] } };
    const walkWorld = worldFor(walk);
    // 第 96 格被迫移到右邊，第 99 格上方已可用，第 126 格才准切回。
    for (let i = 48; i < 150; i++) {
      const expected = i < 96 || i >= 126 ? 'above' : 'right';
      assert.equal(effectsAt(i / 60, walkWorld).bubble?.placement, expected, '泡泡擺法遲滯，第 ' + i + ' 格');
    }
    const w = setup();
    const comp = createCompositor({ doc: demo, world: w });
    const without = { ...demo, effects: { ...demo.effects, script: script.filter((e) => e.kind !== 'bubble') } };
    const control = createCompositor({ doc: without, world: worldFor(without) });
    assert.deepEqual(bubbles.slice(0, 11).map((e) => e.symbols), names.map((name) => [name]));
    assert.deepEqual(bubbles.slice(11).map((e) => e.symbols), [['look', 'gear'], ['q', 'ai'], ['fix', 'ok'], ['q']]);
    assert.equal(bubbles.at(-1).basis, 'bystander');
    const rackPixels = new Set();
    for (const [i, rect] of L.racks.entries()) {
      const atlas = racks[i % 3];
      const width = rect.x1 - rect.x0;
      const ledIndices = new Set(atlas.leds);
      for (let y = 0; y < atlas.h; y++) for (let x = 0; x < width; x++) {
        const col = Math.floor(x * atlas.w / width);
        const reflected = i >= 3 ? atlas.w - 1 - col : col;
        if (ledIndices.has(y * atlas.w + reflected)) rackPixels.add(pos(rect.x0 + x, rect.y0 + y));
      }
    }
    const fixed = [{ x0: 246, y0: 118, x1: 272, y1: 135 },
      ...floors.map((_, i) => ({ x0: 886, x1: 895, y0: tops[i], y1: tops[i] + 7 })),
      { x0: 822, y0: 9, x1: 831, y1: 16 }, ...L.screens.map(({ frame }) => frame), L.b2Screen.glass];
    for (const [i, e] of bubbles.entries()) {
      assert.equal(e.t1 - e.t0, i < 11 ? 2 : 3);
    }
    const timeline = [...bubbles].sort((a, b) => a.t0 - b.t0);
    for (let i = 1; i < timeline.length; i++) assert.ok(timeline[i].t0 - timeline[i - 1].t1 >= 0.5);
    const sideStops = new Set();
    let crossedFloor = false;
    let previous, lastChange = -Infinity;
    for (let i = 0; i < frames; i++) {
      const t = i / 60;
      const e = bubbles.find((entry) => on(entry, t));
      const { bubble } = effectsAt(t, w);
      assert.equal(Boolean(bubble), Boolean(e), '泡泡出現時間 ' + t);
      if (!e) {
        previous = undefined;
        lastChange = -Infinity;
        if (bubbles.some(({ t0, t1 }) => Math.abs(t0 - t) <= 1 / 60 + 1e-8 || Math.abs(t1 - t) <= 1 / 60 + 1e-8)) {
          assert.ok(Buffer.from(comp.render(t).indices).equals(control.render(t).indices), '泡泡在劇本時段外仍可見 ' + t);
        }
        continue;
      }
      const cast = actorsAt(t, demo);
      const eng = cast.find((a) => a.id === 'eng');
      const engPixels = actorPixels(eng, demo);
      const top = Math.min(...engPixels.map(([, y]) => y));
      const crown = engPixels.filter(([, y]) => y === top).map(([x]) => x);
      const middle = (Math.min(...crown) + Math.max(...crown)) / 2;
      const head = engPixels.filter(([, y]) => y < top + 15);
      const face = new Set(head.map(([x, y]) => pos(x, y)));
      const footX = Math.round(eng.position);
      const shaft = footX >= L.shaft.x0 && footX < L.shaft.x1;
      const { placement, tail } = bubble;
      const above = placement === 'above';
      assert.ok(above || placement === 'left' || placement === 'right', '泡泡擺法 ' + t);
      if (eng.riding) assert.ok(shaft && above, '搭電梯時泡泡必須在頭頂 ' + t);
      const eligibleForHigher = !previous || i - lastChange >= 30;
      const switched = placement !== previous?.placement;
      if (previous) {
        if (eng.riding && previous.eng.riding && eng.floor !== previous.eng.floor) crossedFloor = true;
        if (shaft !== previous.shaft) {
          assert.ok((footX < L.shaft.x1) !== (previous.footX < L.shaft.x1), '泡泡井道切換與腳底跨界不同格 ' + t);
        }
        if (placement !== previous.placement) {
          assert.ok(i - lastChange >= 30, '泡泡擺法切換間隔小於半秒 ' + t);
          lastChange = i;
        }
      }
      previous = { placement, shaft, footX, eng };
      assert.deepEqual(bubble.symbols, e.symbols);
      assert.equal(bubble.basis, e.basis);
      const pixels = raster((set) => drawBubble(set, bubble));
      const width = 18 * e.symbols.length + 4;
      const { x: bx, y: by } = bubble;
      assert.ok([bx, by, tail.x, tail.y].every(Number.isInteger), '泡泡座標必須為整數 ' + t);
      const other = new Set(cast.filter((a) => a.id !== 'eng').flatMap((a) => actorPixels(a, demo)).map(([x, y]) => pos(x, y)));
      const bounds = shaft ? L.shaft : { ...L.interior, ...L.floors[eng.floor] };
      const forbidden = [...fixed, L.neon[eng.floor]];
      const safe = (x, y) => {
        const p = pos(x, y);
        return has(x, y, bounds) && !face.has(p) && (shaft ||
          (!other.has(p) && !rackPixels.has(p) && !forbidden.some((box) => has(x, y, box))));
      };
      const fits = (candidate) => {
        let legal = true;
        drawBubble((x, y) => { legal &&= safe(x, y); }, candidate);
        return legal;
      };
      const preferred = eng.mode === 'walk' && eng.facing === 'left' ? 1 : -1;
      const sideOf = (x) => Math.sign(x + (width - 1) / 2 - middle);
      const aboveCandidate = (side, lift) => {
        const center = Math.round(middle);
        const x = Math.max(bounds.x0, Math.min(bounds.x1 - width, center + (side < 0 ? 4 - width : -4)));
        const tip = Math.max(x, Math.min(x + width - 1, center));
        if (sideOf(x) !== side || Math.abs(tip - middle) > 3) return false;
        return fits({ ...bubble, x, y: top - (shaft ? 25 : 24) - lift,
          placement: 'above', tail: { x: tip, y: top - 1 - lift } });
      };
      if (above) {
        const lift = top - 1 - tail.y;
        const gap = top - (by + 21);
        assert.ok(lift >= 0 && lift <= (shaft ? 2 : 8) && gap >= 2 + lift && gap <= 6 + lift, '泡泡間距與抬高量不符 ' + t);
        assert.ok(lift === 0 || !aboveCandidate(sideOf(bx), lift - 1), '泡泡抬高超過需要 ' + t);
        assert.ok(Math.abs(tail.x - middle) <= 3 && tail.y < top && tail.y >= by + 23, '泡泡尾巴 ' + t);
        if (sideOf(bx) !== preferred) {
          for (let l = 0; l <= (shaft ? 2 : 8); l++) {
            assert.ok(!aboveCandidate(preferred, l), '泡泡偏離可用的預設側 ' + t);
          }
        }
      } else {
        assert.ok(!shaft, '側邊泡泡超出室內 ' + t);
        if (eligibleForHigher || switched) {
          for (let l = 0; l <= 8; l++) {
            assert.ok(!aboveCandidate(preferred, l) && !aboveCandidate(-preferred, l),
              '泡泡逾半秒仍未回到合法的上方位置 ' + t);
          }
        }
        const side = placement === 'left' ? -1 : 1;
        const headXs = head.map(([x]) => x);
        const edge = side < 0 ? Math.min(...headXs) : Math.max(...headXs);
        const bodyEdge = side < 0 ? bx + width - 1 : bx;
        const gap = side * (bodyEdge - edge);
        const headY = (top + Math.max(...head.map(([, y]) => y))) / 2;
        assert.ok(Math.abs(by + 10.5 - headY) <= 3, '側邊泡泡未對齊頭部中心 ' + t);
        assert.ok(gap >= 2 && gap <= 6, '側邊泡泡和頭部距離 ' + t);
        assert.ok(side * (tail.x - edge) >= 0 && side * (tail.x - edge) <= 2, '側邊泡泡尾尖距離頭部 ' + t);
        assert.ok(Math.abs(tail.y - (by + 10.5)) <= 1 && bodyEdge - 4 * side === tail.x, '側邊泡泡尾巴未水平伸出 4 像素 ' + t);
        for (let d = 0; d < 4; d++) {
          const tx = tail.x + d * side;
          const ys = [...pixels.keys()].filter((p) => p % 960 === tx).map((p) => Math.floor(p / 960));
          assert.equal(ys.length, d + 1, '側邊泡泡尾巴形狀 ' + t);
          assert.ok(ys.every((y) => Math.abs(y - tail.y) <= 2), '側邊泡泡尾巴方向 ' + t);
        }
        if (side !== preferred) {
          const preferredEdge = preferred < 0 ? Math.min(...headXs) : Math.max(...headXs);
          for (const offset of [0, 1, -1, 2, -2, 3, -3]) for (const g of [5, 6]) {
            const y = Math.round(headY - 10.5 + offset);
            if (Math.abs(y + 10.5 - headY) > 3) continue;
            const x = preferred < 0 ? preferredEdge - g - width + 1 : preferredEdge + g;
            const placement = preferred < 0 ? 'left' : 'right';
            const tail = { x: preferredEdge + preferred * (g - 4), y: y + 11 };
            assert.ok(!fits({ ...bubble, x, y, tail, placement }), '側邊泡泡偏離可用的預設側 ' + t);
          }
        }
        if (eng.mode === 'dwell') sideStops.add(eng.floor);
      }
      const canvas = comp.render(t).indices;
      for (const [p, color] of pixels) {
        assert.equal(canvas[p], color, '泡泡合成少畫或顏色錯誤 ' + t);
        const x = p % 960, y = Math.floor(p / 960);
        assert.ok(has(x, y, shaft ? L.shaft : { ...L.interior, ...L.floors[eng.floor] }), '泡泡超出所在區域 ' + t);
        assert.ok(!face.has(p), '泡泡蓋到工程師的臉 ' + t);
        if (!shaft) assert.ok(!other.has(p) && !rackPixels.has(p) && ![...fixed, L.neon[eng.floor]].some((box) => has(x, y, box)), '泡泡遮住禁區 ' + t);
        assert.ok(x >= (placement === 'right' ? bx - 4 : bx) && x < bx + width + (placement === 'left' ? 4 : 0) &&
          y >= by && y < by + (above ? 26 : 22));
      }
      assert.equal(pixels.get(pos(bubble.x + 1, bubble.y + 3)), 63);
      for (let x = 3; x < width - 3; x++) {
        assert.equal(pixels.get(pos(bubble.x + x, bubble.y)), e.basis === 'bystander' && x % 4 >= 2 ? 63 : 0);
      }
      assert.equal(pixels.get(pos(bubble.tail.x, bubble.tail.y)), 0);
    }
    assert.ok(crossedFloor, '示範缺少橫跨樓層的電梯泡泡');
    assert.ok(sideStops.has('B2') && sideStops.has('B3'), '示範缺少 B2 或 B3 停留點的側邊泡泡');
    add('D4-fx-bubble', true, '180 秒逐格驗證井道、室內、頭部、尾巴與擺法切換');
  });

  await guard('D4-fx-beacon', () => {
    const w = setup();
    const comp = createCompositor({ doc: demo, world: w });
    const phaseSamples = [-1 / 60, 0, 1 / 60, 3, 46.5, 95.125, 105, 125.875, 140, 172.5, 179 + 59 / 60];
    const sampleTimes = [180, 360, 9_999_900].flatMap((start) => phaseSamples.map((phase) => start + phase));
    for (const t of sampleTimes) {
      for (const k of [0, 1, 7, 55555]) {
        assert.deepEqual(effectsAt(t + 180 * k, w), effectsAt(t % 180, w), '效果相位不一致 ' + t + ' / ' + k);
      }
    }
    // 場景時鐘固定，效果時鐘跨週期，讓雜湊只比較效果合成。
    for (const t of [46.5, 105.125, 141]) {
      const expected = sha256(comp.render(t).indices);
      for (const k of [1, 7, 55555]) {
        assert.equal(sha256(comp.render(t, { effectTime: t + 180 * k }).indices), expected, '效果合成雜湊不一致 ' + t);
      }
    }
    assert.deepEqual(beacons.map(({ floor }) => floor), floors);
    for (const e of beacons) assert.equal(e.t1 - e.t0, 6);
    assert.equal(roof.t1 - roof.t0, 4);
    const glints = litHousings.map((pattern) => {
      const y = pattern.findIndex((row) => row.includes('g'));
      return [pattern[y].indexOf('g') - 4, y - 2.5];
    });
    const sector = ([x, y]) => (Math.round(Math.atan2(y / 1.5, x / 3) / (Math.PI / 4)) + 8) % 8;
    glints.forEach((glint, i) => assert.equal((sector(glints[(i + 1) % 8]) - sector(glint) + 8) % 8, 1));
    const mask = getMask();
    const checked = new Set();
    const sweeps = new Map();
    let peak = 0;
    for (let i = 0; i < frames; i++) {
      const t = i / 60;
      const e = beacons.find((entry) => on(entry, t));
      const actual = effectsAt(t, w);
      assert.equal(actual.roof, on(roof, t));
      assert.deepEqual(actual.dimFloors, e ? [e.floor] : []);
      assert.equal(actual.beacon?.floor, e?.floor);
      let frame;
      if (e) {
        const f = Math.floor((t - e.t0) * 8) % 8;
        assert.equal(actual.beacon.frame, f, '警示燈轉速 ' + t);
        const signature = e.floor + f;
        if (!sweeps.has(signature)) {
          const pixels = expectedSweep(e.floor, f);
          sweeps.set(signature, pixels);
          const band = L.floors[e.floor];
          const ratio = pixels.size / (813 * (band.y1 - band.y0));
          peak = Math.max(peak, ratio);
          assert.ok(ratio <= 0.25);
          assert.ok([...pixels].every((p) => {
            const x = p % 960, y = Math.floor(p / 960);
            return x >= 122 && x < 935 && y >= band.y0 && y < band.y1 &&
              !has(x, y, verdict);
          }));
        }
        frame = comp.render(t).indices;
        const sweep = sweeps.get(signature);
        const foreground = new Set();
        for (const actor of actorsAt(t, demo)) if (actor.floor === e.floor) {
          for (const [x, y] of actorPixels(actor, demo)) foreground.add(pos(x, y));
        }
        if (actual.bubble) for (const p of raster((set) => drawBubble(set, actual.bubble)).keys()) foreground.add(p);
        for (const p of sweep) {
          if (!foreground.has(p) && frame[p] !== 57) assert.fail('掃光合成像素錯誤 ' + t);
        }
        for (let p = frame.indexOf(57); p !== -1; p = frame.indexOf(57, p + 1)) {
          if (!sweep.has(p)) assert.fail('掃光範圍外出現掃光色 ' + t);
        }
        // 兩個透明角落沿用底圖，亮燈的可見部分逐像素量測。
        assertHousing(frame, frame, tops[floors.indexOf(e.floor)], litHousings[f], t);
      }
      const sample = [e?.floor, actual.beacon?.frame, actual.roof, Math.floor(t / 30)].join('/');
      if (checked.has(sample)) continue;
      checked.add(sample);
      const normal = comp.render(t, { omitEffects: true }).indices;
      frame ??= comp.render(t).indices;
      if (!e) assert.equal(frame.indexOf(57), -1, '熄燈時出現掃光色 ' + t);
      if (e) assertHousing(frame, normal, tops[floors.indexOf(e.floor)], litHousings[actual.beacon.frame], t);
      for (const [floor, rect] of Object.entries(lamps)) {
        const x = rect.x + 4, y = rect.y + 2;
        assert.equal(frame[pos(x, y)], floor === e?.floor ? 63 : 65);
        assert.ok(!has(x, y, verdict));
      }
      assert.equal(frame[pos(826, 11)], actual.roof ? 63 : normal[pos(826, 11)]);
      for (const floor of floors) {
        const { x0, x1, y0, y1 } = L.neon[floor];
        const zone = ZONES.find((z) => z.key === floor + '-neon').id;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const p = pos(x, y);
          if (mask[p] === zone) assert.equal(frame[p], floor === e?.floor ? DIM[normal[p]] ?? normal[p] : normal[p], '霓虹燈條 ' + floor);
        }
      }
    }
    const overlap = structuredClone(base);
    overlap.actors.definitions.insp.x = 818;
    overlap.effects = { period: 180, script: [{ kind: 'beacon', floor: 'B1', t0: 0, t1: 1 }] };
    const overlapWorld = worldFor(overlap);
    const overlapComp = createCompositor({ doc: overlap, world: overlapWorld });
    const t = 0.875;
    const sweep = expectedSweep('B1', 7);
    const inspector = actorsAt(t, overlap).find(({ id }) => id === 'insp');
    const person = actorPixels(inspector, overlap).map(([x, y]) => pos(x, y));
    assert.ok(person.some((p) => sweep.has(p)), '測試劇本的掃光未覆及檢測員');
    const lit = overlapComp.render(t).indices;
    const unlit = overlapComp.render(t, { omitEffects: true }).indices;
    for (const p of person) assert.equal(lit[p], unlit[p], '掃光覆蓋檢測員');
    add('D4-fx-beacon', true, '180 秒逐格，掃光最大 ' + (100 * peak).toFixed(2) + '%');
  });
  await guard('D4-fx-flicker', () => {
    const w = setup();
    const result = measureFxFlicker({
      timeAt: (t) => effectsAt(t, w),
      render: createCompositor({ doc: demo, world: w }).render,
      floorNeon: L.neon,
      locations: { ...lamps, roof: L.roofLamp },
    });
    for (const floor of floors) {
      const transitions = beacons.filter((e) => e.floor === floor).flatMap(({ t0, t1 }) => [t0, t1]).sort((a, b) => a - b);
      for (let i = 0; i < transitions.length; i++) {
        const third = i + 2;
        const when = transitions[third % transitions.length] + Math.floor(third / transitions.length) * 180;
        assert.ok(when - transitions[i] >= 10, floor + ' 切換次數超過限制');
      }
    }
    const detail = '每秒最多一般反轉 ' + result.peak[0] + ' 次、紅色閃爍 ' + result.peak[1] +
      ' 次、飽和紅轉換 ' + result.peak[2] + ' 次，180 秒';
    add('D4-fx-flicker', result.peak.every((n) => n <= 3), detail + ' ' + JSON.stringify(result.peaksAt));
  });
}

if (parentPort && workerData?.fx) {
  const { ROOT, pattern } = workerData.fx;
  const only = pattern ? new RegExp(pattern) : null;
  const runner = createCheckRunner((id) => !only || only.test(id));
  const json = (file) => readJson((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8'), file);
  runFxChecks({ ROOT, json, ...runner }).then(
    () => parentPort.postMessage({ checks: runner.checks }),
    (error) => parentPort.postMessage({ error: error.message }),
  );
}
