// 本機獨立診斷：node scripts/diagnose-kiosk-heap.mjs [--snapshots]
import { closeSync, openSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser, Page } from './lib/cdp.mjs';
import { advanceKiosk, kioskTicks, sampleKioskHeap } from './lib/kiosk-heap.mjs';
import { serve } from './lib/verify-server.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const snapshots = process.argv.includes('--snapshots');

async function takeSnapshot(page, minute) {
  const file = openSync(new URL(`../kiosk-${minute}.heapsnapshot`, import.meta.url), 'wx');
  const off = page.browser.onEvent(({ sessionId, method, params }) => {
    if (sessionId === page.sessionId && method === 'HeapProfiler.addHeapSnapshotChunk') writeSync(file, params.chunk);
  });
  try {
    await page.send('HeapProfiler.takeHeapSnapshot');
  } finally {
    off();
    closeSync(file);
  }
}

const { server, origin } = await serve(root);
let browser;
try {
  browser = await Browser.launch();
  console.error(`瀏覽器 PID ${browser.pid}`);
  const page = await Page.open(browser, origin + '/index.html?d4&kiosk&fx=demo', { width: 960, height: 600 });
  try {
    await page.eval('__pf.engine.setPaused(true)');
    const start = await kioskTicks(page);
    let before;
    for (let minute = 0; minute <= 180; minute += 15) {
      if (minute > 0) await advanceKiosk(page);
      const bytes = await sampleKioskHeap(page);
      before ??= bytes;
      const ticks = (await kioskTicks(page)) - start;
      if (ticks !== minute * 60 * 12 || page.errors.length) throw new Error('長跑步數不符或畫面執行失敗');
      console.log(JSON.stringify({ minute, ticks, bytes, growthMB: (bytes - before) / 1048576 }));
      if (snapshots && (minute === 15 || minute === 180)) await takeSnapshot(page, minute);
    }
  } finally {
    await page.close();
  }
} finally {
  try { await browser?.close(); } finally { server.close(); }
}
