// 敘事導演：把腳本（story.js）轉成場景狀態與 DOM（字幕、案件卡、猜樓層、控制鍵）。
// 時間由引擎的 t 決定：敘事時間 T = t - offset；點擊、跳段只改 offset，因此仍然可決定性重現。
import {
  buildPlan, locate, hookState, segState, cardText, closingText, computedExtra, resolveNum,
  answerFloors, primaryFloor, FLOOR_IDX, tokensOf, plain, whyNotText,
} from './story.js';

const TOKEN = /\{([A-Za-z0-9_.]+)\}/g;
const GUESS = ['1F', 'B1', 'B2', 'B3', 'out'];
const KEYS = { 1: '1F', 2: 'B1', 3: 'B2', 4: 'B3', 5: 'out' };

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

export function numSpan(n) {
  const plainKind = n.key.startsWith('card.');
  const s = el('span', plainKind ? 'num plain' : `num tier-${n.tier}`, String(n.value) + n.suffix);
  s.dataset.key = n.key;
  s.dataset.tier = n.tier;
  s.dataset.source = n.source;
  s.dataset.value = String(n.value);
  return s;
}

/** 把樣板填進節點：{key} 換成帶 tier 的數字；vars 先以樣板文字代入（可再含數字 token）。 */
function fillTpl(node, tpl, numbers, extra, vars = {}) {
  node.textContent = '';
  let t = tpl;
  for (const [k, v] of Object.entries(vars)) t = t.split(`{${k}}`).join(v);
  let last = 0;
  for (const m of t.matchAll(TOKEN)) {
    if (m.index > last) node.appendChild(document.createTextNode(t.slice(last, m.index)));
    const n = resolveNum(m[1], numbers, extra);
    if (n) node.appendChild(numSpan(n));
    last = m.index + m[0].length;
  }
  if (last < t.length) node.appendChild(document.createTextNode(t.slice(last)));
  return node;
}

export function createDirector({ story, cases, events, numbers, quotes, scene, mode, engine, rerender, root }) {
  const plan = buildPlan({ story, cases, events, numbers }, mode.kiosk);
  const evOf = (c) => events.find((e) => e.id === c.eventId);
  const geom = scene.layout();
  const capEl = root.querySelector('#cap');
  const cardEl = root.querySelector('#card');
  const labelsEl = document.getElementById('labels');
  const names = story.floors.names;
  let offset = 0;
  let lastT = 0;
  let sig = '';
  let view = null;
  const choices = new Map();
  let lastPick = '';

  const carYOf = (f) => (f === 'mid' ? geom.mid : geom.carY[FLOOR_IDX[f]]);

  // ---------- 場景狀態 ----------
  function sceneNs(loc) {
    const seg = loc.seg;
    const ns = {
      carY: 0, carOpen: true, scoutInCar: true, bob: false, scout: null, alarm: false, meter: 'after', meterFlash: false, split: null,
      floorsDim: [1, 1, 1, 1], flash: [false, false, false, false], litNums: [], coverBar: true, b3: 'none',
    };
    let sbLit = false;
    if (seg.kind === 'hook') {
      const hs = hookState(story, loc.at);
      const spot = hs.spot;
      const all = spot.floors === 'all';
      ns.floorsDim = [0, 1, 2, 3].map((i) => {
        if (all) return i > 0 && !hs.split.lit[i] ? 1 : 0;
        return spot.floors.includes(i) ? 0 : 1;
      });
      if (spot.b3 === 'dimmed') ns.floorsDim[3] = 2;
      ns.b3 = spot.b3 || 'none';
      ns.flash = [false, false, false, spot.b3 === 'flash'].map((v, i) => v || (all && hs.split.flash[i]));
      ns.litNums = spot.numbers === 'all' ? null : spot.numbers;
      ns.meter = hs.meter;
      ns.meterFlash = hs.meterFlash;
      ns.alarm = hs.alarm;
      ns.scout = hs.scout;
      ns.scoutInCar = !hs.scout;
      ns.carY = geom.carY[0];
      ns.split = hs.splitDone ? null : { closed: hs.split.closed, offset: hs.split.offset, cracks: hs.split.cracks, dust: hs.split.dust };
      ns.shake = hs.split.shake;
      sbLit = hs.sbLit;
      view = { hs };
    } else {
      const ss = segState(story, seg, loc.at);
      const c = seg.ci !== undefined ? cases[seg.ci] : null;
      const ev = c ? evOf(c) : null;
      let lit = ss.lit;
      let nums = [];
      if (seg.kind === 'card' && ev) {
        const f = FLOOR_IDX[primaryFloor(ev.floor)];
        lit = f === undefined ? [] : [f];
        nums = c.focusNumber ? [c.focusNumber] : [];
      }
      ns.floorsDim = [0, 1, 2, 3].map((i) => (lit.includes(i) ? 0 : 1));
      ns.litNums = nums;
      if (ss.b3 === 'dimmed') ns.floorsDim[3] = 2;
      ns.b3 = ss.b3 || 'none';
      ns.flash = [0, 1, 2, 3].map((i) => ss.flash === i);
      const y0 = carYOf(ss.carFrom);
      const y1 = carYOf(ss.carTo);
      ns.carY = Math.round(y0 + (y1 - y0) * ss.carQ);
      ns.carOpen = ss.open;
      ns.bob = ss.open && (Math.floor(lastT * 6) & 1) === 1;
      sbLit = ss.sbLit;
      view = { ss };
    }
    ns.sbLit = sbLit;
    return ns;
  }

  // ---------- DOM ----------
  const floorBtns = (container, state) => {
    const row = el('div', 'opts');
    GUESS.forEach((f, i) => {
      const lab = names[f === 'out' ? 'other' : f];
      const b = mode.kiosk ? el('div', 'opt') : el('button', 'opt');
      if (!mode.kiosk) { b.type = 'button'; b.dataset.floor = f; b.addEventListener('click', () => guess(f)); }
      b.dataset.key = String(i + 1);
      b.textContent = lab;
      if (state && state.neutral && state.neutral[f]) { b.classList.add('neutral'); b.appendChild(el('span', 'subb', state.neutral[f])); }
      else if (state && state.answers.includes(f)) b.classList.add('ok');
      else if (state && state.pick === f) b.classList.add('pick');
      else if (state) b.classList.add('off');
      row.appendChild(b);
    });
    container.appendChild(row);
  };

  const metaRow = (seg, extra) => {
    const c = cases[seg.ci];
    const ev = evOf(c);
    const m = el('div', 'meta');
    const a = el('span', 'ma');
    fillTpl(a, story.ui.meta, numbers, extra);
    const b = el('span', 'mb');
    b.textContent = `D${ev.d}${ev.dEnd ? `–D${ev.dEnd}` : ''}`;
    m.append(a, b);
    return m;
  };

  function buildCard(loc, extra) {
    const seg = loc.seg;
    cardEl.textContent = '';
    cardEl.className = 'card off';
    if (seg.ci === undefined && seg.kind !== 'closing') return;
    if (seg.kind === 'closing') {
      const t = closingText(story, numbers, extra);
      cardEl.classList.remove('off');
      cardEl.classList.add('wide');
      cardEl.appendChild(el('div', 'title px', t.title));
      cardEl.appendChild(el('div', 'sub px', t.subtitle));
      story.closing.theses.forEach((th) => fillTpl(cardEl.appendChild(el('p', 'body px')), th, numbers, extra));
      return;
    }
    const c = cases[seg.ci];
    const ev = evOf(c);
    const key = `${loc.cycleIndex}:${loc.ri}:${seg.ci}`;
    if (seg.kind === 'guess') {
      cardEl.classList.remove('off');
      cardEl.appendChild(metaRow(seg, extra));
      cardEl.appendChild(el('div', 'prompt px', story.ui.prompt));
      floorBtns(cardEl, null);
      cardEl.appendChild(el('div', 'hint px', mode.kiosk ? story.ui.hintAuto : mode.static ? story.ui.hintStatic : story.ui.hint));
      const bar = el('div', 'count');
      bar.appendChild(el('i'));
      cardEl.appendChild(bar);
      if (!mode.kiosk) { const f1 = cardEl.querySelector('button.opt'); if (f1) f1.focus({ preventScroll: true }); } // 鍵盤：焦點直接落在第一個選項
      return;
    }
    if (seg.kind === 'tour') {
      if (!c.guess) return;
      cardEl.classList.remove('off');
      cardEl.appendChild(metaRow(seg, extra));
      const answers = answerFloors(ev.floor);
      const pick = choices.get(key);
      floorBtns(cardEl, { answers: c.okFloors || answers, pick, neutral: c.neutral });
      const l1 = el('p', 'line px');
      l1.appendChild(el('b', '', c.resolvedLabel || story.ui.correct));
      cardEl.appendChild(l1);
      if (c.followUp) {
        const l2 = el('p', 'line px follow');
        l2.dataset.follow = 'yes';
        fillTpl(l2, c.followUp, numbers, extra);
        cardEl.appendChild(l2);
      }
      // 猜錯的說明只寫日誌有記載的事實（附 source），沒有記載就用固定模板
      const wn = pick && !answers.includes(pick) && c.whyNot ? c.whyNot[pick] : null;
      if (wn) cardEl.appendChild(el('p', 'why px', whyNotText(wn, story, quotes)));
      return;
    }
    if (seg.kind === 'card') {
      cardEl.classList.remove('off');
      cardEl.appendChild(metaRow(seg, extra));
      fillTpl(cardEl.appendChild(el('div', 'title px')), c.title, numbers, extra);
      fillTpl(cardEl.appendChild(el('div', 'sub px')), c.subtitle, numbers, extra);
      fillTpl(cardEl.appendChild(el('p', 'body px')), c.body, numbers, extra);
    }
  }

  function buildCaption(loc, extra) {
    const seg = loc.seg;
    capEl.textContent = '';
    if (seg.kind === 'hook') {
      const cap = view.hs.cap;
      if (!cap) return;
      const tpl = cap.thesis !== undefined ? story.closing.theses[cap.thesis] : cap.text;
      fillTpl(capEl, tpl, numbers, extra);
      return;
    }
    if (seg.ci === undefined) return;
    const c = cases[seg.ci];
    const ev = evOf(c);
    if (seg.kind === 'tour') {
      const s = seg.stop;
      const sev = events.find((e) => e.id === s.eventId);
      const tpl = s.kind === 'suspected' ? story.captions.suspected : story.captions.root;
      fillTpl(capEl, tpl, numbers, extra, { suspected: sev.suspected || '', floor: names[s.floor] });
      return;
    }
    void ev;
    if (seg.kind === 'hunch') { fillTpl(capEl, c.hunch, numbers, extra); return; }
    fillTpl(capEl, story.captions.case, numbers, extra, { symptom: c.symptom });
  }

  function update(t) {
    lastT = t;
    const loc = locate(plan, t - offset);
    const seg = loc.seg;
    const extra = computedExtra(events, numbers, cases.length, seg.ord !== undefined ? seg.ord + 1 : 0);
    const ns = sceneNs(loc);
    // B3 名牌：鉤子與一般案件寫「AI 模型」，資料回補案件加註
    const ev = seg.ci !== undefined ? evOf(cases[seg.ci]) : null;
    const note = ev && ev.floor === 'B2B3' && (seg.kind === 'tour' || seg.kind === 'card');
    const plate = labelsEl.querySelector('[data-role="plateB3"]');
    const wantPlate = note ? story.floors.plates.note : story.floors.plates.ai;
    if (plate && !mode.kiosk && plate.textContent !== wantPlate) plate.textContent = wantPlate;
    scene.setNarr(ns, true);
    scene.setScoreboardLit(ns.sbLit, true);
    labelsEl.classList.toggle('sb-lit', ns.sbLit);
    labelsEl.classList.add('narr-on');
    document.body.dataset.phase = seg.kind;
    labelsEl.classList.toggle('bar-cover', ns.coverBar);
    labelsEl.classList.toggle('panels-closed', !!(ns.split && ns.split.closed));
    const stage = root.parentElement;
    stage.classList.toggle('shake', !!ns.shake);
    const focus = ns.floorsDim.findIndex((v) => v === 0);
    root.dataset.focusFloor = focus < 0 ? '' : ['1F', 'B1', 'B2', 'B3'][focus];
    root.dataset.phase = seg.kind;
    root.dataset.case = seg.ci === undefined ? '' : String(seg.ci);

    const capIdx = seg.kind === 'hook' ? story.hook.captions.indexOf(view.hs.cap) : 0;
    const pick = seg.ci === undefined ? '' : choices.get(`${loc.cycleIndex}:${loc.ri}:${seg.ci}`) || '';
    const follow = seg.kind === 'tour' && (seg.si > 0 || loc.at >= story.guess.followDelay);
    const nextSig = `${loc.cycleIndex}|${loc.ri}|${loc.si}|${capIdx}|${pick}`;
    if (nextSig !== sig) {
      sig = nextSig;
      buildCaption(loc, extra);
      buildCard(loc, extra);
    }
    if (seg.kind === 'tour') for (const f of cardEl.querySelectorAll('[data-follow]')) f.style.visibility = follow ? 'visible' : 'hidden';
    if (seg.kind === 'guess') {
      const i = cardEl.querySelector('.count i');
      if (i) i.style.width = `${Math.max(0, 1 - loc.at / (seg.end - seg.start)) * 100}%`;
    }
    state = { kind: seg.kind, ci: seg.ci, si: seg.si, at: loc.at, m: loc.m, cycleIndex: loc.cycleIndex };
  }
  let state = null;

  // ---------- 操作 ----------
  const jumpTo = (m) => {
    const loc = locate(plan, lastT - offset);
    offset = lastT - (loc.cycleIndex * plan.cycle + m + 0.001); // 多走一點點，避開浮點誤差落回前一段
    rerender();
  };
  // 「下一步」的停靠點：鉤子每一句字幕、之後每一段的開頭（靜態與減少動態時也能走完整個敘事）
  const segStarts = () => plan.rounds.flatMap((r) => r.segs.flatMap((s) => (s.kind === 'hook' ? story.hook.captions.map((c) => r.offset + c.start) : [r.offset + s.start])));
  const markers = () => plan.rounds.flatMap((r) => r.segs.filter((s) => s.kind === 'hook' || s.kind === 'closing' || ((s.kind === 'guess') || (s.kind === 'tour' && s.si === 0 && !cases[s.ci].guess))).map((s) => r.offset + s.start));
  function nextSeg() {
    const loc = locate(plan, lastT - offset);
    const list = segStarts();
    const n = list.find((x) => x > loc.m + 0.001);
    jumpTo(n === undefined ? 0 : n);
  }
  function step(dir) {
    const loc = locate(plan, lastT - offset);
    const list = markers();
    if (dir > 0) { const n = list.find((x) => x > loc.m + 0.001); jumpTo(n === undefined ? list[0] : n); }
    else { const p = [...list].reverse().find((x) => x < loc.m - 0.5); jumpTo(p === undefined ? list[list.length - 1] : p); }
  }
  function guess(f) {
    const loc = locate(plan, lastT - offset);
    if (loc.seg.kind !== 'guess' || !GUESS.includes(f)) return false;
    choices.set(`${loc.cycleIndex}:${loc.ri}:${loc.seg.ci}`, f);
    lastPick = f;
    jumpTo(loc.round.offset + loc.seg.end);
    return true;
  }
  const replay = () => jumpTo(0);
  const togglePause = () => { engine.setPaused(!engine.paused); const b = root.querySelector('[data-act="pause"]'); if (b) b.textContent = engine.paused ? story.ui.play : story.ui.pause; };

  function mountControls() {
    const ctl = root.querySelector('#ctl');
    ctl.textContent = '';
    if (mode.kiosk) return;
    const defs = [['step', story.ui.step, nextSeg], ['pause', story.ui.pause, togglePause], ['prev', story.ui.prev, () => step(-1)], ['next', story.ui.next, () => step(1)], ['replay', story.ui.replay, replay]];
    for (const [act, label, fn] of defs) {
      const b = el('button', 'ctlb px', label);
      b.type = 'button';
      b.dataset.act = act;
      b.addEventListener('click', fn);
      ctl.appendChild(b);
    }
    addEventListener('keydown', (e) => {
      if (e.target && /input|textarea/i.test(e.target.tagName)) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return; // 修飾鍵（例如切分頁）不當作作答
      if (KEYS[e.key]) guess(KEYS[e.key]);
      else if (e.key === 'Escape') nextSeg();
      else if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'ArrowLeft') step(-1);
    });
    // 手機：點一下前進（按鈕本身除外）
    root.addEventListener('click', (e) => {
      if (!document.body.classList.contains('compact')) return;
      if (e.target.closest('button')) return;
      nextSeg();
    });
  }
  mountControls();

  return {
    plan, update, guess, step, replay, nextSeg, jumpTo, togglePause,
    state: () => ({ ...state }),
    picked: () => lastPick,
    texts: () => ({ caption: capEl.textContent, card: cardEl.classList.contains('off') ? '' : cardEl.textContent }),
    offset: () => offset,
    tokensOf, plain,
  };
}
