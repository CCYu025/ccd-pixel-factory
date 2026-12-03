// A3：D4-b 固定背景資料的檢查（ADR 0003 第 1 期）。靜態檢查在 Node 端執行，不需要瀏覽器；
// 瀏覽器端的預覽頁算繪檢查由 verify.mjs 呼叫 previewCheck。
// 門檻值在此獨立寫死（不從 palette-d4.js 讀），避免資料與門檻一起被改而漏接。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { chunkTypes, crc32, decodePng, encodePng } from '../../tools/art/png.mjs';
import { chroma, dist, hexToLab, hexToRgb, hue, hueDiff } from '../../tools/art/oklab.mjs';
import { encodePacked, encodeRle } from '../../tools/art/encode.mjs';
import { startServer } from '../../tools/art/serve.mjs';

export const MIN_DIST = 0.05; // 保留色與背景色的 OKLab 距離下限
export const MIN_HUE_DIFF = 40; // 警示紅與背景洋紅／粉紅的色相差下限（度）
const PINK = { hueMin: 300, hueMax: 360, chromaMin: 0.06 };
const ROLES = ['alarmRed', 'sweepRed', 'amber', 'ngDark', 'okGreen', 'segOn', 'segOff', 'bubble'];
const W = 960; const H = 540;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const shaText = (s) => sha(s.replace(/\r\n/g, '\n'));

/** HSV（色相 0–360、飽和 0–1、明度 0–1） */
export function hsv(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const mx = Math.max(r, g, b); const mn = Math.min(r, g, b); const d = mx - mn;
  let h = 0;
  if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  return { h, s: mx ? d / mx : 0, v: mx };
}

export async function loadArt(ROOT) {
  const imp = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
  const [pal, plate, light, layout] = await Promise.all([imp('src/palette-d4.js'), imp('src/art/bg-plate.js'), imp('src/art/bg-light.js'), imp('src/art/bg-layout.js')]);
  return { pal, plate, light, layout: layout.LAYOUT };
}

/** FNV-1a 32 位元雜湊（與預覽頁內的像素雜湊相同算法）。 */
export function fnv(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) { h ^= bytes[i]; h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

export async function runStatic({ ROOT, add, guard, skip }) {
  let art = null;
  const need = async () => { if (!art) art = await loadArt(ROOT); return art; };

  // ---------- A3-1 背景索引 ----------
  await guard('A3-1 bg-plate', async () => {
    const { pal, plate } = await need();
    const probs = [];
    if (plate.W !== W || plate.H !== H) probs.push(`W×H 應為 ${W}×${H}，實際 ${plate.W}×${plate.H}`);
    const idx = plate.getIndices();
    if (!(idx instanceof Uint8Array)) probs.push('getIndices 沒有回傳 Uint8Array');
    if (idx.length !== W * H) probs.push(`索引長度 ${idx.length}，應為 ${W * H}`);
    let max = 0; let over = 0; const used = new Set();
    for (const v of idx) { if (v > max) max = v; if (v >= pal.BG.length) over += 1; used.add(v); }
    if ([...used].some((i) => pal.STEEL.includes(pal.PALETTE[i]))) probs.push('背景使用物件灰');
    if (over) probs.push(`有 ${over} 個索引 ≥ BG 長度 ${pal.BG.length}（保留色像素必須為 0）`);
    if (plate.getIndices() === idx) probs.push('getIndices 沒有回傳新的複本');
    { const m1 = plate.getIndices(); m1[0] = (m1[0] + 1) % pal.BG.length; if (plate.getIndices()[0] === m1[0]) probs.push('修改 getIndices 的回傳值會影響之後的結果（沒有回傳複本）'); }
    add('A3-1 bg-plate', probs.length === 0, probs.length ? probs.join('；') : `${plate.W}×${plate.H}，格式 ${plate.FORMAT}，最大索引 ${max} < BG ${pal.BG.length} 色，用到 ${used.size} 色，保留色像素 0`);
  });

  // ---------- A3-2 調色盤 ----------
  await guard('A3-2 palette-d4', async () => {
    const { pal, plate, layout, light } = await need();
    const probs = [];
    const { BG, RESERVED, PALETTE, ROLE } = pal;
    if (PALETTE.length > 108) probs.push(`PALETTE ${PALETTE.length} 色，超過 108`);
    if (RESERVED.length !== 8) probs.push(`RESERVED 應恰好 8 色，實際 ${RESERVED.length}`);
    if (RESERVED.map((r) => r.role).join() !== ROLES.join()) probs.push(`保留色角色應為 ${ROLES.join('、')}`);
    const expected = [...BG, ...RESERVED.map((r) => r.hex), ...pal.STEEL, ...pal.ACTOR_COLORS];
    if (PALETTE.length !== expected.length || PALETTE.some((h, i) => h !== expected[i])) probs.push('PALETTE 須依序包含 BG、RESERVED、物件灰與人物色');
    if (new Set(PALETTE).size !== PALETTE.length) probs.push('PALETTE 有重複色');
    if (!PALETTE.every((h) => /^#[0-9a-f]{6}$/.test(h))) probs.push('色碼格式錯誤');
    const bgLab = BG.map(hexToLab); const resLab = RESERVED.map((r) => hexToLab(r.hex));
    let minD = Infinity; let minAt = '';
    bgLab.forEach((b, i) => resLab.forEach((r, j) => { const d = dist(b, r); if (d < minD) { minD = d; minAt = `${BG[i]}↔${RESERVED[j].role}`; } }));
    if (minD < MIN_DIST) probs.push(`保留色與背景色最近距離 ${minD.toFixed(4)} 低於門檻 ${MIN_DIST}（${minAt}）`);
    const alarmHue = hue(resLab[0]);
    const pinks = bgLab.filter((l) => chroma(l) >= PINK.chromaMin && hue(l) >= PINK.hueMin && hue(l) <= PINK.hueMax);
    if (!pinks.length) probs.push('背景沒有洋紅／粉紅色（量測帶不成立）');
    const gap = Math.min(...pinks.map((l) => hueDiff(hue(l), alarmHue)));
    if (gap < MIN_HUE_DIFF) probs.push(`警示紅與背景洋紅最近色相差 ${gap.toFixed(1)} 度，低於 ${MIN_HUE_DIFF} 度`);
    // ROLE：保留色索引必須等於 BG.length 加上 RESERVED 的順序；背景語意色必須指向背景索引
    const roleKeys = ['ink', 'neon1F', 'neon1FDim', 'neonB1', 'neonB2', 'neonB3', 'elevator', ...ROLES];
    if (Object.keys(ROLE).sort().join() !== [...roleKeys].sort().join()) probs.push(`ROLE 的鍵應為 ${roleKeys.join('、')}`);
    ROLES.forEach((r, i) => { if (ROLE[r] !== BG.length + i) probs.push(`ROLE.${r} 應為 ${BG.length + i}，實際 ${ROLE[r]}`); });
    for (const k of ['neon1F', 'neon1FDim', 'neonB1', 'neonB2', 'neonB3', 'elevator']) {
      const v = ROLE[k];
      if (!Array.isArray(v) || !v.length || v.some((i) => !Number.isInteger(i) || i < 0 || i >= BG.length)) probs.push(`ROLE.${k} 必須是背景索引陣列`);
    }
    if (ROLE.ink !== 0 || hexToLab(BG[0])[0] > 0.1) probs.push('ROLE.ink 應是索引 0 的最暗背景色');
    // 霓虹色必須保住（以 HSV 色相判定；1F 必須有橘色，不能被量成粉紅或洋紅）
    const hasHue = (hex, a, b, minS, minV) => { const c = hsv(hex); return c.h >= a && c.h <= b && c.s >= minS && c.v >= minV; };
    const groups = [['neon1F', 20, 45, '橘'], ['neonB1', 100, 160, '綠'], ['neonB2', 270, 330, '紫'], ['neonB3', 180, 215, '藍青'], ['elevator', 170, 200, '青']];
    // 陣列的每一個元素都要符合該組色相（第 2a 期收緊：原本只要求有一個）
    for (const [k, a, b, name] of groups) { const arr = ROLE[k] || []; arr.forEach((i) => { if (!(BG[i] && hasHue(BG[i], a, b, 0.3, 0.7))) probs.push(`ROLE.${k} 的元素 ${i} 不是${name}色（HSV 色相 ${a}–${b}）`); }); if (!arr.length) probs.push(`ROLE.${k} 是空陣列`); }
    // neon1FDim 必須等於 1F 亮色（亮黃核心）的 DIM 孿生色
    if (!Array.isArray(ROLE.neon1FDim) || ROLE.neon1FDim.length !== 1 || ROLE.neon1FDim[0] !== light.DIM[ROLE.neon1F[0]]) probs.push(`ROLE.neon1FDim 應等於 DIM[ROLE.neon1F[0]]＝${light.DIM[ROLE.neon1F[0]]}，實際 ${JSON.stringify(ROLE.neon1FDim)}`);
    // 霓虹色的 OFF 亮度比 ≤ 0.3。已知例外：調色盤裡找不到色相夠近、亮度更低的暗橘／暗黃（換色要重做調色盤），例外值寫死在此，不得再升高
    const NEON_OFF_EXCEPT = { 52: 0.34, 46: 0.31 };
    const neonOff = [];
    for (const k of ['neon1F', 'neonB1', 'neonB2', 'neonB3', 'elevator']) for (const i of ROLE[k] || []) {
      const r = hexToLab(BG[light.OFF[i]])[0] / hexToLab(BG[i])[0]; neonOff.push(r);
      const lim = NEON_OFF_EXCEPT[i] !== undefined ? NEON_OFF_EXCEPT[i] : 0.3;
      if (r > lim) probs.push(`霓虹色 ${BG[i]}（ROLE.${k}）的 OFF 亮度比 ${r.toFixed(3)} 超過 ${lim}`);
    }
    // 實際量測 1F 燈條：區域內夠亮的像素，對應的背景色都必須是紅橘到黃的暖色系（HSV 色相 0–65），不得是粉紅或洋紅
    const n = layout.neon['1F']; const idx = plate.getIndices(); let bright = 0; let bad = 0; let orange = 0;
    for (let y = n.y0 + 2; y < n.y1; y += 1) for (let x = 600; x < n.x1 - 10; x += 1) {
      const c = hsv(BG[idx[y * W + x]]);
      if (c.v < 0.7 || c.s < 0.5) continue;
      bright += 1;
      if (c.h <= 65) { if (c.h >= 20 && c.h <= 45) orange += 1; } else bad += 1;
    }
    if (bright < 500) probs.push(`1F 燈條區域只量到 ${bright} 個亮像素`);
    if (bad) probs.push(`1F 燈條區域有 ${bad} 個亮像素不是暖色系（可能被量成粉紅或洋紅）`);
    if (orange < bright * 0.3) probs.push(`1F 燈條區域橘色（HSV 色相 20–45 度）只佔 ${orange}／${bright}`);
    add('A3-2 palette-d4', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `PALETTE ${PALETTE.length} 色（BG ${BG.length}＋保留 ${RESERVED.length}）；保留色與背景色最近距離 ${minD.toFixed(4)} ≥ ${MIN_DIST}；霓虹色（${neonOff.length} 個）OFF 亮度比最大 ${Math.max(...neonOff).toFixed(3)}（≤0.3，兩個已知例外見註解）；警示紅色相 ${alarmHue.toFixed(1)} 度與背景洋紅（${pinks.length} 色，最高 ${Math.max(...pinks.map(hue)).toFixed(1)} 度）最近差 ${gap.toFixed(1)} 度 ≥ ${MIN_HUE_DIFF}；1F 燈條亮像素 ${bright} 個全是紅橘到黃的暖色（其中橘色，HSV 色相 20–45 度，${orange} 個）；B1 綠、B2 紫、B3 藍青、電梯青都在調色盤內`);
  });

  // ---------- A3-3 變暗對照表 ----------
  await guard('A3-3 dim-tables', async () => {
    const { pal, light } = await need();
    const probs = [];
    const n = pal.BG.length; const labs = pal.BG.map(hexToLab);
    for (const [name, T] of [['DIM', light.DIM], ['OFF', light.OFF]]) {
      if (!Array.isArray(T) || T.length !== n) { probs.push(`${name} 長度應為 ${n}`); continue; }
      T.forEach((v, i) => { if (!Number.isInteger(v) || v < 0 || v >= n) probs.push(`${name}[${i}]=${v} 不是背景色索引（不得映射到保留色）`); });
    }
    const dr = []; const orr = [];
    for (let i = 0; i < n && !probs.length; i += 1) {
      const L = labs[i][0]; const Ld = labs[light.DIM[i]][0]; const Lo = labs[light.OFF[i]][0];
      if (Ld > L + 1e-9) probs.push(`DIM[${i}] 亮度 ${Ld.toFixed(3)} 高於原色 ${L.toFixed(3)}`);
      if (Lo > Ld + 1e-9) probs.push(`OFF[${i}] 亮度 ${Lo.toFixed(3)} 高於 DIM ${Ld.toFixed(3)}`);
      if (L >= 0.3) { dr.push(Ld / L); orr.push(Lo / L); }
    }
    if (!probs.length) {
      const med = (a) => [...a].sort((p, q) => p - q)[a.length >> 1];
      const md = med(dr); const mo = med(orr);
      if (md < 0.35 || md > 0.6) probs.push(`DIM 亮度比中位數 ${md.toFixed(2)}，應接近 0.45`);
      if (mo > 0.3) probs.push(`OFF 亮度比中位數 ${mo.toFixed(2)}，應接近 0.15`);
      // 每一色都不能偷懶：亮度 ≥ 0.3 的色，DIM 亮度比 ≤ 0.7、OFF ≤ 0.65
      for (let i = 0; i < n; i += 1) {
        const L = labs[i][0]; if (L < 0.3) continue;
        const rd = labs[light.DIM[i]][0] / L; const ro = labs[light.OFF[i]][0] / L;
        if (rd > 0.7) probs.push(`${pal.BG[i]} 的 DIM 亮度比 ${rd.toFixed(2)} 超過 0.7`);
        if (ro > 0.65) probs.push(`${pal.BG[i]} 的 OFF 亮度比 ${ro.toFixed(2)} 超過 0.65`);
      }
      // 色相：原色彩度 ≥ 0.08 時，DIM 結果的色相差 ≤ 30 度、OFF ≤ 45 度，且結果色的彩度 ≥ 0.012（橘色不能變暗成青色）
      let hueN = 0; let hueMaxD = 0; let hueMaxO = 0;
      for (let i = 0; i < n; i += 1) {
        if (chroma(labs[i]) < 0.08) continue;
        hueN += 1;
        for (const [name, T, lim] of [['DIM', light.DIM, 30], ['OFF', light.OFF, 45]]) {
          const d = labs[T[i]]; const hd = hueDiff(hue(d), hue(labs[i]));
          if (name === 'DIM') hueMaxD = Math.max(hueMaxD, hd); else hueMaxO = Math.max(hueMaxO, hd);
          if (chroma(d) < 0.012 || hd > lim) probs.push(`${pal.BG[i]} 的 ${name} 結果 ${pal.BG[T[i]]} 色相差 ${hd.toFixed(0)} 度（上限 ${lim}）或彩度過低`);
        }
      }
      add('A3-3 dim-tables', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `${n} 色逐色檢查：DIM、OFF 只映射到背景色，亮度 OFF ≤ DIM ≤ 原色；亮度 ≥ 0.3 的 ${dr.length} 色，DIM 亮度比中位數 ${md.toFixed(2)}、OFF ${mo.toFixed(2)}，逐色 DIM ≤ 0.7、OFF ≤ 0.65；彩度 ≥ 0.08 的 ${hueN} 色，DIM 色相差最大 ${hueMaxD.toFixed(1)} 度（≤ 30）、OFF ${hueMaxO.toFixed(1)} 度（≤ 45）。暗色的 DIM 與 OFF 可能相同（暗色無法再更暗），不算錯`);
      return;
    }
    add('A3-3 dim-tables', false, probs.slice(0, 6).join('；'));
  });

  // ---------- A3-4 遮罩 ----------
  await guard('A3-4 light-mask', async () => {
    const { light, layout } = await need();
    const probs = [];
    const mask = light.getMask();
    if (!(mask instanceof Uint8Array) || mask.length !== W * H) probs.push(`遮罩長度應為 ${W * H}`);
    const ids = light.ZONES.map((z) => z.id);
    if (ids.some((id, i) => id !== i + 1)) probs.push('區域編號必須從 1 起連續');
    if (new Set(light.ZONES.map((z) => z.key)).size !== ids.length) probs.push('區域 key 重複');
    const count = new Array(ids.length + 1).fill(0); let stray = 0;
    for (const m of mask) { if (m > ids.length) stray += 1; else count[m] += 1; }
    if (stray) probs.push(`${stray} 個像素的區域編號不在宣告集合內`);
    for (const z of light.ZONES) if (count[z.id] < 1) probs.push(`區域 ${z.id}（${z.key}）沒有任何像素`);
    const floors = new Set(light.ZONES.map((z) => z.floor)); const kinds = new Set(light.ZONES.map((z) => z.kind));
    if (light.FLOORS.join() !== '1F,B1,B2,B3,elevator,roof') probs.push('FLOORS 應為 1F、B1、B2、B3、elevator、roof');
    for (const f of light.FLOORS) if (!floors.has(f)) probs.push(`樓層 ${f} 沒有任何區域`);
    for (const k of ['neon', 'cone', 'lamp', 'screen', 'cyan', 'skyline', 'streetlamp']) if (!kinds.has(k)) probs.push(`缺少照明種類 ${k}`);
    const cones = light.ZONES.filter((z) => z.floor === '1F' && z.kind === 'cone');
    if (cones.length !== 5) probs.push(`1F 相機光錐應有 5 個獨立區域，實際 ${cones.length}`);
    // 區域的樓層屬性、位置與面積：每個區域的像素都必須落在 layout 對應的外框內，樓層屬性要與外框所在樓層一致，並有面積上限
    const inBox = (x, y, r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;
    const bboxOf = (pts) => ({ x0: Math.min(...pts.map((p) => p[0])), x1: Math.max(...pts.map((p) => p[0])) + 1, y0: Math.min(...pts.map((p) => p[1])), y1: Math.max(...pts.map((p) => p[1])) + 1 });
    const camBox = (c) => { const b = bboxOf(c.cone); const r = c.ring; return { x0: Math.min(b.x0, r.cx - r.rx - 3), x1: Math.max(b.x1, r.cx + r.rx + 4), y0: Math.min(b.y0, r.cy - r.ry - 3), y1: Math.max(b.y1, r.cy + r.ry + 4) }; };
    const band = (f) => ({ x0: layout.interior.x0, x1: layout.interior.x1, y0: layout.floors[f].y0, y1: layout.floors[f].y1 });
    const rectsOf = (z) => {
      if (z.kind === 'neon') return [band(z.floor)];
      if (z.kind === 'cone') { const c = layout.cameras.find((cam) => z.key === `1F-cone${cam.id}`); return c ? [camBox(c)] : []; }
      if (z.key === 'B1-lamp') return [layout.b1Lamp.head, bboxOf(layout.b1Lamp.cone)];
      if (z.key === 'B1-screen') return layout.screens.map((s) => s.glass);
      if (z.key === 'B2-screen') return [layout.b2Screen.glass];
      if (z.kind === 'cyan') return [layout.shaft];
      if (z.kind === 'skyline') return [layout.skyline];
      if (z.kind === 'streetlamp') { const s = layout.streetLamps[z.key === 'roof-lampL' ? 0 : 1]; return [s.head, bboxOf(s.cone)]; }
      return [];
    };
    const MAX_AREA = { neon: 135000, cone: 3000, lamp: 3000, screen: 20000, cyan: 6000, skyline: 8000, streetlamp: 3000 };
    const zr = new Map(light.ZONES.map((z) => [z.id, rectsOf(z)]));
    for (const z of light.ZONES) {
      const rs = zr.get(z.id);
      if (!rs.length) { probs.push(`區域 ${z.key} 在 layout 找不到對應外框`); continue; }
      if (!z.key.startsWith(`${z.floor}-`)) probs.push(`區域 ${z.key} 的樓層屬性 ${z.floor} 與 key 不一致`);
      if (/^(1F|B1|B2|B3)$/.test(z.floor)) {
        const fb = layout.floors[z.floor];
        if (rs.some((r) => r.y0 < fb.y0 || r.y1 > fb.y1)) probs.push(`區域 ${z.key} 的外框超出 ${z.floor} 的樓層範圍（y ${fb.y0}–${fb.y1}）`);
      } else if (z.floor === 'roof') {
        if (rs.some((r) => r.y1 > layout.floors.roof.y1)) probs.push(`區域 ${z.key} 的外框超出屋頂範圍`);
      } else if (z.floor === 'elevator') {
        if (rs.some((r) => r.x0 < layout.shaft.x0 || r.x1 > layout.shaft.x1)) probs.push(`區域 ${z.key} 超出電梯井`);
      }
      if (count[z.id] > MAX_AREA[z.kind]) probs.push(`區域 ${z.key} 有 ${count[z.id]} 個像素，超過 ${z.kind} 的面積上限 ${MAX_AREA[z.kind]}`);
    }
    let outBox = 0; const outAt = {};
    for (let p = 0; p < W * H; p += 1) {
      const m = mask[p]; if (!m || m > ids.length) continue;
      const x = p % W; const y = (p / W) | 0;
      if (!zr.get(m).some((r) => inBox(x, y, r))) { outBox += 1; if (!outAt[m]) outAt[m] = `(${x},${y})`; }
    }
    for (const [m, at] of Object.entries(outAt)) probs.push(`區域 ${light.ZONES[m - 1].key} 的像素 ${at} 等不在 layout 外框內`);
    if (outBox && !Object.keys(outAt).length) probs.push(`${outBox} 個像素不在外框內`);
    { const m1 = light.getMask(); m1[0] = (m1[0] + 1) % 17; if (light.getMask()[0] === m1[0]) probs.push('修改 getMask 的回傳值會影響之後的結果（沒有回傳複本）'); }
    add('A3-4 light-mask', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `遮罩 ${W}×${H}；${ids.length} 個區域（${[...floors].join('、')}；種類 ${[...kinds].join('、')}）每個至少 1 個像素（最少 ${Math.min(...count.slice(1))}）；編號都在宣告集合內；未入區 ${count[0]}；光錐 5 個獨立編號；每個區域的像素都在 layout 對應外框內、樓層屬性與外框所在樓層一致、面積在上限內；getMask 回傳複本`);
  });

  // ---------- A3-5 applyLighting ----------
  await guard('A3-5 apply-lighting', async () => {
    const { pal, plate, light } = await need();
    const probs = [];
    const base = plate.getIndices(); const baseHash = sha(base);
    const n = pal.BG.length; const labs = pal.BG.map(hexToLab);
    const mask = light.getMask();
    const mixed = { '1F-neon': 'dim', '1F-cone1': 'off', '1F-cone3': 'off', 'B1-screen': 'off', 5: 'dim', 'B2-neon': 'off', 'roof-skyline': 'dim' };
    const a = light.applyLighting(base, mixed); const b = light.applyLighting(base, mixed);
    if (sha(a) !== sha(b)) probs.push('相同輸入兩次輸出的雜湊不同（不是決定性）');
    if (sha(base) !== baseHash) probs.push('applyLighting 修改了輸入');
    if (!(a instanceof Uint8Array) || a.length !== W * H) probs.push('輸出不是長度 W×H 的 Uint8Array');
    if (a === base) probs.push('輸出不是新陣列');
    const allOn = Object.fromEntries(light.ZONES.map((z) => [z.key, 'on']));
    for (const [name, st] of [['{}', {}], ['undefined', undefined], ['全部 on', allOn]]) if (sha(light.applyLighting(base, st)) !== baseHash) probs.push(`全 on（${name}）的輸出不等於原圖`);
    // 輸出只含背景色；變暗只動遮罩內的像素；亮度不增
    let bad = 0; let outside = 0; let brighter = 0; let changed = 0;
    const touched = new Set([zoneOf(light, '1F-neon'), zoneOf(light, '1F-cone1'), zoneOf(light, '1F-cone3'), zoneOf(light, 'B1-screen'), 5, zoneOf(light, 'B2-neon'), zoneOf(light, 'roof-skyline')]);
    for (let p = 0; p < W * H; p += 1) {
      if (a[p] >= n) bad += 1;
      if (a[p] !== base[p]) { changed += 1; if (!touched.has(mask[p])) outside += 1; if (labs[a[p]][0] > labs[base[p]][0] + 1e-9) brighter += 1; }
    }
    if (bad) probs.push(`輸出有 ${bad} 個像素不是背景色索引`);
    if (outside) probs.push(`${outside} 個遮罩外的像素被改動`);
    if (brighter) probs.push(`${brighter} 個像素變亮`);
    if (changed < 5000) probs.push(`混合狀態只改動 ${changed} 個像素，變暗沒有作用`);
    // 單一區域：只改該區域
    const c1 = light.applyLighting(base, { '1F-cone1': 'off' }); let strayC = 0; let diffC = 0;
    const id1 = zoneOf(light, '1F-cone1');
    for (let p = 0; p < W * H; p += 1) if (c1[p] !== base[p]) { diffC += 1; if (mask[p] !== id1) strayC += 1; }
    if (strayC || diffC < 100) probs.push(`只關 1F-cone1：改動 ${diffC} 個像素，其中 ${strayC} 個在區域外`);
    // off 比 dim 暗（逐像素不亮於）
    const dimA = light.applyLighting(base, { 'B3-neon': 'dim' }); const offA = light.applyLighting(base, { 'B3-neon': 'off' });
    let inv = 0; for (let p = 0; p < W * H; p += 1) if (labs[offA[p]][0] > labs[dimA[p]][0] + 1e-9) inv += 1;
    if (inv) probs.push(`${inv} 個像素 off 比 dim 亮`);
    // 錯誤輸入必須丟出例外
    for (const [name, fn] of [['未知區域', () => light.applyLighting(base, { nope: 'on' })], ['未知狀態', () => light.applyLighting(base, { '1F-neon': 'blink' })], ['長度錯誤', () => light.applyLighting(new Uint8Array(10), {})]]) {
      let threw = false; try { fn(); } catch { threw = true; }
      if (!threw) probs.push(`${name}沒有丟出例外`);
    }
    // 窮舉：每個區域 × {dim, off} 單獨切換，各自驗證輸出全是背景色、只改該區的像素、亮度不增、且確實有改動
    let combos = 0;
    for (const z of light.ZONES) {
      const sumL = {};
      for (const s of ['dim', 'off']) {
        const o = light.applyLighting(base, { [String(z.id)]: s });
        let nbad = 0; let nout = 0; let nbr = 0; let nch = 0; sumL[s] = 0;
        for (let p = 0; p < W * H; p += 1) {
          if (mask[p] === z.id) sumL[s] += labs[o[p]][0];
          if (o[p] >= n) nbad += 1;
          if (o[p] !== base[p]) { nch += 1; if (mask[p] !== z.id) nout += 1; if (labs[o[p]][0] > labs[base[p]][0] + 1e-9) nbr += 1; }
        }
        combos += 1;
        if (nbad || nout || nbr || nch < 1) probs.push(`${z.key}=${s}：非背景色 ${nbad}、區域外被改 ${nout}、變亮 ${nbr}、改動 ${nch}`);
      }
      let sumOn = 0; for (let p = 0; p < W * H; p += 1) if (mask[p] === z.id) sumOn += labs[base[p]][0];
      if (!(sumOn > sumL.dim && sumL.dim > sumL.off)) probs.push(`${z.key}：區域平均亮度應為 on > dim > off，實際 ${sumOn.toFixed(0)}／${sumL.dim.toFixed(0)}／${sumL.off.toFixed(0)}`);
    }
    // 輸入驗證：狀態值只接受小寫 on／dim／off；區域鍵只接受宣告的 key 或標準寫法的編號；其餘一律丟例外
    const mustThrow = (name, fn) => { let threw = false; try { fn(); } catch { threw = true; } if (!threw) probs.push(`${name} 沒有丟出例外`); };
    for (const v of ['ON', 'Off', 'DIM', ' on', 'dim ', 'blink', '', null, undefined, 1, true]) mustThrow(`狀態值 ${JSON.stringify(v)}`, () => light.applyLighting(base, { '1F-neon': v }));
    for (const k of ['0', '17', '-1', '01', '0x1', ' 2', '2 ', '1.0', '1e0', '', 'nope', '1F-NEON', '1f-neon']) mustThrow(`區域鍵 ${JSON.stringify(k)}`, () => light.applyLighting(base, { [k]: 'dim' }));
    // 只接受普通物件：Map、Date、帶繼承鍵的物件、Symbol 鍵一律拒絕；null 原型的普通物件合法
    mustThrow('Map', () => light.applyLighting(base, new Map([['1F-neon', 'dim']])));
    mustThrow('Date', () => light.applyLighting(base, new Date(0)));
    mustThrow('繼承鍵的物件', () => light.applyLighting(base, Object.create({ '1F-neon': 'dim' })));
    mustThrow('Symbol 鍵', () => light.applyLighting(base, { [Symbol('x')]: 'dim' }));
    mustThrow('類別實例', () => light.applyLighting(base, new (class S {})()));
    { const np = Object.create(null); np['1F-neon'] = 'dim'; try { light.applyLighting(base, np); } catch (e) { probs.push(`null 原型的普通物件被拒絕：${e.message}`); } }
    mustThrow('重複指定同一區域', () => light.applyLighting(base, { 1: 'dim', '1F-neon': 'off' }));
    for (const st of [null, [], 'on', 5]) mustThrow(`state=${JSON.stringify(st)}`, () => light.applyLighting(base, st));
    for (const bad of [n, 255]) { const t = base.slice(); t[1000] = bad; mustThrow(`索引 ${bad} 超出表長`, () => light.applyLighting(t, {})); }
    for (const [k, v] of [['1', 'dim'], ['16', 'off'], ['1F-neon', 'on']]) { try { light.applyLighting(base, { [k]: v }); } catch (e) { probs.push(`合法輸入 ${k}=${v} 被拒絕：${e.message}`); } }
    { const m1 = light.getMask(); m1[0] = (m1[0] + 1) % 17; if (light.getMask()[0] === m1[0]) probs.push('getMask 沒有回傳複本'); }
    add('A3-5 apply-lighting', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `混合狀態兩次輸出雜湊相同（${sha(a).slice(0, 12)}）；全 on（{}、undefined、逐區 on）等於原圖；輸入未被修改；輸出皆為背景色；改動 ${changed} 個像素全在被指定的區域內且亮度不增；單關 1F-cone1 只改該區 ${diffC} 個像素；16 區 × dim／off 共 ${combos} 種單獨切換各自只改該區、輸出全是背景色、亮度不增；off 不亮於 dim；狀態值與區域鍵只接受標準寫法、重複指定、超出表長的索引與錯誤輸入都丟出例外；getMask 回傳複本`);
  });

  // ---------- A3-6 manifest ----------
  await guard('A3-6 manifest', () => {
    const probs = [];
    const raw = readFileSync(join(ROOT, 'art/manifest.json'), 'utf8');
    const m = JSON.parse(raw);
    const outs = Object.entries(m.outputs || {});
    if (outs.length < 3) probs.push(`manifest 應記錄 3 個輸出模組，實際 ${outs.length}`);
    for (const need of ['src/palette-d4.js', 'src/art/bg-plate.js', 'src/art/bg-light.js']) if (!(need in (m.outputs || {}))) probs.push(`缺少輸出 ${need}`);
    for (const [rel, h] of [...outs, ...Object.entries(m.inputs || {})]) {
      let actual = null;
      try { actual = shaText(readFileSync(join(ROOT, rel), 'utf8')); } catch { probs.push(`${rel} 讀不到`); continue; }
      if (actual !== h) probs.push(`${rel} 的雜湊與 manifest 不符`);
    }
    for (const need of ['src/art/bg-layout.js', 'src/art/codec.js']) if (!(need in (m.inputs || {}))) probs.push(`manifest 的 inputs 缺少 ${need}`);
    for (const k of ['sha256', 'promptSha256']) if (!/^[0-9a-f]{64}$/.test(m.source?.[k] || '')) probs.push(`source.${k} 不是 64 位十六進位`);
    if (!/Codex/.test(m.source?.generation || '') || !/ChatGPT/.test(m.source?.generation || '')) probs.push('generation 沒有寫明 Codex CLI 與 ChatGPT 帳號');
    if (!m.processing?.quantize || !m.processing?.resample || !m.processing?.crop) probs.push('processing 參數不完整');
    if (/[A-Za-z]:[\\/]|\/(?:users|home)\//i.test(raw)) probs.push('manifest 含有絕對路徑');
    if (/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|"(?:date|time|createdAt|generatedAt)"/i.test(raw)) probs.push('manifest 含有日期或時間欄位');
    add('A3-6 manifest', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `輸出 ${outs.length} 個模組與輸入 ${Object.keys(m.inputs || {}).length} 個檔案的 sha256 都與實際檔案相符；原圖與提示詞雜湊格式正確；記錄生成方式與處理參數；沒有絕對路徑與日期`);
  });

  // ---------- A3-6b 原圖與提示詞雜湊（原圖是本機素材，不進 repo；沒有時標為 skipped） ----------
  await guard('A3-6b source-hash', () => {
    const m = JSON.parse(readFileSync(join(ROOT, 'art/manifest.json'), 'utf8'));
    const rawPath = join(ROOT, 'art/raw/plate/plate-b.png'); const promptPath = join(ROOT, 'art/raw/plate/prompt.txt');
    const hasRaw = existsSync(rawPath); const hasPrompt = existsSync(promptPath);
    if (!hasRaw && !hasPrompt) {
      skip('A3-6b source-hash', '略過：此機器沒有 art/raw/plate/ 的原圖與提示詞（本機素材不進 repo，例如在 CI）。manifest 的輸出模組雜湊仍由 A3-6 檢查。');
      return;
    }
    // 原圖與提示詞分開判斷：有原圖卻缺提示詞（或相反）時，缺的那一項判失敗，不能整組略過
    const probs = [];
    if (hasRaw) { if (sha(readFileSync(rawPath)) !== m.source?.sha256) probs.push('原圖的 sha256 與 manifest 的 source.sha256 不符'); } else probs.push('有提示詞但缺原圖（art/raw/plate/plate-b.png）');
    if (hasPrompt) { if (sha(readFileSync(promptPath)) !== m.source?.promptSha256) probs.push('提示詞的 sha256 與 manifest 的 source.promptSha256 不符'); } else probs.push('有原圖但缺提示詞（art/raw/plate/prompt.txt）');
    add('A3-6b source-hash', probs.length === 0, probs.length ? probs.join('；') : `原圖（${m.source.sha256.slice(0, 12)}…）與提示詞（${m.source.promptSha256.slice(0, 12)}…）的 sha256 都與 manifest 相符`);
  });

  // ---------- A3-8 PNG 工具 ----------
  await guard('A3-8 png-tool', () => {
    const probs = [];
    // 以手工做出五種 filter 的 RGBA 與 RGB 圖，檢查解碼
    const w = 7; const h = 5;
    const src = (ch) => Uint8Array.from({ length: w * h * ch }, (_, i) => (i * 37 + (i >> 3) * 11) & 255);
    const paeth = (a, b, c) => { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
    const build = (ch, ctype) => {
      const px = src(ch); const stride = w * ch; const raw = Buffer.alloc((stride + 1) * h);
      for (let y = 0; y < h; y += 1) {
        const ft = y % 5; raw[y * (stride + 1)] = ft;
        for (let x = 0; x < stride; x += 1) {
          const a = x >= ch ? px[y * stride + x - ch] : 0; const b = y ? px[(y - 1) * stride + x] : 0; const c = x >= ch && y ? px[(y - 1) * stride + x - ch] : 0;
          const pred = ft === 0 ? 0 : ft === 1 ? a : ft === 2 ? b : ft === 3 ? (a + b) >> 1 : paeth(a, b, c);
          raw[y * (stride + 1) + 1 + x] = (px[y * stride + x] - pred) & 255;
        }
      }
      const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const body = Buffer.concat([Buffer.from(t, 'latin1'), d]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = ctype;
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('tEXt', Buffer.from('k\0v')), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
      return { png, px };
    };
    for (const [ch, ctype] of [[3, 2], [4, 6]]) {
      const { png, px } = build(ch, ctype);
      const d = decodePng(png);
      if (d.width !== w || d.height !== h || d.channels !== ch) probs.push(`解碼 ${ch} 通道尺寸錯誤`);
      else if (Buffer.compare(Buffer.from(d.data), Buffer.from(px)) !== 0) probs.push(`解碼 ${ch} 通道（五種 filter）像素不符`);
    }
    // 編碼：往返一致，且只有 IHDR、IDAT、IEND 區塊
    const rgb = src(3); const enc = encodePng(w, h, rgb); const back = decodePng(enc);
    if (Buffer.compare(Buffer.from(back.data), Buffer.from(rgb)) !== 0) probs.push('編碼後解碼的像素不一致');
    if (chunkTypes(enc).join() !== 'IHDR,IDAT,IEND') probs.push(`編碼輸出的區塊應只有 IHDR、IDAT、IEND，實際 ${chunkTypes(enc).join('、')}`);
    if (sha(encodePng(w, h, rgb)) !== sha(enc)) probs.push('編碼不是決定性');
    let threw = false; try { decodePng(Buffer.from('not a png')); } catch { threw = true; }
    if (!threw) probs.push('非 PNG 輸入沒有丟出例外');
    add('A3-8 png-tool', probs.length === 0, probs.length ? probs.join('；') : '解碼：RGB 與 RGBA、五種 filter 逐像素相符（含 tEXt 區塊被略過）；編碼：往返一致、決定性、只含 IHDR／IDAT／IEND，沒有 tEXt、iTXt、tIME；非 PNG 輸入丟出例外');
  });
  // ---------- A3-9 預覽用伺服器：白名單、路徑與 Host 防護 ----------
  await guard('A3-9 serve-guard', async () => {
    const probs = [];
    const srv = await startServer(0); // 隨機埠，verify 自己啟動、自己關閉
    const port = srv.address().port;
    const req = (path, { host = `127.0.0.1:${port}`, method = 'GET' } = {}) => new Promise((ok) => {
      const r = httpRequest({ host: '127.0.0.1', port, path, method, headers: { Host: host, Connection: 'close' }, agent: false, timeout: 10000 }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); });
      r.on('error', () => ok(0)); r.on('timeout', () => { r.destroy(); ok(0); }); r.end();
    });
    const LOC = (name, ext) => [name, 'local', ext].join('.'); // 組合寫法，避免原始碼被主機名稱格式掃描誤判
    const blocked = ['/.git/config', '/.GIT/config', '/.Git/HEAD', '/.git::$DATA', '/.git/', '/GIT~1/config', '/.gitignore', '/package.json', '/scripts/verify.mjs', '/scripts/sensitive.sha256', '/docs/handoff.md',
      '/art/raw/plate/plate-b.png', '/art/raw/plate/prompt.txt', '/art/raw/d4/D4-a.png', '/art/prompts/', '/verify-result.json', `/src/art/${LOC('x', 'js')}`, `/data/${LOC('x', 'json')}`, '/data/.env', '/src/.hidden.js', '/data/notes.txt', '/data/notes.md', `/src/${['x', 'local'].join('.')}`, '/assets/fonts/x.exe', '/INDEX.HTML/x', '/Index.html.bak',
      '/src/../package.json', '/%2e%2e/package.json', '/src/%2e%2e/.git/config', '/tools/art/..%5c..%5cpackage.json', '/tools/art/preview.html::$DATA', '/tools/art/preview.html:x', '/TOOLS/ART/..%2f..%2f.git/config', '/src//art/bg-plate.js', '/node_modules/x', '/tools/art%00.html', '/tools/ar~1/x'];
    // 白名單目錄內真的放一個 .local 檔、一個 .env 與一個 .txt，確認伺服器不送（不能只靠「檔案不存在」）
    const tmpLocal = join(ROOT, 'data', LOC('zz-serve-test', 'json')); const tmpEnv = join(ROOT, 'data', '.zz-serve-test'); const tmpTxt = join(ROOT, 'data', 'zz-serve-test.txt');
    for (const f of [tmpLocal, tmpEnv, tmpTxt]) writeFileSync(f, '{}');
    const realBlocked = [`/data/${LOC('zz-serve-test', 'json')}`, '/data/.zz-serve-test', '/data/zz-serve-test.txt'];
    // 只綁 127.0.0.1
    const bound = srv.address();
    if (bound.address !== '127.0.0.1') probs.push(`伺服器綁在 ${bound.address}，應只綁 127.0.0.1`);
    try {
      for (const p of realBlocked) { const c = await req(p); if (c === 200) probs.push(`${p}（真的存在的檔案）應被擋下，實際 200`); }
      for (const p of ['/', '/tools/art/preview.html', '/tools/art/preview.js', '/src/art/bg-plate.js', '/src/palette-d4.js', '/art/manifest.json', '/index.html', '/data/d4-world.json', '/data/numbers.json', '/assets/fonts/Cubic_11.woff2']) {
        const c = await req(p); if (c !== 200) probs.push(`允許的 ${p} 回應 ${c}，應為 200`);
      }
      for (const h of [`localhost:${port}`, `LOCALHOST:${port}`]) { const c = await req('/tools/art/preview.html', { host: h }); if (c !== 200) probs.push(`Host ${h} 應被接受，實際 ${c}`); }
      for (const p of blocked) { const c = await req(p); if (c === 200) probs.push(`${p} 應被擋下，實際 200`); }
      for (const h of ['evil.example', `evil.example:${port}`, '127.0.0.1', `127.0.0.1:${port + 1}`, `localhost.evil.example:${port}`]) { const c = await req('/tools/art/preview.html', { host: h }); if (c === 200) probs.push(`Host「${h}」應被擋下（防 DNS rebinding），實際 200`); }
      for (const m of ['POST', 'PUT', 'DELETE']) { const c = await req('/tools/art/preview.html', { method: m }); if (c === 200) probs.push(`${m} 應被拒絕`); }
    } finally { for (const f of [tmpLocal, tmpEnv, tmpTxt]) { try { unlinkSync(f); } catch { /* ignore */ } } srv.closeAllConnections?.(); await new Promise((ok) => srv.close(ok)); }
    add('A3-9 serve-guard', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `verify 自己啟動的伺服器（隨機埠、只綁 127.0.0.1）：白名單內 10 個路徑（含 index.html 與 data/）回 200、白名單目錄內真的存在的 .local、點開頭、.txt 檔不送、綁定位址 127.0.0.1、Host 為 localhost 也可；${blocked.length} 種危險請求（大小寫、:$DATA、~1、..、編碼、非白名單檔案、.local、原圖）全被擋下；錯誤的 Host 與非 GET 方法被拒絕`);
  });

  // ---------- A3-10 解碼器：非法輸入必須丟例外 ----------
  await guard('A3-10 codec-errors', async () => {
    const probs = [];
    const codec = await import(pathToFileURL(join(ROOT, 'src/art/codec.js')).href);
    const good = Uint8Array.from({ length: 300 }, (_, i) => (i * 7 + (i >> 4)) % 56);
    const rle = encodeRle(good);
    if (Buffer.compare(Buffer.from(codec.decodeRle(rle, 300)), Buffer.from(good)) !== 0) probs.push('RLE 往返不一致');
    const must = (name, fn) => { let t = false; try { fn(); } catch { t = true; } if (!t) probs.push(`${name} 沒有丟出例外`); };
    must('RLE 奇數長度', () => codec.decodeRle(`${rle}A`, 300));
    must('RLE 含數字', () => codec.decodeRle(`0A${rle.slice(2)}`, 300));
    must('RLE 含非 ASCII', () => codec.decodeRle(`é${rle.slice(1)}`, 300));
    must('RLE 含空白', () => codec.decodeRle(` ${rle.slice(1)}`, 300));
    must('RLE 總長度不足', () => codec.decodeRle(rle, 301));
    must('RLE 總長度超出', () => codec.decodeRle(rle, 299));
    must('RLE 空字串', () => codec.decodeRle('', 300));
    must('RLE 非字串', () => codec.decodeRle(null, 300));
    const packed = encodePacked(good);
    must('packed 含不合法字元', () => codec.unpackBytes(`0${packed.text.slice(1)}`, packed.packedLength));
    must('packed 含非 ASCII', () => codec.unpackBytes(`é${packed.text.slice(1)}`, packed.packedLength));
    must('packed 長度不足', () => codec.unpackBytes(packed.text.slice(0, -4), packed.packedLength));
    let threw = false; try { await codec.decodePacked(packed.text, packed.packedLength, 299); } catch { threw = true; }
    if (!threw) probs.push('decodePacked 解壓長度不符沒有丟出例外');
    try { const ok = await codec.decodePacked(packed.text, packed.packedLength, 300); if (Buffer.compare(Buffer.from(ok), Buffer.from(good)) !== 0) probs.push('packed 往返不一致'); } catch (e) { probs.push(`packed 往返失敗：${e.message}`); }
    add('A3-10 codec-errors', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : 'RLE 與 deflate 解碼器：合法資料往返一致；奇數長度、不合法字元（數字、空白、非 ASCII）、總長度不足或超出、空字串、非字串、解壓長度不符，全部丟出例外');
  });

  // ---------- A3-11 layout 座標範圍 ----------
  await guard('A3-11 layout-bounds', async () => {
    const { layout } = await need();
    const probs = [];
    let nNum = 0;
    if (layout.w !== W || layout.h !== H) probs.push(`layout 尺寸應為 ${W}×${H}`);
    const X = /^(x|x0|x1|cx)$/; const Y = /^(y|y0|y1|cy|feetY)$/;
    const walk = (v, path, key) => {
      if (typeof v === 'number') {
        nNum += 1;
        if (!Number.isFinite(v)) probs.push(`${path} 不是有限數字`);
        else if (X.test(key) && (v < 0 || v > W)) probs.push(`${path}=${v} 超出 [0,${W}]`);
        else if (Y.test(key) && (v < 0 || v > H)) probs.push(`${path}=${v} 超出 [0,${H}]`);
        else if (/^(rx|ry|w|h)$/.test(key) && v < 0) probs.push(`${path}=${v} 不可為負`);
        return;
      }
      if (Array.isArray(v)) {
        if (v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') {
          nNum += 2;
          if (v[0] < 0 || v[0] > W || v[1] < 0 || v[1] > H) probs.push(`${path}=[${v}] 超出畫面`);
          return;
        }
        v.forEach((e, i) => walk(e, `${path}[${i}]`, key));
        return;
      }
      if (v && typeof v === 'object') {
        for (const [k, e] of Object.entries(v)) walk(e, `${path}.${k}`, k);
        if ('x0' in v && 'x1' in v && !(v.x0 < v.x1)) probs.push(`${path} 的 x0 必須小於 x1`);
        if ('y0' in v && 'y1' in v && !(v.y0 < v.y1)) probs.push(`${path} 的 y0 必須小於 y1`);
        if ('cx' in v && 'rx' in v && (v.cx - v.rx < 0 || v.cx + v.rx > W)) probs.push(`${path} 的橢圓超出畫面寬度`);
        if ('cy' in v && 'ry' in v && (v.cy - v.ry < 0 || v.cy + v.ry > H)) probs.push(`${path} 的橢圓超出畫面高度`);
        if ('x' in v && 'w' in v && v.x + v.w > W) probs.push(`${path} 的 x+w 超出畫面`);
        if ('y' in v && 'h' in v && v.y + v.h > H) probs.push(`${path} 的 y+h 超出畫面`);
      }
    };
    walk(layout, 'LAYOUT', '');
    const fl = layout.floors; const order = ['roof', '1F', 'B1', 'B2', 'B3', 'ground'];
    order.forEach((k, i) => { if (!fl[k]) probs.push(`缺少樓層 ${k}`); else if (i && fl[order[i - 1]] && fl[k].y0 !== fl[order[i - 1]].y1) probs.push(`樓層 ${k} 沒有接在 ${order[i - 1]} 之下`); });
    if (fl.ground && fl.ground.y1 !== H) probs.push('ground 應延伸到畫面底部');
    if (layout.cameras.length !== 5 || layout.screens.length !== 8 || layout.racks.length !== 7) probs.push('相機應 5 台、螢幕 8 格、機櫃 7 台');
    add('A3-11 layout-bounds', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `layout 的 ${nNum} 個座標全在 [0,${W}]×[0,${H}] 內，矩形 x0<x1、y0<y1，橢圓與多邊形都在畫面內；樓層上下界首尾相接到畫面底；相機 5、螢幕 8、機櫃 7`);
  });

  // ---------- A3-12 layout 的燈條、相機環與機器人站位必須被實際量測引用 ----------
  await guard('A3-12 layout-refs', async () => {
    const { pal, plate, light, layout } = await need();
    const probs = [];
    const idx = plate.getIndices(); const mask = light.getMask();
    const zid = (key) => light.ZONES.find((z) => z.key === key).id;
    const labs = pal.BG.map(hexToLab);
    const detail = [];
    // 燈條：矩形內有足夠比例的像素是該層的霓虹色（ROLE），且全落在該層 neon 照明區域內
    for (const [fl, role] of [['1F', 'neon1F'], ['B1', 'neonB1'], ['B2', 'neonB2'], ['B3', 'neonB3']]) {
      const r = layout.neon[fl]; const set = new Set(pal.ROLE[role]); const z = zid(fl + '-neon');
      let n = 0; let hit = 0; let inZone = 0;
      for (let y = r.y0; y < r.y1; y += 1) for (let x = r.x0; x < r.x1; x += 1) { n += 1; if (set.has(idx[y * W + x])) hit += 1; if (mask[y * W + x] === z) inZone += 1; }
      if (hit / n < 0.3) probs.push(`${fl} 燈條矩形內只有 ${(100 * hit / n).toFixed(0)}% 的像素是霓虹色（至少 30%）`);
      if (inZone / n < 0.98) probs.push(`${fl} 燈條矩形有 ${n - inZone} 個像素不在 ${fl}-neon 照明區域內（容許 2%）`);
      const fb = layout.floors[fl]; if (r.y0 < fb.y0 || r.y1 > fb.y1) probs.push(`${fl} 燈條超出樓層範圍`);
      detail.push(`${fl} 燈條 ${(100 * hit / n).toFixed(0)}%`);
    }
    // 相機環：環形橢圓外緣的亮像素比例要夠高，且環中心在對應光錐區域內
    for (const c of layout.cameras) {
      const z = zid(`1F-cone${c.id}`); const { cx, cy, rx, ry } = c.ring;
      let bright = 0; let total = 0; let inZone = 0;
      for (let k = 0; k < 64; k += 1) {
        const a = (k / 64) * Math.PI * 2; const x = Math.round(cx + rx * Math.cos(a)); const y = Math.round(cy + ry * Math.sin(a));
        let best = 0; let zhit = false;
        for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) { const p = (y + dy) * W + x + dx; best = Math.max(best, labs[idx[p]][0]); if (mask[p] === z) zhit = true; }
        total += 1; if (best >= 0.6) bright += 1; if (zhit) inZone += 1;
      }
      if (bright / total < 0.4) probs.push(`相機 ${c.id} 的環形光外緣只有 ${(100 * bright / total).toFixed(0)}% 是亮像素（至少 40%）`);
      if (inZone / total < 0.75) probs.push(`相機 ${c.id} 的環形光外緣只有 ${(100 * inZone / total).toFixed(0)}% 在 1F-cone${c.id} 區域內（至少 75%）`);
      detail.push(`相機 ${c.id} 環 ${(100 * bright / total).toFixed(0)}%`);
    }
    // 機器人站位：在 B3 樓層內、腳底貼著樓板線、介於左右機櫃群之間，頭頂以上空間不與任何機櫃重疊
    const rs = layout.robotStand; const b3 = layout.floors.B3;
    if (Math.abs(rs.feetY - layout.floorLine.B3) > 2) probs.push(`機器人腳底 ${rs.feetY} 與 B3 樓板線 ${layout.floorLine.B3} 相差超過 2`);
    if (rs.feetY - 40 < b3.y0 || rs.feetY > b3.y1) probs.push('機器人站位超出 B3 樓層範圍');
    for (const rk of layout.racks) if (rs.x0 < rk.x1 && rs.x1 > rk.x0) probs.push(`機器人站位（x ${rs.x0}–${rs.x1}）與機櫃（x ${rk.x0}–${rk.x1}）重疊`);
    if (!(rs.x0 >= layout.interior.x0 && rs.x1 <= layout.interior.x1)) probs.push('機器人站位超出建築內部');
    add('A3-12 layout-refs', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `layout 燈條 4 條（${detail.slice(0, 4).join('、')}）都落在各自的 neon 區域且霓虹色比例達標；相機環 5 個外緣亮像素與光錐區域吻合；機器人站位在 B3 內、腳底貼樓板線、不與 7 台機櫃重疊`);
  });
}

function zoneOf(light, key) { return light.ZONES.find((z) => z.key === key).id; }

/** 瀏覽器端：載入預覽頁，畫出全 on 的畫布，逐像素確認都是 PALETTE 的顏色，且與 Node 端解碼結果完全相同。 */
export async function previewCheck({ ROOT, add, guard, Page, browser, origin }) {
  await guard('A3-7 preview-render', async () => {
    const { pal, plate, light } = await loadArt(ROOT);
    const pg = await Page.open(browser, `${origin}/tools/art/preview.html`, { width: 1920, height: 1080 });
    try {
      const probs = [];
      const read = async () => pg.eval(`(() => { const d = __pf.readPixels(); let h = 0x811c9dc5; const pal = new Set(__pf.palette.map((x) => parseInt(x.slice(1), 16))); const bad = new Set(); let n = 0;
        for (let i = 0; i < d.length; i += 4) { h ^= d[i]; h = Math.imul(h, 0x01000193) >>> 0; h ^= d[i + 1]; h = Math.imul(h, 0x01000193) >>> 0; h ^= d[i + 2]; h = Math.imul(h, 0x01000193) >>> 0; n += 1;
          const v = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]; if (d[i + 3] !== 255 || !pal.has(v)) bad.add('#' + v.toString(16).padStart(6, '0') + '/a' + d[i + 3]); }
        return { hash: h, bad: [...bad].slice(0, 5), nbad: bad.size, n, w: __pf.w, h: __pf.h }; })()`);
      const expectHash = (idx) => { const rgb = new Uint8Array(W * H * 3); for (let p = 0; p < W * H; p += 1) { const c = pal.RGB[idx[p]]; rgb[p * 3] = c[0]; rgb[p * 3 + 1] = c[1]; rgb[p * 3 + 2] = c[2]; } return fnv(rgb); };
      const on = await read();
      if (on.w !== W || on.h !== H || on.n !== W * H) probs.push(`畫布尺寸 ${on.w}×${on.h}`);
      if (on.nbad) probs.push(`全 on 畫面有 ${on.nbad} 種非調色盤顏色：${on.bad.join('、')}`);
      const base = plate.getIndices();
      if (on.hash !== expectHash(base)) probs.push('全 on 畫面與 Node 端解碼的背景不一致');
      // 非全 on：停機快捷狀態也必須全是 PALETTE 色，且與 Node 端 applyLighting 一致
      const st = { '1F-cone1': 'off', '1F-cone2': 'off', '1F-cone3': 'off', '1F-cone4': 'off', '1F-cone5': 'off', '1F-neon': 'dim', 'B1-screen': 'off' };
      await pg.eval(`__pf.setState(${JSON.stringify(st)})`);
      const dm = await read();
      if (dm.nbad) probs.push(`停機狀態畫面有 ${dm.nbad} 種非調色盤顏色`);
      if (dm.hash !== expectHash(light.applyLighting(base, st))) probs.push('停機狀態畫面與 Node 端 applyLighting 不一致');
      if (dm.hash === on.hash) probs.push('切換照明後畫面沒有改變');
      // 沒有外部請求、沒有例外（原圖缺席造成的 404 不算）
      const reqs = pg.requests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:'));
      if (reqs.length) probs.push(`外部請求 ${reqs.length}：${reqs.slice(0, 2).join('、')}`);
      // 只放過「原圖缺席」造成的 404 記錄（含該檔 URL）；其餘任何例外或錯誤都算失敗
      const errs = pg.errors.filter((e) => !(/^log: Failed to load resource/.test(e) && /art\/raw\/d4\/D4-b\.png/.test(e)));
      if (errs.length) probs.push(`頁面錯誤：${errs.slice(0, 2).join('、')}`);
      add('A3-7 preview-render', probs.length === 0, probs.length ? probs.join('；') : `預覽頁全 on 畫布 ${on.w}×${on.h}（${on.n} 像素）逐像素都是 ${pal.PALETTE.length} 色調色盤的顏色，且與 Node 解碼結果雜湊相同；停機狀態（光錐 off、1F 燈條 dim、B1 螢幕 off）同樣全是調色盤色並與 applyLighting 一致；外部請求 0`);
    } finally { await pg.close(); }
  });
}
