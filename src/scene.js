// 場景繪製：四層剖面工廠。靜態部分只畫一次（牆面層、機台層），每格只重畫會動的東西。
// 畫面上沒有任何文字；所有數字都由呼叫者（world.js）給定，這裡只負責畫。
import { createPen, seg7, seg7s, SYM, SM, SIGN_SYM } from './pixel.js';
import {
  W, H, FL, CAR_Y, FLOOR_COL, LIT, BEACON_X, BEACON_Y, ROOF_BEACON, SPEED_AT,
} from './geometry.js';

const BEACON_RED_DARK = 15; // 暗紅：沿用調色盤第 15 色位，不動色位
const SPIN_BRIGHT = [[], [1, 2], [1, 2, 3], [1, 2, 3, 4, 5], [3, 4, 5], [4, 5], [], []];
const SWEEP_OFF = [null, -14, -7, 0, 7, 14, null, null];
export const BEACON_FRAMES = SPIN_BRIGHT.length;

function layer() {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  return c;
}

function floorSign(P, i, X, Y) {
  const c = FLOOR_COL[i];
  P.r(X, Y, 22, 22, 0); P.box(X, Y, 22, 22, c); P.r(X + 1, Y + 1, 20, 20, 1);
  SYM[SIGN_SYM[i]].forEach((row, j) => {
    for (let k = 0; k < 8; k += 1) { const ch = row[k]; if (ch !== '.') P.r(X + 3 + k * 2, Y + 3 + j * 2, 2, 2, SM[ch]); }
  });
}

// ---------- 牆面層：天空、牆、地板、土層（掃光只換這一層的像素） ----------
function drawWalls(P) {
  P.r(0, 0, W, H, 1);
  P.r(0, 0, W, 17, 0);
  for (let k = 0; k < 40; k += 1) P.p((k * 53 + 7) % W, (k * 7) % 12, k % 4 === 0 ? 6 : 3);
  P.r(0, 16, W, 3, 3); P.r(0, 18, W, 1, 4);
  P.r(40, 19, 432, 54, 2);
  for (let x = 60; x < 470; x += 32) P.r(x, 19, 1, 54, 1);
  for (let x = 72; x < 470; x += 64) { P.r(x, 24, 10, 3, 1); P.p(x + 1, 25, 22); }
  P.r(40, 73, 432, 2, 5); P.r(40, 75, 432, 1, 3);
  for (let y = 76; y < 86; y += 1) for (let x = 0; x < W; x += 1) { const v = (x * 31 + y * 17 + (x * y) % 7) % 11; P.p(x, y, v < 5 ? 9 : v < 8 ? 8 : v < 10 ? 0 : 10); }
  const under = (f, wall, line) => {
    P.r(40, f.t, 432, f.f - f.t, wall);
    for (let x = 60; x < 470; x += 32) P.r(x, f.t, 1, f.f - f.t, 1);
    for (let x = 44; x < 470; x += 3) P.p(x, f.t + 30, line);
    P.r(40, f.f, 432, 2, 4); P.r(40, f.f + 2, 432, 1, 3);
    P.r(40, f.f + 3, 432, 2, 1);
  };
  under(FL[1], 17, 18); under(FL[2], 1, 8); under(FL[3], 1, 2);
  for (let k = 0; k < 160; k += 1) { const x = (k * 97) % W; const y = 236 + (k * 13) % 30; P.p(x, y, k % 3 ? 8 : 2); }
  P.r(472, 19, 8, 215, 0);
}

// ---------- 機台層（透明底）：電梯井、招牌、機台本體 ----------
function drawProps(P) {
  P.r(6, 19, 34, 215, 0); P.r(7, 19, 1, 215, 3); P.r(38, 19, 1, 215, 3);
  P.ell(23, 9, 5, 5, 4); P.ell(23, 9, 2, 2, 1); P.r(10, 4, 26, 2, 3);
  for (let i = 0; i < 4; i += 1) P.r(40, FL[i].f - 31, 2, 31, 3);
  [23, 88, 138, 188].forEach((y, i) => floorSign(P, i, 46, y));

  // 1F 頻率控制箱、震動盤、直振、治具、氣閥
  P.r(196, 55, 16, 14, 3); P.box(196, 55, 16, 14, 0); P.ell(204, 61, 4, 4, 5); P.ell(204, 61, 2, 2, 4);
  P.r(198, 69, 2, 4, 3); P.r(208, 69, 2, 4, 3); P.line(196, 60, 192, 58, 3);
  for (let y = 40; y < 62; y += 1) { const hw = 16 - Math.floor((y - 40) * 0.25); P.r(86 - hw, y, hw * 2 + 1, 1, y < 44 ? 5 : (y % 3 ? 4 : 3)); }
  P.ell(86, 40, 16, 4, 4); P.ell(86, 40, 13, 3, 1);
  P.r(80, 62, 12, 11, 3); P.r(74, 71, 24, 2, 4);
  P.r(102, 49, 106, 2, 5); P.r(102, 51, 106, 1, 3);
  P.r(130, 53, 62, 8, 3); P.box(130, 53, 62, 8, 0); P.r(132, 55, 58, 1, 4);
  P.r(134, 61, 3, 12, 3); P.r(185, 61, 3, 12, 3);
  P.r(148, 45, 26, 2, 6); P.r(148, 47, 2, 2, 4); P.r(172, 47, 2, 2, 4);
  P.r(112, 56, 10, 8, 22); P.box(112, 56, 10, 8, 0); P.r(115, 53, 3, 3, 6); P.r(116, 51, 1, 2, 5);
  P.r(122, 59, 8, 1, 5);
  // 玻璃轉盤與光柱
  P.dither(232, 60, 13, 28, 19);
  P.r(237, 40, 3, 6, 4); P.r(230, 38, 18, 3, 3);
  P.ell(238, 52, 30, 7, 22); P.ell(238, 52, 28, 6, 21); P.ell(238, 51, 20, 3, 6); P.ell(238, 51, 18, 2, 21);
  P.r(234, 59, 9, 2, 4); P.r(236, 61, 5, 12, 3);
  // 滑槽、NG 箱（紅）、OK 箱（綠）
  P.line(266, 54, 290, 60, 4); P.line(266, 52, 320, 60, 4);
  P.r(282, 60, 20, 13, 15); P.r(282, 60, 20, 2, 16); P.box(282, 60, 20, 13, 0);
  P.spr(['r...r', '.r.r.', '..r..', '.r.r.', 'r...r'].map((s) => s.replace(/r/g, 'w')), SM, 290, 65);
  P.r(312, 60, 20, 13, 18); P.r(312, 60, 20, 2, 19); P.box(312, 60, 20, 13, 0);
  P.spr(['....w', '...w.', 'w.w..', '.w...'], SM, 320, 66);
  for (let i = 0; i < 1; i += 1) { const px = 284 + (i * 4) % 16; const py = 58; P.r(px, py, 3, 2, 10); P.p(px, py + 1, 9); }
  for (let i = 0; i < 8; i += 1) { const px = 314 + (i * 4) % 16; const py = 58 - Math.floor(i / 4) * 2; P.r(px, py, 3, 2, 7); P.p(px, py + 1, 5); }
  for (let x = 200; x < 470; x += 48) P.r(x, 19, 8, 2, 4);

  // B1 成像：相機架、通道燈面板、監視螢幕
  P.r(212, 88, 52, 2, 4);
  [220, 234, 248].forEach((x) => { P.r(x, 90, 8, 9, 3); P.box(x, 90, 8, 9, 0); P.r(x + 2, 88, 4, 2, 21); });
  P.r(228, 99, 22, 3, 3); P.r(238, 102, 2, 29, 3);
  P.r(80, 98, 58, 22, 0); P.box(80, 98, 58, 22, 3);
  P.r(104, 120, 2, 11, 3);
  P.r(300, 96, 46, 26, 3); P.box(300, 96, 46, 26, 0); P.r(303, 99, 40, 20, 17);
  P.r(318, 105, 10, 7, 19); P.box(318, 105, 10, 7, 20); P.r(320, 107, 6, 3, 18);
  P.r(320, 122, 6, 9, 3);

  // B2 訓練資料：桌、筆電、椅、資料櫃、托盤
  P.r(170, 168, 60, 2, 10); P.r(172, 170, 2, 11, 9); P.r(226, 170, 2, 11, 9);
  P.r(194, 152, 22, 15, 3); P.box(194, 152, 22, 15, 0); P.r(196, 154, 18, 11, 1);
  P.r(201, 157, 6, 4, 6);
  P.r(203, 167, 4, 1, 3);
  P.r(176, 170, 10, 2, 4); P.r(176, 172, 2, 9, 3);
  P.r(300, 156, 36, 25, 8); P.box(300, 156, 36, 25, 0);
  for (let k = 0; k < 4; k += 1) { P.r(302, 158 + k * 6, 32, 5, k === 0 ? 23 : 2); P.r(316, 160 + k * 6, 4, 1, 23); }
  P.r(306, 153, 10, 3, 7);
  P.r(246, 176, 18, 5, 4); P.box(246, 176, 18, 5, 0);

  // B3 AI 模型：機櫃、訓練螢幕（曲線無數字）
  [130, 150, 170].forEach((x) => {
    P.r(x, 196, 16, 35, 3); P.box(x, 196, 16, 35, 0);
    for (let k = 0; k < 5; k += 1) P.r(x + 2, 199 + k * 6, 12, 4, 2);
  });
  P.r(210, 196, 70, 26, 3); P.box(210, 196, 70, 26, 0); P.r(213, 199, 64, 20, 1);
  for (let k = 0; k < 40; k += 1) P.p(217 + k, 202 + Math.round(10 * Math.exp(-k / 12)), 19);
  P.r(242, 222, 6, 9, 3);
}

// ---------- 警示燈（7×5） ----------
function drawBeacon(P, X, Y, state, frame) {
  P.r(X, Y + 4, 7, 1, 3);
  for (let row = 0; row < 4; row += 1) {
    for (let c = 1; c <= 5; c += 1) {
      if (row === 0 && (c === 1 || c === 5)) continue;
      let col;
      if (state === 'off') col = 4;
      else if (state === 'green') col = 19;
      else if (state === 'steady') col = BEACON_RED_DARK;
      else col = SPIN_BRIGHT[frame].includes(c) ? 16 : BEACON_RED_DARK;
      P.p(X + c, Y + row, col);
    }
  }
  if (state === 'off') P.p(X + 2, Y + 1, 6);
  if (state === 'green') P.p(X + 2, Y + 1, 20);
  if (state === 'steady') P.p(X + 2, Y + 1, 16);
  if (state === 'spin' && frame === 3) P.p(X + 3, Y + 1, 7);
}
// 掃光：只在旋轉的 5 幀出現；扇形內按 2×2 有序抖動把牆面像素換成暗紅（只畫在牆面層，機台與人物蓋在上面）
function drawSweep(P, f, frame) {
  const off = SWEEP_OFF[frame];
  if (off === null) return;
  const top = BEACON_Y[f] + 5; const bot = FL[f].f - 1; const h = bot - top;
  for (let y = top; y <= bot; y += 1) {
    const k = (y - top) / h; const hw = Math.round(2 + k * 16); const cx = Math.round(BEACON_X + 3 + off * k * 1.4);
    for (let x = cx - hw; x <= cx + hw; x += 1) if ((x & 1) === 0 && (y & 1) === 0 && x > 42 && x < 470) P.p(x, y, BEACON_RED_DARK);
  }
}

export function createScene() {
  const wallC = layer(); const propsC = layer(); const sceneC = layer(); const dimC = layer();
  const ctx = sceneC.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;
  drawWalls(createPen(wallC.getContext('2d')));
  drawProps(createPen(propsC.getContext('2d')));
  { // 聚光燈用的棋盤點陣（一次建好，之後只用 drawImage 蓋區塊）
    const g = dimC.getContext('2d'); const Pd = createPen(g);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if ((x + y) % 2 === 0) Pd.p(x, y, 0);
  }
  const P = createPen(ctx);

  function drawCar(car) {
    const cy = car.y;
    P.r(23, 12, 1, cy - 12, 5);
    P.r(10, cy, 26, 30, 4); P.box(10, cy, 26, 30, 0);
    if (car.open > 0) {
      P.r(12, cy + 2, 22, 27, 9); P.r(12, cy + 2, 22, 2, 14); P.dither(12, cy + 4, 22, 25, 10);
    }
    if (car.open === 1) { P.r(12, cy + 2, 6, 27, 5); P.r(28, cy + 2, 6, 27, 4); }
    if (car.open === 0) { P.r(12, cy + 2, 11, 27, 5); P.r(23, cy + 2, 11, 27, 4); P.r(23, cy + 2, 1, 27, 0); }
  }

  /** 畫出「背景＋機台＋會動的東西」（不含人物與泡泡）。S 由 world.js 給定。 */
  function paintBase(S) {
    const t = S.t;
    ctx.drawImage(wallC, 0, 0);
    S.beacons.forEach((b) => { if (b.f !== 'roof' && b.state === 'spin') drawSweep(P, b.f, S.beaconFrame); });
    ctx.drawImage(propsC, 0, 0);
    drawCar(S.car);
    const { blink } = S;
    // 頻率控制箱旋鈕、治具、氣閥、接口的強調框（2 Hz 閃黃）
    if (S.hi === 'freq' && blink) P.box(196, 55, 16, 14, 14);
    { const ang = -2.4 + S.freq * 2.6; P.line(204, 61, Math.round(204 + Math.cos(ang) * 4), Math.round(61 + Math.sin(ang) * 4), 14); }
    if (S.hi === 'jig' && blink) P.r(148, 45, 26, 2, 14);
    if (S.hi === 'valve' && blink) P.box(112, 56, 10, 8, 14);
    if (S.selfJig) { P.r(103, 45, 7, 4, 11); P.p(104, 45, 6); P.p(106, 46, 6); P.p(108, 47, 6); }
    if (S.hi === 'socket' && blink) P.box(102, 44, 9, 6, 14);
    // 速度（日誌錨點＝空心；雙線框；灰點過場連外框都改灰點）
    P.r(140, 22, 44, 21, 0);
    if (S.speed.style === 'dots') P.dbox(140, 22, 44, 21, 4); else { P.box(140, 22, 44, 21, 5); P.box(142, 24, 40, 17, 3); }
    seg7(P, S.speed.text, SPEED_AT.x, SPEED_AT.y, S.speed.dim ? 'dim' : S.speed.style);
    // 震動盤上的螺旋零件、轉盤的反光與零件
    for (let k = 0; k < 10; k += 1) P.p(76 + ((k * 7 + Math.floor(t * 6)) % 20), 39 + (k % 3), 6);
    for (let k = 0; k < 2; k += 1) { const a = t * 3 + k * Math.PI; P.r(Math.round(238 + Math.cos(a) * 26), Math.round(52 + Math.sin(a) * 6), 2, 1, 7); }
    for (let i = 0; i < S.turnParts; i += 1) {
      const a = t * 1.3 + i * ((Math.PI * 2) / Math.max(S.turnParts, 1));
      const px = Math.round(238 + Math.cos(a) * 24); const py = Math.round(52 + Math.sin(a) * 5);
      P.r(px, py, 3, 2, 7); P.p(px, py + 1, 5);
    }
    // 示意計數（灰＋虛線框）
    [[S.ng, 283], [S.ok, 309]].forEach(([v, X]) => { P.r(X - 2, 26, 22, 13, 0); P.dbox(X - 2, 26, 22, 13, 4); seg7s(P, v, X, 28, 5); });
    // 直振上的零件流
    const spacing = S.flow === 'dense' ? 7 : 19;
    const speed = S.flow === 'dense' ? 26 : 9;
    for (let i = 0; i < 20; i += 1) {
      if (i * spacing > 102) break;
      if (S.flow === 'sparse' && i % 3 === 2) continue;
      const x = 104 + Math.floor((t * speed + i * spacing) % 102);
      P.r(x, 47, 3, 2, 7); P.p(x, 48, 5);
    }
    // B1 通道燈（全綠，一格心跳）
    for (let i = 0; i < 12; i += 1) {
      const lx = 84 + (i % 6) * 9; const ly = 102 + Math.floor(i / 6) * 9;
      const c = i === S.lampBeat ? 19 : 20;
      P.r(lx, ly, 5, 5, c === 20 ? 19 : 2); P.r(lx + 1, ly + 1, 3, 3, c);
    }
    // B2 標注框（筆電螢幕上的框選，慢閃）
    P.box(199, 155, 10, 8, S.labelBox ? 14 : 1);
    // B3 機櫃 LED
    [130, 150, 170].forEach((x, i) => {
      for (let k = 0; k < 5; k += 1) P.p(x + 3 + ((k + i + Math.floor(t * 5)) % 9), 200 + k * 6, (k + i) % 2 ? 20 : 22);
    });
    // 警示燈
    const state = {};
    S.beacons.forEach((b) => { state[b.f] = b.state; });
    [0, 1, 2, 3].forEach((f) => drawBeacon(P, BEACON_X, BEACON_Y[f], state[f] || 'off', S.beaconFrame));
    drawBeacon(P, ROOF_BEACON.x, ROOF_BEACON.y, state.roof || 'off', S.beaconFrame);
  }

  /** 聚光燈：把沒有被點名的樓層蓋上棋盤點陣。 */
  function dimExcept(lit) {
    LIT.forEach((b, i) => { if (!lit.includes(i)) ctx.drawImage(dimC, b[0], b[1], b[2], b[3], b[0], b[1], b[2], b[3]); });
  }

  return { canvas: sceneC, ctx, pen: P, paintBase, dimExcept };
}
