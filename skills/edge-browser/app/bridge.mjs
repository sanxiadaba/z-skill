// DSH Edge bridge: long-lived local daemon that launches/attaches Edge over CDP
// and exposes a small JSON API on 127.0.0.1.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { Cdp, CdpError } from './cdp.mjs';
import { PageSession } from './page.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh');
const DATA_DIR = process.env.DSH_EDGE_DATA || path.join(DSH_HOME, 'browser');
const PROFILE_DIR = path.join(DATA_DIR, 'edge-profile');
const DAILY_PROFILE = path.join(DATA_DIR, 'edge-daily');
const SHOTS_DIR = path.join(DATA_DIR, 'screenshots');
const DOWNLOADS_DIR = path.join(DATA_DIR, 'downloads');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'bridge.log');
const TRACES_DIR = path.join(DATA_DIR, 'traces');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const LIVE_CDP_PORT = Number(process.env.DSH_EDGE_LIVE_CDP_PORT || 9449);

const BRIDGE_PORT = Number(process.env.DSH_EDGE_BRIDGE_PORT || 9333);
const CDP_PORT = Number(process.env.DSH_EDGE_CDP_PORT || 9334);
const CDP_ORIGIN = `http://127.0.0.1:${CDP_PORT}`;
const VERSION = '1.3.0';
const stateToken = crypto.randomBytes(24).toString('hex');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const dir of [DATA_DIR, PROFILE_DIR, SHOTS_DIR, DOWNLOADS_DIR, LOG_DIR, TRACES_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

try {
  if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 5 * 1024 * 1024) {
    fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
  }
} catch {
  /* ignore */
}

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args
    .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
    .join(' ')}`;
  try {
    process.stdout.write(line + '\n');
  } catch {
    /* ignore */
  }
  try {
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {
    /* ignore */
  }
}

async function fetchJson(url, timeout = 3000) {
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      last = err;
    } finally {
      clearTimeout(timer);
    }
    if (attempt === 0) await sleep(300);
  }
  throw last;
}

function findEdge() {
  const candidates = [
    process.env.DSH_EDGE_PATH,
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe', '/ve'],
      { encoding: 'utf8', windowsHide: true },
    );
    const match = out.match(/REG_SZ\s+(.+?)\s*$/m);
    if (match) {
      const found = match[1].trim().replace(/^"|"$/g, '');
      if (fs.existsSync(found)) return found;
    }
  } catch {
    /* ignore */
  }
  throw new Error('Microsoft Edge (msedge.exe) not found. Set DSH_EDGE_PATH to its full path.');
}

async function cdpVersion(port = CDP_PORT) {
  try {
    return await fetchJson(`http://127.0.0.1:${port}/json/version`, 1500);
  } catch {
    return null;
  }
}

function killProcessesUsingProfile(profileDir = PROFILE_DIR) {
  const needle = profileDir.replace(/'/g, "''");
  const find =
    `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | ` +
    `Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains('${needle}'.ToLower()) }`;
  const script =
    `${find} | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } | ` +
    'ForEach-Object { $_.CloseMainWindow() | Out-Null }; ' +
    'Start-Sleep -Seconds 2; ' +
    `${find} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 20000,
    });
  } catch {
    /* ignore */
  }
}

function edgeProcessesUsingProfile(profileDir = PROFILE_DIR) {
  try {
    const script =
      'Get-CimInstance Win32_Process -Filter "Name=\'msedge.exe\'" | Select-Object -ExpandProperty CommandLine';
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    });
    return out
      .split(/\r?\n/)
      .filter((line) => line.toLowerCase().includes(profileDir.toLowerCase()))
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function ensureEdge({
  headless = false,
  url,
  profileDir = PROFILE_DIR,
  cdpPort = CDP_PORT,
  restore = false,
  killOthers = false,
} = {}) {
  const existing = await cdpVersion(cdpPort);
  if (existing) return existing;

  if (killOthers) {
    killProcessesUsingProfile(profileDir);
    await sleep(2500);
  }

  const edge = findEdge();
  const args = [
    `--remote-debugging-port=${cdpPort}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--noerrdialogs',
    '--disable-session-crashed-bubble',
    ...(profileDir === DAILY_PROFILE ? [] : ['--disable-blink-features=AutomationControlled']),
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=msEdgeFirstRunExperience,CalculateNativeWinOcclusion,msEdgeSleepingTabs,msEdgeTabPreloading',
    '--start-maximized',
    '--window-size=1600,1000',
    ...(restore ? ['--restore-last-session'] : []),
    ...(headless ? ['--headless=new', '--hide-scrollbars'] : []),
    url || 'about:blank',
  ];

  log('launching Edge', edge, args.join(' '));
  const child = spawn(edge, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();

  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    await sleep(300);
    const version = await cdpVersion(cdpPort);
    if (version) {
      log(`${profileDir === PROFILE_DIR ? 'Edge' : 'Edge (daily)'} CDP ready`, version.Browser);
      return version;
    }
  }

  const busy = edgeProcessesUsingProfile(profileDir);
  if (busy.length) {
    throw new Error(
      `Edge is already running with the profile (${profileDir}) but without the CDP port. ` +
        'Close that Edge window, then retry.',
    );
  }
  throw new Error(
    `Edge did not expose CDP on http://127.0.0.1:${cdpPort} within 35s. Try "dshedge stop --all" then "dshedge start", ` +
      `or check ${LOG_FILE}.`,
  );
}

class Browser {
  constructor({
    profileDir = PROFILE_DIR,
    cdpPort = CDP_PORT,
    label = 'automation',
    restore = false,
    killOthers = false,
  } = {}) {
    this.profileDir = profileDir;
    this.cdpPort = cdpPort;
    this.cdpOrigin = `http://127.0.0.1:${cdpPort}`;
    this.label = label;
    this.restore = restore;
    this.killOthers = killOthers;
    this.pages = new Map();
    this.browserCdp = null;
    this.activeId = null;
    // Soft per-session active-tab memory: one Edge still owns a single real
    // active tab, but each CLI session can resolve its own remembered tab.
    this.sessionActive = new Map();
    this.downloads = [];
    this.edgeInfo = null;
    this.headless = false;
    this.ensurePromise = null;
    this.attachPromises = new Map();
  }

  async ensure({ headless } = {}) {
    if (headless !== undefined) this.headless = Boolean(headless);
    if (this.browserCdp?.connected) return this.edgeInfo;
    if (this.ensurePromise) return this.ensurePromise;
    this.ensurePromise = this.#ensureOnce().finally(() => {
      this.ensurePromise = null;
    });
    return this.ensurePromise;
  }

  async #ensureOnce() {
    const version = await ensureEdge({
      headless: this.headless,
      profileDir: this.profileDir,
      cdpPort: this.cdpPort,
      restore: this.restore,
      killOthers: this.killOthers,
    });
    this.edgeInfo = version;
    const cdp = new Cdp(version.webSocketDebuggerUrl, { label: 'browser', timeout: 30000 });
    try {
      await cdp.connect();
      this.browserCdp = cdp;
      cdp.on('*', (method, params) => this.#onBrowserEvent(method, params));
      cdp.on('close', () => {
        if (this.browserCdp === cdp) this.browserCdp = null;
      });
      await cdp.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
      // Never redirect the user's daily downloads into the bridge's private folder.
      if (this.profileDir === PROFILE_DIR) {
        await cdp
          .send('Browser.setDownloadBehavior', {
            behavior: 'allow',
            downloadPath: DOWNLOADS_DIR,
            eventsEnabled: true,
          })
          .catch(() => {});
      }
      return this.edgeInfo;
    } catch (err) {
      cdp.close();
      if (this.browserCdp === cdp) this.browserCdp = null;
      throw err;
    }
  }

  #onBrowserEvent(method, params) {
    if (method === 'Target.targetDestroyed') {
      const page = this.pages.get(params.targetId);
      if (page) {
        page.dispose();
        this.pages.delete(params.targetId);
      }
      if (this.activeId === params.targetId) this.activeId = null;
    } else if (method === 'Browser.downloadWillBegin') {
      this.downloads.push({
        guid: params.guid,
        url: params.url,
        suggestedFilename: params.suggestedFilename,
        at: Date.now(),
        state: 'started',
      });
      if (this.downloads.length > 500) this.downloads.shift();
    } else if (method === 'Browser.downloadProgress') {
      const item = this.downloads.find((d) => d.guid === params.guid);
      if (item) {
        item.state = params.state;
        item.receivedBytes = params.receivedBytes;
        item.totalBytes = params.totalBytes;
      }
    }
  }

  async listTargets({ ensure = true } = {}) {
    if (ensure) await this.ensure();
    try {
      return await fetchJson(`${this.cdpOrigin}/json/list`, 10000);
    } catch (err) {
      throw new Error(`cannot list Edge targets: ${err.message}`);
    }
  }

  async list({ ensure = true } = {}) {
    const targets = (await this.listTargets({ ensure })).filter((t) => t.type === 'page');
    return targets.map((t, index) => ({
      index,
      id: t.id,
      url: t.url,
      title: t.title,
      active: t.id === this.activeId,
      attached: this.pages.has(t.id),
    }));
  }

  async attach(targetId) {
    const existing = this.pages.get(targetId);
    if (existing?.connected) return existing;
    if (this.attachPromises.has(targetId)) return this.attachPromises.get(targetId);
    const promise = this.#attachOnce(targetId).finally(() => {
      this.attachPromises.delete(targetId);
    });
    this.attachPromises.set(targetId, promise);
    return promise;
  }

  async #attachOnce(targetId) {
    const targets = await this.listTargets();
    const target = targets.find((t) => t.id === targetId);
    if (!target) throw new Error(`tab not found: ${targetId}`);
    if (!target.webSocketDebuggerUrl) throw new Error(`tab has no debugger URL: ${targetId} (${target.url})`);

    const cdp = new Cdp(target.webSocketDebuggerUrl, { label: `tab:${targetId}`, timeout: 30000 });
    const page = new PageSession({ target, cdp, log });
    page.live = this.label === 'live';
    // Never silently discard unsaved input in the user's real daily browser.
    page.beforeunloadPolicy = this.label === 'live' ? 'manual' : 'auto-accept';
    page.defaultScreenshotPath = () =>
      path.join(SHOTS_DIR, `shot-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
    cdp.on('close', () => {
      page.connected = false;
      if (this.pages.get(targetId) === page) this.pages.delete(targetId);
    });
    try {
      await cdp.connect();
      await page.enable();
    } catch (err) {
      cdp.close();
      throw err;
    }
    this.pages.set(targetId, page);
    return page;
  }

  async resolve(ref, session) {
    const targets = (await this.listTargets()).filter((t) => t.type === 'page');
    if (this.activeId && !targets.some((t) => t.id === this.activeId)) this.activeId = null;
    if (session && !targets.some((t) => t.id === this.sessionActive.get(session))) this.sessionActive.delete(session);
    if (!targets.length) {
      const id = await this.newTab('about:blank', { active: true, session });
      return this.attach(id);
    }
    let target;
    const isDefault = ref === undefined || ref === null || ref === '' || ref === 'active';
    if (isDefault) {
      const remembered = session ? this.sessionActive.get(session) : null;
      if (session && !remembered) {
        // Session isolation: this session has no valid remembered tab (none yet,
        // or it was just closed at line 384). Never borrow the global activeId or
        // targets[0] — either could be another session's tab. Give this session its
        // own fresh tab.
        const id = await this.newTab('about:blank', { active: false, session });
        return this.attach(id);
      }
      target = targets.find((t) => t.id === (remembered || this.activeId));
      if (session && !target) {
        // Remembered id no longer resolves: fall back to a fresh session tab.
        const id = await this.newTab('about:blank', { active: false, session });
        return this.attach(id);
      }
      target = target || targets[0];
      if (session) this.sessionActive.set(session, target.id);
      else if (!this.activeId) this.activeId = target.id;
    } else if (typeof ref === 'number' || /^\d+$/.test(String(ref))) {
      target = targets[Number(ref)];
    } else if (/^[0-9a-f]{4,32}$/i.test(String(ref))) {
      // Accept a full target id or the short prefix printed by `tabs`/`status`.
      const lower = String(ref).toLowerCase();
      const exact = targets.find((t) => t.id.toLowerCase() === lower);
      if (exact) {
        target = exact;
      } else {
        const hits = targets.filter((t) => t.id.toLowerCase().startsWith(lower));
        target = hits.length === 1 ? hits[0] : undefined;
      }
    } else {
      target = targets.find((t) => (t.url || '').includes(String(ref)) || (t.title || '').includes(String(ref)));
    }
    if (!target) {
      const available = targets.map((t, i) => `${i}:${t.title || t.url}`).join(' | ');
      throw new Error(`tab not found: ${ref}. Available: ${available}`);
    }
    return this.attach(target.id);
  }

  async newTab(url = 'about:blank', { active = true, wait = true, session } = {}) {
    await this.ensure();
    const { targetId } = await this.browserCdp.send('Target.createTarget', { url });
    if (active) {
      this.activeId = targetId;
      if (session) this.sessionActive.set(session, targetId);
      await this.browserCdp.send('Target.activateTarget', { targetId }).catch(() => {});
    }
    for (let i = 0; i < 60; i++) {
      const targets = await this.listTargets();
      if (targets.some((t) => t.id === targetId)) break;
      await sleep(100);
    }
    const page = await this.attach(targetId);
    if (wait) await page.waitForLoad(20000).catch(() => {});
    return targetId;
  }

  async activate(ref, session) {
    const page = await this.resolve(ref, session);
    this.activeId = page.id;
    if (session) this.sessionActive.set(session, page.id);
    await this.browserCdp.send('Target.activateTarget', { targetId: page.id }).catch(() => {});
    return { ok: true, tab: page.id };
  }

  async close(ref) {
    await this.ensure();
    const targets = (await this.listTargets()).filter((t) => t.type === 'page');
    let id;
    if (ref === undefined || ref === null || ref === 'active') {
      if (!this.activeId) {
        throw new Error('no active tab is known; pass an explicit tab id, url substring or index');
      }
      id = this.activeId;
    } else if (/^\d+$/.test(String(ref))) id = targets[Number(ref)]?.id;
    else if (/^[0-9a-f]{32}$/i.test(String(ref))) id = targets.find((t) => t.id.toLowerCase() === String(ref).toLowerCase())?.id;
    else id = targets.find((t) => (t.url || '').includes(String(ref)) || (t.title || '').includes(String(ref)))?.id;
    if (!id) throw new Error(`tab not found: ${ref}`);
    const page = this.pages.get(id);
    if (page) page.dispose();
    this.pages.delete(id);
    try {
      await this.browserCdp.send('Target.closeTarget', { targetId: id });
    } finally {
      if (this.activeId === id) this.activeId = null;
    }
    return { ok: true, closed: id };
  }

  async detach(ref) {
    const page = await this.resolve(ref);
    page.dispose();
    this.pages.delete(page.id);
    if (this.activeId === page.id) this.activeId = null;
    return { ok: true, tab: page.id };
  }

  async navigate(ref, url, opts) {
    const page = await this.resolve(ref);
    return page.navigate(url, opts);
  }

  async window(ref) {
    const page = await this.resolve(ref);
    const { windowId, bounds } = await this.browserCdp.send('Browser.getWindowForTarget', { targetId: page.id });
    return { tab: page.id, windowId, bounds };
  }

  async setWindow(ref, { action, left, top, width, height } = {}) {
    const page = await this.resolve(ref);
    const { windowId } = await this.browserCdp.send('Browser.getWindowForTarget', { targetId: page.id });
    let bounds;
    if (action === 'maximize') bounds = { windowState: 'maximized' };
    else if (action === 'minimize') bounds = { windowState: 'minimized' };
    else if (action === 'fullscreen') bounds = { windowState: 'fullscreen' };
    else {
      // Edge ignores width/height when they are sent together with windowState.
      await this.browserCdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      const geo = {};
      if (Number.isFinite(left)) geo.left = left;
      if (Number.isFinite(top)) geo.top = top;
      if (Number.isFinite(width)) geo.width = width;
      if (Number.isFinite(height)) geo.height = height;
      if (Object.keys(geo).length) {
        await this.browserCdp.send('Browser.setWindowBounds', { windowId, bounds: geo });
      }
      await sleep(150);
      const after = await this.browserCdp.send('Browser.getWindowBounds', { windowId }).catch(() => null);
      return { tab: page.id, windowId, bounds: after?.bounds || { windowState: 'normal' } };
    }
    await this.browserCdp.send('Browser.setWindowBounds', { windowId, bounds });
    await sleep(150);
    const after = await this.browserCdp.send('Browser.getWindowBounds', { windowId }).catch(() => null);
    return { tab: page.id, windowId, bounds: after?.bounds || bounds };
  }

  async closeBrowser() {
    if (!this.browserCdp?.connected) return;
    await this.browserCdp.send('Browser.close', {}, { timeout: 3000 }).catch(() => {});
    this.browserCdp = null;
    this.pages.clear();
    this.activeId = null;
  }
}



const browser = new Browser();
const liveBrowser = new Browser({
  profileDir: DAILY_PROFILE,
  cdpPort: LIVE_CDP_PORT,
  label: 'live',
  restore: true,
  killOthers: true,
});

async function resolvePage(body) {
  if (body.live) return liveBrowser.resolve(body.tab, body.session);
  return browser.resolve(body.tab, body.session);
}

// Local-only trace/replay: records bridge actions and combines them with CDP
// tracing events plus the per-tab console/network buffers into an offline JSON
// timeline and a self-contained HTML viewer (no cloud, no extra dependencies).
const traceState = { active: false, startedAt: null, actions: [] };

function summarizeBody(body) {
  if (!body || typeof body !== 'object') return {};
  const out = {};
  for (const key of ['selector', 'uid', 'url', 'text', 'expression', 'tab', 'frame', 'session']) {
    if (body[key] !== undefined) out[key] = String(body[key]).slice(0, 200);
  }
  if (body.files) out.files = body.files.length;
  return out;
}

function traceViewHtml(data) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"><title>dshedge trace ${data.startedAt}</title>
<style>body{font:13px ui-monospace,Consolas,monospace;background:#111;color:#ddd;margin:20px}
h2{color:#7cf}table{border-collapse:collapse;width:100%}td,th{border:1px solid #333;padding:4px 6px;text-align:left;vertical-align:top}
.err{color:#f88}.ok{color:#8f8}.small{max-width:520px;overflow-wrap:anywhere}button{cursor:pointer}</style></head><body>
<h1>dshedge trace ${data.startedAt}</h1>
<p>${data.summary.actionCount} actions · ${data.summary.consoleCount} console · ${data.summary.networkCount} network · ${data.summary.errorCount} errors · ${data.summary.traceEventCount} CDP events</p>
<h2>Actions</h2><table><tr><th>at</th><th>endpoint</th><th>ms</th><th>status</th><th>args</th></tr>
${data.actions.map((a) => `<tr><td>${a.at}</td><td>${a.path}</td><td>${a.ms}</td><td class="${a.ok ? 'ok' : 'err'}">${a.ok ? 'ok' : 'error'}</td><td class="small">${String(a.error || JSON.stringify(a.args || '')).replace(/</g, '&lt;')}</td></tr>`).join('')}
</table><h2>Errors / exceptions</h2><table>${data.errors.map((e) => `<tr><td class="err small">${String(e.text || e.error || '').replace(/</g, '&lt;')}</td></tr>`).join('')}</table>
<h2>Console</h2><table>${data.console.slice(0, 500).map((e) => `<tr><td>${e.level}</td><td class="small">${String(e.text || '').replace(/</g, '&lt;')}</td></tr>`).join('')}</table>
<h2>Network</h2><table>${data.network.slice(0, 500).map((e) => `<tr><td>${e.method || ''}</td><td>${e.status || ''}</td><td class="small">${String(e.url || '').replace(/</g, '&lt;')}</td></tr>`).join('')}</table>
<h2>Raw data</h2><details><summary>JSON</summary><pre class="small">${json}</pre></details>
</body></html>`;
}

async function collectTraceEvents(target) {
  const chunks = [];
  let handle = null;
  const complete = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Tracing.tracingComplete timed out')), 20000);
    target.browserCdp.once('Tracing.tracingComplete', (params) => {
      clearTimeout(timer);
      handle = params.stream || null;
      resolve();
    });
  });
  await target.browserCdp.send('Tracing.end');
  await complete;
  if (!handle) return [];
  for (let i = 0; i < 500; i++) {
    const res = await target.browserCdp.send('IO.read', { handle, size: 1024 * 1024 });
    if (res.data) chunks.push(res.data);
    if (res.eof) break;
  }
  await target.browserCdp.send('IO.close', { handle }).catch(() => {});
  try {
    const parsed = JSON.parse(Buffer.concat(chunks.map((b) => Buffer.from(b, 'base64'))).toString('utf8'));
    return Array.isArray(parsed.traceEvents) ? parsed.traceEvents : [];
  } catch {
    return [];
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    req.setEncoding('utf8');
    let body = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > 64 * 1024 * 1024) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const data = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  res.end(data);
}

const routes = {
  '/ensure': async (body) => {
    const version = await browser.ensure({ headless: body.headless });
    if (body.url) {
      const page = await browser.resolve();
      await page.navigate(body.url, { wait: body.wait !== false, timeout: Number(body.timeout || 45000) });
    }
    return {
      ok: true,
      browser: version.Browser,
      userAgent: version['User-Agent'],
      profile: PROFILE_DIR,
      cdpPort: CDP_PORT,
      tabs: await browser.list(),
    };
  },

  '/live/status': async () => {
    const version = await cdpVersion(LIVE_CDP_PORT).catch(() => null);
    const connected = Boolean(version || liveBrowser.browserCdp?.connected);
    let tabs = [];
    if (connected) tabs = await liveBrowser.list({ ensure: false }).catch(() => []);
    return {
      ok: true,
      connected,
      profile: DAILY_PROFILE,
      cdpPort: LIVE_CDP_PORT,
      clients: connected
        ? [
            {
              browser: 'real',
              short: 'real',
              version: version?.Browser || liveBrowser.edgeInfo?.Browser || '',
              lastSeen: Date.now(),
              connected: true,
              tabs: tabs.length,
              attached: liveBrowser.pages.size,
              active: true,
            },
          ]
        : [],
      tabs,
    };
  },

  '/live/ensure': async () => {
    await liveBrowser.ensure();
    const tabs = await liveBrowser.list();
    return { ok: true, connected: true, profile: DAILY_PROFILE, cdpPort: LIVE_CDP_PORT, tabs };
  },

  '/live/restart': async () => {
    killProcessesUsingProfile(DAILY_PROFILE);
    await sleep(1500);
    for (const page of liveBrowser.pages.values()) page.dispose();
    liveBrowser.pages.clear();
    liveBrowser.activeId = null;
    try {
      liveBrowser.browserCdp?.close();
    } catch {
      /* ignore */
    }
    liveBrowser.browserCdp = null;
    await liveBrowser.ensure();
    const tabs = await liveBrowser.list();
    return { ok: true, connected: true, restarted: true, profile: DAILY_PROFILE, cdpPort: LIVE_CDP_PORT, tabs };
  },

  '/tabs': async (body) => ({
    ok: true,
    tabs: body.live ? await liveBrowser.list({ ensure: false }) : await browser.list(),
  }),

  '/tabs/new': async (body) => {
    const wait = body.wait !== false;
    if (body.live) {
      const id = await liveBrowser.newTab(body.url || 'about:blank', { active: body.active !== false, wait, session: body.session });
      return { ok: true, tab: id, tabs: await liveBrowser.list() };
    }
    const id = await browser.newTab(body.url || 'about:blank', { active: body.active !== false, wait, session: body.session });
    return { ok: true, tab: id, tabs: await browser.list() };
  },

  '/tabs/activate': async (body) => {
    if (body.live) return { ...(await liveBrowser.activate(body.tab, body.session)), tabs: await liveBrowser.list() };
    const result = await browser.activate(body.tab, body.session);
    return { ...result, tabs: await browser.list() };
  },

  '/tabs/close': async (body) => {
    if (body.live) {
      const result = await liveBrowser.close(body.tab);
      return { ...result, tabs: await liveBrowser.list() };
    }
    const result = await browser.close(body.tab);
    return { ...result, tabs: await browser.list() };
  },

  '/tabs/detach': async (body) => {
    const target = body.live ? liveBrowser : browser;
    return await target.detach(body.tab);
  },

  '/navigate': async (body) => {
    if (!body.url) throw new Error('navigate needs url');
    const page = await resolvePage(body);
    return { ok: true, ...(await page.navigate(body.url, body)) };
  },

  '/history': async (body) => {
    const page = await resolvePage(body);
    return { ok: true, tab: page.id, ...(await page.history()) };
  },

  '/back': async (body) => {
    const page = await resolvePage(body);
    const result = await page.back({ wait: body.wait !== false, timeout: Number(body.timeout || 30000) });
    return { ok: true, ...result };
  },

  '/forward': async (body) => {
    const page = await resolvePage(body);
    const result = await page.forward({ wait: body.wait !== false, timeout: Number(body.timeout || 30000) });
    return { ok: true, ...result };
  },

  '/reload': async (body) => {
    const page = await resolvePage(body);
    const result = await page.reload({
      ignoreCache: body.ignoreCache === true,
      wait: body.wait !== false,
      timeout: Number(body.timeout || 30000),
    });
    return { ok: true, ...result };
  },

  '/window': async (body) => {
    const target = body.live ? liveBrowser : browser;
    if (!target.browserCdp?.connected) await target.ensure();
    if (!body.action) return { ok: true, ...(await target.window(body.tab)) };
    const result = await target.setWindow(body.tab, {
      action: body.action,
      left: Number(body.left),
      top: Number(body.top),
      width: Number(body.width),
      height: Number(body.height),
    });
    return { ok: true, ...result };
  },

  '/frames': async (body) => {
    const page = await resolvePage(body);
    return { ok: true, tab: page.id, frames: await page.frames() };
  },

  '/eval': async (body) => {
    if (!body.expression) throw new Error('eval needs expression');
    const page = await resolvePage(body);
    const value = await page.evaluate(body.expression, body);
    return { ok: true, tab: page.id, value, type: typeof value };
  },

  '/screenshot': async (body) => {
    const page = await resolvePage(body);
    if (body.live) {
      await page.cdp.send('Page.bringToFront').catch(() => {});
      liveBrowser.activeId = page.id;
    }
    return await page.screenshot(body);
  },

  '/click': async (body) => {
    const page = await resolvePage(body);
    return await page.click(body);
  },

  '/hover': async (body) => {
    const page = await resolvePage(body);
    return await page.hover(body);
  },

  '/type': async (body) => {
    const page = await resolvePage(body);
    return await page.type(body);
  },

  '/press': async (body) => {
    const page = await resolvePage(body);
    return await page.press(body.keys ?? body.key);
  },

  '/scroll': async (body) => {
    const page = await resolvePage(body);
    return await page.scroll(body);
  },

  '/wait': async (body) => {
    const page = await resolvePage(body);
    return await page.waitFor(body);
  },

  '/expect': async (body) => {
    const page = await resolvePage(body);
    return await page.expect(body);
  },

  '/html': async (body) => {
    const page = await resolvePage(body);
    return await page.getHtml(body);
  },

  '/text': async (body) => {
    const page = await resolvePage(body);
    return await page.getText(body);
  },

  '/snapshot': async (body) => {
    const page = await resolvePage(body);
    // A uid on /snapshot is a read-only resolution check: verify the ref maps
    // to a live DOM node before any click is bound to it.
    if (body.uid !== undefined && body.uid !== null && body.uid !== '') return page.describeUid(body.uid);
    return await page.snapshot(body);
  },

  '/console': async (body) => {
    const page = await resolvePage(body);
    let entries = page.console.slice();
    if (body.level) entries = entries.filter((e) => e.level === body.level);
    if (body.filter) entries = entries.filter((e) => e.text.includes(body.filter));
    if (body.clear) page.console.length = 0;
    return {
      ok: true,
      tab: page.id,
      entries,
      count: entries.length,
      dropped: page.consoleDropped,
      cappedAt: page.maxConsole,
    };
  },

  '/network': async (body) => {
    const page = await resolvePage(body);
    let entries = [...page.network.values()];
    if (body.filter) entries = entries.filter((e) => (e.url || '').includes(body.filter));
    if (body.failedOnly) entries = entries.filter((e) => e.failed || (e.status && e.status >= 400));
    if (body.clear) page.network.clear();
    return {
      ok: true,
      tab: page.id,
      entries,
      count: entries.length,
      dropped: page.networkDropped,
      cappedAt: page.maxNetwork,
    };
  },

  '/network/body': async (body) => {
    const page = await resolvePage(body);
    if (!body.requestId) throw new Error('network/body needs requestId');
    try {
      const res = await page.cdp.send('Network.getResponseBody', { requestId: body.requestId }, { timeout: 30000 });
      return { ok: true, tab: page.id, body: res.body, base64Encoded: res.base64Encoded };
    } catch (err) {
      throw new Error(
        `could not read response body for ${body.requestId}: ${err.message}. ` +
          'The request may be a redirect, still in flight, too large for the CDP buffer, ' +
          'or its body may have been released; check "dshedge net" for the request metadata.',
      );
    }
  },

  '/cookies': async (body) => {
    const page = await resolvePage(body);
    const action = body.action || 'get';
    if (action === 'get') return await page.getCookies(body.urls);
    if (action === 'set') {
      const cookie = body.cookie || {};
      if (!cookie.name) throw new Error('cookies set needs cookie.name');
      if (cookie.url === undefined && cookie.domain === undefined) cookie.url = page.url;
      return await page.setCookie(cookie);
    }
    if (action === 'clear') {
      if (body.live && body.force !== true) {
        throw new Error('refusing to clear all daily-profile cookies without force:true');
      }
      return await page.clearCookies();
    }
    throw new Error(`unknown cookies action: ${action}`);
  },

  '/storage': async (body) => {
    const page = await resolvePage(body);
    const value = await page.storage(body);
    return { ok: true, tab: page.id, value };
  },

  '/upload': async (body) => {
    const page = await resolvePage(body);
    return await page.upload(body);
  },

  '/pdf': async (body) => {
    const page = await resolvePage(body);
    return await page.pdf(body);
  },

  '/dialog': async (body) => {
    const page = await resolvePage(body);
    if (body.policy || body.beforeunloadPolicy) page.setDialogPolicy(body.policy, body.beforeunloadPolicy);
    if (body.peek) return { ok: true, tab: page.id, dialog: page.pendingDialog };
    return await page.dialog(body);
  },

  '/dialog/policy': async (body) => {
    const page = await resolvePage(body);
    return page.setDialogPolicy(body.policy, body.beforeunloadPolicy);
  },

  '/emulate': async (body) => {
    const page = await resolvePage(body);
    return await page.emulate(body);
  },

  '/devtools': async (body) => {
    const page = await resolvePage(body);
    return { ok: true, tab: page.id, url: page.devtoolsUrl(body.live ? liveBrowser.cdpOrigin : browser.cdpOrigin) };
  },

  '/downloads': async (body) => {
    const target = body.live ? liveBrowser : browser;
    return {
      ok: true,
      directory: body.live ? null : DOWNLOADS_DIR,
      managed: !body.live,
      downloads: target.downloads,
    };
  },

  '/trace/start': async () => {
    await browser.ensure();
    if (traceState.active) throw new Error('a trace is already running; stop it first');
    await browser.browserCdp.send('Tracing.start', {
      categories: 'devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing,toplevel,v8',
      transferMode: 'ReturnAsStream',
    });
    traceState.active = true;
    traceState.startedAt = new Date().toISOString();
    traceState.actions = [];
    return { ok: true, startedAt: traceState.startedAt };
  },

  '/trace/stop': async () => {
    if (!traceState.active) throw new Error('no trace is running; run "dshedge trace start" first');
    const startedAt = traceState.startedAt;
    const events = await collectTraceEvents(browser);
    const consoleEntries = [];
    const networkEntries = [];
    const errors = [];
    for (const page of browser.pages.values()) {
      for (const e of page.console) {
        consoleEntries.push({ tab: page.id, ...e });
        if (e.level === 'exception' || e.level === 'error') errors.push({ tab: page.id, ...e });
      }
      for (const e of page.network.values()) networkEntries.push({ tab: page.id, ...e });
    }
    const data = {
      app: 'dsh-edge-bridge',
      version: VERSION,
      startedAt,
      endedAt: new Date().toISOString(),
      durationMs: Date.now() - Date.parse(startedAt),
      actions: traceState.actions,
      console: consoleEntries,
      network: networkEntries,
      errors,
      traceEvents: events.slice(0, 5000),
      summary: {
        actionCount: traceState.actions.length,
        consoleCount: consoleEntries.length,
        networkCount: networkEntries.length,
        errorCount: errors.length,
        traceEventCount: events.length,
      },
    };
    const stamp = startedAt.replace(/[:.]/g, '-');
    const jsonPath = path.join(TRACES_DIR, `trace-${stamp}.json`);
    const htmlPath = path.join(TRACES_DIR, `trace-${stamp}.html`);
    fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2));
    fs.writeFileSync(htmlPath, traceViewHtml(data));
    traceState.active = false;
    traceState.startedAt = null;
    return { ok: true, json: jsonPath, html: htmlPath, summary: data.summary };
  },

  '/trace/show': async (body) => {
    const dir = TRACES_DIR;
    if (!body.file) {
      const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().reverse() : [];
      return { ok: true, traces: files.map((f) => ({ file: path.join(dir, f), name: f })) };
    }
    const file = path.resolve(body.file);
    if (path.dirname(file) !== path.resolve(dir)) throw new Error('trace file must be inside the bridge traces directory');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      ok: true,
      file,
      html: file.replace(/\.json$/i, '.html'),
      summary: data.summary,
      actions: data.actions.slice(0, 200),
      errors: (data.errors || []).slice(0, 100),
      startedAt: data.startedAt,
      endedAt: data.endedAt,
    };
  },

  '/cdp': async (body) => {
    if (!body.method) throw new Error('cdp needs method');
    if (body.tab === 'browser') {
      const target = body.live ? liveBrowser : browser;
      if (!target.browserCdp?.connected) await target.ensure();
      const result = await target.browserCdp.send(body.method, body.params || {}, {
        timeout: body.timeout ?? 60000,
        sessionId: body.sessionId,
      });
      return { ok: true, result };
    }
    const page = await resolvePage(body);
    const result = await page.cdp.send(body.method, body.params || {}, {
      timeout: body.timeout ?? 60000,
      sessionId: body.sessionId,
    });
    return { ok: true, result };
  },
};

function httpStatusFor(err) {
  if (err instanceof CdpError) {
    if (err.code === 'TIMEOUT') return 504;
    if (err.code === 'NOT_CONNECTED' || err.code === 'CLOSED') return 502;
    return 502;
  }
  if (/not found/i.test(err.message)) return 404;
  return 400;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${BRIDGE_PORT}`);

  if (url.pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      app: 'dsh-edge-bridge',
      version: VERSION,
      pid: process.pid,
      cdpPort: CDP_PORT,
      profile: PROFILE_DIR,
      edgeConnected: Boolean(browser.browserCdp?.connected),
      edge: browser.edgeInfo?.Browser || null,
      tabs: browser.pages.size,
      live: {
        connected: Boolean(liveBrowser.browserCdp?.connected),
        port: LIVE_CDP_PORT,
        profile: DAILY_PROFILE,
      },
    });
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const token = stateToken;
  if (req.headers['x-dsh-token'] !== token) {
    sendJson(res, 401, { ok: false, error: { message: 'invalid or missing x-dsh-token' } });
    return;
  }

  let body;
  try {
    body = req.method === 'POST' ? await readBody(req) : {};
  } catch (err) {
    sendJson(res, 400, { ok: false, error: { message: err.message } });
    return;
  }

  try {
    if (url.pathname === '/shutdown') {
      const closeEdge = Boolean(body.closeEdge);
      sendJson(res, 200, { ok: true, closing: true, closeEdge });
      setTimeout(async () => {
        try {
          if (closeEdge) await browser.closeBrowser();
        } catch {
          /* ignore */
        }
        try {
          const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
          if (s.pid === process.pid) fs.unlinkSync(STATE_FILE);
        } catch {
          /* ignore */
        }
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 1500);
      }, 100);
      return;
    }

    const handler = routes[url.pathname];
    if (!handler) {
      sendJson(res, 404, { ok: false, error: { message: `unknown endpoint: ${url.pathname}` } });
      return;
    }
    const started = Date.now();
    try {
      const result = await handler(body);
      if (traceState.active) {
        traceState.actions.push({
          at: new Date(started).toISOString(),
          path: url.pathname,
          ms: Date.now() - started,
          ok: true,
          args: summarizeBody(body),
        });
      }
      sendJson(res, 200, result);
    } catch (err) {
      if (traceState.active) {
        traceState.actions.push({
          at: new Date(started).toISOString(),
          path: url.pathname,
          ms: Date.now() - started,
          ok: false,
          error: err.message,
          args: summarizeBody(body),
        });
      }
      throw err;
    }
  } catch (err) {
    log('request failed', url.pathname, err.message);
    sendJson(res, httpStatusFor(err), {
      ok: false,
      error: {
        message: err.message,
        code: err.code,
        data: err.data,
      },
    });
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    log(`bridge port ${BRIDGE_PORT} already in use`);
    process.exit(2);
  }
  log('server error', err.message);
  process.exit(1);
});

server.listen(BRIDGE_PORT, '127.0.0.1', () => {
  const state = {
    app: 'dsh-edge-bridge',
    version: VERSION,
    pid: process.pid,
    port: BRIDGE_PORT,
    cdpPort: CDP_PORT,
    token: stateToken,
    profile: PROFILE_DIR,
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  log(`bridge listening on http://127.0.0.1:${BRIDGE_PORT} (cdp ${CDP_PORT}, profile ${PROFILE_DIR})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    log(`received ${signal}, exiting`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000);
  });
}
