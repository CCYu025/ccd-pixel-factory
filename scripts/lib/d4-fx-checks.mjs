import { measureFxFlicker } from './d4-fx-flicker.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { actorsAt } from '../../src/d4/actors.js';
import { actorFrames } from '../../src/d4/actor-sprites.js';
import { createCompositor } from '../../src/d4/compose.js';
import { createD4World } from '../../src/d4/state.js';
import { drawBubble, drawLamp, effectsAt, lamps, sweepPixels } from '../../src/d4/effects.js';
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
const pos = (x, y) => y * 960 + x;
const raster = (draw) => {
  const pixels = new Map();
  draw((x, y, color) => pixels.set(pos(x, y), color));
  return pixels;
};
const on = (e, t) => e.t0 <= t && t < e.t1;
const has = (x, y, b) => x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1;
const key = ({ x, y, width, height, color, shape }) => [x, y, width, height, color, shape].join(':');

function checkText(name, indices, approvals) {
  const candidates = textCandidates({ w: 16, h: 16, indices });
  assert.deepEqual(candidates.map(key).sort(), Object.keys(approvals).sort(), name + ' 含未核可筆畫或過期核可');
  for (const { category, reason } of Object.values(approvals)) assert.ok(category === 'pictogram' && reason);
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

export async function runFxChecks({ ROOT, add, guard, json, withPage }) {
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
      [[{ ...bubble, t1: 4.8 }], /過短/],
      [[bubble, { ...bubble, t0: 6.3, t1: 8 }], /間隔/],
      [[{ ...bubble, symbols: ['q', 'ex', 'warn', 'ok'] }], /符號/],
      [[{ ...bubble, actor: 'op' }], /只接受工程師/],
      [[{ ...bubble, symbols: ['unknown'] }], /符號/],
      [[{ ...bubble, t0: 0, t1: 1 }], /無泡泡位置/],
    ];
    for (const [bad, message] of cases) assert.throws(() => worldFor({ ...base, effects: { period: 180, script: bad } }), message);
    setup();
    add('D4-fx-script', true, '七份錯誤劇本皆在建立世界時被拒絕');
  });

  await guard('D4-fx-default', async () => {
    assert.deepEqual(base.effects, { period: 90, script: [] });
    const w = worldFor(base);
    const comp = createCompositor({ doc: base, world: w });
    for (const t of [0, 45, 90, 133.5, 179.9, 1e5, 9.99e6]) {
      assert.equal(sha256(comp.render(t).indices), sha256(comp.render(t, { omitEffects: true }).indices), t + ' 秒');
    }
    const cold = performance.now();
    assert.equal(effectsAt(1e7, w).bubble, null);
    assert.ok(performance.now() - cold < 50);
    if (withPage) {
      await withPage('?d4&fx=demo&static&t=4', { width: 960, height: 600 }, async (pg) => {
        const loaded = await pg.eval('({ effects: __pf.doc.effects, time: __pf.frame().info.t })');
        assert.deepEqual(loaded.effects, demo.effects);
        assert.equal(loaded.time, 4);
      });
    }
    add('D4-fx-default', true, '七個取樣時間的合成雜湊一致');
  });

  await guard('D4-fx-bubble', () => {
    const w = setup();
    const comp = createCompositor({ doc: demo, world: w, demo: true });
    const without = { ...demo, effects: { ...demo.effects, script: script.filter((e) => e.kind !== 'bubble') } };
    const control = createCompositor({ doc: without, world: worldFor(without), demo: true });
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
      if (i) assert.ok(e.t0 - bubbles[i - 1].t1 >= 0.5);
    }
    for (let i = 0; i < frames; i++) {
      const t = i / 60;
      const e = bubbles.find((entry) => on(entry, t));
      const { bubble } = effectsAt(t, w);
      assert.equal(Boolean(bubble), Boolean(e), '泡泡出現時間 ' + t);
      if (!e) {
        if (bubbles.some(({ t0, t1 }) => Math.abs(t0 - t) <= 1 / 60 + 1e-8 || Math.abs(t1 - t) <= 1 / 60 + 1e-8)) {
          assert.ok(Buffer.from(comp.render(t).indices).equals(control.render(t).indices), '泡泡在劇本時段外仍可見 ' + t);
        }
        continue;
      }
      const cast = actorsAt(t, demo);
      const eng = cast.find((a) => a.id === 'eng');
      const engPixels = actorPixels(eng, demo);
      const top = Math.min(...engPixels.map(([, y]) => y));
      const head = engPixels.filter(([, y]) => y === top).map(([x]) => x);
      const middle = (Math.min(...head) + Math.max(...head)) / 2;
      assert.ok(Math.abs(bubble.tail.x - middle) <= 3, '泡泡尾巴 ' + t);
      const gap = top - (bubble.y + 21);
      assert.ok(gap >= 2 && gap <= 14, '泡泡高度 ' + t);
      assert.deepEqual(bubble.symbols, e.symbols);
      assert.equal(bubble.basis, e.basis);
      const pixels = raster((set) => drawBubble(set, bubble));
      const width = 18 * e.symbols.length + 4;
      const other = new Set(cast.filter((a) => a.id !== 'eng').flatMap((a) => actorPixels(a, demo)).map(([x, y]) => pos(x, y)));
      const canvas = comp.render(t).indices;
      for (const [p, color] of pixels) {
        assert.equal(canvas[p], color, '泡泡合成少畫或顏色錯誤 ' + t);
        const x = p % 960, y = Math.floor(p / 960);
        assert.ok(has(x, y, { ...L.interior, ...L.floors[eng.floor] }), '泡泡超出室內 ' + t);
        assert.ok(!other.has(p) && !rackPixels.has(p) && ![...fixed, L.neon[eng.floor]].some((box) => has(x, y, box)), '泡泡遮住禁區 ' + t);
        assert.ok(x >= bubble.x && x < bubble.x + width && y >= bubble.y && y < bubble.y + 26);
      }
      assert.equal(pixels.get(pos(bubble.x + 1, bubble.y + 3)), 63);
      for (let x = 3; x < width - 3; x++) {
        assert.equal(pixels.get(pos(bubble.x + x, bubble.y)), e.basis === 'bystander' && x % 4 >= 2 ? 63 : 0);
      }
      assert.equal(pixels.get(pos(bubble.tail.x, bubble.tail.y)), 0);
    }
    add('D4-fx-bubble', true, '180 秒逐格比對劇本、人物圖集與泡泡像素');
  });

  await guard('D4-fx-beacon', () => {
    const w = setup();
    const comp = createCompositor({ doc: demo, world: w, demo: true });
    assert.deepEqual(beacons.map(({ floor }) => floor), floors);
    for (const e of beacons) assert.equal(e.t1 - e.t0, 6);
    assert.equal(roof.t1 - roof.t0, 4);
    const lampFrames = Array.from({ length: 8 }, (_, i) =>
      [...raster((set) => drawLamp(set, { x: 0, y: 0 }, true, i)).values()].join(','));
    assert.equal(new Set(lampFrames).size, 8);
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
      if (e) {
        const f = Math.floor((t - e.t0) * 8) % 8;
        assert.equal(actual.beacon.frame, f, '警示燈轉速 ' + t);
        const signature = e.floor + f;
        if (!sweeps.has(signature)) {
          const pixels = sweepPixels(actual.beacon);
          sweeps.set(signature, pixels);
          const band = L.floors[e.floor];
          const ratio = new Set(pixels).size / (813 * (band.y1 - band.y0));
          peak = Math.max(peak, ratio);
          assert.ok(ratio <= 0.25);
          assert.ok(pixels.every((p) => {
            const x = p % 960, y = Math.floor(p / 960);
            return x >= 122 && x < 935 && y >= band.y0 && y < band.y1 &&
              !has(x, y, { x0: 316, x1: 636, y0: 386, y1: 540 });
          }));
        }
      }
      const sample = [e?.floor, actual.beacon?.frame, actual.roof, Math.floor(t / 30)].join('/');
      if (checked.has(sample)) continue;
      checked.add(sample);
      const normal = comp.render(t, { omitEffects: true }).indices;
      const frame = comp.render(t).indices;
      for (const [floor, rect] of Object.entries(lamps)) {
        const x = rect.x + 4, y = rect.y + 2;
        assert.equal(frame[pos(x, y)], floor === e?.floor ? 63 : 65);
        assert.ok(!has(x, y, { x0: 316, x1: 636, y0: 386, y1: 540 }));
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
    add('D4-fx-beacon', true, '180 秒逐格，掃光最大 ' + (100 * peak).toFixed(2) + '%');
  });
  await guard('D4-fx-flicker', () => {
    const w = setup();
    const result = measureFxFlicker({
      timeAt: (t) => effectsAt(t, w),
      render: createCompositor({ doc: demo, world: w, demo: true }).render,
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
