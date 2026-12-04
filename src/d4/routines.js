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

const recurring = [
  ['eng', 'tablet'], ['op', 'pick'], ['insp', 'type'],
  ['lab', 'lean'], ['robot', 'scan'], ['robot', 'blink'],
];

function createSchedule(doc) {
  const timeline = createTimeline(doc);
  return {
    timeline,
    timing: createDeliveryTiming(doc, timeline),
    stops: timeline.segs.filter(({ state }) => state === 'stop'),
    blocks: [],
    previous: {},
  };
}

function scheduleBlock(doc, schedule, block, from, to, stop, firstAttempt, attempts) {
  const { timeline, timing, previous } = schedule;
  const actors = doc.actors.definitions;
  const oldItems = schedule.blocks.at(-1)?.items.filter(({ end }) => end + tick(0.45) > from) ?? [];
  const make = (id, action, start, duration) => ({ id, action, start, end: start + duration });
  const A = doc.annotate;
  const reserved = [...oldItems];
  const { drag, click } = actors.lab.routines;
  for (let n = Math.floor((from / tickRate - A.boxAt) / A.period); ; n++) {
    const at = tick(n * A.period + A.boxAt);
    if (at - tick(drag.duration) >= to + tick(4)) break;
    if (at - tick(drag.duration) >= from) reserved.push(make('lab', 'drag', at - tick(drag.duration), tick(drag.duration)));
    if (at >= from) reserved.push(make('lab', 'click', at, tick(click.duration)));
  }
  for (let n = Math.floor((from / tickRate - A.dotOffset) / A.dotEvery); ; n++) {
    const at = Math.ceil((A.dotOffset + n * A.dotEvery + timing.T_ANNOTATE_DATA) * tickRate);
    if (at >= to + tick(4)) break;
    if (at >= from) reserved.push(make('robot', 'antenna', at, tick(actors.robot.routines.antenna.duration)));
  }

  const photos = timing.arrivals(timeline.motion(from / tickRate), timeline.motion(to / tickRate))
    .map(({ tA }) => tA).filter((t) => t >= from / tickRate && t < stop / tickRate);
  const { lookUp, turn } = actors.insp.routines;
  const step = tickRate / 10;
  for (let attempt = firstAttempt; attempt < firstAttempt + attempts; attempt++) {
    const items = [...reserved];
    const fits = (item) => {
      if (item.id === 'robot' && items.some((other) => other.id === item.id &&
        item.start < other.end + tick(0.45) && other.start < item.end + tick(0.45))) return false;
      const nearby = items.filter((other) => overlap(item, other));
      return nearby.every((other, i) => other.id !== item.id &&
        nearby.slice(i + 1).every((third) => !overlap(other, third)));
    };

    // 停機會結束抬頭冷卻。沒有停機的世界則跨區間保留冷卻。
    let cooldownEnd = schedule.stops.length ? -Infinity : schedule.cooldownEnd ?? -Infinity;
    let lookCount = 0;
    let missed = false;
    for (const time of photos) {
      if (time < cooldownEnd) continue;
      const item = make('insp', 'lookUp', time * tickRate, tick(lookUp.duration));
      if ((stop < to && item.end > stop) || !fits(item)) {
        missed = true;
        break;
      }
      items.push(item);
      const [lo, hi] = lookUp.interval;
      cooldownEnd = time + lo + (hi - lo) * routineSample('insp/lookUp', block * 100 + attempt * 10093 + lookCount++);
    }
    if (missed) continue;

    if (stop < to) {
      const range = Math.floor((to - stop - tick(turn.duration)) / step);
      const at = stop + Math.floor((range + 1) * routineSample('insp/turn', block * 100 + attempt * 10093)) * step;
      const item = make('insp', 'turn', at, tick(turn.duration));
      if (!fits(item)) continue;
      items.push(item);
    }

    const jobs = [...recurring].sort(([, a], [, b]) => routineSample(a, attempt) - routineSample(b, attempt));
    for (const [id, action] of jobs) {
      const spec = actors[id].routines[action];
      const [lo, hi] = spec.interval.map((seconds) => tick(seconds) / step);
      const duration = tick(Array.isArray(spec.duration) ? spec.duration[0] : spec.duration);
      // 末三次打字換格落在一秒內，留下空間給待機格切換與下一個姿勢。
      const hold = tick(spec.hold ?? 0);
      const typingRest = action === 'type'
        ? Math.max(0, tick(1) + (Math.ceil(duration / hold) - 2) * hold - duration)
        : 0;
      const last = previous[action];
      const limit = action === 'pick' ? stop : to;
      const lastSlot = Math.floor((limit - duration - from) / step);
      const continuation = (to - from) / step + (action === 'pick' ? 0 : tick(3) / step);
      // 將與同一角色或已同時動作的兩人重疊的開始格列為不可用。
      const blocked = new Int16Array(lastSlot + 2);
      const exclude = (start, end) => {
        const low = Math.max(0, Math.floor((start - duration - from) / step) + 1);
        const high = Math.min(lastSlot + 1, Math.ceil((end - from) / step));
        if (low < high) {
          blocked[low]++;
          blocked[high]--;
        }
      };
      for (const [i, item] of items.entries()) {
        const { start, end } = item;
        if (item.id === id) {
          const spacing = id === 'robot' ? tick(0.45) : 0;
          exclude(start - Math.max(spacing, typingRest), end + spacing);
        }
        for (let j = i + 1; j < items.length; j++) {
          const other = items[j];
          if (overlap(item, other)) exclude(Math.max(start, other.start), Math.min(end, other.end));
        }
      }
      for (let slot = 1; slot <= lastSlot; slot++) blocked[slot] += blocked[slot - 1];
      // 從區間末端往回推，只採用能依間隔限制接到下一個可用格的開始格。
      const viable = [];
      let first = Infinity;
      for (let slot = lastSlot; slot >= 0; slot--) {
        const terminal = slot + hi >= continuation;
        const reachable = viable[Math.ceil(slot + lo)] <= slot + hi;
        if ((terminal || reachable) && !blocked[slot]) first = slot;
        viable[slot] = first;
      }
      let loSlot = last === undefined ? 0 : Math.max(0, Math.ceil((last - from) / step + lo));
      let hiSlot = last === undefined ? Math.floor(hi) : Math.floor((last - from) / step + hi);
      let sequence = 0;
      while (hiSlot < continuation) {
        const choices = [];
        for (let slot = viable[loSlot]; slot <= hiSlot; slot = viable[slot + 1]) choices.push(slot);
        if (!choices.length) { missed = true; break; }
        const seed = block * 100 + attempt * 10093 + sequence++;
        const at = choices[Math.floor(choices.length * routineSample(id + '/' + action, seed))];
        items.push(make(id, action, from + at * step, duration));
        loSlot = Math.ceil(at + lo);
        hiSlot = Math.floor(at + hi);
      }
      if (missed) break;
    }
    if (!missed) {
      for (const [sequence, item] of items.entries()) {
        const { id, action, start, end } = item;
        const spec = actors[id].routines[action];
        if (start < from || !Array.isArray(spec.duration)) continue;
        const hold = tick(spec.hold ?? 0.5);
        const first = Math.ceil(tick(spec.duration[0]) / hold);
        const last = Math.floor(tick(spec.duration[1]) / hold);
        const sample = routineSample(id + '/' + action + '/duration', block * 100 + sequence);
        const extended = start + (first + Math.floor(sample * (last - first + 1))) * hold;
        if (sample < 0.5 || extended <= end || extended > to) continue;
        const extension = { start: end, end: extended };
        const nearby = items.filter((other) => other !== item && overlap(extension, other));
        if (nearby.some((other, j) => other.id === id ||
          nearby.slice(j + 1).some((third) => overlap(other, third)))) continue;
        item.end = extended;
      }
      const result = items.filter(({ start }) => start >= from && start < to).sort((a, b) => a.start - b.start);
      return { items: result, attempt, cooldownEnd };
    }
  }
  return undefined;
}

function blocksThrough(doc, t) {
  let schedule = schedules.get(doc);
  if (!schedule) {
    schedule = createSchedule(doc);
    schedules.set(doc, schedule);
  }
  while (!schedule.blocks.length || schedule.blocks.at(-1).to <= t * tickRate) {
    const block = schedule.blocks.length;
    const from = schedule.blocks.at(-1)?.to ?? 0;
    const { stops } = schedule;
    const cycle = stops.length ? Math.floor(block / stops.length) : block;
    const span = stops[block % stops.length];
    const to = tick(cycle * doc.cycle + (span?.to ?? doc.cycle));
    const stop = tick(cycle * doc.cycle + (span?.from ?? doc.cycle));
    const nextSpan = stops[(block + 1) % stops.length];
    const nextCycle = stops.length ? Math.floor((block + 1) / stops.length) : block + 1;
    const nextTo = tick(nextCycle * doc.cycle + (nextSpan?.to ?? doc.cycle));
    const nextStop = tick(nextCycle * doc.cycle + (nextSpan?.from ?? doc.cycle));
    const previous = schedule.previous;
    const cooldownEnd = schedule.cooldownEnd;
    // 先確認下一段可承接本段的最後一次動作，再固定本段結果。
    for (let first = schedule.nextAttempt ?? 0; ; ) {
      const result = scheduleBlock(doc, schedule, block, from, to, stop, first, 12000);
      if (!result || first > 30000) throw new Error('無法完成日常動作排程，區間 ' + from / tickRate + '–' + to / tickRate);
      schedule.blocks.push({ from, to, ...result });
      schedule.previous = { ...previous };
      schedule.cooldownEnd = result.cooldownEnd;
      for (const { action, start } of result.items) schedule.previous[action] = start;
      const next = scheduleBlock(doc, schedule, block + 1, to, nextTo, nextStop, 0, 700);
      if (next) {
        schedule.nextAttempt = next.attempt;
        break;
      }
      schedule.blocks.pop();
      schedule.previous = previous;
      schedule.cooldownEnd = cooldownEnd;
      first = result.attempt + 1;
    }
  }
  return schedule.blocks;
}

export function routineEvents(doc, end) {
  return blocksThrough(doc, end).flatMap(({ items }) => items)
    .filter(({ start }) => start < end * tickRate)
    .map((item) => ({ ...item, start: item.start / tickRate, end: item.end / tickRate }));
}

export function routineAt(id, t, doc) {
  if (t < 0) return undefined;
  const now = t * tickRate;
  const blocks = blocksThrough(doc, t);
  const index = blocks.findIndex(({ to }) => now < to);
  const covers = (entry) => entry.id === id && t >= entry.start / tickRate && t < entry.end / tickRate;
  const item = blocks[index].items.find(covers) ?? blocks[index - 1]?.items.find(covers);
  return item && { action: item.action, elapsed: Math.max(0, now - item.start + 1e-9) / tickRate };
}
