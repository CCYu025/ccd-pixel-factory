// 敘事腳本（純函式，不碰 DOM）：由 data/story.json、data/cases.json、data/events.json 產生時間軸與每個時間點的狀態。
// 場景程式碼與 verify 共用；案件文字與數字全部來自資料檔，這裡沒有任何案件內容。
import { computeMisjudge } from './stats.js';

const TOKEN = /\{([A-Za-z0-9_.]+)\}/g;
export const FLOOR_IDX = { '1F': 0, B1: 1, B2: 2, B3: 3 };
export const len = (s) => Array.from(s).length;

export const tokensOf = (tpl) => [...tpl.matchAll(TOKEN)].map((m) => m[1]);

/** 數字：先找計算值（extra），再找資料表。 */
export function resolveNum(key, numbers, extra = {}) {
  const n = extra[key] || numbers[key];
  return n ? { key, value: n.value, tier: n.tier, source: n.source, suffix: n.suffix || '' } : null;
}

/** 以字串呈現（token 換成數值）。vars：非數字的替換（例如 {symptom}、{floor}）。 */
export function plain(tpl, numbers, extra = {}, vars = {}) {
  return tpl.replace(TOKEN, (_, k) => {
    if (k in vars) return vars[k];
    const n = resolveNum(k, numbers, extra);
    return n ? String(n.value) + n.suffix : '';
  });
}

/** 計算值：論點 2 的三個數、卡片編號。全部 hollow／manual。 */
export function computedExtra(events, numbers, nCases, cardN = 0) {
  const mj = computeMisjudge(events, numbers['scope.dMax'].value, numbers['scope.dMin'].value);
  const h = (value) => ({ value, tier: 'hollow', source: 'manual' });
  return {
    'thesis.misjudge': h(mj.total),
    'thesis.viaData': h(mj.viaData),
    'thesis.viaFeed': h(mj.viaFeed),
    'card.n': h(cardN),
    'card.total': h(nCases),
  };
}

export const answerFloors = (floor) => (floor === 'B2B3' ? ['B2', 'B3'] : floor === 'other' ? ['out'] : [floor]);
export const primaryFloor = (floor) => (floor === 'B2B3' ? 'B2' : floor);

export const captionDwell = (text, rule) => Math.max(rule.min, rule.perChar * len(text));
export const cardDwell = (total, rule) => Math.min(rule.max, Math.max(rule.min, rule.base + total / rule.charsPerSec));

/** 一張案件卡的畫面字數（標題、副標、正文）。 */
export function cardText(c, numbers, extra) {
  const title = plain(c.title, numbers, extra);
  const subtitle = plain(c.subtitle, numbers, extra);
  const body = plain(c.body, numbers, extra);
  return { title, subtitle, body, total: len(title) + len(subtitle) + len(body) };
}

export function closingText(story, numbers, extra) {
  const theses = story.closing.theses.map((t) => plain(t, numbers, extra));
  const title = story.closing.title;
  const subtitle = story.closing.subtitle;
  const body = theses.join('');
  return { title, subtitle, body, theses, total: len(title) + len(subtitle) + len(body) };
}

export const tourLen = (story) => story.tour.move + story.tour.open + story.tour.dwell + story.tour.close;

function buildRound(ctx, caseIdxs, withBreath) {
  const { story, cases, events, numbers } = ctx;
  const segs = [];
  let t = 0;
  const add = (o, d) => { segs.push({ ...o, start: t, end: t + d }); t += d; };
  add({ kind: 'hook' }, story.hook.end);
  let carAt = '1F';
  caseIdxs.forEach((ci, ord) => {
    const c = cases[ci];
    const ev = events.find((e) => e.id === c.eventId);
    if (c.hunch) add({ kind: 'hunch', ci, ord, carFrom: carAt === '1F' ? 'mid' : carAt, carTo: 'mid' }, story.hunch.seconds);
    if (c.guess) { add({ kind: 'guess', ci, ord, carFrom: 'mid', carTo: 'mid' }, story.guess.seconds); carAt = 'mid'; }
    c.tour.forEach((s, si) => {
      const to = s.floor === 'other' ? 'mid' : s.floor;
      add({ kind: 'tour', ci, ord, si, stop: s, carFrom: carAt, carTo: to }, tourLen(story));
      carAt = to;
    });
    const focus = primaryFloor(ev.floor);
    const extra = computedExtra(events, numbers, cases.length, ord + 1);
    const dwell = cardDwell(cardText(c, numbers, extra).total, story.cardRule);
    const cardTo = focus === 'other' ? 'mid' : focus;
    add({ kind: 'card', ci, ord, carFrom: carAt, carTo: cardTo }, dwell);
    carAt = cardTo;
  });
  const extra = computedExtra(events, numbers, cases.length, 0);
  add({ kind: 'closing', carFrom: carAt, carTo: 'mid' }, cardDwell(closingText(story, numbers, extra).total, story.cardRule));
  if (withBreath) add({ kind: 'breath' }, story.breath);
  return { segs, length: t };
}

export function buildPlan(ctx, kiosk) {
  const lists = kiosk ? ctx.story.kiosk.rounds : [ctx.story.web.order];
  const rounds = lists.map((l) => buildRound(ctx, l, !kiosk));
  let off = 0;
  rounds.forEach((r) => { r.offset = off; off += r.length; });
  return { rounds, cycle: off, kiosk };
}

/** 時間 T（任意實數，會對循環取餘）落在哪一輪、哪一段。 */
export function locate(plan, T) {
  const m = ((T % plan.cycle) + plan.cycle) % plan.cycle;
  const ri = plan.rounds.findIndex((r) => m < r.offset + r.length);
  const round = plan.rounds[ri < 0 ? plan.rounds.length - 1 : ri];
  const rl = m - round.offset;
  let si = round.segs.findIndex((s) => rl < s.end);
  if (si < 0) si = round.segs.length - 1;
  const seg = round.segs[si];
  return { m, ri: ri < 0 ? plan.rounds.length - 1 : ri, round, si, seg, at: rl - seg.start, rl, cycleIndex: Math.floor(T / plan.cycle) };
}

const ease = (s) => (s < 0.5 ? 2 * s * s : 1 - 2 * (1 - s) * (1 - s));
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/** 鉤子在時間 h（秒）的狀態：字幕、聚光燈、計速器、剖開動畫、偵查員。 */
export function hookState(story, h) {
  const k = story.hook;
  const cap = k.captions.find((c) => h >= c.start && h < c.end) || null;
  const spot = k.spot.find((s) => h >= s.start && h < s.end) || k.spot[k.spot.length - 1];
  let meter = k.meter[0].show;
  for (const m of k.meter) if (h >= m.from) meter = m.show;
  const meterFlash = h >= k.meterFlash.at && h < k.meterFlash.at + k.meterFlash.len;
  // 剖開：裂縫 → 滑開（加速）→ 撞擊（震動、塵土）→ 四層由上而下亮燈
  const sp = k.split;
  const q = h - sp.start;
  const impact = sp.crack + sp.slide;
  const split = { cracks: 0, offset: 0, closed: true, shake: false, dust: -1, lit: [true, true, true, true], flash: [false, false, false, false] };
  if (q >= 0) split.cracks = Math.min(3, Math.floor((q / sp.crack) * 3) + 1);
  if (q >= sp.crack) split.offset = Math.min(1, (q - sp.crack) / sp.slide) ** 2;
  if (q >= impact) {
    split.closed = false;
    split.offset = 1;
    split.shake = q < impact + sp.shake;
    if (q < impact + sp.dust) split.dust = (q - impact) / sp.dust;
  }
  const after = q - impact;
  for (let i = 1; i < 4; i += 1) {
    const at = (i - 1) * sp.light;
    split.lit[i] = after >= at;
    split.flash[i] = after >= at && after < at + 0.1;
  }
  const done = q >= impact + 3 * sp.light;
  const scoutQ = clamp01((h - k.scout.start) / k.scout.walk);
  return {
    cap, spot, meter, meterFlash, split, splitDone: done,
    scout: h >= k.scout.start ? { walk: ease(scoutQ), working: scoutQ >= 1 } : null,
    alarm: h >= k.alarmAt && h < sp.start + sp.crack,
    sbLit: !!spot.board,
  };
}

export const carEase = (local, move) => ease(clamp01(local / move));

/** 某一段（猜題、巡查、卡片、結尾、喘息）在 local 秒的狀態，供場景與 DOM 使用。 */
export function segState(story, seg, local) {
  const tr = story.tour;
  const base = { lit: [], numbers: [], carFrom: seg.carFrom, carTo: seg.carTo, carQ: 1, open: true, flash: -1, sbLit: false };
  if (seg.kind === 'guess') return { ...base, carQ: 1 };
  // 直覺那一拍（和鉤子一致）：B3 整層先亮，再變暗
  if (seg.kind === 'hunch') return { ...base, carQ: 1, lit: local < story.hunch.flash ? [3] : [], flash: local < story.hunch.flash ? 3 : -1, b3: local < story.hunch.flash ? 'flash' : 'dimmed' };
  if (seg.kind === 'tour') {
    const fi = FLOOR_IDX[seg.stop.floor];
    const arrive = tr.move;
    return {
      ...base,
      carQ: carEase(local, tr.move),
      open: local >= arrive && local < tr.move + tr.open + tr.dwell,
      lit: fi === undefined ? [] : [fi],
      flash: fi !== undefined && local >= arrive && local < arrive + 0.3 ? fi : -1,
    };
  }
  if (seg.kind === 'card') return { ...base, carQ: carEase(local, tr.move) };
  if (seg.kind === 'closing') return { ...base, sbLit: true, carQ: carEase(local, tr.move) };
  if (seg.kind === 'breath') return { ...base, lit: [0], carFrom: '1F', carTo: '1F' };
  return base;
}

/** 猜錯說明的文字：固定模板，或「日誌記載：」接核可清單裡的原文。 */
export function whyNotText(wn, story, quotes) {
  if (wn === 'partial') return story.ui.partial;
  if (typeof wn === 'string') return story.ui.noRecord;
  const q = quotes.find((x) => x.id === wn.quote);
  return q ? story.ui.logPrefix + q.text : '';
}
