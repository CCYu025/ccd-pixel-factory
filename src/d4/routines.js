import { patrolPlan } from './patrol.js';
import { createTimeline } from './state.js';
import { createDeliveryTiming } from './delivery.js';

const schedules = new WeakMap();
const variation = 0.12;
const slots = {
  op: ['pick', [8.6, 18.8, 30.8, 42.2, 56.4, 72.2, 83.6]],
  eng: ['tablet', [7.8, 20.4, 31.8, 45.4, 55.4, 68.2, 76.6, 84.8]],
  insp: ['type', [3.2, 12.6, 22.4, 28.6, 36.2, 43.2, 50.8, 59.6, 67.6, 74.4, 80.6, 86.8]],
  robot: ['scan', [2.6, 14.4, 24.6, 36.8, 49.4, 63.2, 77.8]],
  lab: ['lean', [0, 17.2, 34, 46.4, 60.2, 72.4]],
};

export const isOptional = (id, action) => slots[id]?.[0] === action;

export function routineSample(id, sequence) {
  let hash = 2166136261;
  for (const ch of id + '/' + sequence) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296;
}

export function validateRoutineSchedule(doc, timeline = createTimeline(doc)) {
  if (!doc.actors.script.some(({ action }) => action === 'routine')) return;
  const edges = [];
  const routineCycle = doc.routineCycle ?? doc.cycle;
  for (const [id, [action, starts]] of Object.entries(slots)) {
    if ((id === 'eng' && doc.actors.patrol) || (id === 'robot' && doc.e21)) continue;
    const spec = doc.actors.definitions[id]?.routines?.[action];
    const [lo, hi] = spec?.interval ?? [];
    const duration = Array.isArray(spec?.duration) ? spec.duration[1] : spec?.duration;
    // 以整個可能佔用區間計算人數。跨輪相鄰起點各自偏移 0–0.12 秒，
    // 所以最短與最長間隔是基準間隔分別減去與加上 0.12 秒。
    for (const [i, start] of starts.entries()) {
      const next = starts[i + 1] ?? routineCycle + starts[0];
      const end = start + variation + duration;
      if (!(end <= Math.min(routineCycle, next) && next - start - variation >= lo &&
          next - start + variation <= hi) ||
          (action === 'pick' && timeline.segs.some((s) => s.state === 'stop' && start < s.to && end > s.from))) {
        throw new Error('日常動作時間槽不符：' + action + ' ' + start);
      }
      edges.push([start, 1], [end, -1]);
    }
  }
  let active = 0;
  const full = [];
  let fullStart;
  for (const [time, delta] of edges.sort(([a, da], [b, db]) => a - b || da - db)) {
    if (active === 2 && delta === -1) full.push([fullStart, time]);
    active += delta;
    if (active === 2 && delta === 1) fullStart = time;
    if (active > 2) throw new Error('同時超過兩人做可選動作');
  }
  if (doc.actors.patrol) tabletWindows(doc, full);
}

const tablets = new WeakMap();
function tabletWindows(doc, full) {
  const { period } = doc.actors.patrol;
  const [min, max] = doc.actors.definitions.eng.routines.tablet.duration;
  const cadence = doc.routineCycle ?? doc.cycle;
  const paused = doc.e21 ? doc.e21.end - doc.e21.start : 0;
  const rounds = Array.from({ length: cadence }, (_, round) => round)
    .find((round) => round > 0 && (round * doc.cycle) % cadence === 0) ?? cadence;
  const windowsForRound = (round) => {
    const from = round * doc.cycle;
    const blocked = Array.from({ length: Math.ceil((period + paused) / cadence) + 1 }, (_, index) => {
      const offset = (Math.floor(from / cadence) + index) * cadence - from;
      return full.map(([start, end]) => [start + offset, end + offset]);
    }).flat();
    if (doc.e21) blocked.push([doc.e21.start, doc.e21.end]);
    blocked.sort(([a], [b]) => a - b);
    return patrolPlan(doc).map(({ floor, arrive, leave }) => {
      const duration = min + (max - min) * routineSample('tablet/' + floor, 0);
      const shift = doc.e21 && leave > doc.e21.start ? paused : 0;
      let start = arrive + 0.75 + shift;
      for (const [lo, hi] of blocked) {
        if (start < hi && start + duration > lo) start = hi + 1 / 60;
      }
      if (start + duration > leave + shift - 0.5) throw new Error('巡視停留無可用的平板時段');
      return { start, duration };
    });
  };
  tablets.set(doc, Array.from({ length: rounds }, (_, round) => windowsForRound(round)));
}

function formalLookUps(doc, timing) {
  const cycle = doc.cycle;
  const spec = doc.actors.definitions.insp.routines.lookUp;
  const [lo, hi] = spec.interval;
  const arrivals = timing.arrivals(0, cycle).filter(({ tA }) => tA >= 0 && tA < cycle);
  const rounds = [];
  const seen = new Map();
  let ready = 0;
  while (!seen.has(ready)) {
    seen.set(ready, rounds.length);
    const entries = [];
    for (const { j, tA } of arrivals) {
      if (tA < ready) continue;
      entries.push(tA);
      ready = tA + lo + (hi - lo) * routineSample('insp/lookUp', j);
    }
    rounds.push(entries);
    ready = Math.max(0, ready - cycle);
  }
  const repeatsFrom = seen.get(ready);
  const period = rounds.length - repeatsFrom;
  return (round) => {
    if (round < 0) return [];
    const index = round < rounds.length ? round : repeatsFrom + (round - repeatsFrom) % period;
    return rounds[index].map((start) => ({
      id: 'insp', action: 'lookUp', start: start + round * cycle, end: start + round * cycle + spec.duration,
    }));
  };
}

function scheduleFor(doc) {
  let schedule = schedules.get(doc);
  if (!schedule) {
    const timeline = createTimeline(doc);
    validateRoutineSchedule(doc, timeline);
    const timing = createDeliveryTiming(doc, timeline);
    const lookUps = doc.e21 ? formalLookUps(doc, timing) : null;
    schedule = { timeline, timing, lookUps, rounds: new Map() };
    schedules.set(doc, schedule);
  }
  return schedule;
}

function eventsInRound(doc, round) {
  const { timeline, timing, lookUps, rounds } = scheduleFor(doc);
  if (rounds.has(round)) return rounds.get(round);
  const defs = doc.actors.definitions;
  const from = round * doc.cycle;
  const to = from + doc.cycle;
  const items = [];
  const add = (id, action, start, duration = defs[id].routines[action].duration, frame) => {
    if (start >= from && start < to) items.push({ id, action, start, end: start + duration, ...(frame !== undefined && { frame }) });
  };
  const cadence = doc.routineCycle ?? doc.cycle;
  for (const [id, [action, starts]] of Object.entries(slots)) {
    if ((id === 'eng' && doc.actors.patrol) || (id === 'robot' && doc.e21)) continue;
    const { duration } = defs[id].routines[action];
    for (let r = Math.floor(from / cadence); r * cadence < to; r++) {
      const offset = variation * routineSample(id, r);
      for (const [index, start] of starts.entries()) {
        const time = r * cadence + start + offset;
        const length = Array.isArray(duration)
          ? duration[0] + (duration[1] - duration[0]) * routineSample(id + '/duration/' + index, r)
          : duration;
        if (doc.e21 && action === 'pick' && time < from + doc.e21.end && time + length > from + doc.e21.start) continue;
        add(id, action, time, length);
      }
    }
  }
  if (doc.actors.patrol) {
    const period = doc.e21 ? doc.cycle : doc.actors.patrol.period;
    const windows = tablets.get(doc);
    for (let r = Math.floor(from / period); r * period < to; r++) {
      for (const { start, duration } of windows[r % windows.length]) add('eng', 'tablet', r * period + start, duration);
    }
  }
  const { period, boxAt, dotEvery, dotOffset } = doc.annotate;
  const box = (n) => n * period + boxAt;
  for (let n = Math.max(0, Math.floor((from - boxAt) / period)); box(n) < to + period; n++) {
    add('lab', 'drag', box(n) - defs.lab.routines.drag.duration);
    add('lab', 'click', box(n));
  }
  const antennaFirst = dotOffset + timing.T_ANNOTATE_DATA;
  for (let n = Math.max(0, Math.floor((from - antennaFirst) / dotEvery)); antennaFirst + n * dotEvery < to; n++) {
    add('robot', 'antenna', Math.ceil((antennaFirst + n * dotEvery) * 300) / 300);
  }
  const blinkStep = dotEvery / 2;
  const blinkFirst = (antennaFirst + blinkStep / 2) % blinkStep;
  for (let n = Math.ceil((from - blinkFirst) / blinkStep); blinkFirst + n * blinkStep < to; n++) {
    add('robot', 'blink', blinkFirst + n * blinkStep);
  }
  if (doc.e21) {
    // 保留天線與眨眼的起訖，避免影像處理換出不足 0.15 秒的姿勢。
    const overrides = items.filter(({ id }) => id === 'robot');
    for (const { j, from: sent, to: arrival } of timing.imageArrivals(from, to)) {
      if (sent < 0 || arrival < from || arrival >= to) continue;
      const previous = overrides.findLast(({ end }) => end <= arrival && arrival - end < 0.15);
      const start = previous ? Math.max(arrival, previous.end + 0.15) : arrival;
      const frames = defs.robot.routines.scan.frames;
      add('robot', 'scan', start, doc.e21.processing.duration, frames[Math.abs(j) % frames.length]);
    }
  }
  if (lookUps) items.push(...lookUps(round));
  else {
    // 示範模式的冷卻從復機開始重算。
    const restart = Math.max(0, timeline.lastStopEnd(from));
    let cooldown = restart;
    let seen = restart;
    const { duration, interval: [lo, hi] } = defs.insp.routines.lookUp;
    for (const { j, tA } of timing.arrivals(timeline.motion(restart), timeline.motion(to))) {
      if (tA < restart || tA >= to || timeline.isStop(tA)) continue;
      const resumed = Math.max(0, timeline.lastStopEnd(tA));
      if (resumed > seen) {
        seen = resumed;
        cooldown = resumed;
      }
      if (tA < cooldown) continue;
      const { tl, k } = timeline.segAt(tA);
      const nextStop = timeline.segs.find((s) => s.state === 'stop' && s.from > tl);
      if (nextStop && tA + duration > k * doc.cycle + nextStop.from) continue;
      add('insp', 'lookUp', tA);
      cooldown = tA + lo + (hi - lo) * routineSample('insp/lookUp', j);
    }
  }
  for (const span of timeline.segs.filter(({ state }) => state === 'stop')) {
    const step = 7.5;
    const length = defs.insp.routines.turn.duration;
    const count = Math.max(1, Math.ceil((span.to - span.from - length) / step));
    const room = Math.min(2, span.to - span.from - length - (count - 1) * step);
    const offset = room * routineSample('insp/turn/' + span.from, round);
    for (let i = 0; i < count; i++) add('insp', 'turn', from + span.from + offset + i * step);
  }
  // 打字與覆蓋的可見邊界太接近時，讓排程共用該邊界，避免短暫閃入打字或待機格。
  const overrides = items.filter(({ id, action }) => id === 'insp' && action !== 'type');
  if (lookUps) overrides.push(...lookUps(round - 1), ...lookUps(round + 1));
  const minimumGap = 8 / 60;
  for (const event of items.filter(({ action }) => action === "type")) {
    const [min, max] = defs.insp.routines.type.duration;
    const edges = overrides.flatMap(({ start, end }) => [start, end])
      .filter((time) => time >= event.start - max && time <= event.end + max);
    const safe = (time) => edges.every((edge) =>
      Math.abs(edge - time) < 1e-8 || Math.abs(edge - time) >= minimumGap - 1e-8);
    if (safe(event.start) && safe(event.end)) continue;
    const candidates = edges.flatMap((edge) => [edge, edge - minimumGap, edge + minimumGap]);
    const starts = [event.start, ...candidates, ...[event.end, ...candidates]
      .flatMap((end) => [end - min, end - max])];
    let best = Infinity;
    let selected;
    for (const start of starts.filter(safe)) {
      for (const end of [event.end, ...candidates, start + min, start + max].filter(safe)) {
        if (end - start < min - 1e-8 || end - start > max + 1e-8) continue;
        const shift = Math.abs(start - event.start) + Math.abs(end - event.end);
        if (shift < best) {
          best = shift;
          selected = { start, end };
        }
      }
    }
    Object.assign(event, selected);
  }
  items.sort((a, b) => a.start - b.start);
  if (rounds.size === 5) rounds.delete(rounds.keys().next().value);
  rounds.set(round, items);
  return items;
}

export function routineEvents(doc, end, from = 0) {
  const items = [];
  for (let round = Math.max(0, Math.floor(from / doc.cycle) - 1); round * doc.cycle < end; round++) {
    items.push(...eventsInRound(doc, round).filter((item) => item.start < end && item.end > from)
      .map((item) => ({ ...item })));
  }
  return items;
}

export function activeRoutine(events, id, t) {
  const covers = (event) => event.id === id && event.start <= t && t < event.end;
  return events.find((event) => covers(event) && !isOptional(id, event.action)) ?? events.find(covers);
}
