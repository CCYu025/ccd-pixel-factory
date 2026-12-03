import assert from 'node:assert/strict';
import { actorsAt } from '../../src/d4/actors.js';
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
const rate = 30;
const end = 90;
const tolerance = 1 / rate + 1e-8;
const classify = ({ id, frame }) => Object.keys(specs).find((name) =>
  specs[name].id === id && specs[name].frames.includes(frame));
const stateAt = (doc, t) => doc.segments.find(({ from, to }) => t >= from && t < to)?.state;
const inRange = (n, [min, max]) => n >= min - tolerance && n <= max + tolerance;

export function scanRoutines(doc, cycle = 0) {
  const origin = cycle * doc.cycle;
  const instances = Object.fromEntries(Object.keys(specs).map((name) => [name, []]));
  let previous = new Map();
  const simultaneous = [];
  const changes = {};
  for (let i = 0; i < end * rate; i++) {
    const t = i / rate;
    const cast = actorsAt(origin + t, doc);
    const busy = cast.filter(classify);
    if (busy.length > 2) simultaneous.push(t);
    for (const actor of cast) {
      const name = classify(actor);
      const prior = previous.get(actor.id);
      if (i && prior.frame !== actor.frame) (changes[actor.id] ??= []).push(i);
      let visit;
      if (name) {
        if (prior?.name !== name) {
          visit = { t, end: t, frames: [], state: stateAt(doc, t) };
          instances[name].push(visit);
        } else visit = prior.visit;
        if (!visit.frames.length || prior?.frame !== actor.frame) visit.frames.push({ t, frame: actor.frame });
        visit.end = (i + 1) / rate;
      }
      previous.set(actor.id, { name, frame: actor.frame, visit });
    }
  }
  return {
    classify, instances,
    schedule() {
      assert.equal(simultaneous.length, 0, '同時超過兩人動作，首格 ' + simultaneous[0]);
      for (const [name, visits] of Object.entries(instances)) {
        const spec = specs[name];
        assert.ok(visits.length, name + ' 沒有出現');
        for (const [index, visit] of visits.entries()) {
          if (name === 'pick') assert.ok(!doc.segments.some(({ from, to, state }) =>
            state === 'stop' && visit.t < to && visit.end > from), '停機時撿零件');
          if (name === 'turn') assert.ok(doc.segments.some(({ from, to, state }) =>
            state === 'stop' && visit.t >= from && visit.end <= to), '運轉時轉頭');
          assert.ok(inRange(visit.end - visit.t, spec.duration), name + ' 持續時間不符 ' + visit.t);
          if (spec.phases) {
            assert.deepEqual(visit.frames.map(({ frame }) => frame), spec.frames, name);
            visit.frames.forEach(({ t }, phase) => assert.ok(inRange(
              (visit.frames[phase + 1]?.t ?? visit.end) - t, [spec.phases[phase], spec.phases[phase]]), name + ' 分段時間不符'));
          }
          if (name === 'tablet' || name === 'type') assert.ok(visit.frames.every(({ t }, j) =>
            j === 0 || t - visit.frames[j - 1].t >= 0.5 - tolerance), name + ' 交替過快');
          const prior = visits[index - 1];
          const reset = prior && ['pick', 'turn'].includes(name) && doc.segments.some(({ from, state }) =>
            from > prior.t && from <= visit.t && state === 'stop');
          if (prior && spec.gap && !reset) assert.ok(inRange(visit.t - prior.t, spec.gap), name + ' 間隔不符 ' + (origin + visit.t));
        }
      }
      for (const [name, spanList] of Object.entries({
        tablet: [[0, end]], type: [[0, end]], lean: [[0, end]],
        scan: [[0, end]], blink: [[0, end]],
        pick: [[0, 60], [72, end]], turn: [[60, 72]],
      })) for (const [from, to] of spanList) {
        const times = instances[name].filter(({ t }) => t >= from && t < to).map(({ t }) => t);
        const [minimum, maximum] = specs[name].gap;
        assert.ok(times.length >= Math.floor((to - from) / maximum) &&
          times.length <= Math.ceil((to - from) / minimum), name + ' 動作次數不符');
        assert.ok(times.length > 0 && inRange(times[0] - from, specs[name].gap) &&
          to - times.at(-1) <= maximum + tolerance, name + ' 首尾間隔不符');
      }
      const { period, boxAt, dotEvery, dotOffset } = doc.annotate;
      const count = (first, step) => Math.ceil((origin + end - first) / step) - Math.ceil((origin - first) / step);
      assert.equal(instances.click.length, count(boxAt, period), '黃框與點擊次數不符');
      assert.equal(instances.drag.length, instances.click.length, '拖曳與點擊次數不符');
      assert.equal(instances.antenna.length, count(dotOffset, dotEvery), '光點與天線亮次數不符');
      const runTime = doc.segments.filter(({ state }) => state === 'run').reduce((sum, { from, to }) => sum + to - from, 0);
      const looks = instances.lookUp.filter(({ state }) => state === 'run').length;
      assert.ok(looks >= runTime / 8 - 1 && looks <= runTime / 5 + 1, '運轉時抬頭次數不符，輪次 ' + cycle + ' 次數 ' + looks);
      return Object.entries(instances).map(([name, visits]) => name + ' ' + visits.length).join('、');
    },
    frequency() {
      const peaks = {};
      for (const [id, frames] of Object.entries(changes)) {
        assert.ok(frames.every((frame, i) => i < 4 || frame - frames[i - 4] >= rate), id + ' 一秒內換格超過四次');
      }
      for (const name of ['tablet', 'type']) {
        const gaps = instances[name].flatMap(({ frames }) => frames.slice(1).map(({ t }, i) => t - frames[i].t));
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
    const { id, frames } = specs[action];
    const actor = actorsAt(visit.t, doc).find((candidate) => candidate.id === id);
    assert.ok(frames.includes(actor.frame), action);
    let count = 0;
    drawActor((x, y, color) => {
      assert.equal(pixel(at(i), x, y), color, action + ' 人物格未完整合成');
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
  const runTime = doc.segments.filter(({ state }) => state === 'run').reduce((sum, { from, to }) => sum + to - from, 0);
  const looks = instances.lookUp.filter(({ state }) => state === 'run').length;
  assert.ok(looks >= runTime / 8 - 1 && looks <= runTime / 5 + 1, '運轉時抬頭次數不符 ' + looks);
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
  return '新照片 ' + instances.lookUp.length + ' 次、黃框 ' + instances.click.length + ' 次、光點 ' + instances.antenna.length + ' 次';
}
