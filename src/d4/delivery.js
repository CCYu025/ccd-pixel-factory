import { PATH_A, PATH_B } from './layout.js';

export const pathLen = (P) => { let s = 0; for (let i = 1; i < P.length; i += 1) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; };

export function createDeliveryTiming(doc, TL) {
  const M = doc.machine;
  const exists = (j) => { const u = (((j * 0.6180339887498949) % 1) + 1) % 1; return u < doc.states[TL.stateAtM(j * M.spawnEvery)].density; };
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
  return { exists, arrivals, LEN_A, LEN_B, T_DATA, T_ANNOTATE_DATA };
}
