import { ACTOR_SHEETS } from '../art/actors.js';
import { unpackBytes } from '../art/codec.js';

export const actorFrames = Object.fromEntries(Object.entries(ACTOR_SHEETS).map(([id, floors]) => [
  id, Object.fromEntries(Object.entries(floors).map(([floor, frames]) => [
    floor, frames.map(({ w, h, packed }) => ({ w, h, indices: unpackBytes(packed, w * h) })),
  ])),
]));

export function drawActor(set, actor, frame) {
  const { w, h, indices } = frame;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const color = indices[y * w + (actor.facing === 'left' ? w - x - 1 : x)];
    if (color !== 255) set(actor.x + x, actor.y - h + y, color);
  }
}
