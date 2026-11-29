// 英雄場景：四層剖面工廠（1F 送料 → B1 成像 → B2 資料 → B3 模型）。
// Canvas 只畫圖形；所有中文走 labels 交給 DOM 疊層。所有顯示的數字都來自資料並登記在 shown。
import { createPen } from './draw.js';
import { computeScoreboard, computeMisjudge } from './stats.js';

export const W = 480;
export const H = 270;
// 構圖焦點：玻璃轉盤。主動線＝零件流過轉盤，偶爾一顆不良品沿管線掉進 B2 被重標。
export const FOCUS = { x: 238, y: 47 };

const FL = { F1: { t: 20, f: 73 }, B1: { t: 86, f: 131 }, B2: { t: 136, f: 181 }, B3: { t: 186, f: 231 } };
const CAR_Y = [48, 106, 156, 206];

// ---------- 精靈（小人 12 寬 × 14 高） ----------
const SCOUT = [
  '....oooo....', '...oHHhho...', '..ohhhhhho..', '...osssso...', '...osseso...', '...osssso...', '...ooJJoo...',
  '..oJjjjjjo..', '..oJjjjjjo..', '..osjjjjso..', '...ojjjjo...', '...ojoojo...', '..obbo.obbo.', '..oooo.oooo.',
];
const SCOUTP = { o: 0, H: 14, h: 13, s: 11, e: 0, J: 21, j: 22, b: 8 };
const TECH_A = SCOUT.slice(0, 11).concat(['...ojoojo...', '..obbo.obbo.', '..oooo.oooo.']);
const TECH_B = SCOUT.slice(0, 11).concat(['....ojjo....', '...obbbbo...', '...oooooo...']);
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

export function createHeroScene({ events, numbers, mainCtx }) {
  const bgC = document.createElement('canvas');
  bgC.width = W;
  bgC.height = H;
  const bg = bgC.getContext('2d', { willReadFrequently: true });
  const pen = createPen(W, H, bg);
  const { r, p, dz, ell, ellD, spr, tiny, dashed, glowStatic, glowList } = pen;

  const labels = [];
  const shown = [];
  const lbl = (text, x, y, c = 7, kind = 'px') => labels.push({ text, x, y, c, kind });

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
  const segNum = (item, x, y, col = 12) => {
    const text = String(item.value) + item.suffix;
    if (item.tier === 'mock') {
      const w = pen.segText(text, x, y, 'hollow', 4, null);
      dashed(x - 2, y - 2, w + 1, 19, 4);
      return w;
    }
    return pen.segText(text, x, y, item.tier, col, item.tier === 'solid' ? 8 : null);
  };
  const sample = (mode, x, y) => {
    if (mode === 'solid') { r(x, y, 9, 15, 12); r(x, y, 9, 1, 14); r(x, y, 1, 15, 14); }
    else if (mode === 'hollow') { r(x, y, 9, 15, 12); r(x + 3, y + 3, 3, 9, 0); }
    else dashed(x, y, 10, 15, 4);
  };
  const plate = (text, x, y, acc) => {
    const w = 46;
    r(x, y, w, 15, 0); r(x, y, 2, 15, acc); r(x + 2, y + 14, w - 2, 1, acc === 13 ? 12 : 3);
    lbl(text, x + 5, y + 2, 7, 'px');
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
    segNum(fromData('speed.after'), 124, 22, 12);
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
    r(232, 153, 1, 14, 4); r(228, 151, 7, 3, 0); r(229, 151, 5, 2, 12);
    for (let j = 154; j < 167; j += 1) { const hw = 1 + Math.floor((j - 154) * 0.5); dz(231 - hw, j, hw * 2 + 1, 1, 12, 4); }
    r(200, 161, 11, 6, 0); r(201, 162, 9, 4, 21); dz(201, 162, 9, 4, 22, 2); r(199, 166, 13, 1, 4);
    r(224, 170, 10, 2, 3); r(232, 161, 2, 11, 3); r(226, 172, 2, 9, 0);
    // 資料集張數看板（實測＝實心）
    r(244, 140, 42, 21, 0); r(245, 141, 40, 19, 1); r(244, 140, 42, 1, 3);
    segNum(fromData('dataset.ok'), 246, 143, 12);
    tiny('OK', 271, 145, 5); tiny('IMG', 270, 152, 5);
    // 收件盤
    r(287, 157, 21, 6, 0); r(288, 158, 19, 4, 9); r(288, 158, 19, 1, 10); for (let k = 0; k < 7; k += 1) { p(290 + k * 2, 157, 6); p(291 + k * 2, 157, 5); }
    r(286, 163, 23, 2, 10); r(287, 165, 2, 16, 9); r(305, 165, 2, 16, 9);
    // 資料櫃：每個模型的缺陷類別數（實測）
    const cabC = [22, 19, 12, 13, 23];
    for (let i = 0; i < cabC.length; i += 1) {
      const x = 310 + i * 10;
      const item = fromData(`cls.${i}`);
      r(x, 158, 10, 24, 0); r(x + 1, 159, 8, 22, cabC[i]); r(x + 1, 159, 1, 22, 6); dz(x + 6, 160, 3, 20, 0, 1);
      for (let k = 0; k < 4; k += 1) { r(x + 1, 163 + k * 5, 8, 1, 0); p(x + 4, 165 + k * 5, 7); }
      segNum(item, x, 141, 12); // 實測＝實心琥珀七段字
    }
    // 書架
    [12, 22, 19, 16, 13, 6, 23, 20].forEach((c, i) => { r(330 + i * 6, 178, 5, 3, c); r(330 + i * 6, 178, 5, 1, 7); });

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
      dz(x + 3, 227, 18, 3, 3, 2); r(x + 6, 187, 1, 5, 22); r(x + 15, 187, 1, 5, 12);
    });
    // 訓練監視器（損失曲線無出處＝示意虛線框）
    r(258, 195, 62, 24, 0); r(259, 196, 60, 22, 3); r(260, 197, 58, 18, 17); dz(260, 197, 58, 18, 0, 1); tiny('TRAIN', 262, 199, 19);
    for (let x = 0; x < 52; x += 1) { const y = Math.round(203 + 10 * (1 - Math.exp(-x / 12))); p(263 + x, y, 20); if (x % 2) p(263 + x, y + 1, 19); }
    r(285, 219, 8, 4, 0); r(286, 219, 6, 3, 3);
    dashed(256, 193, 66, 28, 4);
    lbl('示意', 262, 222, 5, 'px');
    // 紀錄保險庫（日誌記載＝空心）
    r(330, 193, 52, 36, 0); r(331, 194, 50, 34, 3); r(331, 194, 50, 1, 4); r(331, 194, 1, 34, 4);
    r(334, 196, 44, 19, 0);
    segNum(fromData('records.optimize'), 335, 198, 12);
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
    plate('1F 送料', 46, 23, 13);
    plate('B1 成像', 46, 88, 20);
    plate('B2 資料', 46, 138, 23);
    plate('B3 模型', 46, 188, 22);

    // ===== 計分板：窄、暗，不搶焦點（日誌歸類＝空心） =====
    const sx = 386, sy = 3, sw = 92, sh = 174;
    r(sx - 1, sy - 1, sw + 2, sh + 2, 8); r(sx, sy, sw, sh, 0); r(sx + 1, sy + 1, sw - 2, sh - 2, 3); r(sx + 1, sy + 1, sw - 2, 1, 4); r(sx + 1, sy + 1, 1, sh - 2, 4);
    r(sx + 3, sy + 3, sw - 6, sh - 6, 0);
    for (let y = sy + 4; y < sy + sh - 3; y += 2) r(sx + 3, y, sw - 6, 1, 1);
    for (const [xx, yy] of [[sx + 2, sy + 2], [sx + sw - 3, sy + 2], [sx + 2, sy + sh - 3], [sx + sw - 3, sy + sh - 3]]) p(xx, yy, 5);
    r(sx + 30, sy + sh, 4, 6, 0); r(sx + 60, sy + sh, 4, 6, 0);
    lbl('根因計分板', sx + 5, sy + 5, 6, 'px');
    r(sx + 5, sy + 21, 52, 15, 12); r(sx + 6, sy + 22, 50, 13, 0);
    lbl('日誌歸類', sx + 9, sy + 24, 12, 'px');
    tiny(dRange, sx + 62, sy + 26, 13);
    const rowDefs = [
      ['1F', sb.counts['1F'], 1],
      ['B1', sb.counts.B1, 1],
      ['B2+B3', sb.dataModel, 0],
      ['其他', sb.counts.other, 0],
      ['不明', sb.counts.unknown, 0],
    ];
    const rowKeys = ['1F', 'B1', 'dataModel', 'other', 'unknown'];
    const maxV = Math.max(1, ...rowDefs.map((d) => d[1]));
    rowDefs.forEach(([lab, v, hi], i) => {
      const y = sy + 40 + i * 16;
      lbl(lab, sx + 5, y + 2, hi ? 7 : 5, 'px');
      const bwid = Math.round((v / maxV) * 21);
      r(sx + 39, y + 2, 21, 12, 8);
      r(sx + 39, y + 2, bwid, 12, hi ? 12 : 10);
      if (bwid > 0) r(sx + 39, y + 2, bwid, 1, hi ? 14 : 11);
      segNum(computed(`score.${rowKeys[i]}`, v), sx + 63, y, hi ? 12 : 13);
    });
    r(sx + 5, sy + 121, sw - 10, 1, 8);
    const w27 = segNum(computed('score.total', sb.total), sx + 5, sy + 125, 12);
    lbl('件異常中，', sx + 5 + w27, sy + 127, 6, 'px');
    lbl('1F+B1 佔', sx + 5, sy + 145, 6, 'px');
    segNum(computed('score.hardwarePct', sb.hardwarePct, '%'), sx + 5, sy + 156, 12);

    // ===== 底欄：論點 2＋三級圖例 =====
    r(0, 248, W, 22, 0); r(0, 248, W, 1, 12); r(0, 249, W, 1, 8);
    let x = 8;
    x += segNum(computed('thesis.misjudge', mj.total), x, 252, 12) + 1;
    lbl('件誤判，', x, 254, 7, 'px'); x += 44 + 2;
    x += segNum(computed('thesis.viaData', mj.viaData), x, 252, 12) + 1;
    lbl('件靠修補資料重訓，', x, 254, 7, 'px'); x += 99 + 2;
    x += segNum(computed('thesis.viaFeed', mj.viaFeed), x, 252, 12) + 1;
    lbl('件根因在送料', x, 254, 7, 'px'); x += 66;
    tiny(dRange, x + 4, 258, 4);
    let lx = 346;
    sample('solid', lx, 252); lx += 13; lbl('實測', lx, 254, 6, 'px'); lx += 22 + 6;
    sample('hollow', lx, 252); lx += 13; lbl('日誌', lx, 254, 6, 'px'); lx += 22 + 6;
    sample('mock', lx, 252); lx += 13; lbl('示意', lx, 254, 6, 'px');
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

  function carPos(t) {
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
    r(9, y, 26, 26, 0); r(10, y + 1, 24, 24, 9); dz(10, y + 1, 24, 10, 10, 2); r(10, y + 1, 24, 1, 3); r(17, y + 2, 10, 1, 14); dz(12, y + 3, 20, 4, 11, 4);
    r(10, y + 23, 24, 2, 4); r(10, y + 23, 24, 1, 5);
    spr(16, y + 10, SCOUT, SCOUTP);
    if (c.open) { r(10, y + 1, 3, 23, 0); for (let k = 0; k < 3; k += 1) r(10 + k, y + 1, 1, 23, k & 1 ? 4 : 5); }
    else { for (let x = 11; x < 34; x += 3) r(x, y + 1, 1, 23, 5); r(10, y + 12, 24, 1, 4); }
    [FL.F1, FL.B1, FL.B2, FL.B3].forEach((f, i) => { const lit = c.fl === i; r(40, f.t + 4, 4, 4, 0); r(41, f.t + 5, 2, 2, lit ? 14 : 3); });
  }

  function frame(t) {
    const G = mainCtx;
    pen.setTarget(G);
    G.drawImage(bgC, 0, 0);
    const fr = Math.floor(t * 12);
    const cycN = Math.floor(t / CYCLE), ph = t % CYCLE;
    // --- 1F 頂上指示燈：待機＝緩慢的琥珀閃爍（紅色只留給案件）
    const on = (Math.floor(t * 1.25) % 2) === 0;
    r(296, 22, 9, 2, 0); r(297, 22, 7, 1, 4);
    if (on) { r(297, 24, 7, 3, 12); r(298, 24, 2, 1, 14); alarmPts.forEach(([ax, ay]) => p(ax, ay, 9)); }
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
    // 不良品：沿前緣走 → 氣閥吹進 NG 箱 → 管線掉到 B2 → 被重標
    if (ph < 2.2) {
      const aa = Math.PI - (ph / 2.2) * Math.PI;
      part(Math.round(tx + Math.cos(aa) * 24) - 1, Math.round(ty + Math.sin(aa) * 4) - 1, true);
    } else if (ph < 2.75) {
      const q = (ph - 2.2) / 0.55;
      part(Math.round(262 + q * 34), Math.round(46 - Math.sin(q * Math.PI) * 10 + q * 12), true);
    } else if (ph < 4.55) {
      const q = (ph - 2.75) / 1.8;
      part(296, Math.round(74 + q * 82), true);
    }
    if (ph > 2.15 && ph < 2.6) {
      const s = Math.floor((ph - 2.15) * 12);
      ellD(263 - s, 43, 3 + s, 2 + (s >> 1), 7, 2); ellD(263 - s, 43, 2 + s, 1, 6, 1);
    }
    // 滑往 OK 箱的良品
    { const q = (t * 0.8) % 1; part(Math.round(270 + q * 48), Math.round(49 + q * 7)); }
    // --- 1F 技術員走動
    {
      const per = 9, ph2 = t % per, dir = ph2 < per / 2;
      const q = dir ? ph2 / (per / 2) : 1 - (ph2 - per / 2) / (per / 2);
      const x = Math.round(122 + q * 62);
      spr(x, 60, (Math.floor(t * 6) & 1) ? TECH_A : TECH_B, TECHP, !dir);
    }
    // --- 光錐裡的塵埃
    for (let i = 0; i < 8; i += 1) { const lx = i < 4 ? 100 : 240; p(lx - 6 + ((i * 7 + Math.floor(t * 3)) % 13), 30 + ((i * 11 + Math.floor(t * 5)) % 38), 5); }
    // --- B1：相機光束、LED、監視格（待機＝全綠，只有一格心跳）
    [222, 238, 254].forEach((cx, i) => {
      const ph3 = (fr + i) & 1;
      for (let y = 78; y < 93; y += 1) { dz(cx - 2, y, 5, 1, 19, 1, ph3); dz(cx, y, 1, 1, 20, 2, ph3); }
      p(cx + 2, 104, ((fr >> 1) + i) % 3 ? 20 : 18);
      if (flash) { r(cx - 4, 95, 9, 1, 14); p(cx - 5, 95, 12); p(cx + 5, 95, 12); }
    });
    for (let y = 54; y < 74; y += 1) dz(229, y, 19, 1, flash ? 20 : 19, 4, fr & 1);
    {
      const cc = numbers['grid.cams.cols'].value, cr = numbers['grid.cams.rows'].value;
      const hb = Math.floor(t * 2) % (cc * cr);
      const x = 63 + (hb % cc) * 12, y = 106 + Math.floor(hb / cc) * 7;
      r(x, y, 10, 5, 20); p(x + 4, y + 2, 7); p(x + 5, y + 2, 7);
    }
    for (let x = 158; x < 206; x += 1) if (((x + fr) % 4) < 2) p(x, 115, 20);
    // --- B2：標注格（示意）。一格被判 NG 後，由標注員重標回綠
    {
      const n = numbers['grid.cells'].value;
      const redIdx = (cycN * 7 + 3) % (n * n);
      const redOn = ph >= 4.55 && ph < 6.0;
      for (let j = 0; j < n; j += 1) {
        for (let i = 0; i < n; i += 1) {
          const id = j * n + i, x = 153 + i * 4, y = 144 + j * 4;
          let c = 20;
          if (id === redIdx && redOn) c = (fr & 2) ? 16 : 15;
          r(x, y, 3, 3, c); if (c === 20) p(x, y, 7);
        }
      }
      spr(214, 158, (fr & 2) ? ANN_A : ANN_B, ANNP);
    }
    // --- B3：燈依序點亮、機櫃 LED、訓練進度
    {
      const steps = numbers['sop.steps'].value;
      const k = Math.floor(t / 0.55) % (steps + 2);
      for (let i = 0; i < steps; i += 1) {
        const x = 62 + i * 12, y = 209;
        const st = i < k ? 2 : i === k ? 1 : 0;
        const c = st === 2 ? 20 : st === 1 ? ((fr & 2) ? 14 : 12) : 17;
        r(x + 1, y, 6, 8, 0); r(x, y + 1, 8, 6, 0); r(x + 2, y + 1, 4, 6, c); r(x + 1, y + 2, 6, 4, c);
        if (st) p(x + 2, y + 2, 7); else p(x + 2, y + 2, 18);
      }
    }
    [170, 196, 222].forEach((x, ri) => {
      for (let s = 0; s < 6; s += 1) {
        const y = 197 + s * 5;
        const v = (s * 7 + ri * 13 + Math.floor(t * 7) * (s % 3 + 1)) % 5;
        p(x + 18, y + 1, v < 2 ? 20 : v < 3 ? 12 : v < 4 ? 22 : 1); p(x + 16, y + 1, (v + fr) % 4 === 0 ? 22 : 1);
      }
    });
    { const q = (t * 0.18) % 1; r(262, 214, Math.round(54 * q), 2, 12); p(262 + Math.round(54 * q), 214, 14); }
    // 風扇轉動
    [400, 428, 456].forEach((x, i) => {
      const a0 = t * 9 + i;
      for (let k = 0; k < 3; k += 1) { const a = a0 + k * 2.094; for (let s = 1; s < 7; s += 1) p(Math.round(x + Math.cos(a) * s), Math.round(211 + Math.sin(a) * s), s < 3 ? 5 : 4); }
      p(x, 211, 6);
    });
    // --- 電梯
    drawCar(t);
    // --- 計分板 LIVE 燈
    p(472, 8, on ? 20 : 18);
  }

  drawBG();
  alarmPts = glowList(300, 30, 26, 1, [2, 1]);

  /** 可觀察的運動零件位置，供 verify 檢查「確實在動」。 */
  const probe = (t) => ({
    rail: Array.from({ length: RAIL_PARTS }, (_, i) => railX(t, i)),
    car: carPos(t).y,
  });

  return { frame, probe, labels, shown, scoreboard: sb, misjudge: mj, dRange };
}
