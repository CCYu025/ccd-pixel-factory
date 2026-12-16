import { ROLE } from '../palette-d4.js';
import { L, SPEED_PANEL, B2_GLASS } from './layout.js';
import { actorsAt } from './actors.js';
import { actorFrames, drawActor } from './actor-sprites.js';
import { racks } from '../art/sprites.js';
import { SYMBOLS } from '../art/symbols.js';
import { unpackBytes } from '../art/codec.js';
import { LAYOUT } from '../art/bg-layout.js';
import { cameraAt } from './camera.js';
import { e21At } from './e21.js';

export const lamps = Object.fromEntries([106, 252, 357, 438].map((y, i) =>
  [['1F', 'B1', 'B2', 'B3'][i], { x: 886, y, w: 9, h: 7 }]));
const symbolPixels = Object.fromEntries(Object.entries(SYMBOLS)
  .map(([name, packed]) => [name, unpackBytes(packed, 256)]));
const widthOf = (symbols) => 18 * symbols.length + 4;
const lampBox = ({ x, y, w, h }) => ({ x0: x, y0: y, x1: x + w, y1: y + h });
const panel = SPEED_PANEL;
const obstacles = [
  ...Object.values(lamps).map(lampBox), lampBox(L.roofLamp),
  { x0: panel.x, y0: panel.y, x1: panel.x + panel.digits * panel.dw + (panel.digits - 1) * panel.gap + 2 * panel.pad,
    y1: panel.y + panel.dh + 2 * panel.pad },
  ...L.screens.map(({ frame }) => frame), B2_GLASS,
];
const leds = new Set(L.racks.flatMap((rect, i) => {
  const rack = racks[i % racks.length];
  const width = rect.x1 - rect.x0;
  return rack.leds.flatMap((p) => {
    const x = p % rack.w;
    const sx = i >= racks.length ? rack.w - 1 - x : x;
    const offset = Math.ceil(sx * width / rack.w);
    return Math.floor(offset * rack.w / width) === sx
      ? [(rect.y0 + Math.floor(p / rack.w)) * L.w + rect.x0 + offset] : [];
  });
}));

const inside = (x, y, { x0, x1, y0, y1 }) => x >= x0 && x < x1 && y >= y0 && y < y1;
const frameFor = (doc, actor) => actorFrames[doc.actors.definitions[actor.id].atlas][actor.floor][actor.frame];
const inShaft = (eng) => Math.round(eng.position) < LAYOUT.shaft.x1 &&
  (eng.mode === 'elevator' || eng.mode === 'walk');

const placementPlans = new WeakMap();
const cooldown = 0.5;
const phaseAt = (t, period) => {
  const phase = t % period;
  // 大時間值的加減可能使 60fps 格線落到前一格。
  const grid = Math.round(phase * 60) / 60;
  return Math.abs(phase - grid) < 2e-9 ? grid % period : phase;
};
const placementCycle = (doc, period) => Math.max(period, doc.actors.patrol?.period ?? period);

// 候選位置只在同步呼叫中使用，回傳的泡泡物件不參考暫存容器。
const actorPixels = [];
const face = new Set();
const other = new Set();
const choices = [];
const sideOffsets = [0, 1, -1, 2, -2, 3, -3];
const sideGaps = [5, 6];

function bubbleCandidates(doc, entry, cast, t) {
  const eng = cast.find(({ id }) => id === (entry.actor ?? 'eng'));
  const bystander = entry.actor === 'robot';
  const { beat } = e21At(t, doc.e21) ?? {};
  if (bystander && (beat?.id !== 'suspect' || beat.camera !== 'stack')) return [];
  actorPixels.length = 0;
  choices.length = 0;
  face.clear();
  other.clear();
  let top = Infinity, crownLeft = Infinity, crownRight = -Infinity;
  drawActor((x, y) => {
    actorPixels.push(x, y);
    if (y < top) {
      top = y;
      crownLeft = crownRight = x;
    } else if (y === top) {
      crownLeft = Math.min(crownLeft, x);
      crownRight = Math.max(crownRight, x);
    }
  }, eng, frameFor(doc, eng));
  const middle = (crownLeft + crownRight) / 2;
  // 頭盔與護目面罩落在圖集頭頂以下的前 15 列。
  let left = Infinity, right = -Infinity, headBottom = -Infinity;
  for (let i = 0; i < actorPixels.length; i += 2) {
    const x = actorPixels[i], y = actorPixels[i + 1];
    if (y >= top + 15) continue;
    face.add(y * L.w + x);
    left = Math.min(left, x);
    right = Math.max(right, x);
    headBottom = Math.max(headBottom, y);
  }
  const w = widthOf(entry.symbols);
  const shaft = inShaft(eng);
  for (const actor of cast) if (!shaft && actor !== eng) {
    drawActor((x, y) => other.add(y * L.w + x), actor, frameFor(doc, actor));
  }
  const bounds = shaft ? LAYOUT.shaft : { ...L.interior, ...L.floors[eng.floor] };
  const camera = cameraAt(doc.e21, beat);
  const view = camera?.views[bystander ? 1 : 0];
  const inView = (x, y) => !view || (x >= view.x && x < view.x + view.w &&
    y >= view.y + Number(bystander && view.top > 0) && y < view.y + view.h);
  const safe = (x, y) => inside(x, y, bounds) && inView(x, y) && !face.has(y * L.w + x) && (shaft ||
    (!inside(x, y, L.neon[eng.floor]) && !obstacles.some((box) => inside(x, y, box)) &&
      !leds.has(y * L.w + x) && !other.has(y * L.w + x)));
  const candidate = (x, y, tail, placement) => {
    const bubble = { symbols: entry.symbols, basis: entry.basis, actor: eng.id, x, y, tail, placement };
    let fits = true;
    drawBubble((px, py) => { if (!safe(px, py)) fits = false; }, bubble);
    return fits ? bubble : null;
  };
  if (bystander) {
    const offset = 5;
    const y = top - 19;
    const first = candidate(right + offset, y, null, 'right');
    const second = candidate(left - w - offset + 1, y, null, 'left');
    return [first, second].filter(Boolean);
  }
  const preferred = eng.mode === 'walk' && eng.facing === 'left' ? 1 : -1;
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? preferred : -preferred;
    let above;
    for (let lift = 0; lift <= (shaft ? 2 : 8); lift++) {
      const y = top - (shaft ? 25 : 24) - lift;
      const center = Math.round(middle);
      const x = Math.max(bounds.x0, Math.min(bounds.x1 - w, center + (side < 0 ? 4 - w : -4)));
      const tip = Math.max(x, Math.min(x + w - 1, center));
      if (Math.abs(tip - middle) > 3 || (x + (w - 1) / 2 - middle) * side <= 0) continue;
      const bubble = candidate(x, y, { x: tip, y: top - 1 - lift }, 'above');
      if (bubble) { above = bubble; break; }
    }
    if (above) { choices.push(above); break; }
  }
  if (shaft) return choices;

  const headY = (top + headBottom) / 2;
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? preferred : -preferred;
    const placement = side < 0 ? 'left' : 'right';
    for (const offset of sideOffsets) {
      const y = Math.round(headY - 10.5 + offset);
      if (Math.abs(y + 10.5 - headY) > 3) continue;
      const edge = side < 0 ? left : right;
      for (const gap of sideGaps) {
        const x = side < 0 ? edge - gap - w + 1 : edge + gap;
        const bubble = candidate(x, y, { x: edge + side * (gap - 4), y: y + 11 }, placement);
        if (bubble) { choices.push(bubble); break; }
      }
      if (choices.at(-1)?.placement === placement) break;
    }
  }
  return choices;
}

function cachedCandidates(cache, doc, entry, cast, time, record = false) {
  const beat = e21At(time, doc.e21)?.beat;
  const key = [beat?.id, beat?.camera, entry.i, entry.actor, entry.basis, entry.symbols.join(','),
    ...cast.map(({ floor, frame, x, y, facing, mode, position }) =>
      [floor, frame, x, y, facing, mode, Math.round(position ?? 0)].join(','))].join('/');
  const known = cache?.get(key);
  if (known) return known;
  const candidates = bubbleCandidates(doc, entry, cast, time);
  if (record) {
    const copy = [...candidates];
    cache.set(key, copy);
    return copy;
  }
  return candidates;
}

export function validateEffects(doc) {
  const effects = doc.effects;
  if (!effects) return;
  const { period, script } = effects;
  if (!Number.isFinite(period) || period <= 0 || !Array.isArray(script)) throw new Error('效果劇本週期或清單無效');
  const tracks = { bubble: [], robotBubble: [], beacon: [], roof: [] };
  const fail = (i, message) => { throw new Error('效果劇本第 ' + (i + 1) + ' 筆 ' + message); };
  for (const [i, e] of script.entries()) {
    if (!e || !Object.hasOwn(tracks, e.kind)) fail(i, '種類無效');
    if (!Number.isFinite(e.t0) || !Number.isFinite(e.t1) || e.t0 < 0 || e.t0 >= e.t1 || e.t1 > period) fail(i, '時間無效');
    if (e.kind === 'beacon' && !Object.hasOwn(lamps, e.floor)) fail(i, '警示燈樓層無效');
    if (e.kind !== 'bubble') {
      const allowed = e.kind === 'beacon' ? ['kind', 't0', 't1', 'floor'] : ['kind', 't0', 't1'];
      if (Object.keys(e).some((key) => !allowed.includes(key))) fail(i, '燈光欄位無效');
    }
    if (e.kind === 'bubble') {
      const allowed = ['kind', 't0', 't1', 'symbols', 'basis'];
      if (doc.e21) allowed.push('actor', 'purpose');
      if (Object.keys(e).some((key) => !allowed.includes(key))) {
        fail(i, doc.e21 ? '泡泡欄位無效' : '泡泡欄位無效，泡泡只接受工程師');
      }
      if (doc.e21 && !(e.actor === 'eng' && e.basis !== 'bystander') &&
          !(e.actor === 'robot' && e.basis === 'bystander' && e.purpose === 'suspect')) fail(i, '泡泡角色無效');
      if (!['logged', 'routine', 'bystander'].includes(e.basis)) fail(i, '泡泡依據無效');
      if (!Array.isArray(e.symbols) || e.symbols.length < 1 || e.symbols.length > 3 ||
        e.symbols.some((name) => !Object.hasOwn(SYMBOLS, name))) fail(i, '泡泡符號無效');
    }
    tracks[e.actor === 'robot' ? 'robotBubble' : e.kind].push({ ...e, i });
  }
  for (const [kind, entries] of Object.entries(tracks)) {
    entries.sort((a, b) => a.t0 - b.t0);
    const gaps = entries.map((entry, n) => {
      const next = entries[(n + 1) % entries.length];
      const gap = next.t0 + (n === entries.length - 1 ? period : 0) - entry.t1;
      if (gap < -1e-8) fail(next.i, '時段重疊');
      return gap;
    });
    if (!kind.toLowerCase().endsWith('bubble') || !entries.length) continue;
    const breakAfter = gaps.findIndex((gap) => gap > 1e-8);
    const begin = (breakAfter + 1) % entries.length;
    let visible = 0;
    let sinceSwap = Infinity;
    for (let n = 0; n < entries.length; n++) {
      const i = (begin + n) % entries.length;
      const current = entries[i], next = entries[(i + 1) % entries.length];
      visible += current.t1 - current.t0;
      sinceSwap += current.t1 - current.t0;
      if (gaps[i] > 1e-8) {
        if (gaps[i] < 0.5 || visible < 1) fail(current.i, '泡泡顯示過短或間隔不足');
        visible = 0;
        sinceSwap = Infinity;
      } else {
        if (current.basis !== next.basis) fail(next.i, '同一次泡泡的描邊必須一致');
        if (current.symbols.join() !== next.symbols.join()) {
          if (sinceSwap < 0.5) fail(next.i, '泡泡更換過快');
          sinceSwap = 0;
        }
      }
    }
    if (breakAfter < 0 && period < 1) fail(entries[0].i, '泡泡顯示過短');
  }
  const bubbles = [...tracks.bubble, ...tracks.robotBubble].sort((a, b) => a.t0 - b.t0);
  if (!bubbles.length) return;
  const patrolPeriod = doc.e21?.cycle ?? doc.actors.patrol?.period ?? period;
  if (patrolPeriod % period && period % patrolPeriod) throw new Error('效果與巡視週期未對齊');
  const cycle = placementCycle(doc, period);
  const transitions = [];
  const candidates = new Map();
  let previous, lastChange = -Infinity;
  for (let offset = 0; offset < cycle * 2; offset += period) for (const entry of bubbles) {
    const a = offset + entry.t0, b = offset + entry.t1;
    const times = [a];
    for (let f = Math.floor(a * 60) + 1; f < b * 60; f++) times.push(f / 60);
    times.push(b - Math.min(1e-7, (b - a) / 2));
    if (previous?.end !== a) { previous = undefined; lastChange = -Infinity; }
    for (const t of times) {
      const local = phaseAt(t, cycle);
      // 每格仍驗證時間與遲滯。角色和取景完全相同時重用逐像素擺法。
      const choices = cachedCandidates(candidates, doc, entry, actorsAt(local, doc), local, true);
      if (!choices.length) fail(entry.i, t.toFixed(3) + ' 秒無泡泡位置');
      const current = choices.find((choice) => choice.placement === previous?.placement);
      const elapsed = t - lastChange;
      if (previous && !current && elapsed < cooldown - 1e-8) {
        fail(entry.i, t.toFixed(3) + ' 秒泡泡擺法被迫在半秒內切換');
      }
      const { placement } = current && elapsed < cooldown - 1e-8 ? current : choices[0];
      if (placement !== previous?.placement && previous) lastChange = t;
      if (t >= cycle && (placement !== previous?.placement || t === cycle)) {
        transitions.push({ time: t - cycle, placement });
      }
      previous = { placement, end: b };
    }
  }
  placementPlans.set(doc, { transitions, candidates });
}

export function effectsAt(t, world) {
  const doc = world.doc ?? world;
  const { period, script } = doc.effects ?? { period: 90, script: [] };
  const phase = phaseAt(t, period);
  const state = { bubble: null, beacon: null, roof: false, dimFloors: [] };
  for (const [i, e] of script.entries()) {
    if (phase < e.t0 || phase >= e.t1) continue;
    if (e.kind === 'bubble') {
      const cycleTime = phaseAt(t, placementCycle(doc, period));
      const plan = placementPlans.get(doc);
      const placement = plan?.transitions.findLast(({ time }) => time <= cycleTime + 2e-9)?.placement;
      const choices = cachedCandidates(plan?.candidates, doc, { ...e, i }, actorsAt(cycleTime, doc), cycleTime);
      state.bubble = choices.find((choice) => choice.placement === placement) ?? choices[0] ?? null;
    }
    if (e.kind === 'beacon') {
      state.beacon = { floor: e.floor, frame: Math.floor((phase - e.t0) * 8) % 8 };
      state.dimFloors.push(e.floor);
    }
    if (e.kind === 'roof') state.roof = true;
  }
  return state;
}

export function drawBubble(set, { symbols, x, y, tail, basis, placement }) {
  const w = widthOf(symbols);
  for (let dy = 0; dy < 22; dy++) for (let dx = 0; dx < w; dx++) {
    const vertical = Math.min(dx, w - 1 - dx);
    const horizontal = Math.min(dy, 21 - dy);
    if (vertical + horizontal < 2) continue;
    const edge = Math.min(vertical, horizontal) === 0 || vertical + horizontal === 2;
    const solid = basis !== 'bystander' || (horizontal === 0 ? dx : dy) % 4 < 2;
    set(x + dx, y + dy, edge && solid ? ROLE.ink : ROLE.bubble);
  }
  for (let depth = 0; tail && depth < 4; depth++) for (let span = 0; span < 4 - depth; span++) {
    const color = span === 0 || span === 3 - depth ? ROLE.ink : ROLE.bubble;
    if (placement === 'left' || placement === 'right') {
      const sign = placement === 'left' ? 1 : -1;
      set(tail.x - (3 - depth) * sign, tail.y + span - Math.floor((3 - depth) / 2), color);
    } else {
      const sign = tail.x - x < w / 2 ? 1 : -1;
      set(tail.x + span * sign, tail.y - 3 + depth, color);
    }
  }
  for (const [i, symbol] of symbols.entries()) {
    symbolPixels[symbol].forEach((color, p) => {
      if (color !== 255) set(x + 3 + 18 * i + p % 16, y + 3 + Math.floor(p / 16), color);
    });
  }
}

export function drawLamp(set, rect, on, frame = 0) {
  const [glintX, glintY] = [[4, 1], [6, 1], [7, 2], [6, 3], [4, 4], [2, 3], [1, 2], [2, 1]][frame];
  for (let y = 0; y < 7; y++) for (let x = 0; x < 9; x++) {
    if ((y === 0 && (x < 2 || x > 6)) || (y === 1 && (x === 0 || x === 8))) continue;
    const color = y >= 5 ? 64 : !on ? 65 :
      (y === 2 || y === 3) && x === 4 ? ROLE.bubble :
      x === glintX && y === glintY ? ROLE.ngDark : ROLE.alarmRed;
    set(rect.x + x, rect.y + y, color);
  }
}

export function sweepPixels({ floor, frame }) {
  const lamp = lamps[floor];
  const bounds = L.floors[floor];
  const ox = lamp.x + 4, oy = lamp.y + 3;
  // 每圈只往室內掃過一次，同一區塊不會被來回掃動。
  const axis = 0.06 + frame * (0.52 / 7);
  const pixels = [];
  for (let x = ox - 108; x < lamp.x; x++) {
    const d = ox - x;
    const y0 = Math.max(bounds.y0, Math.ceil(oy + d * (axis - 0.09)));
    const y1 = Math.min(bounds.y1 - 1, Math.floor(oy + d * (axis + 0.09)));
    for (let y = y0; y <= y1; y++) pixels.push(y * L.w + x);
  }
  return pixels;
}
