import { existsSync, readFileSync } from 'node:fs';
import { BG, PALETTE, RESERVED, STEEL } from '../../src/palette-d4.js';
import { photos, racks, rings, smallRings, stackedRings, TRANSPARENT } from '../../src/art/sprites.js';
import { buildSprites } from '../../tools/art/build-sprites.mjs';
import { sha256 } from '../../tools/art/encode.mjs';
import { dist, hexToLab } from '../../tools/art/oklab.mjs';

export async function checkSprites({ guard, add, skip }) {
  await guard('D4-sprite-colors', () => {
    const allowed = new Set([...BG, ...STEEL].map((hex) => PALETTE.indexOf(hex)));
    const valid = (frames, transparency) => frames.every(({ indices }) =>
      indices.every((i) => allowed.has(i) || (transparency && i === TRANSPARENT)));
    const separated = STEEL.every((s) => RESERVED.every((r) => dist(hexToLab(s), hexToLab(r.hex)) >= 0.05));
    const pass = STEEL.length === 12 && new Set(PALETTE).size === 76 && separated &&
      valid([...rings, ...smallRings, ...stackedRings], true) && valid([...photos, ...racks], false);
    add('D4-sprite-colors', pass, pass ? '物件只使用背景色與物件灰，保留色最小距離符合門檻' : '物件色位或鋼鐵灰距離不符');
  });

  const manifest = () => JSON.parse(readFileSync('art/manifest.json', 'utf8')).sprites;
  const output = () => readFileSync('src/art/sprites.js', 'utf8').replace(/\r\n/g, '\n');
  await guard('D4-sprite-manifest', () => {
    const { output: entry, sources } = manifest();
    const valid = sources.length === 3 && sources.every((s) => /^[0-9a-f]{64}$/.test(s.sha256) &&
      Number.isInteger(s.width) && Number.isInteger(s.height) && s.generation && s.promptFiles.every((p) => existsSync(p)));
    const pass = valid && entry.file === 'src/art/sprites.js' && sha256(output()) === entry.sha256;
    add('D4-sprite-manifest', pass, pass ? '索引模組雜湊與素材出處符合 manifest' : '素材出處或輸出雜湊不符');
  });
  await guard('D4-sprite-rebuild', () => {
    const { sources } = manifest();
    if (sources.every((s) => !existsSync(s.file))) {
      skip('D4-sprite-rebuild', '本機沒有物件原圖');
      return;
    }
    const pass = buildSprites(sources) === output();
    add('D4-sprite-rebuild', pass, pass ? '來源雜湊和尺寸吻合，重建位元組一致' : '重建索引模組與提交內容不同');
  });
}
