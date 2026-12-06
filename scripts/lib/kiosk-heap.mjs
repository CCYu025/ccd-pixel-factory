// ???? 15 ????????????????
export function advanceKiosk(page) {
  return page.eval('__pf.engine.advance(900)');
}

export function kioskTicks(page) {
  return page.eval('__pf.engine.ticks');
}

// ?? GC ??????????? JS heap??????????
export async function sampleKioskHeap(page) {
  await page.send('HeapProfiler.collectGarbage');
  await page.send('HeapProfiler.collectGarbage');
  const { usedSize } = await page.send('Runtime.getHeapUsage');
  return usedSize;
}
