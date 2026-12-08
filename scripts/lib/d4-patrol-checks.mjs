import assert from 'node:assert/strict';
import { actorsAt } from '../../src/d4/actors.js';
import { actorFrames, drawActor, opaqueActorPixels } from '../../src/d4/actor-sprites.js';
import { patrolDwell } from '../../src/d4/patrol.js';
import { CAR, L } from '../../src/d4/layout.js';
import { RGB } from '../../src/palette-d4.js';

const width = 960;
const hz = 60;
const period = 180;
const floors = ['1F', 'B1', 'B2', 'B3'];
const walkFrames = new Set([0, 1, 2, 3]);
const dwellRange = [15, 25];
const maxCarWait = 3;
const points = [295, 330, 360, 415];
const stops = [229, 336, 418, 500];
const groundActors = { '1F': 'op', B1: 'insp', B2: 'lab', B3: 'robot' };
const bands = [242, 345, 426, 505];
const engineer = (doc, t) => actorsAt(t, doc).find(({ id }) => id === 'eng');
const sprite = (actor) => actorFrames.eng[actor.floor][actor.frame];
const dwell = (actor) => actor.mode === 'dwell';
const walking = (actor) => actor.mode === 'walk';

export function checkPatrolRoute(doc) {
  const range = doc.actors.patrol.dwell;
  assert.ok(range[0] >= dwellRange[0] && range[1] <= dwellRange[1] && range[0] <= range[1],
    '設定的巡視停留範圍超出 15–25 秒');
  for (let seed = 0; seed < 100; seed++) {
    for (const floor of floors) {
      const seconds = patrolDwell(floor, range, seed);
      assert.ok(seconds >= dwellRange[0] && seconds <= dwellRange[1], '巡視停留抽樣超界 ' + floor + '/' + seed);
    }
  }
  let previous;
  let entered;
  let breaths = [];
  const breathPeriods = [];
  const changes = [];
  let breathStart;
  const finishBreaths = (i) => {
    if (breathStart !== undefined && i - breathStart >= 4.8 * hz) {
      assert.ok(breaths.length >= 3, '巡視停留缺少完整呼吸週期 ' + previous.floor);
    }
    breathStart = undefined;
    breaths = [];
  };
  let walkingSamples = 0;
  let usedWalkFrames = new Set();
  const sequence = [];
  const durations = [];
  const waits = [];
  let waitingSince;
  const waitingFrames = new Set();
  const ridingFrames = new Set();
  const speed = [Infinity, 0];
  for (let i = 0; i <= period * hz + 16 * hz; i++) {
    const t = i / hz;
    const cast = actorsAt(t, doc);
    const actor = cast.find(({ id }) => id === 'eng');
    if (!actor.riding) {
      const groundActor = cast.find(({ id, floor }) => id === groundActors[actor.floor] && floor === actor.floor);
      assert.ok(groundActor, actor.floor + ' 缺少同層固定人物');
      assert.equal(actor.y, groundActor.y, actor.floor + ' 巡視腳底與同層固定人物不同高');
    }
    if (actor.mode === 'elevator') {
      assert.ok([4, 5].includes(actor.frame), '廂內及等候時須使用呼吸格');
      (actor.riding ? ridingFrames : waitingFrames).add(actor.frame);
    }
    if (previous?.riding && !actor.riding) {
      assert.equal(ridingFrames.size, 2, '電梯行程缺少呼吸換格');
      ridingFrames.clear();
    }
    if (actor.mode === 'elevator' && !actor.riding) {
      waitingSince ??= i;
    } else if (waitingSince !== undefined) {
      const seconds = (i - waitingSince) / hz;
      assert.ok(seconds <= maxCarWait + 1 / hz, '廂內等候 ' + seconds + ' 秒');
      if (actor.riding) {
        assert.equal(waitingFrames.size, 2, '廂內等候缺少呼吸換格');
        waits.push(seconds);
      }
      waitingFrames.clear();
      waitingSince = undefined;
    }
    if (dwell(actor) && !dwell(previous ?? {})) {
      entered = i;
      const index = floors.indexOf(actor.floor);
      sequence.push(actor.floor);
      assert.ok(Math.abs(actor.position - points[index]) <= 20, '巡視點超出範圍 ' + actor.floor);
      assert.equal(actor.y, stops[index], '巡視腳底未貼齊地面');
    }
    if (previous && actor.frame !== previous.frame) changes.push(i);
    if (!dwell(actor) || actor.frame === 6) finishBreaths(i);
    if (dwell(actor)) {
      assert.ok([4, 5, 6].includes(actor.frame), '巡視停留姿勢不符');
      if (actor.frame !== 6) breathStart ??= i;
      if (dwell(previous ?? {}) && [4, 5].includes(previous.frame) && actor.frame !== previous.frame) {
        breaths.push(i);
        if (breaths.length >= 3) {
          const seconds = (i - breaths.at(-3)) / hz;
          assert.ok(seconds >= 1.6 && seconds <= 2.4, '巡視呼吸週期 ' + seconds);
          breathPeriods.push(seconds);
        }
      }
    }
    if (dwell(previous ?? {})) {
      if (dwell(actor)) assert.equal(actor.position, previous.position, '停留時移動');
      else {
        const duration = (i - entered) / hz;
        assert.ok(duration >= dwellRange[0] - 1 / hz && duration <= dwellRange[1] + 1 / hz, '停留長度 ' + duration);
        durations.push(duration);
      }
    }
    if (walking(actor)) {
      assert.ok(walkFrames.has(actor.frame), '步行使用非步行格 ' + actor.frame);
      usedWalkFrames.add(actor.frame);
    } else if (walking(previous ?? {})) {
      assert.deepEqual(usedWalkFrames, walkFrames, '步行未使用全部四格');
      usedWalkFrames = new Set();
    }
    if (walking(actor) && walking(previous ?? {}) && actor.floor === previous.floor) {
      const delta = (actor.position - previous.position) * hz;
      const absolute = Math.abs(delta);
      assert.ok(absolute >= 24 && absolute <= 40, '步行速度 ' + delta);
      assert.equal(actor.facing, delta > 0 ? 'right' : 'left', '步行朝向');
      walkingSamples++;
      speed[0] = Math.min(speed[0], absolute);
      speed[1] = Math.max(speed[1], absolute);
    }
    previous = actor;
  }
  assert.deepEqual(sequence, [...floors, '1F']);
  assert.equal(durations.length, 4);
  assert.ok(breathPeriods.length >= durations.length);
  assert.equal(waits.length, 4);
  assert.ok(walkingSamples > 1000);
  for (const center of [1e5, 1e6, 9.99e6, 1e7]) {
    const first = Math.floor(center / period) * period;
    for (let i = 0; i < period * hz && first + i / hz <= 1e7; i++) {
      const early = engineer(doc, i / hz);
      const late = engineer(doc, first + i / hz);
      assert.ok(Math.abs(early.position - late.position) < 1e-5 && early.floor === late.floor,
        '長時間巡視相位偏移 ' + (first + i / hz));
    }
  }
  assert.doesNotThrow(() => engineer(doc, 1e7));
  let peak = 0;
  let minGap = Infinity;
  for (let i = 0, start = 0; i < changes.length; i++) {
    while (changes[i] - changes[start] >= hz) start++;
    peak = Math.max(peak, i - start + 1);
    if (i) minGap = Math.min(minGap, changes[i] - changes[i - 1]);
  }
  assert.ok(minGap >= 8 && peak <= 4, '工程師換格間隔或一秒內換格次數超限');
  return '最短換格間隔 ' + (minGap / hz).toFixed(3) + ' 秒，任一秒最多 ' + peak + ' 次；步行 ' + speed.map((n) => n.toFixed(2)).join('–') + ' px/s；停留 ' +
    durations.slice(0, 4).map((n) => n.toFixed(2)).join('、') + ' 秒，呼吸週期 ' + Math.min(...breathPeriods) + '–' + Math.max(...breathPeriods) + ' 秒，廂內等候 ' + waits.map((n) => n.toFixed(2)).join('、') + ' 秒';
}

export function engineerExclusion(t, doc) {
  const actor = engineer(doc, t);
  return opaqueActorPixels(actor, sprite(actor));
}

const ledRows = [
  [448, 255, 256, 258, 259, 260, 261, 262, 263],
  [457, 277, 281, 282, 286, 287],
  [458, 277],
  [462, 255, 256, 259, 262, 263],
  [463, 255, 256, 258, 259, 260, 261, 262, 263],
  [466, 277, 281, 282, 286, 287],
  [467, 277, 281, 282, 286, 287],
  [478, 276, 277, 278, 281, 282, 286, 287],
  [479, 277],
  [480, 277],
  [483, 255, 256, 258, 259, 260, 262, 263],
  [484, 255, 256, 258, 259, 260, 261, 262, 263],
  [487, 277, 281, 282, 286, 287],
  [488, 277, 282, 286, 287],
  [448, 304, 305, 306, 308, 309, 310, 311, 312, 313],
  [457, 326, 327, 331, 332, 336, 337],
  [462, 305, 306, 308, 309, 311, 312],
  [463, 304, 305, 306, 308, 309, 310, 311, 312, 313],
  [466, 326, 327, 331, 332, 336, 337],
  [467, 326, 327, 331, 332, 336],
  [478, 326, 327, 331, 332, 336, 337],
  [483, 305, 306, 308, 309, 311, 312, 313],
  [484, 304, 305, 306, 308, 309, 311, 312, 313],
  [487, 326, 327, 331, 332, 336, 337],
  [488, 327, 332, 336],
  [448, 354, 355, 356, 358, 359, 361, 362, 363],
  [457, 376, 377, 381, 382, 386, 387],
  [458, 377],
  [459, 377],
  [462, 355, 356, 358, 359, 361, 362],
  [463, 354, 355, 356, 358, 359, 361, 362, 363],
  [466, 376, 377, 381, 382, 386, 387],
  [467, 377, 381, 382, 386],
  [478, 376, 377, 381, 382, 386, 387],
  [483, 355, 356, 358, 359, 361, 362],
  [484, 354, 355, 356, 358, 359, 361, 362, 363],
  [487, 376, 377, 381, 382, 386, 387],
  [488, 377, 381, 382, 386],
  [448, 667, 668, 669, 670, 671, 672, 673, 674, 675, 676],
  [457, 689, 690, 694, 695, 699, 700],
  [462, 668, 669, 671, 672, 674, 675],
  [463, 667, 668, 669, 670, 671, 672, 674, 675, 676],
  [466, 689, 690, 694, 695, 699, 700],
  [467, 690, 694, 695, 699],
  [478, 689, 690, 694, 695, 699, 700],
  [483, 668, 669, 671, 672, 674, 675],
  [484, 667, 668, 669, 671, 672, 674, 675, 676],
  [487, 689, 690, 694, 695, 699, 700],
  [488, 690, 694, 695],
  [448, 740, 741, 742, 743, 744, 745, 747, 748],
  [457, 716, 717, 721, 722, 726],
  [458, 726],
  [462, 740, 741, 744, 747, 748],
  [463, 740, 741, 742, 743, 744, 745, 747, 748],
  [466, 716, 717, 721, 722, 726],
  [467, 716, 717, 721, 722, 726],
  [478, 716, 717, 721, 722, 725, 726, 727],
  [479, 726],
  [480, 726],
  [483, 740, 741, 743, 744, 745, 747, 748],
  [484, 740, 741, 742, 743, 744, 745, 747, 748],
  [487, 716, 717, 721, 722, 726],
  [488, 716, 717, 721, 726],
  [448, 790, 791, 792, 793, 794, 795, 797, 798, 799],
  [457, 766, 767, 771, 772, 776, 777],
  [462, 791, 792, 794, 795, 797, 798],
  [463, 790, 791, 792, 793, 794, 795, 797, 798, 799],
  [466, 766, 767, 771, 772, 776, 777],
  [467, 767, 771, 772, 776, 777],
  [478, 766, 767, 771, 772, 776, 777],
  [483, 790, 791, 792, 794, 795, 797, 798],
  [484, 790, 791, 792, 794, 795, 797, 798, 799],
  [487, 766, 767, 771, 772, 776, 777],
  [488, 767, 771, 776],
  [448, 840, 841, 842, 844, 845, 847, 848, 849],
  [457, 816, 817, 821, 822, 826, 827],
  [458, 826],
  [459, 826],
  [462, 841, 842, 844, 845, 847, 848],
  [463, 840, 841, 842, 844, 845, 847, 848, 849],
  [466, 816, 817, 821, 822, 826, 827],
  [467, 817, 821, 822, 826],
  [478, 816, 817, 821, 822, 826, 827],
  [483, 841, 842, 844, 845, 847, 848],
  [484, 840, 841, 842, 844, 845, 847, 848, 849],
  [487, 816, 817, 821, 822, 826, 827],
  [488, 817, 821, 822, 826],
];
const leds = new Set(ledRows.flatMap(([y, ...xs]) => xs.map((x) => y * width + x)));
const conePolygons = [
  [[358,144],[380,144],[406,182],[357,182]], [[440,140],[461,140],[476,179],[424,179]],
  [[521,144],[546,144],[544,180],[500,180]], [[321,174],[338,171],[358,190],[327,190]],
  [[567,174],[584,174],[578,190],[550,181]],
];
const rectangles = [
  ...[[251,288],[291,328]].flatMap(([y0,y1]) =>
    [[382,460],[468,548],[555,637],[644,724]].map(([x0,x1]) => [x0,y0,x1,y1])),
  [453,365,531,398], [246,118,272,135],
];
const inside = (x, y, polygon) => polygon.reduce((hit, [ax, ay], i) => {
  const [bx, by] = polygon[(i + 1) % polygon.length];
  return (ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay) ? !hit : hit;
}, false);
const protectedPixel = (x, y) =>
  ((x - 455) / 128) ** 2 + ((y - 192) / 14) ** 2 <= 1 ||
  rectangles.some(([l, t, r, b]) => x >= l && x < r && y >= t && y < b) ||
  conePolygons.some((polygon) => inside(x + 0.5, y + 0.5, polygon));

export function checkPatrolOcclusion(doc) {
  let consecutive = 0;
  let longest = 0;
  let walkedThrough = false;
  const sampleHz = 12;
  for (let i = 0; i < period * sampleHz; i++) {
    const t = i / sampleHz;
    const actor = engineer(doc, t);
    const mask = engineerExclusion(t, doc);
    const { indices, w, h } = sprite(actor);
    let expected = 0;
    for (let j = 0; j < indices.length; j++) {
      if (indices[j] === 255) continue;
      const sourceX = j % w;
      const x = actor.x + (actor.facing === 'left' ? w - 1 - sourceX : sourceX);
      const y = actor.y - h + Math.floor(j / w);
      assert.ok(mask.has(y * width + x), 'LED 排除遮罩缺少不透明像素');
      expected++;
    }
    assert.equal(mask.size, expected, 'LED 排除遮罩超出工程師不透明像素');
    let overlap = false;
    for (const p of mask) {
      const x = p % width, y = Math.floor(p / width);
      assert.ok(!protectedPixel(x, y), '遮到受保護區域 t=' + t + '，' + x + ',' + y);
      overlap ||= leds.has(p);
    }
    if (overlap) assert.ok(actor.floor === 'B3' && walking(actor), '停留時遮到機櫃 LED，t=' + t);
    consecutive = overlap ? consecutive + 1 : 0;
    longest = Math.max(longest, consecutive);
    walkedThrough ||= overlap;
    assert.ok(consecutive / sampleHz <= 6, '單次連續遮住機櫃 LED 超過 6 秒');
  }
  assert.ok(walkedThrough, 'B3 路線未經機櫃前');
  return '最長連續遮住 LED ' + (longest / sampleHz).toFixed(2) + ' 秒';
}

export function checkPatrolElevator(doc, render) {
  let last;
  let departure;
  let lastStation;
  let lastStationBefore;
  let previousBottom;
  const glass = L.shaft.glass;
  const carHeight = CAR.y1 - CAR.y0;
  let still = 0;
  let maxStep = 0;
  const durations = [];
  for (let i = 0; i <= period * hz; i++) {
    const t = i / hz;
    const actor = engineer(doc, t);
    if (i === 0 || !actor.riding && last?.riding) lastStation = actor.y;
    const frame = render(t);
    const bottom = frame.info.carBottom;
    assert.ok(CAR.x0 >= glass.x0 && CAR.x1 <= glass.x1 &&
      bottom - carHeight >= glass.y0 && bottom <= glass.y1, '電梯廂超出井道玻璃');
    if (!actor.riding) {
      assert.equal(bottom, lastStation, '離廂後未停在原樓層');
    } else {
      if (!last.riding) {
        departure = t;
        still = 0;
      }
      assert.ok(Math.abs(actor.y - bottom) <= 1, '腳底與廂底不同步');
      assert.equal(frame.indices[(bottom - 1) * width + 56], 32, '合成畫面廂底位置錯誤');
      let visible = 0;
      drawActor((x, y, color) => {
        if (frame.indices[y * width + x] === color) visible++;
      }, actor, sprite(actor));
      assert.ok(visible > 0, '廂內看不到工程師');
    }
    if (last?.riding && !actor.riding) {
      const sections = Math.abs(stops.indexOf(actor.y) - stops.indexOf(lastStationBefore));
      durations.push((t - departure) / sections);
    }
    if (actor.riding || last?.riding) {
      const direction = lastStationBefore === stops.at(-1) ? -1 : 1;
      const step = direction * (bottom - previousBottom);
      assert.ok(step >= 0, '電梯行程內倒退，t=' + t);
      if (actor.riding) {
        still = step === 0 ? still + 1 : 0;
        assert.ok(still <= 2, '電梯行程內停頓超過兩格，t=' + t);
      }
      const delta = Math.abs(actor.y - last.y);
      maxStep = Math.max(maxStep, delta);
      assert.ok(delta <= 2, '電梯相鄰畫格位移 ' + delta);
    }
    if (!actor.riding) lastStationBefore = actor.y;
    previousBottom = bottom;
    last = actor;
  }
  assert.equal(durations.length, 4);
  assert.ok(durations.every((duration) => duration >= 2 && duration <= 3), '跨樓層耗時 ' + durations);
  return '每層 ' + durations.join('、') + ' 秒，最大單格位移 ' + maxStep + ' px';
}

export function checkPatrolTint(doc, render) {
  let prior;
  let older;
  let changed = 0;
  for (let i = 0; i <= period * hz; i++) {
    const t = i / hz;
    const actor = engineer(doc, t);
    const expected = floors[bands.findIndex((end) => actor.y < end)];
    assert.equal(actor.floor, expected, '色調與樓層帶不符 t=' + t);
    assert.ok(!(i > 1 && older === actor.floor && prior !== older), '樓層色調來回跳');
    if (prior !== actor.floor || i % 60 === 0) {
      const { indices } = render(t);
      drawActor((x, y, color) => {
        assert.equal(indices[y * width + x], color, '合成畫面沒有使用該層色調 t=' + t);
      }, actor, actorFrames.eng[expected][actor.frame]);
      if (i > 0 && prior !== actor.floor) changed++;
    }
    older = prior;
    prior = actor.floor;
  }
  assert.equal(changed, 6);
  return '樓層帶切換 6 次，無單格回跳';
}

const linear = (value) => value <= 10 ? value / 3294.6 : ((value / 255 + 0.055) / 1.055) ** 2.4;
const light = RGB.map(([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b));

// 半尺寸畫布每 2×2 像素取平均，5×5 區塊等價於原尺寸對齊偶數座標的 10×10 平均。
export function patrolFlicker(doc, render, duration = doc.e21?.cycle ?? period) {
  const threshold = 0.1;
  const limit = 3;
  const peaks = { walk: { count: 0 }, elevator: { count: 0 } };
  const stride = 96;
  const current = new Float64Array(stride * stride);
  const prior = new Float64Array(stride * stride);
  const blocks = new Map();
  const bounds = (actor) => {
    const { w, h } = sprite(actor);
    return [actor.x, actor.y - h, actor.x + w, actor.y];
  };
  const average = (table, k) =>
    (table[k] - table[k - 10] - table[k - 10 * stride] + table[k - 10 * stride - 10]) / 100;
  let previousActor = engineer(doc, 0);
  let previousFrame = render(0).indices;
  for (let i = 1; i <= (duration + 1) * hz; i++) {
    const t = i / hz;
    const actor = engineer(doc, t);
    const mode = actor.riding || previousActor.riding ? 'elevator' :
      walking(actor) || walking(previousActor) ? 'walk' : null;
    if (mode) {
      const frame = render(t).indices;
      previousFrame ??= render((i - 1) / hz).indices;
      const [l, top, r, b] = bounds(actor);
      const [pl, pt, pr, pb] = bounds(previousActor);
      const x0 = Math.max(0, Math.floor((Math.min(l, pl) - 8) / 2) * 2);
      const y0 = Math.max(0, Math.floor((Math.min(top, pt) - 8) / 2) * 2);
      const w = Math.min(width, Math.max(r, pr) + 9) - x0;
      const h = Math.min(540, Math.max(b, pb) + 9) - y0;
      assert.ok(w < stride && h < stride, '人物相鄰格超出局部取樣範圍');
      for (let y = 1; y <= h; y++) {
        let row = 0;
        let previousRow = 0;
        for (let x = 1; x <= w; x++) {
          const p = (y0 + y - 1) * width + x0 + x - 1;
          row += light[frame[p]];
          previousRow += light[previousFrame[p]];
          const k = y * stride + x;
          current[k] = current[k - stride] + row;
          prior[k] = prior[k - stride] + previousRow;
          if (x < 10 || y < 10 || x % 2 || y % 2) continue;
          const bx = (x0 + x - 10) / 2;
          const by = (y0 + y - 10) / 2;
          const key = by * (width / 2) + bx;
          const value = average(current, k);
          let block = blocks.get(key);
          if (!block || block.frame !== i - 1) {
            const initial = average(prior, k);
            block = { min: initial, max: initial, direction: 0, events: block?.events ?? [] };
            blocks.set(key, block);
          }
          block.frame = i;
          block.min = Math.min(block.min, value);
          block.max = Math.max(block.max, value);
          if (!block.direction) {
            if (value - block.min >= threshold) block.direction = 1;
            else if (block.max - value >= threshold) block.direction = -1;
          } else if (block.direction === 1 ? block.max - value >= threshold : value - block.min >= threshold) {
            // 兩段相反變化合為一次閃爍，完成後重新起算，避免重複計入同一段。
            block.min = block.max = value;
            block.direction = 0;
            const events = block.events;
            while (events.length && i - events[0] >= hz) events.shift();
            events.push(i);
            if (events.length > peaks[mode].count) {
              peaks[mode] = { count: events.length, t, bx, by, floor: actor.floor };
            }
          }
        }
      }
      previousFrame = frame;
    } else previousFrame = undefined;
    previousActor = actor;
  }
  const describe = ({ count, t, bx, by, floor }) => count ?
    `${count} 次（${floor}，t=${t.toFixed(3)}，半尺寸區塊左上角 ${bx},${by}）` : '0 次';
  return {
    pass: Object.values(peaks).every(({ count }) => count <= limit),
    detail: `60 fps，5×5 區塊亮度往返各 ≥ ${threshold}，任一秒最多 ${limit} 次。步行及姿勢銜接 ${describe(peaks.walk)}，電梯 ${describe(peaks.elevator)}`,
  };
}
