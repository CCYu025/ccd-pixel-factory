import { RGB } from '../../src/palette-d4.js';
import { drawBubble, sweepPixels } from '../../src/d4/effects.js';

const linear = (c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const values = RGB.map((rgb) => rgb.map((c) => linear(c / 255)));
const blockOf = (x, y) => Math.floor(y / 10) * 96 + Math.floor(x / 10);

export function measureFxFlicker({ timeAt, render, floorNeon, locations }) {
  let previous = new Map();
  const history = new Map();
  const peak = [0, 0, 0];
  const peaksAt = [null, null, null];
  function observe(block, channel, step, i) {
    if (!step) return;
    const k = block * 3 + channel;
    const work = history.get(k) ?? { dir: 0, hits: [] };
    if (channel === 2 || work.dir && work.dir !== step) {
      work.hits.push(i);
      work.dir = 0;
    } else {
      work.dir = step;
    }
    while (work.hits.length && work.hits[0] <= i - 60) work.hits.shift();
    if (work.hits.length > peak[channel]) {
      peak[channel] = work.hits.length;
      peaksAt[channel] = { time: i / 60, block };
    }
    history.set(k, work);
  }

  function addRect(set, { x, y, w, h }) {
    for (let by = Math.floor(y / 10); by <= Math.floor((y + h - 1) / 10); by++) {
      for (let bx = Math.floor(x / 10); bx <= Math.floor((x + w - 1) / 10); bx++) set.add(by * 96 + bx);
    }
  }

  let prior = new Set();
  for (let i = -1; i <= 180 * 60; i++) {
    const t = i < 0 ? 180 - 1 / 60 : i / 60;
    const fx = timeAt(t);
    const active = new Set();
    if (fx.bubble) drawBubble((x, y) => active.add(blockOf(x, y)), fx.bubble);
    if (fx.beacon) {
      for (const p of sweepPixels(fx.beacon)) active.add(blockOf(p % 960, Math.floor(p / 960)));
      addRect(active, locations[fx.beacon.floor]);
      const n = floorNeon[fx.beacon.floor];
      addRect(active, { x: n.x0, y: n.y0, w: n.x1 - n.x0, h: n.y1 - n.y0 });
    }
    if (fx.roof) addRect(active, locations.roof);
    const union = new Set([...active, ...prior]);
    if (!union.size) { previous.clear(); prior = active; continue; }
    const next = render(t).indices;
    const last = i <= 0 ? next : null;
    const missing = !last && [...union].some((block) => !previous.has(block));
    const lastFrame = missing ? render((i - 1) / 60).indices : last;

    function sample(indices, block) {
      const x = block % 96 * 10, y = Math.floor(block / 96) * 10;
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < 10; dy++) for (let dx = 0; dx < 10; dx++) {
        const c = values[indices[(y + dy) * 960 + x + dx]];
        r += c[0]; g += c[1]; b += c[2];
      }
      return [(.2126 * r + .7152 * g + .0722 * b) / 100, Math.max(0, r - g - b) * 3.2,
        r >= .8 * (r + g + b) && r > 0];
    }

    const measured = new Map();
    for (const block of union) {
      const now = sample(next, block);
      const then = previous.get(block) ?? sample(lastFrame, block);
      const luminance = now[0] - then[0];
      const red = now[1] - then[1];
      observe(block, 0, Math.abs(luminance) >= .1 && Math.min(now[0], then[0]) < .8 ? Math.sign(luminance) : 0, i);
      const redStep = Math.abs(red) > 20 && (now[2] || then[2]) ? Math.sign(red) : 0;
      observe(block, 1, redStep, i);
      observe(block, 2, redStep, i);
      measured.set(block, now);
    }
    previous = measured;
    prior = active;
  }
  return { peak, peaksAt };
}
