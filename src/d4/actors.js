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

export function validateActors({ definitions, script }) {
  for (const entry of script) {
    if (!Object.hasOwn(definitions, entry.actor)) throw new Error('未知人物 ' + entry.actor);
    if (!actions.has(entry.action)) throw new Error('未知人物動作 ' + entry.action);
  }
}

export function actorsAt(t, world) {
  const { definitions, script } = world.actors;
  validateActors(world.actors);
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
