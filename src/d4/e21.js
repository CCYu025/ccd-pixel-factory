import { patrolAt, patrolPlan } from './patrol.js';

export function createE21(doc, script) {
  const { start, duration, jig, beats, imagePath, processing } = script;
  if (!Number.isFinite(start) || !Number.isFinite(duration) || !Number.isFinite(jig.resetDelay) || jig.resetDelay < 60 ||
      !Array.isArray(imagePath) || imagePath.length < 2 || imagePath.some((point) =>
        !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) ||
      !Number.isFinite(processing.duration) || processing.duration < 0.15) {
    throw new Error('E21 時間或影像處理資料無效');
  }
  const patrolPeriod = doc.actors.patrol.period;
  const cycle = patrolPeriod + duration;
  let cursor = start;
  const phases = beats.map((beat) => {
    if (!(beat.dur > 0) || !Number.isFinite(beat.dur) || !beat.source || !beat.sr) {
      throw new Error('E21 拍的時間、出處或描述無效');
    }
    const phase = { ...beat, from: cursor, to: cursor + beat.dur };
    cursor = phase.to;
    return phase;
  });
  const phase = (id) => {
    const beat = phases.find((item) => item.id === id);
    if (!beat) throw new Error('E21 缺少拍 ' + id);
    return beat;
  };
  const end = start + duration;
  const recover = phase('recover1').from;
  const jigFrom = phase('fix3').to;
  if (cycle !== 210 || start < 0 || end > cycle || cursor !== end ||
      recover - phase('discover').from < 0.5 || phase('incident').from !== start) {
    throw new Error('E21 週期、拍長或回升時刻無效');
  }
  const engineer = patrolAt(start, doc);
  if (engineer.floor !== '1F' || engineer.mode !== 'dwell') {
    throw new Error('E21 開始時工程師須在一樓巡視點停留');
  }
  const reset = patrolPlan(doc).filter(({ floor }) => floor === 'B2' || floor === 'B3')
    .map(({ arrive, leave }) => ({
      from: Math.max(arrive + duration, recover + jig.resetDelay),
      to: Math.min(leave + duration, cycle + start - jig.resetDelay),
    })).find(({ from, to }) => from < to);
  if (!reset || !Number.isInteger(jig.x) || !Number.isInteger(jig.y)) {
    throw new Error('E21 治具位置或重置時段無效');
  }
  return { cycle, start, end, recover, phases, jigFrom, jigReset: reset.from, jig,
    imagePath, processing };
}

export function e21At(t, event) {
  if (!event) return null;
  const offset = Math.floor(t / event.cycle) * event.cycle;
  const local = t - offset;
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
  const segments = [
    { id: 'routine-start', state: 'run', from: 0, to: e21.start, source: 'routine' },
    ...e21.phases.map(({ id, from, to, source }) => ({
      id, from, to, source, state: from < e21.recover ? 'slow' : 'run',
    })),
    { id: 'routine-end', state: 'run', from: e21.end, to: e21.cycle, source: 'routine' },
  ];
  return {
    ...doc, e21, cycle: e21.cycle, routineCycle: doc.cycle, segments,
    effects: { period: e21.cycle, script: [{ kind: 'beacon', floor: '1F', t0: e21.start, t1: e21.recover }] },
    sr: { ...doc.sr, description: '四層剖面工廠。工程師巡視時，一樓送料變慢，紅燈亮起。速度恢復後燈熄滅，工程師繼續巡視。' },
  };
}
