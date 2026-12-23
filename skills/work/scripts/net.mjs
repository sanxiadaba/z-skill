#!/usr/bin/env node
// Shared network helper for z-skill (Node 22 built-ins only).
//
// Goals:
// - Detect an HTTP(S) proxy from env -> OS system proxy (WinINET, then HKCU\Environment)
//   -> WSL Windows host gateway rewrite.
// - Inject proxy env into child processes; never print credentials.
// - Download with an explicit proxy (curl --config via stdin), bounded timeouts,
//   bounded response size, content validation, atomic rename and retry only on
//   timeouts / connection errors / HTTP 5xx (never on 403/404).
// - Reject SOCKS proxies explicitly: only HTTP(S) proxies are supported.
//
// CLI:
//   node net.mjs env [--json]
//   node net.mjs run -- <cmd...>
//   node net.mjs fetch <url> <dest> [--timeout <seconds>] [--max-bytes <n>] [--expect pdf|zip|html|any]
//   node net.mjs check [url] [--json]
//
// Public docs/tests must not contain this machine's proxy port or private paths.

import fs from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0']);
const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
const DEFAULT_RETRIES = 2;
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;

/** Strip userinfo from anything that may be printed. */
export function redact(value) {
  return String(value ?? '').replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]*?)@/g, '$1***@');
}

export function isSocksProxy(value) {
  return /^\s*socks(?:4a?|5h?)?:\/\//i.test(String(value ?? ''));
}

/**
 * Normalize one proxy value into a structured object. Only HTTP(S) proxies are
 * accepted; SOCKS and other schemes throw with a clear, credential-free message.
 */
export function normalizeProxy(value) {
  let text = String(value ?? '').trim();
  if (!text) throw new Error('empty proxy value');
  if (isSocksProxy(text)) {
    throw new Error('unsupported proxy type: SOCKS; only HTTP(S) proxies are supported (use an HTTP(S) proxy or unset the SOCKS proxy)');
  }
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = `http://${text}`;
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new Error(`invalid proxy value: ${redact(text)}`);
  }
  if (!/^https?:$/i.test(u.protocol)) {
    throw new Error(`unsupported proxy scheme: ${u.protocol.replace(':', '')}; only HTTP(S) proxies are supported`);
  }
  if (!u.hostname) throw new Error(`invalid proxy value: ${redact(text)}`);
  const username = u.username ? decodeURIComponent(u.username) : '';
  const password = u.password ? decodeURIComponent(u.password) : '';
  const host = u.host; // includes port and IPv6 brackets
  const sanitized = `${u.protocol}//${host}`;
  const authPart = u.username || u.password ? `${u.username}${u.password ? `:${u.password}` : ''}@` : '';
  const fullUrl = `${u.protocol}//${authPart}${host}`;
  return {
    url: sanitized,
    fullUrl,
    protocol: u.protocol,
    hostname: u.hostname,
    host,
    port: u.port,
    username,
    password,
    auth: Boolean(username || password),
    sanitized,
  };
}

/** Parse a WinINET ProxyServer string (`host:port` or `http=...;https=...`). */
export function splitProxyServer(server) {
  const text = String(server ?? '').trim();
  if (!text) return {};
  if (!text.includes('=')) {
    return {default: text};
  }
  const out = {};
  for (const part of text.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const scheme = part.slice(0, i).trim().toLowerCase();
    const value = part.slice(i + 1).trim();
    if (scheme && value) out[scheme] = value;
  }
  return out;
}

function parseRegOutput(text) {
  const out = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('HKEY_')) continue;
    const m = line.match(/^(\S+)\s+(REG_[A-Z_]+)\s+(.*)$/);
    if (!m) continue;
    out[m[1]] = m[3].trim();
  }
  return out;
}

const defaultRunner = (cmd, args, options = {}) => {
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(cmd));
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    windowsHide: true,
    shell,
    timeout: options.timeoutMs || 8000,
    env: options.env || process.env,
    input: options.input,
  });
  return {
    status: r.status,
    stdout: typeof r.stdout === 'string' ? r.stdout : String(r.stdout ?? ''),
    stderr: typeof r.stderr === 'string' ? r.stderr : String(r.stderr ?? ''),
    error: r.error ? r.error.message : null,
  };
};

function registryCommand(platform, wsl) {
  if (platform === 'win32') return 'reg';
  if (wsl) return 'reg.exe';
  return null;
}

function parseWinInetRegText(stdout) {
  const values = parseRegOutput(stdout);
  const enabledRaw = values.ProxyEnable;
  if (enabledRaw === undefined) return null;
  const enabled = /^0x1$/i.test(enabledRaw) || enabledRaw === '1';
  return {
    enabled,
    server: values.ProxyServer || '',
    override: values.ProxyOverride || '',
  };
}

function readViaReg({runner, platform, wsl, env}) {
  const cmd = registryCommand(platform, wsl);
  if (!cmd) return {ok: false, reason: 'not windows/wsl'};
  const keys = [
    {key: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', kind: 'wininet'},
    {key: 'HKCU\\Environment', kind: 'hkcu-env'},
  ];
  for (const item of keys) {
    const r = runner(cmd, ['query', item.key], {env, timeoutMs: 8000});
    if (r.status !== 0) continue;
    const parsed = parseWinInetRegText(r.stdout);
    if (!parsed) continue;
    if (item.kind === 'wininet') return {ok: true, kind: 'wininet', ...parsed};
    // HKCU\Environment has no ProxyOverride; ProxyEnable=1 + ProxyServer is enough.
    return {ok: true, kind: 'hkcu-env', enabled: parsed.enabled, server: parsed.server, override: ''};
  }
  return {ok: false, reason: 'registry proxy values unavailable'};
}

function readViaPowerShell({runner, platform, wsl, env}) {
  const cmd = platform === 'win32' ? 'powershell' : (wsl ? 'powershell.exe' : null);
  if (!cmd) return {ok: false, reason: 'not windows/wsl'};
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$a=Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'",
    "$b=Get-ItemProperty 'HKCU:\\Environment'",
    "$o=[ordered]@{wininet=@{enable=$a.ProxyEnable;server=$a.ProxyServer;override=$a.ProxyOverride};hkcu=@{enable=$b.ProxyEnable;server=$b.ProxyServer}}",
    '$o|ConvertTo-Json -Compress',
  ].join(';');
  const r = runner(cmd, ['-NoProfile', '-Command', script], {env, timeoutMs: 8000});
  if (r.status !== 0) return {ok: false, reason: 'powershell interop unavailable'};
  let data;
  try {
    data = JSON.parse(r.stdout.trim());
  } catch {
    return {ok: false, reason: 'powershell output unreadable'};
  }
  const wininet = data.wininet || {};
  if (wininet.enable !== undefined && wininet.enable !== null) {
    return {
      ok: true,
      kind: 'wininet',
      enabled: Number(wininet.enable) === 1,
      server: String(wininet.server || ''),
      override: String(wininet.override || ''),
    };
  }
  const hkcu = data.hkcu || {};
  if (hkcu.enable !== undefined && hkcu.enable !== null) {
    return {
      ok: true,
      kind: 'hkcu-env',
      enabled: Number(hkcu.enable) === 1,
      server: String(hkcu.server || ''),
      override: '',
    };
  }
  return {ok: false, reason: 'registry proxy values unavailable'};
}

/** Read the Windows system proxy (WinINET first, then HKCU\Environment). */
export function readWindowsSystemProxy({runner = defaultRunner, platform = process.platform, wsl = false, env = process.env} = {}) {
  if (platform !== 'win32' && !wsl) return {ok: false, reason: 'not windows/wsl'};
  const reg = readViaReg({runner, platform, wsl, env});
  if (reg.ok) return reg;
  return readViaPowerShell({runner, platform, wsl, env});
}

export function isWsl({env = process.env, platform = process.platform, fsRead = fs.readFileSync} = {}) {
  if (platform !== 'linux') return false;
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return true;
  try {
    const text = fsRead('/proc/version', 'utf8');
    return /microsoft/i.test(String(text));
  } catch {
    return false;
  }
}

export function readWslGateway({runner = defaultRunner, env = process.env} = {}) {
  const r = runner('ip', ['route', 'show', 'default'], {env, timeoutMs: 5000});
  if (r.status !== 0) return null;
  const m = String(r.stdout || '').match(/\bvia\s+([0-9a-fA-F:.]+)/);
  return m ? m[1] : null;
}

function proxyOverrideToNoProxy(override) {
  const out = [];
  for (const raw of String(override ?? '').split(';')) {
    let item = raw.trim();
    if (!item) continue;
    if (item.toLowerCase() === '<local>') {
      out.push('localhost', '127.0.0.1');
      continue;
    }
    if (item.startsWith('*')) item = item.slice(1);
    if (item.startsWith('.')) out.push(item);
    else out.push(item);
  }
  return out;
}

function mergeNoProxy(...lists) {
  const out = [];
  for (const list of lists) {
    for (const raw of String(list ?? '').split(',')) {
      const item = raw.trim();
      if (item && !out.includes(item)) out.push(item);
    }
  }
  return out.join(',');
}

function envNoProxy(env) {
  return env.NO_PROXY ?? env.no_proxy ?? '';
}

function isNoProxyAll(env) {
  return String(envNoProxy(env)).trim() === '*';
}

/**
 * Detect proxy configuration.
 * Returns {proxies:{http,https}, proxy, noProxy, source, warnings, wsl, gateway?}.
 * Credentials are present in the structured proxy objects for child env/curl config
 * but are never included in `sanitizeDetection` output or error messages.
 */
export function detectProxy(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const runner = options.runner || defaultRunner;
  const wsl = options.wsl !== undefined ? Boolean(options.wsl) : isWsl({env, platform});
  const warnings = [];
  if (isNoProxyAll(env)) {
    return {proxies: {http: null, https: null}, proxy: null, noProxy: '*', source: 'no_proxy', warnings, wsl, gateway: null};
  }
  const baseNoProxy = envNoProxy(env);

  // 1) Environment variables first.
  let httpRaw = env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy || '';
  let httpsRaw = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || '';
  let source = 'env';
  let override = '';
  let gateway = null;

  if (!httpRaw && !httpsRaw) {
    // 2) OS system proxy.
    const sys = readWindowsSystemProxy({runner, platform, wsl, env});
    if (!sys.ok) {
      if (platform === 'win32' || wsl) warnings.push(`system proxy unavailable (${sys.reason}); falling back to env/direct`);
    } else if (!sys.enabled) {
      // WinINET explicitly disabled; do not fall back to another key.
      httpRaw = '';
      httpsRaw = '';
      source = sys.kind;
    } else if (!sys.server) {
      warnings.push('system proxy is enabled but has no ProxyServer; falling back to env/direct');
    } else {
      source = sys.kind;
      override = sys.override || '';
      const mapping = splitProxyServer(sys.server);
      const socksEntries = ['socks', 'socks4', 'socks5', 'socks5h'].filter((k) => mapping[k]);
      if (socksEntries.length && !mapping.http && !mapping.https && !mapping.default) {
        throw new Error('unsupported proxy type: SOCKS; only HTTP(S) proxies are supported (use an HTTP(S) proxy or unset the SOCKS proxy)');
      }
      const httpValue = mapping.http || mapping.default || '';
      const httpsValue = mapping.https || mapping.default || mapping.http || '';
      httpRaw = httpValue;
      httpsRaw = httpsValue;
      // If any selected entry is SOCKS, reject instead of misusing it.
      for (const v of [httpValue, httpsValue]) {
        if (v && isSocksProxy(v)) {
          throw new Error('unsupported proxy type: SOCKS; only HTTP(S) proxies are supported (use an HTTP(S) proxy or unset the SOCKS proxy)');
        }
      }
    }
  }

  let http = httpRaw ? normalizeProxy(httpRaw) : null;
  let https = httpsRaw ? normalizeProxy(httpsRaw) : null;
  if (!http && https) http = https;
  if (!https && http) https = http;
  const proxy = https || http;
  let noProxy = mergeNoProxy(baseNoProxy, proxyOverrideToNoProxy(override));

  // 3) WSL: loopback proxy hosts point at the Windows host, reachable via the default gateway.
  if (wsl && proxy && LOOPBACK.has(String(proxy.hostname).toLowerCase())) {
    gateway = readWslGateway({runner, env});
    if (gateway) {
      const rewrite = (p) => {
        if (!p) return p;
        const u = new URL(`${p.protocol}//${gateway}:${p.port || 80}`);
        return normalizeProxy(`${u.protocol}//${u.host}`);
      };
      http = rewrite(http);
      https = rewrite(https);
      noProxy = mergeNoProxy(noProxy, []);
      source = `${source}+wsl-gateway`;
    } else {
      warnings.push('WSL loopback proxy cannot be reached from WSL and no default gateway was found; falling back to env/direct');
      http = null;
      https = null;
    }
  }
  const finalProxy = https || http || null;
  return {
    proxies: {http, https},
    proxy: finalProxy,
    noProxy,
    source: finalProxy ? source : 'none',
    warnings,
    wsl,
    gateway,
  };
}

/** Credential-free view for `env --json` and human output. */
export function sanitizeDetection(detection) {
  const cleanUrl = (p) => {
    if (!p) return null;
    if (typeof p === 'string') {
      try {
        return normalizeProxy(p).sanitized;
      } catch {
        return redact(p);
      }
    }
    if (p.sanitized) return p.sanitized;
    if (p.url) {
      try {
        return normalizeProxy(p.url).sanitized;
      } catch {
        return redact(p.url);
      }
    }
    return null;
  };
  const clean = (p) => (p ? {url: cleanUrl(p), auth: Boolean(p.auth), protocol: p.protocol || null} : null);
  const proxyUrl = cleanUrl(detection.proxy);
  const proxies = detection.proxies || {};
  return {
    proxy: proxyUrl,
    auth: Boolean(detection.proxy && detection.proxy.auth),
    proxies: {http: clean(proxies.http), https: clean(proxies.https)},
    noProxy: detection.noProxy || '',
    source: detection.source || 'none',
    wsl: Boolean(detection.wsl),
    gateway: detection.gateway || null,
    warnings: detection.warnings || [],
  };
}

/** Environment object for a child process (env, not argv; never printed by run). */
export function buildProxyEnv(detection, {env = process.env} = {}) {
  const out = {...env};
  const http = detection.proxies?.http || detection.proxy || null;
  const https = detection.proxies?.https || detection.proxy || null;
  const all = https || http;
  const setBoth = (name, value) => {
    if (value) {
      out[name] = value;
      out[name.toLowerCase()] = value;
    }
  };
  // Remove inherited proxy variables first so a stale SOCKS/different proxy is not mixed in.
  for (const key of PROXY_ENV_KEYS) delete out[key];
  if (http) setBoth('HTTP_PROXY', http.fullUrl || http.url);
  if (https) setBoth('HTTPS_PROXY', https.fullUrl || https.url);
  if (all) setBoth('ALL_PROXY', all.fullUrl || all.url);
  const merged = mergeNoProxy(envNoProxy(env), detection.noProxy || '');
  if (merged) {
    out.NO_PROXY = merged;
    out.no_proxy = merged;
  } else {
    delete out.NO_PROXY;
    delete out.no_proxy;
  }
  return out;
}

function curlProxyConfig(proxy) {
  const lines = [`proxy = ${JSON.stringify(proxy.url)}`];
  if (proxy.auth) {
    const user = `${proxy.username}:${proxy.password}`;
    lines.push(`proxy-user = ${JSON.stringify(user)}`);
  }
  return lines.join('\n') + '\n';
}

function curlExists({runner, env}) {
  const r = runner('curl', ['--version'], {env, timeoutMs: 5000});
  return r.status === 0;
}

function redactCurlStderr(text, proxy) {
  let out = redact(text);
  if (proxy?.username) out = out.replaceAll(proxy.username, '***');
  if (proxy?.password) out = out.replaceAll(proxy.password, '***');
  return out;
}

function parseCurlWriteOut(text) {
  const lines = String(text ?? '').trim().split(/\r?\n/);
  // --write-out prints http_code, content_type, url_effective on separate lines.
  const status = Number(lines[lines.length - 3] || 0);
  const contentType = lines[lines.length - 2] || '';
  const finalUrl = lines[lines.length - 1] || '';
  return {status, contentType, finalUrl};
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Async child process so a local fixture server in the same event loop can respond. */
function spawnCurl(args, {input, env, timeoutMs}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('curl', args, {env, windowsHide: true});
    } catch (e) {
      resolve({status: null, stdout: '', stderr: '', error: e});
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({status: null, stdout, stderr, error: err});
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      let error = null;
      if (timedOut) error = new Error('timed out');
      else if (signal) error = new Error(`killed by signal ${signal}`);
      resolve({status: code, stdout, stderr, error});
    });
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

function isRetryableStatus(status) {
  return status === 408 || (status >= 500 && status <= 599);
}

function expectedKind({url, contentType, expect}) {
  const ct = String(contentType || '').toLowerCase();
  if (expect && expect !== 'auto' && expect !== 'any') return expect;
  const p = new URL(url).pathname.toLowerCase();
  if (p.endsWith('.pdf')) return 'pdf';
  if (p.endsWith('.zip')) return 'zip';
  if (p.endsWith('.html') || p.endsWith('.htm')) return 'html';
  if (ct.includes('application/pdf')) return 'pdf';
  if (ct.includes('application/zip') || ct.includes('application/x-zip')) return 'zip';
  if (ct.includes('text/html')) return 'html';
  return 'any';
}

function validateDownloaded(file, {url, contentType, expect, maxBytes}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new Error('download produced no file');
  }
  if (!stat.isFile() || stat.size === 0) throw new Error('download is empty (0 bytes)');
  if (maxBytes && stat.size > maxBytes) throw new Error(`download exceeds the size limit (${stat.size} > ${maxBytes} bytes)`);
  const kind = expectedKind({url, contentType, expect});
  const head = Buffer.alloc(Math.min(8, stat.size));
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (kind === 'pdf' && head.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error(`download is not a PDF (content-type: ${contentType || 'unknown'}); an error page or HTML was returned instead`);
  }
  if (kind === 'zip' && head.subarray(0, 4).toString('latin1') !== 'PK\u0003\u0004') {
    throw new Error(`download is not a ZIP (content-type: ${contentType || 'unknown'}); an error page or HTML was returned instead`);
  }
  return {kind, contentType: contentType || '', bytes: stat.size};
}

function tempPathFor(dest) {
  const dir = path.dirname(dest);
  const base = path.basename(dest);
  return path.join(dir, `.${base}.part-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
}

function cleanup(file) {
  try {
    fs.rmSync(file, {force: true});
  } catch {
    // best effort
  }
}

async function attemptCurl({url, temp, proxy, noProxy, env, timeoutMs, connectTimeoutMs, maxBytes, runner}) {
  if (!curlExists({runner, env})) {
    throw Object.assign(new Error('curl not found; cannot use the detected proxy explicitly. Install curl or configure a mirror/direct network. Refusing to silently bypass the proxy.'), {retryable: false});
  }
  const config = curlProxyConfig(proxy);
  const args = [
    '-sS', '-L',
    '--connect-timeout', String(Math.max(1, Math.ceil(connectTimeoutMs / 1000))),
    '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000))),
    '--max-filesize', String(maxBytes),
    '--output', temp,
    '--write-out', '%{http_code}\n%{content_type}\n%{url_effective}',
    '--config', '-',
    url,
  ];
  const childEnv = {...env};
  for (const key of PROXY_ENV_KEYS) delete childEnv[key];
  if (noProxy) {
    childEnv.NO_PROXY = noProxy;
    childEnv.no_proxy = noProxy;
  } else {
    delete childEnv.NO_PROXY;
    delete childEnv.no_proxy;
  }
  const r = await spawnCurl(args, {
    input: config,
    env: childEnv,
    timeoutMs: timeoutMs + 5000,
  });
  if (r.error) {
    const timedOut = /ETIMEDOUT|timed out/i.test(r.error.message || '');
    throw Object.assign(new Error(`download failed via proxy (${redactCurlStderr(r.error.message, proxy)}); proxy ${proxy.sanitized}`), {retryable: true, timedOut});
  }
  const out = parseCurlWriteOut(r.stdout);
  if (r.status !== 0) {
    // curl exit codes: 6/7/28/35/52/56/18/55/16 are network/timeout-ish; 63 = max filesize.
    const retryable = [6, 7, 28, 35, 52, 56, 18, 55, 16].includes(r.status);
    const detail = redactCurlStderr((r.stderr || '').trim(), proxy);
    throw Object.assign(
      new Error(`download failed via proxy (curl exit ${r.status}${detail ? `: ${detail}` : ''}); proxy ${proxy.sanitized}`),
      {retryable, status: out.status, curlExit: r.status},
    );
  }
  if (!out.status) {
    throw Object.assign(new Error(`download returned no HTTP status; proxy ${proxy.sanitized}`), {retryable: true});
  }
  if (out.status >= 200 && out.status < 300) {
    return {httpStatus: out.status, contentType: out.contentType, finalUrl: out.finalUrl || url};
  }
  throw Object.assign(
    new Error(`download failed via proxy: HTTP ${out.status} for ${redact(url)} (proxy ${proxy.sanitized})`),
    {retryable: isRetryableStatus(out.status), status: out.status},
  );
}

async function attemptFetch({url, temp, env, timeoutMs, maxBytes}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  let res;
  try {
    res = await fetch(url, {redirect: 'follow', signal: controller.signal});
  } catch (e) {
    clearTimeout(timer);
    throw Object.assign(new Error(`download failed: ${e.message || e}`), {retryable: true});
  }
  try {
    if (!res.ok) {
      const status = res.status;
      // Drain a small amount so the connection can be reused/closed cleanly.
      try {
        await res.arrayBuffer();
      } catch {
        // ignore
      }
      throw Object.assign(new Error(`download failed: HTTP ${status} for ${redact(url)}`), {retryable: isRetryableStatus(status), status});
    }
    const fd = fs.openSync(temp, 'w');
    let size = 0;
    try {
      if (res.body) {
        for await (const chunk of res.body) {
          const buf = Buffer.from(chunk);
          size += buf.length;
          if (size > maxBytes) {
            throw Object.assign(new Error(`download exceeds the size limit (${size} > ${maxBytes} bytes)`), {retryable: false});
          }
          fs.writeSync(fd, buf);
        }
      }
    } finally {
      fs.closeSync(fd);
    }
    return {
      httpStatus: res.status,
      contentType: res.headers.get('content-type') || '',
      finalUrl: res.url || url,
      bytes: size,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Download a URL to dest.
 * - With a detected/declared proxy: explicit-proxy curl via `--config -` (credentials never in argv).
 * - Without a proxy: direct fetch with bounded timeout and size.
 * - Retries only on timeout / connection errors / HTTP 5xx (and 408), never on 403/404.
 * - Validates content, writes to a temp file and atomically renames; failure never deletes an existing dest.
 */
export async function download(url, dest, options = {}) {
  const {
    env = process.env,
    platform = process.platform,
    runner = defaultRunner,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
    retries = DEFAULT_RETRIES,
    retryDelayMs = 1000,
    maxBytes = DEFAULT_MAX_BYTES,
    expect = 'auto',
  } = options;
  let target;
  try {
    target = new URL(url);
  } catch {
    throw new Error(`invalid URL: ${redact(url)}`);
  }
  if (!/^https?:$/i.test(target.protocol)) throw new Error(`unsupported URL scheme: ${target.protocol.replace(':', '')}`);
  if (target.username || target.password) {
    throw new Error('URLs with embedded credentials are not supported; credentials must not appear in argv/logs');
  }

  let detection;
  let proxy = null;
  let noProxy = '';
  if (options.proxy !== undefined) {
    if (options.proxy === null) {
      detection = {proxies: {http: null, https: null}, proxy: null, noProxy: options.noProxy || envNoProxy(env), source: 'none', warnings: []};
    } else {
      proxy = typeof options.proxy === 'string' ? normalizeProxy(options.proxy) : normalizeProxy(options.proxy.url || options.proxy.sanitized || '');
      detection = {proxies: {http: proxy, https: proxy}, proxy, noProxy: options.noProxy || envNoProxy(env), source: 'option', warnings: []};
      noProxy = detection.noProxy;
    }
  } else {
    detection = detectProxy({env, platform, runner, wsl: options.wsl});
    proxy = detection.proxy;
    noProxy = detection.noProxy || '';
  }
  if (options.noProxy !== undefined) noProxy = options.noProxy;

  fs.mkdirSync(path.dirname(dest), {recursive: true});
  const temp = tempPathFor(dest);
  let lastError = null;
  const maxAttempts = Math.max(0, Number(retries) || 0) + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      let result;
      if (proxy) {
        result = await attemptCurl({url, temp, proxy, noProxy, env, timeoutMs, connectTimeoutMs, maxBytes, runner});
      } else {
        result = await attemptFetch({url, temp, env, timeoutMs, maxBytes});
      }
      const valid = validateDownloaded(temp, {url, contentType: result.contentType, expect, maxBytes});
      // Atomic replace; existing dest is only touched here, after validation.
      fs.renameSync(temp, dest);
      return {
        dest,
        bytes: valid.bytes,
        finalUrl: result.finalUrl,
        httpStatus: result.httpStatus,
        contentType: result.contentType,
        fetchedAt: new Date().toISOString(),
        viaProxy: Boolean(proxy),
        proxy: proxy ? proxy.sanitized : null,
        kind: valid.kind,
        attempts: attempt,
      };
    } catch (e) {
      lastError = e;
      cleanup(temp);
      if (!e.retryable || attempt >= maxAttempts) break;
      await sleep(Math.min(retryDelayMs * attempt, 8000));
    }
  }
  cleanup(temp);
  throw lastError || new Error('download failed');
}

/** Lightweight connectivity/status check (no body written). */
export async function checkUrl(url, options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const runner = options.runner || defaultRunner;
  const timeoutMs = options.timeoutMs || 20_000;
  const detection = options.proxy !== undefined
    ? (options.proxy ? {proxy: normalizeProxy(options.proxy), noProxy: options.noProxy || ''} : {proxy: null, noProxy: ''})
    : detectProxy({env, platform, runner, wsl: options.wsl});
  const proxy = detection.proxy;
  if (proxy) {
    if (!curlExists({runner, env})) throw new Error('curl not found; cannot check through the detected proxy');
    const config = curlProxyConfig(proxy);
    const args = ['-sS', '-I', '-L', '--connect-timeout', '10', '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000))), '--config', '-', '--write-out', '%{http_code}', url];
    const r = spawnSync('curl', args, {input: config, encoding: 'utf8', timeout: timeoutMs + 5000, windowsHide: true, env: {...env, NO_PROXY: detection.noProxy || '', no_proxy: detection.noProxy || ''}});
    if (r.status !== 0) throw new Error(`check failed via proxy: ${redactCurlStderr((r.stderr || '').trim(), proxy)}`);
    return {url, status: Number(String(r.stdout || '').trim().split(/\r?\n/).pop() || 0), viaProxy: true, proxy: proxy.sanitized};
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  try {
    const res = await fetch(url, {method: 'HEAD', redirect: 'follow', signal: controller.signal});
    return {url, status: res.status, viaProxy: false, proxy: null};
  } finally {
    clearTimeout(timer);
  }
}

function parseCli(argv) {
  const out = {_: [], flags: {}};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out.rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
        out.flags[a.slice(2)] = argv[++i];
      } else {
        out.flags[a.slice(2)] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function printEnv(detection, asJson) {
  if (asJson) {
    console.log(JSON.stringify(sanitizeDetection(detection), null, 2));
    return;
  }
  const clean = sanitizeDetection(detection);
  console.log(`proxy: ${clean.proxy || '(none)'}${clean.auth ? ' (auth configured, hidden)' : ''}`);
  console.log(`source: ${clean.source}`);
  console.log(`noProxy: ${clean.noProxy || '(empty)'}`);
  if (clean.wsl) console.log(`wsl: true${clean.gateway ? ` (gateway ${clean.gateway})` : ''}`);
  for (const w of clean.warnings || []) console.warn(`WARN: ${w}`);
}

async function main() {
  const parsed = parseCli(process.argv.slice(2));
  const cmd = parsed._[0] || '';
  const env = process.env;
  if (cmd === 'env') {
    const d = detectProxy({env});
    printEnv(d, Boolean(parsed.flags.json));
    return;
  }
  if (cmd === 'run') {
    if (!parsed.rest || !parsed.rest.length) {
      console.error('usage: node net.mjs run -- <cmd...>');
      process.exitCode = 2;
      return;
    }
    const d = detectProxy({env});
    const childEnv = buildProxyEnv(d, {env});
    for (const w of d.warnings || []) console.error(`WARN: ${w}`);
    const r = spawnSync(parsed.rest[0], parsed.rest.slice(1), {stdio: 'inherit', env: childEnv, windowsHide: true});
    if (r.error) {
      console.error(`net run: ${redact(r.error.message)}`);
      process.exitCode = 1;
      return;
    }
    process.exitCode = r.status ?? 1;
    return;
  }
  if (cmd === 'fetch') {
    const url = parsed._[1];
    const dest = parsed._[2];
    if (!url || !dest) {
      console.error('usage: node net.mjs fetch <url> <dest> [--timeout <seconds>] [--max-bytes <n>] [--expect pdf|zip|html|any]');
      process.exitCode = 2;
      return;
    }
    const timeoutMs = parsed.flags.timeout ? Number(parsed.flags.timeout) * 1000 : DEFAULT_TIMEOUT_MS;
    const maxBytes = parsed.flags['max-bytes'] ? Number(parsed.flags['max-bytes']) : DEFAULT_MAX_BYTES;
    const expect = parsed.flags.expect || 'auto';
    const r = await download(url, dest, {env, timeoutMs, maxBytes, expect});
    if (parsed.flags.json) {
      console.log(JSON.stringify(r, null, 2));
    } else {
      console.log(`downloaded ${r.dest} (${r.bytes} bytes, HTTP ${r.httpStatus}${r.viaProxy ? `, via proxy ${r.proxy}` : ', direct'})`);
    }
    return;
  }
  if (cmd === 'check') {
    const url = parsed._[1];
    const d = detectProxy({env});
    if (!url) {
      printEnv(d, Boolean(parsed.flags.json));
      return;
    }
    const r = await checkUrl(url, {env, proxy: undefined});
    if (parsed.flags.json) console.log(JSON.stringify(r, null, 2));
    else console.log(`check: HTTP ${r.status}${r.viaProxy ? ` via proxy ${r.proxy}` : ' (direct)'}`);
    return;
  }
  console.log(`usage:
  node net.mjs env [--json]
  node net.mjs run -- <cmd...>
  node net.mjs fetch <url> <dest> [--timeout <seconds>] [--max-bytes <n>] [--expect pdf|zip|html|any]
  node net.mjs check [url] [--json]`);
  process.exitCode = cmd ? 1 : 0;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((e) => {
    console.error(`net: ${redact(e.message || e)}`);
    process.exitCode = 1;
  });
}
