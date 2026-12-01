// 背景資料的編碼器（與 src/art/codec.js 成對）。
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { ALPHABET } from '../../src/art/codec.js';

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export function packBytes(bytes) {
  let out = ''; let acc = 0; let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 6) { bits -= 6; out += ALPHABET[(acc >> bits) & 63]; acc &= (1 << bits) - 1; }
  }
  if (bits > 0) out += ALPHABET[(acc << (6 - bits)) & 63];
  return out;
}

/** deflate-raw（level 9，決定性）＋字母表編碼。 */
export function encodePacked(raw) {
  const z = deflateRawSync(Buffer.from(raw), { level: 9 });
  return { text: packBytes(z), packedLength: z.length, rawLength: raw.length };
}

/** RLE：每段「值字元＋(長度-1)字元」，長度上限 64；值必須小於 64。 */
export function encodeRle(values) {
  let out = '';
  let i = 0;
  while (i < values.length) {
    const v = values[i]; let n = 1;
    while (i + n < values.length && values[i + n] === v && n < 64) n += 1;
    out += ALPHABET[v] + ALPHABET[n - 1];
    i += n;
  }
  return out;
}
