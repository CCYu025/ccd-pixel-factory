import { PATH_A, PATH_B } from './layout.js';

export const pathLen = (P) => { let s = 0; for (let i = 1; i < P.length; i += 1) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; };

export const photoAge = (machine) =>
  machine.spiralSec + machine.chuteSec + machine.photoTurn * machine.turntablePeriod;

export function createDeliveryTiming(doc, TL) {
  const M = doc.machine;
  const partsPerCycle = doc.e21 && Math.round(doc.cycle / M.spawnEvery);
  const spawnEvery = partsPerCycle ? doc.cycle / partsPerCycle : M.spawnEvery;
  const PHOTO_AGE = photoAge(M);
  function exists(j) {
    const local = partsPerCycle ? ((j % partsPerCycle) + partsPerCycle) % partsPerCycle : j;
    const density = (((local * 0.6180339887498949) % 1) + 1) % 1;
    const state = TL.stateAtM(j * spawnEvery + (doc.e21 ? PHOTO_AGE : 0));
    return density < doc.states[state].density;
  }
  const LEN_A = pathLen(PATH_A);
  const LEN_B = pathLen(PATH_B);
  const T_DATA = LEN_A / (doc.e21?.imageTravelSpeed ?? doc.data.travelSpeed);
  const T_ANNOTATE_DATA = LEN_B / doc.data.travelSpeed;
  const arrivals = (lo, hi) => {
    const out = [];
    for (let j = Math.ceil((lo - T_DATA - PHOTO_AGE) / spawnEvery); j <= Math.floor((hi - PHOTO_AGE) / spawnEvery); j += 1) {
      if (!exists(j)) continue;
      const mL = j * spawnEvery + PHOTO_AGE; const mA = mL + T_DATA; const tL = TL.tOfM(mL); const tA = TL.tOfM(mA);
      if (Math.abs(tA - tL - T_DATA) > 1e-6) continue;
      out.push({ j, mL, mA, tL, tA });
    }
    return out;
  };
  const imageTravel = doc.e21 ? pathLen(doc.e21.imagePath) / doc.e21.imageTravelSpeed : 0;
  const imageArrivals = (lo, hi) => arrivals(lo - imageTravel, hi)
    .map(({ j, tL, tA }) => ({ j, photo: tL, from: tA, to: tA + imageTravel }))
    .filter(({ from, to }) => to >= lo && from <= hi);
  // 正式模式沒有停機重置。用一圈的零件序號計算換圖位置，避免從開場掃到當下。
  const photoIndices = partsPerCycle ? Array.from({ length: partsPerCycle }, (_, j) => j).filter(exists) : [];
  const photoIndex = (j) => {
    const round = Math.floor(j / partsPerCycle);
    return round * photoIndices.length + photoIndices.indexOf(j - round * partsPerCycle);
  };
  return { exists, arrivals, spawnEvery, photoAge: PHOTO_AGE, LEN_A, LEN_B, T_DATA, T_ANNOTATE_DATA, imageTravel, imageArrivals, photoIndex };
}
