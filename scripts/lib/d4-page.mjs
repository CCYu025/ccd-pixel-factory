// ?d4 頁面內的量測工具。函式本體會被 toString() 後送進頁面執行，所以必須自成一體（不得引用外部變數）。
// 所有量測都讀「畫出來的像素」（主畫布 #c），不讀資料模型，與 V-C、V-D 的做法一致。
export async function installD4(SEGI) {
  const bg = await import('/src/art/bg-plate.js');
  const lt = await import('/src/art/bg-light.js');
  const pal = await import('/src/palette-d4.js');
  const cp = await import('/src/d4/compose.js');
  const ly = await import('/src/d4/layout.js');
  const { actorsAt } = await import('/src/d4/actors.js');
  const { actorFrames, opaqueActorPixels } = await import('/src/d4/actor-sprites.js');
  const engineerMask = (t) => {
    const actor = actorsAt(t, __pf.doc).find(({ id }) => id === 'eng');
    return opaqueActorPixels(actor, actorFrames.eng[actor.floor][actor.frame]);
  };
  const compareMask = (hidden, expected, t) => {
    if (hidden.size !== expected.length || expected.some((p) => !hidden.has(p))) {
      throw new Error('工程師排除像素與 Node 不符，t=' + t);
    }
  };
  const W = 960; const H = 540;
  const PAL = pal.PALETTE.map((h) => parseInt(h.slice(1), 16));
  const base = bg.getIndices();
  const mask = lt.getMask();
  const zid = Object.fromEntries(lt.ZONES.map((z) => [z.key, z.id]));
  const g = document.getElementById('c').getContext('2d');
  const grab = () => g.getImageData(0, 0, W, H).data;
  const col = (d, i) => (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
  const lits = {};
  const litOf = (st) => lits[st] || (lits[st] = lt.applyLighting(base, __pf.doc.states[st].lights));
  const fnv = (d, x0, y0, x1, y1, seed = 0x811c9dc5) => { let h = seed; for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) { const q = (y * W + x) * 4; for (let k = 0; k < 3; k += 1) { h ^= d[q + k]; h = Math.imul(h, 0x01000193) >>> 0; } } return h >>> 0; };
  const SP = { x: 246, y: 118, digits: 3, dw: 6, dh: 11, gap: 1, pad: 3 };
  const panelWidth = SP.digits * SP.dw + (SP.digits - 1) * SP.gap + 2 * SP.pad;
  const panelHeight = SP.dh + 2 * SP.pad;
  const panelIndices = (indices) => Uint8Array.from({ length: panelWidth * panelHeight }, (_, i) =>
    indices[(SP.y + Math.floor(i / panelWidth)) * W + SP.x + i % panelWidth]);
  /** 解碼速度表：回傳 { s, bad, on, off }；全部線段都是暗的視為熄滅（s 為空字串）。 */
  const decode = (d, indexed = false) => {
    const pixels = d ?? g.getImageData(SP.x, SP.y, panelWidth, panelHeight).data;
    const full = d && !indexed;
    const width = full ? W : panelWidth;
    const x = full ? SP.x : 0;
    const y = full ? SP.y : 0;
    let s = ''; let bad = 0; let on = 0; let off = 0;
    for (let n = 0; n < SP.digits; n += 1) {
      const ox = x + SP.pad + n * (SP.dw + SP.gap); const oy = y + SP.pad; let bits = '';
      for (const k of 'abcdefg') {
        const [px, py] = cp.DIGIT_PROBE[k]; const p = (oy + py) * width + ox + px; const c = indexed ? PAL[pixels[p]] : col(pixels, p * 4);
        if (c === PAL[pal.ROLE.segOn]) { bits += k; on += 1; } else if (c === PAL[pal.ROLE.segOff]) off += 1; else bad += 1;
      }
      if (bits === '') s += ''; else s += SEGI[[...bits].sort().join('')] !== undefined ? SEGI[[...bits].sort().join('')] : '?';
    }
    return { s, bad, on, off };
  };
  const inRect = (x, y, r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;
  // 與 lit 背景不同的像素數（rect 內，可排除遮罩外）
  const diffCount = (t, st, r) => {
    __pf.renderAt(t); const d = grab(); const lit = litOf(st); let n = 0;
    for (let y = r.y0; y < r.y1; y += 1) for (let x = r.x0; x < r.x1; x += 1) if (col(d, (y * W + x) * 4) !== PAL[lit[y * W + x]]) n += 1;
    return n;
  };
  window.__dv = { W, H, PAL, base, mask, zid, lt, pal, cp, ly, grab, col, litOf, fnv, decode, panelIndices, SP, inRect, diffCount, engineerMask, compareMask };
  return true;
}
