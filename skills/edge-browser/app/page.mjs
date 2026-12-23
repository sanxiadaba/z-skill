// One attached browser tab: navigation, input, screenshots, console and network capture.

import fs from 'node:fs';
import path from 'node:path';

import { renderAxTree, formatSnapshotText, RefRegistry, staleRefError } from './snapshot.mjs';
import { stitchPngVertical, cropPngHeight } from './png.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SPECIAL_KEYS = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Esc: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  Insert: { key: 'Insert', code: 'Insert', vk: 45 },
  F1: { key: 'F1', code: 'F1', vk: 112 },
  F2: { key: 'F2', code: 'F2', vk: 113 },
  F3: { key: 'F3', code: 'F3', vk: 114 },
  F4: { key: 'F4', code: 'F4', vk: 115 },
  F5: { key: 'F5', code: 'F5', vk: 116 },
  F6: { key: 'F6', code: 'F6', vk: 117 },
  F7: { key: 'F7', code: 'F7', vk: 118 },
  F8: { key: 'F8', code: 'F8', vk: 119 },
  F9: { key: 'F9', code: 'F9', vk: 120 },
  F10: { key: 'F10', code: 'F10', vk: 121 },
  F11: { key: 'F11', code: 'F11', vk: 122 },
  F12: { key: 'F12', code: 'F12', vk: 123 },
};

const PUNCT_CODE = {
  '-': 'Minus',
  '=': 'Equal',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  ';': 'Semicolon',
  "'": 'Quote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  '`': 'Backquote',
};

export function formatRemoteObject(arg) {
  if (!arg) return 'undefined';
  if (Object.prototype.hasOwnProperty.call(arg, 'value')) {
    if (typeof arg.value === 'string') return arg.value;
    try {
      return JSON.stringify(arg.value);
    } catch {
      return String(arg.value);
    }
  }
  if (arg.unserializableValue !== undefined) return String(arg.unserializableValue);
  if (arg.preview) {
    if (arg.preview.description) return arg.preview.description;
    const props = (arg.preview.properties || [])
      .map((p) => `${p.name}: ${p.value ?? p.type}`)
      .join(', ');
    if (arg.preview.subtype === 'array') return `[${props}]`;
    return `{${props}}`;
  }
  return arg.description || arg.type || 'unknown';
}

function formatException(details) {
  const desc = details?.exception?.description;
  if (desc) return desc;
  const text = details?.text || 'JavaScript error';
  const where = details?.lineNumber !== undefined ? ` (line ${details.lineNumber + 1}:${(details.columnNumber ?? 0) + 1})` : '';
  return text + where;
}

// Build a page-context expression that evaluates to the selected element.
// Supported selectors: CSS, "text=...", "xpath=...", "role=", "label=",
// "placeholder=", "testid=", and shadow roots via ">>>".
export function selectorExpression(selector) {
  const raw = String(selector ?? '').trim();
  if (!raw) return 'null';
  if (raw.startsWith('xpath=')) {
    return `document.evaluate(${JSON.stringify(raw.slice(6))}, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue`;
  }
  if (raw.startsWith('text=')) {
    const text = raw.slice(5);
    return `(() => {
      const t = ${JSON.stringify(text)};
      const els = [...document.querySelectorAll('body *')];
      const exact = els.filter((e) => ((e.innerText || '').trim() === t));
      if (exact.length) return exact[exact.length - 1];
      const partial = els.filter((e) => ((e.innerText || '').includes(t)));
      partial.sort((a, b) => ((a.innerText || '').length - (b.innerText || '').length));
      return partial[0] || null;
    })()`;
  }
  if (raw.startsWith('role=')) {
    const role = raw.slice(5).trim().toLowerCase();
    const implicit = {
      button: 'button, input[type="button"], input[type="submit"], input[type="reset"], [role="button"]',
      link: 'a[href], [role="link"]',
      textbox:
        'textarea, input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"]):not([type="range"]):not([type="color"]):not([type="date"]), [role="textbox"]',
      searchbox: 'input[type="search"], [role="searchbox"]',
      checkbox: 'input[type="checkbox"], [role="checkbox"]',
      radio: 'input[type="radio"], [role="radio"]',
      combobox: 'select, [role="combobox"]',
      heading: 'h1, h2, h3, h4, h5, h6, [role="heading"]',
      listitem: 'li, [role="listitem"]',
      img: 'img, [role="img"]',
      tab: '[role="tab"]',
    };
    const css = implicit[role] || `[role=${JSON.stringify(role)}]`;
    return `document.querySelector(${JSON.stringify(css)})`;
  }
  if (raw.startsWith('label=')) {
    const t = raw.slice(6);
    return `(() => {
      const t = ${JSON.stringify(t)};
      const all = [...document.querySelectorAll('body *')];
      let el = all.find((e) => (e.getAttribute('aria-label') || '').trim() === t);
      if (!el) {
        const lab = [...document.querySelectorAll('label')].find((l) => (l.innerText || '').trim() === t);
        if (lab) el = lab.control || (lab.htmlFor ? document.getElementById(lab.htmlFor) : null);
      }
      if (!el) el = all.find((e) => (e.getAttribute('title') || '').trim() === t);
      return el || null;
    })()`;
  }
  if (raw.startsWith('placeholder=')) {
    const css = `[placeholder=${JSON.stringify(raw.slice(12))}]`;
    return `document.querySelector(${JSON.stringify(css)})`;
  }
  if (raw.startsWith('testid=')) {
    const t = raw.slice(7);
    const css = `[data-testid=${JSON.stringify(t)}], [data-test=${JSON.stringify(t)}]`;
    return `document.querySelector(${JSON.stringify(css)})`;
  }
  if (raw.includes('>>>')) {
    const parts = raw.split('>>>').map((s) => s.trim()).filter(Boolean);
    let expr = `document.querySelector(${JSON.stringify(parts[0])})`;
    for (let i = 1; i < parts.length; i++) {
      expr = `(${expr})?.shadowRoot?.querySelector(${JSON.stringify(parts[i])})`;
    }
    return expr;
  }
  return `document.querySelector(${JSON.stringify(raw)})`;
}

// Page-context actionability probe shared by selector-based and uid-based (objectId)
// targets. It resolves in order: existence → visible (display/visibility/rect) →
// enabled & not readonly → stable (scroll settled, two identical rect frames) →
// elementFromPoint hit in BOTH the document and the element's root node.
const ACTIONABLE_CHECK = `async function (el, opts) {
  if (!el) return { status: 'missing' };
  const rank = { attached: 0, visible: 1, enabled: 2, stable: 3, actionable: 4 }[opts.state] ?? 4;
  // rAF can be throttled in background/headless tabs; fall back to a short timer
  // so a stability probe never hangs, while still using real frames when available.
  const nextFrame = () => new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    requestAnimationFrame(finish);
    setTimeout(finish, 100);
  });
  const frames = async (n) => { for (let i = 0; i < n; i++) await nextFrame(); };
  const scrollSnapshot = () => {
    const out = [];
    let node = el;
    let guard = 0;
    while (node && guard++ < 30) {
      if (node === document) { out.push([window.scrollX, window.scrollY]); break; }
      if (typeof node.scrollTop === 'number') out.push([node.scrollLeft, node.scrollTop]);
      const root = node.getRootNode ? node.getRootNode() : null;
      node = node.parentNode || (root && root.host) || null;
    }
    return JSON.stringify(out);
  };
  const rectOf = () => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height, r.top, r.left, r.right, r.bottom]; };
  try {
    const cs0 = getComputedStyle(el);
    if (rank >= 1 && (cs0.display === 'none' || cs0.visibility !== 'visible')) return { status: 'hidden' };
    if (rank >= 2) {
      if (el.disabled === true || (el.closest && el.closest('[disabled]'))) return { status: 'disabled' };
      if (el.readOnly === true) return { status: 'readonly' };
    }
    if (rank >= 3) {
      try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); }
      catch { el.scrollIntoView({ block: 'center', inline: 'center' }); }
      await frames(2);
      let s1 = scrollSnapshot();
      for (let i = 0; i < 10; i++) {
        await frames(1);
        const s2 = scrollSnapshot();
        if (s1 === s2) break;
        s1 = s2;
      }
      const r1 = rectOf();
      await frames(1);
      const r2 = rectOf();
      if (JSON.stringify(r1) !== JSON.stringify(r2)) return { status: 'unstable' };
    } else {
      el.scrollIntoView({ block: 'center', inline: 'center' });
    }
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (rank >= 1 && (cs.display === 'none' || cs.visibility !== 'visible' || r.width <= 0 || r.height <= 0)) return { status: 'hidden' };
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    let rep = el;
    let guard = 0;
    while (rep && guard++ < 10) {
      const root = rep.getRootNode ? rep.getRootNode() : null;
      if (!root || root === document || !root.host) break;
      rep = root.host;
    }
    const root = el.getRootNode ? el.getRootNode() : document;
    const docHit = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
    const rootHit = root && root.elementFromPoint ? root.elementFromPoint(x, y) : null;
    const hits = (h, target) => {
      if (!h) return true;
      if (h === target) return true;
      if (target.contains && target.contains(h)) return true;
      if (h.contains && h.contains(target)) return true;
      return false;
    };
    const docOk = hits(docHit, rep);
    const rootOk = hits(rootHit, el);
    const covered = !docOk || !rootOk;
    const topTag = docHit ? docHit.tagName : (rootHit ? rootHit.tagName : null);
    if (covered && rank >= 4 && !opts.allowCovered) return { status: 'covered', covered: true, topTag, x, y };
    return {
      status: 'ok',
      info: {
        tag: el.tagName,
        id: el.id || '',
        cls: el.className ? String(el.className).slice(0, 120) : '',
        text: String(el.innerText || el.value || el.getAttribute('aria-label') || '').slice(0, 160),
        x, y, w: r.width, h: r.height,
        visible: true,
        covered,
        topTag,
      },
    };
  } catch (err) {
    return { status: 'error', message: err.message };
  }
}`;

function normalizeKey(name, modifiers) {
  const special = SPECIAL_KEYS[name] || SPECIAL_KEYS[name.charAt(0).toUpperCase() + name.slice(1)];
  if (special) return { ...special, text: special.text };

  const char = name;
  if (char.length !== 1) return { key: char, code: '', vk: 0 };
  const shift = Boolean(modifiers & 8);
  const letter = /[a-z]/i.test(char);
  const digit = /[0-9]/.test(char);
  const key = letter && shift ? char.toUpperCase() : char;
  const code = letter ? `Key${char.toUpperCase()}` : digit ? `Digit${char}` : PUNCT_CODE[char] || '';
  const vk = letter ? char.toUpperCase().charCodeAt(0) : digit ? char.charCodeAt(0) : 0;
  const hasCommandModifier = Boolean(modifiers & (1 | 2 | 4));
  const text = hasCommandModifier ? undefined : key;
  return { key, code, vk, text };
}

export class PageSession {
  constructor({ target, cdp, log, maxConsole, maxNetwork }) {
    this.id = target.id;
    this.target = target;
    this.cdp = cdp;
    this.log = log || (() => {});
    this.url = target.url || '';
    this.title = target.title || '';
    this.console = [];
    this.network = new Map();
    // Automation keeps the historical auto-accept; the daily/live profile is
    // switched to manual by the bridge before any page command runs.
    this.beforeunloadPolicy = 'auto-accept';
    this.maxConsole = Number(maxConsole ?? process.env.DSH_EDGE_MAX_CONSOLE ?? 3000);
    this.maxNetwork = Number(maxNetwork ?? process.env.DSH_EDGE_MAX_NETWORK ?? 3000);
    this.consoleDropped = 0;
    this.networkDropped = 0;
    this.dialogs = [];
    this.pendingDialog = null;
    this.dialogPolicy = 'dismiss';
    this.downloads = [];
    this.deviceMetrics = null;
    this.frameContexts = new Map();
    this.refs = new RefRegistry();
    this.connected = true;
    this.enabled = false;

    this.cdp.on('*', (method, params) => this.#onEvent(method, params));
    this.cdp.on('close', () => {
      this.connected = false;
    });
  }

  async enable() {
    if (this.enabled) return;
    await Promise.all([
      this.cdp.send('Page.enable'),
      this.cdp.send('Runtime.enable'),
      this.cdp.send('Log.enable'),
      this.cdp.send('DOM.enable'),
      this.cdp.send('Accessibility.enable'),
      this.cdp.send('Network.enable', {
        maxTotalBufferSize: 100 * 1024 * 1024,
        maxResourceBufferSize: 50 * 1024 * 1024,
      }),
    ]);
    await this.cdp.send('Page.setLifecycleEventsEnabled', { enabled: true }).catch(() => {});
    this.enabled = true;
  }

  #pushConsole(entry) {
    this.console.push(entry);
    if (this.console.length > this.maxConsole) {
      this.consoleDropped += this.console.length - this.maxConsole;
      this.console.splice(0, this.console.length - this.maxConsole);
    }
  }

  #pushNetwork(key, entry) {
    this.network.set(key, entry);
    if (this.network.size > this.maxNetwork) {
      const first = this.network.keys().next().value;
      this.network.delete(first);
      this.networkDropped += 1;
    }
  }

  #onEvent(method, params) {
    switch (method) {
      case 'Runtime.consoleAPICalled': {
        const text = (params.args || []).map(formatRemoteObject).join(' ');
        this.#pushConsole({
          at: Date.now(),
          level: params.type,
          text,
          args: (params.args || []).map((a) => ({
            type: a.type || '',
            subtype: a.subtype || null,
            value: Object.prototype.hasOwnProperty.call(a, 'value') ? a.value : null,
            description: a.description || a.preview?.description || null,
            preview: a.preview
              ? {
                  type: a.preview.type || '',
                  subtype: a.preview.subtype || null,
                  properties: (a.preview.properties || []).slice(0, 20).map((p) => ({
                    name: p.name,
                    type: p.type,
                    value: p.value ?? null,
                  })),
                }
              : null,
          })),
          url: params.stackTrace?.callFrames?.[0]?.url,
        });
        break;
      }
      case 'Runtime.exceptionThrown': {
        const d = params.exceptionDetails || {};
        this.#pushConsole({
          at: Date.now(),
          level: 'exception',
          text: formatException(d),
          args: [],
          url: d.url,
        });
        break;
      }
      case 'Log.entryAdded': {
        const e = params.entry || {};
        this.#pushConsole({
          at: Date.now(),
          level: e.level || 'log',
          text: e.text || '',
          args: [],
          url: e.url,
        });
        break;
      }
      case 'Network.requestWillBeSent': {
        const req = params.request || {};
        const entry = this.network.get(params.requestId) || { requestId: params.requestId, redirects: 0 };
        entry.url = req.url;
        entry.method = req.method;
        entry.resourceType = params.type;
        entry.at = Date.now();
        entry.requestHeaders = req.headers;
        entry.postData = req.postData;
        entry.initiator = params.initiator || null;
        entry.documentURL = params.documentURL || null;
        entry.frameId = params.frameId || null;
        if (params.redirectResponse) entry.redirects += 1;
        this.#pushNetwork(params.requestId, entry);
        break;
      }
      case 'Network.requestWillBeSentExtraInfo': {
        const entry = this.network.get(params.requestId);
        if (!entry) break;
        entry.requestHeadersExtra = params.headers || null;
        if (params.headersWithCookie) entry.headersWithCookie = params.headersWithCookie;
        break;
      }
      case 'Network.responseReceived': {
        const entry = this.network.get(params.requestId);
        if (!entry) break;
        const r = params.response || {};
        entry.status = r.status;
        entry.statusText = r.statusText;
        entry.mimeType = r.mimeType;
        entry.responseHeaders = r.headers;
        entry.fromDiskCache = r.fromDiskCache;
        entry.fromServiceWorker = r.fromServiceWorker;
        entry.protocol = r.protocol;
        entry.timing = r.timing || null;
        entry.securityDetails = r.securityDetails || null;
        break;
      }
      case 'Network.dataReceived': {
        const entry = this.network.get(params.requestId);
        if (!entry) break;
        entry.receivedDataLength = (entry.receivedDataLength || 0) + (params.dataLength || 0);
        entry.encodedDataLength = params.encodedDataLength ?? entry.encodedDataLength;
        entry.dataReceivedCount = (entry.dataReceivedCount || 0) + 1;
        break;
      }
      case 'Network.webSocketCreated': {
        const entry = {
          requestId: params.requestId,
          url: params.url,
          resourceType: 'websocket',
          webSocket: true,
          at: Date.now(),
          initiator: params.initiator || null,
          frames: [],
        };
        this.#pushNetwork(params.requestId, entry);
        break;
      }
      case 'Network.webSocketFrameSent':
      case 'Network.webSocketFrameReceived': {
        const entry = this.network.get(params.requestId);
        if (!entry) break;
        entry.frames = entry.frames || [];
        entry.frames.push({
          at: Date.now(),
          direction: method === 'Network.webSocketFrameSent' ? 'sent' : 'received',
          opcode: params.response?.opcode ?? null,
          mask: Boolean(params.response?.mask),
          payloadData: String(params.response?.payloadData ?? '').slice(0, 2000),
        });
        if (entry.frames.length > 200) entry.frames.splice(0, entry.frames.length - 200);
        break;
      }
      case 'Network.webSocketClosed': {
        const entry = this.network.get(params.requestId);
        if (!entry) break;
        entry.closed = true;
        entry.closedAt = Date.now();
        break;
      }
      case 'Network.loadingFinished': {
        const entry = this.network.get(params.requestId);
        if (!entry) break;
        entry.encodedDataLength = params.encodedDataLength;
        entry.done = true;
        break;
      }
      case 'Network.loadingFailed': {
        const entry = this.network.get(params.requestId);
        if (!entry) break;
        entry.failed = params.errorText;
        entry.done = true;
        break;
      }
      case 'Page.frameNavigated': {
        const frame = params.frame || {};
        if (frame.id) this.frameContexts.delete(frame.id);
        if (!frame.parentId) {
          // A new top-level document invalidates every snapshot ref. This event fires
          // for navigate(), in-page link clicks, back/forward and reload alike.
          this.refs.beginDocument();
          this.url = frame.url || this.url;
          if (frame.name) this.title = frame.name;
        }
        break;
      }
      case 'Runtime.executionContextDestroyed': {
        for (const [frameId, contextId] of this.frameContexts) {
          if (contextId === params.executionContextId) this.frameContexts.delete(frameId);
        }
        break;
      }
      case 'Page.javascriptDialogOpening': {
        const dialog = {
          at: Date.now(),
          type: params.type,
          message: params.message,
          defaultPrompt: params.defaultPrompt,
          url: params.url,
        };
        this.dialogs.push(dialog);
        this.pendingDialog = dialog;
        const policy = this.dialogPolicy;
        // beforeunload is special: the daily/live profile must never silently
        // discard unsaved form input, so its default is manual. Automation keeps
        // the historical auto-accept to avoid cancelling navigations.
        const isBeforeUnload = dialog.type === 'beforeunload';
        const effective = isBeforeUnload ? this.beforeunloadPolicy : policy;
        const shouldHandle = isBeforeUnload
          ? effective === 'auto-accept'
          : policy === 'accept' || policy === 'dismiss';
        const autoAccept = isBeforeUnload ? effective === 'auto-accept' : policy === 'accept';
        if (shouldHandle) {
          this.cdp
            .send('Page.handleJavaScriptDialog', {
              accept: autoAccept,
              promptText: dialog.defaultPrompt || '',
            })
            .catch(() => {});
        }
        break;
      }
      case 'Page.javascriptDialogClosed': {
        this.pendingDialog = null;
        break;
      }
      default:
        break;
    }
  }

  assertNoDialog() {
    if (this.pendingDialog) {
      const d = this.pendingDialog;
      const hint =
        d.type === 'beforeunload'
          ? 'This beforeunload dialog was NOT auto-accepted: accepting it discards unsaved form input (DATA LOSS). ' +
            'Run "dshedge dialog --accept" only after confirming no unsaved input, or "--dismiss" to cancel navigation.'
          : 'run "dshedge dialog --accept" or "dshedge dialog --dismiss" first';
      throw new Error(
        `a JavaScript ${d.type} dialog is open ("${String(d.message).slice(0, 120)}"); ` + hint,
      );
    }
  }

  async frames() {
    const { frameTree } = await this.cdp.send('Page.getFrameTree');
    const out = [];
    const walk = (node, parentId = null, depth = 0) => {
      if (!node?.frame) return;
      out.push({
        id: node.frame.id,
        parentId,
        depth,
        url: node.frame.url || '',
        name: node.frame.name || '',
        securityOrigin: node.frame.securityOrigin || '',
        mimeType: node.frame.mimeType || '',
      });
      for (const child of node.childFrames || []) walk(child, node.frame.id, depth + 1);
    };
    walk(frameTree);
    return out;
  }

  async resolveFrame(ref) {
    const frames = await this.frames();
    if (!ref) return frames[0];
    const exact = frames.find((f) => f.id === ref);
    const hit = exact || frames.find((f) => (f.url || '').includes(String(ref)) || (f.name || '').includes(String(ref)));
    if (!hit) {
      const available = frames.map((f) => `${f.id.slice(0, 8)}:${f.name || f.url}`).join(' | ');
      throw new Error(`frame not found: ${ref}. Available: ${available}`);
    }
    return hit;
  }

  async #contextId(frame) {
    if (!frame) return undefined;
    const resolved = await this.resolveFrame(frame);
    let contextId = this.frameContexts.get(resolved.id);
    if (!contextId) {
      const world = await this.cdp.send('Page.createIsolatedWorld', {
        frameId: resolved.id,
        worldName: 'dsh',
      });
      contextId = world.executionContextId;
      this.frameContexts.set(resolved.id, contextId);
    }
    return contextId;
  }

  // Viewport offset of an iframe's document within its parent viewport. Mouse
  // events are dispatched in top-viewport coordinates, while an in-frame rect
  // is relative to the iframe's own viewport.
  async #frameOffset(frame) {
    if (!frame) return { x: 0, y: 0 };
    try {
      const resolved = await this.resolveFrame(frame);
      // Cross-origin frames cannot be matched via contentWindow; match the
      // iframe element by its src URL from the top document instead.
      const url = resolved.url || '';
      const offset = await this.evaluate(`(() => {
        const u = ${JSON.stringify(url)};
        for (const f of [...document.querySelectorAll('iframe')]) {
          const src = f.getAttribute('src') || '';
          if (u && (src.includes(u) || (f.src || '').includes(u))) {
            const r = f.getBoundingClientRect();
            return { x: r.left, y: r.top };
          }
        }
        return { x: 0, y: 0 };
      })()`, { awaitPromise: false });
      return offset && Number.isFinite(offset.x) ? offset : { x: 0, y: 0 };
    } catch {
      return { x: 0, y: 0 };
    }
  }

  async evaluate(expression, opts = {}) {
    this.assertNoDialog();
    const params = {
      expression,
      returnByValue: opts.returnByValue !== false,
      awaitPromise: opts.awaitPromise !== false,
      userGesture: true,
      includeCommandLineAPI: true,
      allowUnsafeEvalBlockedByCSP: true,
    };
    if (opts.frame) {
      params.contextId = await this.#contextId(opts.frame);
    }
    const res = await this.cdp.send('Runtime.evaluate', params, { timeout: opts.timeout ?? 60000 });
    if (res.exceptionDetails) throw new Error(formatException(res.exceptionDetails));
    const r = res.result;
    if (!r) return undefined;
    if (r.type === 'undefined') return undefined;
    if (Object.prototype.hasOwnProperty.call(r, 'value')) return r.value;
    return formatRemoteObject(r);
  }

  async getTitle() {
    return this.evaluate('document.title', { awaitPromise: false });
  }

  async waitForLoad(timeout = 30000) {
    const deadline = Date.now() + timeout;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        const state = await this.evaluate('document.readyState', { awaitPromise: false, timeout: 5000 });
        if (state === 'complete') {
          await sleep(120);
          return true;
        }
      } catch (err) {
        lastError = err;
      }
      await sleep(100);
    }
    throw new Error(`navigation did not reach readyState=complete in ${timeout}ms${lastError ? ` (${lastError.message})` : ''}`);
  }

  async documentInfo() {
    return this.evaluate(
      `({ href: location.href, ready: document.readyState, origin: performance.timeOrigin })`,
      { awaitPromise: false, timeout: 5000 },
    );
  }

  async waitForDocumentChange(before, timeout = 30000) {
    if (!before) return this.waitForLoad(timeout);
    const deadline = Date.now() + timeout;
    let last = null;
    while (Date.now() < deadline) {
      try {
        const now = await this.documentInfo();
        last = now;
        const changed = now.origin !== before.origin || now.href !== before.href;
        if (changed && now.ready === 'complete') {
          await sleep(100);
          return true;
        }
      } catch {
        /* execution context can disappear while navigating */
      }
      await sleep(100);
    }
    throw new Error(
      `navigation did not commit/build a new document in ${timeout}ms (last: ${last ? `${last.href} ${last.ready}` : 'unavailable'})`,
    );
  }

  async navigate(url, { wait = true, timeout = 30000, referrer } = {}) {
    this.assertNoDialog();
    const before = wait ? await this.documentInfo().catch(() => null) : null;
    const res = await this.cdp.send('Page.navigate', { url, referrer });
    if (res.errorText) throw new Error(`navigation failed: ${res.errorText}`);
    if (res.isDownload) {
      this.log(`download started from ${url}`);
      return { tab: this.id, url, isDownload: true };
    }
    if (wait) await this.waitForDocumentChange(before, timeout);
    await sleep(50);
    this.url = (await this.evaluate('location.href', { awaitPromise: false }).catch(() => url)) || url;
    this.title = (await this.getTitle().catch(() => '')) || '';
    return { tab: this.id, url: this.url, title: this.title, frameId: res.frameId };
  }

  async history() {
    const h = await this.cdp.send('Page.getNavigationHistory');
    return {
      currentIndex: h.currentIndex,
      entries: (h.entries || []).map((e, index) => ({
        index,
        id: e.id,
        url: e.url,
        title: e.title,
        transitionType: e.transitionType,
      })),
    };
  }

  async goHistory(delta, { wait = true, timeout = 30000 } = {}) {
    this.assertNoDialog();
    const h = await this.cdp.send('Page.getNavigationHistory');
    const index = h.currentIndex + delta;
    const entry = (h.entries || [])[index];
    if (!entry) throw new Error(delta < 0 ? 'no previous history entry' : 'no next history entry');
    const before = wait ? await this.documentInfo().catch(() => null) : null;
    await this.cdp.send('Page.navigateToHistoryEntry', { entryId: entry.id });
    if (wait) await this.waitForDocumentChange(before, timeout);
    await sleep(50);
    this.url = (await this.evaluate('location.href', { awaitPromise: false }).catch(() => entry.url)) || entry.url;
    this.title = (await this.getTitle().catch(() => entry.title)) || entry.title || '';
    return { tab: this.id, url: this.url, title: this.title, index, entries: h.entries.length };
  }

  async back(opts) {
    return this.goHistory(-1, opts);
  }

  async forward(opts) {
    return this.goHistory(1, opts);
  }

  async reload({ ignoreCache = false, wait = true, timeout = 30000 } = {}) {
    this.assertNoDialog();
    const before = wait ? await this.documentInfo().catch(() => null) : null;
    await this.cdp.send('Page.reload', { ignoreCache });
    if (wait) await this.waitForDocumentChange(before, timeout);
    await sleep(50);
    this.url = (await this.evaluate('location.href', { awaitPromise: false }).catch(() => this.url)) || this.url;
    this.title = (await this.getTitle().catch(() => this.title)) || this.title || '';
    return { tab: this.id, url: this.url, title: this.title, reloaded: true, ignoreCache };
  }

  async elementInfo(selector, { scroll = true, frame } = {}) {
    const expr = selectorExpression(selector);
    return this.evaluate(`(() => {
      const el = ${expr};
      if (!el) return null;
      if (${scroll ? 'true' : 'false'}) el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      const root = el.getRootNode ? el.getRootNode() : document;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const docHit = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
      const rootHit = root && root.elementFromPoint ? root.elementFromPoint(x, y) : null;
      const hits = (h, target) => {
        if (!h) return true;
        if (h === target) return true;
        if (target.contains && target.contains(h)) return true;
        if (h.contains && h.contains(target)) return true;
        return false;
      };
      let rep = el;
      let guard = 0;
      while (rep && guard++ < 10) {
        const nr = rep.getRootNode ? rep.getRootNode() : null;
        if (!nr || nr === document || !nr.host) break;
        rep = nr.host;
      }
      const covered = !hits(docHit, rep) || !hits(rootHit, el);
      const top = docHit || rootHit;
      return {
        tag: el.tagName,
        id: el.id || '',
        cls: el.className ? String(el.className).slice(0, 120) : '',
        text: String(el.innerText || el.value || el.getAttribute('aria-label') || '').slice(0, 160),
        x, y, w: r.width, h: r.height,
        visible: r.width > 0 && r.height > 0,
        covered,
        topTag: top ? top.tagName : null,
      };
    })()`, { frame });
  }

  // Resolve a selector or snapshot uid into a target the actionability probe can use.
  // A uid is bound to a CDP backendNodeId and resolved through the standard
  // DOM.resolveNode; generation checks make stale uids fail loudly.
  async #resolveTarget({ selector, uid } = {}) {
    if (uid !== undefined && uid !== null && uid !== '') {
      const key = String(uid);
      const ref = this.refs.get(key);
      if (!ref) throw staleRefError(key, this.refs.generation);
      let resolved;
      try {
        resolved = await this.cdp.send('DOM.resolveNode', { backendNodeId: ref.backendNodeId });
      } catch {
        throw staleRefError(key, this.refs.generation);
      }
      if (!resolved?.object?.objectId) throw staleRefError(key, this.refs.generation);
      return { kind: 'object', objectId: resolved.object.objectId, label: key, uid: key };
    }
    if (selector) return { kind: 'selector', expr: selectorExpression(selector), label: String(selector) };
    return { kind: 'none' };
  }

  #checkTarget(target, opts, timeout) {
    const config = {
      functionDeclaration: `async function (opts) { return (${ACTIONABLE_CHECK})(this, opts); }`,
      arguments: [{ value: opts }],
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    };
    if (target.kind === 'object') {
      return this.cdp
        .send('Runtime.callFunctionOn', { ...config, objectId: target.objectId }, { timeout })
        .then((res) => {
          if (res.exceptionDetails) throw new Error(formatException(res.exceptionDetails));
          return res.result?.value;
        });
    }
    return this.evaluate(`(${ACTIONABLE_CHECK})(${target.expr}, ${JSON.stringify(opts)})`, {
      awaitPromise: true,
      timeout,
      frame: opts.frame,
    });
  }

  // Re-resolve the target on an interval until it reaches the requested state:
  // attached < visible < enabled < stable < actionable (the default).
  async resolveActionable(target, { timeout = 5000, state = 'actionable', allowCovered = false, frame } = {}) {
    const deadline = Date.now() + timeout;
    let last = null;
    for (;;) {
      const remaining = Math.max(50, deadline - Date.now());
      // Do not let the actionability deadline shrink the per-probe CDP
      // timeout below a usable floor: a slow but healthy evaluate would
      // otherwise fail with a bare timeout instead of the real state
      // (e.g. "covered") on the final iteration.
      const probeTimeout = Math.min(Math.max(remaining, 1000), 8000);
      last = await this.#checkTarget(target, { state, allowCovered, frame }, probeTimeout);
      if (last?.status === 'ok') return last.info;
      if (Date.now() >= deadline) break;
      await sleep(Math.min(100, Math.max(20, deadline - Date.now())));
    }
    const label = target.label;
    if (last?.status === 'missing') throw new Error(`element not found: ${label}`);
    if (last?.status === 'hidden') throw new Error(`element is not visible: ${label}`);
    if (last?.status === 'disabled') throw new Error(`element is disabled: ${label}`);
    if (last?.status === 'readonly') throw new Error(`element is readonly: ${label}`);
    if (last?.status === 'covered') throw new Error(`element is covered by ${last.topTag || 'another element'}: ${label}`);
    if (last?.status === 'unstable') throw new Error(`element did not stabilize: ${label}`);
    throw new Error(`element is not actionable: ${label}${last?.message ? ` (${last.message})` : ''}`);
  }

  // Read-only uid resolution (used by POST /snapshot with {uid} to verify a ref
  // maps to a live DOM node before any click is wired to it).
  async describeUid(uid) {
    const target = await this.#resolveTarget({ uid });
    const res = await this.cdp.send('Runtime.callFunctionOn', {
      objectId: target.objectId,
      functionDeclaration: `function () {
        const el = this;
        return {
          tag: el.tagName || '',
          id: el.id || '',
          text: String(el.innerText || el.value || el.getAttribute?.('aria-label') || '').slice(0, 160),
          connected: el.isConnected !== false,
        };
      }`,
      returnByValue: true,
      userGesture: true,
    });
    return { ok: true, tab: this.id, uid: target.uid, generation: this.refs.generation, element: res.result?.value || null };
  }

  #readExpectValues(target, frame) {
    const read = (el) => ({
      text: String(el?.innerText || el?.textContent || '').trim(),
      value: el && el.value !== undefined ? String(el.value) : null,
      visible: Boolean(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0),
    });
    if (target.kind === 'object') {
      return this.cdp
        .send('Runtime.callFunctionOn', {
          objectId: target.objectId,
          functionDeclaration: `function () { const el = this; return {
            text: String(el?.innerText || el?.textContent || '').trim(),
            value: el && el.value !== undefined ? String(el.value) : null,
            visible: Boolean(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0)
          }; }`,
          returnByValue: true,
          userGesture: true,
        })
        .then((res) => res.result?.value);
    }
    return this.evaluate(`(() => { const el = ${target.expr}; return (${read.toString()})(el); })()`, {
      awaitPromise: false,
      frame,
    });
  }

  // Retrying expectation: waits for the element to be visible, then polls until
  // text/value assertions hold. Reuses resolveActionable so failures get the
  // same actionability diagnostics, and reports expected vs actual clearly.
  async expect({ selector, uid, text, value, visible = false, timeout = 5000, frame } = {}) {
    const target = await this.#resolveTarget({ selector, uid });
    if (target.kind === 'none') throw new Error('expect needs a selector or uid');
    await this.resolveActionable(target, { timeout, state: visible ? 'visible' : 'attached', frame });
    const deadline = Date.now() + timeout;
    let actual = null;
    for (;;) {
      actual = await this.#readExpectValues(target, frame);
      const textOk = text === undefined || String(actual?.text ?? '').includes(String(text));
      const valueOk = value === undefined || String(actual?.value ?? '') === String(value);
      if (textOk && valueOk) {
        return { ok: true, tab: this.id, target: target.label, text: actual?.text, value: actual?.value, visible: actual?.visible };
      }
      if (Date.now() >= deadline) break;
      await sleep(100);
    }
    const expected = [text !== undefined ? `text containing "${text}"` : null, value !== undefined ? `value "${value}"` : null]
      .filter(Boolean)
      .join(' and ');
    throw new Error(
      `expect failed for ${target.label}: expected ${expected || 'visible element'}, ` +
        `got text "${String(actual?.text ?? '').slice(0, 200)}", value "${String(actual?.value ?? '').slice(0, 200)}" after ${timeout}ms`,
    );
  }

  async click({ selector, uid, x, y, button = 'left', count = 1, modifiers = 0, force = false, allowCovered = false, timeout = 5000, frame } = {}) {
    this.assertNoDialog();
    let info = null;
    const target = await this.#resolveTarget({ selector, uid });
    if (target.kind !== 'none') {
      // --force keeps the JS el.click() path but still requires visibility.
      // --allow-covered uses a coordinate click and ignores occlusion.
      info = await this.resolveActionable(target, {
        timeout,
        state: force ? 'visible' : 'actionable',
        allowCovered: !force && allowCovered,
        frame,
      });
      if (force) {
        if (target.kind === 'object') {
          await this.cdp.send('Runtime.callFunctionOn', {
            objectId: target.objectId,
            functionDeclaration: `function () { if (typeof this.click !== 'function') throw new Error('uid target has no click()'); this.click(); return true; }`,
            returnByValue: true,
            userGesture: true,
          });
        } else {
          await this.evaluate(`(() => { const el = ${target.expr}; el.click(); return true; })()`, { frame });
        }
        return { ok: true, forced: true, tab: this.id, element: info };
      }
      x = info.x;
      y = info.y;
    }
    if (typeof x !== 'number' || typeof y !== 'number') throw new Error('click needs a selector or x/y coordinates');
    if (frame && info) {
      const offset = await this.#frameOffset(frame);
      x += offset.x;
      y += offset.y;
      info.frameOffset = offset;
    }
    // Make sure input events reach this tab in a visible multi-tab window, and
    // use integer viewport pixels (Edge ignores sub-pixel input coordinates).
    await this.cdp.send('Page.bringToFront').catch(() => {});
    x = Math.round(x);
    y = Math.round(y);
    try {
      await this.cdp.send(
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x, y, button: 'none', modifiers },
        { timeout: 8000 },
      );
      for (let i = 1; i <= count; i++) {
        await this.cdp.send(
          'Input.dispatchMouseEvent',
          { type: 'mousePressed', x, y, button, modifiers, clickCount: i },
          { timeout: 8000 },
        );
        await this.cdp.send(
          'Input.dispatchMouseEvent',
          { type: 'mouseReleased', x, y, button, modifiers, clickCount: i },
          { timeout: 8000 },
        );
      }
    } catch (err) {
      if (err.code === 'TIMEOUT' && this.pendingDialog) {
        return { ok: true, tab: this.id, x, y, button, element: info, dialogPending: true };
      }
      throw err;
    }
    return { ok: true, tab: this.id, x, y, button, element: info };
  }

  async hover({ selector, uid, x, y, modifiers = 0, allowCovered = false, timeout = 5000, frame } = {}) {
    this.assertNoDialog();
    let info = null;
    const target = await this.#resolveTarget({ selector, uid });
    if (target.kind !== 'none') {
      info = await this.resolveActionable(target, { timeout, allowCovered, frame });
      x = info.x;
      y = info.y;
    }
    if (typeof x !== 'number' || typeof y !== 'number') throw new Error('hover needs a selector or x/y coordinates');
    if (frame && info) {
      const offset = await this.#frameOffset(frame);
      x += offset.x;
      y += offset.y;
    }
    await this.cdp.send('Page.bringToFront').catch(() => {});
    x = Math.round(x);
    y = Math.round(y);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', modifiers });
    return { ok: true, tab: this.id, x, y, element: info };
  }

  async type({ selector, uid, text = '', clear = false, submit = false, delay = 0, allowCovered = false, timeout = 5000, frame } = {}) {
    this.assertNoDialog();
    const target = await this.#resolveTarget({ selector, uid });
    if (target.kind !== 'none') {
      await this.resolveActionable(target, { timeout, allowCovered, frame });
      const focus = async () => {
        if (target.kind === 'object') {
          await this.cdp.send('Runtime.callFunctionOn', {
            objectId: target.objectId,
            functionDeclaration: `function () {
              this.focus();
              try { if (this.select) this.select(); } catch { /* number/date inputs reject select() */ }
              return true;
            }`,
            returnByValue: true,
            userGesture: true,
          });
        } else {
          await this.evaluate(`(() => {
            const el = ${target.expr};
            el.focus();
            try { if (el.select) el.select(); } catch { /* number/date inputs reject select() */ }
            return true;
          })()`, { frame });
        }
      };
      await focus();
    }
    if (clear) {
      await this.press('Control+a');
      await this.press('Backspace');
    }
    if (delay > 0) {
      for (const ch of text) {
        await this.cdp.send('Input.insertText', { text: ch });
        await sleep(delay);
      }
    } else {
      await this.cdp.send('Input.insertText', { text });
    }
    if (submit) await this.press('Enter');
    return { ok: true, tab: this.id, length: text.length, submitted: Boolean(submit) };
  }

  async press(keys) {
    this.assertNoDialog();
    const list = Array.isArray(keys) ? keys : [keys];
    for (const combo of list) await this.#pressCombo(String(combo));
    return { ok: true, tab: this.id, keys: list };
  }

  async #pressCombo(combo) {
    const parts = combo.split('+').filter((p) => p.length > 0);
    let modifiers = 0;
    while (parts.length > 1) {
      const head = parts[0].toLowerCase();
      if (head === 'alt') modifiers |= 1;
      else if (head === 'ctrl' || head === 'control') modifiers |= 2;
      else if (head === 'meta' || head === 'cmd' || head === 'command' || head === 'win') modifiers |= 4;
      else if (head === 'shift') modifiers |= 8;
      else break;
      parts.shift();
    }
    if (!parts.length) throw new Error(`invalid key combo: ${combo}`);
    const def = normalizeKey(parts.join('+'), modifiers);
    const base = {
      modifiers,
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.vk,
      nativeVirtualKeyCode: def.vk,
    };
    const down = { ...base, type: def.text !== undefined ? 'keyDown' : 'rawKeyDown' };
    if (def.text !== undefined) {
      down.text = def.text;
      down.unmodifiedText = def.text;
    }
    await this.cdp.send('Input.dispatchKeyEvent', down);
    await this.cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
    await sleep(20);
  }

  async scroll({ x, y, deltaX = 0, deltaY = 0, selector, frame } = {}) {
    this.assertNoDialog();
    if (selector) {
      const info = await this.elementInfo(selector, { frame });
      if (!info) throw new Error(`element not found: ${selector}`);
      x = info.x;
      y = info.y;
    }
    if (typeof x !== 'number' || typeof y !== 'number') {
      const vp = await this.evaluate('({ x: innerWidth / 2, y: innerHeight / 2 })', { awaitPromise: false });
      x = vp.x;
      y = vp.y;
    }
    await this.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX,
      deltaY,
    });
    return { ok: true, tab: this.id, x, y, deltaX, deltaY };
  }

  async waitFor({ selector, uid, fn, timeout = 15000, interval = 150, frame } = {}) {
    if (uid !== undefined && uid !== null && uid !== '') {
      const target = await this.#resolveTarget({ uid });
      const deadline = Date.now() + timeout;
      for (;;) {
        try {
          const res = await this.cdp.send('Runtime.callFunctionOn', {
            objectId: target.objectId,
            functionDeclaration: `function () { return this && this.isConnected !== false; }`,
            returnByValue: true,
          }, { timeout: 3000 });
          if (res.result?.value === true) {
            return { ok: true, tab: this.id, uid: target.uid, elapsed: timeout - (deadline - Date.now()) };
          }
        } catch {
          /* detached node; keep polling */
        }
        if (Date.now() >= deadline) break;
        await sleep(interval);
      }
      throw new Error(`wait for uid ${target.uid} timed out after ${timeout}ms`);
    }
    const deadline = Date.now() + timeout;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        if (selector) {
          const ok = await this.evaluate(`Boolean(${selectorExpression(selector)})`, {
            awaitPromise: false,
            timeout: 5000,
            frame,
          });
          if (ok) return { ok: true, tab: this.id, selector, elapsed: timeout - (deadline - Date.now()) };
        } else if (fn) {
          const trimmed = fn.trim();
          const callable = trimmed.includes('=>') || trimmed.startsWith('function') || trimmed.startsWith('async');
          const expr = callable ? `Boolean((${trimmed})())` : `Boolean(${trimmed})`;
          const ok = await this.evaluate(expr, { awaitPromise: true, timeout: 5000, frame });
          if (ok) return { ok: true, tab: this.id, fn, elapsed: timeout - (deadline - Date.now()) };
        } else {
          throw new Error('wait needs a selector or fn');
        }
      } catch (err) {
        lastError = err;
      }
      await sleep(interval);
    }
    throw new Error(`wait timed out after ${timeout}ms${lastError ? ` (${lastError.message})` : ''}`);
  }

  async screenshot({ file, fullPage = false, format = 'png', quality, selector, clip } = {}) {
    this.assertNoDialog();
    let width;
    let height;
    let warning;
    let res;
    const previousMetrics = this.deviceMetrics;

    if (fullPage && !selector && !this.live) {
      const metrics = await this.cdp.send('Page.getLayoutMetrics');
      const size = metrics.cssContentSize || metrics.contentSize;
      const vp = await this.evaluate('({ width: innerWidth, height: innerHeight })', { awaitPromise: false });
      width = Math.max(Math.ceil(size.width), vp.width);
      const fullHeight = Math.ceil(size.height);

      if (fullHeight <= vp.height + 1) {
        res = await this.cdp.send('Page.captureScreenshot', { format, fromSurface: true }, { timeout: 20000 });
        width = vp.width;
        height = vp.height;
      } else {
        if (fullHeight <= 16384) {
          await this.cdp.send('Emulation.setDeviceMetricsOverride', {
            width,
            height: fullHeight,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await sleep(200);
          try {
            res = await this.cdp.send('Page.captureScreenshot', { format, fromSurface: true }, { timeout: 20000 });
            height = fullHeight;
          } finally {
            if (previousMetrics) {
              await this.cdp.send('Emulation.setDeviceMetricsOverride', previousMetrics).catch(() => {});
            } else {
              await this.cdp
                .send('Emulation.setDeviceMetricsOverride', {
                  width: vp.width,
                  height: vp.height,
                  deviceScaleFactor: 1,
                  mobile: false,
                })
                .catch(() => {});
              await this.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
            }
          }
        } else {
          // Beyond the GPU 16384px texture cap: capture viewport-sized segments
          // by scrolling and stitch the PNGs locally. fixed/sticky elements are
          // painted in every segment and therefore repeat in the result (no dedup);
          // this is a known limitation, surfaced in the warning below.
          if (format !== 'png') throw new Error('full-page screenshots taller than 16384px require PNG format');
          const originalY = await this.evaluate('window.scrollY', { awaitPromise: false });
          const segments = [];
          const segmentHeight = Math.max(200, Math.floor(vp.height));
          try {
            for (let y = 0; y < fullHeight; y += segmentHeight) {
              await this.evaluate(`window.scrollTo(0, ${y})`, { awaitPromise: false });
              await sleep(80);
              let shot;
              for (let attempt = 0; ; attempt += 1) {
                try {
                  shot = await this.cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, { timeout: 20000 });
                  break;
                } catch (error) {
                  // Headless Edge occasionally stalls one viewport segment;
                  // retry once before failing the stitched screenshot.
                  if (attempt >= 1 || error?.code !== 'TIMEOUT') throw error;
                  await sleep(250);
                }
              }
              segments.push(Buffer.from(shot.data, 'base64'));
            }
          } finally {
            await this.evaluate(`window.scrollTo(0, ${Number(originalY) || 0})`, { awaitPromise: false }).catch(() => {});
          }
          const stitched = cropPngHeight(stitchPngVertical(segments), fullHeight);
          res = { data: stitched.toString('base64') };
          height = fullHeight;
          width = vp.width;
          warning = 'page taller than 16384px: captured in scroll segments and stitched; sticky/fixed elements may repeat';
        }
      }
    } else {
      if (this.live && fullPage && !selector) {
        // Do not resize the user's real tab with emulation; capture a clipped surface.
        const metrics = await this.cdp.send('Page.getLayoutMetrics');
        const size = metrics.cssContentSize || metrics.contentSize;
        const fullHeight = Math.ceil(size.height);
        const targetHeight = Math.min(fullHeight, 16384);
        if (targetHeight < fullHeight) {
          warning = `page is ${fullHeight}px tall; live mode clips to ${targetHeight}px to avoid resizing the real tab`;
        }
        clip = { x: 0, y: 0, width: Math.ceil(size.width), height: targetHeight, scale: 1 };
        width = clip.width;
        height = clip.height;
      } else if (selector) {
        const rect = await this.evaluate(`(() => {
          const el = ${selectorExpression(selector)};
          if (!el) return null;
          el.scrollIntoView({ block: 'center', inline: 'center' });
          const r = el.getBoundingClientRect();
          return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };
        })()`);
        if (!rect) throw new Error(`element not found: ${selector}`);
        clip = { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 };
        width = Math.ceil(rect.width);
        height = Math.ceil(rect.height);
      } else {
        const vp = await this.evaluate('({ width: innerWidth, height: innerHeight })', { awaitPromise: false });
        width = vp.width;
        height = vp.height;
      }

      if (clip) {
        clip = {
          x: Math.max(0, Math.round(clip.x)),
          y: Math.max(0, Math.round(clip.y)),
          width: Math.round(clip.width),
          height: Math.round(clip.height),
          scale: 1,
        };
        if (clip.width <= 0 || clip.height <= 0) {
          clip = undefined;
          width = undefined;
          height = undefined;
        }
      }

      const params = { format, fromSurface: true, captureBeyondViewport: Boolean(clip) };
      if (quality !== undefined && format === 'jpeg') params.quality = quality;
      if (clip) params.clip = clip;

      try {
        res = await this.cdp.send('Page.captureScreenshot', params, { timeout: 20000 });
      } catch (err) {
        if (err.code !== 'TIMEOUT') throw err;
        // Edge occasionally hangs on clipped captures; a viewport capture still succeeds.
        res = await this.cdp.send('Page.captureScreenshot', { format, fromSurface: true }, { timeout: 20000 });
        warning = 'clipped screenshot timed out; captured the visible viewport instead';
        width = undefined;
        height = undefined;
      }
    }

    const buf = Buffer.from(res.data, 'base64');
    let outPath = file;
    if (!outPath && this.defaultScreenshotPath) {
      outPath = this.defaultScreenshotPath();
      if (format !== 'png') outPath = outPath.replace(/\.png$/i, `.${format}`);
    }
    if (!outPath) outPath = path.join(process.cwd(), `screenshot-${Date.now()}.${format}`);
    outPath = path.resolve(outPath);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buf);
    return {
      ok: true,
      tab: this.id,
      path: outPath,
      bytes: buf.length,
      width,
      height,
      url: this.url,
      title: this.title,
      ...(warning ? { warning } : {}),
    };
  }

  async getHtml({ selector, outer = true, frame } = {}) {
    const expr = selector
      ? `(() => { const el = ${selectorExpression(selector)}; return el ? (${outer ? 'el.outerHTML' : 'el.innerHTML'}) : null; })()`
      : 'document.documentElement.outerHTML';
    const html = await this.evaluate(expr, { awaitPromise: false, frame });
    if (html == null) throw new Error(`element not found: ${selector}`);
    return { ok: true, tab: this.id, html: String(html).slice(0, 500000), length: String(html).length };
  }

  async getText({ selector, frame } = {}) {
    const expr = selector
      ? `(() => { const el = ${selectorExpression(selector)}; return el ? (el.innerText || el.textContent || '') : null; })()`
      : `(document.body ? document.body.innerText : '')`;
    const text = await this.evaluate(expr, { awaitPromise: false, frame });
    if (text == null) throw new Error(`element not found: ${selector}`);
    return { ok: true, tab: this.id, text: String(text).slice(0, 300000), length: String(text).length };
  }

  async snapshot({ maxNodes = 1200 } = {}) {
    this.assertNoDialog();
    const res = await this.cdp.send('Accessibility.getFullAXTree', {}, { timeout: 60000 });
    const nodes = res.nodes || [];
    this.refs.beginSnapshot();
    const { lines, total, truncated } = renderAxTree(nodes, {
      maxNodes,
      uidFor: (backendNodeId, node) => this.refs.uidFor(backendNodeId, node),
    });
    return {
      ok: true,
      tab: this.id,
      url: this.url,
      title: this.title,
      text: formatSnapshotText(lines),
      nodes: lines.length,
      total,
      truncated,
      generation: this.refs.generation,
      refs: lines
        .filter((line) => line.uid)
        .map((line) => ({
          uid: line.uid,
          role: line.role,
          name: line.name,
          actionable: line.actionable,
          backendNodeId: line.backendNodeId,
        })),
    };
  }

  async getCookies(urls) {
    const res = await this.cdp.send('Network.getCookies', { urls: urls && urls.length ? urls : [this.url] });
    return { ok: true, tab: this.id, cookies: res.cookies || [] };
  }

  async setCookie(cookie) {
    const res = await this.cdp.send('Network.setCookie', cookie);
    return { ok: Boolean(res.success), tab: this.id, cookie };
  }

  async clearCookies() {
    await this.cdp.send('Network.clearBrowserCookies');
    return { ok: true, tab: this.id };
  }

  async storage({ area = 'local', action = 'get', key, value } = {}) {
    const store = area === 'session' ? 'sessionStorage' : 'localStorage';
    if (action === 'get') {
      return this.evaluate(`(() => {
        const s = ${store};
        const k = ${key === undefined ? 'null' : JSON.stringify(key)};
        if (k !== null) return s.getItem(k);
        const out = {};
        for (let i = 0; i < s.length; i++) { const kk = s.key(i); out[kk] = s.getItem(kk); }
        return out;
      })()`);
    }
    if (action === 'set') {
      if (key === undefined) throw new Error('storage set needs a key');
      await this.evaluate(`(() => { ${store}.setItem(${JSON.stringify(key)}, ${JSON.stringify(String(value))}); return true; })()`);
      return { ok: true, tab: this.id, area, key };
    }
    if (action === 'remove') {
      if (key === undefined) throw new Error('storage remove needs a key');
      await this.evaluate(`(() => { ${store}.removeItem(${JSON.stringify(key)}); return true; })()`);
      return { ok: true, tab: this.id, area, key };
    }
    if (action === 'clear') {
      await this.evaluate(`(() => { ${store}.clear(); return true; })()`);
      return { ok: true, tab: this.id, area };
    }
    throw new Error(`unknown storage action: ${action}`);
  }

  async upload({ selector, files, frame } = {}) {
    if (!selector) throw new Error('upload needs a selector');
    if (!files || !files.length) throw new Error('upload needs at least one file');
    const resolved = files.map((f) => path.resolve(f));
    for (const f of resolved) {
      if (!fs.existsSync(f)) throw new Error(`file not found: ${f}`);
    }
    // Resolve with the full selectorExpression grammar (text=, xpath=, >>>) and
    // optional frame scope, then map the JS object back to a DOM node via the
    // standard DOM.requestNode(objectId) bridge.
    const expression = `(() => {
      let el = ${selectorExpression(selector)};
      if (!el) return null;
      if (el.tagName !== 'INPUT' || el.type !== 'file') {
        if (el.tagName === 'LABEL' && el.control) el = el.control;
        else if (el.querySelector) {
          const inner = el.querySelector('input[type="file"]');
          if (inner) el = inner;
        }
      }
      if (!el || el.tagName !== 'INPUT' || el.type !== 'file') return null;
      return el;
    })()`;
    const evaluateParams = {
      expression,
      returnByValue: false,
      awaitPromise: false,
      userGesture: true,
    };
    if (frame) evaluateParams.contextId = await this.#contextId(frame);
    const found = await this.cdp.send('Runtime.evaluate', evaluateParams);
    if (found.exceptionDetails) throw new Error(formatException(found.exceptionDetails));
    if (!found.result?.objectId) throw new Error(`file input not found: ${selector}`);
    // Prime the DOM agent's document mapping; without it Edge may return nodeId 0.
    await this.cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const { nodeId } = await this.cdp.send('DOM.requestNode', { objectId: found.result.objectId });
    if (!nodeId) throw new Error(`file input not found: ${selector}`);
    await this.cdp.send('DOM.setFileInputFiles', { files: resolved, nodeId });
    return { ok: true, tab: this.id, selector, frame: frame || null, files: resolved };
  }

  async pdf({ file, landscape = false, printBackground = true } = {}) {
    const res = await this.cdp.send(
      'Page.printToPDF',
      { printBackground, landscape, preferCSSPageSize: true },
      { timeout: 60000 },
    );
    const buf = Buffer.from(res.data, 'base64');
    const outPath = path.resolve(file || path.join(process.cwd(), `page-${Date.now()}.pdf`));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buf);
    return { ok: true, tab: this.id, path: outPath, bytes: buf.length };
  }

  async dialog({ accept = false, promptText } = {}) {
    if (!this.pendingDialog) return { ok: true, tab: this.id, dialog: null };
    const dialog = this.pendingDialog;
    await this.cdp.send('Page.handleJavaScriptDialog', {
      accept: Boolean(accept),
      promptText: promptText ?? dialog.defaultPrompt ?? '',
    });
    this.pendingDialog = null;
    return { ok: true, tab: this.id, dialog };
  }

  async emulate({ offline, latency, downloadKbps, uploadKbps, width, height, deviceScaleFactor, mobile, userAgent, reset } = {}) {
    if (reset) {
      await this.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      // An empty userAgent removes any previous Emulation.setUserAgentOverride.
      await this.cdp.send('Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => {});
      this.deviceMetrics = null;
      await this.cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      return { ok: true, tab: this.id, reset: true };
    }
    if (offline !== undefined || latency !== undefined || downloadKbps !== undefined || uploadKbps !== undefined) {
      await this.cdp.send('Network.emulateNetworkConditions', {
        offline: Boolean(offline),
        latency: latency ?? 0,
        downloadThroughput: downloadKbps === undefined ? -1 : (downloadKbps * 1024) / 8,
        uploadThroughput: uploadKbps === undefined ? -1 : (uploadKbps * 1024) / 8,
      });
    }
    if (width && height) {
      this.deviceMetrics = { width, height, deviceScaleFactor: deviceScaleFactor ?? 1, mobile: Boolean(mobile) };
      await this.cdp.send('Emulation.setDeviceMetricsOverride', this.deviceMetrics);
    }
    if (userAgent) {
      await this.cdp.send('Emulation.setUserAgentOverride', { userAgent });
    }
    return { ok: true, tab: this.id };
  }

  setDialogPolicy(policy, beforeunloadPolicy) {
    if (policy !== undefined && !['accept', 'dismiss', 'manual'].includes(policy)) {
      throw new Error(`unknown dialog policy: ${policy} (use accept, dismiss or manual)`);
    }
    if (beforeunloadPolicy !== undefined && !['auto-accept', 'manual'].includes(beforeunloadPolicy)) {
      throw new Error(`unknown beforeunload policy: ${beforeunloadPolicy} (use auto-accept or manual)`);
    }
    if (policy !== undefined) this.dialogPolicy = policy;
    if (beforeunloadPolicy !== undefined) this.beforeunloadPolicy = beforeunloadPolicy;
    return { ok: true, tab: this.id, policy, beforeunloadPolicy: this.beforeunloadPolicy };
  }

  devtoolsUrl(cdpOrigin) {
    const ws = this.target.webSocketDebuggerUrl || '';
    const path = ws.replace(/^wss?:\/\//, '');
    return `${cdpOrigin}/devtools/inspector.html?ws=${path}`;
  }

  dispose() {
    this.connected = false;
    try {
      this.cdp.close();
    } catch {
      /* ignore */
    }
  }
}
