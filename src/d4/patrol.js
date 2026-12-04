import { routineSample } from './routines.js';

const plans = new WeakMap();

export function patrolPlan(doc) {
  if (!plans.has(doc)) {
    const { period, stops, speed, shaftX, travel, dwell, fps } = doc.actors.patrol;
    const slot = period / stops.length;
    const visits = stops.map(({ floor, x, y, bandEnd, delay = 0 }, index) => {
      const next = stops[(index + 1) % stops.length];
      const start = slot * index + delay;
      const end = slot * (index + 1);
      const walk = Math.round(Math.abs(x - shaftX) / speed * fps) / fps;
      const arrive = start + walk;
      const leave = arrive + dwell[0] + (dwell[1] - dwell[0]) * routineSample('eng/' + floor, 0);
      const back = leave + walk;
      // 每跨一層使用同樣的行進時間，回程直達 1F。
      const rideStart = end - (index === stops.length - 1 ? travel * (stops.length - 1) : travel);
      if (!(walk > 0 && back <= rideStart)) throw new Error('巡視時段不足');
      return { floor, x, y, bandEnd, next, start, arrive, leave, back, walk, rideStart, end };
    });
    plans.set(doc, visits);
  }
  return plans.get(doc);
}

export function patrolAt(t, doc, interrupt) {
  if (!doc.actors.patrol) return null;
  const { period, shaftX, fps, frames } = doc.actors.patrol;
  const phase = ((t % period) + period) % period;
  const visits = patrolPlan(doc);
  const visit = visits.find(({ end }) => phase < end);
  const { floor, x, y, next, start, arrive, leave, back, walk, rideStart } = visit;
  const riding = phase >= rideStart;
  const progress = riding ? (phase - rideStart) / doc.actors.patrol.travel : 0;
  const leg = Math.floor(progress);
  const u = progress - leg;
  const from = next.floor === visits[0].floor ? visits[visits.length - 1 - leg].y : y;
  const to = next.floor === visits[0].floor ? visits[visits.length - 2 - leg].y : next.y;
  const carY = from + (to - from) * u * u * (3 - 2 * u);
  const carFloor = visits.find((stop) => Math.round(carY) < stop.bandEnd)?.floor;
  const outward = phase >= start && phase < arrive;
  const returning = phase >= leave && phase < back;
  const walking = outward || returning;
  const elapsed = phase - (outward ? start : leave);
  const toward = x > shaftX;
  const facing = (returning ? !toward : toward) ? 'right' : 'left';
  const status = {
    phase, visit, carY, floor: riding ? carFloor : floor,
    x: walking ? (outward ? shaftX : x) + (outward ? x - shaftX : shaftX - x) * elapsed / walk :
      phase >= arrive && phase < leave ? x : shaftX,
    y: carY, facing,
    mode: riding || phase >= back || phase < start ? 'elevator' : walking ? 'walk' : 'dwell',
    riding,
    walkFrame: walking ? frames[Math.floor(elapsed * fps + 1e-8) % frames.length] : undefined,
  };
  return interrupt?.(t, status) ?? status;
}
