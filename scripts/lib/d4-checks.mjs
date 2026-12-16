// D4-*：只針對 ?d4 模式的檢查（ADR 0003 第 2a 期）。由 verify.mjs 在瀏覽器段呼叫。
// 光敏沿用 V-D wcag-flash 的演算法與門檻（不放寬）：把 960×540 輸出以 10×10 區塊平均（等同先 2×2 平均縮成 480×270、再取 5×5 區塊），
// 區塊格數、面積門檻（3600 像素，以 480×270 計）、1 秒內超過 3 次閃爍的判定都與 V-D 相同。
import { checkE21 } from './d4-e21-checks.mjs';
import { eventDoc } from '../../src/d4/e21.js';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { engineerExclusion } from './d4-patrol-checks.mjs';
import { actorsAt } from '../../src/d4/actors.js';
import { actorFrames, opaqueActorPixels } from '../../src/d4/actor-sprites.js';
import { installD4 } from './d4-page.mjs';
import { checkAnnotation, checkConeContinuity, checkRingCoverage, checkTurnRate, motionRenderer } from './d4-motion-checks.mjs';

import { checkPhotoShapes, dataTextFrames, RACK_RECTS, TEXT_RECTS, TEXT_TIMES } from './d4-text-check.mjs';

function reservedRackPixel(frame, racks) {
  const reserved = __dv.PAL.slice(56, 64);
  for (const [x0, y0, x1, y1] of racks) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const index = reserved.indexOf(__dv.col(frame, (y * 960 + x) * 4));
      if (index >= 0) return [x, y, index + 56];
    }
  }
}

export function startD4Ambient(doc, numbers, formal) {
  const start = performance.now();
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./d4-motion-checks.mjs', import.meta.url), {
      workerData: { d4Ambient: { doc, numbers, formal } },
    });
    const complete = (data) => resolve({ ...data, ms: Math.round(performance.now() - start) });
    worker.once('message', (result) => complete({ result }));
    worker.once('error', (error) => complete({ error }));
    worker.once('exit', (code) => complete({ error: new Error(`環境掃描執行緒未回傳結果（結束碼 ${code}）`) }));
  }).catch((error) => ({ error, ms: Math.round(performance.now() - start) }));
}

export async function runD4(ctx) {
  const { ROOT, add, guard, selected, withPage, withIsolatedPage, json, numbers, SEG_INV, flash, allRequests, allFailed, origin, serveHits, ambient, doc } = ctx;
  const pal = await import(pathToFileURL(join(ROOT, 'src/palette-d4.js')).href);
  const lay = await import(pathToFileURL(join(ROOT, 'src/d4/layout.js')).href);
  const stateMod = await import(pathToFileURL(join(ROOT, 'src/d4/state.js')).href);
  const PALI = pal.PALETTE.map((h) => parseInt(h.slice(1), 16));
  const RES = Object.fromEntries(pal.RESERVED.map((r, i) => [r.role, pal.BG.length + i]));
  const Q = '?d4&states=demo&static&t=0';
  const OPT = { width: 1280, height: 720 };
  const installSrc = `(${installD4.toString()})(${JSON.stringify(SEG_INV)})`;
  const open = (q, opts, fn) => withPage(q, opts, async (pg) => { await pg.eval(installSrc); return fn(pg); });
  const sha = (arr) => createHash('sha256').update(Buffer.from(arr)).digest('hex');

  await guard('D4-clock source', () => {
    const sources = readdirSync(join(ROOT, 'src/d4'), { recursive: true, withFileTypes: true });
    const hits = [];
    for (const file of sources.filter((entry) => entry.isFile())) {
      const lines = readFileSync(join(file.parentPath, file.name), 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (/\b(?:(?:Date|performance)\s*\.|Math\s*\.\s*random\b)/.test(line)) hits.push(file.name + ':' + (i + 1));
      });
    }
    add('D4-clock source', hits.length === 0, hits.join('、') || 'D4 原始碼無非決定性時鐘或亂數');
  });

  const render = motionRenderer(doc, numbers);
  const maskTimes = [2, 25, 135, 136, 137];
  const maskSamples = () => maskTimes.map((t) => [t, [...engineerExclusion(t, doc)]]);
  for (const [id, check] of [
    ['D4-turn-rate', () => checkTurnRate(doc, render)],
    ['D4-cone-continuity', () => checkConeContinuity(render)],
    ['D4-ring-coverage', () => checkRingCoverage(render)],
    ['D4-B2 annotation', () => checkAnnotation(doc, render)],
  ]) await guard(id, () => { const result = check(); add(id, result.pass, result.detail); });

  await guard('D4-photo-shapes', () => open(Q, OPT, async (pg) => {
    const runtime = await pg.eval(`(() => {
      const palette = new Map(__dv.PAL.map((color, index) => [color, index]));
      return ${JSON.stringify(TEXT_TIMES)}.flatMap((t) => {
        __pf.renderAt(t);
        const frame = __dv.grab();
        return ${JSON.stringify(TEXT_RECTS)}.map(([x0, y0, x1, y1], i) => {
          const w = x1 - x0;
          const h = y1 - y0;
          const indices = [];
          for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
            indices.push(palette.get(__dv.col(frame, (y * 960 + x) * 4)) ?? 127);
          }
          return { w, h, indices, kind: i < 9 ? 'photo' : 'rack', annotation: i === 8, label: 't=' + t + ' 區域 ' + i };
        });
      });
    })()`);
    const root = new URL('../../', import.meta.url);
    const manifest = json('art/manifest.json');
    const data = checkPhotoShapes(dataTextFrames(), root, manifest);
    const screen = checkPhotoShapes(runtime, root, manifest);
    add('D4-photo-shapes', data.pass && screen.pass, '資料：' + data.detail + '；畫布：' + screen.detail);
  }));

  let pendingFlash;
  const flashId = 'D4-flash wcag';
  const lightingId = 'D4-lighting-transitions';
  const cameraFlashId = 'D4-e21-flash-camera';
  if (selected(flashId) || selected(lightingId) || selected(cameraFlashId)) {
    const start = performance.now();
    const complete = (outcome) => ({ ...outcome, ms: Math.round(performance.now() - start) });
    const formal = eventDoc(doc, json('data/d4-e21.json'));
    pendingFlash = Promise.all([
      Promise.resolve().then(() => checkFlash('?d4&static&t=0', formal, '正式')),
      selected(flashId) || selected(lightingId) ? checkFlash(Q, doc, '狀態示範') : null,
    ]).then(
      (result) => complete({ result }),
      (error) => complete({ error }),
    );
  }

  await checkE21(ctx);

  // ---------- D4-data：示範時間軸資料 ----------
  await guard('D4-data demo-timeline', () => {
    const probs = [];
    const states = new Set(doc.segments.map((s) => s.state));
    for (const need of ['run', 'slow', 'stop']) if (!states.has(need)) probs.push(`示範時間軸沒有 ${need} 段`);
    let expect = 0;
    for (const s of doc.segments) {
      if (s.from !== expect) probs.push(`${s.id} 沒有接上前一段（應從 ${expect} 開始）`);
      expect = s.to;
      if (s.demo !== true || s.source !== 'demo') probs.push(`${s.id} 必須標 demo:true 與出處 demo（示範狀態，不是真實事件）`);
      if (!doc.states[s.state]) probs.push(`${s.id} 的狀態 ${s.state} 沒有定義`);
    }
    if (expect !== doc.cycle) probs.push(`時間軸總長 ${expect} 與 cycle ${doc.cycle} 不符`);
    const zoneKeys = new Set(['1F-neon', '1F-cone1', '1F-cone2', '1F-cone3', '1F-cone4', '1F-cone5', 'B1-screen']);
    for (const [name, st] of Object.entries(doc.states)) for (const [k, v] of Object.entries(st.lights)) if (!zoneKeys.has(k) || !['on', 'dim', 'off'].includes(v)) probs.push(`${name} 的照明 ${k}=${v} 不合法`);
    const stop = doc.states.stop.lights;
    for (let i = 1; i <= 5; i += 1) if (stop[`1F-cone${i}`] !== 'off') probs.push('stop 時光錐必須 off');
    if (stop['1F-neon'] !== 'dim' || stop['B1-screen'] !== 'off') probs.push('stop 時 1F 燈條必須 dim、B1 螢幕必須 off');
    for (const s of ['run', 'slow']) if (Object.values(doc.states[s].lights).some((v) => v !== 'on')) probs.push(`${s} 的照明必須全亮`);
    if (!(doc.states.slow.density < doc.states.run.density) || doc.states.stop.density !== 0) probs.push('零件密度應 run > slow > stop(0)');
    // 速度表範圍引用 numbers.json，tier 與 source 必須相符
    const sp = doc.speedPanel;
    for (const k of [...sp.run, ...sp.slow, sp.stepKey]) {
      const n = numbers[k];
      if (!n) { probs.push(`speedPanel 引用的 ${k} 不在 numbers.json`); continue; }
      if (n.tier !== sp.tier || n.source !== sp.source) probs.push(`${k} 的 tier／source（${n.tier}／${n.source}）與 speedPanel（${sp.tier}／${sp.source}）不符`);
    }
    if (numbers[sp.run[0]].value !== 805 || numbers[sp.run[1]].value !== 850 || numbers[sp.slow[0]].value !== 385 || numbers[sp.slow[1]].value !== 415) probs.push('速度範圍應為 run 805–850、slow 385–415');
    // 不得有事件演出的欄位
    const stripped = { ...doc }; delete stripped['$comment']; delete stripped.sr; const txt = JSON.stringify(stripped);
    if (/alarm|beacon|bubble|警示燈|泡泡|eventId/i.test(txt.replace(/"sr":\{[^}]*\}/, ''))) probs.push('d4-world.json 不得有警示燈、泡泡或事件欄位（那是 2b 的工作）');
    // 世界純函式：同一個 t 在任何存取順序下結果相同
    const W1 = stateMod.createD4World({ doc, numbers }); const W2 = stateMod.createD4World({ doc, numbers });
    const ts = Array.from({ length: 300 }, (_, i) => i * 1.37 + 0.01).concat([3600.5, 86400.1]);
    const a = ts.map((t) => JSON.stringify(W1.at(t))); const b = new Array(ts.length);
    [...ts.keys()].reverse().forEach((i) => { b[i] = JSON.stringify(W2.at(ts[i])); });
    if (a.some((x, i) => x !== b[i])) probs.push('D4 世界狀態不是純函式（不同存取順序結果不同）');
    // 動作時鐘：停機段凍結，其餘每秒前進 1
    const tl = W1.timeline; const stopSeg = doc.segments.find((s) => s.state === 'stop');
    if (tl.motion(stopSeg.from + 0.1) !== tl.motion(stopSeg.to - 0.1)) probs.push('停機段內動作時鐘沒有凍結');
    if (Math.abs(tl.motion(5.5) - tl.motion(4.5) - 1) > 1e-9) probs.push('運轉段內動作時鐘應每秒前進 1');
    add('D4-data demo-timeline', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `示範時間軸 ${doc.segments.length} 段（${doc.segments.map((s) => `${s.state} ${s.from}–${s.to}`).join('、')}），循環 ${doc.cycle} 秒，每段 demo＋出處 demo；stop＝燈條 dim、光錐 off、B1 螢幕 off；速度範圍引用 numbers.json（tier／source 一致）；無事件欄位；${ts.length} 個時間點純函式`);
  });

  // ---------- D4-palette：多個時間點整張畫布逐像素都是 PALETTE 色；本期不得有警示紅、掃光、琥珀 ----------
  await guard('D4-palette', () => open(Q, OPT, async (pg) => {
    const r = await pg.eval(`(() => {
      const PALS = new Set(__dv.PAL); const forbidden = ${JSON.stringify([RES.alarmRed, RES.sweepRed, RES.amber])}.map((i) => __dv.PAL[i]);
      const times = [0, 5.3, 10, 19.9, 20.0, 25.5, 40, 49.9, 50.2, 55, 59.9, 60.0, 63.3, 71.9, 72.0, 80, 89.9, 90.1, 300.7, 3600.4];
      let bad = 0; let alpha = 0; let forb = 0; const sample = []; let mismatch = 0;
      for (const t of times) {
        __pf.renderAt(t); const d = __dv.grab(); const idx = __pf.frame().indices;
        for (let p = 0; p < __dv.W * __dv.H; p++) {
          const q = p * 4; const c = __dv.col(d, q);
          if (d[q + 3] !== 255) alpha++;
          if (!PALS.has(c)) { bad++; if (sample.length < 3) sample.push(t + ':' + c.toString(16)); }
          if (forbidden.includes(c)) forb++;
          if (c !== __dv.PAL[idx[p]]) mismatch++;
        }
      }
      return { n: times.length, bad, alpha, forb, sample, mismatch, w: document.getElementById('c').width, h: document.getElementById('c').height };
    })()`);
    const probs = [];
    if (r.w !== 960 || r.h !== 540) probs.push(`畫布尺寸 ${r.w}×${r.h}，應為 960×540`);
    if (r.bad) probs.push(`${r.bad} 個像素不是 PALETTE 色（${r.sample.join('、')}）`);
    if (r.alpha) probs.push(`${r.alpha} 個像素不是不透明`);
    if (r.forb) probs.push(`警示紅、掃光暗紅或琥珀出現 ${r.forb} 個像素（本期全畫面不得出現）`);
    if (r.mismatch) probs.push(`畫布與索引緩衝區有 ${r.mismatch} 個像素不一致`);
    add('D4-palette', probs.length === 0, probs.length ? probs.join('；') : `${r.n} 個時間點（涵蓋 run、slow、stop、循環接縫與 1 小時後）整張 960×540 畫布逐像素都是 ${pal.PALETTE.length} 色 PALETTE 的顏色（共 ${r.n * 960 * 540} 像素，非調色盤 0、半透明 0）；alarmRed、sweepRed、amber 像素 0；畫布與索引緩衝區逐像素一致`);
  }));

  // ---------- D4-paths：資料線光點路徑貼著背景裡的管線（路徑是量出來的，不是憑空畫的） ----------
  await guard('D4-paths data-lines', () => open(Q, OPT, async (pg) => {
    const probs = [];
    const r = await pg.eval(`(() => {
      const BG = __dv.pal.BG; const idx = __dv.base;
      const hsv = (hex) => { const r = parseInt(hex.slice(1, 3), 16) / 255; const g = parseInt(hex.slice(3, 5), 16) / 255; const b = parseInt(hex.slice(5, 7), 16) / 255; const mx = Math.max(r, g, b); const mn = Math.min(r, g, b); const d = mx - mn; let h = 0; if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; } return { h, s: mx ? d / mx : 0, v: mx }; };
      const pipe = BG.map((x) => { const c = hsv(x); return c.v >= 0.45 && c.s >= 0.4 && c.h >= 90 && c.h <= 205; });
      const out = {};
      for (const [name, P] of [['A', __dv.ly.PATH_A], ['B', __dv.ly.PATH_B]]) {
        let n = 0; let hit = 0; const miss = [];
        for (let i = 1; i < P.length; i++) {
          const len = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
          for (let s = 0; s <= len; s += 3) {
            const x = Math.round(P[i - 1][0] + (P[i][0] - P[i - 1][0]) * s / len); const y = Math.round(P[i - 1][1] + (P[i][1] - P[i - 1][1]) * s / len);
            n++; let ok = false;
            for (let dy = -2; dy <= 2 && !ok; dy++) for (let dx = -2; dx <= 2 && !ok; dx++) if (pipe[idx[(y + dy) * 960 + x + dx]]) ok = true;
            if (ok) hit++; else if (miss.length < 3) miss.push([x, y]);
          }
        }
        out[name] = { n, hit, miss };
      }
      // 光點真的畫在路徑上：run 時掃描 600 個時間點，找出「中心亮白、四鄰青色」的光點，其位置必須在路徑 2 像素內
      const PAL = __dv.PAL; const w = PAL[55]; const c = PAL[53]; let found = 0; let off = 0;
      const near = (P, x, y) => { for (let i = 1; i < P.length; i++) { const ax = P[i - 1][0], ay = P[i - 1][1], bx = P[i][0], by = P[i][1]; const dx = bx - ax, dy = by - ay; const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))); if (Math.hypot(ax + u * dx - x, ay + u * dy - y) <= 2.5) return true; } return false; };
      for (let k = 0; k < 400; k++) {
        __pf.renderAt(2 + k * 0.05); const d = __dv.grab();
        // 只掃管線附近：沿兩條路徑的外接區域
        for (const [P, bx0, by0, bx1, by1] of [[__dv.ly.PATH_A, 495, 85, 920, 320], [__dv.ly.PATH_B, 890, 375, 915, 478]]) {
          for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) {
            if (__dv.col(d, (y * 960 + x) * 4) !== w) continue;
            if (__dv.col(d, (y * 960 + x - 1) * 4) === c && __dv.col(d, (y * 960 + x + 1) * 4) === c && __dv.col(d, ((y - 1) * 960 + x) * 4) === c && __dv.col(d, ((y + 1) * 960 + x) * 4) === c) { found++; if (!near(P, x, y)) off++; }
          }
        }
      }
      out.dots = { found, off };
      return out;
    })()`);
    for (const k of ['A', 'B']) {
      const o = r[k];
      if (o.hit / o.n < 0.9) probs.push(`路徑 ${k} 只有 ${(100 * o.hit / o.n).toFixed(0)}% 的取樣點貼著管線（至少 90%；偏離處 ${JSON.stringify(o.miss)}）`);
    }
    if (r.dots.found < 20) probs.push(`run 時只找到 ${r.dots.found} 個資料光點（檢查失效或光點消失）`);
    if (r.dots.off) probs.push(`${r.dots.off} 個光點離開路徑超過 2.5 像素`);
    // 端點：A 起點在 1F 相機支架附近、終點在 B1 螢幕右緣；B 在 B2、B3 樓層內
    const L = lay.L; const A = lay.PATH_A; const B = lay.PATH_B;
    if (!(A[0][1] >= L.floors['1F'].y0 && A[0][1] < L.floors['1F'].y1 && L.cameras.some((c) => Math.hypot(c.ring.cx - A[0][0], c.ring.cy - A[0][1]) < 80))) probs.push('路徑 A 起點不在 1F 相機附近');
    const sc = L.screens[3].frame; const e = A[A.length - 1];
    if (!(Math.abs(e[0] - sc.x1) <= 6 && e[1] >= sc.y0 && e[1] <= L.screens[7].frame.y1)) probs.push('路徑 A 終點不在 B1 螢幕牆右緣');
    if (!(B[0][1] >= L.floors.B2.y0 && B[0][1] < L.floors.B2.y1 && B[B.length - 1][1] >= L.floors.B3.y0 && B[B.length - 1][1] < L.floors.B3.y1)) probs.push('路徑 B 必須從 B2 走到 B3');
    add('D4-paths data-lines', probs.length === 0, probs.length ? probs.join('；') : `資料線路徑 A（1F 相機→B1，${lay.PATH_A.length} 點）${r.A.hit}/${r.A.n} 個取樣點貼著背景管線、B（B2→B3）${r.B.hit}/${r.B.n}；畫面上量到 ${r.dots.found} 個光點，全部在路徑 2.5 像素內；起訖點對應 1F 相機、B1 螢幕牆右緣、B2、B3`);
  }));

  // ---------- D4-geometry：新增精靈座標都落在背景對應的位置 ----------
  await guard('D4-geometry sprite-layout', () => {
    const probs = [];
    const L = lay.L; const inb = (x, y) => x >= 0 && x < 960 && y >= 0 && y < 540;
    const inR = (p, r) => p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;
    const f1 = L.floors['1F'];
    for (const p of [...lay.CHUTE, lay.BOWL.exit, lay.ARM.rest, lay.ARM.pick, lay.ARM.ok, lay.ARM.ng, lay.ARM.pivot]) if (!inb(p[0], p[1]) || p[1] < f1.y0 || p[1] > f1.y1) probs.push(`1F 精靈座標 ${p} 超出 1F`);
    // 轉盤零件環在轉盤橢圓內
    const T = L.turntable; if (!(lay.TURN.a < T.rx && lay.TURN.b < T.ry && lay.TURN.cx === T.cx && lay.TURN.cy === T.cy)) probs.push('零件環必須在轉盤橢圓內並同心');
    // 輸送帶、分揀臂、料箱
    if (!(lay.BELT.x0 >= L.conveyor.x0 && lay.BELT.x1 <= L.conveyor.x1 + 2)) probs.push('履帶範圍超出輸送帶');
    if (!(lay.BIN.ok.x0 >= L.binOk.x0 && lay.BIN.ok.x1 <= L.binOk.x1 && lay.BIN.ng.x0 >= L.binNg.x0 && lay.BIN.ng.x1 <= L.binNg.x1)) probs.push('料箱堆高範圍超出箱體');
    if (!inR(lay.ARM.ok, L.binOk) && !(lay.ARM.ok[0] >= L.binOk.x0 && lay.ARM.ok[0] <= L.binOk.x1)) probs.push('分揀臂良品落點不在良品箱上方');
    if (!(lay.ARM.ng[0] >= L.binNg.x0 && lay.ARM.ng[0] <= L.binNg.x1)) probs.push('分揀臂不良品落點不在不良品箱上方');
    // 七段速度表：在 1F 內、在左側牆面、每位至少 5×9
    const S = lay.SPEED_PANEL; const w = S.digits * S.dw + (S.digits - 1) * S.gap + 2 * S.pad;
    if (S.dw < 5 || S.dh < 9) probs.push(`七段字每位 ${S.dw}×${S.dh}，至少 5×9`);
    if (!(S.x >= L.interior.x0 && S.x + w <= 276 && S.y >= L.neon['1F'].y1 && S.y + S.dh + 2 * S.pad <= L.feeder.y0)) probs.push('速度表位置不在 1F 左側牆面空地（送料盤上方、相機支架左側）');
    // 電梯廂在井道玻璃內，位於 1F
    const gl = L.shaft.glass; const c = lay.CAR;
    if (!(c.x0 >= gl.x0 && c.x1 <= gl.x1 && c.y0 >= f1.y0 && c.y1 <= L.floorLine['1F'] + 1)) probs.push('電梯廂不在井道玻璃內的 1F 位置');
    // 機櫃 LED 在機櫃內
    for (const rk of L.racks) { if (!(rk.x0 + 8 + 2 * 8 + 2 <= rk.x1 && rk.y0 + 7 + 5 + 2 <= rk.y1)) probs.push('機櫃 LED 超出機櫃'); }
    if (doc.racks.ledsPerRack > 6) probs.push('每櫃 LED 超過版面容量');
    // 雨與水窪範圍
    if (lay.RAIN.y1 > L.floors.roof.y1 || lay.PUDDLE.y0 < L.floors.ground.y0) probs.push('雨必須在天空帶、水窪在地面帶');
    add('D4-geometry sprite-layout', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `1F 精靈（送料盤出口、斜槽、轉盤零件環 a=${lay.TURN.a} b=${lay.TURN.b} 在橢圓 ${T.rx}×${T.ry} 內、履帶、分揀臂、料箱）都在 1F 範圍與對應機台內；速度表每位 ${S.dw}×${S.dh}（≥5×9）在送料盤上方、相機支架左側；電梯廂在井道玻璃內；機櫃 LED 在 7 台機櫃內；雨在天空帶、水窪在地面帶`);
  });

  // ---------- D4-deterministic：同一個 t 載入兩次、不同視窗大小，主畫布雜湊相同；與存取順序無關 ----------
  await guard('D4-deterministic', async () => {
    const probs = [];
    const ts = [0.5, 8, 19.5, 33.3, 47, 55, 61, 65.5, 71.9, 77, 89.9, 123.4];
    const run = async (opts) => {
      const hs = [];
      for (const t of ts) await withPage(`?d4&static&t=${t}`, opts, async (pg) => { await pg.eval(installSrc); hs.push(await pg.eval('(() => { const d = __dv.grab(); return __dv.fnv(d, 0, 0, 960, 540) + "-" + __dv.fnv(d, 0, 0, 960, 540, 12345); })()')); });
      return hs;
    };
    const batches = await Promise.allSettled([
      run({ width: 1280, height: 720 }),
      run({ width: 1366, height: 768 }),
    ]);
    for (const batch of batches) if (batch.status === 'rejected') throw batch.reason;
    const [a, b] = batches.map(({ value }) => value);
    ts.forEach((t, i) => { if (a[i] !== b[i]) probs.push(`t=${t} 兩次載入（不同視窗大小）的內部畫布雜湊不同`); });
    if (new Set(a).size < ts.length - 1) probs.push(`不同時間點的畫面雜湊幾乎相同（${new Set(a).size}/${ts.length}），檢查失效`);
    // 存取順序：先亂跑 200 個其他時間，再回頭畫指定的 t，雜湊必須和一開始相同
    let orderDiff = 0;
    await open('?d4&static&t=3', OPT, async (pg) => {
      const first = await pg.eval(`(() => { const o = {}; for (const t of ${JSON.stringify(ts)}) { __pf.renderAt(t); o[t] = __dv.fnv(__dv.grab(), 0, 0, 960, 540); } return o; })()`);
      const second = await pg.eval(`(() => { const o = {}; for (let i = 0; i < 200; i++) __pf.renderAt(Math.abs(Math.sin(i) * 500)); for (const t of ${JSON.stringify([...ts].reverse())}) { __pf.renderAt(t); o[t] = __dv.fnv(__dv.grab(), 0, 0, 960, 540); } return o; })()`);
      for (const t of ts) if (first[t] !== second[t]) orderDiff += 1;
    });
    if (orderDiff) probs.push(`${orderDiff} 個時間點的畫面與存取順序有關`);
    add('D4-deterministic', probs.length === 0, probs.length ? probs.slice(0, 4).join('；') : `${ts.length} 個時間點各載入兩次（1280×720 與 1366×768），960×540 內部畫布（兩組 32 位元雜湊）逐一相同；各時間點畫面互不相同（${new Set(a).size} 種）；先亂跑 200 個時間再回頭重畫，雜湊不變`);
  });

  // ---------- D4-seg 七段字解碼（逐格）與狀態對應的速度範圍 ----------
  await guard('D4-seg placement', () => {
    const { L, SPEED_PANEL: S } = lay;
    const panel = { x0: S.x, y0: S.y, x1: S.x + 26, y1: S.y + 17 };
    const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
    const ellipse = ({ cx, cy, rx, ry }) => ({ x0: cx - rx, y0: cy - ry, x1: cx + rx + 1, y1: cy + ry + 1 });
    const cone = (points) => {
      const xs = points.map(([x]) => x);
      const ys = points.map(([, y]) => y);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs) + 1, y1: Math.max(...ys) + 1 };
    };
    const obstacles = [
      ['相機支架', { x0: 276, y0: 104, x1: 589, y1: 178 }],
      ['燈具', L.neon['1F']],
      ['送料盤', L.feeder],
      ['轉盤', ellipse(L.turntable)],
      ...L.cameras.flatMap(({ id, ring, cone: points }) => [[`相機燈具 ${id}`, ellipse(ring)], [`光錐 ${id}`, cone(points)]]),
    ];
    const problems = [];
    if (panel.x0 < L.interior.x0 || panel.x1 > L.interior.x1 ||
        panel.y0 < L.floors['1F'].y0 || panel.y1 > L.floorLine['1F']) problems.push('外框超出 1F 室內');
    for (const [name, box] of obstacles) if (overlaps(panel, box)) problems.push('外框重疊 ' + name);
    let top = Infinity;
    let contact;
    for (let i = 0; i < 180 * 60; i++) {
      for (const actor of actorsAt(i / 60, doc)) {
        const atlas = doc.actors.definitions[actor.id].atlas;
        for (const p of opaqueActorPixels(actor, actorFrames[atlas][actor.floor][actor.frame])) {
          const y = Math.floor(p / L.w);
          const x = p % L.w;
          if (actor.floor === '1F' || (y >= L.floors['1F'].y0 && y < L.floorLine['1F'])) top = Math.min(top, y);
          if (x >= panel.x0 && x < panel.x1 && y >= panel.y0 && y < panel.y1) contact ??= actor.id + '，格 ' + i;
        }
      }
    }
    if (contact) problems.push('外框重疊人物 ' + contact);
    if (!(panel.y1 < top)) problems.push('面板底緣未高於 1F 人物頭頂（最上方像素 y=' + top + '）');
    if (panel.x0 !== 246 || panel.y0 !== 118 ||
        S.digits * S.dw + (S.digits - 1) * S.gap + 2 * S.pad !== 26 || S.dh + 2 * S.pad !== 17) {
      problems.push('面板座標或尺寸不符');
    }
    add('D4-seg placement', problems.length === 0, problems.join('；') ||
      '面板外框在 1F 室內，避開設備與光錐，60 fps 取樣 180 秒均高於人物頭頂且未重疊不透明像素');
  });

  await guard('D4-seg speed-decode', () => open(Q, OPT, async (pg) => {
    const movingRate = 4;
    const stoppedRate = 60;
    const minStopFrames = 30 * stoppedRate / movingRate;
    const NV = (k) => numbers[k].value;
    const scans = await pg.eval(`(() => {
      const minDigit = __dv.ly.SPEED_PANEL.dw + 'x' + __dv.ly.SPEED_PANEL.dh;
      return [0, 3600, 86400].map((offset) => {
        const o = {
          offset, minDigit, run: { n: 0, min: 1e9, max: -1 }, slow: { n: 0, min: 1e9, max: -1 },
          stop: { n: 0, blank: 0, off: 0, changedAt: null }, bad: [], mismatch: 0,
        };
        const duration = offset === 0 ? 180 : __pf.doc.cycle;
        const samples = [];
        for (let i = 0; i < duration * ${movingRate}; i++) {
          const t = offset + i / ${movingRate};
          if (!__pf.world.timeline.isStop(t)) samples.push(t);
        }
        for (let i = 0; i < duration * ${stoppedRate}; i++) {
          const t = offset + i / ${stoppedRate};
          if (__pf.world.timeline.isStop(t)) samples.push(t);
        }
        // 速度表在人物之後不透明描繪，遠端時間樣本可省略被覆蓋的人物層。
        const layers = { omitActors: offset !== 0 };
        let stoppedPanel;
        for (const t of samples) {
          const F = __pf.world.at(t);
          if (F.state === 'stop') {
            const panel = __dv.panelIndices(__pf.comp.render(t, layers).indices);
            stoppedPanel ??= panel;
            if (panel.some((color, i) => color !== stoppedPanel[i])) o.stop.changedAt ??= t;
            const r = __dv.decode(panel, true);
            o.stop.n++;
            if (r.s === '' && !panel.includes(__dv.pal.ROLE.segOn)) o.stop.blank++;
            if (r.on === 0 && r.off === 21) o.stop.off++;
            continue;
          }
          __pf.renderAt(t, layers);
          const r = __dv.decode();
          if (r.bad) o.bad.push('t=' + t + ' 有 ' + r.bad + ' 個線段探測點既不是亮也不是暗');
          const v = Number(r.s); const k = F.state; o[k].n++; o[k].min = Math.min(o[k].min, v); o[k].max = Math.max(o[k].max, v);
          if (r.s !== F.speedText) o.mismatch++;
        }
        return o;
      });
    })()`);
    const probs = [];
    const bands = [];
    for (const r of scans) {
      const label = `自 t=${r.offset}`;
      if (r.bad.length) probs.push(...r.bad.slice(0, 2));
      if (r.mismatch) probs.push(`${label} 有 ${r.mismatch} 格畫面解碼與資料不一致`);
      if (r.run.n < 100 || r.slow.n < 100 || r.stop.n < minStopFrames) probs.push(`${label} 取樣不足（run ${r.run.n}、slow ${r.slow.n}、stop ${r.stop.n}）`);
      if (!(r.run.min >= NV('speed.floatMin') && r.run.max <= NV('speed.floatMax'))) probs.push(`${label} run 解碼 ${r.run.min}–${r.run.max} 超出 ${NV('speed.floatMin')}–${NV('speed.floatMax')}`);
      if (!(r.slow.min >= NV('speed.lowMin') && r.slow.max <= NV('speed.lowMax'))) probs.push(`${label} slow 解碼 ${r.slow.min}–${r.slow.max} 超出 ${NV('speed.lowMin')}–${NV('speed.lowMax')}`);
      if (r.run.max - r.run.min < 5 || r.slow.max - r.slow.min < 5) probs.push(`${label} 速度沒有浮動（檢查失效）`);
      if (r.stop.changedAt !== null) probs.push(label + ' 停機時速度表區域改變，t=' + r.stop.changedAt);
      if (r.stop.blank !== r.stop.n || r.stop.off !== r.stop.n) probs.push(`${label} stop 時速度表沒有全部熄滅（解碼為空 ${r.stop.blank}／${r.stop.n}、21 個線段全暗 ${r.stop.off}／${r.stop.n}）`);
      bands.push(`${label}，run ${r.run.min}–${r.run.max}（${r.run.n} 格）、slow ${r.slow.min}–${r.slow.max}（${r.slow.n} 格）、stop 熄滅（${r.stop.n} 格）`);
    }
    add('D4-seg speed-decode', probs.length === 0, probs.length ? probs.join('；') : `運轉與降速每 0.25 秒解碼，停機以 60 fps 掃描（每位 ${scans[0].minDigit}，線段亮＝segOn、暗＝segOff），畫面與資料逐格一致；${bands.join('；')}`);
  }));

  // ---------- 狀態對應畫面：stop ----------
  const cfg = doc.segments; const seg = (s) => cfg.find((x) => x.state === s); const stopSeg = seg('stop');
  await guard('D4-state stop', () => open(Q, OPT, async (pg) => {
    const probs = [];
    const T = stopSeg.from + 2; const T2 = stopSeg.to - 1;
    const r = await pg.eval(`(() => {
      const L = __dv.ly.L; const T = ${T}; const T2 = ${T2}; const o = {};
      const turn = { x0: L.turntable.cx - L.turntable.rx, x1: L.turntable.cx + L.turntable.rx + 45, y0: L.turntable.cy - L.turntable.ry - 16, y1: L.turntable.cy + L.turntable.ry + 6 };
      const belt = { x0: 619, x1: 738, y0: 178, y1: 230 };
      const feeder = { x0: L.feeder.x0, x1: L.chute.x1 + 30, y0: L.feeder.y0, y1: L.feeder.y1 };
      const bins = { x0: L.binOk.x0, x1: L.binNg.x1, y0: L.binOk.y0, y1: L.binOk.y1 };
      const arm = { x0: 736, x1: 860, y0: 160, y1: 200 };
      const h = (t, r) => { __pf.renderAt(t, { omitActors: true }); return __dv.fnv(__dv.grab(), r.x0, r.y0, r.x1, r.y1); };
      o.same = {}; for (const [n, r] of Object.entries({ turn, belt, feeder, bins, arm })) o.same[n] = [h(T, r), h(T + 1 / 60, r), h(T + 1 / 12, r), h(T2, r)].every((x, i, a) => x === a[0]);
      // 光錐區域 = OFF（排除轉盤範圍內會有零件精靈的像素）
      __pf.renderAt(T, { omitActors: true }); const d = __dv.grab(); let cone = 0; let coneOk = 0; let coneSkip = 0;
      for (let i = 1; i <= 5; i++) { const id = __dv.zid['1F-cone' + i];
        for (let p = 0; p < 960 * 540; p++) { if (__dv.mask[p] !== id) continue; const x = p % 960; const y = (p / 960) | 0;
          if (__dv.inRect(x, y, turn) || __dv.inRect(x, y, belt) || __dv.inRect(x, y, feeder)) { coneSkip++; continue; }
          cone++; if (__dv.col(d, p * 4) === __dv.PAL[__dv.lt.OFF[__dv.base[p]]]) coneOk++; } }
      // 燈條 dim：1F 燈條區域的像素與 DIM 對應色相同（排除精靈）
      const panel = __dv.SP;
      const panelWidth = panel.digits * panel.dw + (panel.digits - 1) * panel.gap + 2 * panel.pad;
      const panelHeight = panel.dh + 2 * panel.pad;
      const panelRect = { x0: panel.x, y0: panel.y, x1: panel.x + panelWidth, y1: panel.y + panelHeight };
      const nid = __dv.zid['1F-neon']; let nn = 0; let nok = 0;
      for (let p = 0; p < 960 * 540; p++) { if (__dv.mask[p] !== nid) continue; const x = p % 960; const y = (p / 960) | 0; if (__dv.inRect(x, y, turn) || __dv.inRect(x, y, belt) || __dv.inRect(x, y, feeder) || __dv.inRect(x, y, bins) || __dv.inRect(x, y, arm) || __dv.inRect(x, y, panelRect) || y < 118) continue; nn++; if (__dv.col(d, p * 4) === __dv.PAL[__dv.lt.DIM[__dv.base[p]]]) nok++; }
      const stop = __pf.doc.segments.find((s) => s.state === 'stop');
      const screen = [];
      const pixels = new Set();
      for (const cell of __dv.ly.B1_CELLS) {
        for (let y = cell.y0; y < cell.y1; y++) for (let x = cell.x0; x < cell.x1; x++) pixels.add(y * 960 + x);
      }
      for (let p = 0; p < __dv.mask.length; p++) if (__dv.mask[p] === __dv.zid['B1-screen']) pixels.add(p);
      for (const p of pixels) screen.push([p, __dv.PAL[__dv.lt.OFF[__dv.base[p]]]]);
      const probes = [__dv.ly.PATH_A, __dv.ly.PATH_B].map((path) => {
        const points = new Set();
        for (let j = 1; j < path.length; j++) {
          const [x0, y0] = path[j - 1]; const [x1, y1] = path[j];
          const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
          for (let i = 0; i <= steps; i++) {
            const x = Math.round(x0 + (x1 - x0) * i / steps);
            const y = Math.round(y0 + (y1 - y0) * i / steps);
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) points.add((y + dy) * 960 + x + dx);
          }
        }
        return [...points];
      });
      const pathB = __dv.ly.PATH_B;
      const lengths = pathB.slice(1).map(([x, y], i) => Math.hypot(x - pathB[i][0], y - pathB[i][1]));
      const { dotOffset, dotEvery } = __pf.doc.annotate;
      const travelSpeed = __pf.doc.data.travelSpeed;
      const lengthB = lengths.reduce((sum, length) => sum + length, 0);
      const regions = Object.entries({ turn, belt, feeder, bins, arm });
      const panelPixels = [];
      for (let y = panel.y; y < panel.y + panelHeight; y++) {
        for (let x = panel.x; x < panel.x + panelWidth; x++) panelPixels.push(y * 960 + x);
      }
      const hasChanged = (frame, p) => __dv.col(frame, p * 4) !== __dv.col(d, p * 4);
      const lightPixels = { cone: [], neon: [] };
      for (let p = 0; p < __dv.mask.length; p++) {
        const zone = __dv.mask[p];
        if (zone >= __dv.zid['1F-cone1'] && zone <= __dv.zid['1F-cone5']) lightPixels.cone.push(p);
        if (zone === nid) lightPixels.neon.push(p);
      }
      const reservedInRack = (${reservedRackPixel.toString()});
      const rackChanges = L.racks.map(() => false);
      const ledColors = [__dv.PAL[37], __dv.PAL[42]];
      const reference = {};
      o.scan = { frames: 0, motion: null, screen: null, dotsA: null, dotsB: null, activeB: 0, regions: {} };
      const world = __pf.world;
      const before = world.at(stop.from - 1 / 12).m;
      for (let i = 0; stop.from + i / 12 < stop.to; i++) {
        const t = stop.from + i / 12;
        __pf.renderAt(t, { omitActors: true });
        const frame = __dv.grab();
        o.scan.frames++;
        o.reservedRack ??= reservedInRack(frame, ${JSON.stringify(RACK_RECTS)});
        if (Math.abs(world.at(t).m - before - 1 / 12) > 1e-9) o.scan.motion ??= t;
        for (const [name, region] of regions) {
          const hash = __dv.fnv(frame, region.x0, region.y0, region.x1, region.y1);
          reference[name] ??= hash;
          if (hash !== reference[name]) o.scan.regions[name] ??= t;
        }
        if (screen.some(([p, expected]) => __dv.col(frame, p * 4) !== expected)) o.scan.screen ??= t;
        for (const [name, positions] of Object.entries(lightPixels)) {
          // 完整遮罩含固定機台圖層。對照首張停機畫面，另驗未覆蓋的像素為 OFF 或 DIM。
          if (positions.some((p) => hasChanged(frame, p))) o.scan.regions[name] ??= t;
        }
        const speed = __dv.decode(frame);
        if (speed.s || speed.on || panelPixels.some((p) => hasChanged(frame, p))) o.scan.regions.speed ??= t;
        const white = __dv.PAL[55]; const cyan = __dv.PAL[53];
        const isDot = (p) => __dv.col(frame, p * 4) === white && [-960, -1, 1, 960].every((dp) => __dv.col(frame, (p + dp) * 4) === cyan);
        if (probes[0].some(isDot)) o.scan.dotsA ??= t;
        const dotsB = probes[1].filter(isDot);
        const age = t - dotOffset - Math.floor((t - dotOffset) / dotEvery) * dotEvery;
        let distance = age * travelSpeed;
        if (age >= 0 && age < lengthB / travelSpeed) {
          o.scan.activeB++;
          let j = 0;
          while (j < lengths.length - 1 && distance > lengths[j]) distance -= lengths[j++];
          const [x0, y0] = pathB[j]; const [x1, y1] = pathB[j + 1];
          const u = distance / lengths[j];
          const expected = Math.round(y0 + u * (y1 - y0)) * 960 + Math.round(x0 + u * (x1 - x0));
          if (dotsB.length !== 1 || !dotsB.includes(expected)) o.scan.dotsB ??= t;
        } else if (dotsB.length) o.scan.dotsB ??= t;
      }
      for (const i of [0, 1]) {
        const t = stop.to + i / 12;
        if (Math.abs(world.at(t).m - before - (i + 1) / 12) > 1e-9) o.scan.motion ??= t;
      }
      const hiddenAt = (t) => __dv.engineerMask(t);
      for (const [t, expected] of ${JSON.stringify(maskSamples())}) {
        __dv.compareMask(__dv.engineerMask(t), expected, t);
        __dv.compareMask(hiddenAt(t), expected, t);
      }
      for (const shift of [0, __pf.doc.cycle]) {
        const previous = new Map();
        for (let t = stop.from + shift; t < stop.to + shift; t += 1 / 12) {
          __pf.renderAt(t);
          const frame = __dv.grab();
          const hidden = hiddenAt(t);
          if (t === stop.from + shift) {
            const expected = ${JSON.stringify([0, doc.cycle].map((shift) =>
              [...engineerExclusion(stopSeg.from + shift, doc)]))};
            __dv.compareMask(hidden, expected[shift ? 1 : 0], t);
          }
          L.racks.forEach((rack, ri) => {
            if (rackChanges[ri] && shift === 0) return;
            for (let y = rack.y0; y < rack.y1; y++) for (let x = rack.x0; x < rack.x1; x++) {
              const p = y * 960 + x;
              if (hidden.has(p)) {
                previous.delete(p);
                continue;
              }
              const a = previous.get(p);
              const b = __dv.col(frame, p * 4);
              if (a !== b && (a === __dv.PAL[8] || b === __dv.PAL[8]) &&
                  (ledColors.includes(a) || ledColors.includes(b))) rackChanges[ri] = true;
              previous.set(p, b);
            }
          });
        }
        if (rackChanges.some((changed) => !changed)) break;
        if (!shift) rackChanges.fill(false);
      }
      o.rackChanges = rackChanges;
      o.cone = { n: cone, ok: coneOk, skip: coneSkip };
      // B1 螢幕區域只有 OFF 對應色
      const sid = __dv.zid['B1-screen']; let sn = 0; let sok = 0; let photoLike = 0;
      for (let p = 0; p < 960 * 540; p++) { if (__dv.mask[p] !== sid) continue; sn++; if (__dv.col(d, p * 4) === __dv.PAL[__dv.lt.OFF[__dv.base[p]]]) sok++; }
      o.screen = { n: sn, ok: sok };
      o.neon = { n: nn, ok: nok };
      const dc = __dv.decode(d); o.speed = dc;
      return o;
    })()`);
    for (const [n, ok] of Object.entries(r.same)) if (!ok) probs.push(`stop 時 ${n} 區域逐像素有變化（相鄰兩格或停機期間前後不同）`);
    for (const [name, t] of Object.entries(r.scan.regions)) probs.push(`stop 時 ${name} t=${t} 像素有變化`);
    if (r.reservedRack) probs.push(`機櫃出現保留色：${r.reservedRack}`);
    if (r.rackChanges.some((changed) => !changed)) probs.push('停機時有機櫃的 LED 沒有明滅');
    if (r.scan.motion !== null) probs.push(`停機動作時鐘中斷，t=${r.scan.motion}`);
    if (r.scan.screen !== null) probs.push(`B1 出現非 OFF 像素，t=${r.scan.screen}`);
    if (r.scan.dotsA !== null) probs.push(`停機時路徑 A 出現資料光點，t=${r.scan.dotsA}`);
    if (!r.scan.activeB || r.scan.dotsB !== null) probs.push(`停機時路徑 B 光點與例行時序或位置不符，t=${r.scan.dotsB}`);
    if (r.cone.n < 2000 || r.cone.ok !== r.cone.n) probs.push(`stop 時光錐區域 ${r.cone.n} 個像素中只有 ${r.cone.ok} 個等於 OFF 對應色`);
    if (r.screen.n < 10000 || r.screen.ok !== r.screen.n) probs.push(`stop 時 B1 螢幕區域 ${r.screen.n} 個像素中只有 ${r.screen.ok} 個是 OFF 對應色（出現畫面像素）`);
    if (r.neon.n < 20000 || r.neon.ok !== r.neon.n) probs.push(`stop 時 1F 燈條區域 ${r.neon.n} 個像素中只有 ${r.neon.ok} 個是 DIM 對應色`);
    if (r.speed.s !== '' || r.speed.on) probs.push(`stop 時速度表沒有熄滅（解碼 ${r.speed.s}，亮線段 ${r.speed.on}）`);
    add('D4-state stop', probs.length === 0, probs.length ? probs.join('；') : `stop（${stopSeg.from}–${stopSeg.to} 秒，取 t=${T}、t 加六十分之一秒、t 加十二分之一秒、t=${T2}）：另掃 ${r.scan.frames} 格（12fps）：機台區域全程雜湊相同，B1 全為 OFF，路徑 A 無光點、路徑 B 依例行時序移動（${r.scan.activeB} 格有光點），動作時鐘原地恢復；光錐區域 ${r.cone.n} 個像素全等於 OFF 對應色（另排除機台範圍 ${r.cone.skip} 個）；B1 螢幕區域 ${r.screen.n} 個像素全是 OFF 對應色（沒有照片像素）；1F 燈條 ${r.neon.n} 個像素全是 DIM 對應色；速度表熄滅`);
  }));

  // ---------- 狀態對應畫面：run（轉盤變化、B1 換圖、速度 805–850）與 slow（零件稀疏） ----------
  await guard('D4-state run', () => open(Q, OPT, async (pg) => {
    const probs = [];
    const runSeg = seg('run'); const T = runSeg.from + 10;
    const r = await pg.eval(`(() => {
      const L = __dv.ly.L; const T = ${T}; const o = {};
      const turn = { x0: L.turntable.cx - L.turntable.rx, x1: L.turntable.cx + L.turntable.rx + 1, y0: L.turntable.cy - L.turntable.ry - 16, y1: L.turntable.cy + L.turntable.ry + 6 };
      const belt = { x0: 619, x1: 738, y0: 178, y1: 230 };
      const h = (t, r) => { __pf.renderAt(t, { omitActors: true }); return __dv.fnv(__dv.grab(), r.x0, r.y0, r.x1, r.y1); };
      let tc = 0; let bc = 0; for (let k = 0; k < 24; k++) { if (h(T + k / 12, turn) !== h(T + (k + 1) / 12, turn)) tc++; if (h(T + k / 12, belt) !== h(T + (k + 1) / 12, belt)) bc++; }
      o.turnChanged = tc; o.beltChanged = bc;
      // B1 螢幕牆換圖：每十二分之一秒取 B1 螢幕區域雜湊，數有幾種；8 格各自是否有照片
      const g = __dv.ly.B1_CELLS; const set = new Set(); const cellH = g.map(() => new Set());
      const reservedInRack = (${reservedRackPixel.toString()});
      for (let k = 0; k < 12 * 20; k++) { __pf.renderAt(T + k / 12); const d = __dv.grab(); o.reservedRack ??= reservedInRack(d, ${JSON.stringify(RACK_RECTS)}); const all = g.map((c, i) => { const v = __dv.fnv(d, c.x0, c.y0, c.x1, c.y1); cellH[i].add(v); return v; }); set.add(all.join()); }
      o.wallStates = set.size; o.cellsWithPhotos = cellH.filter((s) => s.size >= 2).length;
      // 一次只換一格：相鄰取樣中變化的格數
      let multi = 0; let prev = null;
      for (let k = 0; k < 12 * 20; k++) { __pf.renderAt(T + k / 12); const d = __dv.grab(); const cur = g.map((c) => __dv.fnv(d, c.x0, c.y0, c.x1, c.y1)); if (prev) { const n = cur.filter((v, i) => v !== prev[i]).length; if (n > 1) multi++; } prev = cur; }
      o.multi = multi;
      const dc = __dv.decode(__dv.grab()); o.speed = dc;
      // 螢幕光 on：run 時 B1 螢幕區域與 OFF 不同
      __pf.renderAt(T); const d2 = __dv.grab(); const sid = __dv.zid['B1-screen']; let diff = 0; for (let p = 0; p < 960 * 540; p++) if (__dv.mask[p] === sid && __dv.col(d2, p * 4) !== __dv.PAL[__dv.lt.OFF[__dv.base[p]]]) diff++; o.screenOn = diff;
      return o;
    })()`);
    if (r.reservedRack) probs.push(`機櫃出現保留色：${r.reservedRack}`);
    if (r.turnChanged < 20) probs.push(`run 時轉盤區域相鄰兩格（十二分之一秒）只有 ${r.turnChanged}/24 次有變化`);
    if (r.beltChanged < 20) probs.push(`run 時輸送帶區域相鄰兩格只有 ${r.beltChanged}/24 次有變化`);
    if (r.wallStates < 6) probs.push(`run 時 20 秒內 B1 螢幕牆只有 ${r.wallStates} 種畫面（沒有輪播）`);
    if (r.cellsWithPhotos < 8) probs.push(`run 時只有 ${r.cellsWithPhotos}/8 格螢幕換過圖`);
    if (r.multi) probs.push(`相鄰取樣有 ${r.multi} 次同時換了 2 格以上（應每拍一格）`);
    if (r.screenOn < 5000) probs.push(`run 時 B1 螢幕區域與 OFF 幾乎相同（${r.screenOn}），螢幕沒有亮`);
    add('D4-state run', probs.length === 0, probs.length ? probs.join('；') : `run（取 t=${T} 起 20 秒，12fps）：轉盤區域相鄰兩格 ${r.turnChanged}/24 次有變化、輸送帶 ${r.beltChanged}/24；B1 螢幕牆出現 ${r.wallStates} 種畫面、8 格全部換過圖、每拍只換一格；螢幕區域 ${r.screenOn} 個像素非 OFF 色（螢幕亮著）`);
  }));
  await guard('D4-state slow', () => open(Q, OPT, async (pg) => {
    const probs = [];
    const runSeg = seg('run'); const slowSeg = seg('slow');
    const r0 = runSeg.to - 9; const s0 = slowSeg.to - 9; // 兩段各取最後 9 秒（零件從送料盤到轉盤有時間差，取段尾才反映該狀態）
    const r = await pg.eval(`(() => {
      const L = __dv.ly.L; const o = {};
      const turn = { x0: L.turntable.cx - L.turntable.rx, x1: L.turntable.cx + L.turntable.rx + 1, y0: L.turntable.cy - L.turntable.ry - 16, y1: L.turntable.cy + L.turntable.ry + 6 };
      const steel = new Set(__dv.PAL.slice(64, 76));
      const avg = (t0) => {
        let pixels = 0;
        for (let k = 0; k < 108; k++) {
          __pf.renderAt(t0 + k / 12);
          const frame = __dv.grab();
          for (let y = turn.y0; y < turn.y1; y++) for (let x = turn.x0; x < turn.x1; x++) {
            if (steel.has(__dv.col(frame, (y * 960 + x) * 4))) pixels++;
          }
        }
        return pixels / 108;
      };
      o.run = avg(${r0}, 'run'); o.slow = avg(${s0}, 'slow');
      const b = (t0, st) => { let s = 0; const n = 108; for (let k = 0; k < n; k++) s += __dv.diffCount(t0 + k / 12, st, { x0: 622, x1: 735, y0: 179, y1: 186 }); return s / n; };
      o.beltRun = b(${r0}, 'run'); o.beltSlow = b(${s0}, 'slow');
      // 記錄資料設定。畫出的角速度由 D4-turn-rate 另行量測。
      o.period = __pf.doc.machine.turntablePeriod;
      // 速度
      __pf.renderAt(${s0} + 1); o.speed = __dv.decode(__dv.grab()).s;
      o.states = [__pf.world.at(${r0}).state, __pf.world.at(${s0}).state];
      return o;
    })()`);
    const THRESH = 0.5; // 門檻：slow 的零件像素數須小於 run 的 50%（設計密度比為 0.25）
    if (r.states.join() !== 'run,slow') probs.push(`取樣時間的狀態不對：${r.states}`);
    if (!(r.run > 100)) probs.push(`run 時轉盤零件像素數只有 ${r.run.toFixed(0)}（檢查失效）`);
    if (!(r.slow < r.run * THRESH)) probs.push(`slow 轉盤零件像素數 ${r.slow.toFixed(0)} 不小於 run（${r.run.toFixed(0)}）的 ${THRESH * 100}%`);
    if (!(r.beltSlow < r.beltRun * THRESH)) probs.push(`slow 輸送帶零件像素數 ${r.beltSlow.toFixed(0)} 不小於 run（${r.beltRun.toFixed(0)}）的 ${THRESH * 100}%`);
    const v = Number(r.speed); if (!(v >= numbers['speed.lowMin'].value && v <= numbers['speed.lowMax'].value)) probs.push(`slow 時速度表解碼 ${r.speed}，不在 ${numbers['speed.lowMin'].value}–${numbers['speed.lowMax'].value}`);
    add('D4-state slow', probs.length === 0, probs.length ? probs.join('；') : `slow 對照 run（各取段尾 9 秒、108 格平均；轉盤以物件灰計數）：轉盤 ${r.slow.toFixed(0)} 對 ${r.run.toFixed(0)}（${(100 * r.slow / r.run).toFixed(0)}%）、輸送帶 ${r.beltSlow.toFixed(0)} 對 ${r.beltRun.toFixed(0)}；門檻＝低於 run 的 ${THRESH * 100}%；資料設定週期 ${r.period} 秒；slow 速度表 ${r.speed}`);
  }));

  // ---------- D4-flicker：週期性明滅登記 ----------
  await guard('D4-flicker registry', () => open(Q, OPT, async (pg) => {
    const probs = [];
    const FL = doc.flicker; const KEYS = ['rackLed', 'window', 'annotate', 'feederShake', 'speedPanel', 'photoSwap', 'ripple'];
    const rows = [];
    for (const k of KEYS) { if (!(k in FL)) { probs.push(`flicker 缺少 ${k}`); continue; } const hz = 1 / FL[k]; rows.push(`${k} ${hz.toFixed(2)}Hz`); if (!(FL[k] > 0) || hz > 2 + 1e-9) probs.push(`${k}＝${FL[k]} 秒，頻率 ${hz.toFixed(2)}Hz 超過 2Hz`); }
    for (const k of Object.keys(FL)) if (!KEYS.includes(k)) probs.push(`flicker 有未檢查的項目 ${k}`);
    // 實際使用的週期不得比登記的更快
    if (Math.min(...doc.racks.ledPeriods) < FL.rackLed) probs.push('機櫃 LED 實際週期比登記的短');
    if (doc.ambient.windowEvery < FL.window) probs.push('窗燈換格間隔比登記的短');
    if (doc.annotate.period < FL.annotate) probs.push('標注循環週期比登記的短');
    if (doc.machine.shakePeriod < FL.feederShake) probs.push('送料盤微震週期比登記的短');
    if (doc.machine.spawnEvery < FL.photoSwap) probs.push('B1 換圖間隔比登記的短');
    if (doc.speedPanel.frames[0] / 12 < FL.speedPanel) probs.push('速度表更新間隔比登記的短');
    if (doc.ambient.rippleSec < FL.ripple) probs.push('漣漪持續時間比登記的短');
    // 靜態掃描 src/d4：不得有寫死頻率的明暗切換或以時間直接取 sin／cos
    const dir = join(ROOT, 'src/d4');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      const code = readFileSync(join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      if (/Math\.floor\(\s*t\s*\*\s*[\d.]+\s*\)\s*(?:%\s*2|&\s*1)/.test(code)) probs.push(`src/d4/${f} 有寫死頻率的明暗切換`);
      if (/Math\.(?:sin|cos)\(\s*t\s*\*/.test(code)) probs.push(`src/d4/${f} 以時間直接取 sin／cos`);
      for (const m of code.matchAll(/\bhalf\(\s*[^,()]+,\s*([^)]*)\)/g)) if (!/^(FLK\.\w+|P)$/.test(m[1].trim())) probs.push(`src/d4/${f} 的 half(…, ${m[1].trim()}) 週期不是來自 d4-world.json`);
    }
    // 量測：每顆機櫃 LED 逐格取樣三段各 12 秒，任意 1 秒內變化次數 ≤ 4（＝2Hz 閃爍）
    const samples = maskSamples().map(([t, mask]) => {
      const reference = render(t, { omitActors: true }).indices;
      const actual = render(t).indices;
      const lit = mask.filter((p) => [37, 42].includes(reference[p]) && actual[p] !== reference[p] &&
        lay.L.racks.some((r) => p % 960 >= r.x0 && p % 960 < r.x1 &&
          Math.floor(p / 960) >= r.y0 && Math.floor(p / 960) < r.y1));
      return [t, mask, lit.map((p) => [p, PALI[reference[p]]])];
    });
    const led = await pg.eval(`(() => {
      const L = __dv.ly.L; const pos = [];
      for (const rk of L.racks) for (let y = rk.y0; y < rk.y1; y++) for (let x = rk.x0; x < rk.x1; x++) pos.push([x, y]);
      const series = pos.map(() => []);
      const index = new Map(pos.map(([x, y], n) => [y * 960 + x, n]));
      const hiddenAt = (t) => __dv.engineerMask(t);
      const read = (frame, p, hidden) => hidden.has(p) ? null : __dv.col(frame, p * 4);
      const unmasked = new Set();
      const samples = new Map(${JSON.stringify(samples)}.map(([t, mask, lit]) => [t, { mask, lit }]));
      for (const [t, { mask }] of samples) {
        __dv.compareMask(__dv.engineerMask(t), mask, t);
        __dv.compareMask(hiddenAt(t), mask, t);
      }
      let witnesses = 0;
      for (const start of [2, 128, 145]) {
        for (const values of series) values.push(null);
        for (let i = 0; i < 12 * 60; i++) {
          const t = start + i / 60;
          __pf.renderAt(t);
          const d = __dv.grab();
          const hidden = hiddenAt(t);
          if (samples.has(t)) __dv.compareMask(hidden, samples.get(t).mask, t);
          pos.forEach(([x, y], n) => {
            const p = y * 960 + x;
            series[n].push(read(d, p, hidden));
          });
          for (const [p, expected] of samples.get(t)?.lit ?? []) {
            if (read(d, p, unmasked) === expected || series[index.get(p)].at(-1) !== null) {
              throw new Error('B3 亮 LED 遮擋對照失敗，t=' + t);
            }
            witnesses++;
          }
        }
      }
      let worst = 0; const active = new Set();
      const off = __dv.PAL[8]; const on = new Set([__dv.PAL[37], __dv.PAL[42]]);
      series.forEach((s, n) => {
        const ch = [];
        const [x, y] = pos[n];
        for (let i = 1; i < s.length; i++) {
          if (s[i] === null || s[i - 1] === null || s[i] === s[i - 1]) continue;
          ch.push(i);
          if ((s[i] === off && on.has(s[i - 1])) || (s[i - 1] === off && on.has(s[i]))) active.add(y * 960 + x);
        }
        for (const c of ch) worst = Math.max(worst, ch.filter((x) => x >= c && x < c + 60).length);
      });
      let changing = 0;
      for (const p of active) {
        changing++;
        const lamp = [p];
        active.delete(p);
        for (const q of lamp) for (const next of [q - 1, q + 1, q - 960, q + 960]) {
          if (active.delete(next)) lamp.push(next);
        }
      }
      return { n: pos.length, worst, changing, witnesses };
    })()`);
    if (!led.witnesses) probs.push('B3 步行樣本缺少被遮住的亮 LED');
    if (led.worst > 4) probs.push(`機櫃 LED 在任意 1 秒內變化 ${led.worst} 次（>4 次，即超過 2 次閃爍）`);
    if (led.changing < 107) probs.push(`只有 ${led.changing} 顆 LED 有明滅（檢查失效）`);
    add('D4-flicker registry', probs.length === 0, probs.length ? probs.slice(0, 5).join('；') : `d4-world.json 登記的 ${KEYS.length} 個週期性明滅，頻率皆 ≤2Hz（${rows.join('、')}），實際使用的週期都不比登記的快；src/d4 靜態掃描沒有寫死頻率的明暗切換；機櫃 ${led.n} 個像素逐格量測三段各 12 秒，任意 1 秒內最多變化 ${led.worst} 次（≤4，即 ≤2Hz），${led.changing} 顆 LED 有明滅，${led.witnesses} 個亮 LED 像素通過遮擋對照`);
  }));

  // ---------- D4-flash 光敏：沿用 V-D wcag-flash 的演算法與門檻，分析一個完整正式循環（60fps） ----------
  async function checkFlash(query, scene, label) {
    const { analyzeAll, WCAG_CASES, DET_SRC, COMPACT_SRC, COMPACT_LIMIT, GW, GH, BW, AREA_PX, FPS_W } = flash;
    const { cycle, e21, segments } = scene;
    const stops = segments.filter(({ state }) => state === 'stop');
    // 探針落在照明遮罩內，避開人物、轉盤工件和燈罩。
    // B1 用熄屏色識別 off，允許亮屏正常換照片。
    const probes = {
      '1F-neon': [[316, 96], [791, 96], [532, 97], [223, 100]],
      '1F-cone1': [[375, 135], [372, 148], [376, 160], [378, 173]],
      '1F-cone2': [[457, 133], [453, 148], [453, 160], [461, 172]],
      '1F-cone3': [[519, 136], [542, 148], [523, 161], [512, 174]],
      '1F-cone4': [[337, 161], [341, 168], [340, 174], [346, 182]],
      '1F-cone5': [[567, 161], [568, 168], [580, 173], [573, 180]],
      'B1-screen': [[702, 255], [665, 259], [615, 263], [578, 267], [528, 271], [491, 275], [440, 279], [403, 283]],
    };
    const expected = Object.keys(probes).map((key) => key === '1F-neon' && e21 ?
      [{ from: e21.start, to: e21.recover }] : stops.map(({ from, to }) => ({ from, to })));
    const probs = [];
    const selfTest = [];
    for (const [name, fn, shouldFail] of WCAG_CASES) { const a = fn(); if (a.bad !== shouldFail) probs.push(`D4 光敏自測：${name} 應${shouldFail ? '失敗' : '通過'}`); selfTest.push(a.bad ? '失敗' : '通過'); }
    const t0 = Date.now();
    const N = Math.round(cycle * FPS_W);
    const res = await withIsolatedPage(query, OPT, async (pg) => {
      await pg.eval(installSrc);
      return flash.scanWithDeadline(pg, 'D4 全週期光敏量測', 200000, `(() => {
      const PALc = ${JSON.stringify(PALI)};
      const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
      // Canvas RGBA is read as packed pixels. Keep the RGB lookup in that byte order.
      const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
      const LUT = new Int8Array(1 << 24).fill(-1);
      PALc.forEach((v, i) => {
        const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
        LUT[littleEndian ? (b << 16) | (g << 8) | r : v] = i;
      });
      const Rl = PALc.map((v) => lin((v >> 16) & 255)); const Gl = PALc.map((v) => lin((v >> 8) & 255)); const Bl = PALc.map((v) => lin(v & 255));
      const Yl = PALc.map((v, i) => 0.2126 * Rl[i] + 0.7152 * Gl[i] + 0.0722 * Bl[i]);
      const mk = (${DET_SRC}); const compact = (${COMPACT_SRC}); const np = { count: 0, first: null };
      const n = ${GW * GH}; const det = mk(n, 0.1, 20);
      const cg = document.getElementById('c').getContext('2d'); const BS = ${BW * 2}; const AREA = BS * BS;
      const averages = new Float64Array(n * 4);
      const outsidePalette = new Uint32Array(n);
      const lit = __dv.litOf('run'), dark = __dv.litOf('stop');
      const expected = ${JSON.stringify(expected)};
      const lighting = Object.entries(${JSON.stringify(probes)}).map(([key, xy]) => {
        const points = xy.map(([x, y]) => y * 960 + x);
        if (points.some((p) => __dv.mask[p] !== __dv.zid[key] || lit[p] === dark[p])) {
          throw new Error(key + ' 照明探針不在有效遮罩內');
        }
        return { key, points, edges: 0, prior: null, mismatch: null };
      });
      const cameraStats = { cuts: 0, redArea: 0, window: 0 };
      const redColors = new Set([${RES.alarmRed}, ${RES.sweepRed}]);
      const redAreaByBlock = new Uint16Array(n);
      const event = __pf.doc.e21;
      let priorCamera = 'full';
      let previous;
      for (let i = 0; i <= ${N}; i++) {
        const t = i / ${FPS_W};
        __pf.renderAt(t);
        const rgba = cg.getImageData(0, 0, 960, 540).data;
        const { info, worldIndices } = __pf.frame();
        const camera = info.beat?.camera ?? 'full';
        const cut = camera !== priorCamera;
        priorCamera = camera;
        cameraStats.cuts += Number(cut);
        const inWindow = !!event && t >= event.start - 1 && t <= event.end + 1;
        if (inWindow) cameraStats.window++;
        for (let j = 0; j < lighting.length; j++) {
          const probe = lighting[j];
          const shaded = expected[j].some(({ from, to }) => t >= from && t < to);
          let darkCount = 0, litCount = 0;
          for (const p of probe.points) {
            const color = PALc[worldIndices[p]];
            darkCount += Number(color === PALc[dark[p]]);
            litCount += Number(probe.key === 'B1-screen' ? color !== PALc[dark[p]] : color === PALc[lit[p]]);
          }
          const actual = darkCount === probe.points.length ? true : litCount === probe.points.length ? false : null;
          if (probe.prior !== null && probe.prior !== actual) probe.edges++;
          if (actual !== shaded) probe.mismatch ??= t;
          probe.prior = actual;
        }
        if (i === ${N}) break;
        const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length / 4);
        let redArea = 0;
        for (let by = 0; by < ${GH}; by++) for (let bx = 0; bx < ${GW}; bx++) {
          const x0 = bx * BS; const y0 = by * BS; const block = by * ${GW} + bx;
          const channel = block * 4;
          // Every frame still reaches the detector. Reuse averages only for a pixel-identical block.
          let same = i > 0;
          if (same) rows: for (let dy = 0; dy < BS; dy++) {
            const start = (y0 + dy) * 960 + x0;
            for (let p = start; p < start + BS; p++) {
              if (pixels[p] !== previous[p]) { same = false; break rows; }
            }
          }
          if (!same) {
            let sumY = 0, sumR = 0, sumG = 0, sumB = 0, bad = 0, red = 0;
            for (let dy = 0; dy < BS; dy++) {
              const start = (y0 + dy) * 960 + x0;
              for (let dx = 0; dx < BS; dx++) {
                const pixel = pixels[start + dx];
                let k = LUT[littleEndian ? pixel & 0xffffff : pixel >>> 8];
                if (k < 0) { bad++; np.first ??= [i, x0 + dx, y0 + dy]; k = 0; }
                if (inWindow && redColors.has(k)) red++;
                sumY += Yl[k]; sumR += Rl[k]; sumG += Gl[k]; sumB += Bl[k];
              }
            }
            averages[channel] = sumY / AREA; averages[channel + 1] = sumR / AREA;
            averages[channel + 2] = sumG / AREA; averages[channel + 3] = sumB / AREA;
            outsidePalette[block] = bad;
            redAreaByBlock[block] = red;
          }
          if (inWindow) redArea += redAreaByBlock[block];
          np.count += outsidePalette[block];
          det.step(i, block, averages[channel], averages[channel + 1], averages[channel + 2], averages[channel + 3]);
          // 每次硬切在每一個區塊至少記一次變化。已記入的實測變化不重複計。
          if (cut && det.g.ch[block]?.at(-1) !== i) (det.g.ch[block] ??= []).push(i);
        }
        if (inWindow) cameraStats.redArea = Math.max(cameraStats.redArea, redArea);
        previous = pixels;
        if ((i + 1) % 600 === 0) console.info('verify-frame-progress', i + 1);
      }
      const cp = compact(det, ${COMPACT_LIMIT});
      const stopBlocks = {};
      for (const { key } of lighting) {
        const id = __dv.zid[key], blocks = new Set();
        for (let p = 0; p < __dv.mask.length; p++) if (__dv.mask[p] === id) {
          blocks.add(Math.floor(p / (960 * BS)) * ${GW} + Math.floor((p % 960) / BS));
        }
        stopBlocks[key] = [...blocks];
      }
      return { ev: { g: cp.g, r: cp.r }, overflow: cp.overflow, nonPal: np, lighting, stopBlocks, cameraStats };
    })()`);
    });
    const dec = (list) => { const o = {}; for (const { a, bs } of list) for (const b of bs) o[b] = a; return o; };
    const ev = { g: dec(res.ev.g), r: dec(res.ev.r) };
    if (res.nonPal.count > 0) probs.push(`非調色盤像素 ${res.nonPal.count} 個（量測失效）`);
    if (res.overflow) probs.push('極端閃爍：曾閃爍的區塊與變化次數超過上限');
    const a = analyzeAll(ev);
    const cameraFlash = e21 && {
      pass: !a.bad && !res.overflow && !res.nonPal.count && res.cameraStats.cuts === 4 &&
        res.cameraStats.window === Math.round((e21.end - e21.start + 2) * FPS_W) + 1,
      detail: res.cameraStats.window + ' 格，' + res.cameraStats.cuts + ' 次全畫面切換，輸出紅燈與掃光峰值 ' +
        res.cameraStats.redArea + ' px。半尺寸一般／紅色閃爍面積 ' + a.g.worst + '／' + a.r.worst +
        ' px，門檻 ' + AREA_PX + ' px',
    };
    if (a.g.bad) probs.push(`一般閃爍：任意 1 秒內超過 3 次，合併面積 ${a.g.worst} 像素 > ${AREA_PX}（x=${a.g.where[0]} y=${a.g.where[1]}，約第 ${a.g.where[2]} 秒）`);
    if (a.r.bad) probs.push(`紅色閃爍：合併面積 ${a.r.worst} 像素 > ${AREA_PX}`);
    const mismatches = res.lighting.flatMap(({ key, edges, mismatch }, i) => {
      const count = expected[i].length * 2;
      return mismatch !== null || edges !== count ?
        [key + ' 實際切換 ' + edges + ' 次、預期 ' + count + ' 次，首個不符 t=' + mismatch] : [];
    });
    const lighting = { pass: mismatches.length === 0, detail: label + ' ' + (N + 1) + ' 格，' +
      res.lighting.map(({ key, edges }) => key + ' ' + edges + ' 次').join('、') +
      (mismatches.length ? '；' + mismatches.join('；') : '') };
    let stopDetail = '';
    for (const { from, to } of stops) {
      const restricted = (events, indices) => Object.fromEntries(indices.flatMap((b) => {
        const frames = events[b]?.filter((i) => i >= from * FPS_W && i < to * FPS_W);
        return frames?.length ? [[b, frames]] : [];
      }));
      const stats = (indices) => {
        const { g, r } = analyzeAll({ g: restricted(ev.g, indices), r: restricted(ev.r, indices) });
        return g.worst + '／' + r.worst + ' px';
      };
      stopDetail += '；停機 ' + (to - from) * FPS_W + ' 格，一般／紅色閃爍面積全畫面 ' +
        stats(Object.keys({ ...ev.g, ...ev.r })) + '，' + Object.entries(res.stopBlocks)
          .map(([key, indices]) => key + ' ' + stats(indices)).join('、');
    }
    const sec = Math.round((Date.now() - t0) / 1000);
    return { lighting, cameraFlash, pass: probs.length === 0, detail: (probs.length ? probs.join('；') : `完整${label}循環 ${cycle} 秒（${N} 格，60fps）：960×540 輸出以 10×10 區塊平均（等同先 2×2 平均縮成 480×270、再取 5×5 區塊）共 ${GW}×${GH} 格，沿用 V-D 演算法與門檻（1 秒內超過 3 次閃爍且合併面積 >${AREA_PX} 像素，以 480×270 計）：一般閃爍最大面積 ${a.g.worst} 像素（${a.g.hot} 個區塊曾超過 3 次／秒）、紅色 ${a.r.worst} 像素；非調色盤像素 0；耗時 ${sec} 秒；自測 ${WCAG_CASES.length} 例結果正確`) + stopDetail };
  }

  if (pendingFlash) {
    const { result, error, ms } = await pendingFlash;
    await guard(cameraFlashId, () => {
      if (error) { add(cameraFlashId, false, error.message, ms); return; }
      const { pass, detail } = result[0].cameraFlash;
      add(cameraFlashId, pass, detail, ms);
    });
    for (const id of [flashId, lightingId]) await guard(id, () => {
      if (error) { add(id, false, error.message, ms); return; }
      const [formal, demo] = result.map((check) => id === lightingId ? check.lighting : check);
      add(id, formal.pass && demo.pass, formal.detail + '；' + demo.detail, ms);
    });
  }

  if (ambient) await guard('D4-ambient', async () => {
    const { result, error, ms } = await ambient;
    if (error) { add('D4-ambient', false, error.message, ms); return; }
    for (const [id, check] of [
      ['D4-motion-light', result.flash],
      ['D4-patrol-flicker', result.patrolFlicker],
      ['D4-patrol-flicker-demo', result.patrolFlickerDemo],
      ['D4-rain', result.rain],
      ['D4-window-step', result.windows],
    ]) add(id, check.pass, check.detail, ms);
  });

  // ---------- D4-ui 無文字、無操作、無外部請求、只有一行標題 ----------
  await guard('D4-ui text-input-requests', async () => {
    const probs = [];
    let nTargets = 0;
    const startReq = allRequests.length;
    for (const [q, opts, label] of [['?d4&static&t=8', OPT, 'd4 單幀'], ['?d4', OPT, 'd4 播放'], ['?d4&kiosk&static&t=70', { width: 1920, height: 1080 }, 'd4 kiosk'], ['?d4', { width: 1280, height: 720, reducedMotion: true }, 'd4 減少動態']]) {
      await withPage(q, opts, async (pg) => {
        const m = await pg.eval(`(() => {
          const hidden = (n) => { for (let e = n; e && e !== document.documentElement; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') return true; const b = e.getBoundingClientRect(); if (b.width <= 1 && b.height <= 1) return true; } return false; };
          const vis = []; const hid = [];
          const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode(); n; n = w.nextNode()) { const t = n.textContent.trim(); if (!t) continue; const p = n.parentElement; if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(p.tagName)) continue; (hidden(p) ? hid : vis).push(t); }
          const pseudo = []; for (const e of document.querySelectorAll('*')) for (const ps of ['::before', '::after']) { const c = getComputedStyle(e, ps).content; if (c && c !== 'none' && c !== 'normal') pseudo.push(e.tagName + ps); }
          const title = document.getElementById('title'); const tr = title.getBoundingClientRect(); const st = document.getElementById('stage').getBoundingClientRect(); const lh = parseFloat(getComputedStyle(title).lineHeight);
          const css = []; for (const sh of document.styleSheets) { let rules = []; try { rules = [...sh.cssRules]; } catch (e) { continue; } for (const r of rules) if (r.selectorText && /:(hover|focus|active|focus-within|focus-visible)/.test(r.selectorText)) css.push(r.selectorText); }
          return {
            focus: document.querySelectorAll('a[href],button,input,select,textarea,summary,iframe,label,[tabindex],[contenteditable],[draggable="true"],[role="button"],[role="link"],[accesskey]').length,
            inline: /on(click|dblclick|key|mouse|pointer|touch|drag|wheel)[a-z]*=/i.test(document.documentElement.outerHTML),
            vis, hidN: hid.length, pseudo, title: title.textContent, titleH: tr.height, lineH: lh, titleBottom: tr.bottom, stageTop: st.top, d4: !!window.__pf.d4, css,
            live: [document.getElementById('live').getAttribute('role'), document.getElementById('live').getAttribute('aria-live')],
          };
        })()`);
        if (!m.d4) probs.push(`${label}：沒有進入 d4 模式`);
        if (m.focus) probs.push(`${label}：有 ${m.focus} 個可聚焦或可點擊的元素`);
        if (m.inline) probs.push(`${label}：HTML 內有 on* 事件屬性`);
        if (m.vis.length !== 1 || m.vis[0] !== m.title) probs.push(`${label}：可見文字應只有標題，實際 ${m.vis.length} 段：${m.vis.slice(0, 3).join('｜')}`);
        if (/\d/.test(m.vis.join(''))) probs.push(`${label}：可見文字含阿拉伯數字`);
        if (m.pseudo.length) probs.push(`${label}：有 ::before／::after 生成文字`);
        if (m.hidN < 1) probs.push(`${label}：找不到視覺隱藏的描述（檢查失效）`);
        if (m.titleH > m.lineH * 1.5 + 12) probs.push(`${label}：標題超過一行（高 ${m.titleH}、行高 ${m.lineH}）`);
        if (m.titleBottom > m.stageTop + 0.5) probs.push(`${label}：標題壓在畫布上`);
        if (m.live.join() !== 'status,polite') probs.push(`${label}：aria-live 區域不是 status／polite`);
        if (m.css.length) probs.push(`${label}：CSS 有互動偽類 ${m.css[0]}`);
        const { root } = await pg.send('DOM.getDocument', { depth: -1 });
        const { nodeIds } = await pg.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '*' });
        const ids = [];
        for (const nodeId of nodeIds) { const { object } = await pg.send('DOM.resolveNode', { nodeId }); ids.push(object.objectId); }
        for (const expr of ['window', 'document']) { const r = await pg.send('Runtime.evaluate', { expression: expr }); ids.push(r.result.objectId); }
        const ALLOWED = new Set(['resize', 'visibilitychange', 'load', 'DOMContentLoaded', 'error', 'unhandledrejection', 'pageshow', 'pagehide']);
        for (const objectId of ids) { const { listeners } = await pg.send('DOMDebugger.getEventListeners', { objectId }); for (const l of listeners) if (!ALLOWED.has(l.type)) probs.push(`${label}：有 ${l.type} 事件處理器`); }
        nTargets += ids.length;
        if (pg.errors.length) probs.push(`${label}：頁面錯誤 ${pg.errors[0]}`);
      });
    }
    // 真實輸入不改變畫面與焦點
    await withPage('?d4&static&t=8', OPT, async (pg) => {
      const snap = () => pg.eval(`JSON.stringify([document.body.innerHTML.length, document.activeElement && document.activeElement.tagName, __pf.engine.paused, Array.from(__pf.frame().indices.slice(0, 200000)).reduce((a, b) => (a * 31 + b) >>> 0, 7)])`);
      const before = await snap();
      await pg.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 640, y: 360, button: 'left', clickCount: 1 });
      await pg.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 640, y: 360, button: 'left', clickCount: 1 });
      for (const [key, code] of [['Tab', 'Tab'], [' ', 'Space'], ['Enter', 'Enter'], ['Escape', 'Escape'], ['ArrowRight', 'ArrowRight'], ['1', 'Digit1']]) { await pg.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code }); await pg.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code }); }
      const after = await snap();
      if (before !== after) probs.push(`輸入後畫面或狀態改變：${before} → ${after}`);
    });
    const mine = allRequests.slice(startReq);
    const bad = mine.filter((u) => !(u.startsWith(origin) || u.startsWith('data:')));
    if (bad.length) probs.push(`d4 頁面有外部請求 ${bad.length}：${bad.slice(0, 2).join('、')}`);
    add('D4-ui text-input-requests', probs.length === 0, probs.length ? [...new Set(probs)].slice(0, 5).join('；') : `?d4 的單幀、播放、kiosk、減少動態 4 種載入：可聚焦或可點擊元素 0、on* 屬性 0、互動偽類 0；可見文字只有一行網站標題（不含數字、不壓畫布）；檢查 ${nTargets} 個事件目標，只有 resize 等非互動監聽；真實滑鼠與鍵盤輸入後畫面與焦點不變；d4 頁面請求 ${mine.length} 筆，外部請求 0、頁面錯誤 0`);
  });

  // ---------- D4-fit 自動適配視窗 ----------
  await guard('D4-fit viewport', async () => {
    const probs = [];
    const rows = [];
    const measure = (pg) => pg.eval(`(() => { const title = document.getElementById('title').getBoundingClientRect(); const v = __pf.view(); return { iw: innerWidth, ih: innerHeight, th: title.height, tb: title.bottom, st: v.stage, canvas: v.canvas, view: v.view, smooth: v.smooth, k: v.k, ir: v.ir, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, plan: __pf.plan() }; })()`);
    const check = (label, m, wantInteger) => {
      const availW = m.iw; const availH = m.ih - m.th;
      const sw = m.st.width; const sh = m.st.height;
      if (sw > availW + 1 || sh > availH + 1) probs.push(`${label}：畫布 ${sw.toFixed(1)}×${sh.toFixed(1)} 超出可用空間 ${availW}×${availH}`);
      if (Math.abs(sw - availW) > 1 && Math.abs(sh - availH) > 1) probs.push(`${label}：沒有填滿可用空間（${sw.toFixed(1)}×${sh.toFixed(1)}／${availW}×${availH}）`);
      if (Math.abs(sw / sh - 16 / 9) > 0.01) probs.push(`${label}：比例 ${(sw / sh).toFixed(4)} 不是 16:9`);
      const vis = m.smooth ? m.view : m.canvas;
      if (Math.abs(vis.width - sw) > 1 || Math.abs(vis.height - sh) > 1) probs.push(`${label}：顯示中的畫布 ${vis.width}×${vis.height} 與舞台 ${sw}×${sh} 不符`);
      if (m.tb > m.st.top + 0.5) probs.push(`${label}：標題壓到畫布`);
      if (m.sw > m.iw || m.sh > m.ih + 1) probs.push(`${label}：有捲軸（${m.sw}×${m.sh}／${m.iw}×${m.ih}）`);
      if (wantInteger !== undefined && m.smooth === wantInteger) probs.push(`${label}：應走${wantInteger ? '整數倍' : '平滑縮小'}路徑`);
      if (m.smooth) { if (!['auto', 'smooth'].includes(m.ir) && m.ir !== 'auto') probs.push(`${label}：平滑路徑的 image-rendering 應為 auto，實際 ${m.ir}`); if (m.k * 960 < sw) probs.push(`${label}：中介畫布 ×${m.k} 小於顯示寬度（應先放大到不小於視窗再縮小）`); }
      else { if (!['pixelated', 'crisp-edges'].includes(m.ir)) probs.push(`${label}：整數倍路徑的 image-rendering 應為 pixelated，實際 ${m.ir}`); if (sw !== 960 * m.k || sh !== 540 * m.k) probs.push(`${label}：整數倍路徑的尺寸不是 960×540 的整數倍`); }
      rows.push(`${label}＝${sw.toFixed(0)}×${sh.toFixed(0)}（${m.smooth ? `平滑，中介 ×${m.k}` : `整數倍 ×${m.k} pixelated`}）`);
    };
    let th = 36;
    for (const [w, h] of [[1366, 768], [1920, 1080], [2560, 1440]]) {
      await withPage('?d4&static&t=0', { width: w, height: h }, async (pg) => { const m = await measure(pg); th = m.th; check(`${w}×${h}`, m); });
    }
    // 視窗剛好是整數倍（標題一行高度＋1080）：走整數倍加 pixelated
    await withPage('?d4&static&t=0', { width: 1920, height: 1080 + th }, async (pg) => { const m = await measure(pg); check(`1920×${1080 + th}（含標題列）`, m, true); });
    await withPage('?d4&static&t=0', { width: 960, height: 540 + th }, async (pg) => { const m = await measure(pg); check(`960×${540 + th}`, m, true); });
    // 非整數視窗也要填滿並維持比例
    await withPage('?d4&static&t=0', { width: 1000, height: 900 }, async (pg) => { const m = await measure(pg); check('1000×900（寬度受限）', m, false); });
    // 縮放時（resize）重新適配
    await withPage('?d4&static&t=0', { width: 1366, height: 768 }, async (pg) => {
      await pg.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 300));
      const m = await measure(pg); check('1366×768 縮放為 1600×900 後', m);
    });
    add('D4-fit viewport', probs.length === 0, probs.length ? probs.slice(0, 6).join('；') : `${rows.join('；')}；皆填滿可用空間（標題在畫布外、扣掉標題後誤差 ≤1px）、16:9、無捲軸；平滑路徑的中介畫布不小於顯示尺寸；整數倍視窗走 pixelated`);
  });

  // ---------- D4-perf 只回報，不設門檻 ----------
  await guard('D4-perf render-time', () => open(Q, OPT, async (pg) => {
    const r = await pg.eval(`(() => { const t0 = performance.now(); const n = 600; for (let i = 0; i < n; i++) __pf.renderAt(10 + i / 60); const a = (performance.now() - t0) / n; const t1 = performance.now(); for (let i = 0; i < 100; i++) __pf.comp.render(10 + i / 60); const b = (performance.now() - t1) / 100; return { a, b }; })()`);
    add('D4-perf render-time', true, `headless 下 renderAt（合成＋轉 RGBA＋putImageData）每格平均 ${r.a.toFixed(1)} ms（600 格）；只合成索引緩衝區每格 ${r.b.toFixed(1)} ms（100 格）；12fps 的預算是 83 ms；只回報，不設門檻`);
  }));
  void existsSync; void serveHits;
}
