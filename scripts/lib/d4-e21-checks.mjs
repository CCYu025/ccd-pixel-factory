import assert from 'node:assert/strict';
import { actorsAt } from '../../src/d4/actors.js';
import { createCompositor } from '../../src/d4/compose.js';
import { createDeliveryTiming } from '../../src/d4/delivery.js';
import { eventDoc } from '../../src/d4/e21.js';
import { lamps } from '../../src/d4/effects.js';
import { patrolAt } from '../../src/d4/patrol.js';
import { routineEvents } from '../../src/d4/routines.js';
import { createD4World } from '../../src/d4/state.js';
import { actorFrames } from '../../src/d4/actor-sprites.js';
import { CHUTE, L } from '../../src/d4/layout.js';
import { getIndices, W } from '../../src/art/bg-plate.js';
import { getMask, ZONES } from '../../src/art/bg-light.js';
import { PALETTE, ROLE, RGB, STEEL } from '../../src/palette-d4.js';
import { scanRoutines } from './d4-routine-checks.mjs';

const linear = (v) => v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4;
const luminance = RGB.map(([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b));

export async function checkE21({ guard, add, json, numbers, withPage }) {
  const base = json('data/d4-world.json');
  const script = json('data/d4-e21.json');
  const setup = () => {
    const doc = eventDoc(base, script);
    const world = createD4World({ doc, numbers });
    return { doc, world, event: doc.e21 };
  };
  await guard('D4-e21-timeline', () => {
    const { doc, world, event } = setup();
    assert.equal(world.info.cycle, 210);
    assert.equal(event.start, 8);
    const reference = json('data/event-scripts.json');
    const find = (value) => {
      if (!value || typeof value !== 'object') return;
      if (value.eventId === 'E21' && value.beats) return value.beats;
      for (const child of Object.values(value)) {
        const match = find(child);
        if (match) return match;
      }
    };
    const v1 = find(reference);
    assert.ok(v1, '找不到 V1 劇本');
    const keys = (beats) => beats.map(({ id, source }) => [id, source]);
    assert.deepEqual(keys(event.phases), keys(v1));
    const discover = event.phases.find(({ id }) => id === 'discover');
    assert.ok(event.recover - discover.from >= 0.5);
    for (let round = 0; round < 2; round++) {
      const transitions = [];
      let previous = 'run';
      for (let i = 0; i < 210 * 60; i++) {
        const phase = i / 60, t = round * 210 + phase;
        const state = world.at(t);
        assert.equal(state.state, phase >= 8 && phase < 28 ? 'slow' : 'run');
        if (state.state !== previous) transitions.push(phase);
        previous = state.state;
        if (phase >= 8 && phase < event.end) {
          assert.equal(state.patrolTime, round * 180 + 8);
          const actor = patrolAt(t, doc);
          assert.equal(actor.floor, '1F');
          assert.equal(actor.mode, 'dwell');
          assert.ok(base.actors.definitions.eng.idle.frames.includes(actorsAt(t, doc)[0].frame));
        }
      }
      assert.deepEqual(transitions, [8, 28]);
      const resume = round * 210 + event.end;
      for (const elapsed of [0, 1 / 60, 0.5, 5]) {
        const { phase, ...after } = patrolAt(resume + elapsed, doc);
        const { phase: expectedPhase, ...expected } = patrolAt(8 + elapsed, base);
        assert.ok(Math.abs(phase - expectedPhase) < 1e-8);
        assert.deepEqual(after, expected);
      }
    }
    add('D4-e21-timeline', true, '210 秒、首發 8 秒、12 拍出處符合 V1，兩圈各切入與切出一次，發現後 1 秒回升，巡視暫停 30 秒且原地接續');
  });

  await guard('D4-e21-beacon', async () => {
    const result = await withPage('?d4&static&t=0', { width: 960, height: 600 }, (pg) => pg.eval(`(() => {
      const { renderAt } = __pf;
      const context = document.getElementById('c').getContext('2d');
      const rects = ${JSON.stringify([...Object.values(lamps), L.roofLamp])};
      const rgb = ${JSON.stringify(RGB)};
      const alarm = rgb[${ROLE.alarmRed}].join();
      const glints = [[4,1],[6,1],[7,2],[6,3],[4,4],[2,3],[1,2],[2,1]];
      const dark = rgb[${ROLE.ngDark}].join();
      const pixel = (pixels, i) => pixels.slice(i * 4, i * 4 + 3).join();
      let on = 0;
      let unlitNeon;
      for (const t of [...Array.from({length: 210 * 8 + 1}, (_, i) => i / 8), 8 - 1/60, 28 - 1/60]) {
        renderAt(t);
        const active = t >= 8 && t < 28;
        const neon = context.getImageData(475, 100, 1, 1).data.slice(0, 3).join();
        if (t === 0) unlitNeon = neon;
        if ((neon !== unlitNeon) !== active) throw new Error('一樓霓虹與警燈時段不符 t=' + t);
        rects.forEach(({ x, y, w, h }, index) => {
          const px = context.getImageData(x, y, w, h).data;
          if (index === 4) {
            for (let p = 0; p < w * h; p++) if (pixel(px, p) === alarm) throw new Error('屋頂燈亮起');
            return;
          }
          const expected = active && index === 0;
          for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
            if ((dy === 0 && (dx < 2 || dx > 6)) || (dy === 1 && (dx === 0 || dx === 8))) continue;
            const c = pixel(px, dy * w + dx);
            const [gx, gy] = glints[Math.floor((t - 8) * 8 + 1e-8) % 8] ?? [];
            const wanted = dy >= 5 ? rgb[64].join() : !expected ? rgb[65].join() :
              (dy === 2 || dy === 3) && dx === 4 ? rgb[${ROLE.bubble}].join() :
              dx === gx && dy === gy ? dark : alarm;
            if (c !== wanted) throw new Error('燈罩或旋轉格不符 t=' + t + ' 燈=' + index);
          }
          if (expected) on++;
        });
      }
      return on;
    })()`));
    add('D4-e21-beacon', true, '最終畫布 1,683 個時間點，僅一樓紅燈亮 ' + result + ' 個取樣點，逐像素核對 8 格旋轉、其他燈熄滅及一樓霓虹 dim');
  });

  await guard('D4-e21-robot-feed', () => {
    const { doc, world, event } = setup();
    const timing = createDeliveryTiming(doc, world.timeline);
    const background = getIndices();
    let alongPipe = 0, pathSamples = 0;
    for (let i = 1; i < event.imagePath.length; i++) {
      const [x, y] = event.imagePath[i - 1], [nextX, nextY] = event.imagePath[i];
      const length = Math.ceil(Math.hypot(nextX - x, nextY - y));
      for (let step = 0; step < length; step++) {
        const px = Math.round(x + (nextX - x) * step / length);
        const py = Math.round(y + (nextY - y) * step / length);
        let visible = false;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const [r, g, b] = RGB[background[(py + dy) * W + px + dx]] ?? [0, 0, 0];
          visible ||= Math.max(g, b) >= 115 && Math.max(g, b) - r >= 40;
        }
        if (visible) alongPipe++;
        pathSamples++;
      }
    }
    assert.ok(pathSamples && alongPipe / pathSamples >= 0.9, 'B1 到 B3 的影像路徑偏離背景管線');
    const arrivals = timing.imageArrivals(0, 210).filter(({ from, to }) => from >= 0 && to < 210);
    const scans = routineEvents(doc, 210).filter(({ action }) => action === 'scan');
    assert.equal(scans.length, arrivals.length);
    const lag = Math.max(...scans.map(({ start, end }, i) => {
      assert.ok(end - start >= 0.59 && end - start <= 0.61);
      const lag = start - arrivals[i].to;
      assert.ok(lag >= 0 && lag <= 0.1);
      let visible = false;
      for (let frame = Math.ceil(arrivals[i].to * 60); frame / 60 <= arrivals[i].to + 0.1; frame++) {
        const { frame: pose } = actorsAt(frame / 60, doc).find(({ id }) => id === 'robot');
        if (doc.actors.definitions.robot.routines.scan.frames.includes(pose)) visible = true;
      }
      assert.ok(visible, '到達後 0.1 秒內未顯示處理姿勢 t=' + arrivals[i].to);
      return lag;
    }));
    const slow = scans.filter(({ start }) => world.at(start).state === 'slow').length;
    const run = scans.length - slow;
    const slowSpan = event.recover - event.start;
    assert.ok(slow / slowSpan <= 0.85 * run / (210 - slowSpan), 'slow 處理率未低於 run');
    const frequencies = scanRoutines(doc).frequency();
    let previous, min = Infinity, swaps = 0;
    for (let i = 0; i <= 210 * 60; i++) {
      const { frame } = actorsAt(i / 60, doc).find(({ id }) => id === 'robot');
      if (frame !== previous?.frame) {
        if (previous) { min = Math.min(min, i - previous.i); swaps++; }
        previous = { frame, i };
      }
    }
    assert.ok(min >= 9, '機器人姿勢少於 0.15 秒');
    const [a, b] = doc.actors.definitions.robot.routines.scan.frames.map((index) => actorFrames.robot.B3[index]);
    let peak = 0;
    for (let y = -a.h + 1; y < 10; y++) for (let x = -a.w + 1; x < a.w; x++) {
      if (y > 0) continue;
      let sum = 0;
      for (let dy = 0; dy < 10; dy++) for (let dx = 0; dx < 10; dx++) {
        const at = (sprite) => {
          const px = x + dx + Math.floor(sprite.w / 2), py = y + dy + sprite.h;
          return px >= 0 && px < sprite.w && py >= 0 && py < sprite.h ? luminance[sprite.indices[py * sprite.w + px]] ?? 0 : 0;
        };
        sum += at(a) - at(b);
      }
      peak = Math.max(peak, Math.abs(sum / 100));
    }
    assert.ok(peak < 0.1, 'scan 交替格亮度差 ' + peak);
    add('D4-e21-robot-feed', true, 'slow ' + slow + ' 次／20 秒、run ' + run + ' 次／190 秒，最大延遲 ' + lag.toFixed(3) + ' 秒，' + swaps + ' 次換格、最短 ' + min + ' 格，亮度差 ' + peak.toFixed(5) + '，管線取樣 ' + alongPipe + '/' + pathSamples + '，' + frequencies);
  });

  await guard('D4-e21-op-yield', () => {
    const { doc, event } = setup();
    let min = Infinity;
    for (let t = event.start; t < event.end; t += 1 / 60) {
      const op = actorsAt(t, doc).find(({ id }) => id === 'op');
      min = Math.min(min, op.x);
      assert.ok(op.x >= 600 && doc.actors.definitions.op.idle.frames.includes(op.frame));
    }
    assert.ok(routineEvents(doc, event.end, event.start).every(({ id, action }) => id !== 'op' || action !== 'pick'));
    add('D4-e21-op-yield', true, '30 秒逐格最低 x=' + min + '，補料動作 0 次');
  });

  await guard('D4-e21-jig', () => {
    const { doc, world, event } = setup();
    const fix = event.phases.find(({ id }) => id === 'fix3');
    assert.equal(event.jigFrom, fix.to);
    assert.ok(event.jigReset > event.end);
    assert.ok(['B2', 'B3'].includes(patrolAt(event.jigReset, doc).floor));
    const nearest = Math.min(event.jigReset - event.start, event.jigReset - event.recover, 210 + event.start - event.jigReset);
    assert.ok(nearest >= 60);
    const { x, y } = event.jig;
    assert.ok(Math.abs(x - CHUTE.at(-2)[0]) <= 10 && Math.abs(y - CHUTE.at(-2)[1]) <= 5);
    const mask = getMask();
    const coneIds = new Set(ZONES.filter(({ kind }) => kind === 'cone').map(({ id }) => id));
    const neon = L.neon['1F'];
    const comp = createCompositor({ doc, world });
    const tones = new Set(STEEL.map((hex) => PALETTE.indexOf(hex)));
    const pixels = [[0, -1, 1, 5], [0, 0, 0, 6], [0, 1, 0, 6]].flatMap(([, dy, left, right]) =>
      Array.from({ length: right - left }, (_, i) => [x + i + left, y + dy]));
    for (const [px, py] of pixels) {
      assert.ok(!coneIds.has(mask[py * 960 + px]), '治具覆蓋光錐');
      assert.ok(px < neon.x0 || px >= neon.x1 || py < neon.y0 || py >= neon.y1, '治具覆蓋霓虹');
      assert.ok(((px - 455) / 128) ** 2 + ((py - 192) / 14) ** 2 > 1, '治具覆蓋轉盤');
    }
    for (const [time, visible] of [[fix.to - 1/60, false], [fix.to, true], [event.end, true],
      [event.jigReset - 1/60, true], [event.jigReset, false], [210 + fix.to, true]]) {
      const frame = comp.render(time, { omitParts: true }).indices;
      const colored = pixels.every(([px, py]) => tones.has(frame[py * 960 + px]));
      assert.equal(colored, visible, '治具合成時刻 ' + time);
    }
    add('D4-e21-jig', true, '治具共 ' + pixels.length + ' 像素，t=' + fix.to + ' 出現，t=' + event.jigReset.toFixed(3) + ' 在 B2 消失，距最近速度切換 ' + nearest.toFixed(3) + ' 秒');
  });
}
