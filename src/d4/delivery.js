import { PATH_A, PATH_B } from './layout.js';

export const pathLen = (P) => { let s = 0; for (let i = 1; i < P.length; i += 1) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; };

export function createDeliveryTiming(doc, TL) {
  const M = doc.machine;
  const partsPerCycle = doc.e21 && Math.round(doc.cycle / M.spawnEvery);
  const exists = (j) => { const local = partsPerCycle ? ((j % partsPerCycle) + partsPerCycle) % partsPerCycle : j; const u = (((local * 0.6180339887498949) % 1) + 1) % 1; return u < doc.states[TL.stateAtM(j * M.spawnEvery)].density; };
  const LEN_A = pathLen(PATH_A);
  const LEN_B = pathLen(PATH_B);
  const T_DATA = LEN_A / doc.data.travelSpeed;
  const T_ANNOTATE_DATA = LEN_B / doc.data.travelSpeed;
  const PHOTO_AGE = (M.spiralSec + M.chuteSec) + M.photoTurn * M.turntablePeriod;
  const arrivals = (lo, hi) => {
    const out = [];
    for (let j = Math.ceil((lo - T_DATA - PHOTO_AGE) / M.spawnEvery); j <= Math.floor((hi - PHOTO_AGE) / M.spawnEvery); j += 1) {
      if (!exists(j)) continue;
      const mL = j * M.spawnEvery + PHOTO_AGE; const mA = mL + T_DATA; const tL = TL.tOfM(mL); const tA = TL.tOfM(mA);
      if (Math.abs(tA - tL - T_DATA) > 1e-6) continue;
      out.push({ j, mL, mA, tL, tA });
    }
    return out;
  };
  const imageTravel = doc.e21 ? pathLen(doc.e21.imagePath) / doc.data.travelSpeed : 0;
  const imageArrivals = (lo, hi) => arrivals(lo - imageTravel, hi)
    .map(({ j, tA }) => ({ j, from: tA, to: tA + imageTravel }))
    .filter(({ from, to }) => to >= lo && from <= hi);
  // 正式模式沒有停機重置。用一圈的零件序號計算換圖位置，避免從開場掃到當下。
  const photoIndices = partsPerCycle ? Array.from({ length: partsPerCycle }, (_, j) => j).filter(exists) : [];
  const photoIndex = (j) => {
    const round = Math.floor(j / partsPerCycle);
    return round * photoIndices.length + photoIndices.indexOf(j - round * partsPerCycle);
  };
  return { exists, arrivals, LEN_A, LEN_B, T_DATA, T_ANNOTATE_DATA, imageTravel, imageArrivals, photoIndex };
}
