// 由事件資料計算計分板與論點數字。執行期與 verify 共用，不存任何死值。

export const FLOORS = ['1F', 'B1', 'B2', 'B3', 'B2B3', 'other', 'unknown'];

function inRange(e, dMin, dMax) {
  return e.d >= dMin && e.d <= dMax;
}

/** 依根因樓層計數。範圍以事件起始 D 序號判定。 */
export function computeScoreboard(events, dMax, dMin = 1) {
  const counts = Object.fromEntries(FLOORS.map((f) => [f, 0]));
  let total = 0;
  for (const e of events) {
    if (!inRange(e, dMin, dMax)) continue;
    counts[e.floor] += 1;
    total += 1;
  }
  const hardware = counts['1F'] + counts.B1;
  return {
    total,
    counts,
    dataModel: counts.B2 + counts.B3 + counts.B2B3,
    hardware,
    hardwarePct: total ? Math.round((100 * hardware) / total) : 0,
  };
}

/** 論點 2：以症狀分類計「誤判」，再看根因落在哪一層。 */
export function computeMisjudge(events, dMax, dMin = 1) {
  const list = events.filter((e) => inRange(e, dMin, dMax) && e.symptomClass === 'misjudge');
  const viaData = list.filter((e) => ['B2', 'B3', 'B2B3'].includes(e.floor)).length;
  const viaFeed = list.filter((e) => e.floor === '1F').length;
  return { total: list.length, viaData, viaFeed };
}
