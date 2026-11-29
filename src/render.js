// 把世界的一個瞬間（world.at 的結果）畫出來：場景 → 人物 → 泡泡 → 聚光燈 → 鏡頭（整數倍裁切放大）。
import { person, held, robot, bubble, pointer, shakeMarks, SYM, SM } from './pixel.js';
import { ANN_POS, ROBOT_POS } from './geometry.js';

export function createRenderer({ scene }) {
  const P = scene.pen;

  /** 畫到場景畫布（480×270，未經鏡頭）。 */
  function paintScene(F) {
    scene.paintBase({
      t: F.t, car: F.car, beacons: F.beacons, beaconFrame: F.beaconFrame, hi: F.hi, blink: F.blink, freq: F.freq,
      selfJig: F.selfJig, speed: F.speed, turnParts: F.turnParts, ok: F.ok, ng: F.ng, flow: F.flow, lampBeat: F.lampBeat, labelBox: F.labelBox,
    });
    person(P, 'ann', 'sit', 'side', ANN_POS.x, ANN_POS.y);
    if (F.annHeld) held(P, F.annHeld, ANN_POS.x, ANN_POS.y, false, 'sit');
    robot(P, F.robot.pose, ROBOT_POS.x, ROBOT_POS.y);
    if (F.still && /^shake/.test(F.robot.pose)) shakeMarks(P, ROBOT_POS.x, ROBOT_POS.y + 2);
    if (F.eng) {
      const e = F.eng; const x = Math.round(e.x);
      person(P, 'eng', e.pose, e.view, x, e.y, e.flip);
      if (e.held) held(P, e.held, x, e.y, e.flip, e.pose);
      if (F.pointer) pointer(P, x, e.y);
    }
    for (const b of F.bubbles) bubble(P, b.X, b.Y, b.ids, { dashed: b.dashed, tail: b.tail, tailDir: b.tailDir });
    if (F.warn) {
      if (F.warnBg) P.r(187, 33, 10, 10, 0);
      P.spr(SYM.warn, SM, 188, 34);
    }
    if (F.dim) scene.dimExcept(F.dim);
  }

  /** 鏡頭：從場景裁一塊、整數倍放大（最近鄰，不平滑）到目標畫布。 */
  function blit(F, ctx) {
    const r = F.camRect;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(scene.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w * r.s, r.h * r.s);
  }

  function draw(F, ctx) {
    paintScene(F);
    blit(F, ctx);
  }

  return { draw, paintScene, blit };
}
