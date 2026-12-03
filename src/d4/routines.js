import { createTimeline } from './state.js';
import { createDeliveryTiming } from './delivery.js';

const schedules = new WeakMap();
const tickRate = 300;
const tick = (seconds) => Math.round(seconds * tickRate);
const overlap = (a, b) => a.start < b.end && b.start < a.end;

export function routineSample(id, sequence) {
  let hash = 2166136261;
  for (const ch of id + '/' + sequence) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296;
}

function scheduleCycle(doc, cycle) {
  const origin = cycle * doc.cycle;
  const cycleEnd = tick(origin + doc.cycle);
  const actors = doc.actors.definitions;
  const timeline = createTimeline(doc);
  const { arrivals, T_ANNOTATE_DATA } = createDeliveryTiming(doc, timeline);
  const items = [];
  const make = (id, action, start, duration) => ({ id, action, start, end: start + duration });
  const fits = (item) => {
    if (item.id === 'robot' && items.some((other) => other.id === item.id &&
      item.start < other.end + tick(0.45) && other.start < item.end + tick(0.45))) return false;
    const nearby = items.filter((other) => overlap(item, other));
    return nearby.every((other, i) => other.id !== item.id &&
      nearby.slice(i + 1).every((third) => !overlap(other, third)));
  };
  const add = (id, action, start, duration) => items.push(make(id, action, start, duration));

  const A = doc.annotate;
  const { drag, click } = actors.lab.routines;
  for (let n = Math.floor(origin / A.period); n * A.period < origin + doc.cycle; n++) {
    const at = tick(n * A.period + A.boxAt);
    add('lab', 'drag', at - tick(drag.duration), tick(drag.duration));
    add('lab', 'click', at, tick(click.duration));
  }
  const { antenna } = actors.robot.routines;
  for (let n = Math.floor((origin - A.dotOffset) / A.dotEvery); ; n++) {
    const at = Math.ceil((A.dotOffset + n * A.dotEvery + T_ANNOTATE_DATA) * tickRate);
    if (at >= cycleEnd) break;
    if (at >= tick(origin)) add('robot', 'antenna', at, tick(antenna.duration));
  }

  const { lookUp } = actors.insp.routines;
  const m0 = timeline.motion(origin);
  const m1 = timeline.motion(origin + doc.cycle);
  let previous = origin - lookUp.interval[1];
  let sequence = 0;
  for (const photo of arrivals(m0, m1)) {
    if (photo.tA < origin || photo.tA >= origin + doc.cycle || timeline.isStop(photo.tA)) continue;
    if (photo.tL < timeline.lastStopEnd(photo.tA)) continue;
    const [lo, hi] = lookUp.interval;
    if (photo.tA - previous < lo + (hi - lo) * routineSample('insp/lookUp', cycle * 100 + sequence)) continue;
    const item = make('insp', 'lookUp', Math.ceil(photo.tA * tickRate), tick(lookUp.duration));
    if (fits(item) && !timeline.isStop((item.end - 1) / tickRate)) {
      items.push(item);
      previous = photo.tA;
      sequence++;
    }
  }

  function place(id, action, from, to) {
    const { interval, duration } = actors[id].routines[action];
    const [lo, hi] = interval.map(tick);
    const [short, long] = Array.isArray(duration) ? duration.map(tick) : [tick(duration), tick(duration)];
    function search(previous, sequence) {
      if (previous + hi >= to) return true;
      const key = cycle * 100 + sequence;
      const length = short + Math.floor((long - short + 1) * routineSample(id + '/' + action + '/duration', key));
      const wanted = previous + lo + Math.floor((hi - lo + 1) * routineSample(id + '/' + action, key));
      const step = tickRate / 30;
      const candidates = [];
      for (let start = previous + lo; start <= previous + hi; start += step) candidates.push(start);
      candidates.sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted));
      for (const start of candidates) {
        const item = make(id, action, start, length);
        if (item.end > to || !fits(item)) continue;
        items.push(item);
        if (search(start, sequence + 1)) return true;
        items.pop();
      }
      return false;
    }
    return search(from, 0);
  }
  const spans = timeline.segs.map(({ from, to, state }) => ({ from: tick(origin + from), to: tick(origin + to), state }));
  const start = tick(origin);
  const stopSpans = spans.filter(({ state }) => state === 'stop');
  const movingSpans = [];
  for (const span of spans.filter(({ state }) => state !== 'stop')) {
    const prior = movingSpans.at(-1);
    if (prior && prior.to === span.from) prior.to = span.to;
    else movingSpans.push({ ...span });
  }
  for (const span of stopSpans) place('insp', 'turn', span.from, span.to);
  place('eng', 'tablet', start, cycleEnd);
  place('insp', 'type', start, cycleEnd);
  for (const span of movingSpans) place('op', 'pick', span.from, span.to);
  const flexible = [['lab', 'lean'], ['robot', 'scan'], ['robot', 'blink']];
  flexible.sort(([a], [b]) => routineSample(a, cycle) - routineSample(b, cycle));
  const fixedLength = items.length;
  let best = [];
  const alternatives = flexible.flatMap((first) => {
    const [second, third] = flexible.filter((entry) => entry !== first);
    return [[first, second, third], [first, third, second]];
  });
  for (const order of [flexible, ...alternatives]) {
    let placed = 0;
    for (const [id, action] of order) if (place(id, action, start, cycleEnd)) placed++;
    if (placed === flexible.length) return items;
    if (items.length - fixedLength > best.length) best = items.slice(fixedLength);
    items.length = fixedLength;
  }
  return [...items, ...best];
}

export function routineAt(id, t, doc) {
  const cycle = Math.floor(t / doc.cycle);
  let cache = schedules.get(doc);
  if (!cache) {
    cache = new Map();
    schedules.set(doc, cache);
  }
  if (!cache.has(cycle)) {
    if (cache.size >= 4) cache.delete(cache.keys().next().value);
    cache.set(cycle, scheduleCycle(doc, cycle));
  }
  const now = t * tickRate;
  const item = cache.get(cycle).find((entry) => entry.id === id && now >= entry.start && now < entry.end);
  return item && { action: item.action, elapsed: (now - item.start) / tickRate };
}
