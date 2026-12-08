// 每段前進 15 分鐘，固定步長時鐘仍會逐格繪製。
export function advanceKiosk(page) {
  return page.eval('__pf.engine.advance(900)');
}

export function kioskTicks(page) {
  return page.eval('__pf.engine.ticks');
}

// 兩輪 GC 後讀取同一個執行環境的 JS heap，衡量仍留存的物件。
export async function sampleKioskHeap(page) {
  await page.send('HeapProfiler.collectGarbage');
  await page.send('HeapProfiler.collectGarbage');
  const { usedSize } = await page.send('Runtime.getHeapUsage');
  return usedSize;
}
