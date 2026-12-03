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

  const spans = timeline.segs.map(({ from, to, state }) => ({ from: tick(origin + from), to: tick(origin + to), state }));
  const start = tick(origin);
  const stopSpans = spans.filter(({ state }) => state === 'stop');
  const movingSpans = [];
  for (const span of spans.filter(({ state }) => state !== 'stop')) {
    const prior = movingSpans.at(-1);
    if (prior && prior.to === span.from) prior.to = span.to;
    else movingSpans.push({ ...span });
  }
  // Try bounded schedules in deadline order so blocked slots cannot stall rendering.
  const jobs = [
    ['eng', 'tablet', start, cycleEnd],
    ['insp', 'type', start, cycleEnd],
    ['lab', 'lean', start, cycleEnd],
    ['robot', 'scan', start, cycleEnd],
    ['robot', 'blink', start, cycleEnd],
    ...movingSpans.map(({ from, to }) => ['op', 'pick', from, to]),
    ...stopSpans.map(({ from, to }) => ['insp', 'turn', from, to]),
  ].map(([id, action, from, to]) => {
    const { interval, duration } = actors[id].routines[action];
    const [lo, hi] = interval.map(tick);
    const [short, long] = Array.isArray(duration) ? duration.map(tick) : [tick(duration), tick(duration)];
    return { id, action, from, to, lo, hi, short, long };
  });
  const reserved = items.slice();
  const step = tickRate / 30;
  let best = { missed: Infinity, items: reserved };
  for (let attempt = 0; attempt < 64; attempt++) {
    items.length = 0;
    items.push(...reserved);
    const pending = jobs.map((job) => ({ ...job, previous: job.from, sequence: 0 }));
    let missed = 0;
    while (pending.length) {
      const keyOf = (job) => cycle * 100 + attempt * 10093 + job.sequence;
      pending.sort((a, b) => (a.previous + a.hi) - (b.previous + b.hi) ||
        routineSample(a.id, keyOf(a)) - routineSample(b.id, keyOf(b)));
      const job = pending[0];
      const { id, action, lo, hi, short, long, previous, to } = job;
      if (previous + hi >= to) {
        pending.shift();
        continue;
      }
      const seed = keyOf(job);
      const length = short + Math.floor((long - short + 1) * routineSample(id + '/' + action + '/duration', seed));
      const span = Math.floor((hi - lo) / step);
      const wanted = Math.floor((span + 1) * routineSample(id + '/' + action, seed));
      const candidates = Array.from({ length: span + 1 }, (_, index) => previous + lo + index * step);
      candidates.sort((a, b) => Math.abs(a - (previous + lo + wanted * step)) -
        Math.abs(b - (previous + lo + wanted * step)));
      const next = candidates.map((at) => make(id, action, at, length))
        .find((item) => item.end <= to && fits(item));
      if (next) {
        items.push(next);
        job.previous = next.start;
        job.sequence++;
      } else {
        missed++;
        job.previous += hi;
      }
    }
    if (!missed) return items;
    if (missed < best.missed) best = { missed, items: items.slice() };
  }
  return best.items;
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
