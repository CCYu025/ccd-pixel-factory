// 像素圖形庫：繪圖筆、符號、泡泡、七段字、人物、機器人。全部以整數座標 fillRect 繪製，只用調色盤顏色。
// 來源：分鏡稿（v2-sketch）的共用庫，圖形資料維持與分鏡一致；這裡只放圖形，不放任何畫面文字。
import { PALETTE } from './palette.js';

export function createPen(ctx) {
  const x = ctx;
  const r = (X, Y, Wd, Ht, c) => {
    if (c === null || c === undefined || Wd <= 0 || Ht <= 0) return;
    x.fillStyle = PALETTE[c];
    x.fillRect(Math.trunc(X), Math.trunc(Y), Math.trunc(Wd), Math.trunc(Ht));
  };
  const p = (X, Y, c) => r(X, Y, 1, 1, c);
  const box = (X, Y, Wd, Ht, c) => { r(X, Y, Wd, 1, c); r(X, Y + Ht - 1, Wd, 1, c); r(X, Y, 1, Ht, c); r(X + Wd - 1, Y, 1, Ht, c); };
  const dbox = (X, Y, Wd, Ht, c) => {
    for (let i = 0; i < Wd; i += 1) if (((i >> 1) & 1) === 0) { p(X + i, Y, c); p(X + i, Y + Ht - 1, c); }
    for (let j = 0; j < Ht; j += 1) if (((j >> 1) & 1) === 0) { p(X, Y + j, c); p(X + Wd - 1, Y + j, c); }
  };
  const dither = (X, Y, Wd, Ht, c, ph = 0) => {
    for (let j = 0; j < Ht; j += 1) for (let i = 0; i < Wd; i += 1) if ((X + i + Y + j + ph) % 2 === 0) p(X + i, Y + j, c);
  };
  const spr = (rows, map, X, Y, flip = false) => {
    const w = rows[0].length;
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i += 1) {
        const ch = row[i];
        if (ch === '.' || ch === ' ') continue;
        const c = map[ch];
        if (c === undefined || c === null) continue;
        p(X + (flip ? w - 1 - i : i), Y + j, c);
      }
    });
  };
  const ell = (cx, cy, rx, ry, c) => {
    for (let j = -ry; j <= ry; j += 1) {
      const hw = Math.round(rx * Math.sqrt(Math.max(0, 1 - (j * j) / (ry * ry))));
      r(cx - hw, cy + j, hw * 2 + 1, 1, c);
    }
  };
  const line = (x0, y0, x1, y1, c) => {
    const dx = Math.abs(x1 - x0); const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1; const sy = y0 < y1 ? 1 : -1;
    let e = dx + dy; let ax = x0; let ay = y0;
    for (;;) {
      p(ax, ay, c);
      if (ax === x1 && ay === y1) break;
      const e2 = 2 * e;
      if (e2 >= dy) { e += dy; ax += sx; }
      if (e2 <= dx) { e += dx; ay += sy; }
    }
  };
  return { ctx, r, p, box, dbox, dither, spr, ell, line };
}

// ===== 符號 8×8（一個符號只有一種意思）=====
export const SM = { k: 0, d: 1, n: 2, m: 3, s: 4, l: 5, e: 6, w: 7, h: 9, H: 10, t: 11, O: 13, y: 14, R: 15, r: 16, D: 18, G: 19, L: 20, g: 21, b: 22, p: 23 };
export const SYM = {
  q: ['..bbbb..', '.bb..bb.', '.....bb.', '....bb..', '...bb...', '...bb...', '........', '...bb...'],
  ex: ['..kkkk..', '..kyyk..', '..kyyk..', '..kyyk..', '..kyyk..', '..kkkk..', '..kyyk..', '..kkkk..'],
  warn: ['...rr...', '..rrrr..', '..rkkr..', '.rrkkrr.', '.rrkkrr.', 'rrrrrrrr', 'rrrkkrrr', 'rrrrrrrr'],
  look: ['.kkkk...', 'kgggwk..', 'kggggk..', 'kggggk..', 'kggggk..', '.kkkkhh.', '.....hhh', '......hh'],
  fix: ['...mm.mm', '...mm.mm', '...mmmmm', '....mmm.', '...mm...', '..mm....', '.mm.....', 'mm......'],
  ok: ['......GG', '.....GGG', '....GGG.', 'GG.GGG..', 'GGGGG...', '.GGG....', '..G.....', '........'],
  no: ['rr....rr', 'rrr..rrr', '.rrrrrr.', '..rrrr..', '..rrrr..', '.rrrrrr.', 'rrr..rrr', 'rr....rr'],
  gear: ['.O.OO.O.', '.OOOOOO.', 'OOOkkOOO', '.Ok..kO.', '.Ok..kO.', 'OOOkkOOO', '.OOOOOO.', '.O.OO.O.'],
  cam: ['.kkk....', 'kkkkkkkk', 'kGkkkkwk', 'kkgggggk', 'kkgwggkk', 'kkggggkk', 'kGkkkkGk', 'kkkkkkkk'],
  tag: ['kkkkkkkk', 'kppwwppk', 'kpwwwwpk', 'kwwsswwk', 'kwwsswwk', 'kpwwwwpk', 'kppwwppk', 'kkkkkkkk'],
  brain: ['...LL...', '.kkkkkk.', 'kllllllk', 'kddddddk', 'kdLddLdk', 'kdLddLdk', 'kddddddk', '.kkkkkk.'],
};
export const SIGN_SYM = ['gear', 'cam', 'tag', 'brain'];

const BUBBLE_H = 14;
export const bubbleSize = (n) => ({ w: 12 * n + 2, h: BUBBLE_H });

/** 泡泡：實線（白底、尾巴指說話者）＝日誌記載；虛線（暗底、無尾巴）＝旁觀者假設。每格 12×12，最多 3 格。 */
export function bubble(P, X, Y, ids, o = {}) {
  const n = ids.length; const W = 12 * n + 2; const H = BUBBLE_H;
  if (o.dashed) {
    P.r(X + 1, Y + 1, W - 2, H - 2, 3);
    for (let i = 1; i < W - 1; i += 1) if (i % 3 !== 2) { P.p(X + i, Y, 6); P.p(X + i, Y + H - 1, 6); }
    for (let j = 1; j < H - 1; j += 1) if (j % 3 !== 2) { P.p(X, Y + j, 6); P.p(X + W - 1, Y + j, 6); }
  } else {
    P.r(X + 1, Y, W - 2, 1, 0); P.r(X + 1, Y + H - 1, W - 2, 1, 0); P.r(X, Y + 1, 1, H - 2, 0); P.r(X + W - 1, Y + 1, 1, H - 2, 0);
    P.r(X + 1, Y + 1, W - 2, H - 2, 7);
    if (o.tail !== undefined && o.tail !== null) {
      const tx = X + o.tail;
      P.p(tx, Y + H - 1, 7); P.p(tx + 1, Y + H - 1, 7);
      P.p(tx - 1, Y + H, 0); P.p(tx, Y + H, 7); P.p(tx + 1, Y + H, 7); P.p(tx + 2, Y + H, 0);
      if (o.tailDir !== 'r') { P.p(tx - 1, Y + H + 1, 0); P.p(tx, Y + H + 1, 7); P.p(tx + 1, Y + H + 1, 0); P.p(tx - 1, Y + H + 2, 0); P.p(tx, Y + H + 2, 0); }
      else { P.p(tx, Y + H + 1, 0); P.p(tx + 1, Y + H + 1, 7); P.p(tx + 2, Y + H + 1, 0); P.p(tx + 1, Y + H + 2, 0); P.p(tx + 2, Y + H + 2, 0); }
    }
  }
  ids.forEach((id, i) => P.spr(SYM[id], SM, X + 1 + 12 * i + 2, Y + 3));
  return { w: W, h: H };
}
/** 說話者頭頂的泡泡：hx＝角色左緣，hy＝角色頂端。 */
export function talk(P, ids, hx, hy, o = {}) {
  const { w } = bubbleSize(ids.length);
  const X = o.dx !== undefined ? hx + o.dx : hx - 2;
  const Y = hy - 18;
  bubble(P, X, Y, ids, { tail: o.tail !== undefined ? o.tail : Math.min(w - 4, hx + 6 - X), tailDir: o.tailDir || 'l' });
}

// ===== 七段數字（錨點＝日誌＝空心；示意計數＝灰）=====
export const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
export const SEGR = { a: [1, 0, 7, 3], b: [6, 1, 3, 7], c: [6, 7, 3, 7], d: [1, 12, 7, 3], e: [0, 7, 3, 7], f: [0, 1, 3, 7], g: [1, 6, 7, 3] };
const SEGS = { a: [0, 0, 5, 1], b: [4, 0, 1, 5], c: [4, 4, 1, 5], d: [0, 8, 5, 1], e: [0, 4, 1, 5], f: [0, 0, 1, 5], g: [0, 4, 5, 1] };
/** style：hollow（日誌）、dim（閃動暗相，保留外框）、dots（灰點過場，連外框都改灰點）。 */
export function seg7(P, str, X, Y, style) {
  [...String(str)].forEach((ch, i) => {
    const x0 = X + i * 12;
    if (style === 'dots') { P.r(x0 + 3, Y + 6, 3, 3, 4); return; }
    const s = SEG[ch]; if (!s) return;
    const oc = style === 'dim' ? 3 : 6;
    [...s].forEach((k) => { const [a, b, w, h] = SEGR[k]; P.r(x0 + a, Y + b, w, h, oc); });
    [...s].forEach((k) => { const [a, b, w, h] = SEGR[k]; P.r(x0 + a + 1, Y + b + 1, w - 2, h - 2, 1); });
  });
}
export function seg7s(P, str, X, Y, c) {
  [...String(str)].forEach((ch, i) => { const s = SEG[ch]; if (!s) return; [...s].forEach((k) => { const [a, b, w, h] = SEGS[k]; P.r(X + i * 7 + a, Y + b, w, h, c); }); });
}

// ===== 人物 12×18 =====
const HEAD = {
  eng: {
    front: ['....kkkk....', '...kHHHHk...', '..kHHHHHHk..', '.khhhhhhhhk.', '..kssssssk..', '..ksessesk..', '..kssssssk..', '...kkkkkk...'],
    side: ['....kkkk....', '...kHHHHk...', '..kHHHHHHk..', '..khhhhhhhhk', '...kssssesk.', '...ksssssssk', '...kssssssk.', '....kkkkkk..'],
  },
  ann: {
    front: ['............', '...kkkkkk...', '..kxxxxxxk..', '.nkxxxxxxkn.', '.nkxssssxkn.', '..ksessesk..', '..kssssssk..', '...kkkkkk...'],
    side: ['............', '...kkkkk....', '..kxxxxxk...', '..kxxxxxxk..', '..kxnnsesk..', '..kxnnssssk.', '...kssssssk.', '....kkkkkk..'],
  },
};
const BODY = {
  front: ['.kcccccccck.', '.kcCccccCck.', '.kcCcaacCck.', '.kcCccccCck.', '.ksCccccCsk.', '..kppppppk..', '..kppppppk..', '..kppkkppk..', '..kppkkppk..', '.kbbbkkbbbk.'],
  side: ['...kcccccck.', '...kccCCcck.', '...kccCCcck.', '...kccCCcck.', '...kccsscck.', '...kppppppk.', '...kppppppk.', '....kppppk..', '....kppppk..', '....kbbbbbk.'],
};
const CMAP = {
  eng: { k: 0, H: 14, h: 13, s: 11, e: 0, w: 7, c: 22, C: 3, a: 7, p: 22, b: 8 },
  ann: { k: 0, x: 8, n: 5, s: 11, e: 0, w: 7, c: 23, C: 1, a: 6, p: 3, b: 1 },
};
const setRow = (g, rr, s) => { g[rr] = s.split(''); };
const POSE = {
  front: {
    idle: () => {},
    walkA: (g) => { setRow(g, 15, '..kppkkppk..'); setRow(g, 16, '..kppk.kbbk.'); setRow(g, 17, '.kbbbk..kk..'); g[12][2] = 'c'; g[11][2] = 's'; },
    walkB: (g) => { setRow(g, 15, '..kppkkppk..'); setRow(g, 16, '.kbbk.kppk..'); setRow(g, 17, '..kk..kbbbk.'); g[12][9] = 'c'; g[11][9] = 's'; },
    operate: (g) => { setRow(g, 10, '.kcCsccsCck.'); setRow(g, 12, '.kcCccccCck.'); },
    talk: (g) => { g[6][5] = 'k'; g[6][6] = 'k'; g[12][9] = 'C'; g[9][10] = 'c'; g[8][10] = 'c'; g[7][10] = 's'; g[6][10] = 'k'; g[7][11] = 'k'; g[8][11] = 'k'; g[9][11] = 'k'; },
    surprised: (g) => {
      g[4][4] = 'e'; g[4][7] = 'e'; g[6][5] = 'k'; g[6][6] = 'k'; g[12][2] = 'c'; g[12][9] = 'c';
      g[7][1] = 'c'; g[6][1] = 'c'; g[5][1] = 's'; g[7][0] = 'k'; g[6][0] = 'k'; g[5][0] = 'k'; g[4][1] = 'k';
      g[7][10] = 'c'; g[6][10] = 'c'; g[5][10] = 's'; g[7][11] = 'k'; g[6][11] = 'k'; g[5][11] = 'k'; g[4][10] = 'k';
    },
  },
  side: {
    idle: () => {},
    walkA: (g) => { setRow(g, 10, '...kcccCCck.'); setRow(g, 11, '...kccccCCk.'); setRow(g, 12, '...kcccccsk.'); setRow(g, 15, '...kppkppk..'); setRow(g, 16, '..kppk.kppk.'); setRow(g, 17, '.kbbk...kbbk'); },
    walkB: (g) => { setRow(g, 10, '...kCCcccck.'); setRow(g, 11, '...kCCcccck.'); setRow(g, 12, '...ksccccck.'); },
    operate: (g) => { setRow(g, 9, '...kcccccCCs'); setRow(g, 10, '...kcccccck.'); setRow(g, 11, '...kcccccck.'); setRow(g, 12, '...kcccccck.'); },
    talk: (g) => { g[6][9] = 'k'; setRow(g, 9, '...kcccccCCk'); setRow(g, 10, '...kcccccck.'); setRow(g, 11, '...kcccccck.'); setRow(g, 12, '...kcccccck.'); g[8][11] = 's'; },
    sit: (g) => {
      setRow(g, 9, '...kcccccCCs'); setRow(g, 10, '...kcccccck.'); setRow(g, 11, '...kcccccck.'); setRow(g, 12, '...kcccccck.');
      setRow(g, 13, '...kppppppk.'); setRow(g, 14, '...kpppppppk'); setRow(g, 15, '........kpk.'); setRow(g, 16, '........kpk.'); setRow(g, 17, '........kbbk');
    },
    crouch: (g) => {
      const head = g.slice(0, 8);
      const body = ['...kcccccCCs', '...kcccccck.', '...kcccccck.', '...kppppppk.', '..kpppppppk.', '..kbbbkpppk.', '.......kbbk.'].map((s) => s.split(''));
      const blank = '............'.split('');
      const out = [blank.slice(), blank.slice(), blank.slice(), ...head, ...body];
      for (let i = 0; i < 18; i += 1) g[i] = out[i];
    },
  },
};
export const PERSON_W = 12;
export const PERSON_H = 18;
/** who：eng／ann；view：front／side；flip＝面向左（側面）。 */
export function person(P, who, pose, view, X, Y, flip = false) {
  const g = HEAD[who][view].concat(BODY[view]).map((s) => s.split(''));
  (POSE[view][pose] || (() => {}))(g);
  const dy = pose === 'surprised' ? -1 : 0;
  P.spr(g.map((a) => a.join('')), CMAP[who], X, Y + dy, flip);
}
/** 手持物（側面）：wrench／jig／card。 */
export function held(P, item, X, Y, flip, pose) {
  const hy = pose === 'crouch' ? Y + 11 : Y + 9;
  const hx = flip ? X - 3 : X + 12;
  const o = flip ? 2 : 0;
  if (item === 'wrench') { P.r(hx, hy - 1, 3, 1, 5); P.p(hx + (flip ? 0 : 2), hy - 2, 5); P.p(hx + (flip ? 0 : 2), hy, 5); P.r(hx + (flip ? 2 : 0), hy, 1, 2, 4); }
  if (item === 'jig') {
    P.box(hx - 1 - o, hy - 3, 7, 5, 0); P.r(hx - o, hy - 2, 5, 3, 11);
    P.p(hx + 1 - o, hy - 2, 6); P.p(hx + 3 - o, hy, 6);
  }
  if (item === 'card') { P.r(hx, hy - 3, 3, 4, 7); P.p(hx + 1, hy - 2, 23); }
}
/** 頭頂 ▼ 指標（只在首次登場出現）。 */
export function pointer(P, X, Y) { P.spr(['kkkkkkk', 'kyyyyyk', '.kyyyk.', '..kyk..', '...k...'], SM, X + 2, Y - 8); }

// ===== AI 機器人 =====
const RB = {
  headF: ['.kkkkkkkkkk.', 'klllllllllek', 'klkkkkkkkklk', 'klkddddddklk', 'klkddddddklk', 'klkddddddklk', 'klkddddddklk', 'klkkkkkkkklk', 'kllllllllllk', '.kkkkkkkkkk.'],
  headS: ['.kkkkkkkk.', 'klllllllek', 'kllllkkkkk', 'kllllkdddk', 'kllllkdddk', 'kllllkdddk', 'kllllkdddk', 'kllllkkkkk', 'kllllllllk', '.kkkkkkkk.'],
  bodyF: ['....kmmk....', '..kkmmmmkk..', '.kmmmmmmmmk.', '.kmmeLLemmk.', '.kmmmmmmmmk.', '..kkkkkkkk..', '..kwk..kwk..'],
};
const RMAP = { k: 0, l: 5, e: 6, m: 4, d: 1, L: 20, w: 3 };
export const ROBOT_W = 12;
export const ROBOT_H = 19;
/** pose：idle／judge（眼燈白閃＝判一次）／wait（…）／lookL／turnL／turnR（頭部左右轉）／lookUp（抬頭）／nod／flinch。 */
export function robot(P, pose, X, Y) {
  let hx = 0; let hy = 0;
  if (pose === 'nod') hy = 2;
  if (pose === 'flinch') hy = 3;
  if (pose === 'lookUp') hy = -1;
  const by = Y + 12;
  P.spr(RB.bodyF, RMAP, X, by + (pose === 'flinch' ? 1 : 0));
  if (pose === 'turnL' || pose === 'turnR') { // 頭部左右轉：側臉（身體不動）
    const left = pose === 'turnL';
    P.r(X + 5, Y, 2, 1, 20); P.r(X + 5, Y + 1, 2, 1, 0);
    P.spr(RB.headS, RMAP, X + 1, Y + 2, left);
    P.r(X + 1 + (left ? 2 : 7), Y + 6, 1, 2, 20);
    return;
  }
  const HX = X + hx; const HY = Y + 2 + hy;
  if (pose !== 'flinch') { P.r(HX + 5, Y + hy, 2, 1, pose === 'judge' ? 21 : 20); P.r(HX + 5, Y + 1 + hy, 2, 1, 0); }
  P.spr(RB.headF, RMAP, HX, HY);
  const eyeC = pose === 'judge' ? 7 : 20;
  const E = (ex, ey, w, h) => P.r(HX + ex, HY + ey, w, h, eyeC);
  const e1 = 4; const e2 = 7;
  if (pose === 'lookUp') { E(4, 3, 1, 2); E(7, 3, 1, 2); }
  else if (pose === 'nod') { E(3, 5, 2, 1); E(7, 5, 2, 1); P.p(HX + 3, HY + 4, 1); }
  else if (pose === 'flinch') { E(4, 5, 1, 1); E(7, 5, 1, 1); }
  else if (pose === 'wait') { E(3, 5, 1, 1); E(5, 5, 1, 1); E(7, 5, 1, 1); }
  else if (pose === 'lookL') { E(3, 4, 1, 2); E(6, 4, 1, 2); }
  else { E(e1, 4, 1, 2); E(e2, 4, 1, 2); }
  if (pose === 'flinch') { P.p(HX + 13, HY + 1, 22); P.r(HX + 12, HY + 2, 3, 2, 22); }
}
