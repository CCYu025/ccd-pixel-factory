// D4 動態層的座標（960×540，單位像素）。與 src/art/bg-layout.js 分開維護（後者的雜湊登記在 manifest，不能改）。
// 路徑與位置都是對照背景實際像素量出來的；verify 的 D4-paths 會檢查資料線路徑貼著背景裡的管線。
import { LAYOUT } from '../art/bg-layout.js';

export const L = LAYOUT;

// 資料線路徑（折線頂點）。A：1F 相機支架 → 沿天花管線 → 右側垂直管 → B1 螢幕牆。B：B2 接線盒 → 垂直管 → B3 接線盒。
export const PATH_A = [[502, 104], [502, 94], [911, 94], [911, 312], [742, 312], [730, 300], [730, 281], [724, 279]];
export const PATH_B = [[897, 382], [907, 386], [907, 466], [903, 472]];

// 1F 送料盤：盤內橢圓（螺旋軌道）與出口；斜槽折線；轉盤；輸送帶；分揀臂
export const BOWL = { cx: 206, cy: 159, rx: 41, ry: 8, exit: [233, 172], body: { x0: 160, y0: 176, x1: 254, y1: 226 } };
export const CHUTE = [[233, 172], [238, 176], [291, 194], [303, 192], [325, 199], [343, 193]];
export const TURN = { cx: LAYOUT.turntable.cx, cy: LAYOUT.turntable.cy, a: 112, b: 9 };
export const BELT = { x0: 622, x1: 735, y: 183, strip: { y0: 186, y1: 191 } };
export const ARM = { rest: [772, 172], pick: [736, 184], ok: [786, 195], ng: [850, 195], pivot: [748, 178] };
export const BIN = {
  ok: { x0: 760, x1: 812, floor: 206 },
  ng: { x0: 824, x1: 876, floor: 206 },
};

// 七段速度表（1F 左側牆面，送料盤上方）
export const SPEED_PANEL = { x: 246, y: 118, digits: 3, dw: 6, dh: 11, gap: 1, pad: 3 };

// 電梯廂（空廂停在 1F，位於電梯井玻璃內）
export const CAR = { x0: 53, x1: 98, y0: 168, y1: 224 };

// 天空雨與地面水窪的範圍
export const RAIN = { x0: 0, x1: 960, y0: 0, y1: 80 };
export const PUDDLE = { x0: 40, x1: 930, y0: 512, y1: 536 };

// B2 標注螢幕的玻璃範圍與 B1 螢幕直接取自 LAYOUT
export const B2_GLASS = LAYOUT.b2Screen.glass;
export const B1_CELLS = LAYOUT.screens.map((s) => s.glass);
