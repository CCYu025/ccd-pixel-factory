import { e21At, patrolClock } from './e21.js';
import { validateEffects } from './effects.js';
import { validatePatrolDwell } from './patrol.js';
// D4 狀態系統：示範時間軸（run／slow／stop）→ 各層狀態。純函式，沒有 DOM，沒有執行期亂數（亂數一律種子化）。
// 「動作時鐘」m：停機時凍結，其餘時間以 1 秒 1 秒前進。轉盤角度、輸送帶、零件位置都由 m 決定，所以停機時全部靜止、恢復後原地繼續。
import { validateActors } from './actors.js';
import { validateRoutineSchedule } from './routines.js';
import { makeWalk, mulberry32 } from '../world.js';

/** 以整數雜湊出 [0,1) 的種子亂數（同樣的 a、b 永遠得到同樣的值，可用負數）。 */
export function rnd(seed, a, b = 0) {
  return mulberry32((seed + Math.imul(a | 0, 0x9e3779b1) + Math.imul(b | 0, 0x85ebca6b)) >>> 0)();
}

export function createTimeline(doc) {
  const C = doc.cycle;
  const segs = doc.segments.map((s) => ({ ...s }));
  let acc = 0;
  let expect = 0;
  for (const s of segs) {
    if (s.from !== expect || !(s.to > s.from)) throw new Error('示範時間軸的段落必須從 0 起首尾相接');
    expect = s.to;
    s.mFrom = acc;
    if (s.state !== 'stop') acc += s.to - s.from;
  }
  if (expect !== C) throw new Error('示範時間軸必須剛好涵蓋一個循環');
  const Mc = acc;
  const stops = segs.filter(({ state }) => state === 'stop');
  const wrap = (t, P) => { const k = Math.floor(t / P); return [k, t - k * P]; };

  function segAt(t) {
    const [k, tl] = wrap(t, C);
    const s = segs.find((x) => tl >= x.from && tl < x.to) || segs[segs.length - 1];
    return { seg: s, k, tl };
  }
  /** 動作時鐘：停機凍結。 */
  function motion(t) {
    if (Mc === C) return t;
    const { seg, k, tl } = segAt(t);
    return k * Mc + seg.mFrom + (seg.state === 'stop' ? 0 : tl - seg.from);
  }
  /** 動作時鐘 m 時的狀態（只有 run／slow；m 落在哪一段由該段決定）。 */
  function stateAtM(m) {
    const [, ml] = wrap(m, Mc);
    for (const s of segs) if (s.state !== 'stop' && ml >= s.mFrom && ml < s.mFrom + (s.to - s.from)) return s.state;
    return 'run';
  }
  /** 動作時鐘 m 對應的牆上時間。 */
  function tOfM(m) {
    if (Mc === C) return m;
    const [k, ml] = wrap(m, Mc);
    for (const s of segs) if (s.state !== 'stop' && ml >= s.mFrom && ml < s.mFrom + (s.to - s.from)) return k * C + s.from + (ml - s.mFrom);
    return k * C;
  }
  /** t 之前（含）最近一次停機結束的牆上時間。 */
  function lastStopEnd(t) {
    let best = -Infinity;
    if (!stops.length) return best;
    const [k0] = wrap(t, C);
    for (let k = k0; k >= k0 - 1; k -= 1) for (const s of stops) { const e = k * C + s.to; if (e <= t && e > best) best = e; }
    return best;
  }
  /** t 是否正好在停機段內。 */
  const isStop = (t) => segAt(t).seg.state === 'stop';
  return { C, Mc, segs, segAt, motion, stateAtM, tOfM, lastStopEnd, isStop };
}

export function createD4World({ doc, numbers }) {
  validateActors(doc.actors);
  if (doc.actors.patrol) validatePatrolDwell(doc.actors.patrol.dwell);
  const tl = createTimeline(doc);
  validateRoutineSchedule(doc, tl);
  validateEffects(doc);
  const N = (key) => numbers[key].value;
  const sp = doc.speedPanel;
  const mk = (pair, off) => makeWalk({ lo: N(pair[0]), hi: N(pair[1]), stepMax: N(sp.stepKey), frames: sp.frames, seed: doc.seed + off });
  const walkRun = mk(sp.run, sp.runSeedOffset);
  const walkSlow = mk(sp.slow, sp.slowSeedOffset);

  /** t 時刻的世界狀態。 */
  function at(t) {
    const { seg } = tl.segAt(t);
    const st = doc.states[seg.state];
    let speed = null;
    if (seg.state === 'run') speed = walkRun(t);
    else if (seg.state === 'slow') speed = walkSlow(t);
    return {
      t,
      ...(doc.e21 && { e21: e21At(t, doc.e21), patrolTime: patrolClock(t, doc.e21) }),
      segId: seg.id,
      state: seg.state,
      demo: seg.demo === true,
      source: seg.source,
      density: st.density,
      lights: st.lights,
      m: tl.motion(t),
      speed,
      speedText: speed === null ? null : String(speed),
    };
  }
  return { at, timeline: tl, doc, info: { cycle: tl.C, segments: tl.segs } };
}
