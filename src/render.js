// 把世界的一個瞬間（world.at 的結果）畫出來：場景 → 人物 → 泡泡 → 聚光燈 → 鏡頭（整數倍裁切放大）。
import { person, held, robot, bubble, pointer, SYM, SM } from './pixel.js';
import { PALETTE } from './palette.js';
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
    if (r.parts) {
      for (const p of r.parts) ctx.drawImage(scene.canvas, p.x, p.y, p.w, p.h, 0, p.dy, p.w * r.s, p.h * r.s);
      ctx.fillStyle = PALETTE[3]; // 上下兩層之間的分隔線（偶數列對齊，仍是整數倍區塊）
      ctx.fillRect(0, r.parts[1].dy - 2, r.w * r.s, 2);
      return;
    }
    ctx.drawImage(scene.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w * r.s, r.h * r.s);
  }

  function draw(F, ctx) {
    paintScene(F);
    blit(F, ctx);
  }

  return { draw, paintScene, blit };
}
