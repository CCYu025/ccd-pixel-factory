import { patrolAt, patrolPlan } from './patrol.js';
import { photoAge } from './delivery.js';
import { actorFrames } from './actor-sprites.js';
import { validateCameras } from './camera.js';

function eventPhases({ start, beats }) {
  let cursor = start;
  return beats.map((beat) => {
    const phase = { ...beat, from: cursor, to: cursor + beat.dur };
    cursor = phase.to;
    return phase;
  });
}

function engineerRoute(doc, script, phases, patrol) {
  const { speed, stations, poses } = script.engineer;
  const { fps, frames } = doc.actors.patrol;
  let x = patrol.x;
  let facing = patrol.facing;
  return phases.map((beat) => {
    const target = beat.station === 'patrol' ? patrol.x : stations[beat.station];
    const rate = beat.speed ?? speed;
    const frame = beat.pose ? poses[beat.pose] : doc.actors.definitions.eng.idle.frames[0];
    if (!Number.isInteger(target) || target < 0 || target >= 960 || !(rate > 0 && rate <= 64) ||
        !Number.isInteger(frame) || !actorFrames.eng['1F'][frame]) {
      throw new Error('E21 走位速度、站位或圖格無效：' + beat.id);
    }
    const travel = Math.ceil(Math.abs(target - x) / rate * fps) / fps;
    if (travel > beat.dur + 1e-8) throw new Error('E21 拍長不足以走到站位：' + beat.id);
    if (target !== x) facing = target > x ? 'right' : 'left';
    const route = { ...beat, origin: x, target, travel, facing, frame, fps, frames, y: patrol.y };
    x = target;
    return beat.id === 'return' ? { ...route, resumeFacing: patrol.facing } : route;
  });
}

export function e21EngineerAt(local, beat, resumeFrame) {
  const elapsed = local - beat.from;
  const walking = elapsed < beat.travel - 1e-8;
  return {
    floor: '1F', mode: walking ? 'walk' : 'dwell', riding: false, y: beat.y,
    x: walking ? beat.origin + (beat.target - beat.origin) * elapsed / beat.travel : beat.target,
    facing: !walking && beat.resumeFacing ? beat.resumeFacing : beat.facing,
    frame: walking ? beat.frames[Math.floor(elapsed * beat.fps + 1e-8) % beat.frames.length] :
      beat.resumeFacing ? resumeFrame : beat.frame,
  };
}

export function eventSegments(doc, script, phases = eventPhases(script)) {
  const recover = phases.find(({ id }) => id === 'recover1').from;
  return [
    { id: 'routine-start', state: 'run', from: 0, to: script.start, source: 'routine' },
    ...phases.map(({ id, from, to, source }) => ({
      id, from, to, source, state: from < recover ? 'slow' : 'run',
    })),
    { id: 'routine-end', state: 'run', from: phases.at(-1).to,
      to: doc.actors.patrol.period + script.duration, source: 'routine' },
  ];
}

export function createE21(doc, script) {
  const { start, duration, jig, imagePath, imageTravelSpeed, processing } = script;
  if (!Number.isFinite(start) || !Number.isFinite(duration) || !Number.isFinite(jig.resetDelay) || jig.resetDelay < 60 ||
      !Number.isFinite(imageTravelSpeed) || imageTravelSpeed <= 0 ||
      !Array.isArray(imagePath) || imagePath.length < 2 || imagePath.some((point) =>
        !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) ||
      !Number.isFinite(processing.duration) || processing.duration < 0.15) {
    throw new Error('E21 時間或影像處理資料無效');
  }
  const patrolPeriod = doc.actors.patrol.period;
  const cycle = patrolPeriod + duration;
  const phases = eventPhases(script);
  if (phases.some(({ dur, source, sr }) => !(dur > 0) || !Number.isFinite(dur) || !source || !sr)) {
    throw new Error('E21 拍的時間、出處或描述無效');
  }
  const phase = (id) => {
    const beat = phases.find((item) => item.id === id);
    if (!beat) throw new Error('E21 缺少拍 ' + id);
    return beat;
  };
  const end = start + duration;
  const recover = phase('recover1').from;
  const jigFrom = phase('fix3').to;
  const lead = photoAge(doc.machine);
  const spawnSlow = start - lead;
  const spawnRun = recover - lead;
  if (spawnSlow < 0 || end >= cycle || Math.abs(phases.at(-1).to - end) > 1e-9 ||
      Math.abs(spawnRun - phase('fix4').from) > 1e-9 || phase('discover').from < spawnRun ||
      recover - phase('discover').from < 0.5 || phase('incident').from !== start) {
    throw new Error('E21 週期、拍長或回升時刻無效');
  }
  const engineer = patrolAt(start, doc);
  if (engineer.floor !== '1F' || engineer.mode !== 'dwell') {
    throw new Error('E21 開始時工程師須在一樓巡視點停留');
  }
  validateCameras(script.cameras, phases);
  const verdict = phase('verdict');
  if (verdict.dur > 2 || processing.head.length !== 3 ||
      processing.head.some(({ pose, at }, i) => !actorFrames.robot.B3[processing.robotPoses[pose]] ||
        !Number.isFinite(at) || at < 0 || (processing.head[i + 1]?.at ?? verdict.dur) - at < 0.15 - 1e-8)) {
    throw new Error('E21 判決拍或機器人頭部姿勢無效');
  }
  const bubbles = phases.flatMap(({ bubble, from }) => bubble ? [{
    kind: 'bubble', basis: bubble.basis, actor: bubble.actor, purpose: bubble.kind, symbols: bubble.symbols,
    t0: from + bubble.from, t1: bubble.until ? phase(bubble.until).from : from + bubble.to,
  }] : []);
  const reset = patrolPlan(doc).filter(({ floor }) => floor === 'B2' || floor === 'B3')
    .map(({ arrive, leave }) => ({
      from: Math.max(arrive + duration, recover + jig.resetDelay),
      to: Math.min(leave + duration, cycle + start - jig.resetDelay),
    })).find(({ from, to }) => from < to);
  if (!reset || !Number.isInteger(jig.x) || !Number.isInteger(jig.y)) {
    throw new Error('E21 治具位置或重置時段無效');
  }
  return { cycle, start, end, recover, spawnSlow, spawnRun, phases: engineerRoute(doc, script, phases, engineer),
    jigFrom, jigReset: reset.from, jig, imagePath, imageTravelSpeed, processing,
    cameras: script.cameras, bubbles };
}

export function e21At(t, event) {
  if (!event) return null;
  const offset = Math.floor(t / event.cycle) * event.cycle;
  const time = t - offset;
  const frame = Math.round(time * 60) / 60;
  const local = Math.abs(time - frame) < 2e-9 ? frame : time;
  const beat = event.phases.find(({ from, to }) => local >= from && local < to);
  return { local, beat, round: offset / event.cycle, jig: local >= event.jigFrom && local < event.jigReset };
}

export function patrolClock(t, event) {
  if (!event) return t;
  const round = Math.floor(t / event.cycle);
  const local = t - round * event.cycle;
  const duration = event.end - event.start;
  const pause = Math.min(duration, Math.max(0, local - event.start));
  return t - round * duration - pause;
}

export function eventDoc(doc, script) {
  const e21 = createE21(doc, script);
  const segments = eventSegments(doc, script, e21.phases);
  if (segments.some(({ state }) => state !== 'run' && state !== 'slow')) {
    throw new Error('E21 正式時間軸僅允許 run 與 slow');
  }
  return {
    ...doc, e21, cycle: e21.cycle, routineCycle: doc.cycle, segments,
    effects: { period: e21.cycle, script: [
      { kind: 'beacon', floor: '1F', t0: e21.start, t1: e21.recover }, ...e21.bubbles,
    ] },
    sr: { ...doc.sr, description: '四層剖面工廠。工程師巡視時，一樓送料變慢，紅燈亮起。速度恢復後燈熄滅，工程師繼續巡視。' },
  };
}
