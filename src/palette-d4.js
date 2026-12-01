// 主視覺調色盤（ADR 0003）：由 tools/art/build-bg.mjs 從背景空景版自動產生，請勿手改。
// 背景色（BG）可被背景與照明使用；保留色（RESERVED）背景禁止使用，只給精靈與警示元素。
export const BG = [
  '#010103',
  '#05040a',
  '#050a11',
  '#140b1b',
  '#05121b',
  '#0f162b',
  '#251115',
  '#230e39',
  '#05241e',
  '#291728',
  '#111e37',
  '#251e3d',
  '#0e214c',
  '#32154b',
  '#3a1c2b',
  '#063323',
  '#162d48',
  '#43185e',
  '#132d65',
  '#512022',
  '#452c51',
  '#223a5e',
  '#0a462c',
  '#591972',
  '#1b3f7c',
  '#6b2f2c',
  '#224f6b',
  '#53446b',
  '#125e37',
  '#692c92',
  '#15569b',
  '#873c39',
  '#8e1b81',
  '#7d4f81',
  '#187a3a',
  '#176f9f',
  '#a94b44',
  '#b134a6',
  '#1e7bd2',
  '#3294a4',
  '#de4f33',
  '#b67871',
  '#1da643',
  '#e838b6',
  '#0fa0e0',
  '#c969d4',
  '#fb6b0b',
  '#d9a58e',
  '#00cbf3',
  '#07cfdf',
  '#54d86a',
  '#fba7fa',
  '#febe2a',
  '#00f4fe',
  '#78fb8f',
  '#e7e8e1',
];

// 8 個語意保留色：警示紅、掃光暗紅、琥珀、不良品暗紅、良品綠、七段字亮、七段字暗、泡泡白
export const RESERVED = [
  { role: 'alarmRed', name: '警示紅', hex: '#ff3b30' },
  { role: 'sweepRed', name: '掃光暗紅', hex: '#6e0f1c' },
  { role: 'amber', name: '琥珀', hex: '#c28d36' },
  { role: 'ngDark', name: '不良品暗紅', hex: '#9c1f2e' },
  { role: 'okGreen', name: '良品綠', hex: '#8fe03c' },
  { role: 'segOn', name: '七段字亮', hex: '#c4c4c4' },
  { role: 'segOff', name: '七段字暗', hex: '#4a4a4a' },
  { role: 'bubble', name: '泡泡白', hex: '#ffffff' },
];

export const PALETTE = [...BG, ...RESERVED.map((r) => r.hex)];

export const RGB = PALETTE.map((h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
]);

// 規則（verify 依這些值檢查）：保留色與任何背景色的 OKLab 距離不得低於 MIN_RESERVED_DIST；
// 警示紅與背景洋紅／粉紅色（OKLab 色相 300–360 度、彩度 ≥ 0.06）的色相差不得低於 MIN_ALARM_HUE_DIFF 度。
export const MIN_RESERVED_DIST = 0.05;
export const MIN_ALARM_HUE_DIFF = 40;
export const PINK_BAND = { hueMin: 300, hueMax: 360, chromaMin: 0.06 };

// 角色表：背景色索引（BG 內）與保留色索引（PALETTE 內，從 BG.length 起）
export const ROLE = {
  ink: 0, // 最暗的背景色
  neon1F: [52, 46], // 1F 橘色燈條（亮黃核心與橘）
  neonB1: [54, 50], // B1 綠
  neonB2: [51, 45], // B2 紫
  neonB3: [53, 48], // B3 藍青
  elevator: [49], // 電梯青光
  alarmRed: 56,
  sweepRed: 57,
  amber: 58,
  ngDark: 59,
  okGreen: 60,
  segOn: 61,
  segOff: 62,
  bubble: 63,
};
