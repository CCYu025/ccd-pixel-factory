import { createEngine, parseMode } from './engine.js';
import { createHeroScene, W, H } from './scene-hero.js';
import { mountLabels, mountPanel } from './overlay.js';
import { createDirector } from './narrative.js';

const MOBILE_MAX = 768;       // 寬度小於此值一律走文字面板
const OVERLAY_MIN_SCALE = 2;  // 疊層標籤至少要有的整數倍率

async function loadJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`載入失敗：${url}`);
  return res.json();
}

async function boot() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mode = parseMode(location.search, reduced);
  document.body.classList.toggle('kiosk', mode.kiosk);
  document.body.classList.toggle('static', mode.static);
  document.body.classList.toggle('story', mode.story);

  const [events, numbers, story, casesDoc, quotesDoc] = await Promise.all([loadJson('data/events.json'), loadJson('data/numbers.json'), loadJson('data/story.json'), loadJson('data/cases.json'), loadJson('data/audit-quotes.json')]);
  try { await document.fonts.load('11px "Cubic 11"'); } catch { /* 字型缺失由 verify 檢查 */ }

  const canvas = document.getElementById('c');
  const stage = document.getElementById('stage');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const scene = createHeroScene({ events, numbers, mainCtx: ctx, kiosk: mode.kiosk, plates: story.floors.plates });
  const labelsEl = document.getElementById('labels');
  mountLabels(labelsEl, scene.labels);
  mountPanel(document.getElementById('panel'), scene, numbers);

  // 桌面與投影：整數倍縮放；手機：美術可非整數縮放（只有圖形，文字是 DOM）
  // 疊層字級＝11×倍率，倍率 <2 時字會小於 14px，所以改走文字面板版面（任何寬度皆然）。
  function fit() {
    const s = Math.floor(Math.min(innerWidth / W, innerHeight / H));
    const compact = innerWidth < MOBILE_MAX || s < OVERLAY_MIN_SCALE;
    document.body.classList.toggle('compact', compact);
    if (compact) {
      stage.style.width = '';
      stage.style.height = '';
      return;
    }
    stage.style.width = `${W * s}px`;
    stage.style.height = `${H * s}px`;
    stage.style.setProperty('--u', `${s}px`);
  }
  addEventListener('resize', fit);
  fit();

  let director = null;
  let curT = 0;
  const render = (t) => {
    curT = t;
    if (director) director.update(t);
    scene.frame(t);
  };
  const engine = createEngine({ render, mode });
  if (mode.story) {
    director = createDirector({ story, cases: casesDoc.cases, events, numbers, quotes: quotesDoc.quotes, scene, mode, engine, rerender: () => render(curT), root: document.getElementById('narr') });
  } else {
    document.getElementById('narr').hidden = true;
  }
  engine.start();
  // 手機：畫面捲出視窗就暫停（不佔用 CPU）
  if (director && !mode.static && 'IntersectionObserver' in window) {
    new IntersectionObserver((es) => { if (!document.body.classList.contains('compact')) return; engine.setPaused(!es[es.length - 1].isIntersecting); }).observe(stage);
  }

  // 測試掛鉤：不影響正常使用，verify 用它在不依賴牆上時間的情況下檢查行為
  window.__pf = {
    ready: true,
    mode,
    engine,
    shown: () => scene.shown.map((s) => ({ ...s })),
    probe: (t) => scene.probe(t),
    seek: (t) => engine.seek(t),
    director: () => director,
    narr: () => (scene.narrProbe ? scene.narrProbe() : null),
    story: () => (director ? director.state() : null),
    texts: () => (director ? director.texts() : null),
    guess: (f) => (director ? director.guess(f) : false),
    advance: (sec) => engine.advance(sec),
    feed: (dt) => engine.feed(dt),
    ticks: () => engine.ticks,
    scoreboard: () => ({ ...scene.scoreboard }),
    layout: () => scene.layout(),
    setScoreboardLit: (on) => { scene.setScoreboardLit(on); labelsEl.classList.toggle('sb-lit', !!on); },
    scoreboardLit: () => scene.scoreboardLit(),
    setStandby: (on) => scene.setStandby(on),
    misjudge: () => ({ ...scene.misjudge }),
  };
}

boot().catch((err) => {
  console.error(err);
  window.__pfError = String(err);
});
