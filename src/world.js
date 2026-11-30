// 世界時間軸：給定時間 t，回傳「這一刻畫面上有什麼」。純函式（不碰 DOM），同一個 t 一定得到同一個結果。
// 序幕 → 事件（劇本的一串拍）→ 日常巡檢 → 下一次事件……事件內容全部來自 data/event-scripts.json；
// 日常巡檢的順序與停留時間由種子亂數決定（mulberry32），V2 會把事件的挑選也接到同一個種子。
import { STEP } from './engine.js';
import { CAR_Y, CAR_X, FOOT_Y, ROBOT_POS, camRect } from './geometry.js';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 隨機漫步的浮動數字：每隔 frames 幀更新一次，每次變化不超過 stepMax，永遠落在 [lo, hi]。時間只增不減也可任意跳著查。 */
export function makeWalk({ lo, hi, stepMax, frames, seed }) {
  const rng = mulberry32(seed);
  const times = [0];
  const vals = [lo + Math.floor(rng() * (hi - lo + 1))];
  const grow = () => {
    const i = times.length - 1;
    const d = frames[0] + Math.floor(rng() * (frames[1] - frames[0] + 1));
    let delta = Math.round((rng() * 2 - 1) * stepMax);
    if (delta === 0) delta = rng() < 0.5 ? 1 : -1;
    let v = vals[i] + delta;
    if (v > hi || v < lo) v = vals[i] - delta;
    v = Math.max(lo, Math.min(hi, v));
    times.push(times[i] + d * STEP);
    vals.push(v);
  };
  return (t) => {
    while (times[times.length - 1] <= t) grow();
    let a = 0; let b = times.length - 2;
    while (a < b) { const m = (a + b + 1) >> 1; if (times[m] <= t) a = m; else b = m - 1; }
    return vals[a];
  };
}

const ease = (u) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u));
const lerp = (a, b, u) => a + (b - a) * u;
const shuffle = (arr, rng) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

export function createWorld({ numbers, world, scripts }) {
  const N = (key) => numbers[key].value;
  const sch = world.schedule;
  const scales = world.camera.scales;
  const R = world.routine;
  const P = world.prologue;
  // 閃爍與明暗切換的週期登記在 data/world.json 的 flicker（verify 檢查每一個的有效頻率 ≤2Hz；像素位移類動作不算閃爍、未登記）
  const FLK = world.flicker;
  const half = (t, period) => ((t / period) % 1) >= 0.5; // 一個週期的後半段為 true

  // 劇本：把每一拍展開成絕對起訖時間
  const resolved = scripts.scripts.map((script) => {
    let s = 0;
    const beats = script.beats.map((b) => { const r = { ...b, s0: s, s1: s + b.dur }; s += b.dur; return r; });
    return { id: script.id, script, beats, len: s };
  });
  const scriptAt = (k) => resolved.find((r) => r.id === sch.events[k % sch.events.length]);

  const normalWalk = makeWalk({ lo: N('speed.floatMin'), hi: N('speed.floatMax'), stepMax: N('speed.stepMax'), frames: world.speed.frames, seed: world.seed + world.speed.walkSeedOffset });
  const lowWalk = makeWalk({ lo: N('speed.lowMin'), hi: N('speed.lowMax'), stepMax: N('speed.stepMax'), frames: world.speed.frames, seed: world.seed + world.speed.lowSeedOffset });

  // ---------- 零件流量累計（良品、不良計數的來源） ----------
  const rate = (flow) => world.flow[flow].rate;
  const scriptFlow = (r) => r.beats.reduce((a, b) => a + b.dur * rate(b.flow), 0);
  const prefix = [sch.firstAt * rate('dense')];
  const startOf = (k) => sch.firstAt + k * sch.replayEvery;
  const cycleFlow = (k) => { const r = scriptAt(k); return scriptFlow(r) + (sch.replayEvery - r.len) * rate('dense'); };
  const flowAccum = (t) => {
    if (t < sch.firstAt) return t * rate('dense');
    const k = Math.floor((t - sch.firstAt) / sch.replayEvery);
    while (prefix.length <= k) prefix.push(prefix[prefix.length - 1] + cycleFlow(prefix.length - 1));
    const r = scriptAt(k);
    const local = t - startOf(k);
    let acc = prefix[k];
    if (local >= r.len) return acc + scriptFlow(r) + (local - r.len) * rate('dense');
    for (const b of r.beats) { if (local >= b.s1) acc += b.dur * rate(b.flow); else { acc += (local - b.s0) * rate(b.flow); break; } }
    return acc;
  };

  // ---------- 日常巡檢：每一輪的路線由種子決定 ----------
  const plans = new Map();
  function planRoutine(k) {
    if (plans.has(k)) return plans.get(k);
    const r = scriptAt(k);
    const D = sch.replayEvery - r.len;
    const rng = mulberry32(world.seed + (k + 1) * 7919);
    const legs = [];
    let t = 0; let floor = 0;
    const push = (kind, dur, extra = {}) => { legs.push({ kind, t0: t, t1: t + dur, ...extra }); t += dur; };
    const goTo = (f) => {
      push('close', R.door, { floor });
      push('ride', Math.abs(f - floor) * R.carSecPerFloor, { from: floor, to: f });
      floor = f;
      push('open', R.door, { floor });
    };
    const back = (f) => (f === 0 ? 0 : 2 * R.door + f * R.carSecPerFloor);
    for (const f of shuffle([0, 1, 2, 3], rng)) {
      const st = R.stations[f];
      const dwell = lerp(R.dwell[0], R.dwell[1], rng());
      const move = floor === f ? 0 : 2 * R.door + Math.abs(f - floor) * R.carSecPerFloor;
      const walk = Math.abs(st.x - CAR_X) / R.walkSpeed;
      if (t + move + 2 * walk + dwell + back(f) > D - R.settle) continue;
      if (floor !== f) goTo(f);
      push('walkOut', walk, { floor, st });
      push('dwell', dwell, { floor, st });
      push('walkBack', walk, { floor, st });
    }
    if (floor !== 0) goTo(0);
    push('idle', Math.max(0, D - t), { floor: 0 });
    plans.set(k, legs);
    return legs;
  }
  function routineAt(k, rt, t) {
    const legs = planRoutine(k);
    const leg = legs.find((l) => rt >= l.t0 && rt < l.t1) || legs[legs.length - 1];
    const u = leg.t1 > leg.t0 ? Math.min(1, (rt - leg.t0) / (leg.t1 - leg.t0)) : 1;
    const out = { car: { y: CAR_Y[leg.floor === undefined ? 0 : leg.floor], open: 2 }, eng: null, bubble: null, sr: R.sr.idle, srKey: 'routine:idle' };
    const inCar = (floor) => ({ x: CAR_X, y: FOOT_Y(floor), pose: 'idle', view: 'front', flip: false, held: null, walking: false, floor });
    const walkPose = () => (half(t, FLK.walkPeriod) ? 'walkA' : 'walkB');
    if (leg.kind === 'close') {
      out.car = { y: CAR_Y[leg.floor], open: u < 0.34 ? 2 : u < 0.67 ? 1 : 0 };
      out.eng = inCar(leg.floor); // 電梯廂是透明的：門關著、移動中，工程師都看得到
    } else if (leg.kind === 'ride') {
      out.car = { y: Math.round(lerp(CAR_Y[leg.from], CAR_Y[leg.to], ease(u))), open: 0 };
      out.eng = { ...inCar(leg.from), y: out.car.y + 11 };
      out.sr = R.sr.ride; out.srKey = 'routine:ride';
    } else if (leg.kind === 'open') {
      out.car = { y: CAR_Y[leg.floor], open: u < 0.34 ? 0 : u < 0.67 ? 1 : 2 };
      out.eng = inCar(leg.floor);
    } else if (leg.kind === 'walkOut' || leg.kind === 'walkBack') {
      const out2 = leg.kind === 'walkOut';
      const x = out2 ? lerp(CAR_X, leg.st.x, u) : lerp(leg.st.x, CAR_X, u);
      out.eng = { x, y: FOOT_Y(leg.floor), pose: walkPose(), view: 'side', flip: !out2, held: null, walking: true, floor: leg.floor };
      out.car = { y: CAR_Y[leg.floor], open: 2 };
    } else if (leg.kind === 'dwell') {
      out.car = { y: CAR_Y[leg.floor], open: 2 };
      out.eng = { x: leg.st.x, y: FOOT_Y(leg.floor), pose: u < 0.5 ? 'idle' : 'operate', view: 'side', flip: leg.st.flip, held: null, walking: false, floor: leg.floor };
      if (rt - leg.t0 < R.bubbleFor) out.bubble = { ids: ['look', leg.st.sym], basis: R.basis, kind: 'action', at: 'eng', dx: -2 };
      out.sr = R.sr.inspect.replace('{floor}', world.floorNames[leg.floor]); out.srKey = `routine:inspect:${leg.floor}`;
    } else {
      out.car = { y: CAR_Y[leg.floor], open: 2 };
      out.eng = inCar(leg.floor);
    }
    return out;
  }

  // ---------- 事件裡工程師的位置 ----------
  const prevEnd = (res, i, k) => {
    let x = k === 0 ? P.to : CAR_X;
    for (let j = 0; j < i; j += 1) if (res.beats[j].eng) x = res.beats[j].eng.x;
    return x;
  };
  function engineerAt(res, i, k, s, t) {
    const b = res.beats[i];
    if (!b.eng) return null;
    const e = b.eng;
    const startX = e.from !== undefined ? e.from : prevEnd(res, i, k);
    const floor = e.floor || 0;
    if (e.walk > 0 && s < e.walk && startX !== e.x) {
      return { x: lerp(startX, e.x, s / e.walk), y: FOOT_Y(floor), pose: half(t, FLK.walkPeriod) ? 'walkA' : 'walkB', view: 'side', flip: e.x < startX, held: e.held || null, walking: true, floor };
    }
    return { x: e.x, y: FOOT_Y(floor), pose: e.pose, view: e.view, flip: !!e.flip, held: e.held || null, walking: false, floor };
  }

  const robotPoseOf = (spec, s, t) => {
    if (Array.isArray(spec)) {
      let acc = 0;
      for (const q of spec) { if (q.for === undefined || s < acc + q.for) return robotPoseOf(q.pose, s - acc, t); acc += q.for; }
      return robotPoseOf(spec[spec.length - 1].pose, s, t);
    }
    if (spec === 'busy') return half(t, FLK.eyePeriod) ? 'idle' : 'judge';
    if (spec === 'wait') return Math.floor(t * 0.7) % 3 === 2 ? 'lookL' : 'wait';
    if (spec === 'headTurn') return ['turnL', 'idle', 'turnR', 'idle'][Math.floor((t / FLK.headTurnPeriod) * 4) % 4];
    return spec;
  };

  /** 這一刻的世界。opts.still＝靜態分格（不閃爍、不旋轉）；opts.follow＝手機：全景時改用樓層鏡跟著工程師。 */
  function at(t, opts = {}) {
    const still = !!opts.still;
    const F = {
      t, still, phase: 'prologue', k: -1, event: null, beat: null, into: 0,
      cam: { k: 'full' }, car: { y: CAR_Y[0], open: 2 },
      flow: 'dense', turnParts: 8, speedMode: 'normal', hi: null, selfJig: false, freq: 0,
      beacons: [], robotSpec: 'busy', robotAge: 0, warn: false, eng: null, bubbleDefs: [], dim: null, pointer: false,
      sr: '', srKey: '',
    };
    if (t < sch.firstAt) {
      F.srKey = 'prologue'; F.sr = P.sr;
      const open = t < P.doorOpenAt ? 0 : t < P.doorOpenAt + P.doorHalf ? 1 : 2;
      F.car = { y: CAR_Y[0], open };
      const [w0, w1] = P.walk;
      {
        if (t < w0) F.eng = { x: P.from, y: FOOT_Y(0), pose: 'idle', view: 'front', flip: false, held: null, walking: false, floor: 0 };
        else if (t < w1) F.eng = { x: lerp(P.from, P.to, (t - w0) / (w1 - w0)), y: FOOT_Y(0), pose: half(t, FLK.walkPeriod) ? 'walkA' : 'walkB', view: 'side', flip: false, held: null, walking: true, floor: 0 };
        else F.eng = { x: P.to, y: FOOT_Y(0), pose: 'idle', view: 'front', flip: false, held: null, walking: false, floor: 0 };
      }
      F.pointer = t < P.pointerFor && !!F.eng;
      if (t >= P.beaconTest[0] && t < P.beaconTest[1]) F.beacons = [{ f: 0, state: 'green' }];
      if (t < P.dimFor) F.dim = [0];
    } else {
      const k = Math.floor((t - sch.firstAt) / sch.replayEvery);
      const local = t - startOf(k);
      const res = scriptAt(k);
      F.k = k; F.into = local; F.event = res.id;
      if (local < res.len) {
        F.phase = 'event';
        let i = res.beats.findIndex((b) => local >= b.s0 && local < b.s1);
        if (i < 0) i = res.beats.length - 1;
        const b = res.beats[i];
        const s = local - b.s0;
        F.beat = b.id; F.beatIndex = i; F.beatAge = s;
        F.cam = b.cam; F.flow = b.flow; F.turnParts = b.turnParts; F.speedMode = b.speed; F.hi = b.hi || null;
        F.selfJig = !!b.selfJig; F.freq = b.freq || 0;
        F.beacons = (b.beacons || []).map((q) => ({ f: q.floor, state: q.until !== undefined && s >= q.until ? 'off' : q.state }));
        F.robotSpec = b.robot; F.robotAge = s; F.warn = !!b.warn;
        F.eng = engineerAt(res, i, k, s, t);
        F.bubbleDefs = (b.bubbles || []).map((q) => ({ ...q }));
        F.sr = b.sr; F.srKey = `event:${res.id}:${b.id}`;
      } else {
        F.phase = 'routine';
        const rt = routineAt(k, local - res.len, t);
        F.car = rt.car; F.eng = rt.eng; F.sr = rt.sr; F.srKey = rt.srKey;
        if (rt.bubble) F.bubbleDefs = [rt.bubble];
      }
    }
    // 派生：同一個 1 Hz 時鐘讓警示燈正面幀、速度閃動、警示符號同相
    F.beaconFrame = still ? 3 : Math.floor((((((t + 0.3) / FLK.beaconPeriod) % 1) + 1) % 1) * 8) % 8;
    F.blink = still ? true : half(t, FLK.hiPeriod);
    F.lampBeat = still ? -1 : Math.floor(t / FLK.lampPeriod) % 12;
    F.labelBox = still ? true : !half(t, FLK.labelPeriod);
    F.annHeld = !still && ((t / FLK.cardPeriod) % 1) >= 0.75 ? 'card' : null;
    F.warnOn = still ? true : !half(t, FLK.warnPeriod); // ⚠ 本身明暗交替（不只是底色），好讓光敏量測看得到
    // 速度
    const nums = [];
    let speed;
    if (F.speedMode === 'dots') speed = { text: '...', style: 'dots', flash: false, dim: false };
    else if (F.speedMode === 'low') {
      const v = lowWalk(t);
      speed = { text: String(v), style: 'hollow', flash: true, dim: !still && half(t, FLK.speedPeriod) };
      nums.push({ key: 'speed.low', value: v, tier: 'hollow', anchor: 'speed.before', range: ['speed.lowMin', 'speed.lowMax'] });
    } else {
      const v = normalWalk(t);
      speed = { text: String(v), style: 'hollow', flash: false, dim: false };
      nums.push({ key: 'speed.float', value: v, tier: 'hollow', anchor: 'speed.after', range: ['speed.floatMin', 'speed.floatMax'] });
    }
    F.speed = speed;
    const acc = Math.floor(flowAccum(t));
    const okN = N('count.ok.max') - N('count.ok.min') + 1;
    const ngN = N('count.ng.max') - N('count.ng.min') + 1;
    F.ok = String(N('count.ok.min') + (acc % okN));
    F.ng = String(N('count.ng.min') + (Math.floor(acc / N('count.ng.every')) % ngN));
    nums.push({ key: 'count.ok', value: Number(F.ok), tier: 'mock', range: ['count.ok.min', 'count.ok.max'] });
    nums.push({ key: 'count.ng', value: Number(F.ng), tier: 'mock', range: ['count.ng.min', 'count.ng.max'] });
    F.numbers = nums;
    // 機器人
    F.robot = { pose: robotPoseOf(F.robotSpec, F.robotAge, t) };
    // 泡泡（位置在這裡算好，畫的時候只照畫）
    F.bubbles = [];
    for (const d of F.bubbleDefs) {
      const w = 12 * d.ids.length + 2;
      let X; let Y; let tail; let tailDir = 'l';
      if (d.at === 'robot') { X = ROBOT_POS.x + (d.dx === undefined ? -7 : d.dx); Y = ROBOT_POS.y - 17; }
      else {
        if (!F.eng || F.eng.walking) continue;
        X = Math.round(F.eng.x) + (d.dx === undefined ? -2 : d.dx); Y = F.eng.y - 18;
        tail = d.tail !== undefined ? d.tail : Math.min(w - 4, Math.round(F.eng.x) + 6 - X);
      }
      F.bubbles.push({ ids: d.ids, X, Y, w, dashed: d.basis === 'bystander', basis: d.basis, kind: d.kind, tail, tailDir, owner: d.at });
    }
    // 鏡頭：手機直向全景時改跟著工程師所在的樓層（樓層鏡，整數倍）
    if (opts.follow && F.cam.k === 'full') {
      F.cam = { k: 'floor', f: F.eng ? F.eng.floor : 0, cx: F.eng ? Math.round(F.eng.x / 8) * 8 : 120 };
    }
    F.camRect = camRect(F.cam, scales);
    return F;
  }

  const info = {
    firstAt: sch.firstAt, every: sch.replayEvery, scales,
    eventLen: (k) => scriptAt(k).len,
    scriptAt: (k) => scriptAt(k),
    startOf,
    resolved,
    routine: (k) => planRoutine(k),
  };
  return { at, info };
}
