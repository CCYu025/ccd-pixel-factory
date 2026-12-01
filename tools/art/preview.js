// 預覽頁腳本：把 src/art 的背景資料畫到 960×540 畫布，整數倍放大顯示；可切換各層照明、顯示遮罩與 layout 外框。
// 開發工具，不對外發出任何請求（原圖只讀本機相對路徑，找不到就靜默略過）。
import { PALETTE, RGB } from '../../src/palette-d4.js';
import { H, W, getIndices } from '../../src/art/bg-plate.js';
import { FLOORS, ZONES, applyLighting, getMask, zonesOfFloor } from '../../src/art/bg-light.js';
import { LAYOUT } from '../../src/art/bg-layout.js';

const FLOOR_LABEL = { '1F': '1F', B1: 'B1', B2: 'B2', B3: 'B3', elevator: '電梯', roof: '屋頂' };
const STATES = ['on', 'dim', 'off'];
const STATE_LABEL = { on: '亮', dim: '暗', off: '關' };

const base = getIndices();
const mask = getMask();
const state = {}; // zone id -> 'on' | 'dim' | 'off'
const view = { zoom: 1, tint: false, outline: false };

const bg = document.getElementById('bg');
const ov = document.getElementById('ov');
const g = bg.getContext('2d');
const controls = document.getElementById('controls');

const zoneColor = (id) => `hsl(${Math.round((id * 137.5) % 360)} 90% 60%)`;
const zoneRgb = (id) => {
  const c = document.createElement('canvas'); c.width = c.height = 1;
  const x = c.getContext('2d'); x.fillStyle = zoneColor(id); x.fillRect(0, 0, 1, 1);
  return x.getImageData(0, 0, 1, 1).data;
};
const ZRGB = ZONES.map((z) => zoneRgb(z.id));

function renderBg() {
  const idx = applyLighting(base, state);
  const img = g.createImageData(W, H);
  for (let p = 0; p < W * H; p += 1) {
    const c = RGB[idx[p]];
    img.data[p * 4] = c[0]; img.data[p * 4 + 1] = c[1]; img.data[p * 4 + 2] = c[2]; img.data[p * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}

let tintCanvas = null;
function tintLayer() {
  if (tintCanvas) return tintCanvas;
  tintCanvas = document.createElement('canvas'); tintCanvas.width = W; tintCanvas.height = H;
  const t = tintCanvas.getContext('2d');
  const img = t.createImageData(W, H);
  for (let p = 0; p < W * H; p += 1) {
    const z = mask[p];
    if (!z) continue;
    const c = ZRGB[z - 1];
    img.data[p * 4] = c[0]; img.data[p * 4 + 1] = c[1]; img.data[p * 4 + 2] = c[2]; img.data[p * 4 + 3] = 150;
  }
  t.putImageData(img, 0, 0);
  return tintCanvas;
}

function drawOutlines(o, k) {
  const rect = (r, color) => { o.strokeStyle = color; o.strokeRect(r.x0 * k + 0.5, r.y0 * k + 0.5, (r.x1 - r.x0) * k - 1, (r.y1 - r.y0) * k - 1); };
  const poly = (pts, color) => { o.strokeStyle = color; o.beginPath(); pts.forEach(([x, y], i) => (i ? o.lineTo(x * k, y * k) : o.moveTo(x * k, y * k))); o.closePath(); o.stroke(); };
  const ell = (e, color) => { o.strokeStyle = color; o.beginPath(); o.ellipse(e.cx * k, e.cy * k, e.rx * k, e.ry * k, 0, 0, Math.PI * 2); o.stroke(); };
  o.lineWidth = 1;
  for (const [name, f] of Object.entries(LAYOUT.floors)) rect({ x0: 0, x1: LAYOUT.w, y0: f.y0, y1: f.y1 }, name === 'ground' ? '#888' : '#ffffff55');
  rect({ x0: LAYOUT.interior.x0, x1: LAYOUT.interior.x1, y0: LAYOUT.floors['1F'].y0, y1: LAYOUT.floors.B3.y1 }, '#ffffff33');
  for (const n of Object.values(LAYOUT.neon)) rect(n, '#ffff00');
  rect(LAYOUT.shaft, '#00ffff'); rect(LAYOUT.shaft.glass, '#00ffff88'); LAYOUT.shaft.tubes.forEach((t) => rect(t, '#00ffffaa'));
  ell(LAYOUT.turntable, '#00ff00'); rect(LAYOUT.turntable.hub, '#00ff00');
  rect(LAYOUT.feeder, '#ff8800'); rect(LAYOUT.chute, '#ff8800'); rect(LAYOUT.conveyor, '#ff8800'); rect(LAYOUT.arm, '#ff880088');
  rect(LAYOUT.binOk, '#66ff66'); rect(LAYOUT.binNg, '#ff6666');
  LAYOUT.cameras.forEach((c) => { ell(c.ring, '#ff00ff'); poly(c.cone, '#ff00ff'); });
  LAYOUT.screens.forEach((s) => { rect(s.frame, '#66ffff'); rect(s.glass, '#66ffff66'); });
  rect(LAYOUT.b1Desk, '#aaffaa'); rect(LAYOUT.b1Lamp.head, '#aaffaa'); poly(LAYOUT.b1Lamp.cone, '#aaffaa');
  rect(LAYOUT.b2Screen.frame, '#ffaaff'); LAYOUT.b2Benches.forEach((b) => rect(b, '#ffaaff'));
  LAYOUT.racks.forEach((r) => rect(r, '#88aaff'));
  rect({ x0: LAYOUT.robotStand.x0, x1: LAYOUT.robotStand.x1, y0: LAYOUT.robotStand.feetY - 40, y1: LAYOUT.robotStand.feetY }, '#ffffff');
  rect(LAYOUT.roofHut, '#ffdd00'); rect({ x0: LAYOUT.roofLamp.x, y0: LAYOUT.roofLamp.y, x1: LAYOUT.roofLamp.x + LAYOUT.roofLamp.w, y1: LAYOUT.roofLamp.y + LAYOUT.roofLamp.h }, '#ff0000');
  LAYOUT.streetLamps.forEach((s) => { rect(s.head, '#ffdd00'); poly(s.cone, '#ffdd00'); });
  rect(LAYOUT.skyline, '#ffdd0088');
  for (const [f, y] of Object.entries(LAYOUT.floorLine)) { o.strokeStyle = '#ffffff66'; o.beginPath(); o.moveTo(LAYOUT.interior.x0 * k, y * k + 0.5); o.lineTo(LAYOUT.interior.x1 * k, y * k + 0.5); o.stroke(); }
}

function applyView() {
  const k = view.zoom;
  bg.style.width = `${W * k}px`; bg.style.height = `${H * k}px`;
  ov.width = W * k; ov.height = H * k; ov.style.width = `${W * k}px`; ov.style.height = `${H * k}px`;
  const o = ov.getContext('2d');
  o.clearRect(0, 0, ov.width, ov.height);
  o.imageSmoothingEnabled = false;
  if (view.tint) o.drawImage(tintLayer(), 0, 0, W * k, H * k);
  if (view.outline) drawOutlines(o, k);
  const ref = document.getElementById('ref');
  if (ref) ref.style.width = `${W * k}px`; // 原圖缺席（例如 CI）時沒有這個元素也不出錯
}

function refresh() {
  renderBg();
  applyView();
  for (const f of FLOORS) {
    const ids = zonesOfFloor(f);
    const set = new Set(ids.map((id) => state[id] || 'on'));
    for (const s of STATES) {
      const el = document.getElementById(`r-${f}-${s}`);
      if (el) el.checked = set.size === 1 && set.has(s);
    }
  }
}

function setFloor(f, s) { for (const id of zonesOfFloor(f)) state[id] = s; refresh(); }
const idOf = (key) => ZONES.find((z) => z.key === key).id;

function buildControls() {
  for (const f of FLOORS) {
    const d = document.createElement('div'); d.className = 'grp';
    d.innerHTML = `<b>${FLOOR_LABEL[f]}</b>`;
    for (const s of STATES) {
      const l = document.createElement('label');
      const i = document.createElement('input'); i.type = 'radio'; i.name = `f-${f}`; i.id = `r-${f}-${s}`; i.checked = s === 'on';
      i.addEventListener('change', () => setFloor(f, s));
      l.append(i, document.createTextNode(STATE_LABEL[s]));
      d.append(l);
    }
    controls.append(d);
  }
  const mkBtn = (text, fn) => { const b = document.createElement('button'); b.textContent = text; b.addEventListener('click', fn); controls.append(b); return b; };
  mkBtn('全部亮', () => { for (const z of ZONES) state[z.id] = 'on'; refresh(); });
  mkBtn('1F 停機：光錐 off、1F 燈條 dim', () => {
    for (const z of ZONES) if (z.floor === '1F') state[z.id] = z.kind === 'cone' ? 'off' : z.kind === 'neon' ? 'dim' : 'on';
    refresh();
  });
  mkBtn('B1 螢幕光 off', () => { state[idOf('B1-screen')] = 'off'; refresh(); });
  const mkCheck = (text, key) => {
    const l = document.createElement('label'); l.className = 'grp';
    const c = document.createElement('input'); c.type = 'checkbox'; c.id = `c-${key}`;
    c.addEventListener('change', () => { view[key] = c.checked; applyView(); });
    l.append(c, document.createTextNode(text)); controls.append(l);
  };
  mkCheck('顯示遮罩著色', 'tint');
  mkCheck('顯示 layout 外框', 'outline');
  const zl = document.createElement('label'); zl.className = 'grp'; zl.append(document.createTextNode('放大 '));
  const sel = document.createElement('select'); sel.id = 'zoom';
  for (const z of [1, 2, 3]) { const o = document.createElement('option'); o.value = String(z); o.textContent = `×${z}`; sel.append(o); }
  sel.addEventListener('change', () => { view.zoom = Number(sel.value); applyView(); });
  zl.append(sel); controls.append(zl);
  const legend = document.getElementById('legend');
  for (const z of ZONES) {
    const s = document.createElement('span');
    s.innerHTML = `<i style="background:${zoneColor(z.id)}"></i>${z.id} ${z.name}`;
    legend.append(s);
  }
}

// 本機有主視覺原圖才並排顯示；載入失敗就靜默略過
function loadRef() {
  const img = document.getElementById('ref');
  img.addEventListener('load', () => { document.getElementById('refbox').hidden = false; img.style.display = 'block'; img.hidden = false; applyView(); });
  img.addEventListener('error', () => { document.getElementById('refbox').hidden = true; img.hidden = true; });
  img.src = '../../art/raw/d4/D4-b.png';
}

buildControls();
refresh();
loadRef();

// 測試掛鉤（verify 用）：不改變畫面
window.__pf = {
  ready: true,
  palette: PALETTE,
  w: W,
  h: H,
  canvas: bg,
  setState(next) { for (const k of Object.keys(state)) delete state[k]; Object.assign(state, next); refresh(); },
  readPixels() { return g.getImageData(0, 0, W, H).data; },
};
