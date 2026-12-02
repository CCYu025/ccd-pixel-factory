// 主視覺調色盤（ADR 0003）：由 tools/art/build-bg.mjs 從背景空景版自動產生，請勿手改。
// 背景色（BG）可被背景與照明使用；保留色（RESERVED）背景禁止使用，只給精靈與警示元素。
export const BG = [
  '#010002',
  '#030206',
  '#06060d',
  '#030e16',
  '#130b16',
  '#0a1524',
  '#1a0e2a',
  '#261218',
  '#101a35',
  '#04241d',
  '#290e41',
  '#2c192c',
  '#231e3e',
  '#11273d',
  '#0c2453',
  '#411e00',
  '#361850',
  '#063323',
  '#411f2e',
  '#1d3252',
  '#471b5f',
  '#1b356b',
  '#58272a',
  '#084529',
  '#5c1977',
  '#244565',
  '#164686',
  '#514169',
  '#7a322c',
  '#175c3c',
  '#6d2f95',
  '#8e1a7f',
  '#145d96',
  '#7c4f7e',
  '#a04040',
  '#18783a',
  '#197bab',
  '#b135a6',
  '#286fd4',
  '#ae6454',
  '#df4c33',
  '#1ba441',
  '#369caa',
  '#e838b6',
  '#0b99e2',
  '#c969d4',
  '#fb6b0b',
  '#d09686',
  '#00cbf3',
  '#07cfdf',
  '#54d86a',
  '#fba7fa',
  '#febe2a',
  '#00f4fe',
  '#78fb8f',
  '#e6e5de',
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

import { STEEL } from './art/steel.js';
import { ACTOR_COLORS } from './art/actor-colors.js';

export { STEEL, ACTOR_COLORS };
export const PALETTE = [...BG, ...RESERVED.map((r) => r.hex), ...STEEL, ...ACTOR_COLORS];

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
  neon1FDim: [15], // 1F 黃色核心的變暗孿生色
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
