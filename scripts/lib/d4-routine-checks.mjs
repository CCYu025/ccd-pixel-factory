import assert from 'node:assert/strict';
import { isOptional, routineEvents } from '../../src/d4/routines.js';
import { createTimeline } from '../../src/d4/state.js';
import { createDeliveryTiming } from '../../src/d4/delivery.js';
import { actorsAt } from '../../src/d4/actors.js';
import { actorFrames, drawActor, opaqueActorPixels } from '../../src/d4/actor-sprites.js';
import { B1_CELLS, B2_GLASS, PATH_B } from '../../src/d4/layout.js';

const specs = {
  tablet: { id: 'eng', frames: [6], duration: [3, 4] },
  pick: { id: 'op', frames: [6, 7], duration: [2.8, 2.8], phases: [0.8, 2], gap: [10, 16] },
  type: { id: 'insp', frames: [2, 3], duration: [2, 3], gap: [6, 10] },
  lookUp: { id: 'insp', frames: [4], duration: [1.2, 1.2] },
  turn: { id: 'insp', frames: [5], duration: [1, 1], gap: [6, 9] },
  drag: { id: 'lab', frames: [3], duration: [0.6, 0.6] },
  click: { id: 'lab', frames: [2], duration: [0.3, 0.3] },
  lean: { id: 'lab', frames: [4], duration: [1.5, 1.5], gap: [12, 18] },
  blink: { id: 'robot', frames: [8], duration: [0.15, 0.15], gap: [4, 7] },
  scan: { id: 'robot', frames: [2, 3], duration: [1.6, 1.6], phases: [0.8, 0.8], gap: [10, 15] },
  antenna: { id: 'robot', frames: [6], duration: [0.5, 0.5] },
};
const rate = 60;
// 固定種子 verify/round5 的雜湊映射至 0–111111。
export const sampledCycles = [0, 1, 2, 49, 2142, 111110, 50870, 80391, 104616, 44874, 88190];
const optionalActions = ["tablet", "pick", "type", "lean", "scan"];
const scheduleCycles = [...new Set([
  ...Array.from({ length: 50 }, (_, round) => round),
  ...sampledCycles,
  ...[1000, 2141, 2142, 11111, 100000, 111110].flatMap((round) => [round - 1, round]),
])];
const end = 90;
const tolerance = 1 / rate + 1e-8;
const classify = ({ id, frame }) => Object.keys(specs).find((name) =>
  specs[name].id === id && specs[name].frames.includes(frame));
const stateAt = (doc, t) => doc.segments.find(({ from, to }) => t >= from && t < to)?.state;
const inRange = (n, [min, max]) => n >= min - tolerance && n <= max + tolerance;

export function scanRoutines(doc, cycle = 0) {
  const instances = Object.fromEntries(Object.keys(specs).map((name) => [name, []]));
  const previous = new Map();
  const changes = {};
  for (let i = cycle > 0 ? -rate - 1 : 0; i < doc.cycle * rate; i++) {
    const t = cycle * doc.cycle + i / rate;
    const cast = actorsAt(t, doc);
    for (const actor of cast) {
      const name = classify(actor);
      const prior = previous.get(actor.id);
      if (prior && prior.frame !== actor.frame) (changes[actor.id] ??= []).push(i);
      if (i < 0) {
        previous.set(actor.id, { frame: actor.frame });
        continue;
      }
      let visit;
      if (name) {
        if (prior?.name !== name) {
          visit = { t, end: t, frames: [], state: stateAt(doc, i / rate) };
          instances[name].push(visit);
        } else visit = prior.visit;
        if (!visit.frames.length || prior?.frame !== actor.frame) visit.frames.push({ t, frame: actor.frame });
        visit.end = cycle * doc.cycle + (i + 1) / rate;
      }
      previous.set(actor.id, { name, frame: actor.frame, visit });
    }
  }
  return {
    classify, instances,
    frequency() {
      const peaks = {};
      for (const [id, frames] of Object.entries(changes)) {
        assert.ok(frames.every((frame, i) => i === 0 || frame < 0 || frame - frames[i - 1] >= 8),
          id + ' 相鄰換格間隔小於 0.125 秒');
        assert.ok(frames.every((frame, i) => i < 4 || frame - frames[i - 4] >= rate), id + ' 一秒內換格超過四次');
      }
      for (const name of ['type']) {
        const gaps = instances[name].flatMap(({ t: start, frames }) => frames.slice(1)
          .map(({ t }, i) => t - frames[i].t)
          .slice(Number(cycle > 0 && start === cycle * doc.cycle)));
        const peak = gaps.length ? 1 / Math.min(...gaps) : 0;
        assert.ok(peak <= 2 + 1e-8, name + ' 換格頻率超過 2 Hz');
        peaks[name] = peak.toFixed(2);
      }
      const handTransitions = [...instances.drag, ...instances.click].map(({ t }) => t).sort((a, b) => a - b);
      const handGaps = handTransitions.slice(1).map((t, i) => t - handTransitions[i]);
      const handPeak = 1 / Math.min(...handGaps);
      assert.ok(handPeak <= 2 + 1e-8, '拖曳與點擊換格頻率超過 2 Hz');
      peaks['drag/click'] = handPeak.toFixed(2);
      return Object.entries(peaks).map(([name, peak]) => name + ' ' + peak + ' Hz').join('、');
    },
  };
}

export function checkRoutineFrequency(doc) {
  const crowded = structuredClone(doc);
  const hold = 0.18;
  crowded.actors.definitions.insp.routines.type.hold = hold;
  const events = routineEvents(crowded, doc.cycle).filter(({ id }) => id === 'insp');
  const type = events.find((event) => event.action === 'type' && events.every((other) =>
    other === event || other.start >= event.end || other.end <= event.start));
  assert.ok(type && type.end - type.start > 1 && Math.floor(1 / hold) === 5);
  const frames = Array.from({ length: rate }, (_, i) =>
    actorsAt(type.start + i / rate, crowded).find(({ id }) => id === 'insp').frame);
  const changes = frames.filter((frame, i) => i > 0 && frame !== frames[i - 1]);
  assert.ok(changes.length > 0 && changes.length <= 4, '合成排程應限制一秒內的五次候選換格');
  return sampledCycles.map((cycle) => '第 ' + (cycle + 1) + ' 輪 ' +
    scanRoutines(doc, cycle).frequency()).join('；');
}

const pixel = (frame, x, y) => frame.indices[y * 960 + x];
function hasColor(frame, { x0, x1, y0, y1 }, color) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (pixel(frame, x, y) === color) return true;
  }
  return false;
}

export function routineSync(doc, render) {
  const { instances } = scanRoutines(doc);
  const frameCache = new Map();
  const at = (i) => {
    if (!frameCache.has(i)) frameCache.set(i, render(i / rate));
    return frameCache.get(i);
  };
  function visible(visit, action) {
    const i = Math.round(visit.t * rate);
    const rendered = at(i);
    const { id, frames } = specs[action];
    const actor = actorsAt(visit.t, doc).find((candidate) => candidate.id === id);
    assert.ok(frames.includes(actor.frame), action);
    const eng = actorsAt(visit.t, doc).find(({ id }) => id === 'eng');
    const covered = opaqueActorPixels(eng, actorFrames.eng[eng.floor][eng.frame]);
    let count = 0;
    drawActor((x, y, color) => {
      if (covered.has(y * 960 + x)) return;
      assert.equal(pixel(rendered, x, y), color, action + ' 人物格未完整合成');
      count++;
    }, actor, actorFrames[id][actor.floor][actor.frame]);
    assert.ok(count, action + ' 人物格透明');
    return i;
  }
  for (const visit of instances.lookUp) {
    const i = visible(visit, 'lookUp');
    assert.ok(visit.state !== 'stop', '停機時抬頭');
    const start = Math.max(0, i - 3);
    let seen = false;
    for (let j = start; j <= i; j++) {
      const before = at(j - 1), after = at(j);
      for (const [index, cell] of B1_CELLS.entries()) {
        if (after.info.cells[index] === null || after.info.cells[index] === before.info.cells[index]) continue;
        for (let y = cell.y0; y < cell.y1 && !seen; y++) for (let x = cell.x0; x < cell.x1; x++) {
          if (pixel(before, x, y) !== pixel(after, x, y) && pixel(at(i), x, y) === pixel(after, x, y)) {
            seen = true;
            break;
          }
        }
      }
    }
    assert.ok(seen, '抬頭前未見新照片 ' + visit.t);
  }
  for (const visit of instances.click) {
    const i = visible(visit, 'click');
    assert.ok(Math.abs(visit.t % doc.annotate.period - doc.annotate.boxAt) <= tolerance &&
      hasColor(at(i), B2_GLASS, 52) && !hasColor(at(i - 1), B2_GLASS, 52), '點擊未對準黃框 ' + visit.t);
  }
  const { period, boxAt, dotOffset, dotEvery } = doc.annotate;
  assert.equal(instances.click.length, Math.ceil((end - boxAt) / period), '黃框與點擊次數不符');
  assert.equal(instances.antenna.length, Math.ceil((end - dotOffset) / dotEvery), '光點與天線亮次數不符');
  for (const [index, drag] of instances.drag.entries()) {
    assert.ok(Math.abs(drag.end - instances.click[index]?.t) <= tolerance, '拖曳與點擊未接合');
  }
  const [x, y] = PATH_B.at(-1);
  for (const visit of instances.antenna) {
    visible(visit, 'antenna');
    const step = 1 / 300;
    const sample = (t) => pixel(render(t), x, y) === 55;
    let last = -Infinity;
    for (let j = -30; j <= 1; j++) {
      const t = visit.t + j * step;
      if (sample(t)) last = t;
    }
    assert.ok(last < visit.t && visit.t - last <= 0.1, '天線未對準光點終格 ' + visit.t);
    assert.ok(!sample(last + step), '光點仍在終點時天線已亮 ' + visit.t);
  }
  for (const cycle of sampledCycles.slice(1)) {
    const from = cycle * doc.cycle;
    const to = from + doc.cycle;
    for (const event of routineEvents(doc, to, from).filter(({ id, action }) => !isOptional(id, action))) {
      const startFrame = Math.ceil(Math.max(from, event.start) * rate - 1e-8);
      const endFrame = Math.ceil(Math.min(to, event.end) * rate - 1e-8) - 1;
      for (const frame of new Set([startFrame, endFrame])) {
        visible({ t: frame / rate }, event.action);
        frameCache.delete(frame);
      }
    }
  }
  return '新照片 ' + instances.lookUp.length + ' 次、黃框 ' + instances.click.length + ' 次、光點 ' + instances.antenna.length + ' 次';
}

export function checkRoutineSchedule(doc) {
  const cold = structuredClone(doc);
  const began = performance.now();
  assert.equal(actorsAt(1e7, cold).length, 5);
  const coldMs = performance.now() - began;
  assert.ok(coldMs < 50, '冷啟動超過 50 毫秒：' + coldMs.toFixed(2));
  const timeline = createTimeline(doc);
  const { arrivals, T_ANNOTATE_DATA } = createDeliveryTiming(doc, timeline);
  const epsilon = 1e-8;
  const ranges = {};
  const typing = [Infinity, 0];
  let visiblePeak = 0;
  let peak = 0;
  for (const round of scheduleCycles) {
    const from = round * doc.cycle;
    const to = from + doc.cycle;
    const startWindow = Math.max(0, from - doc.cycle);
    const events = routineEvents(doc, to, startWindow);
    const grouped = Object.fromEntries(Object.keys(specs).map((action) => [action, []]));
    const edges = [];
    const photos = arrivals(timeline.motion(startWindow), timeline.motion(to))
      .map(({ tA }) => tA).filter((t) => t >= startWindow && t < to);
    for (const event of events) grouped[event.action].push(event);
    for (const [action, visits] of Object.entries(grouped)) {
      assert.ok(visits.some(({ start }) => start >= from), action + ' 沒有出現 ' + round);
      let previous;
      for (const { id, start, end } of visits) {
        if (start >= from) {
          const spec = specs[action];
          assert.equal(id, spec.id);
          assert.ok(end - start >= spec.duration[0] - epsilon && end - start <= spec.duration[1] + epsilon,
            action + ' 持續時間不符 ' + start);
          if (action === 'pick' || action === 'lookUp') {
            assert.ok(!timeline.isStop(start) && !timeline.isStop(end - epsilon), action + ' 出現在停機期間');
          }
          if (action === 'turn') assert.ok(timeline.isStop(start) && timeline.isStop(end - epsilon), '轉頭超出停機段');
          if (isOptional(id, action)) edges.push([start, 1], [end, -1]);
          const sameRun = previous !== undefined && timeline.lastStopEnd(start) === timeline.lastStopEnd(previous);
          const gap = start - previous;
          if (previous !== undefined && spec.gap && (action !== 'turn' || sameRun)) {
            assert.ok(gap >= spec.gap[0] - epsilon && gap <= spec.gap[1] + epsilon,
              action + ' 間隔不符 ' + previous + ' → ' + start);
            const [min, max] = ranges[action] ?? [Infinity, -Infinity];
            ranges[action] = [Math.min(gap, min), Math.max(gap, max)];
          }
          if (action === 'lookUp') {
            assert.ok(photos.some((t) => Math.abs(t - start) <= 0.1), '抬頭偏離 B1 新照片 ' + start);
            if (sameRun) {
              assert.ok(gap >= 5 - epsilon, '抬頭間隔少於 5 秒 ' + start);
              assert.ok(!photos.some((t) => t >= previous + 8 && t < start), '抬頭錯過 B1 新照片 ' + start);
            }
          }
        }
        previous = start;
      }
    }
    for (const { from: stop, to: restart, state } of timeline.segs) {
      if (state !== 'stop') continue;
      assert.ok(grouped.turn.some(({ start }) => start >= from + stop && start < from + restart), '停機段未轉頭');
      const first = photos.find((t) => t >= from + restart);
      if (first !== undefined) assert.ok(grouped.lookUp.some(({ start }) => Math.abs(start - first) <= 0.1),
        '復機後第一張 B1 新照片未抬頭 ' + first);
    }
    const { period, boxAt, dotEvery, dotOffset } = doc.annotate;
    for (const [action, first, step] of [
      ['drag', boxAt - 0.6, period], ['click', boxAt, period],
      ['antenna', dotOffset + T_ANNOTATE_DATA, dotEvery],
    ]) {
      const times = grouped[action].filter(({ start }) => start >= from).map(({ start }) => start);
      const expected = [];
      for (let n = Math.max(0, Math.ceil((from - first) / step)); first + n * step < to; n++) {
        expected.push(first + n * step);
      }
      assert.equal(times.length, expected.length, action + ' 次數不符 ' + round);
      assert.ok(times.every((t, i) => Math.abs(t - expected[i]) <= (action === 'antenna' ? 0.1 : epsilon)),
        action + ' 未對準同步事件 ' + round);
    }
    const displayed = new Map();
    for (let i = 0; i < doc.cycle * rate; i++) {
      const t = from + i / rate;
      let count = 0;
      for (const actor of actorsAt(t, doc)) {
        const action = classify(actor);
        const visible = optionalActions.includes(action);
        if (visible) count++;
        if (action === 'tablet') assert.equal(actor.mode, 'dwell', '工程師在巡視點以外看平板');
        const scheduled = grouped[action]?.find(({ start, end }) => start <= t && t < end);
        if (visible) assert.ok(scheduled, action + " 顯示在排程時段外 " + round + "/" + i);
        if (visible) displayed.set(scheduled, (displayed.get(scheduled) ?? 0) + 1);
      }
      assert.ok(count <= 2, "畫面同時超過兩人做可選動作 " + round + "/" + i);
      visiblePeak = Math.max(visiblePeak, count);
    }
    for (const action of optionalActions) {
      for (const event of grouped[action].filter(({ start }) => start >= from)) {
        const overrides = events.filter(({ id, action: other, start, end }) =>
          id === event.id && !optionalActions.includes(other) && start < event.end && end > event.start);
        const first = Math.max(0, Math.floor((event.start - from) * rate));
        const last = Math.ceil((event.end - from) * rate) + 1;
        let expected = 0;
        for (let i = first; i < Math.min(last, doc.cycle * rate); i++) {
          const t = from + i / rate;
          if (t >= event.start && t < event.end && !overrides.some(({ start, end }) => start <= t && t < end)) {
            expected++;
          }
        }
        const frames = displayed.get(event) ?? 0;
        assert.equal(frames, expected, action + " 畫面持續格數不符 " + round);
        if (overrides.length) continue;
        assert.ok(inRange(frames / rate, specs[action].duration), action + " 畫面持續時間不符 " + round);
        if (action === "type") {
          typing[0] = Math.min(typing[0], frames / rate);
          typing[1] = Math.max(typing[1], frames / rate);
        }
      }
    }
    let active = 0;
    for (const [time, delta] of edges.sort(([a, da], [b, db]) => a - b || da - db)) {
      active += delta;
      peak = Math.max(peak, active);
      assert.ok(active <= 2, '同時超過兩人做可選動作 ' + time);
    }
  }
  return { peak, ranges, coldMs, visiblePeak, typing };
}

export function crossCheckRoutineEvents(doc) {
  let interruptedTyping = 0;
  for (const cycle of sampledCycles) {
    const from = cycle * doc.cycle;
    const to = from + doc.cycle;
    const events = routineEvents(doc, to, from);
    for (let i = 0; i < doc.cycle * rate; i++) {
      const t = from + i / rate;
      for (const actor of actorsAt(t, doc)) {
        const active = events.filter(({ id, start, end }) => id === actor.id && start <= t && t < end);
        const override = active.find(({ id, action }) => !isOptional(id, action));
        const optional = active.find(({ id, action }) => isOptional(id, action));
        if (!override && optional && events.some(({ id, action, start, end }) =>
          id === actor.id && !isOptional(id, action) && start < optional.end &&
          end > optional.start && end <= t)) {
          assert.equal(classify(actor), optional.action, '覆蓋結束後未恢復可選動作 ' + actor.id + ' ' + t);
        }
        if (override) {
          assert.equal(classify(actor), override.action, '短暫動作未覆蓋畫面 ' + actor.id + ' ' + t);
          if (override.action === 'lookUp' && active.some(({ action }) => action === 'type')) interruptedTyping++;
        }
      }
    }
    const { instances } = scanRoutines(doc, cycle);
    for (const action of ['tablet', 'pick', 'type', 'lean', 'scan']) {
      assert.ok(instances[action].length, action + ' 未顯示 ' + cycle);
    }
    for (const visit of instances.pick) {
      assert.deepEqual(visit.frames.map(({ frame }) => frame), specs.pick.frames);
      visit.frames.forEach(({ t }, phase) => assert.ok(inRange(
        (visit.frames[phase + 1]?.t ?? visit.end) - t, [specs.pick.phases[phase], specs.pick.phases[phase]]),
      '撿零件分段時間不符'));
    }
  }
  assert.ok(interruptedTyping > 0, '未抽到打字期間抬頭的畫面');
}

export function checkRoutinePurity(doc) {
  const times = [...new Set([10, 4000, 1e7, ...Array.from({ length: 150 }, (_, i) => i * doc.cycle / 3 + (i % 7) / 30)])]
    .sort((a, b) => a - b);
  const snapshots = (order) => {
    const world = structuredClone(doc);
    return new Map(order.map((t) => [t, actorsAt(t, world)]));
  };
  const expected = snapshots(times);
  for (const order of [times.slice().reverse(), [4000, 10, ...times.filter((t) => t !== 4000 && t !== 10)
    .sort((a, b) => Math.sin(a * 19) - Math.sin(b * 19))]]) {
    const actual = snapshots(order);
    for (const t of times) assert.deepEqual(actual.get(t), expected.get(t), '呼叫順序改變排程 ' + t);
  }
}
