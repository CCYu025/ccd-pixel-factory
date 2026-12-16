// 由 verify 在分頁內呼叫。逐格從主畫布讀回實際輸出，取景以整數區塊獨立核對。
export async function inspectEventPicture() {
  const { L, BOWL, CHUTE, SPEED_PANEL } = await import('/src/d4/layout.js');
  const { getMask } = await import('/src/art/bg-light.js');
  const { actorsAt } = await import('/src/d4/actors.js');
  const { actorFrames, drawActor } = await import('/src/d4/actor-sprites.js');
  const { effectsAt, lamps } = await import('/src/d4/effects.js');
  const { SYMBOLS } = await import('/src/art/symbols.js');
  const { unpackBytes } = await import('/src/art/codec.js');
  const { ROLE, RGB } = await import('/src/palette-d4.js');
  const doc = __pf.doc, event = doc.e21;
  const { w: W, h: H } = L;
  const fps = 60;
  const context = document.getElementById('c').getContext('2d');
  const little = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const packed = RGB.map(([r, g, b]) => (little ? (255 << 24) | (b << 16) | (g << 8) | r :
    (r << 24) | (g << 16) | (b << 8) | 255) >>> 0);
  const linear = (v) => v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4;
  const reds = new Set([ROLE.alarmRed, ROLE.sweepRed, ROLE.ngDark, ...RGB.flatMap(([r, g, b], i) =>
    r > 0 && linear(r) >= 0.8 * (linear(r) + linear(g) + linear(b)) ? [i] : [])]);
  const mask = getMask();
  const failures = { walk: null, camera: null, bubbles: null };
  const fail = (id, message, t) => { failures[id] ??= message + '，t=' + t.toFixed(3); };
  const stations = event.phases;
  const bubbleArt = Object.fromEntries(Object.entries(SYMBOLS).map(([key, data]) => [key, unpackBytes(data, 256)]));
  const inside = (x, y, box) => x >= box.x0 && x < box.x1 && y >= box.y0 && y < box.y1;
  const lampBoxes = [...Object.values(lamps), L.roofLamp].map(({ x, y, w, h }) =>
    ({ x0: x, x1: x + w, y0: y, y1: y + h }));
  const panel = { x0: SPEED_PANEL.x, x1: SPEED_PANEL.x + 26, y0: SPEED_PANEL.y, y1: SPEED_PANEL.y + 17 };
  const polyContains = (x, y, points) => points.reduce((inside, [ax, ay], i) => {
    const [bx, by] = points[(i + 1) % points.length];
    return (ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay) ? !inside : inside;
  }, false);
  const protectedPixel = (x, y) => {
    const { cx, cy, rx, ry } = L.turntable;
    const zone = mask[y * W + x];
    return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 ||
      (zone >= 2 && zone <= 6) || L.cameras.some(({ cone }) => polyContains(x + 0.5, y + 0.5, cone)) ||
      [panel, ...lampBoxes, ...Object.values(L.neon), ...L.screens.map(({ glass }) => glass),
        L.b2Screen.glass, ...L.racks].some((box) => inside(x, y, box));
  };
  const project = (camera, view, x, y) => {
    if (x < view.x || x >= view.x + view.w || y < view.y || y >= view.y + view.h) return -1;
    const row = view.top + (y - view.y) * camera.scale;
    if (camera.views.length === 2 && row === camera.views[1].top) return -1;
    return row * W + (x - view.x) * camera.scale;
  };
  const bubbleSpec = {
    suspect: ['robot', 'bystander', 'ai,q'], look: ['eng', 'routine', 'look,gear'],
    fix1: ['eng', 'logged', 'fix'], fix4: ['eng', 'logged', 'fix,gear'],
    discover: ['eng', 'logged', 'ex,gear,ok'], recover1: ['eng', 'logged', 'ex,gear,ok'],
    recover2: ['eng', 'logged', 'ex,gear,ok'],
  };
  function bubblePixels(bubble) {
    const { x, y, tail, basis, placement, symbols } = bubble;
    const pixels = new Map();
    const plot = (px, py, c) => pixels.set(py * W + px, c);
    const width = 18 * symbols.length + 4;
    for (let row = 0; row < 22; row++) for (let col = 0; col < width; col++) {
      const horizontal = Math.min(col, width - 1 - col), vertical = Math.min(row, 21 - row);
      if (horizontal + vertical < 2) continue;
      const border = horizontal === 0 || vertical === 0 || horizontal + vertical === 2;
      const dashed = basis === 'bystander' && (vertical === 0 ? col : row) % 4 >= 2;
      plot(x + col, y + row, border && !dashed ? ROLE.ink : ROLE.bubble);
    }
    if (tail) for (let depth = 0; depth < 4; depth++) for (let col = 0; col < 4 - depth; col++) {
      const color = col === 0 || col === 3 - depth ? ROLE.ink : ROLE.bubble;
      if (placement === 'above') {
        const dir = tail.x - x < width / 2 ? 1 : -1;
        plot(tail.x + dir * col, tail.y - 3 + depth, color);
      } else {
        const dir = placement === 'left' ? 1 : -1;
        plot(tail.x - dir * (3 - depth), tail.y + col - Math.floor((3 - depth) / 2), color);
      }
    }
    for (const [slot, key] of symbols.entries()) for (const [p, color] of bubbleArt[key].entries()) {
      if (color !== 255) plot(x + 3 + slot * 18 + p % 16, y + 3 + Math.floor(p / 16), color);
    }
    return pixels;
  }
  const boxShown = (view, box) => view.x <= box.x0 && view.y <= box.y0 &&
    view.x + view.w >= box.x1 && view.y + view.h >= box.y1;
  const fitsEquipment = (view) => [panel, L.feeder, L.chute, BOWL.body,
    ...CHUTE.map(([x, y]) => ({ x0: x - 6, x1: x + 6, y0: y - 4, y1: y + 4 }))].every((b) => boxShown(view, b));
  let maxSpeed = 0, turns = 0, anchored = 0, frames = 0, visible = 0, expectedVisible = 0;
  let floorViews = 0, cuts = 0, previousShot, redPixels = 0, priorEngineer, maxChanges = 0, minGap = Infinity;
  const headRuns = [], spans = [];
  let lastBubble = null;
  const walkChanges = [];
  const before = Math.round((event.start - 1) * fps), after = Math.round((event.end + 1) * fps);
  for (let i = before; i <= after; i++) {
    const time = i / fps;
    __pf.renderAt(time);
    const { worldIndices: world } = __pf.frame();
    const { data } = context.getImageData(0, 0, W, H);
    const output = new Uint32Array(data.buffer);
    const beat = stations.find(({ from, to }) => time >= from - 1e-8 && time < to - 1e-8);
    const id = beat?.id;
    const shot = id === 'suspect' ? 'stack' : id === 'verdict' ? 'verdict' :
      id && !['incident', 'return'].includes(id) ? 'floor' : 'full';
    const camera = event.cameras[shot];
    const scale = { full: 1, stack: 2, floor: 2, verdict: 3 }[shot];
    if (camera.scale !== scale || camera.views.length !== (shot === 'stack' ? 2 : 1)) fail('camera', '倍率或鏡頭類型錯誤', time);
    if (previousShot && previousShot !== shot) cuts++;
    previousShot = shot;

    const bubble = effectsAt(time, doc).bubble;
    const allowed = new Set();
    const expectedBubble = bubbleSpec[id];
    if (bubble) {
      if (!expectedBubble || [bubble.actor, bubble.basis, bubble.symbols.join()].some((v, j) => v !== expectedBubble[j]) ||
          Boolean(bubble.tail) !== (bubble.actor === 'eng')) fail('bubbles', '泡泡的對象、符號、依據或尾巴有誤', time);
      for (const [p, color] of bubblePixels(bubble)) {
        allowed.add(p);
        const q = project(camera, camera.views[bubble.actor === 'robot' && shot === 'stack' ? 1 : 0], p % W, Math.floor(p / W));
        if (q < 0 || output[q] !== packed[color]) fail('bubbles', '泡泡像素或邊界不符', time);
      }
    }
    const key = bubble ? [bubble.actor, bubble.symbols.join()].join(':') : null;
    if (key !== lastBubble?.key) {
      if (lastBubble) lastBubble.to = i;
      lastBubble = key ? { key, from: i, to: i + 1 } : null;
      if (lastBubble) spans.push(lastBubble);
    }
    if (lastBubble) lastBubble.to = i + 1;
    // 也掃取景之外的合成圖，避免被鏡頭藏起的配角泡泡漏過檢查。
    for (let p = world.indexOf(ROLE.bubble); p >= 0; p = world.indexOf(ROLE.bubble, p + 1)) {
      if (!allowed.has(p) && !lampBoxes.some((box) => inside(p % W, Math.floor(p / W), box))) {
        fail('bubbles', '泡泡外出現泡泡白', time);
      }
    }

    for (const view of camera.views) for (let row = 0; row < view.h; row++) {
      let src = (view.y + row) * W + view.x;
      const dst = (view.top + row * scale) * W;
      for (let col = 0; col < view.w; col++, src++) {
        const color = world[src], pixel = packed[color];
        if (shot === 'verdict' && reds.has(color)) redPixels += scale * scale;
        const x = col * scale;
        for (let oy = 0; oy < scale; oy++) {
          const offset = dst + oy * W + x;
          const target = shot === 'stack' && view.top + row * scale + oy === camera.views[1].top ?
            packed[ROLE.ink] : pixel;
          for (let ox = 0; ox < scale; ox++) {
            if (output[offset + ox] !== target) fail('camera', '取景映射、最近鄰區塊或硬切不符', time);
          }
        }
      }
    }
    if (shot === 'floor') {
      floorViews++;
      if (!fitsEquipment(camera.views[0])) fail('camera', '一樓取景框漏掉速度表、送料盤或斜槽', time);
    }

    const cast = actorsAt(time, doc);
    const engineer = cast.find(({ id }) => id === 'eng');
    const sprite = actorFrames.eng[engineer.floor][engineer.frame];
    let seen = 0, total = 0;
    drawActor((x, y, color) => {
      total++;
      if (beat && engineer.mode !== 'walk' && protectedPixel(x, y)) fail('walk', '站立圖格蓋住保護像素', time);
      const p = project(camera, camera.views[0], x, y);
      if (p >= 0 && output[p] === packed[color]) seen++;
    }, engineer, sprite);
    if (shot !== 'verdict') {
      expectedVisible++;
      if (seen !== total) fail('camera', '工程師入鏡像素不足', time);
      else visible++;
    } else if (seen) fail('camera', '判決鏡出現工程師', time);
    if (beat && engineer.frame === doc.actors.definitions.eng.routines.tablet.frames[0]) fail('walk', '事件中出現平板動作', time);
    if (beat && engineer.mode !== 'walk') anchored++;
    if (priorEngineer) {
      const dx = engineer.position - priorEngineer.position;
      const speed = Math.abs(dx) * fps;
      const active = !!beat || time === event.end;
      if (active) {
        maxSpeed = Math.max(speed, maxSpeed);
        if (speed > 64 + 1e-7) fail('walk', '單格位移超過步速上限', time);
        if (Math.abs(dx) > 1e-8) {
          if (engineer.facing !== (dx > 0 ? 'right' : 'left')) fail('walk', '朝向與步行方向相反', time);
        }
        if (engineer.facing !== priorEngineer.facing) turns++;
      }
      if (engineer.frame !== priorEngineer.frame) {
        walkChanges.push(i);
        while (i - walkChanges[0] >= fps) walkChanges.shift();
        maxChanges = Math.max(maxChanges, walkChanges.length);
        const gap = i - (walkChanges.at(-2) ?? -Infinity);
        minGap = Math.min(minGap, gap);
        if (gap < 8 || walkChanges.length > 4) fail('walk', '步行換格超過頻率或間隔門檻', time);
      }
    }
    priorEngineer = engineer;

    const robot = cast.find(({ id }) => id === 'robot');
    const discovered = stations.find(({ id }) => id === 'discover').from;
    if (time < discovered && Object.hasOwn(event.processing.robotPoses, robot.pose)) {
      fail('camera', '判決頭姿早於發現', time);
    }
    if (shot === 'verdict') {
      const view = camera.views[0];
      const lamp = lampBoxes[3];
      if (redPixels || (view.x < lamp.x1 && view.x + view.w > lamp.x0 &&
          view.y < lamp.y1 && view.y + view.h > lamp.y0)) fail('camera', '判決鏡含紅色像素或警示燈', time);
      const { pose, frame } = robot;
      const poses = event.processing.robotPoses;
      if (frame !== poses[pose]) fail('camera', '判決頭姿有誤', time);
      if (headRuns.at(-1)?.pose !== pose) headRuns.push({ pose, start: i, length: 0 });
      headRuns.at(-1).length++;
      const patch = event.processing.antenna;
      const [ax, ay] = patch.anchors[pose] ?? [];
      drawActor((x, y, color) => {
        const top = robot.y - actorFrames.robot.B3[frame].h;
        const sx = x - robot.x, sy = y - top;
        if (sx >= ax && sx < ax + patch.source.w && sy >= ay && sy < ay + patch.source.h) return;
        const p = project(camera, view, x, y);
        if (p < 0 || output[p] !== packed[color]) fail('camera', '判決頭姿與機器人圖格不符', time);
      }, robot, actorFrames.robot.B3[frame]);
    }
    frames++;
    if (frames % 300 === 0) console.info('verify-frame-progress', frames);
  }
  const expectedOrder = ['robot:ai,q', 'eng:look,gear', 'eng:fix', 'eng:fix,gear', 'eng:ex,gear,ok'];
  if (spans.length !== expectedOrder.length || spans.some((s, i) => s.key !== expectedOrder[i] || s.to - s.from < fps)) {
    fail('bubbles', '泡泡缺漏、順序錯誤或未滿一秒', event.start);
  }
  const phase = (id) => stations.find((beat) => beat.id === id);
  if (spans.length === 5) {
    for (let i = 2; i < spans.length; i++) {
      if (spans[i].from - spans[i - 1].to < fps / 2) fail('bubbles', '工程師相鄰泡泡間隔小於半秒', spans[i].from / fps);
    }
    if (phase('fix1').from - spans[1].to / fps < 0.5 - 1e-8) fail('bubbles', '查看泡泡太接近修理拍', spans[1].to / fps);
    if (spans[4].from !== Math.round(phase('discover').from * fps) ||
        spans[4].to !== Math.round(phase('verdict').from * fps) ||
        event.recover - spans[4].from / fps < 0.5) fail('bubbles', '發現泡泡與回升、判決拍不同步', phase('discover').from);
  }
  if (cuts !== 4 || headRuns.map(({ pose }) => pose).join() !== 'headLeft,headRight,lookUp' ||
      headRuns.some(({ length }) => length < 9)) fail('camera', '鏡頭切換次數或判決頭姿順序不符', phase('verdict').from);
  return { failures, frames, anchored, maxSpeed, maxChanges, minGap, turns, spans,
    visible, expectedVisible, floorViews, cuts, redPixels, headRuns };
}
