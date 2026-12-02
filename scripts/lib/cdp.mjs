// 以 Node 內建功能透過 CDP 驅動本機 Chrome／Edge（零依賴）。
// 瀏覽器由本腳本自己啟動（臨時 user-data-dir），結束時只關自己的行程。
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const win = (...p) => ['C:', ...p].join(String.fromCharCode(92));
const CANDIDATES = [
  process.env.CHROME_PATH,
  win('Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  win('Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  win('Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  win('Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

export function findBrowser() {
  return CANDIDATES.find((p) => p && existsSync(p)) || null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Browser {
  /** CI 上瀏覽器偶爾起不來：最多重試 3 次，每次最長等 30 秒（只影響啟動，不放寬任何內容門檻）。 */
  static async launch(timeoutMs = 30000) {
    let last;
    for (let i = 0; i < 3; i += 1) {
      const holder = { browser: null };
      let timer;
      try {
        // 每次啟動最多 30 秒：逾時就只結束自己啟動的那個瀏覽器，再重試
        return await Promise.race([Browser.launchOnce(holder), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`瀏覽器啟動逾時（${timeoutMs / 1000} 秒）`)), timeoutMs); })]);
      } catch (err) { last = err; try { holder.browser?.kill(); } catch { /* ignore */ } } finally { clearTimeout(timer); }
    }
    throw last;
  }

  static async launchOnce(holder = {}) {
    const exe = findBrowser();
    if (!exe) throw new Error('找不到 Chrome 或 Edge（可用環境變數 CHROME_PATH 指定）');
    const userDir = mkdtempSync(join(tmpdir(), 'ccd-verify-'));
    const args = [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-dev-shm-usage',
      '--remote-debugging-port=0', `--user-data-dir=${userDir}`, 'about:blank',
    ];
    if (process.env.CI || process.getuid?.() === 0) args.unshift('--no-sandbox');
    const child = spawn(exe, args, { stdio: 'ignore' });
    const b = new Browser(child, userDir, exe);
    holder.browser = b;
    const portFile = join(userDir, 'DevToolsActivePort');
    for (let i = 0; i < 300 && !existsSync(portFile) && !b.exited; i += 1) await sleep(100);
    if (!existsSync(portFile)) { b.kill(); try { rmSync(userDir, { recursive: true, force: true }); } catch { /* 稍後清理 */ } throw new Error('瀏覽器沒有開啟除錯埠'); }
    let portText = '';
    for (let i = 0; i < 50 && !portText.includes('\n'); i += 1) {
      try { portText = readFileSync(portFile, 'utf8'); } catch { /* Windows 上檔案可能暫時被鎖住，稍後重試 */ }
      if (!portText.includes('\n')) await sleep(100);
    }
    const [port, path] = portText.trim().split(/\r?\n/);
    await b.connect(`ws://127.0.0.1:${port}${path}`);
    return b;
  }

  constructor(child, userDir, exe) {
    this.child = child;
    this.userDir = userDir;
    this.exe = exe;
    this.pid = child.pid;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    this.exited = false;
    child.on('exit', () => { this.exited = true; });
  }

  connect(url) {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (e) => reject(new Error(`CDP 連線失敗：${e.message || e}`));
      this.ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id) {
          const p = this.pending.get(msg.id);
          if (p) {
            this.pending.delete(msg.id);
            if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`)); else p.resolve(msg.result);
          }
        } else this.listeners.forEach((l) => l(msg));
      };
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  onEvent(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((l) => l !== fn); }; }

  async close() {
    try { await this.send('Browser.close'); } catch { /* 已關閉 */ }
    for (let i = 0; i < 50 && !this.exited; i += 1) await sleep(100);
    this.kill();
    await sleep(200);
    try { rmSync(this.userDir, { recursive: true, force: true }); } catch { /* 暫存目錄稍後清理 */ }
  }

  /** 只結束自己啟動的那個行程。 */
  kill() {
    if (!this.exited) { try { this.child.kill(); } catch { /* ignore */ } }
  }
}

export class Page {
  static async open(browser, url, { width, height, mobile = false, reducedMotion = false, browserContextId } = {}) {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const pg = new Page(browser, targetId, sessionId);
    const s = (m, p) => browser.send(m, p, sessionId);
    await Promise.all(['Page', 'Runtime', 'Network', 'Log', 'DOM', 'CSS'].map((d) => s(`${d}.enable`)));
    await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    if (reducedMotion) await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    pg.off = browser.onEvent((m) => {
      if (m.sessionId !== sessionId) return;
      const p = m.params;
      if (m.method === 'Runtime.exceptionThrown') pg.errors.push(`exception: ${p.exceptionDetails.text} ${p.exceptionDetails.exception?.description || ''}`);
      else if (m.method === 'Runtime.consoleAPICalled' && p.type === 'error') pg.errors.push(`console.error: ${p.args.map((a) => a.value ?? a.description).join(' ')}`);
      else if (m.method === 'Log.entryAdded' && p.entry.level === 'error') pg.errors.push(`log: ${p.entry.text} ${p.entry.url || ''}`);
      else if (m.method === 'Network.requestWillBeSent') {
        pg.requests.push(p.request.url);
        pg.pendingRequests.add(p.requestId);
      } else if (m.method === 'Network.loadingFinished') pg.pendingRequests.delete(p.requestId);
      else if (m.method === 'Network.loadingFailed') {
        pg.pendingRequests.delete(p.requestId);
        pg.failed.push(`${p.errorText} ${p.type}`);
      }
    });
    try {
      const navigation = await s('Page.navigate', { url });
      if (navigation.errorText) throw new Error(`頁面導覽失敗：${navigation.errorText}`);
      await pg.waitFor('window.__pf && window.__pf.ready', 20000);
      return pg;
    } catch (err) {
      await pg.close();
      throw err;
    }
  }

  constructor(browser, targetId, sessionId) {
    this.browser = browser;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.errors = [];
    this.requests = [];
    this.pendingRequests = new Set();
    this.failed = [];
  }

  send(method, params) { return this.browser.send(method, params, this.sessionId); }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(`eval 失敗：${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    return res.result.value;
  }

  async waitFor(expr, timeout = 10000) {
    const start = performance.now();
    const startup = expr === 'window.__pf && window.__pf.ready';
    let deadline = start + timeout;
    let extended = false;
    let stage = '等待頁面執行環境';
    for (;;) {
      let probeTimer;
      const probe = await Promise.race([
        this.eval(`(() => ({ ready: !!(${expr}), error: window.__pfError || '',
          document: document.readyState, blank: location.protocol === 'about:',
          canvas: !!document.getElementById('c'), hook: !!window.__pf }))()`).catch(() => null),
        new Promise((resolve) => { probeTimer = setTimeout(() => resolve(null), 1000); }),
      ]);
      clearTimeout(probeTimer);
      if (probe?.error) throw new Error(`頁面啟動失敗（${stage}）：${probe.error}`);
      if (probe?.ready) return;
      stage = !probe ? '執行環境暫未回應' : probe.blank ? '等待導覽提交' :
        probe.document !== 'complete' ? `載入文件（${probe.document}）` :
        this.pendingRequests.size ? `文件已載入，等待 ${this.pendingRequests.size} 筆請求` :
        !probe.canvas ? '文件已載入，等待畫布' :
        !probe.hook ? '畫布已建立，等待初始化掛鉤' : '初始化掛鉤已建立，等待 ready';
      if (performance.now() >= deadline) {
        // 只有導覽尚未完成或指令暫無回應時給一次短暫寬限；保留同一頁以觀察進度。
        if (!startup || extended || (probe && !probe.blank && probe.document === 'complete' && this.pendingRequests.size === 0)) break;
        extended = true;
        deadline += 5000;
      }
      await sleep(50);
    }
    throw new Error(`等待逾時：${expr}；${stage}；${extended ? '已給一次載入寬限' : '頁面已回應或寬限不適用'}；載入失敗 ${this.failed.length} 筆`);
  }

  async close() {
    this.off?.();
    try { await this.browser.send('Target.closeTarget', { targetId: this.targetId }); } catch { /* ignore */ }
  }
}

export { sleep };
