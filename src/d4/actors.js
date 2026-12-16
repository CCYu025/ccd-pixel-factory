import { activeRoutine, isOptional, routineEvents } from './routines.js';
import { e21At, e21EngineerAt } from './e21.js';
import { patrolAt, patrolPlan } from './patrol.js';
import { actorFrames } from './actor-sprites.js';

function idle({ pose, frames, phase, period }, elapsed) {
  const cycle = elapsed / period + phase;
  return { pose, frame: frames[Math.floor(cycle * 2) % 2] };
}

const tablet = ({ frames }) => frames[0];
const pick = ({ frames, hold }, t) => frames[Number(t >= hold)];
const type = ({ frames, hold }, t) => frames[Math.floor(t / hold) % 2];
const lookUp = ({ frames }) => frames[0];
const turn = ({ frames }) => frames[0];
const drag = ({ frames }) => frames[0];
const click = ({ frames }) => frames[0];
const lean = ({ frames }) => frames[0];
const blink = ({ frames }) => frames[0];
const scan = ({ frames, hold }, t) => frames[Number(t >= hold)];
const antenna = ({ frames }) => frames[0];

const routines = new Map(Object.entries({ tablet, pick, type, lookUp, turn, drag, click, lean, blink, scan, antenna }));
const expectedRoutines = {
  eng: ['tablet'], op: ['pick'], insp: ['type', 'lookUp', 'turn'],
  lab: ['drag', 'click', 'lean'], robot: ['blink', 'scan', 'antenna'],
};

const frameTracks = new WeakMap();
const processingTracks = new WeakMap();

function robotAt(t, event, doc, definition) {
  let rounds = processingTracks.get(doc);
  if (!rounds) {
    rounds = new Map();
    processingTracks.set(doc, rounds);
  }
  const { round, local, beat } = event;
  if (!rounds.has(round)) {
    const start = round * doc.cycle;
    const spans = [];
    for (const { start: from, end: to } of routineEvents(doc, start + doc.cycle, start)
      .filter(({ action }) => action === 'processing')) {
      if (spans.length && from <= spans.at(-1).to) spans.at(-1).to = Math.max(to, spans.at(-1).to);
      else spans.push({ from, to });
    }
    if (rounds.size === 4) rounds.delete(rounds.keys().next().value);
    rounds.set(round, spans);
  }
  const span = rounds.get(round).findLast(({ from }) => from <= t);
  const head = beat?.id === 'verdict' ? doc.e21.processing.head
    .findLast(({ at }) => beat.from + at <= local)?.pose : null;
  const frame = head ? doc.e21.processing.robotPoses[head] : definition.idle.frames[0];
  return { frame, pose: head ?? definition.idle.pose, antenna: !!span && t < span.to };
}

function makeTrack(defaults, { id, t, world, definition, t0 }) {
  const from = Math.floor(t / world.cycle) * world.cycle;
  const lo = Math.max(t0, from - 3);
  const hi = from + world.cycle + 3;
  const events = routineEvents(world, hi, lo).filter((event) => event.id === id);
  const boundaries = new Map([[lo, 0]]);
  const edge = (time, priority) => {
    if (time >= lo && time <= hi) boundaries.set(time, Math.max(boundaries.get(time) ?? 0, priority));
  };
  const patrol = id === 'eng' && world.actors.patrol;
  const walkEdges = patrol ? patrolPlan(world).flatMap(({ walkStart, arrive, leave, back }) =>
    [[walkStart, -1], [arrive, 1], [leave, -1], [back, 1]]) : [];
  const patrolPeriod = world.e21 ? world.cycle : patrol?.period;
  const minimumGap = Math.ceil(0.125 * 60) / 60;
  const idleSamples = new Map();
  const step = defaults.period / 2;
  const phase = defaults.phase * defaults.period;
  for (let n = Math.ceil((lo - t0 + phase) / step); t0 + n * step - phase <= hi; n++) {
    const time = t0 + n * step - phase;
    let adjusted = time;
    // 待機換格在步行首尾的靜止側保留四分之一秒間隔。
    for (const [edgeTime, side] of walkEdges) {
      const boundary = world.e21 && edgeTime > world.e21.start ? edgeTime + world.e21.end - world.e21.start : edgeTime;
      const nearest = boundary + Math.round((time - boundary) / patrolPeriod) * patrolPeriod;
      const distance = (time - nearest) * side;
      if (distance >= 0 && distance < 0.25) adjusted = nearest + side * 0.25;
    }
    idleSamples.set(adjusted, time);
    edge(adjusted, 1);
  }
  for (const { action, frame, start, end } of events) {
    const priority = frame === undefined ? 3 : 2;
    edge(start, frame === undefined ? priority : 2.5);
    edge(end, priority);
    const hold = frame === undefined ? definition.routines[action].hold : 0;
    for (let i = 1; hold && start + i * hold < end - 1e-8; i++) {
      const time = start + i * hold;
      if (action === 'type' && events.some((event) =>
        !isOptional(id, event.action) && event.end <= time && time - event.end < 0.5)) continue;
      edge(time, 2);
    }
  }
  let previous;
  const changes = [];
  for (const [time, priority] of [...boundaries].sort(([a], [b]) => a - b)) {
    const active = activeRoutine(events, id, time);
    if (priority === 1 && active) continue;
    const frame = active
      ? active.frame ?? routines.get(active.action)(definition.routines[active.action], time - active.start + 1e-8)
      : idle(defaults, (idleSamples.get(time) ?? time) - t0 + 1e-8).frame;
    if (frame !== previous) changes.push({ time, priority, frame });
    previous = frame;
  }
  // 由短暫動作、可選動作到待機依序保留換格。短暫動作的首尾照原時刻顯示。
  const better = (a, b) => a.priority > b.priority || (a.priority === b.priority && a.time < b.time);
  const spaced = changes.filter((change, i) => {
    if (change.priority === 3) return true;
    for (let j = i - 1; j >= 0 && change.time - changes[j].time < minimumGap - 1e-8; j--) {
      if (better(changes[j], change)) return false;
    }
    for (let j = i + 1; j < changes.length && changes[j].time - change.time < minimumGap - 1e-8; j++) {
      if (better(changes[j], change)) return false;
    }
    return true;
  });
  const remove = new Set();
  for (let i = 4; i < spaced.length; i++) {
    if (spaced[i].time - spaced[i - 4].time < 1 - 1e-8) {
      const window = spaced.slice(i - 4, i + 1);
      const removable = window.filter((change) => change.priority < 3);
      if (removable.length) remove.add(removable.reduce((a, b) => better(a, b) ? b : a));
    }
  }
  return spaced.filter((change) => !remove.has(change));
}

function routine(defaults, elapsed, context) {
  const { t, world, entry } = context;
  let tracks = frameTracks.get(world);
  if (!tracks) {
    tracks = new Map();
    frameTracks.set(world, tracks);
  }
  const round = Math.floor(t / world.cycle);
  let cast = tracks.get(round);
  if (!cast) {
    if (tracks.size === 4) tracks.delete(tracks.keys().next().value);
    cast = new Map();
    tracks.set(round, cast);
  }
  if (!cast.has(entry)) cast.set(entry, makeTrack(defaults, context));
  const current = cast.get(entry).findLast(({ time }) => time <= t);
  return { pose: defaults.pose, frame: current?.frame ?? idle(defaults, elapsed).frame };
}

const actions = new Map([['idle', idle], ['routine', routine]]);

function validateRoutines(config, frames, id) {
  if (!config || typeof config !== 'object' || !expectedRoutines[id] ||
    Object.keys(config).length !== expectedRoutines[id].length) throw new Error('Invalid routines: ' + id);
  const positive = (value) => Number.isFinite(value) && value >= 1 / 300;
  const range = (value) => Array.isArray(value) && value.length === 2 &&
    value.every(positive) && value[0] <= value[1];
  for (const action of expectedRoutines[id]) {
    const spec = config[action];
    const twoFrames = ['pick', 'type', 'scan'].includes(action);
    const periodic = !['drag', 'click', 'antenna'].includes(action);
    if (!spec || !Array.isArray(spec.frames) || spec.frames.length !== (twoFrames ? 2 : 1) ||
      spec.frames.some((frame) => !Number.isInteger(frame) || frame < 0 || frame >= frames.length) ||
      (periodic ? !range(spec.interval) : spec.interval !== undefined) ||
      (['tablet', 'type'].includes(action) ? !range(spec.duration) : !positive(spec.duration)) ||
      (twoFrames ? !positive(spec.hold) : spec.hold !== undefined)) {
      throw new Error('Invalid routine: ' + id + '/' + action);
    }
  }
}

export function phaseOf(id) {
  let hash = 2166136261;
  for (const ch of id) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
  return (hash >>> 0) / 4294967296;
}

function validateIdle({ frames, period }, atlas, id) {
  if (!Array.isArray(frames) || frames.length !== 2 ||
    !frames.every((frame) => Number.isInteger(frame) && frame >= 0 && frame < atlas.length)) {
    throw new Error('Invalid frames: ' + id);
  }
  if (!Number.isFinite(period) || period < 1.6 || period > 2.4) {
    throw new Error('Invalid period (1.6-2.4): ' + id);
  }
}

export function validateActors({ definitions, script }) {
  const times = new Map();
  for (const [id, { atlas, floor, x, y, facing, idle, routines: config }] of Object.entries(definitions)) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid actor coordinates: ' + id);
    if (facing !== 'left' && facing !== 'right') throw new Error('Invalid actor facing: ' + id);
    if (!Object.hasOwn(actorFrames, atlas)) throw new Error('Unknown atlas: ' + atlas);
    if (!Object.hasOwn(actorFrames[atlas], floor)) throw new Error('Unknown floor: ' + floor);
    validateIdle(idle, actorFrames[atlas][floor], id);
    if (config !== undefined) validateRoutines(config, actorFrames[atlas][floor], id);
    times.set(id, new Set());
  }
  for (const { actor, action, t0, params } of script) {
    if (!times.has(actor)) throw new Error('Unknown actor: ' + actor);
    if (!actions.has(action)) throw new Error('Unknown action: ' + action);
    if (!Number.isFinite(t0)) throw new Error('Invalid t0: ' + actor);
    if (times.get(actor).has(t0)) throw new Error('Duplicate t0: ' + actor);
    times.get(actor).add(t0);
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('Invalid params: ' + actor);
    const { atlas, floor, idle, routines: config } = definitions[actor];
    if (action === 'routine' && !config) throw new Error('Missing routines: ' + actor);
    validateIdle({ ...idle, ...params }, actorFrames[atlas][floor], actor);
  }
}

export function actorsAt(t, world) {
  if (!Number.isFinite(t)) throw new Error('Invalid actor time');
  const { definitions, script } = world.actors;
  const active = new Map();
  const event = e21At(t, world.e21);
  for (const entry of script) {
    if (entry.t0 <= t && (!active.has(entry.actor) || entry.t0 >= active.get(entry.actor).t0)) active.set(entry.actor, entry);
  }
  return Object.entries(definitions).map(([id, definition]) => {
    const { floor, x, y, facing, idle: defaults } = definition;
    const entry = active.get(id) ?? { action: 'idle', t0: 0, params: {} };
    const defaultPose = (time = t) => actions.get(entry.action)(
      { ...defaults, ...entry.params, phase: phaseOf(id) }, Math.max(0, time - entry.t0),
      { id, t: time, t0: entry.t0, world, definition, entry });
    if (id === 'robot' && event && entry.action === 'routine') {
      return { id, floor, x, y, facing, ...robotAt(t, event, world, definition) };
    }
    if (id === 'eng' && entry.action === 'routine' && world.actors.patrol) {
      const { beat, local, round } = event ?? {};
      const movement = beat ? e21EngineerAt(local, beat, beat.resumeFacing ?
        defaultPose(round * world.cycle + world.e21.end).frame : undefined) : patrolAt(t, world);
      const { mode, riding, floor, facing } = movement;
      const frame = movement.frame ?? (mode === 'walk' ? movement.walkFrame : defaultPose().frame);
      const width = actorFrames[definition.atlas][floor][frame].w;
      return { id, floor, facing, frame, mode, riding, position: movement.x, pose: beat?.pose ?? defaults.pose,
        x: Math.round(movement.x) - Math.floor(width / 2), y: Math.round(movement.y) };
    }
    return { id, floor, x, y, facing, ...defaultPose() };
  });
}
