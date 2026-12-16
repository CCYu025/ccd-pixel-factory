import { ACTOR_SHEETS } from '../art/actors.js';
import { unpackBytes } from '../art/codec.js';

export const actorFrames = Object.fromEntries(Object.entries(ACTOR_SHEETS).map(([id, floors]) => [
  id, Object.fromEntries(Object.entries(floors).map(([floor, frames]) => [
    floor, frames.map(({ w, h, packed }) => ({ w, h, indices: unpackBytes(packed, w * h) })),
  ])),
]));

export function opaqueActorPixels(actor, frame) {
  const pixels = new Set();
  drawActor((x, y) => pixels.add(y * 960 + x), actor, frame);
  return pixels;
}

export function drawActor(set, actor, frame) {
  const { w, h, indices } = frame;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const color = indices[y * w + (actor.facing === 'left' ? w - x - 1 : x)];
    if (color !== 255) set(actor.x + x, actor.y - h + y, color);
  }
}

export function drawRobotAntenna(set, actor, spec) {
  const { x, y, w, h } = spec.source;
  const sprite = actorFrames.robot.B3[spec.frame];
  const [ax, ay] = spec.anchors[actor.pose] ?? spec.anchors[actor.frame];
  const top = actor.y - actorFrames.robot.B3[actor.frame].h;
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
    const color = sprite.indices[(y + dy) * sprite.w + x + dx];
    if (color !== 255) set(actor.x + ax + dx, top + ay + dy, color);
  }
}
