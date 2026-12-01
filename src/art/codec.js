// 背景資料的解碼器（瀏覽器與 Node 共用，純資料處理，沒有外部請求）。
// 位元組用「無數字、無斜線」的 64 字元字母表編碼（每字元 6 位元），避免被格式掃描誤判為日期、IP 或編號。
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%()*=^~-_';
const LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i += 1) LOOKUP[ALPHABET.charCodeAt(i)] = i;

/** 字母表字串 → 位元組（長度由呼叫者給定）。 */
export function unpackBytes(text, byteLength) {
  const out = new Uint8Array(byteLength);
  let acc = 0; let bits = 0; let o = 0;
  for (let i = 0; i < text.length && o < byteLength; i += 1) {
    const c = text.charCodeAt(i);
    const v = c < 128 ? LOOKUP[c] : -1;
    if (v < 0) throw new Error('背景資料含有不合法字元');
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out[o] = (acc >> bits) & 255; o += 1; acc &= (1 << bits) - 1; }
  }
  if (o !== byteLength) throw new Error('背景資料長度不符');
  return out;
}

/** deflate-raw 解壓縮（瀏覽器與 Node 內建的 DecompressionStream），回傳 Uint8Array。 */
export async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 解碼 deflate＋字母表編碼的資料；rawLength 是解壓後的位元組數。 */
export async function decodePacked(text, packedLength, rawLength) {
  const raw = await inflateRaw(unpackBytes(text, packedLength));
  if (raw.length !== rawLength) throw new Error('背景資料解壓後長度不符');
  return raw;
}

/** 解碼 RLE：字串由「索引字元＋長度字元」成對組成，字元為字母表序號。字元不合法、長度為奇數、超出或不足總長度都丟例外。 */
export function decodeRle(text, length) {
  if (typeof text !== 'string' || text.length % 2 !== 0) throw new Error('RLE 字串長度必須是偶數');
  const out = new Uint8Array(length);
  let o = 0;
  for (let i = 0; i < text.length; i += 2) {
    const c0 = text.charCodeAt(i); const c1 = text.charCodeAt(i + 1);
    const v = c0 < 128 ? LOOKUP[c0] : -1; const r = c1 < 128 ? LOOKUP[c1] : -1;
    if (v < 0 || r < 0) throw new Error('RLE 含有不合法字元');
    const run = r + 1;
    if (o + run > length) throw new Error('RLE 長度超過預期');
    out.fill(v, o, o + run); o += run;
  }
  if (o !== length) throw new Error('RLE 長度不符');
  return out;
}

export { ALPHABET };
