import { patrolClock } from './e21.js';
import { routineSample } from './routines.js';

const plans = new WeakMap();

export function validatePatrolDwell(range) {
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) ||
      range[0] < 15 || range[1] > 25 || range[0] > range[1]) {
    throw new Error('巡視停留範圍須落在 15–25 秒內');
  }
}

export function patrolDwell(floor, dwell, seed) {
  return dwell[0] + (dwell[1] - dwell[0]) * routineSample('eng/' + floor, seed);
}

export function patrolPlan(doc) {
  if (!plans.has(doc)) {
    const { period, stops, speed, shaftX, travel, dwell, dwellSeed, fps } = doc.actors.patrol;
    const timings = stops.map(({ floor, x }, index) => ({
      walk: Math.round(Math.abs(x - shaftX) / speed * fps) / fps,
      stay: patrolDwell(floor, dwell, dwellSeed),
      // 在 B1 讓電梯抵達與出廂步行的亮度變化至少相隔一秒。
      exitWait: floor === 'B1' ? 1 : 0,
      ride: travel * (index === stops.length - 1 ? stops.length - 1 : 1),
    }));
    const occupied = timings.reduce((sum, { walk, stay, ride, exitWait }) => sum + 2 * walk + stay + ride + exitWait, 0);
    const wait = (period - occupied) / stops.length;
    if (!(wait >= 0 && wait <= 3)) throw new Error('巡視時段無法在三秒內出發');
    let start = 0;
    const visits = stops.map(({ floor, x, y, bandEnd }, index) => {
      const next = stops[(index + 1) % stops.length];
      const { walk, stay, ride, exitWait } = timings[index];
      if (!(walk > 0)) throw new Error('巡視路線缺少步行時段');
      const walkStart = start + exitWait;
      const arrive = walkStart + walk;
      const leave = arrive + stay;
      const back = leave + walk;
      const rideStart = back + wait;
      const end = index === stops.length - 1 ? period : rideStart + ride;
      const visit = { floor, x, y, bandEnd, next, start, walkStart, arrive, leave, back, walk, rideStart, end };
      start = end;
      return visit;
    });
    plans.set(doc, visits);
  }
  return plans.get(doc);
}

export function patrolAt(t, doc, interrupt) {
  if (!doc.actors.patrol) return null;
  const { period, shaftX, fps, frames } = doc.actors.patrol;
  const clock = patrolClock(t, doc.e21);
  const phase = ((clock % period) + period) % period;
  const visits = patrolPlan(doc);
  const visit = visits.find(({ end }) => phase < end);
  const { floor, x, y, next, walkStart, arrive, leave, back, walk, rideStart } = visit;
  const riding = phase >= rideStart;
  const progress = riding ? (phase - rideStart) / doc.actors.patrol.travel : 0;
  const leg = Math.floor(progress);
  const u = progress - leg;
  const from = next.floor === visits[0].floor ? visits[visits.length - 1 - leg].y : y;
  const to = next.floor === visits[0].floor ? visits[visits.length - 2 - leg].y : next.y;
  // 保留緩入緩出，同時讓逐格取整後的廂底持續移動。
  const eased = (2 * u + u * u * (3 - 2 * u)) / 3;
  const carY = from + (to - from) * eased;
  const carFloor = visits.find((stop) => Math.round(carY) < stop.bandEnd)?.floor;
  const outward = phase >= walkStart && phase < arrive;
  const returning = phase >= leave && phase < back;
  const walking = outward || returning;
  const elapsed = phase - (outward ? walkStart : leave);
  const toward = x > shaftX;
  const facing = (returning ? !toward : toward) ? 'right' : 'left';
  const status = {
    phase, visit, carY, floor: riding ? carFloor : floor,
    x: walking ? (outward ? shaftX : x) + (outward ? x - shaftX : shaftX - x) * elapsed / walk :
      phase >= arrive && phase < leave ? x : shaftX,
    y: carY, facing,
    mode: riding || phase >= back || phase < walkStart ? 'elevator' : walking ? 'walk' : 'dwell',
    riding,
    walkFrame: walking ? frames[Math.floor(elapsed * fps + 1e-8) % frames.length] : undefined,
  };
  return interrupt?.(t, status) ?? status;
}
