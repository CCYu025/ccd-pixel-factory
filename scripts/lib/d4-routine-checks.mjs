import assert from 'node:assert/strict';
import { routineAt, routineEvents } from '../../src/d4/routines.js';
import { createTimeline } from '../../src/d4/state.js';
import { createDeliveryTiming } from '../../src/d4/delivery.js';
import { actorsAt, phaseOf } from '../../src/d4/actors.js';
import { actorFrames, drawActor } from '../../src/d4/actor-sprites.js';
import { B1_CELLS, B2_GLASS, PATH_B } from '../../src/d4/layout.js';

const specs = {
  tablet: { id: 'eng', frames: [6, 7], duration: [3, 4], gap: [8, 14] },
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
const sampledCycles = [0, 1, 2, 49];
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
  for (let i = 0; i < doc.cycle * rate; i++) {
    const t = cycle * doc.cycle + i / rate;
    const cast = actorsAt(t, doc);
    for (const actor of cast) {
      const name = classify(actor);
      const prior = previous.get(actor.id);
      if (i && prior.frame !== actor.frame) (changes[actor.id] ??= []).push(i);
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
        assert.ok(frames.every((frame, i) => i < 4 || frame - frames[i - 4] >= rate), id + ' 一秒內換格超過四次');
      }
      for (const name of ['tablet', 'type']) {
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
    let count = 0;
    drawActor((x, y, color) => {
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
    for (const event of routineEvents(doc, to).filter(({ start, end }) => end > from && start < to)) {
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

function checkEventFrequency(doc, events, finish) {
  const epsilon = 1e-7;
  for (const [id, { idle, routines }] of Object.entries(doc.actors.definitions)) {
    const phase = phaseOf(id);
    const idleStep = idle.period / 2;
    const boundaries = [];
    for (let n = 1; n * idleStep - phase * idle.period < finish; n++) {
      boundaries.push(n * idleStep - phase * idle.period);
    }
    for (const event of events) {
      if (event.id !== id) continue;
      const { action, start, end } = event;
      boundaries.push(start, end);
      const { hold } = routines[action];
      if (hold === undefined) continue;
      if (action === 'tablet' || action === 'type') {
        assert.ok(hold >= 0.5, action + ' 換格頻率超過 2 Hz ' + start);
        for (let t = start + hold; t < end - epsilon; t += hold) boundaries.push(t);
      } else {
        assert.ok(Math.abs(hold - specs[action].phases[0]) < epsilon, action + ' 分段時間不符 ' + start);
        boundaries.push(start + hold);
      }
    }
    boundaries.sort((a, b) => a - b);
    const frame = (t) => actorsAt(t, doc).find((actor) => actor.id === id).frame;
    const changes = boundaries.filter((t, i) => t > epsilon && t < finish - epsilon &&
      (i === 0 || t - boundaries[i - 1] > epsilon) && frame(t - epsilon) !== frame(t + epsilon));
    for (let i = 4; i < changes.length; i++) {
      assert.ok(changes[i] - changes[i - 4] >= 1 - epsilon,
        id + ' 一秒內換格超過四次 ' + changes[i - 4] + ' → ' + changes[i]);
    }
  }
}

export function checkRoutineSchedule(doc, events = routineEvents(doc, 50 * doc.cycle)) {
  const finish = 50 * doc.cycle;
  const timeline = createTimeline(doc);
  const { arrivals, T_ANNOTATE_DATA } = createDeliveryTiming(doc, timeline);
  const photos = arrivals(timeline.motion(0), timeline.motion(finish))
    .map(({ tA }) => tA).filter((t) => t >= 0 && t < finish);
  const stops = Array.from({ length: 51 }, (_, cycle) => doc.segments
    .filter(({ state }) => state === 'stop')
    .map(({ from, to }) => ({ from: from + cycle * doc.cycle, to: to + cycle * doc.cycle }))).flat();
  const epsilon = 1e-8;
  const grouped = Object.fromEntries(Object.keys(specs).map((action) => [action, []]));
  const edges = [];
  for (const { id, action, start, end } of events) {
    const spec = specs[action];
    assert.ok(spec && spec.id === id && start >= 0 && start < finish && end > start, action + ' 事件不符');
    assert.ok(end - start >= spec.duration[0] - epsilon && end - start <= spec.duration[1] + epsilon,
      action + ' 持續時間不符 ' + start);
    const stop = stops.find(({ from, to }) => start < to && end > from);
    if (action === 'pick') assert.ok(!stop, '停機時撿零件 ' + start);
    if (action === 'lookUp') assert.ok(!stop, '停機時抬頭 ' + start);
    if (action === 'turn') assert.ok(stop && start >= stop.from && end <= stop.to, '非停機段內轉頭 ' + start);
    grouped[action].push({ start, end });
    edges.push({ time: start, id, change: 1 }, { time: end, id, change: -1 });
  }
  const ranges = {};
  for (const [action, visits] of Object.entries(grouped)) {
    assert.ok(visits.length, action + ' 沒有出現');
    if (action === 'tablet' || action === 'type') {
      const durations = new Set(visits.map(({ start, end }) => Math.round((end - start) * 300)));
      assert.ok(durations.size > 1, action + ' 在 50 輪內的持續時間沒有變化');
    }
    visits.sort((a, b) => a.start - b.start);
    const gaps = [];
    for (let i = 1; i < visits.length; i++) {
      const a = visits[i - 1].start;
      const b = visits[i].start;
      const stopped = stops.some(({ from }) => from > a && from <= b);
      if (action === 'turn' && stopped) continue;
      const gap = b - a;
      gaps.push(gap);
      if (specs[action].gap) {
        const [min, max] = specs[action].gap;
        assert.ok(gap >= min - epsilon && gap <= max + epsilon, action + ' 間隔不符 ' + a + ' → ' + b);
      }
    }
    if (gaps.length) ranges[action] = [Math.min(...gaps), Math.max(...gaps)];
  }
  const runningLookGaps = [];
  const looks = grouped.lookUp.map(({ start }) => start).sort((a, b) => a - b);
  for (const [index, start] of looks.entries()) {
    assert.ok(photos.some((time) => Math.abs(time - start) <= 0.1), '抬頭偏離 B1 新照片 ' + start);
    const previous = looks[index - 1];
    if (previous === undefined || stops.some(({ from }) => from > previous && from <= start)) continue;
    const gap = start - previous;
    runningLookGaps.push(gap);
    assert.ok(gap >= 5 - epsilon, '抬頭間隔少於 5 秒 ' + previous + ' → ' + start);
    assert.ok(!photos.some((time) => time >= previous + 8 - epsilon && time < start - epsilon),
      '抬頭錯過 B1 新照片 ' + previous + ' → ' + start);
  }
  const active = new Set();
  let peak = 0;
  edges.sort((a, b) => a.time - b.time || a.change - b.change);
  for (const { time, id, change } of edges) {
    if (change < 0) active.delete(id);
    else {
      assert.ok(!active.has(id), id + ' 動作重疊 ' + time);
      active.add(id);
      peak = Math.max(peak, active.size);
      assert.ok(peak <= 2, '同時超過兩人動作 ' + time);
    }
  }
  if (runningLookGaps.length) ranges.lookUpRunning = [Math.min(...runningLookGaps), Math.max(...runningLookGaps)];
  for (const { from, to } of stops.filter((stop) => stop.to <= finish)) {
    assert.ok(grouped.turn.some(({ start }) => start >= from && start < to), '停機段未轉頭 ' + from);
    const first = photos.find((time) => time >= to);
    if (first !== undefined) assert.ok(grouped.lookUp.some(({ start }) => Math.abs(start - first) <= 0.1),
      '復機後第一張 B1 新照片未抬頭 ' + first);
  }
  const { period, boxAt, dotEvery, dotOffset } = doc.annotate;
  const expectedStarts = (first, step) => Array.from({ length: Math.ceil((finish - first) / step) }, (_, i) => first + i * step);
  for (const [action, times] of Object.entries({
    drag: expectedStarts(boxAt - 0.6, period),
    click: expectedStarts(boxAt, period),
    antenna: expectedStarts(dotOffset + T_ANNOTATE_DATA, dotEvery),
  })) {
    assert.equal(grouped[action].length, times.length, action + ' 次數不符');
    grouped[action].forEach(({ start }, i) => assert.ok(Math.abs(start - times[i]) <=
      (action === 'antenna' ? 0.1 : epsilon), action + ' 未對準同步事件 ' + start));
  }
  checkEventFrequency(doc, events, finish);
  return { peak, ranges };
}

export function crossCheckRoutineEvents(doc, events = routineEvents(doc, (sampledCycles.at(-1) + 1) * doc.cycle)) {
  for (const cycle of sampledCycles) {
    const from = cycle * doc.cycle;
    const to = from + doc.cycle;
    const byActor = Object.keys(doc.actors.definitions).map((id) => [id,
      events.filter((event) => event.id === id && event.start < to && event.end > from)]);
    for (let i = 0; i < doc.cycle * rate; i++) {
      const t = from + i / rate;
      const cast = actorsAt(t, doc);
      for (const [id, visits] of byActor) {
        const action = visits.find(({ start, end }) => t >= start && t < end)?.action;
        assert.equal(classify(cast.find((actor) => actor.id === id)), action, '事件與人物格不符 ' + id + ' ' + t);
      }
    }
  }
  const { instances, frequency } = scanRoutines(doc);
  for (const [action, visits] of Object.entries(instances)) {
    const spec = specs[action];
    if (spec.phases) for (const visit of visits.filter(({ end: until }) => until < doc.cycle)) {
      assert.deepEqual(visit.frames.map(({ frame }) => frame), spec.frames, action);
      visit.frames.forEach(({ t }, phase) => assert.ok(inRange(
        (visit.frames[phase + 1]?.t ?? visit.end) - t, [spec.phases[phase], spec.phases[phase]]), action + ' 分段時間不符'));
    }
  }
  return frequency();
}

export function checkRoutinePurity(doc) {
  const times = [...new Set([10, 4000, ...Array.from({ length: 150 }, (_, i) => i * doc.cycle / 3 + (i % 7) / 30)])]
    .sort((a, b) => a - b);
  const snapshots = (order) => {
    const world = structuredClone(doc);
    const ids = Object.keys(world.actors.definitions);
    return new Map(order.map((t) => [t, ids.map((id) => routineAt(id, t, world))]));
  };
  const expected = snapshots(times);
  for (const order of [times.slice().reverse(), [4000, 10, ...times.filter((t) => t !== 4000 && t !== 10)
    .sort((a, b) => Math.sin(a * 19) - Math.sin(b * 19))]]) {
    const actual = snapshots(order);
    for (const t of times) assert.deepEqual(actual.get(t), expected.get(t), '呼叫順序改變排程 ' + t);
  }
}
