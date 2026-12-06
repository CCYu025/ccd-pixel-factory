import { ROLE } from '../palette-d4.js';
import { L, SPEED_PANEL, B2_GLASS } from './layout.js';
import { actorsAt } from './actors.js';
import { actorFrames, drawActor } from './actor-sprites.js';
import { racks } from '../art/sprites.js';
import { SYMBOLS } from '../art/symbols.js';
import { unpackBytes } from '../art/codec.js';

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

function bubbleAt(t, doc, entry, cast) {
  const eng = cast.find(({ id }) => id === 'eng');
  let top = Infinity, left = Infinity, right = -Infinity;
  drawActor((x, y) => {
    if (y < top) { top = y; left = x; right = x; }
    if (y === top) { left = Math.min(left, x); right = Math.max(right, x); }
  }, eng, frameFor(doc, eng));
  const middle = Math.round((left + right) / 2);
  const w = widthOf(entry.symbols);
  const other = new Set();
  for (const actor of cast) if (actor.id !== 'eng') {
    drawActor((x, y) => other.add(y * L.w + x), actor, frameFor(doc, actor));
  }
  const bounds = { ...L.interior, ...L.floors[eng.floor] };
  const safe = (x, y) => inside(x, y, bounds) && !inside(x, y, L.neon[eng.floor]) &&
    !obstacles.some((box) => inside(x, y, box)) && !leds.has(y * L.w + x) && !other.has(y * L.w + x);
  const preferred = eng.mode === 'walk' && eng.facing === 'left' ? 1 : -1;
  for (let lift = 0; lift <= 8; lift++) for (const side of [preferred, -preferred]) {
    const y = top - 22 - 2 - lift;
    const x = middle + (side < 0 ? 4 - w : -4);
    const tail = { x: middle, y: y + 25 };
    const bubble = { symbols: entry.symbols, basis: entry.basis, x, y, tail };
    let fits = true;
    drawBubble((px, py) => { if (!safe(px, py)) fits = false; }, bubble);
    if (fits) return bubble;
  }
  return null;
}

export function validateEffects(doc) {
  const effects = doc.effects;
  if (!effects) return;
  const { period, script } = effects;
  if (!Number.isFinite(period) || period <= 0 || !Array.isArray(script)) throw new Error('效果劇本週期或清單無效');
  const tracks = { bubble: [], beacon: [], roof: [] };
  const fail = (i, message) => { throw new Error('效果劇本第 ' + (i + 1) + ' 筆 ' + message); };
  for (const [i, e] of script.entries()) {
    if (!e || !Object.hasOwn(tracks, e.kind)) fail(i, '種類無效');
    if (!Number.isFinite(e.t0) || !Number.isFinite(e.t1) || e.t0 < 0 || e.t0 >= e.t1 || e.t1 > period) fail(i, '時間無效');
    if (e.kind === 'beacon' && !Object.hasOwn(lamps, e.floor)) fail(i, '警示燈樓層無效');
    if (e.kind === 'bubble') {
      if (Object.keys(e).some((key) => !['kind', 't0', 't1', 'symbols', 'basis'].includes(key))) fail(i, '泡泡欄位無效，泡泡只接受工程師');
      if (!['logged', 'routine', 'bystander'].includes(e.basis)) fail(i, '泡泡依據無效');
      if (!Array.isArray(e.symbols) || e.symbols.length < 1 || e.symbols.length > 3 ||
        e.symbols.some((name) => !Object.hasOwn(SYMBOLS, name))) fail(i, '泡泡符號無效');
    }
    tracks[e.kind].push({ ...e, i });
  }
  for (const [kind, entries] of Object.entries(tracks)) {
    entries.sort((a, b) => a.t0 - b.t0);
    const gaps = entries.map((entry, n) => {
      const next = entries[(n + 1) % entries.length];
      const gap = next.t0 + (n === entries.length - 1 ? period : 0) - entry.t1;
      if (gap < -1e-8) fail(next.i, '時段重疊');
      return gap;
    });
    if (kind !== 'bubble' || !entries.length) continue;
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
  const bubbles = tracks.bubble;
  if (!bubbles.length) return;
  const patrolPeriod = doc.actors.patrol?.period ?? period;
  if (patrolPeriod % period && period % patrolPeriod) throw new Error('效果與巡視週期未對齊');
  for (let offset = 0; offset < patrolPeriod; offset += period) for (const entry of bubbles) {
    const a = offset + entry.t0, b = offset + entry.t1;
    const times = [a, b - Math.min(1e-7, (b - a) / 2)];
    for (let f = Math.ceil(a * 60); f < b * 60; f++) times.push(f / 60);
    for (const t of times) if (!bubbleAt(t, doc, entry, actorsAt(t, doc))) fail(entry.i, t.toFixed(3) + ' 秒無泡泡位置');
  }
}

export function effectsAt(t, world) {
  const doc = world.doc ?? world;
  const { period, script } = doc.effects ?? { period: 90, script: [] };
  const phase = t % period;
  const state = { bubble: null, beacon: null, roof: false, dimFloors: [] };
  for (const e of script) {
    if (phase < e.t0 || phase >= e.t1) continue;
    if (e.kind === 'bubble') state.bubble = bubbleAt(t, doc, e, actorsAt(t, doc));
    if (e.kind === 'beacon') {
      state.beacon = { floor: e.floor, frame: Math.floor((phase - e.t0) * 8) % 8 };
      state.dimFloors.push(e.floor);
    }
    if (e.kind === 'roof') state.roof = true;
  }
  return state;
}

export function drawBubble(set, { symbols, x, y, tail, basis }) {
  const w = widthOf(symbols);
  for (let dy = 0; dy < 22; dy++) for (let dx = 0; dx < w; dx++) {
    const vertical = Math.min(dx, w - 1 - dx);
    const horizontal = Math.min(dy, 21 - dy);
    if (vertical + horizontal < 2) continue;
    const edge = Math.min(vertical, horizontal) === 0 || vertical + horizontal === 2;
    const solid = basis !== 'bystander' || (horizontal === 0 ? dx : dy) % 4 < 2;
    set(x + dx, y + dy, edge && solid ? ROLE.ink : ROLE.bubble);
  }
  for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4 - dy; dx++) {
    const sign = tail.x - x < w / 2 ? 1 : -1;
    set(tail.x + dx * sign, tail.y - 3 + dy, dx === 0 || dx === 3 - dy ? ROLE.ink : ROLE.bubble);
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
