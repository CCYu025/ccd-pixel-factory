// ?d4 模式的啟動：960×540 合成器、固定步長時鐘、自動適配視窗、測試掛鉤。
// 自動適配（ADR 0003 第 2 條）：視窗剛好是整數倍時直接整數倍加 pixelated；否則先用整數倍放大到不小於視窗的尺寸，再由瀏覽器平滑縮小到剛好填滿。
// 標題留在畫布外（在畫布上方一行），本期不做手機專屬版面。
import { createEngine, parseMode } from '../engine.js';
import { RGB } from '../palette-d4.js';
import { W, H } from '../art/bg-plate.js';
import { createD4World } from './state.js';
import { eventDoc } from './e21.js';
import { createCompositor } from './compose.js';
import { cameraAt, cameraFrame } from './camera.js';

async function loadJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`載入失敗：${url}`);
  return res.json();
}

/** 算出顯示尺寸與路徑。純函式，verify 也用同一份邏輯對照。 */
export function fitPlan(availW, availH) {
  const wide = availW * H >= availH * W; // 可用空間比 16:9 更寬：以高度為準
  const dh = wide ? availH : Math.max(1, Math.round((availW * H) / W));
  const dw = wide ? Math.max(1, Math.round((availH * W) / H)) : availW;
  const k = Math.max(1, Math.round(dw / W));
  const integer = Math.abs(dw - W * k) <= 1 && Math.abs(dh - H * k) <= 1;
  if (integer) return { dw: W * k, dh: H * k, k, integer: true };
  return { dw, dh, k: Math.max(1, Math.ceil(dw / W)), integer: false };
}

export async function bootD4() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mode = parseMode(location.search, reduced);
  const [numbers, base] = await Promise.all([loadJson('data/numbers.json'), loadJson('data/d4-world.json')]);
  const params = new URLSearchParams(location.search);
  const statesDemo = params.get('states') === 'demo';
  const fxDemo = !statesDemo && params.get('fx') === 'demo';
  const doc = statesDemo || fxDemo ? base : eventDoc(base, await loadJson('data/d4-e21.json'));
  if (fxDemo) doc.effects = await loadJson('data/d4-fx-demo.json');
  const world = createD4World({ doc, numbers });
  const comp = createCompositor({ doc, world });

  document.body.classList.add('d4');
  document.body.classList.toggle('kiosk', mode.kiosk);
  document.body.classList.toggle('static', mode.static);
  const canvas = document.getElementById('c');
  canvas.width = W; canvas.height = H;
  canvas.setAttribute('aria-label', '四層剖面工廠的像素動畫背景');
  const stage = document.getElementById('stage');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const view = document.createElement('canvas');
  view.id = 'v'; view.setAttribute('aria-hidden', 'true');
  stage.appendChild(view);
  const vctx = view.getContext('2d');
  document.getElementById('title').textContent = doc.sr.title;
  document.getElementById('desc').textContent = doc.sr.description;

  // 調色盤索引 → RGBA（小端：ABGR）
  const lut = new Uint32Array(RGB.length);
  RGB.forEach((c, i) => { lut[i] = (255 << 24) | (c[2] << 16) | (c[1] << 8) | c[0]; });
  const img = ctx.createImageData(W, H);
  const img32 = new Uint32Array(img.data.buffer);
  const output = new Uint8Array(W * H);
  const live = document.getElementById('live');
  let last = null;
  let plan = { k: 1, integer: true, dw: W, dh: H };

  const draw = (t, withView, layers, worldView = false) => {
    const f = comp.render(t, layers);
    if (withView) {
      const sentence = f.info.beat?.sr ?? '';
      if (live.textContent !== sentence) live.textContent = sentence;
    }
    const idx = worldView ? f.indices : cameraFrame(f.indices, cameraAt(doc.e21, f.info.beat), output);
    last = { indices: idx, worldIndices: f.indices, info: f.info };
    // 畫布每列寬度可被 4 整除，依四個像素一組轉換索引。
    for (let p = 0; p < idx.length; p += 4) {
      img32[p] = lut[idx[p]];
      img32[p + 1] = lut[idx[p + 1]];
      img32[p + 2] = lut[idx[p + 2]];
      img32[p + 3] = lut[idx[p + 3]];
    }
    ctx.putImageData(img, 0, 0);
    if (withView && !plan.integer) {
      vctx.imageSmoothingEnabled = false;
      vctx.drawImage(canvas, 0, 0, view.width, view.height);
    }
  };

  function fit() {
    const titleH = document.getElementById('title').offsetHeight;
    plan = fitPlan(Math.max(1, innerWidth), Math.max(1, innerHeight - titleH));
    stage.style.width = `${plan.dw}px`;
    stage.style.height = `${plan.dh}px`;
    document.body.classList.toggle('smooth', !plan.integer);
    if (!plan.integer) { view.width = W * plan.k; view.height = H * plan.k; }
    if (last) draw(last.info.t, true);
  }
  addEventListener('resize', fit);
  fit();

  const engine = createEngine({ render: (t) => draw(t, true), mode });
  engine.start();

  window.__pf = {
    ready: true,
    d4: true,
    mode,
    engine,
    world,
    doc,
    comp,
    renderAt: (t, layers) => draw(t, false, layers), // 測試用：不量化到 12fps 步長，只畫 960×540 主畫布
    renderWorldAt: (t) => draw(t, false, undefined, true),
    frame: () => last,
    seek: (t) => engine.seek(t),
    plan: () => ({ ...plan }),
    view: () => ({ canvas: canvas.getBoundingClientRect().toJSON(), view: view.getBoundingClientRect().toJSON(), stage: stage.getBoundingClientRect().toJSON(), smooth: !plan.integer, k: plan.k, ir: getComputedStyle(plan.integer ? canvas : view).imageRendering }),
    indices: () => Array.from(last.indices),
  };
}
