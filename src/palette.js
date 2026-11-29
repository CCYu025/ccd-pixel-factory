// 24 色調色盤：全站唯一來源。Canvas 上的每個像素都必須來自這裡。
// 索引固定，場景程式碼用索引取色；下方 ROLE 是角色表，規定每個顏色的用途。
export const PALETTE = [
  '#0b0b12', '#181a2a', '#262b44', '#3a4466', '#5a6988', '#8b9bb4', '#c0cbdc', '#ffffff',
  '#3e2731', '#733e39', '#b86f50', '#e4a672', '#feae34', '#f77622', '#fee761', '#a22633',
  '#e43b44', '#0f2a2c', '#265c42', '#3e8948', '#63c74d', '#2ce8f5', '#0099db', '#68386c',
];

export const RGB = PALETTE.map((h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
]);

// 角色表（顧問建議：琥珀只給「實測」數字；1F 樓層色改橘；B2 統一用紫）
export const ROLE = {
  ink: 0,          // 外框、最深陰影
  wallDark: 1,     // 牆面暗部
  wall: 2,         // 牆面
  steel: [3, 4, 5, 6], // 金屬由暗到亮
  white: 7,
  soil: [8, 9, 10],
  skin: 11,
  numberAmber: 12, // 只用於「實測」（solid）的實心七段數字；框線、長條、燈號、燈光一律不用（verify 逐像素檢查）
  numberHollow: 6, // 「日誌記載」（hollow）數字的描邊
  barOrange: 13,   // 計分板 1F 長條（同 floor1F）；B1 長條用 ok(19)；其餘用 steel(4)
  lamp: 14,        // 燈號、燈光、頂燈（高光黃）
  floor1F: 13,     // 1F 樓層色（橘）
  highlight: 14,   // 高光、游標
  ngDark: 15,
  ng: 16,          // 不良品
  imagingDark: 17,
  okDark: 18,
  ok: 19,          // 良品、B1 成像樓層色
  okBright: 20,
  glass: 21,       // 玻璃、青光
  blue: 22,
  floorB2: 23,     // B2 資料樓層色（紫）
};
