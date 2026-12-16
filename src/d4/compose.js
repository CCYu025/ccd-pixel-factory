// D4 合成器：960×540 索引緩衝區，依序疊上
//   1 背景（bg-plate）→ 2 照明（applyLighting）→ 3 環境（窗燈、水窪）→ 4 機台（送料、斜槽、轉盤、輸送帶、分揀臂、料箱）
//   → 5 螢幕與光點（B1 照片、B2 標注、資料光點）→ 6 機櫃 LED → 7 電梯廂 → 人物 → 雨絲 → 8 七段速度表
// 最後由 boot.js 用調色盤查表轉成 RGBA。每個像素都是 PALETTE 的索引；所有亂數都是種子化的整數雜湊，同一個 t 永遠得到同一張畫面。
import { BG, PALETTE, RGB, ROLE, STEEL } from '../palette-d4.js';
import { W, H, getIndices } from '../art/bg-plate.js';
import { DIM, OFF, applyLighting, getMask, ZONES } from '../art/bg-light.js';
import { rings, smallRings, stackedRings, racks, TRANSPARENT } from '../art/sprites.js';
import { createDeliveryTiming, pathLen } from './delivery.js';
import { patrolAt } from './patrol.js';
import { actorsAt } from './actors.js';
import { drawBubble, drawLamp, effectsAt, lamps, sweepPixels } from './effects.js';
import { actorFrames, drawActor, drawRobotAntenna } from './actor-sprites.js';
import { SEG } from '../pixel.js';
import { rnd } from './state.js';
import { drawPhoto, boxOf, PHOTO_KINDS } from './photos.js';
import { L, PATH_A, PATH_B, BOWL, CHUTE, TURN, BELT, ARM, BIN, SPEED_PANEL, CAR, RAIN, PUDDLE, B2_GLASS, B1_CELLS } from './layout.js';

// 相鄰遮罩像素屬於同一顆 LED，共用頻率、顏色與相位。
const rackLights = racks.map(({ w, leds }) => {
  const pending = new Set(leds);
  const groups = [];
  while (pending.size) {
    const first = pending.values().next().value;
    pending.delete(first);
    const group = [first];
    for (const p of group) {
      for (const q of [p - w, p + w, p - 1, p + 1]) if (pending.delete(q)) group.push(q);
    }
    groups.push(group);
  }
  return groups;
});

const TAU = Math.PI * 2;
const lerp = (a, b, u) => a + (b - a) * u;
const smooth = (u) => u * u * (3 - 2 * u);
const half = (t, period) => ((t / period) % 1) >= 0.5; // 一個週期的後半段為 true（週期登記在 d4-world.json 的 flicker）

// ---------- OKLab（只用來造「亮一階」對照表）----------
function toLab(hex) {
  const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const r = lin(parseInt(hex.slice(1, 3), 16)); const g = lin(parseInt(hex.slice(3, 5), 16)); const b = lin(parseInt(hex.slice(5, 7), 16));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const LABS = BG.map(toLab);
/** 每個背景色的「亮一階」：亮度高一點點（OKLab L +0.03～+0.12）且色相最近的背景色；找不到就是自己。雨絲與漣漪用它，對比很低。 */
const LIGHTEN = BG.map((_, i) => {
  let best = i; let bd = Infinity;
  for (let k = 0; k < BG.length; k += 1) {
    const dl = LABS[k][0] - LABS[i][0];
    if (dl < 0.03 || dl > 0.12) continue;
    const d = Math.hypot(LABS[k][1] - LABS[i][1], LABS[k][2] - LABS[i][2]) + dl;
    if (d < bd) { bd = d; best = k; }
  }
  return best;
});

// 保留原素材的輪廓與紋理，將雜色收斂成物件灰。燈下只提高亮面的色階。
const steelStart = PALETTE.indexOf(STEEL[0]);
const ringColors = PALETTE.map((hex) => {
  const lightness = toLab(hex)[0];
  const shade = Math.min(5, Math.max(0, Math.floor((lightness - 0.28) * 12)));
  return [steelStart + 4 + shade, steelStart + 4 + shade + Number(shade >= 2)];
});
// 20×12 轉盤環共用的迎光上緣，座標固定在精靈圖上。
const ringHighlights = new Map([
  [8, steelStart + STEEL.indexOf('#a9aeb8')],
  [9, steelStart + STEEL.indexOf('#d3d4de')],
]);

export function createCompositor({ doc, world }) {
  const seed = doc.seed;
  const rackRows = L.racks.map((rect, i) => {
    const sprite = racks[i % racks.length];
    const width = rect.x1 - rect.x0;
    const flip = i >= racks.length;
    return Array.from({ length: sprite.h }, (_, y) => Uint8Array.from({ length: width }, (_, x) => {
      const sx = Math.floor(x * sprite.w / width);
      return sprite.indices[y * sprite.w + (flip ? sprite.w - 1 - sx : sx)];
    }));
  });
  const M = doc.machine; const TL = world.timeline;
  const { exists, arrivals, spawnEvery, LEN_A, LEN_B, T_DATA, T_ANNOTATE_DATA, imageTravel, imageArrivals, photoIndex } = createDeliveryTiming(doc, TL);
  const FLK = doc.flicker;
  const base = getIndices();
  const mask = getMask();
  const zoneId = Object.fromEntries(ZONES.map((z) => [z.key, z.id]));
  const litCache = new Map();
  const photos = new Map();
  const photo = (buf, box, kind, jx, jy) => {
    const w = box.x1 - box.x0;
    const h = box.y1 - box.y0;
    let cached = photos.get(box);
    if (!cached) {
      const indices = new Uint8Array(w * h);
      const rows = Array.from({ length: h }, (_, y) => indices.subarray(y * w, (y + 1) * w));
      cached = { indices, rows };
      photos.set(box, cached);
    }
    if (cached.kind !== kind || cached.jx !== jx || cached.jy !== jy) {
      drawPhoto(cached.indices, w, { x: 0, y: 0, w, h }, kind, jx, jy);
      Object.assign(cached, { kind, jx, jy });
    }
    for (let y = 0; y < h; y++) buf.set(cached.rows[y], (box.y0 + y) * W + box.x0);
  };
  const lit = (state) => {
    let a = litCache.get(state);
    if (!a) {
      a = applyLighting(base, doc.states[state].lights);
      litCache.set(state, a);
    }
    return a;
  };

  // ---------- 零件生命週期（以動作時鐘 m 計；每顆零件從送料盤出生）----------
  const D1 = M.spiralSec; const D2 = D1 + M.chuteSec; const RIDE = M.rideTurns * M.turntablePeriod;
  const D3 = D2 + RIDE; const D4 = D3 + M.transferSec; const D5 = D4 + M.beltSec; const DROP = 0.65 * M.armSec;
  // 零件是否存在：用黃金比例的低差異序列，讓稀疏時零件均勻分布（不會一團一團）；密度 1 時全部存在
  const isNg = (j) => rnd(seed, j, 2) < M.defectRate;
  const partsAt = (m, from, to) => { // 年齡落在 [from, to) 的存在零件
    const out = [];
    for (let j = Math.ceil((m - to) / spawnEvery); j <= Math.floor((m - from) / spawnEvery); j += 1) {
      const age = m - j * spawnEvery;
      if (age >= from && age < to && exists(j)) out.push({ j, age });
    }
    return out;
  };
  const pathLengths = new Map([CHUTE, PATH_A, PATH_B, doc.e21?.imagePath].filter(Boolean).map((path) => [path, pathLen(path)]));
  const polyAt = (P, u) => {
    let d = Math.max(0, Math.min(1, u)) * pathLengths.get(P);
    for (let i = 1; i < P.length; i += 1) { const sl = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); if (d <= sl || i === P.length - 1) { const k = sl ? Math.min(1, d / sl) : 0; return [lerp(P[i - 1][0], P[i][0], k), lerp(P[i - 1][1], P[i][1], k)]; } d -= sl; }
    return P[P.length - 1];
  };

  // ---------- 環境：窗燈 ----------
  const windows = (() => {
    const r = L.skyline; const seen = new Uint8Array(W * H); const comps = [];
    for (let y = r.y0; y < r.y1; y += 1) for (let x = r.x0; x < r.x1; x += 1) {
      const p = y * W + x;
      if (seen[p] || LABS[base[p]][0] < 0.55) continue;
      const stack = [p]; seen[p] = 1; const px = [];
      while (stack.length) {
        const q = stack.pop(); px.push(q); const qx = q % W; const qy = (q / W) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = qx + dx; const ny = qy + dy;
          if (nx < r.x0 || nx >= r.x1 || ny < r.y0 || ny >= r.y1) continue;
          const n = ny * W + nx; if (seen[n] || LABS[base[n]][0] < 0.55) continue; seen[n] = 1; stack.push(n);
        }
      }
      if (px.length >= 4 && px.length <= 80) comps.push(px);
    }
    const order = comps.map((c, i) => [rnd(seed, i, 30), i]).sort((a, b) => a[0] - b[0]).slice(0, doc.ambient.windowCandidates).map((e) => comps[e[1]]);
    return order;
  })();

  // ---------- 一幀 ----------
  function render(t, { omitParts = false, omitActors = false, omitEffects = false, effectTime = t } = {}) {
    const S = world.at(t);
    const st = S.state; const m = S.m;
    const effects = omitEffects ? null : effectsAt(effectTime, world);
    const buf = lit(st).slice();
    const set = (x, y, c) => { if (x >= 0 && x < W && y >= 0 && y < H) buf[y * W + x] = c; };
    const fill = (x, y, w, h, c) => { for (let j = y; j < y + h; j += 1) for (let i = x; i < x + w; i += 1) set(i, j, c); };
    const info = { t, state: st, segId: S.segId, speedText: S.speedText, cells: new Array(B1_CELLS.length).fill(null), dots: 0, tableParts: 0, beat: S.e21?.beat };

    // 3a 窗燈：一次一格，分兩階慢慢亮或滅
    {
      const A = doc.ambient; const n = windows.length; const K = Math.floor(t / A.windowEvery); const r = Math.floor(K / n); const q = K - r * n;
      for (let p = 0; p < n; p += 1) {
        const eRound = q >= p ? r : r - 1;
        if (eRound < 0) continue;
        const age = t - (eRound * n + p) * A.windowEvery;
        const off = eRound % 2 === 0;
        const lvl = age < A.windowFade / 2 ? 1 : (off ? 2 : 0);
        if (lvl === 0) continue;
        const T = lvl === 1 ? DIM : OFF;
        for (const px of windows[p]) buf[px] = T[buf[px]];
      }
    }
    // 3c 水窪漣漪：1–2 像素
    {
      const A = doc.ambient;
      for (let s = 0; s < A.puddleSlots; s += 1) {
        const P = lerp(A.puddlePeriod[0], A.puddlePeriod[1], rnd(seed, s, 20)); const o = rnd(seed, s, 23) * P;
        const k = Math.floor((t + o) / P); const age = t + o - k * P;
        if (age >= A.rippleSec) continue;
        const x = PUDDLE.x0 + Math.floor(rnd(seed, s * 131 + k, 21) * (PUDDLE.x1 - PUDDLE.x0)); const y = PUDDLE.y0 + Math.floor(rnd(seed, s * 131 + k, 22) * (PUDDLE.y1 - PUDDLE.y0));
        const px = (xx, yy) => { if (xx >= 0 && xx < W && yy >= 0 && yy < H) buf[yy * W + xx] = LIGHTEN[buf[yy * W + xx]]; };
        if (age < A.rippleSec / 2) px(x, y); else { px(x - 1, y); px(x + 1, y); }
      }
    }

    // 4a 送料盤微震：盤體下半部整塊下移 1 像素（只在運轉與降速）
    if (st !== 'stop' && half(m, FLK.feederShake)) {
      const b = BOWL.body;
      for (let y = b.y1 - 1; y > b.y0; y -= 1) for (let x = b.x0; x < b.x1; x += 1) buf[y * W + x] = buf[(y - 1) * W + x];
    }
    // 4b 輸送帶履帶紋路
    {
      const span = BELT.x1 - BELT.x0; const speed = span / M.beltSec; const ofs = Math.floor(m * speed);
      for (let i = 0; i * M.beltTickGap < span + M.beltTickGap; i += 1) {
        const x = BELT.x0 + ((i * M.beltTickGap + ofs) % span);
        for (let y = BELT.strip.y0 + 1; y < BELT.strip.y1 - 1; y += 1) set(x, y, 4);
      }
    }
    // 4c 零件
    const part = (x, y, id, variants = smallRings) => {
      if (omitParts) return;
      const sprite = variants[Math.floor(rnd(seed, id, 9) * variants.length)];
      const px = Math.round(x) - (sprite.w >> 1); const py = Math.round(y) - (sprite.h >> 1);
      // 用工件上方的固定光錐範圍選色，停機時保留同一組工件色階。
      const light = mask[(Math.round(y) - 16) * W + Math.round(x)];
      const underCone = light >= zoneId['1F-cone1'] && light <= zoneId['1F-cone5'];
      for (let sy = 0; sy < sprite.h; sy += 1) for (let sx = 0; sx < sprite.w; sx += 1) {
        const p = sy * sprite.w + sx;
        const color = sprite.indices[p];
        if (color === TRANSPARENT) continue;
        const highlight = underCone && variants === rings ? ringHighlights.get(p) : undefined;
        set(px + sx, py + sy, highlight ?? ringColors[color][Number(underCone)]);
      }
    };
    for (const { j, age } of partsAt(m, 0, D1)) {
      const u = age / D1; const psiEnd = 0.9; const psi = psiEnd - TAU * 1.25 * (1 - u); const R = 0.45 + 0.55 * u;
      part(BOWL.cx + BOWL.rx * R * Math.cos(psi), BOWL.cy + BOWL.ry * R * Math.sin(psi) - u * 2, j);
    }
    for (const { j, age } of partsAt(m, D1, D2)) { const [x, y] = polyAt(CHUTE, (age - D1) / M.chuteSec); part(x, y, j); }
    // 轉盤：勻速旋轉，零件隨盤
    const table = partsAt(m, D2, D3).map(({ j, age }) => {
      const angle = Math.PI + TAU * (age - D2) / M.turntablePeriod;
      return { j, x: TURN.cx + TURN.a * Math.cos(angle), y: TURN.cy + TURN.b * Math.sin(angle) };
    });
    table.sort((a, b) => a.y - b.y);
    for (const p of table) part(p.x, p.y, p.j, rings);
    info.tableParts = table.length;
    // 轉盤 → 輸送帶 → 分揀臂
    for (const { j, age } of partsAt(m, D3, D4)) { const u = (age - D3) / M.transferSec; part(lerp(TURN.cx + TURN.a, BELT.x0, u), lerp(TURN.cy, BELT.y, u) - Math.sin(u * Math.PI) * 4, j); }
    for (const { j, age } of partsAt(m, D4, D5)) part(lerp(BELT.x0, BELT.x1, (age - D4) / M.beltSec), BELT.y, j);
    // 分揀臂：靜止在待命位，有零件到達時伸到皮帶尾端夾起、擺到料箱上方放下、回位
    let tip = ARM.rest; let held = null; let falling = null;
    const act = partsAt(m, D5, D5 + M.armSec)[0];
    if (act) {
      const f = (act.age - D5) / M.armSec; const target = isNg(act.j) ? ARM.ng : ARM.ok;
      const mix = (a, b, u) => [lerp(a[0], b[0], smooth(u)), lerp(a[1], b[1], smooth(u))];
      if (f < 0.25) { tip = mix(ARM.rest, ARM.pick, f / 0.25); held = f > 0.2 ? [tip[0], tip[1] + 3] : [BELT.x1, BELT.y]; }
      else if (f < 0.65) { tip = mix(ARM.pick, target, (f - 0.25) / 0.4); held = [tip[0], tip[1] + 3]; }
      else if (f < 0.8) { tip = target; falling = { u: (f - 0.65) / 0.15, target }; }
      else tip = mix(target, ARM.rest, (f - 0.8) / 0.2);
    }
    {
      // 臂（兩像素粗的桿）與抓手
      const [px0, py0] = ARM.pivot; const [tx, ty] = tip; const n = Math.max(Math.abs(tx - px0), Math.abs(ty - py0));
      for (let i = 0; i <= n; i += 1) { const x = Math.round(lerp(px0, tx, i / n)); const y = Math.round(lerp(py0, ty, i / n)); set(x, y, 33); set(x, y + 1, 27); set(x + 1, y, 33); }
      fill(Math.round(tx) - 1, Math.round(ty) - 1, 3, 3, 27); set(Math.round(tx), Math.round(ty), 55);
      fill(px0 - 2, py0 - 2, 5, 5, 27); set(px0, py0, 47);
      if (held) part(held[0], held[1], act.j);
      if (falling) part(falling.target[0], lerp(falling.target[1] + 3, BIN.ok.floor - 4, falling.u), act.j);
    }
    // 料箱：逐漸堆高（循環開始歸零）
    {
      const [k] = [Math.floor(t / TL.C)]; const mStart = k * TL.Mc; const cnt = { ok: 0, ng: 0 };
      for (let j = Math.ceil((mStart - D5 - DROP) / spawnEvery); j <= Math.floor((m - D5 - DROP) / spawnEvery); j += 1) {
        if (j * spawnEvery + D5 + DROP < mStart || !exists(j)) continue;
        cnt[isNg(j) ? 'ng' : 'ok'] += 1;
      }
      info.bins = cnt;
      for (const key of ['ok', 'ng']) {
        const b = BIN[key]; const rows = Math.min(M.binRows[key], Math.floor(cnt[key] / M.binPerRow[key]));
        for (let r = 0; r < rows; r += 1) {
          const wd = (b.x1 - b.x0) - 6 * r - 8; const x0 = b.x0 + 4 + 3 * r;
          for (let i = 6; i + 6 <= wd; i += 12) part(x0 + i, b.floor + 1 - 2 * r, r * 16 + i, stackedRings);
        }
      }
      // 不良品箱前板的打叉（暗紅）
      for (let i = 0; i < 5; i += 1) { set(847 + i, 214 + i, ROLE.ngDark); set(851 - i, 214 + i, ROLE.ngDark); }
    }

    if (S.e21?.jig) {
      const { x, y } = doc.e21.jig;
      fill(x, y, 6, 2, steelStart + 4);
      fill(x + 1, y - 1, 4, 1, steelStart + 7);
    }

    // 5a B1 螢幕牆：每拍一張，最舊的一格換新圖；停機時整面不顯示（保持 OFF 的背景）
    const tE = doc.e21 ? 0 : TL.lastStopEnd(t); const mE = TL.motion(tE);
    if (st !== 'stop') {
      const earliest = doc.e21 ? Math.max(mE, m - spawnEvery * B1_CELLS.length * 6) : mE;
      const done = arrivals(earliest, m).filter((a) => a.tA <= t && a.tA >= tE);
      done.forEach((a, s) => {
        const slot = doc.e21 ? photoIndex(a.j) : s;
        info.cells[((slot % B1_CELLS.length) + B1_CELLS.length) % B1_CELLS.length] = a.j;
      });
      info.cells.forEach((j, c) => {
        if (j === null) return; const g = B1_CELLS[c];
        photo(buf, g, Math.floor(rnd(seed, j, 3) * PHOTO_KINDS), Math.floor(rnd(seed, j, 4) * 7) - 3, Math.floor(rnd(seed, j, 5) * 5) - 2);
      });
    }
    // 5b 資料光點（1F → B1）：每拍一個，沿管線下行
    const dot = (x, y) => { set(x, y, 55); set(x - 1, y, 53); set(x + 1, y, 53); set(x, y - 1, 53); set(x, y + 1, 53); };
    if (st !== 'stop') {
      for (const a of arrivals(m, m)) {
        if (!(a.tL <= t && t < a.tA && a.tL >= tE)) continue;
        const [x, y] = polyAt(PATH_A, (m - a.mL) / T_DATA); dot(Math.round(x), Math.round(y)); info.dots += 1;
      }
    }
    if (doc.e21) for (const { from, to } of imageArrivals(t, t)) {
      if (from < 0 || t >= to) continue;
      const [x, y] = polyAt(doc.e21.imagePath, (t - from) / imageTravel);
      dot(Math.round(x), Math.round(y));
      info.dots += 1;
    }
    // 5c B2 標注螢幕：照片 → 黃色標注框 → 換下一張
    {
      const A = doc.annotate; const c = Math.floor(t / A.period); const local = t - c * A.period; const g = B2_GLASS;
      const rect = { x: g.x0, y: g.y0, w: g.x1 - g.x0, h: g.y1 - g.y0 }; const rawX = Math.floor(rnd(seed, c, 6) * 9) - 4;
      // 交替使用奇偶偏移，讓相鄰兩張照片即使抽到相同種別也會換圖。
      const jx = (rawX & 1) === (c & 1) ? rawX : rawX + (rawX === 4 ? -1 : 1);
      const jy = Math.floor(rnd(seed, c, 7) * 3) - 1;
      photo(buf, g, Math.floor(rnd(seed, c, 8) * PHOTO_KINDS), jx, jy);
      info.b2 = { c, box: local >= A.boxAt };
      if (local >= A.boxAt) {
        const b = boxOf(rect, jx, jy);
        const edge = (x, y) => { if (x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h) buf[y * W + x] = 52; };
        for (let i = 0; i < b.w; i += 1) { edge(b.x + i, b.y); edge(b.x + i, b.y + b.h - 1); }
        for (let j2 = 0; j2 < b.h; j2 += 1) { edge(b.x, b.y + j2); edge(b.x + b.w - 1, b.y + j2); }
      }
      // B2 → B3 光點（標注完成的資料）
      const k = Math.floor((t - A.dotOffset) / A.dotEvery); const age = t - A.dotOffset - k * A.dotEvery; const dur = T_ANNOTATE_DATA;
      if (age >= 0 && age < dur) { const [x, y] = polyAt(PATH_B, age / dur); dot(Math.round(x), Math.round(y)); info.dots += 1; }
    }

    // 6 B3 機櫃 LED：每顆自己的週期，≤ 2 次／秒
    {
      const periods = doc.racks.ledPeriods;
      L.racks.forEach((rk, ri) => {
        const rack = racks[ri % racks.length];
        const width = rk.x1 - rk.x0;
        const flip = ri >= racks.length;
        for (const [y, row] of rackRows[ri].entries()) buf.set(row, (rk.y0 + y) * W + rk.x0);
        rackLights[ri % racks.length].forEach((pixels, k) => {
          const id = ri * rack.w * rack.h + k;
          const P = periods[Math.floor(rnd(seed, id, 40) * periods.length)];
          if (!half(t + rnd(seed, id, 41) * P, P)) return;
          const color = rnd(seed, id, 42) < 0.5 ? 42 : 37;
          for (const p of pixels) {
            const x = p % rack.w;
            const sx = flip ? rack.w - 1 - x : x;
            const offset = Math.ceil(sx * width / rack.w);
            if (Math.floor(offset * rack.w / width) === sx) set(rk.x0 + offset, rk.y0 + Math.floor(p / rack.w), color);
          }
        });
      });
    }

    if (effects?.beacon) for (const p of sweepPixels(effects.beacon)) buf[p] = ROLE.sweepRed;

    // 7 透明電梯廂
    {
      const patrol = patrolAt(t, doc);
      const bottom = Math.round(patrol?.carY ?? CAR.y1);
      const c = { ...CAR, y0: bottom - (CAR.y1 - CAR.y0), y1: bottom };
      info.carBottom = bottom;
      fill(c.x0, c.y0, c.x1 - c.x0, 2, 32); fill(c.x0, c.y1 - 2, c.x1 - c.x0, 2, 32); fill(c.x0, c.y0, 2, c.y1 - c.y0, 32); fill(c.x1 - 2, c.y0, 2, c.y1 - c.y0, 32);
      fill(c.x0 + 2, c.y0 + 2, c.x1 - c.x0 - 4, 1, 36); fill(c.x0 + 10, c.y0 + 3, c.x1 - c.x0 - 20, 1, 53);
      fill(c.x0 + 2, c.y1 - 3, c.x1 - c.x0 - 4, 1, 36);
    }

    // 人物在設備前景，速度表在人物前景。
    if (!omitActors) for (const actor of actorsAt(t, doc).sort((a, b) => Number(a.id === 'eng') - Number(b.id === 'eng'))) {
      const frame = actorFrames[doc.actors.definitions[actor.id].atlas][actor.floor][actor.frame];
      drawActor(set, actor, frame);
      if (actor.antenna) drawRobotAntenna(set, actor, doc.e21.processing.antenna);
    }


    // 雨絲在人物前景。雨：天空帶低對比雨絲，只做位移
    {
      const A = doc.ambient; const band = RAIN.y1 - RAIN.y0 + A.rainLen;
      for (let i = 0; i < A.rainStreaks; i += 1) {
        const x = Math.floor(rnd(seed, i, 10) * W);
        const v = lerp(A.rainSpeed[0], A.rainSpeed[1], rnd(seed, i, 11));
        const y0 = ((rnd(seed, i, 12) * band + v * t) % band) - A.rainLen + RAIN.y0;
        for (let k = 0; k < A.rainLen; k += 1) {
          const y = Math.floor(y0) + k; if (y < RAIN.y0 || y >= RAIN.y1) continue;
          const p = y * W + x; const color = buf[p]; const lighter = LIGHTEN[color];
          if (LABS[color][0] <= 0.5 && LABS[lighter][0] <= 0.52) buf[p] = lighter;
        }
      }
    }
    // 8 七段速度表：亮 segOn、暗 segOff；停機時整組熄滅（全部 segOff）
    {
      const P = SPEED_PANEL; const w = P.digits * P.dw + (P.digits - 1) * P.gap + 2 * P.pad; const h = P.dh + 2 * P.pad;
      fill(P.x, P.y, w, h, 25); fill(P.x + 1, P.y + 1, w - 2, h - 2, 0);
      const text = S.speedText;
      for (let d = 0; d < P.digits; d += 1) {
        const lit7 = text === null ? '' : (SEG[text[d]] || '');
        const ox = P.x + P.pad + d * (P.dw + P.gap); const oy = P.y + P.pad;
        for (const k of 'abcdefg') {
          const [a, b, sw, sh] = DIGIT[k];
          fill(ox + a, oy + b, sw, sh, lit7.includes(k) ? ROLE.segOn : ROLE.segOff);
        }
      }
    }
    for (const floor of effects?.dimFloors ?? []) {
      const neon = L.neon[floor];
      const id = zoneId[floor + '-neon'];
      for (let y = neon.y0; y < neon.y1; y++) for (let x = neon.x0; x < neon.x1; x++) {
        const p = y * W + x;
        if (mask[p] === id) buf[p] = DIM[buf[p]] ?? buf[p];
      }
    }

    if (effects) {
      for (const [floor, rect] of Object.entries(lamps)) {
        drawLamp(set, rect, effects.beacon?.floor === floor, effects.beacon?.frame);
      }
    }
    if (effects?.roof) drawLamp(set, L.roofLamp, true);
    if (effects?.bubble) drawBubble(set, effects.bubble);
    return { indices: buf, info };
  }
  return { render, info: { windows: windows.length, windowPixels: windows, lenA: LEN_A, lenB: LEN_B, tData: T_DATA, D: { D1, D2, D3, D4, D5 } } };
}

// 七段字的線段矩形（6×11，線寬 2；每個線段至少有一個只被它自己覆蓋的探測點，decode 用）
export const DIGIT = { a: [1, 0, 4, 2], b: [4, 1, 2, 5], c: [4, 5, 2, 5], d: [1, 9, 4, 2], e: [0, 5, 2, 5], f: [0, 1, 2, 5], g: [1, 4, 4, 2] };
export const DIGIT_PROBE = { a: [2, 0], b: [5, 2], c: [5, 8], d: [2, 10], e: [0, 8], f: [0, 2], g: [2, 5] };
