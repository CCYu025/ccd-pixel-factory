import assert from 'node:assert/strict';
import { actorsAt } from '../../src/d4/actors.js';
import { createCompositor } from '../../src/d4/compose.js';
import { createDeliveryTiming } from '../../src/d4/delivery.js';
import { eventDoc, eventSegments } from '../../src/d4/e21.js';
import { lamps } from '../../src/d4/effects.js';
import { patrolAt } from '../../src/d4/patrol.js';
import { routineEvents } from '../../src/d4/routines.js';
import { createD4World } from '../../src/d4/state.js';
import { actorFrames, drawActor, drawRobotAntenna } from '../../src/d4/actor-sprites.js';
import { CHUTE, L } from '../../src/d4/layout.js';
import { getIndices, W } from '../../src/art/bg-plate.js';
import { getMask, ZONES } from '../../src/art/bg-light.js';
import { PALETTE, ROLE, RGB, STEEL } from '../../src/palette-d4.js';
import { scanRoutines } from './d4-routine-checks.mjs';

import { installD4 } from './d4-page.mjs';
import { inspectEventPicture } from './d4-e21-picture.mjs';

const linear = (v) => v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4;
const luminance = RGB.map(([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b));

export async function checkE21({ guard, add, selected, json, numbers, withPage, SEG_INV, flash }) {
  const base = json('data/d4-world.json');
  const script = json('data/d4-e21.json');
  const setup = () => {
    const doc = eventDoc(base, script);
    const world = createD4World({ doc, numbers });
    return { doc, world, event: doc.e21 };
  };
  const pictures = ['walk', 'bubbles', 'camera'];
  const pictureResult = pictures.some((id) => selected('D4-e21-' + id)) ?
    withPage('?d4&static&t=0', { width: 960, height: 600 }, (pg) =>
      flash.scanWithDeadline(pg, 'E21 逐格取景與人物量測', 120000, '(' + inspectEventPicture.toString() + ')()'))
      .then((value) => ({ value }), (error) => ({ error })) : null;
  await guard('D4-e21-formal-states', () => {
    const segments = eventSegments(base, script);
    assert.ok(segments.every(({ state }) => ['run', 'slow'].includes(state)), '正式時間軸出現 run／slow 以外的狀態');
    add('D4-e21-formal-states', true, '正式時間軸 ' + segments.length + ' 段僅有 run 及 slow');
  });

  await guard('D4-e21-timeline', () => {
    const { doc, world, event } = setup();
    assert.equal(world.info.cycle, script.duration + 180);
    const timing = createDeliveryTiming(doc, world.timeline);
    assert.equal(event.start - event.spawnSlow, 7);
    assert.equal(event.recover - event.spawnRun, 7);
    assert.equal(event.spawnRun, event.phases.find(({ id }) => id === 'fix4').from);
    for (let j = 0; j < Math.round(event.cycle / timing.spawnEvery); j++) {
      const generated = j * timing.spawnEvery;
      const slow = generated >= event.spawnSlow && generated < event.spawnRun;
      const rank = (((j * 0.6180339887498949) % 1) + 1) % 1;
      assert.equal(timing.exists(j), rank < doc.states[slow ? 'slow' : 'run'].density,
        '零件生成未依拍照時間前導 7 秒 t=' + generated);
    }
    assert.equal(event.start, 8);
    const reference = json('data/event-scripts.json');
    const find = (value) => {
      if (!value || typeof value !== 'object') return;
      if (value.eventId === 'E21' && value.beats) return value.beats;
      for (const child of Object.values(value)) {
        const match = find(child);
        if (match) return match;
      }
    };
    const v1 = find(reference);
    assert.ok(v1, '找不到 V1 劇本');
    const keys = (beats) => beats.map(({ id, source }) => [id, source]);
    assert.deepEqual(keys(event.phases), keys(v1));
    const discover = event.phases.find(({ id }) => id === 'discover');
    assert.ok(event.recover - discover.from >= 0.5);
    for (let round = 0; round < 2; round++) {
      const transitions = [];
      let previous = 'run';
      for (let i = 0; i < event.cycle * 60; i++) {
        const phase = i / 60, t = round * event.cycle + phase;
        const state = world.at(t);
        assert.equal(state.state, phase >= event.start && phase < event.recover ? 'slow' : 'run');
        if (state.state !== previous) transitions.push(phase);
        previous = state.state;
        if (phase >= 8 && phase < event.end) {
          assert.equal(state.patrolTime, round * 180 + 8);
          const actor = patrolAt(t, doc);
          assert.equal(actor.floor, '1F');
          assert.equal(actor.mode, 'dwell');
        }
      }
      assert.deepEqual(transitions, [event.start, event.recover]);
      const resume = round * event.cycle + event.end;
      for (const elapsed of [0, 1 / 60, 0.5, 5]) {
        const { phase, ...after } = patrolAt(resume + elapsed, doc);
        const { phase: expectedPhase, ...expected } = patrolAt(8 + elapsed, base);
        assert.ok(Math.abs(phase - expectedPhase) < 1e-8);
        assert.deepEqual(after, expected);
      }
    }
    add('D4-e21-timeline', true, '週期 ' + event.cycle + ' 秒，12 拍出處符合 V1，兩圈各切入與切出一次，生成在 ' + event.spawnSlow + '／' + event.spawnRun + ' 秒切換，拍照在 ' + event.start + '／' + event.recover + ' 秒切換，巡視原地接續');
  });

  await guard('D4-e21-sr', async () => {
    const result = await withPage('?d4&static&t=0', { width: 960, height: 600 }, (pg) => pg.eval(`(() => {
      const live = document.getElementById('live');
      if (live.getAttribute('aria-live') !== 'polite') throw new Error('播報區必須是 polite');
      let delivered = 0;
      const observer = new MutationObserver((records) => { delivered += records.length; });
      observer.observe(live, { childList: true, subtree: true, characterData: true });
      const consume = () => {
        const count = delivered + observer.takeRecords().length;
        delivered = 0;
        return count;
      };
      const { cycle, phases, end } = __pf.doc.e21;
      const seen = [];
      for (const offset of [0, cycle]) {
        for (const { from, to, sr } of phases) {
          const time = offset + from + 0.1;
          __pf.seek(time);
          if (live.textContent !== sr || consume() !== 1) {
            throw new Error('當拍播報不符或重複 t=' + time);
          }
          seen.push(live.textContent);
          __pf.seek(time);
          __pf.seek(offset + to - 0.01);
          if (consume()) throw new Error('同一句重送 t=' + time);
        }
        __pf.seek(offset + end + 0.1);
        if (live.textContent !== '' || consume() !== 1) throw new Error('播報區未在離開事件時清空');
      }
      observer.disconnect();
      if (new Set(phases.map(({ sr }) => sr)).size !== phases.length) throw new Error('相鄰拍共用播報文字');
      return seen.length;
    })()`));
    add('D4-e21-sr', true, '兩圈共 ' + result + ' 句，逐拍一次、順序正確，重送 0 次');
  });

  await guard('D4-e21-demo-effects', async () => {
    const frames = await withPage('?d4&states=demo&static&t=0', { width: 960, height: 600 }, (pg) => pg.eval(`(() => {
      const colors = ${JSON.stringify([ROLE.alarmRed, ROLE.sweepRed, ROLE.bubble])};
      const steel = new Set(${JSON.stringify(STEEL.map((hex) => PALETTE.indexOf(hex)))});
      const { x, y } = ${JSON.stringify(script.jig)};
      const jig = [[0, -1, 1, 5], [0, 0, 0, 6], [0, 1, 0, 6]].flatMap(([, dy, left, right]) =>
        Array.from({ length: right - left }, (_, i) => (y + dy) * 960 + x + left + i));
      const frames = __pf.doc.cycle * 60;
      for (let i = 0; i < frames; i++) {
        const t = i / 60;
        const { indices } = __pf.comp.render(t);
        if (colors.some((color) => indices.includes(color))) throw new Error('示範畫面出現紅燈、旋轉掃光或泡泡，t=' + t);
        if (jig.every((p) => steel.has(indices[p]))) throw new Error('示範畫面出現治具，t=' + t);
      }
      if (__pf.doc.effects.script.some(({ kind }) => ['beacon', 'roof', 'bubble'].includes(kind))) {
        throw new Error('示範時間軸含警示燈或泡泡');
      }
      return frames;
    })()`));
    add('D4-e21-demo-effects', true, '示範全循環 ' + frames + ' 格無紅燈、旋轉掃光、泡泡或治具');
  });

  await guard('D4-e21-beacon', async () => {
    const { event } = setup();
    const result = await withPage('?d4&static&t=0', { width: 960, height: 600 }, (pg) => pg.eval(`(() => {
      const renderAt = __pf.renderWorldAt;
      const context = document.getElementById('c').getContext('2d');
      const rects = ${JSON.stringify([...Object.values(lamps), L.roofLamp])};
      const rgb = ${JSON.stringify(RGB)};
      const alarm = rgb[${ROLE.alarmRed}].join();
      const glints = [[4,1],[6,1],[7,2],[6,3],[4,4],[2,3],[1,2],[2,1]];
      const dark = rgb[${ROLE.ngDark}].join();
      const pixel = (pixels, i) => pixels.slice(i * 4, i * 4 + 3).join();
      let on = 0;
      let unlitNeon;
      for (const t of [...Array.from({length: ${event.cycle} * 8 + 1}, (_, i) => i / 8), ${event.start} - 1/60, ${event.recover} - 1/60]) {
        renderAt(t);
        const active = t >= ${event.start} && t < ${event.recover};
        const neon = context.getImageData(475, 100, 1, 1).data.slice(0, 3).join();
        if (t === 0) unlitNeon = neon;
        if ((neon !== unlitNeon) !== active) throw new Error('一樓霓虹與警燈時段不符 t=' + t);
        rects.forEach(({ x, y, w, h }, index) => {
          const px = context.getImageData(x, y, w, h).data;
          if (index === 4) {
            for (let p = 0; p < w * h; p++) if (pixel(px, p) === alarm) throw new Error('屋頂燈亮起');
            return;
          }
          const expected = active && index === 0;
          for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
            if ((dy === 0 && (dx < 2 || dx > 6)) || (dy === 1 && (dx === 0 || dx === 8))) continue;
            const c = pixel(px, dy * w + dx);
            const [gx, gy] = glints[Math.floor((t - ${event.start}) * 8 + 1e-8) % 8] ?? [];
            const wanted = dy >= 5 ? rgb[64].join() : !expected ? rgb[65].join() :
              (dy === 2 || dy === 3) && dx === 4 ? rgb[${ROLE.bubble}].join() :
              dx === gx && dy === gy ? dark : alarm;
            if (c !== wanted) throw new Error('燈罩或旋轉格不符 t=' + t + ' 燈=' + index);
          }
          if (expected) on++;
        });
      }
      return on;
    })()`));
    add('D4-e21-beacon', true, '取景前合成圖 ' + (event.cycle * 8 + 3) + ' 個時間點，僅一樓紅燈亮 ' + result + ' 個取樣點，逐像素核對 8 格旋轉、其他燈熄滅及一樓霓虹 dim');
  });

  await guard('D4-e21-robot-feed', () => {
    const { doc, world, event } = setup();
    const timing = createDeliveryTiming(doc, world.timeline);
    const background = getIndices();
    let alongPipe = 0, pathSamples = 0;
    for (let i = 1; i < event.imagePath.length; i++) {
      const [x, y] = event.imagePath[i - 1], [nextX, nextY] = event.imagePath[i];
      const length = Math.ceil(Math.hypot(nextX - x, nextY - y));
      for (let step = 0; step < length; step++) {
        const px = Math.round(x + (nextX - x) * step / length);
        const py = Math.round(y + (nextY - y) * step / length);
        let visible = false;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const [r, g, b] = RGB[background[(py + dy) * W + px + dx]] ?? [0, 0, 0];
          visible ||= Math.max(g, b) >= 115 && Math.max(g, b) - r >= 40;
        }
        if (visible) alongPipe++;
        pathSamples++;
      }
    }
    assert.ok(pathSamples && alongPipe / pathSamples >= 0.9, 'B1 到 B3 的影像路徑偏離背景管線');
    const delay = timing.T_DATA + timing.imageTravel;
    assert.ok(delay <= 3, '拍照到 B3 超過 3 秒：' + delay);
    const start = event.start + delay;
    const end = event.recover + delay;
    const arrivals = timing.imageArrivals(0, event.cycle).filter(({ from, to }) => from >= 0 && to < event.cycle);
    const scans = routineEvents(doc, event.cycle).filter(({ action }) => action === 'processing');
    const compositor = createCompositor({ doc, world });
    assert.equal(scans.length, arrivals.length);
    const lag = Math.max(...scans.map(({ start, end }, i) => {
      assert.ok(end - start >= 0.59 && end - start <= 0.61);
      const lag = start - arrivals[i].to;
      assert.ok(lag >= 0 && lag <= 0.1);
      let visible = false;
      for (let frame = Math.ceil(arrivals[i].to * 60); frame / 60 <= arrivals[i].to + 0.1; frame++) {
        const t = frame / 60;
        const actor = actorsAt(t, doc).find(({ id }) => id === 'robot');
        const { indices } = compositor.render(t);
        let matches = true;
        drawRobotAntenna((x, y, c) => { matches &&= indices[y * W + x] === c; }, actor, event.processing.antenna);
        if (matches) { visible = true; break; }
      }
      assert.ok(visible, '到達後 0.1 秒內未顯示處理姿勢 t=' + arrivals[i].to);
      return lag;
    }));
    const measured = routineEvents(doc, 2 * event.cycle, event.cycle)
      .filter(({ action, start }) => action === 'processing' && start >= event.cycle);
    const slow = measured.filter((scan) => scan.start >= event.cycle + start && scan.start < event.cycle + end).length;
    const run = measured.length - slow;
    const slowSpan = end - start;
    const runSpan = event.cycle - slowSpan;
    const ratio = (slow / slowSpan) / (run / runSpan);
    assert.ok(ratio <= 0.5, 'slow/run 處理率比值 ' + ratio);
    const frequencies = scanRoutines(doc).frequency();
    let previous, min = Infinity, swaps = 0;
    const changes = [];
    for (let i = 0; i <= event.cycle * 60; i++) {
      const { frame, antenna, pose } = actorsAt(i / 60, doc).find(({ id }) => id === 'robot');
      const head = event.processing.robotPoses[pose] ?? doc.actors.definitions.robot.idle.frames[0];
      assert.equal(frame, head, '天線處理改動頭部姿勢 t=' + i / 60);
      if (frame !== previous?.frame || antenna !== previous.antenna) {
        if (previous) { min = Math.min(min, i - previous.i); swaps++; }
        changes.push(i);
        previous = { frame, antenna, i };
      }
    }
    assert.ok(changes.every((i, j) => j < 4 || i - changes[j - 4] >= 60), '機器人頭部及天線一秒內換格超過四次');
    assert.ok(min >= 9, '機器人姿勢少於 0.15 秒');
    let peak = 0;
    const robot = doc.actors.definitions.robot;
    const poses = { stand: robot.idle.frames[0], ...event.processing.robotPoses };
    for (const [pose, frame] of Object.entries(poses)) {
      const actor = { ...robot, pose, frame };
      const base = new Map(), delta = new Map();
      drawActor((x, y, c) => base.set(y * W + x, c), actor, actorFrames.robot.B3[frame]);
      drawRobotAntenna((x, y, c) => {
        const p = y * W + x;
        assert.ok(base.has(p), '天線疊加超出圖格');
        delta.set(p, luminance[c] - luminance[base.get(p)]);
      }, actor, event.processing.antenna);
      const scale = event.cameras.verdict.scale;
      const top = Math.min(...delta.keys());
      const left = Math.min(...Array.from(delta.keys(), (p) => p % W));
      for (let y = Math.floor(top / W) * scale - 9; y < (Math.floor(top / W) + 4) * scale; y++)
        for (let x = left * scale - 9; x < (left + 6) * scale; x++) {
          let sum = 0;
          for (let dy = 0; dy < 10; dy++) for (let dx = 0; dx < 10; dx++) {
            sum += delta.get(Math.floor((y + dy) / scale) * W + Math.floor((x + dx) / scale)) ?? 0;
          }
          peak = Math.max(peak, Math.abs(sum / 100));
        }
    }
    assert.ok(peak < 0.1, '天線在判決鏡的亮滅差 ' + peak);
    add('D4-e21-robot-feed', true, 'slow ' + slow + ' 次／' + slowSpan + ' 秒、run ' + run + ' 次／' + runSpan + ' 秒，比值 ' + ratio.toFixed(3) + '，B3 slow 窗口 ' + start.toFixed(3) + '–' + end.toFixed(3) + ' 秒，傳輸 ' + delay.toFixed(3) + ' 秒，處理最大延遲 ' + lag.toFixed(3) + ' 秒，' + swaps + ' 次換格、最短 ' + min + ' 格，亮度差 ' + peak.toFixed(5) + '，管線取樣 ' + alongPipe + '/' + pathSamples + '，' + frequencies);
  });

  await guard('D4-e21-inspector', () => {
    const { doc, world, event } = setup();
    const timing = createDeliveryTiming(doc, world.timeline);
    const photos = timing.arrivals(0, event.cycle).filter(({ tA }) => tA >= 0 && tA < event.cycle);
    const compositor = createCompositor({ doc, world });
    const visits = routineEvents(doc, event.cycle).filter(({ action }) => action === 'lookUp');
    assert.ok(visits.length > 0);
    let previous = -Infinity;
    let peak = 0;
    for (const { start, end } of visits) {
      const photo = photos.find(({ tA }) => Math.abs(tA - start) <= 0.1);
      assert.ok(photo, '抬頭未對準 B1 照片送達，t=' + start);
      assert.ok(start - previous >= 5 - 1e-8 && end - start >= 1.2 - 1e-8 && end - start <= 1.2 + 1e-8);
      assert.ok(!photos.some(({ tA }) => tA >= previous + 8 && tA < start), '抬頭錯過 B1 照片');
      const frame = Math.ceil(start * 60) / 60;
      const earlier = compositor.render(photo.tA - 1/60).info.cells;
      const after = compositor.render(frame).info.cells;
      assert.ok(!earlier.includes(photo.j) && after.includes(photo.j), '抬頭時 B1 未換新圖');
      assert.equal(actorsAt(frame, doc).find(({ id }) => id === 'insp').frame,
        doc.actors.definitions.insp.routines.lookUp.frames[0]);
      peak = Math.max(peak, Math.abs(photo.tA - start));
      previous = start;
    }
    add('D4-e21-inspector', true, '正式首圈 ' + visits.length + ' 次抬頭均在 B1 換新圖時出現，最大時差 ' + peak.toFixed(3) + ' 秒');
  });

  await guard('D4-e21-canvas-timing', async () => {
    const { doc, world, event } = setup();
    const beat = (id) => event.phases.find((phase) => phase.id === id);
    const timing = createDeliveryTiming(doc, world.timeline);
    const verdictBeat = beat('verdict');
    const arrivals = timing.imageArrivals(0, verdictBeat.to).filter(({ photo }) => photo >= event.recover);
    assert.ok(arrivals[0]?.to <= verdictBeat.from, '判決拍在回升後的影像抵達 B3 前開始');
    const scans = routineEvents(doc, verdictBeat.to).filter(({ action }) => action === 'processing');
    const windows = [beat('suspect'), verdictBeat];
    const predicted = windows.map(({ from, to }) => {
      const active = scans.filter((scan) => scan.start < to && scan.end > from);
      const busy = active.reduce((sum, scan) => sum + Math.min(to, scan.end) - Math.max(from, scan.start), 0);
      return { count: active.length, ratio: busy / (to - from) };
    });

    const { from, to } = arrivals[0];
    const path = event.imagePath;
    const lengths = path.slice(1).map(([x, y], i) => Math.hypot(x - path[i][0], y - path[i][1]));
    const middleFrame = Math.round((from + timing.imageTravel / 2) * 60);
    let distance = (middleFrame / 60 - from) * event.imageTravelSpeed;
    const segment = lengths.findIndex((length) => {
      if (distance <= length) return true;
      distance -= length;
      return false;
    });
    const midpoint = path[segment].map((value, axis) =>
      value + (path[segment + 1][axis] - value) * distance / lengths[segment]);
    // 前一格最多差一格的位移，另留整數像素取整的距離。
    const endpointTolerance = event.imageTravelSpeed / 60 + Math.SQRT1_2;
    const arrivalFrame = Math.ceil(to * 60);
    const robot = doc.actors.definitions.robot;
    const templates = (frames) => frames.map((index) => {
      const sprite = actorFrames.robot.B3[index];
      const pixels = [];
      drawActor((x, y, index) => pixels.push([y * W + x, ...RGB[index]]), robot, sprite);
      return pixels;
    });
    const idle = templates(robot.idle.frames);
    const atlas = actorFrames.robot.B3.map(({ indices, w, h }) => ({ w, h, pixels: [...indices] }));
    const runBand = doc.speedPanel.run.map((key) => numbers[key].value);
    const result = await withPage('?d4&static&t=0', { width: 960, height: 600 }, async (pg) => {
      await pg.eval(`(${installD4.toString()})(${JSON.stringify(SEG_INV)})`);
      return pg.eval(`(() => {
        const g = document.getElementById('c').getContext('2d');
        const robot = ${JSON.stringify(robot)}, atlas = ${JSON.stringify(atlas)};
        const event = __pf.doc.e21;
        const { antenna, head, robotPoses } = event.processing;
        const idle = ${JSON.stringify(idle)};
        const viewAt = (x, y, w, h) => {
          const camera = event.cameras[__pf.frame().info.beat?.camera ?? 'full'];
          const view = camera.views.find((v) => x >= v.x && y >= v.y &&
            x + w <= v.x + v.w && y + h <= v.y + v.h);
          if (!view) return null;
          const scale = camera.scale;
          const rgba = g.getImageData((x - view.x) * scale, (y - view.y) * scale + view.top,
            w * scale, h * scale).data;
          return (px, py) => __dv.col(rgba, ((py - y) * w * scale + px - x) * scale * 4);
        };
        const sample = ({ from, to }) => {
          let current = 0, longest = 0, edges = 0, busy = 0, frames = 0, idleFrames = 0;
          for (let i = Math.ceil(from * 60); i < to * 60; i++) {
            const time = i / 60;
            __pf.renderAt(time);
            const pose = __pf.frame().info.beat?.id === 'verdict' ?
              head.findLast(({ at }) => from + at <= time)?.pose : null;
            const index = robotPoses[pose] ?? robot.idle.frames[0];
            const frame = atlas[index];
            const [ax, ay] = antenna.anchors[pose] ?? antenna.anchors[index];
            const top = robot.y - frame.h;
            const read = viewAt(robot.x, top, frame.w, frame.h);
            if (!read) throw new Error('量測區間機器人超出鏡頭 t=' + time);
            const source = atlas[antenna.frame];
            const { x, y, w, h } = antenna.source;
            let on = true, off = true;
            for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
              const color = read(robot.x + ax + dx, top + ay + dy);
              on &&= color === __dv.PAL[source.pixels[(y + dy) * source.w + x + dx]];
              off &&= color === __dv.PAL[frame.pixels[(ay + dy) * frame.w + ax + dx]];
            }
            if (on === off) throw new Error('天線亮滅或錨點無法從畫布辨識 t=' + time);
            const active = on;
            if (active && !current) edges++;
            current = active ? current + 1 : 0;
            busy += Number(active);
            frames++;
            const resting = !active && idle.some((pixels) => pixels.every(([p, r, g, b]) =>
              read(p % 960, Math.floor(p / 960)) === ((r << 16) | (g << 8) | b)));
            idleFrames = resting ? idleFrames + 1 : 0;
            longest = Math.max(longest, idleFrames);
          }
          return { count: edges, ratio: busy / frames, frames, idle: longest / 60 };
        };
        const [inspect, verdict] = ${JSON.stringify(windows)}.map(sample);
        const [lo, hi] = ${JSON.stringify(runBand)};
        const inRun = ({ s, bad }) => !bad && s.length === 3 && Number(s) >= lo && Number(s) <= hi;
        const decodeSpeed = () => {
          const { x, y } = __dv.SP;
          const read = viewAt(x, y, 26, 17);
          if (!read) {
            __pf.renderWorldAt(__pf.frame().info.t);
            return __dv.decode();
          }
          const indices = Uint8Array.from({ length: 26 * 17 }, (_, i) =>
            __dv.PAL.indexOf(read(x + i % 26, y + Math.floor(i / 26))));
          return __dv.decode(indices, true);
        };
        const nextIncident = ${event.cycle + event.start} * 60;
        let runSamples = 0, runMin = Infinity, runMax = -Infinity;
        for (let i = 0; i < nextIncident; i++) {
          if (i >= ${event.start} * 60 && i < ${event.recover} * 60) continue;
          if (i >= (${event.recover} + 1) * 60 && i < nextIncident - 60 && i % 60 !== 0) continue;
          __pf.renderAt(i / 60);
          const reading = decodeSpeed();
          if (!inRun(reading)) throw new Error('運轉段速度表越界，t=' + i / 60 + '，讀值 ' + reading.s);
          runSamples++;
          runMin = Math.min(runMin, Number(reading.s));
          runMax = Math.max(runMax, Number(reading.s));
        }
        const dotDistance = (frame, [x, y], radius) => {
          __pf.renderWorldAt(frame / 60);
          const left = Math.floor(x) - radius - 1, top = Math.floor(y) - radius - 1;
          const size = radius * 2 + 3;
          const pixels = g.getImageData(left, top, size, size).data;
          let best = null;
          for (let dy = 1; dy < size - 1; dy++) for (let dx = 1; dx < size - 1; dx++) {
            const p = dy * size + dx;
            if (__dv.col(pixels, p * 4) !== __dv.PAL[55] ||
                ![-1, 1, -size, size].every((offset) => __dv.col(pixels, (p + offset) * 4) === __dv.PAL[53])) continue;
            const distance = Math.hypot(left + dx - x, top + dy - y);
            if (distance <= radius && (best === null || distance < best)) best = distance;
          }
          return best;
        };
        const endpoint = ${JSON.stringify(path.at(-1))};
        const nearEnd = dotDistance(${arrivalFrame - 1}, endpoint, ${Math.ceil(endpointTolerance)});
        const afterArrival = dotDistance(${arrivalFrame}, endpoint, ${Math.ceil(endpointTolerance)});
        const middle = dotDistance(${middleFrame}, ${JSON.stringify(midpoint)}, 2);
        let recover;
        for (let i = ${Math.ceil(event.start * 60)}; i <= ${Math.ceil(event.end * 60)}; i++) {
          __pf.renderAt(i / 60);
          if (inRun(decodeSpeed())) { recover = i / 60; break; }
        }
        return { inspect, verdict, recover, runSamples, runMin, runMax, nearEnd, afterArrival, middle };
      })()`);
    });
    assert.ok(result.inspect.idle >= 1.5, '雙層鏡最長閒置 ' + result.inspect.idle + ' 秒');
    assert.ok(result.verdict.count >= 2 && result.verdict.ratio >= 0.35,
      '判決鏡畫布處理 ' + result.verdict.count + ' 次，忙碌比例 ' + result.verdict.ratio.toFixed(3));
    for (const [i, measured] of [result.inspect, result.verdict].entries()) {
      const expected = predicted[i];
      assert.equal(measured.count, expected.count, windows[i].id + ' 處理次數與時序不符');
      assert.ok(Math.abs(measured.ratio - expected.ratio) <= 2 * expected.count / measured.frames,
        windows[i].id + ' 忙碌比例與時序不符');
    }
    assert.ok(result.nearEnd !== null && result.nearEnd <= endpointTolerance && result.afterArrival === null,
      'B3 到達前後光點位置不符（前一格距離 ' + result.nearEnd + '，到達格距離 ' + result.afterArrival + '）');
    assert.ok(result.middle !== null && result.middle <= 2, '路徑中段光點與預期位置相差超過 2 px');
    assert.equal(result.recover, Math.ceil(event.recover * 60) / 60, '速度表回升時間與拍照不符');
    const lead = result.recover - beat('discover').from;
    assert.ok(lead >= 0.5, '發現拍早於速度回升 ' + lead + ' 秒');
    const describe = ({ count, ratio }) => count + ' 次，忙碌比例 ' + ratio.toFixed(3);
    add('D4-e21-canvas-timing', true, '雙層鏡處理 ' + describe(result.inspect) +
      '、連續閒置 ' + result.inspect.idle.toFixed(3) + ' 秒；判決鏡處理 ' + describe(result.verdict) +
      '；時序預期 ' + predicted.map(describe).join('／') +
      '；發現拍比速度表回升早 ' + lead + ' 秒；運轉段速度表 ' + result.runSamples + ' 格、' +
      result.runMin + '–' + result.runMax + '；光點中段誤差 ' + result.middle.toFixed(2) +
      ' px、抵達前一格距 B3 ' + result.nearEnd.toFixed(2) + ' px、抵達格消失');
  });

  await guard('D4-e21-op-yield', () => {
    const { doc, event } = setup();
    let min = Infinity;
    for (let t = event.start; t < event.end; t += 1 / 60) {
      const op = actorsAt(t, doc).find(({ id }) => id === 'op');
      min = Math.min(min, op.x);
      assert.ok(op.x >= 600 && doc.actors.definitions.op.idle.frames.includes(op.frame));
    }
    assert.ok(routineEvents(doc, event.end, event.start).every(({ id, action }) => id !== 'op' || action !== 'pick'));
    add('D4-e21-op-yield', true, (event.end - event.start) + ' 秒逐格最低 x=' + min + '，補料動作 0 次');
  });

  await guard('D4-e21-jig', () => {
    const { doc, world, event } = setup();
    const fix = event.phases.find(({ id }) => id === 'fix3');
    assert.equal(event.jigFrom, fix.to);
    assert.ok(event.jigReset > event.end);
    assert.ok(['B2', 'B3'].includes(patrolAt(event.jigReset, doc).floor));
    const nearest = Math.min(event.jigReset - event.start, event.jigReset - event.recover, event.cycle + event.start - event.jigReset);
    assert.ok(nearest >= 60);
    const { x, y } = event.jig;
    assert.ok(Math.abs(x - CHUTE.at(-2)[0]) <= 10 && Math.abs(y - CHUTE.at(-2)[1]) <= 5);
    const mask = getMask();
    const coneIds = new Set(ZONES.filter(({ kind }) => kind === 'cone').map(({ id }) => id));
    const neon = L.neon['1F'];
    const comp = createCompositor({ doc, world });
    const tones = new Set(STEEL.map((hex) => PALETTE.indexOf(hex)));
    const pixels = [[0, -1, 1, 5], [0, 0, 0, 6], [0, 1, 0, 6]].flatMap(([, dy, left, right]) =>
      Array.from({ length: right - left }, (_, i) => [x + i + left, y + dy]));
    for (const [px, py] of pixels) {
      assert.ok(!coneIds.has(mask[py * 960 + px]), '治具覆蓋光錐');
      assert.ok(px < neon.x0 || px >= neon.x1 || py < neon.y0 || py >= neon.y1, '治具覆蓋霓虹');
      assert.ok(((px - 455) / 128) ** 2 + ((py - 192) / 14) ** 2 > 1, '治具覆蓋轉盤');
    }
    for (const [time, visible] of [[fix.to - 1/60, false], [fix.to, true], [event.end, true],
      [event.jigReset - 1/60, true], [event.jigReset, false], [event.cycle + fix.to, true]]) {
      const frame = comp.render(time, { omitParts: true }).indices;
      const colored = pixels.every(([px, py]) => tones.has(frame[py * 960 + px]));
      assert.equal(colored, visible, '治具合成時刻 ' + time);
    }
    add('D4-e21-jig', true, '治具共 ' + pixels.length + ' 像素，t=' + fix.to + ' 出現，t=' + event.jigReset.toFixed(3) + ' 在 B2 消失，距最近速度切換 ' + nearest.toFixed(3) + ' 秒');
  });
  for (const id of pictures) await guard('D4-e21-' + id, async () => {
    const { value, error } = await pictureResult;
    if (error) throw error;
    const { failures, frames, maxSpeed, maxChanges, minGap, anchored, visible, expectedVisible,
      floorViews, cuts, spans, headRuns, redPixels } = value;
    const details = {
      walk: '步速最大 ' + maxSpeed.toFixed(2) + ' px/s，每秒最多換 ' + maxChanges +
        ' 格，最短間隔 ' + minGap + ' 格，停留姿勢 ' + anchored + ' 格無遮擋',
      bubbles: spans.map(({ key, from, to }) => key + ' ' + ((to - from) / 60).toFixed(2) + ' 秒').join('、'),
      camera: '硬切 ' + cuts + ' 次，一樓 ' + floorViews + ' 格，工程師完整入鏡 ' +
        visible + '／' + expectedVisible + ' 格，判決鏡紅色 ' + redPixels + ' px，頭姿各 ' +
        headRuns.map(({ length }) => length + ' 格').join('、'),
    };
    add('D4-e21-' + id, !failures[id], failures[id] ?? frames + ' 格，60 fps。' + details[id]);
  });
}
