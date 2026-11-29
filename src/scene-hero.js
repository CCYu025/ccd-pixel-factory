// 英雄場景：四層剖面工廠（1F 送料 → B1 成像 → B2 資料 → B3 模型）。
// Canvas 只畫圖形；所有中文走 labels 交給 DOM 疊層。所有顯示的數字都來自資料並登記在 shown。
import { createPen } from './draw.js';
import { PALETTE } from './palette.js';
import { computeScoreboard, computeMisjudge } from './stats.js';

export const W = 480;
export const H = 270;
// 構圖焦點：玻璃轉盤。主動線＝零件流過轉盤，偶爾一顆不良品沿管線掉進 B2 被重標。
export const FOCUS = { x: 238, y: 47 };

const FL = { F1: { t: 20, f: 73 }, B1: { t: 86, f: 131 }, B2: { t: 136, f: 181 }, B3: { t: 186, f: 231 } };
const CAR_Y = [44, 102, 152, 202]; // 車廂高 30，停在樓層地板上
const UNDER = { y: 80, x: 380 }; // 地下樓層（外牆蓋住的範圍）
const METER = { x: 124, y: 22 }; // 1F 計速器位置（動態繪製）
const FLOOR_BOX = [[44, 21, 436, 57], [44, 86, 436, 50], [44, 136, 436, 50], [44, 186, 436, 50]]; // 四層的範圍（聚光燈蓋點陣用）
const PLATE_Y = [23, 88, 138, 188];
const KIOSK_SCALE = 1.5; // kiosk：所有疊層文字的放大倍率（與 style.css 的 --k 由標籤帶入，單一來源）

// ---------- 精靈：偵查員（主角）16 寬 × 24 高 ----------
const SCOUT = [
  '.....oooooo.....', '....oHHHHHHo....', '...oHHHHHHHHo...', '..ohhhhhhhhhho..', '..oooooooooooo..',
  '...osssssssso...', '...osesssseso...', '...osssssssso...', '....osssssso....', '.....oooooo.....',
  '...ooJJJJJJoo...', '..oJJJJJJJJJJo..', '.oJjjjjjjjjjjJo.', '.oJjjjjjjjjjjJo.', '.osjjjjjjjjjjso.',
  '.osjjjjjjjjjjso.', '..ojjjjjjjjjjo..', '..ojjjjjjjjjjo..', '...ojjjjjjjjo...', '...ojjjoojjjo...',
  '...ojjjoojjjo...', '...ojjjoojjjo...', '..obbbboobbbbo..', '..oooooooooooo..',
];
const SCOUTP = { o: 0, H: 14, h: 13, s: 11, e: 0, J: 21, j: 22, b: 8 };
// ---------- 精靈：1F 技術員（12 寬 × 14 高） ----------
const TECH_BASE = [
  '....oooo....', '...oHHhho...', '..ohhhhhho..', '...osssso...', '...osseso...', '...osssso...', '...ooJJoo...',
  '..oJjjjjjo..', '..oJjjjjjo..', '..osjjjjso..', '...ojjjjo...',
];
const TECH_A = TECH_BASE.concat(['...ojoojo...', '..obbo.obbo.', '..oooo.oooo.']);
const TECH_B = TECH_BASE.concat(['....ojjo....', '...obbbbo...', '...oooooo...']);
const TECHP = { o: 0, H: 6, h: 5, s: 11, e: 0, J: 14, j: 13, b: 8 };
const pad = (row) => ('.' + row).padEnd(12, '.');
const ANN_A = ['..oooo....', '.orrrro...', 'orrrrrro..', 'osssrrro..', 'oesssrro..', '.osssso...', '..oTTo....', '.oTTTTTo..', 'oaaTTTTTo.', '.ooTTTTTo.', '...oppppo.', '.opppppo..', '.oo..oo...'].map(pad);
const ANN_B = ANN_A.slice();
ANN_B[8] = pad('.oaaTTTTo.');
const ANNP = { o: 0, r: 8, s: 11, e: 0, T: 21, a: 11, p: 3 };

// ---------- 零件位置（繪圖與 probe 共用） ----------
const RAIL_PARTS = 9;
export const railX = (t, i) => 118 + Math.floor((t * 26 + i * 10) % 88);
const CYCLE = 6.4;
// 待機唯一的動線（零件：震動盤 → 直振 → 玻璃轉盤 → 良品箱）所在範圍；範圍外的像素在待機時不得變動
export const MAIN_LINE = { x: 76, y: 20, w: 270, h: 56 };

export function createHeroScene({ events, numbers, mainCtx, kiosk = false, plates }) {
  const bgC = document.createElement('canvas');
  bgC.width = W;
  bgC.height = H;
  const bg = bgC.getContext('2d', { willReadFrequently: true });
  const pen = createPen(W, H, bg);
  const { r, p, dz, ell, ellD, spr, tiny, dashed, glowStatic, glowList } = pen;

  const KS = kiosk ? KIOSK_SCALE : 1;
  // 中文像素字的實際字寬不是整數 11，一律量測，不用寫死的寬度推算（D1–D30 疊字的根因）
  const mctx = document.createElement('canvas').getContext('2d');
  mctx.font = '11px "Cubic 11", sans-serif';
  const tw = (text) => Math.ceil(mctx.measureText(text).width * KS);

  const labels = [];
  const shown = [];
  const lbl = (text, x, y, c = 7, kind = 'px', group = '', role = '') => labels.push({ text, x, y, c, kind, group, role, k: KS, underY: UNDER.y, underX: UNDER.x });
  const numRegs = []; // 畫布上每個七段數字的範圍（聚光燈用）
  // 琥珀色只准畫在「實測」數字上：登記每一個實心七段字的範圍，verify 逐像素比對
  const amberRects = [];
  const segRect = (x, y, w, h = 15) => ({ x, y, w, h });
  // 畫在 Canvas 上的文字與數字範圍：DOM 疊層文字不得壓到它們（verify 的 L1-11 逐一比對）
  const inkRects = [];
  // 計分板：待機時低亮度，鉤子結束後才點亮（敘事層呼叫 setScoreboardLit）
  let sbLit = false;
  let lastT = null;
  let standby = true; // 待機：只保留一條動線（零件流過玻璃轉盤）；敘事層可關掉
  const sbRect = { x: 0, y: 0, w: 0, h: 0 };
  const sbLive = { x: 0, y: 0 };
  const cabinets = [];
  const layoutInfo = { thesisEnd: 0, legendStart: 0 };

  // ----- 數字：一律由資料取值並登記（tier、source 隨行） -----
  const record = (key, value, tier, source, suffix = '') => {
    const item = { key, value, tier, source, suffix };
    if (!shown.some((s) => s.key === key)) shown.push(item);
    return item;
  };
  const fromData = (key) => {
    const n = numbers[key];
    return record(key, n.value, n.tier, n.source, n.suffix || '');
  };
  const computed = (key, value, suffix = '') => record(key, value, 'hollow', 'manual', suffix);
  const dMax = numbers['scope.dMax'].value;
  const dMin = numbers['scope.dMin'].value;
  fromData('scope.dMax');
  fromData('scope.dMin');
  const sb = computeScoreboard(events, dMax, dMin);
  const mj = computeMisjudge(events, dMax, dMin);
  const dRange = `D${dMin}-D${dMax}`;

  // 數字繪製：solid＝實心、hollow＝描邊、mock＝灰階虛線
  // 色彩角色：實測（solid）＝實心琥珀；日誌（hollow）＝淺鋼灰描邊；示意（mock）＝灰階虛線
  const segNum = (item, x, y, small = false) => {
    const text = String(item.value) + item.suffix;
    const hh = small ? 9 : 15;
    numRegs.push({ key: item.key, x, y, w: text.length * (small ? 8 : 12) - 3, h: hh });
    if (item.tier === 'mock') {
      const w = pen.segText(text, x, y, 'hollow', 4, null);
      dashed(x - 2, y - 2, w + 1, 19, 4);
      inkRects.push({ x, y, w: w - 3, h: hh });
      return w;
    }
    if (item.tier === 'solid') {
      const w = pen.segText(text, x, y, 'solid', 12, 8, small);
      amberRects.push(segRect(x, y, w, hh));
      inkRects.push({ x, y, w: w - 3, h: hh });
      return w;
    }
    const wh = pen.segText(text, x, y, 'hollow', 6, null);
    inkRects.push({ x, y, w: wh - 3, h: hh });
    return wh;
  };
  const sample = (mode, x, y) => {
    if (mode === 'solid') { r(x, y, 9, 15, 12); r(x, y, 9, 1, 14); r(x, y, 1, 15, 14); amberRects.push(segRect(x, y, 9)); }
    else if (mode === 'hollow') { r(x, y, 9, 15, 6); r(x + 3, y + 3, 3, 9, 0); }
    else dashed(x, y, 10, 15, 4);
  };
  // 樓層名牌：kiosk 只留樓層代號（大字），名稱在桌面版
  const plate = (code, name, x, y, acc, wide = '') => {
    const text = kiosk ? code : `${code} ${name}`;
    const w = Math.max(tw(text), wide ? tw(wide) : 0) + 6;
    const h = kiosk ? 19 : 15;
    r(x, y, w, h, 0); r(x, y, 2, h, acc); r(x + 2, y + h - 1, w - 2, 1, 3);
    lbl(text, x + 5, y + (kiosk ? 1 : 2), 7, 'px', '', code === 'B3' ? 'plateB3' : '');
  };

  // ============================================================
  // 靜態底圖
  // ============================================================
  function drawBG() {
    pen.setTarget(bg);
    // 天空
    r(0, 0, W, 20, 1); dz(0, 9, W, 4, 2, 1); dz(0, 13, W, 7, 2, 2);
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let k = 0; k < 46; k += 1) { const x = Math.floor(rnd() * W); const y = Math.floor(rnd() * 11); p(x, y, rnd() < 0.25 ? 7 : 5); }
    ell(336, 6, 4, 4, 6); p(334, 4, 7); p(335, 4, 7); p(334, 5, 7); p(338, 8, 5); p(337, 7, 5);
    // 鋸齒屋頂
    for (let x0 = 44; x0 < W; x0 += 24) {
      for (let k = 0; k < 24 && x0 + k < W; k += 1) {
        const yt = 12 + Math.floor((k * 8) / 24);
        r(x0 + k, yt, 1, 20 - yt, 3); p(x0 + k, yt, 4); p(x0 + k, yt - 1, 0);
      }
      r(x0, 12, 2, 8, 22); dz(x0, 12, 2, 8, 21, 2); p(x0, 11, 0); p(x0 + 1, 11, 0);
    }
    // 外牆、電梯機房
    r(0, 20, 4, 228, 0); dz(0, 20, 4, 228, 1, 1);
    r(4, 4, 36, 16, 0); r(5, 5, 34, 14, 3); r(5, 5, 34, 1, 4); r(5, 5, 1, 14, 4); dz(6, 13, 32, 5, 2, 2);
    ell(22, 11, 5, 5, 0); ell(22, 11, 4, 4, 4); ell(22, 11, 2, 2, 5); p(22, 11, 0); p(20, 9, 6);
    tiny('LIFT', 27, 7, 5);
    lbl('CCD 剖面工廠', 48, 1, 7, 'title');

    // ===== 1F 送料 =====
    r(40, 20, W - 40, 1, 0); r(44, 21, W - 44, 1, 3);
    r(44, 22, W - 44, 52, 2);
    for (let x = 44; x < W; x += 32) r(x, 22, 1, 52, 1);
    r(44, 59, W - 44, 1, 3); dz(44, 60, W - 44, 14, 1, 2);
    for (let x = 52; x < W; x += 32) { r(x, 25, 12, 6, 0); r(x + 1, 26, 10, 4, 1); p(x + 2, 26, 22); p(x + 3, 26, 22); p(x + 2, 27, 22); dz(x + 1, 28, 10, 2, 2, 1); }
    // 頂燈光錐
    [100, 240].forEach((lx) => {
      for (let j = 25; j < 74; j += 1) { const hw = 2 + Math.floor((j - 25) * 0.42); dz(lx - hw, j, hw * 2 + 1, 1, 3, j < 45 ? 1 : 4); }
      r(lx - 5, 22, 11, 2, 0); r(lx - 4, 22, 9, 1, 4); r(lx - 3, 24, 7, 1, 14);
    });
    // 地板
    r(40, 74, W - 40, 1, 5); r(40, 75, W - 40, 2, 4); dz(40, 75, W - 40, 2, 3, 2); r(40, 77, W - 40, 1, 0);
    for (let x = 286; x < 310; x += 4) { r(x, 74, 2, 1, 14); r(x + 2, 74, 2, 1, 0); }
    // 速度看板（日誌記載＝空心）
    r(122, 21, 90, 18, 0); r(123, 22, 88, 16, 1); r(122, 21, 90, 1, 3);
    fromData('speed.before');
    fromData('speed.after');
    { const mv = numbers['speed.after']; const mw = (String(mv.value) + (mv.suffix || '')).length * 12 - 3; inkRects.push({ x: METER.x, y: METER.y, w: mw, h: 15 }); numRegs.push({ key: 'speed.after', x: METER.x, y: METER.y, w: mw, h: 15 }); }
    tiny('PCS', 192, 24, 5); tiny('/MIN', 192, 30, 5);
    // 料倉
    r(90, 24, 21, 12, 0); r(91, 25, 19, 10, 4); r(91, 25, 1, 10, 5); r(108, 25, 2, 10, 3); dz(92, 26, 15, 2, 6, 2);
    r(96, 36, 9, 2, 0); r(97, 36, 7, 1, 3); r(98, 38, 5, 3, 0); r(99, 38, 3, 2, 3);
    // 震動盤（圓柱）
    const bx = 100, by = 44, brx = 20, bry = 6;
    for (let dx = -brx; dx <= brx; dx += 1) {
      const u = dx / brx;
      const bot = 58 + Math.round(bry * Math.sqrt(Math.max(0, 1 - u * u)));
      const c = u < -0.75 ? 3 : u < -0.35 ? 4 : u < 0.05 ? 5 : u < 0.35 ? 4 : 3;
      r(bx + dx, by, 1, bot - by, c);
      if (u > -0.2 && u < 0.05) dz(bx + dx, by + 2, 1, bot - by - 4, 6, 1);
      if (u > 0.5) dz(bx + dx, by, 1, bot - by, 2, 2);
      p(bx + dx, bot, 0);
    }
    r(bx - brx - 1, by, 1, 15, 0); r(bx + brx + 1, by, 1, 15, 0);
    r(bx - brx, 52, brx * 2 + 1, 1, 2); dz(bx - brx, 53, brx * 2 + 1, 1, 3, 2);
    ell(bx, by, brx + 1, bry + 1, 0); ell(bx, by, brx, bry, 5); ell(bx, by, brx - 1, bry - 1, 4); ell(bx, by, brx - 2, bry - 2, 1);
    ell(bx, by, 14, 4, 3); ell(bx, by, 13, 3, 1); ell(bx, by, 9, 2, 3); ell(bx, by, 8, 1, 1); ell(bx, by, 4, 1, 4); p(bx - 1, by - 1, 6);
    for (let k = -14; k < -4; k += 1) p(bx + k, by - bry, 6);
    r(92, 62, 17, 11, 0); r(93, 62, 15, 11, 3); r(93, 62, 2, 11, 4); dz(104, 63, 3, 9, 2, 2);
    r(86, 70, 29, 4, 0); r(87, 70, 27, 3, 4); r(87, 70, 27, 1, 5);
    for (let k = 0; k < 5; k += 1) { p(95 + k * 3, 60 + (k & 1), 5); p(96 + k * 3, 61 - (k & 1), 5); }
    // 直振軌道
    r(118, 39, 90, 1, 0); r(118, 40, 90, 1, 6); r(118, 41, 90, 1, 5); r(118, 42, 90, 1, 3); r(118, 43, 90, 1, 0);
    r(140, 44, 44, 10, 0); r(141, 44, 42, 9, 3); r(141, 44, 42, 1, 4); r(141, 44, 1, 9, 4); dz(170, 45, 12, 8, 2, 2);
    tiny('VF', 146, 47, 5);
    [146, 176].forEach((sx) => { for (let k = 0; k < 4; k += 1) { p(sx + (k & 1), 54 + k, 5); p(sx + 1 - (k & 1), 54 + k, 4); } });
    r(136, 58, 52, 4, 0); r(137, 58, 50, 3, 4); r(137, 58, 50, 1, 5);
    r(140, 62, 4, 11, 0); r(141, 62, 2, 11, 3); r(180, 62, 4, 11, 0); r(181, 62, 2, 11, 3);
    // 玻璃轉盤：上方吊掛馬達
    r(231, 22, 15, 9, 0); r(232, 22, 13, 8, 3); r(232, 22, 13, 1, 4); r(232, 22, 1, 8, 4); tiny('M', 236, 24, 5);
    r(237, 31, 3, 14, 0); r(238, 31, 1, 14, 4);
    // 氣閥＋氣管
    r(277, 22, 1, 17, 22); p(277, 22, 21);
    r(273, 37, 9, 8, 0); r(274, 38, 7, 6, 3); r(274, 38, 7, 1, 4); r(266, 40, 8, 3, 0); r(267, 41, 7, 1, 5); p(266, 41, 6);
    // NG 箱、OK 箱
    r(288, 57, 19, 17, 0); r(289, 58, 17, 15, 15); r(289, 58, 17, 2, 16); r(289, 60, 17, 2, 0); dz(301, 62, 4, 10, 0, 2); tiny('NG', 292, 64, 7);
    r(318, 57, 23, 17, 0); r(319, 58, 21, 15, 18); r(319, 58, 21, 2, 19); r(319, 60, 21, 2, 0); dz(334, 62, 5, 10, 0, 2); tiny('OK', 324, 64, 7);
    for (let k = 0; k < 50; k += 1) { const x = 270 + k; const y = 50 + Math.floor((k * 7) / 50); p(x, y, 4); p(x, y + 1, 0); }

    // ===== 土層（剖面切口） =====
    r(0, 78, W, 8, 8);
    seed = 91;
    for (let k = 0; k < 260; k += 1) { const x = Math.floor(rnd() * W); const y = 78 + Math.floor(rnd() * 8); p(x, y, rnd() < 0.6 ? 9 : 0); }
    for (let k = 0; k < 26; k += 1) { const x = Math.floor(rnd() * W); const y = 79 + Math.floor(rnd() * 5); r(x, y, 2, 1, 10); p(x, y + 1, 9); }
    r(0, 78, W, 1, 0);
    // B1 相機看穿的玻璃窗與光井
    r(225, 74, 27, 4, 0); r(226, 74, 25, 3, 21); dz(226, 74, 25, 3, 7, 4); r(225, 78, 1, 8, 0); r(251, 78, 1, 8, 0); r(226, 78, 25, 8, 17); dz(226, 78, 25, 8, 18, 2);

    // ===== 地下樓層通用 =====
    const under = (fl, base, tint, tl, line) => {
      const { t, f } = fl;
      r(40, t, W - 40, 1, 0); r(44, t + 1, W - 44, f - t, base);
      if (tint !== null) dz(44, t + 1, W - 44, f - t, tint, tl);
      for (let x = 44; x < W; x += 32) r(x, t + 1, 1, f - t, 0);
      r(44, f - 12, W - 44, 1, line); dz(44, f - 11, W - 44, 12, 0, 1);
      r(40, f + 1, W - 40, 1, 5); r(40, f + 2, W - 40, 2, 3); dz(40, f + 2, W - 40, 2, 2, 2); r(40, f + 4, W - 40, 1, 0);
    };
    under(FL.B1, 17, null, 1, 18);
    under(FL.B2, 1, 23, 4, 23);
    under(FL.B3, 1, 2, 2, 3);
    // 岩盤
    r(0, 236, W, 12, 0);
    seed = 33;
    for (let k = 0; k < 300; k += 1) { const x = Math.floor(rnd() * W); const y = 236 + Math.floor(rnd() * 12); p(x, y, rnd() < 0.5 ? 8 : 1); }
    for (let k = 0; k < 18; k += 1) { const x = Math.floor(rnd() * W); const y = 238 + Math.floor(rnd() * 7); r(x, y, 3, 2, 3); p(x, y, 4); }

    // ===== B1 成像 =====
    glowStatic(238, 104, 46, 18, 2, [17]);
    // 監視牆（示意＝灰階虛線框）
    const cols = fromData('grid.cams.cols').value;
    const rows = fromData('grid.cams.rows').value;
    const mw = cols * 12 + 5, mh = rows * 7 + 4;
    r(60, 103, mw, mh, 0); r(61, 104, mw - 2, mh - 2, 3); r(61, 104, mw - 2, 1, 4);
    for (let j = 0; j < rows; j += 1) {
      for (let i = 0; i < cols; i += 1) {
        const x = 63 + i * 12, y = 106 + j * 7;
        r(x, y, 10, 5, 18); dz(x, y, 10, 5, 17, 2, j);
        p(x + 4, y + 1, 20); p(x + 5, y + 1, 20); p(x + 3, y + 2, 20); p(x + 6, y + 2, 20); p(x + 4, y + 3, 20); p(x + 5, y + 3, 20);
      }
    }
    dashed(58, 101, mw + 4, mh + 4, 4);
    lbl('示意', 100, 91, 5, 'px');
    r(96, 103 + mh, 5, 3, 3);
    // 傳感器
    r(147, 111, 10, 8, 0); r(148, 112, 8, 6, 3); r(148, 112, 8, 1, 4); p(156, 114, 16); p(156, 115, 16); tiny('S', 150, 113, 5);
    // 相機架
    r(207, 107, 66, 5, 0); r(208, 108, 64, 3, 4); r(208, 108, 64, 1, 5);
    r(210, 112, 4, 19, 0); r(211, 112, 2, 19, 3); r(266, 112, 4, 19, 0); r(267, 112, 2, 19, 3);
    [222, 238, 254].forEach((cx) => {
      r(cx - 5, 97, 11, 11, 0); r(cx - 4, 98, 9, 9, 3); r(cx - 4, 98, 1, 9, 4); r(cx - 4, 98, 9, 1, 4);
      r(cx - 3, 93, 7, 5, 0); r(cx - 2, 93, 5, 4, 2); r(cx - 2, 93, 5, 1, 21); p(cx - 1, 93, 7);
      tiny('C', cx - 1, 101, 5);
    });
    // 誤判良品導管（NG 箱 → B2）
    const pipe = (y0, y1) => {
      r(294, y0, 1, y1 - y0, 0); r(300, y0, 1, y1 - y0, 0); r(295, y0, 5, y1 - y0, 17); dz(295, y0, 5, y1 - y0, 21, 4);
      r(296, y0, 1, y1 - y0, 22); dz(296, y0, 1, y1 - y0, 6, 1);
    };
    pipe(74, 157);
    for (const yy of [86, 132, 136]) r(293, yy, 9, 2, 0);

    // ===== B2 資料 =====
    glowStatic(230, 168, 40, 13, 1, [1, 23]);
    // 牆面大螢幕（示意＝灰階虛線）
    const gn = fromData('grid.cells').value;
    const gbox = gn * 4 + 6;
    r(150, 141, gbox, gbox, 0); r(151, 142, gbox - 2, gbox - 2, 2);
    dashed(147, 138, gbox + 6, gbox + 6, 4);
    lbl('示意', 196, 138, 5, 'px');
    r(166, 179, 6, 2, 3);
    // 桌、檯燈、筆電
    r(196, 167, 44, 2, 0); r(196, 168, 44, 1, 10); r(197, 169, 42, 1, 9); r(198, 170, 2, 11, 9); r(236, 170, 2, 11, 9); r(198, 170, 1, 11, 0); r(236, 170, 1, 11, 0);
    r(232, 153, 1, 14, 4); r(228, 151, 7, 3, 0); r(229, 151, 5, 2, 14);
    for (let j = 154; j < 167; j += 1) { const hw = 1 + Math.floor((j - 154) * 0.5); dz(231 - hw, j, hw * 2 + 1, 1, 10, 4); }
    r(200, 161, 11, 6, 0); r(201, 162, 9, 4, 21); dz(201, 162, 9, 4, 22, 2); r(199, 166, 13, 1, 4);
    r(224, 170, 10, 2, 3); r(232, 161, 2, 11, 3); r(226, 172, 2, 9, 0);
    // 資料集張數看板（實測＝實心）
    r(244, 140, 42, 21, 0); r(245, 141, 40, 19, 1); r(244, 140, 42, 1, 3);
    segNum(fromData('dataset.ok'), 246, 143);
    tiny('OK', 271, 145, 5); tiny('IMG', 270, 152, 5);
    // 收件盤
    r(287, 157, 21, 6, 0); r(288, 158, 19, 4, 9); r(288, 158, 19, 1, 10); for (let k = 0; k < 7; k += 1) { p(290 + k * 2, 157, 6); p(291 + k * 2, 157, 5); }
    r(286, 163, 23, 2, 10); r(287, 165, 2, 16, 9); r(305, 165, 2, 16, 9);
    // 資料櫃：每個模型的缺陷類別數（實測）。五個櫃子各自分開（櫃距 3px），數字畫在各櫃的門上，
    // 不會連成一個五位數；上方加「類別」標籤，說明每個數字是該櫃的類別數。
    const cabC = [22, 21, 23, 10, 19];
    const CAB_W = 9, CAB_GAP = 5, CAB_X = 309;
    for (let i = 0; i < cabC.length; i += 1) {
      const x = CAB_X + i * (CAB_W + CAB_GAP);
      const item = fromData(`cls.${i}`);
      r(x, 158, CAB_W, 24, 0); r(x + 1, 159, CAB_W - 2, 22, cabC[i]); r(x + 1, 159, 1, 22, 6);
      r(x + 1, 162, CAB_W - 2, 13, 0); // 櫃門（深色面板，小七段字畫在上面）
      segNum(item, x + 2, 164, true); // 實測＝實心琥珀七段字（縮小）
      p(x + CAB_W - 2, 178, 5); p(x + CAB_W - 2, 179, 5);
      cabinets.push({ x, w: CAB_W });
    }
    lbl('類別', CAB_X, 158 - Math.round(12 * KS), 5, 'px');

    // ===== B3 模型 =====
    glowStatic(210, 206, 48, 22, 4, [1, 2]);
    // SOP 燈面板
    const steps = fromData('sop.steps').value;
    r(57, 205, 93, 17, 0); r(58, 206, 91, 15, 3); r(58, 206, 91, 1, 4);
    tiny('SOP', 59, 224, 5); r(77, 226, 56, 1, 4);
    // 伺服器機櫃
    [170, 196, 222].forEach((x) => {
      r(x, 192, 24, 40, 0); r(x + 1, 193, 22, 38, 2); r(x + 1, 193, 1, 38, 3); r(x + 1, 193, 22, 1, 3);
      for (let y = 197; y < 227; y += 5) { r(x + 3, y, 18, 3, 1); r(x + 3, y, 18, 1, 0); }
      dz(x + 3, 227, 18, 3, 3, 2); r(x + 6, 187, 1, 5, 22); r(x + 15, 187, 1, 5, 10);
    });
    // 訓練監視器（損失曲線無出處＝示意虛線框）
    r(258, 195, 62, 24, 0); r(259, 196, 60, 22, 3); r(260, 197, 58, 18, 17); dz(260, 197, 58, 18, 0, 1); tiny('TRAIN', 262, 199, 19);
    for (let x = 0; x < 52; x += 1) { const y = Math.round(203 + 10 * (1 - Math.exp(-x / 12))); p(263 + x, y, 20); if (x % 2) p(263 + x, y + 1, 19); }
    r(285, 219, 8, 4, 0); r(286, 219, 6, 3, 3);
    dashed(256, 193, 66, 28, 4);
    lbl('示意', 262, kiosk ? 214 : 222, 5, 'px');
    // 紀錄保險庫（日誌記載＝空心）
    r(330, 193, 52, 36, 0); r(331, 194, 50, 34, 3); r(331, 194, 50, 1, 4); r(331, 194, 1, 34, 4);
    r(334, 196, 44, 19, 0);
    segNum(fromData('records.optimize'), 335, 198);
    tiny('LOG', 360, 200, 5); tiny('REC', 360, 207, 5); tiny(dRange, 335, 223, 4);
    const bw = [19, 13, 8], bc = [22, 23, 13];
    let bx2 = 335;
    bw.forEach((w, i) => { r(bx2, 217, w - 1, 4, bc[i]); r(bx2, 217, w - 1, 1, 7); bx2 += w; });
    for (const [xx, yy] of [[333, 196], [378, 196], [333, 226], [378, 226]]) p(xx, yy, 5);
    // 散熱風扇
    [400, 428, 456].forEach((x) => { r(x - 11, 200, 22, 22, 0); r(x - 10, 201, 20, 20, 3); r(x - 10, 201, 20, 1, 4); ell(x, 211, 8, 8, 0); ell(x, 211, 7, 7, 2); });

    // ===== 電梯井 =====
    r(4, 20, 36, 216, 0); dz(4, 20, 36, 216, 1, 2);
    r(6, 20, 2, 216, 4); r(6, 20, 1, 216, 5); r(36, 20, 2, 216, 4); r(36, 20, 1, 216, 5);
    for (let y = 24; y < 236; y += 8) { p(7, y, 0); p(37, y, 0); }
    r(40, 20, 4, 216, 3); r(40, 20, 1, 216, 0); r(43, 20, 1, 216, 0);
    r(21, 19, 1, 30, 3);

    // ===== 樓層名牌（1F 橘、B1 綠、B2 紫、B3 藍） =====
    plate('1F', '送料機構', 46, 23, 13);
    plate('B1', '成像', 46, 88, 20);
    plate('B2', '訓練資料', 46, 138, 23);
    plate('B3', plates.ai.slice(3), 46, 188, 22, plates.note);

    // ===== 計分板：窄、暗，待機低亮度（日誌歸類＝空心；琥珀色不用在框線與長條） =====
    const PAD = kiosk ? 4 : 5;
    const sw = kiosk ? 96 : 92, sh = kiosk ? 178 : 174, sx = W - 2 - sw, sy = 3;
    Object.assign(sbRect, { x: sx + 3, y: sy + 3, w: sw - 6, h: sh - 6 });
    Object.assign(sbLive, { x: sx + sw - 6, y: sy + 5 });
    r(sx - 1, sy - 1, sw + 2, sh + 2, 8); r(sx, sy, sw, sh, 0); r(sx + 1, sy + 1, sw - 2, sh - 2, 3); r(sx + 1, sy + 1, sw - 2, 1, 4); r(sx + 1, sy + 1, 1, sh - 2, 4);
    r(sx + 3, sy + 3, sw - 6, sh - 6, 0);
    for (let y = sy + 4; y < sy + sh - 3; y += 2) r(sx + 3, y, sw - 6, 1, 1);
    for (const [xx, yy] of [[sx + 2, sy + 2], [sx + sw - 3, sy + 2], [sx + 2, sy + sh - 3], [sx + sw - 3, sy + sh - 3]]) p(xx, yy, 5);
    r(sx + 30, sy + sh, 4, kiosk ? 3 : 6, 0); r(sx + 60, sy + sh, 4, kiosk ? 3 : 6, 0);
    lbl(kiosk ? '計分板' : '根因計分板', sx + PAD, sy + (kiosk ? 4 : 5), 6, 'px', 'sb');
    const frameW = tw('日誌歸類') + 8, frameH = kiosk ? 19 : 15, frameY = sy + (kiosk ? 23 : 21);
    r(sx + PAD, frameY, frameW, frameH, 4); r(sx + PAD + 1, frameY + 1, frameW - 2, frameH - 2, 0);
    lbl('日誌歸類', sx + PAD + 4, frameY + (kiosk ? 0 : 3), 6, 'px', 'sb');
    if (!kiosk) inkRects.push({ x: sx + PAD + frameW + 5, y: sy + 26, w: tiny(dRange, sx + PAD + frameW + 5, sy + 26, 13) - 1, h: 5 });
    const rowDefs = [
      ['1F', sb.counts['1F'], 13],
      ['B1', sb.counts.B1, 19],
      ['B2+B3', sb.dataModel, 4],
      ['其他', sb.counts.other, 4],
      ['不明', sb.counts.unknown, 4],
    ];
    const rowKeys = ['1F', 'B1', 'dataModel', 'other', 'unknown'];
    const maxV = Math.max(1, ...rowDefs.map((d) => d[1]));
    const LW = Math.max(...rowDefs.map((d) => tw(d[0])));
    const barX = sx + PAD + LW + 3;
    const numRight = sx + sw - PAD;
    const rowH = kiosk ? 18 : 16, row0 = sy + (kiosk ? 46 : 40);
    const visW = (n) => String(n).length * 12 - 3;
    rowDefs.forEach(([lab, v, col], i) => {
      const y = row0 + i * rowH;
      lbl(lab, sx + PAD, y + (kiosk ? -1 : 2), col === 4 ? 5 : 7, 'px', 'sb');
      const item = computed(`score.${rowKeys[i]}`, v);
      const numX = numRight - visW(v);
      const barW = Math.max(4, sx + sw - PAD - visW(maxV) - 3 - barX);
      const bwid = Math.round((v / maxV) * barW);
      r(barX, y + 2, barW, 12, 8);
      r(barX, y + 2, bwid, 12, col);
      if (bwid > 0) r(barX, y + 2, bwid, 1, 11);
      segNum(item, numX, y);
    });
    r(sx + PAD, row0 + rowH * 5 + 1, sw - PAD * 2, 1, 8);
    if (kiosk) {
      const ty = sy + 139;
      const w27 = segNum(computed('score.total', sb.total), sx + PAD, ty);
      lbl('件異常', sx + PAD + w27 + 2, ty - 1, 6, 'px', 'sb');
      const hy = sy + 158;
      lbl('1F+B1', sx + PAD, hy - 1, 6, 'px', 'sb');
      const pct = computed('score.hardwarePct', sb.hardwarePct, '%');
      segNum(pct, numRight - visW(`${pct.value}%`), hy);
    } else {
      const w27 = segNum(computed('score.total', sb.total), sx + PAD, sy + 125);
      lbl('件異常中，', sx + PAD + w27, sy + 127, 6, 'px', 'sb');
      lbl('1F+B1 佔', sx + PAD, sy + 143, 6, 'px', 'sb');
      segNum(computed('score.hardwarePct', sb.hardwarePct, '%'), sx + PAD, sy + 156);
    }

    // ===== 底欄：論點 2＋三級圖例（寬度一律量測；kiosk 加高成兩列，字加大 1.5 倍） =====
    const barY = kiosk ? 233 : 248;
    r(0, barY, W, H - barY, 0); r(0, barY, W, 1, 4); r(0, barY + 1, W, 1, 8);
    const rowA = kiosk ? 236 : 252; // 論點列的數字 y
    const textDy = kiosk ? -2 : 2;  // 文字相對數字的 y 偏移
    let x = 8;
    const piece = (key, value, tail) => {
      x += segNum(computed(key, value), x, rowA) + 1;
      lbl(tail, x, rowA + textDy, 7, 'px', 'thesis');
      x += tw(tail) + 2;
    };
    piece('thesis.misjudge', mj.total, '件誤判，');
    piece('thesis.viaData', mj.viaData, '件靠修補訓練資料重訓，');
    piece('thesis.viaFeed', mj.viaFeed, '件根因在送料');
    const dTagX = x + 2;
    const tagW = tiny(dRange, dTagX, rowA + 6, 4) - 1;
    inkRects.push({ x: dTagX, y: rowA + 6, w: tagW, h: 5 });
    const thesisEnd = dTagX + tagW;
    const legend = [['solid', '實測'], ['hollow', '日誌'], ['mock', '示意']];
    const legendW = legend.reduce((a, [, t]) => a + 13 + tw(t) + 6, 0) - 6;
    let lx = kiosk ? 8 : W - 6 - legendW;
    const rowB = kiosk ? 254 : rowA;
    legend.forEach(([mode, t], i) => {
      sample(mode, lx, rowB); lx += 13;
      lbl(t, lx, rowB + (kiosk ? -2 : 2), 6, 'px', 'bar');
      lx += tw(t) + (i < legend.length - 1 ? 6 : 0);
    });
    layoutInfo.thesisEnd = thesisEnd;
    layoutInfo.legendStart = kiosk ? 8 : W - 6 - legendW;
    return pen.glowList;
  }

  // ============================================================
  // 動態
  // ============================================================
  let alarmPts = [];
  const part = (x, y, red = false) => {
    if (red) { p(x, y, 16); p(x + 1, y, 14); p(x + 2, y, 16); r(x, y + 1, 3, 1, 15); }
    else { p(x, y, 6); p(x + 1, y, 7); p(x + 2, y, 6); r(x, y + 1, 3, 1, 4); }
  };

  let narr = null; // 敘事層狀態（null＝舊的待機行為）
  function carPos(t) {
    if (narr && narr.carY !== undefined) return { y: narr.carY, open: narr.carOpen, fl: -1 };
    if (standby) return { y: CAR_Y[1], open: true, fl: 1 }; // 待機：電梯停在中段，門開著，偵查員站在車廂裡
    const seq = [0, 1, 2, 3, 2, 1], dwell = 1.6, trav = 0.9, seg1 = dwell + trav, cyc = seq.length * seg1;
    const ph = (t + 3.8) % cyc, i = Math.floor(ph / seg1), q = ph - i * seg1;
    const a = seq[i], b = seq[(i + 1) % seq.length];
    if (q < dwell) return { y: CAR_Y[a], open: q > 0.25 && q < dwell - 0.25, fl: a };
    const s = (q - dwell) / trav, e = s < 0.5 ? 2 * s * s : 1 - 2 * (1 - s) * (1 - s);
    return { y: Math.round(CAR_Y[a] + (CAR_Y[b] - CAR_Y[a]) * e), open: false, fl: -1 };
  }
  function drawCar(t) {
    const c = carPos(t), y = c.y;
    r(21, 19, 1, y - 21, 4); r(19, y - 3, 6, 3, 0); r(20, y - 2, 4, 1, 4);
    r(9, y, 26, 30, 0); r(10, y + 1, 24, 28, 9); dz(10, y + 1, 24, 12, 10, 2); r(10, y + 1, 24, 1, 3); r(17, y + 2, 10, 1, 14); dz(12, y + 3, 20, 4, 11, 4);
    r(10, y + 27, 24, 2, 4); r(10, y + 27, 24, 1, 5);
    if (!narr || narr.scoutInCar) spr(15, y + 3 + (narr && narr.bob ? 1 : 0), SCOUT, SCOUTP);
    if (c.open) { r(10, y + 1, 3, 27, 0); for (let k = 0; k < 3; k += 1) r(10 + k, y + 1, 1, 27, k & 1 ? 4 : 5); }
    else { for (let x = 11; x < 34; x += 3) r(x, y + 1, 1, 27, 5); r(10, y + 14, 24, 1, 4); }
    [FL.F1, FL.B1, FL.B2, FL.B3].forEach((f, i) => { const lit = c.fl === i; r(40, f.t + 4, 4, 4, 0); r(41, f.t + 5, 2, 2, lit ? 14 : 3); });
  }

  function frame(t) {
    const G = mainCtx;
    pen.setTarget(G);
    G.drawImage(bgC, 0, 0);
    lastT = t;
    const fr = Math.floor(t * 12);
    const cycN = Math.floor(t / CYCLE), ph = t % CYCLE;
    // --- 1F 頂上指示燈：待機＝緩慢的琥珀閃爍（紅色只留給案件）
    const on = (Math.floor(t * 1.25) % 2) === 0;
    r(296, 22, 9, 2, 0); r(297, 22, 7, 1, 4);
    if (on && !standby) { r(297, 24, 7, 3, 14); r(298, 24, 2, 1, 7); alarmPts.forEach(([ax, ay]) => p(ax, ay, 9)); }
    else { r(297, 24, 7, 3, 10); p(298, 24, 11); }
    r(296, 27, 9, 1, 0);
    // --- 震動盤上的螺旋零件
    for (let i = 0; i < 9; i += 1) {
      const a = t * 1.6 + i * 0.72, rr = 7 + i * 1.2;
      const x = Math.round(100 + Math.cos(a) * rr), y = Math.round(44 + Math.sin(a) * rr * 0.27);
      p(x, y - 1, 6); p(x + 1, y - 1, 7);
    }
    // --- 直振上的零件（震動抖動）
    for (let i = 0; i < RAIL_PARTS; i += 1) { const j = ((fr + i) & 1) ? 1 : 0; part(railX(t, i), 37 - j); }
    // --- 轉盤（玻璃）
    const tx = FOCUS.x, ty = FOCUS.y;
    pen.ell(tx, ty + 2, 30, 7, 0); pen.ell(tx, ty + 1, 30, 7, 21); pen.ell(tx, ty, 31, 7, 0); pen.ell(tx, ty, 30, 6, 22); pen.ellD(tx, ty, 29, 5, 21, 1);
    for (let k = 0; k < 16; k += 1) { const a = 3.6 + k * 0.05; p(Math.round(tx + Math.cos(a) * 26), Math.round(ty + Math.sin(a) * 4), 7); }
    for (let k = 0; k < 6; k += 1) p(tx - 14 + k, ty - 2 + Math.floor(k / 2), 6);
    pen.ell(tx, ty, 3, 1, 4); p(tx - 1, ty - 1, 6);
    // B1 綠光打在轉盤底（閃光）
    const flash = (fr % 6) < 2;
    if (flash) pen.ellD(tx, ty + 1, 14, 3, 20, 2);
    for (let i = 0; i < 12; i += 1) { const a = t * 0.9 + i * 0.52; part(Math.round(tx + Math.cos(a) * 24) - 1, Math.round(ty + Math.sin(a) * 4) - 1); }
    // 不良品：沿前緣走 → 氣閥吹進 NG 箱 → 管線掉到 B2 → 被重標（案件才演；待機不演）
    if (standby) { /* 待機只留一條動線 */ } else if (ph < 2.2) {
      const aa = Math.PI - (ph / 2.2) * Math.PI;
      part(Math.round(tx + Math.cos(aa) * 24) - 1, Math.round(ty + Math.sin(aa) * 4) - 1, true);
    } else if (ph < 2.75) {
      const q = (ph - 2.2) / 0.55;
      part(Math.round(262 + q * 34), Math.round(46 - Math.sin(q * Math.PI) * 10 + q * 12), true);
    } else if (ph < 4.55) {
      const q = (ph - 2.75) / 1.8;
      part(296, Math.round(74 + q * 82), true);
    }
    if (!standby && ph > 2.15 && ph < 2.6) {
      const s = Math.floor((ph - 2.15) * 12);
      ellD(263 - s, 43, 3 + s, 2 + (s >> 1), 7, 2); ellD(263 - s, 43, 2 + s, 1, 6, 1);
    }
    // 滑往 OK 箱的良品
    { const q = (t * 0.8) % 1; part(Math.round(270 + q * 48), Math.round(49 + q * 7)); }
    // --- 1F 技術員走動
    if (standby) {
      spr(150, 60, TECH_A, TECHP);
    } else {
      const per = 9, ph2 = t % per, dir = ph2 < per / 2;
      const q = dir ? ph2 / (per / 2) : 1 - (ph2 - per / 2) / (per / 2);
      const x = Math.round(122 + q * 62);
      spr(x, 60, (Math.floor(t * 6) & 1) ? TECH_A : TECH_B, TECHP, !dir);
    }
    // --- 光錐裡的塵埃
    for (let i = 0; !standby && i < 8; i += 1) { const lx = i < 4 ? 100 : 240; p(lx - 6 + ((i * 7 + Math.floor(t * 3)) % 13), 30 + ((i * 11 + Math.floor(t * 5)) % 38), 5); }
    // --- B1：相機光束、LED、監視格（待機＝全綠，只有一格心跳）
    [222, 238, 254].forEach((cx, i) => {
      const ph3 = standby ? 0 : (fr + i) & 1;
      for (let y = 78; y < 93; y += 1) { dz(cx - 2, y, 5, 1, 19, 1, ph3); dz(cx, y, 1, 1, 20, 2, ph3); }
      p(cx + 2, 104, standby || ((fr >> 1) + i) % 3 ? 20 : 18);
      if (flash && !standby) { r(cx - 4, 95, 9, 1, 14); p(cx - 5, 95, 10); p(cx + 5, 95, 10); }
    });
    for (let y = 54; y < 74; y += 1) dz(229, y, 19, 1, flash ? 20 : 19, 4, standby ? 0 : fr & 1);
    if (!standby) {
      const cc = numbers['grid.cams.cols'].value, cr = numbers['grid.cams.rows'].value;
      const hb = Math.floor(t * 2) % (cc * cr);
      const x = 63 + (hb % cc) * 12, y = 106 + Math.floor(hb / cc) * 7;
      r(x, y, 10, 5, 20); p(x + 4, y + 2, 7); p(x + 5, y + 2, 7);
    }
    for (let x = 158; x < 206; x += 1) if (((x + (standby ? 0 : fr)) % 4) < 2) p(x, 115, 20);
    // --- B2：標注格（示意）。一格被判 NG 後，由標注員重標回綠
    {
      const n = numbers['grid.cells'].value;
      const redIdx = (cycN * 7 + 3) % (n * n);
      const redOn = !standby && ph >= 4.55 && ph < 6.0;
      for (let j = 0; j < n; j += 1) {
        for (let i = 0; i < n; i += 1) {
          const id = j * n + i, x = 153 + i * 4, y = 144 + j * 4;
          let c = 20;
          if (id === redIdx && redOn) c = (fr & 2) ? 16 : 15;
          r(x, y, 3, 3, c); if (c === 20) p(x, y, 7);
        }
      }
      spr(214, 158, !standby && (fr & 2) ? ANN_A : ANN_B, ANNP);
    }
    // --- B3：燈依序點亮、機櫃 LED、訓練進度
    {
      const steps = numbers['sop.steps'].value;
      const k = standby ? steps : Math.floor(t / 0.55) % (steps + 2);
      for (let i = 0; i < steps; i += 1) {
        const x = 62 + i * 12, y = 209;
        const st = i < k ? 2 : i === k ? 1 : 0;
        const c = st === 2 ? 20 : st === 1 ? ((fr & 2) ? 14 : 10) : 17;
        r(x + 1, y, 6, 8, 0); r(x, y + 1, 8, 6, 0); r(x + 2, y + 1, 4, 6, c); r(x + 1, y + 2, 6, 4, c);
        if (st) p(x + 2, y + 2, 7); else p(x + 2, y + 2, 18);
      }
    }
    [170, 196, 222].forEach((x, ri) => {
      for (let s = 0; s < 6; s += 1) {
        const y = 197 + s * 5;
        const v = (s * 7 + ri * 13 + (standby ? 0 : Math.floor(t * 7)) * (s % 3 + 1)) % 5;
        p(x + 18, y + 1, v < 2 ? 20 : v < 3 ? 14 : v < 4 ? 22 : 1); p(x + 16, y + 1, (v + (standby ? 0 : fr)) % 4 === 0 ? 22 : 1);
      }
    });
    { const q = standby ? 0.6 : (t * 0.18) % 1; r(262, 214, Math.round(54 * q), 2, 20); p(262 + Math.round(54 * q), 214, 14); }
    // 風扇轉動
    [400, 428, 456].forEach((x, i) => {
      const a0 = (standby ? 0 : t * 9) + i;
      for (let k = 0; k < 3; k += 1) { const a = a0 + k * 2.094; for (let s = 1; s < 7; s += 1) p(Math.round(x + Math.cos(a) * s), Math.round(211 + Math.sin(a) * s), s < 3 ? 5 : 4); }
      p(x, 211, 6);
    });
    // --- 電梯
    drawCar(t);
    // --- 計分板 LIVE 燈
    p(sbLive.x, sbLive.y, standby || on ? 20 : 18);
    // --- 計分板：待機低亮度（50% 墨色棋盤），鉤子結束後才點亮
    if (!sbLit) dz(sbRect.x, sbRect.y, sbRect.w, sbRect.h, 0, 2);
    drawNarr(t);
  }

  // ---------- 敘事層疊加：計速器、偵查員、剖開、聚光燈 ----------
  function drawMeter(t) {
    const mode = narr ? narr.meter : 'after';
    r(METER.x, METER.y, 64, 16, 1);
    if (mode === 'blank') return;
    if (mode === 'mock') {
      const fr = Math.floor(t * 12);
      for (let k = 0; k < 3; k += 1) r(METER.x + 8 + k * 16, METER.y + 11, 5, 5, ((fr >> 1) + k) % 3 === 0 ? 6 : 4);
      return;
    }
    const key = mode === 'before' ? 'speed.before' : mode === 'after' ? 'speed.after' : mode;
    const n = numbers[key];
    if (!n) return;
    pen.segText(String(n.value) + (n.suffix || ''), METER.x, METER.y, 'hollow', 6, null);
    if (narr && narr.meterFlash) r(122, 21, 90, 1, 14);
  }
  // 抖色遮罩：預先畫好整張（ink 點陣），之後只用 drawImage 蓋區塊，避免每格逐點 fillRect
  const ovl = {};
  const dither = (l, x, y, w, h) => {
    if (!ovl[l]) {
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const cg = c.getContext('2d');
      cg.fillStyle = PALETTE[0];
      for (let j = 0; j < H; j += 1) for (let i = 0; i < W; i += 1) if (pen.pat(i, j, l)) cg.fillRect(i, j, 1, 1);
      ovl[l] = c;
    }
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(W, x + w), y1 = Math.min(H, y + h);
    if (x1 > x0 && y1 > y0) pen.target.drawImage(ovl[l], x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
  };
  function drawNarr(t) {
    drawMeter(t);
    if (!narr) return;
    const fr = Math.floor(t * 12);
    // 直振入口堆料與警示點（index 14，2Hz 閃爍；紅色只代表 NG）
    if (narr.alarm) {
      part(121, 36); part(124, 36); part(122, 34);
      if (Math.floor(t * 4) % 2 === 0) { p(113, 33, 14); p(114, 33, 14); p(113, 34, 14); p(114, 34, 14); }
    }
    // 偵查員走出電梯，在直振旁鎖螺絲（兩格動作）
    if (narr.scout) {
      const sx = Math.round(24 + (126 - 24) * narr.scout.walk);
      const bob = narr.scout.working ? (fr >> 1) & 1 : fr & 1;
      spr(sx, 49 - bob, SCOUT, SCOUTP);
      if (narr.scout.working && bob) { p(sx + 17, 56, 14); p(sx + 18, 55, 7); }
    }
    // 剖開：外牆（左右兩片）、裂縫、塵土
    const sp = narr.split;
    if (sp) {
      if (sp.closed) {
        const off = Math.round(sp.offset * 218);
        const mid = 262;
        const lw = Math.max(0, mid - off - 44);
        const rx = mid + off;
        if (lw > 0) { r(44, 78, lw, 158, 0); r(44 + lw - 1, 78, 1, 158, 4); }
        if (rx < W) { r(rx, 78, W - rx, 158, 0); r(rx, 78, 1, 158, 4); }
        for (let k = 0; k < sp.cracks; k += 1) { r(mid - 1, 78 + k * 52, 1, 52, 14); r(mid, 78 + k * 52, 1, 52, 0); }
      }
      if (sp.dust >= 0) {
        for (let i = 0; i < 26; i += 1) {
          const dx = 60 + ((i * 97) % 400);
          const dy = 78 - Math.round((8 + (i % 7) * 3) * Math.sin(sp.dust * Math.PI)) + Math.round(sp.dust * sp.dust * 12);
          p(dx, dy, i % 2 ? 9 : 10);
        }
      }
    }
    // 聚光燈：非焦點樓層蓋 ink 點陣；非焦點七段數字蓋 75% 點陣
    narr.floorsDim.forEach((lv, i) => {
      const [bx, by, bw, bh] = FLOOR_BOX[i];
      if (lv === 1) dither(2, bx, by, bw, bh);
      else if (lv === 2) dither(3, bx, by, bw, bh);
      if (narr.flash[i]) r(46, PLATE_Y[i], 2, 15, 14);
    });
    if (!sbLit) r(sbRect.x, sbRect.y, sbRect.w, sbRect.h, 0); // 鉤子與案件期間計分板全暗（含 1F 長條）
    for (const g of numRegs) if (!isNumLit(g.key)) dither(3, g.x - 1, g.y - 1, g.w + 2, g.h + 2);
    if (narr.coverBar) { r(0, kiosk ? 235 : 250, layoutInfo.legendStart - 2, H - (kiosk ? 235 : 250), 0); }
  }
  const isNumLit = (key) => {
    if (!narr || narr.litNums === null) return true;
    if (key.startsWith('score.')) return sbLit;
    if (key.startsWith('thesis.')) return !narr.coverBar;
    return narr.litNums.includes(key);
  };

  drawBG();
  alarmPts = glowList(300, 30, 26, 1, [2, 1]);

  /** 可觀察的運動零件位置，供 verify 檢查「確實在動」。 */
  const probe = (t) => ({
    rail: Array.from({ length: RAIL_PARTS }, (_, i) => railX(t, i)),
    car: carPos(t).y,
  });

  const setScoreboardLit = (on, silent = false) => {
    sbLit = !!on;
    if (!silent && lastT !== null) frame(lastT);
  };
  const setNarr = (n, silent = false) => { narr = n; if (!silent && lastT !== null) frame(lastT); };
  const narrProbe = () => {
    if (!narr) return null;
    const keys = [...new Set(numRegs.map((g) => g.key))].filter(isNumLit);
    const mode = narr.meter;
    const key = mode === 'before' ? 'speed.before' : mode === 'after' ? 'speed.after' : mode;
    const n = numbers[key];
    const text = mode === 'blank' ? '' : mode === 'mock' ? '…' : n ? String(n.value) + (n.suffix || '') : '?';
    const litFloors = narr.floorsDim.map((lv) => lv === 0);
    return { litFloors, litFloorCount: litFloors.filter(Boolean).length, litNums: keys, meter: { mode, text, tier: n ? n.tier : 'mock' }, floorStates: narr.floorStates, b3: narr.b3, coverBar: !!narr.coverBar };
  };
  const setStandby = (on) => {
    standby = !!on;
    if (lastT !== null) frame(lastT);
  };

  return {
    frame, probe, labels, shown, scoreboard: sb, misjudge: mj, dRange,
    setScoreboardLit, setNarr, narrProbe,
    scoreboardLit: () => sbLit,
    setStandby,
    isStandby: () => standby,
    layout: () => ({ ...layoutInfo, carY: CAR_Y.slice(), mid: Math.round((CAR_Y[1] + CAR_Y[2]) / 2), cabinets: cabinets.map((c) => ({ ...c })), scout: { w: SCOUT[0].length, h: SCOUT.length }, rowsOk: SCOUT.every((row) => row.length === SCOUT[0].length), scoreboard: { ...sbRect }, mainLine: { ...MAIN_LINE }, ink: inkRects.map((q) => ({ ...q })), amber: amberRects.map((q) => ({ ...q })) }),
  };
}
