// DOM 文字疊層、計分板文字與手機版文字面板。Canvas 內不畫中文，所有中文都在這裡。
import { PALETTE } from './palette.js';

const TIER_NAME = { solid: '實測', hollow: '日誌記載／人工歸類', mock: '示意' };

function el(tag, attrs = {}, text) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
}

/** 桌面：把場景產生的標籤以邏輯座標（480×270）疊在 Canvas 上。 */
export function mountLabels(container, labels) {
  container.textContent = '';
  for (const l of labels) {
    const s = el('span', { class: `lbl ${l.kind}${l.group ? ` g-${l.group}` : ''}` }, l.text);
    if (l.role) s.dataset.role = l.role;
    if (l.y >= l.underY && l.x < l.underX) s.dataset.under = 'yes'; // 剖開前被外牆蓋住的地下樓層標籤
    s.style.setProperty('--k', String(l.k || 1));
    s.style.setProperty('--x', String(l.x));
    s.style.setProperty('--y', String(l.y));
    s.style.color = PALETTE[l.c];
    container.appendChild(s);
  }
}

function numNode(item) {
  const n = el('span', {
    class: `num tier-${item.tier}`,
    'data-key': item.key,
    'data-tier': item.tier,
    'data-source': item.source,
    'data-value': String(item.value),
    title: TIER_NAME[item.tier],
  }, String(item.value) + item.suffix);
  return n;
}

/** 手機（與無障礙）：直式文字面板，字級 ≥14px，不依賴 hover。每個數字都帶 tier 與 source。 */
export function mountPanel(panel, scene, numbers) {
  panel.textContent = '';
  const by = (key) => scene.shown.find((s) => s.key === key);

  panel.appendChild(el('h1', { class: 'px' }, 'CCD 剖面工廠'));
  panel.appendChild(el('p', { class: 'lead' }, '四層剖面工廠：送料機構、成像、訓練資料、AI 模型。'));

  const thesis = el('p', { class: 'thesis story-gated' });
  const parts = [['thesis.misjudge', ' 件誤判，'], ['thesis.viaData', ' 件靠修補訓練資料重訓，'], ['thesis.viaFeed', ' 件根因在送料']];
  for (const [key, tail] of parts) {
    thesis.appendChild(numNode(by(key)));
    thesis.appendChild(document.createTextNode(tail));
  }
  panel.appendChild(thesis);

  panel.appendChild(el('h2', { class: 'px story-gated' }, '根因計分板'));
  const tag = el('p', { class: 'note story-gated' });
  tag.appendChild(document.createTextNode(`日誌歸類，範圍 ${scene.dRange}，共 `));
  tag.appendChild(numNode(by('score.total')));
  tag.appendChild(document.createTextNode(' 件異常'));
  panel.appendChild(tag);
  const ul = el('ul', { class: 'board story-gated' });
  [['1F 送料機構', 'score.1F'], ['B1 成像', 'score.B1'], ['B2+B3 訓練資料與模型', 'score.dataModel'], ['其他', 'score.other'], ['不明', 'score.unknown']]
    .forEach(([name, key]) => {
      const li = el('li');
      li.appendChild(el('span', { class: 'name' }, name));
      li.appendChild(numNode(by(key)));
      ul.appendChild(li);
    });
  panel.appendChild(ul);
  const share = el('p', { class: 'note story-gated' });
  share.appendChild(document.createTextNode('1F 加 B1 佔 '));
  share.appendChild(numNode(by('score.hardwarePct')));
  share.appendChild(document.createTextNode('（異常件數中）'));
  panel.appendChild(share);

  panel.appendChild(el('h2', { class: 'px' }, '數字三級'));
  const legend = el('ul', { class: 'legend' });
  for (const tier of ['solid', 'hollow', 'mock']) {
    const li = el('li');
    li.appendChild(el('span', { class: `swatch tier-${tier}` }, tier === 'mock' ? '示意' : ''));
    li.appendChild(document.createTextNode(` ${TIER_NAME[tier]}`));
    legend.appendChild(li);
  }
  panel.appendChild(legend);
  // numbers 參數保留給之後的案件卡使用
  void numbers;
}
