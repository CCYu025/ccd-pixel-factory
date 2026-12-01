// A3：D4-b 固定背景資料的檢查（ADR 0003 第 1 期）。靜態檢查在 Node 端執行，不需要瀏覽器；
// 瀏覽器端的預覽頁算繪檢查由 verify.mjs 呼叫 previewCheck。
// 門檻值在此獨立寫死（不從 palette-d4.js 讀），避免資料與門檻一起被改而漏接。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { chunkTypes, crc32, decodePng, encodePng } from '../../tools/art/png.mjs';
import { chroma, dist, hexToLab, hexToRgb, hue, hueDiff } from '../../tools/art/oklab.mjs';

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

export async function runStatic({ ROOT, add, guard }) {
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
    if (over) probs.push(`有 ${over} 個索引 ≥ BG 長度 ${pal.BG.length}（保留色像素必須為 0）`);
    if (plate.getIndices() === idx) probs.push('getIndices 沒有回傳新的複本');
    add('A3-1 bg-plate', probs.length === 0, probs.length ? probs.join('；') : `${plate.W}×${plate.H}，格式 ${plate.FORMAT}，最大索引 ${max} < BG ${pal.BG.length} 色，用到 ${used.size} 色，保留色像素 0`);
  });

  // ---------- A3-2 調色盤 ----------
  await guard('A3-2 palette-d4', async () => {
    const { pal, plate, layout } = await need();
    const probs = [];
    const { BG, RESERVED, PALETTE, ROLE } = pal;
    if (PALETTE.length > 64) probs.push(`PALETTE ${PALETTE.length} 色，超過 64`);
    if (RESERVED.length !== 8) probs.push(`RESERVED 應恰好 8 色，實際 ${RESERVED.length}`);
    if (RESERVED.map((r) => r.role).join() !== ROLES.join()) probs.push(`保留色角色應為 ${ROLES.join('、')}`);
    if (PALETTE.length !== BG.length + RESERVED.length || PALETTE.some((h, i) => h !== (i < BG.length ? BG[i] : RESERVED[i - BG.length].hex))) probs.push('PALETTE 不是 BG 接上 RESERVED');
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
    // 霓虹色必須保住（以 HSV 色相判定；1F 必須有橘色，不能被量成粉紅或洋紅）
    const hasHue = (hex, a, b, minS, minV) => { const c = hsv(hex); return c.h >= a && c.h <= b && c.s >= minS && c.v >= minV; };
    const groups = [['neon1F', 20, 45, '橘'], ['neonB1', 100, 160, '綠'], ['neonB2', 270, 330, '紫'], ['neonB3', 180, 215, '藍青'], ['elevator', 170, 200, '青']];
    for (const [k, a, b, name] of groups) if (!(ROLE[k] || []).some((i) => hasHue(BG[i], a, b, 0.4, 0.75))) probs.push(`ROLE.${k} 沒有${name}色（HSV 色相 ${a}–${b}）`);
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
    add('A3-2 palette-d4', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `PALETTE ${PALETTE.length} 色（BG ${BG.length}＋保留 ${RESERVED.length}）；保留色與背景色最近距離 ${minD.toFixed(4)} ≥ ${MIN_DIST}；警示紅色相 ${alarmHue.toFixed(1)} 度與背景洋紅（${pinks.length} 色，最高 ${Math.max(...pinks.map(hue)).toFixed(1)} 度）最近差 ${gap.toFixed(1)} 度 ≥ ${MIN_HUE_DIFF}；1F 燈條亮像素 ${bright} 個全是紅橘到黃的暖色（其中橘色，HSV 色相 20–45 度，${orange} 個）；B1 綠、B2 紫、B3 藍青、電梯青都在調色盤內`);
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
      const darker = dr.filter((r) => r < 0.8).length;
      if (darker < dr.length * 0.9) probs.push(`亮度 ≥ 0.3 的色只有 ${darker}／${dr.length} 個真的變暗`);
      add('A3-3 dim-tables', probs.length === 0, probs.length ? probs.join('；') : `${n} 色逐色檢查：DIM、OFF 只映射到背景色，亮度 OFF ≤ DIM ≤ 原色；亮度 ≥ 0.3 的 ${dr.length} 色，DIM 亮度比中位數 ${md.toFixed(2)}、OFF ${mo.toFixed(2)}`);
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
    // 遮罩必須落在 layout 量測的位置內
    const inBox = (x, y, r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;
    const idOf = (key) => light.ZONES.find((z) => z.key === key).id;
    const bboxOf = (pts, pad = 0) => ({ x0: Math.min(...pts.map((p) => p[0])) - pad, x1: Math.max(...pts.map((p) => p[0])) + pad + 1, y0: Math.min(...pts.map((p) => p[1])) - pad, y1: Math.max(...pts.map((p) => p[1])) + pad + 1 });
    const camBox = (c) => { const b = bboxOf(c.cone); const r = c.ring; return { x0: Math.min(b.x0, r.cx - r.rx - 3), x1: Math.max(b.x1, r.cx + r.rx + 4), y0: Math.min(b.y0, r.cy - r.ry - 3), y1: Math.max(b.y1, r.cy + r.ry + 4) }; };
    const rules = [
      ...layout.cameras.map((c) => [`1F-cone${c.id}`, camBox(c)]),
      ['B1-screen', null], ['B2-screen', layout.b2Screen.glass],
    ];
    for (let p = 0; p < W * H; p += 1) {
      const m = mask[p]; if (!m) continue;
      const x = p % W; const y = (p / W) | 0;
      for (const [key, box] of rules) {
        if (m !== idOf(key)) continue;
        if (key === 'B1-screen') { if (!layout.screens.some((s) => inBox(x, y, s.glass))) { probs.push(`B1 螢幕光像素 (${x},${y}) 不在任何螢幕玻璃內`); } } else if (!inBox(x, y, box)) probs.push(`${key} 像素 (${x},${y}) 超出 layout 範圍`);
      }
      if (probs.length > 6) break;
    }
    add('A3-4 light-mask', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `遮罩 ${W}×${H}；${ids.length} 個區域（${[...floors].join('、')}；種類 ${[...kinds].join('、')}）每個至少 1 個像素（最少 ${Math.min(...count.slice(1))}）；編號都在宣告集合內；未入區 ${count[0]}；光錐 5 個獨立編號、螢幕光與光錐像素都在 layout 範圍內`);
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
    add('A3-5 apply-lighting', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `混合狀態兩次輸出雜湊相同（${sha(a).slice(0, 12)}）；全 on（{}、undefined、逐區 on）等於原圖；輸入未被修改；輸出皆為背景色；改動 ${changed} 個像素全在被指定的區域內且亮度不增；單關 1F-cone1 只改該區 ${diffC} 個像素；off 不亮於 dim；錯誤輸入丟出例外`);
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
    for (const k of ['sha256', 'promptSha256']) if (!/^[0-9a-f]{64}$/.test(m.source?.[k] || '')) probs.push(`source.${k} 不是 64 位十六進位`);
    if (!/Codex/.test(m.source?.generation || '') || !/ChatGPT/.test(m.source?.generation || '')) probs.push('generation 沒有寫明 Codex CLI 與 ChatGPT 帳號');
    if (!m.processing?.quantize || !m.processing?.resample || !m.processing?.crop) probs.push('processing 參數不完整');
    if (/[A-Za-z]:[\\/]|\/(?:users|home)\//i.test(raw)) probs.push('manifest 含有絕對路徑');
    if (/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|"(?:date|time|createdAt|generatedAt)"/i.test(raw)) probs.push('manifest 含有日期或時間欄位');
    add('A3-6 manifest', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `輸出 ${outs.length} 個模組與輸入 ${Object.keys(m.inputs || {}).length} 個檔案的 sha256 都與實際檔案相符；原圖與提示詞雜湊格式正確；記錄生成方式與處理參數；沒有絕對路徑與日期`);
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
      const errs = pg.errors.filter((e) => !/art\/raw\/d4/.test(e) && !/Failed to load resource/.test(e));
      if (errs.length) probs.push(`頁面錯誤：${errs.slice(0, 2).join('、')}`);
      add('A3-7 preview-render', probs.length === 0, probs.length ? probs.join('；') : `預覽頁全 on 畫布 ${on.w}×${on.h}（${on.n} 像素）逐像素都是 ${pal.PALETTE.length} 色調色盤的顏色，且與 Node 解碼結果雜湊相同；停機狀態（光錐 off、1F 燈條 dim、B1 螢幕 off）同樣全是調色盤色並與 applyLighting 一致；外部請求 0`);
    } finally { await pg.close(); }
  });
}
