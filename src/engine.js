// 固定步長時鐘。畫面時間 t 只由「已走的步數」決定，與牆上時間無關，因此可決定性重現。
// 分頁回到前景時，單次 delta 會被夾住，不會一口氣補跑幾分鐘的動畫。

export const STEP = 1 / 12;      // 秒；與原型一致的 12 fps 像素節奏
export const MAX_DELTA = 0.25;   // 單次 delta 上限（秒）
export const STATIC_T = 2.0;     // ?static 的固定畫面時間（秒）

export function parseMode(search, reducedMotion) {
  const q = new URLSearchParams(search);
  const kiosk = q.has('kiosk');
  const isStatic = q.has('static') || !!reducedMotion;
  // t：不對外的測試參數，?static&t=秒 把畫面固定在指定時間；nostory：關閉敘事層（只看待機場景）
  const tRaw = q.get('t');
  const t = tRaw !== null && tRaw !== '' && Number.isFinite(Number(tRaw)) ? Number(tRaw) : null;
  return { kiosk, static: isStatic, reducedMotion: !!reducedMotion, t, story: !q.has('nostory') };
}

export function createEngine({ render, mode, step = STEP, maxDelta = MAX_DELTA }) {
  let ticks = 0;
  let acc = 0;
  let last = null;
  let raf = 0;
  let running = false;
  let paused = false;

  const time = () => ticks * step;

  /** 餵入一段牆上時間（秒）；回傳實際走了幾步。delta 先被夾住。 */
  function feed(dt) {
    if (paused) return 0;
    acc += Math.max(0, Math.min(dt, maxDelta));
    let n = 0;
    while (acc >= step) {
      acc -= step;
      ticks += 1;
      n += 1;
    }
    if (n > 0) render(time());
    return n;
  }

  function loop(now) {
    if (!running) return;
    const dt = last === null ? 0 : (now - last) / 1000;
    last = now;
    feed(dt);
    raf = requestAnimationFrame(loop);
  }

  function onVisibility() {
    // 回到前景時重設基準，避免第一個 delta 含整段背景時間
    if (!document.hidden) last = null;
  }

  return {
    mode,
    time,
    get ticks() { return ticks; },
    feed,
    /** 測試用：不依賴牆上時間，直接把時鐘往前跑 sec 秒（與真實執行相同，每一步都渲染）。 */
    advance(sec) {
      const n = Math.floor(sec / step);
      for (let i = 0; i < n; i += 1) {
        ticks += 1;
        render(time());
      }
    },
    /** 測試用：直接渲染指定時間（量化到步長），不改變時鐘。 */
    seek(t) {
      render(Math.floor(t / step) * step);
    },
    get paused() { return paused; },
    setPaused(p) { paused = !!p; last = null; },
    start() {
      if (mode.static) {
        render(mode.t !== null && mode.t !== undefined ? mode.t : STATIC_T);
        return;
      }
      running = true;
      document.addEventListener('visibilitychange', onVisibility);
      render(0);
      raf = requestAnimationFrame(loop);
    },
    stop() {
      running = false;
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
