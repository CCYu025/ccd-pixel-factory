import { actorFrames } from './actor-sprites.js';

function idle({ pose, frames, phase, period }, elapsed) {
  const cycle = elapsed / period + phase;
  return { pose, frame: frames[Math.floor(cycle * 2) % 2] };
}

const actions = new Map([['idle', idle]]);

function phaseOf(id) {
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
  for (const [id, { atlas, floor, x, y, facing, idle }] of Object.entries(definitions)) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid actor coordinates: ' + id);
    if (facing !== 'left' && facing !== 'right') throw new Error('Invalid actor facing: ' + id);
    if (!Object.hasOwn(actorFrames, atlas)) throw new Error('Unknown atlas: ' + atlas);
    if (!Object.hasOwn(actorFrames[atlas], floor)) throw new Error('Unknown floor: ' + floor);
    validateIdle(idle, actorFrames[atlas][floor], id);
    times.set(id, new Set());
  }
  for (const { actor, action, t0, params } of script) {
    if (!times.has(actor)) throw new Error('Unknown actor: ' + actor);
    if (!actions.has(action)) throw new Error('Unknown action: ' + action);
    if (!Number.isFinite(t0)) throw new Error('Invalid t0: ' + actor);
    if (times.get(actor).has(t0)) throw new Error('Duplicate t0: ' + actor);
    times.get(actor).add(t0);
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('Invalid params: ' + actor);
    const { atlas, floor, idle } = definitions[actor];
    validateIdle({ ...idle, ...params }, actorFrames[atlas][floor], actor);
  }
}

export function actorsAt(t, world) {
  if (!Number.isFinite(t)) throw new Error('Invalid actor time');
  const { definitions, script } = world.actors;
  const active = new Map();
  for (const entry of script) {
    if (entry.t0 <= t && (!active.has(entry.actor) || entry.t0 >= active.get(entry.actor).t0)) active.set(entry.actor, entry);
  }
  return Object.entries(definitions).map(([id, { floor, x, y, facing, idle: defaults }]) => {
    const entry = active.get(id) ?? { action: 'idle', t0: 0, params: {} };
    return { id, floor, x, y, facing, ...actions.get(entry.action)(
      { ...defaults, ...entry.params, phase: phaseOf(id) }, Math.max(0, t - entry.t0)) };
  });
}
