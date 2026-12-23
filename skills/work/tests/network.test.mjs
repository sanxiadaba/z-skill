import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  buildProxyEnv,
  detectProxy,
  download,
  normalizeProxy,
  redact,
  sanitizeDetection,
  splitProxyServer,
} from '../scripts/net.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NET = path.resolve(here, '..', 'scripts', 'net.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zskill-net-test-'));
const cleanup = (dir) => fs.rmSync(dir, {recursive: true, force: true});

function fakeRunner(responses) {
  return (cmd, args) => {
    const key = `${cmd} ${args.join(' ')}`;
    for (const [pattern, response] of responses) {
      if (key.includes(pattern)) return {status: 0, stdout: response, stderr: '', error: null};
    }
    return {status: 1, stdout: '', stderr: 'not found', error: null};
  };
}

function startProxy(handler) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push({url: req.url, method: req.method});
    handler(req, res, hits);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({server, hits, port: server.address().port}));
  });
}

const closeServer = (server) => new Promise((resolve) => server.close(resolve));

function runCliAsync(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {env, windowsHide: true});
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('close', (status) => resolve({status, stdout, stderr}));
  });
}

test('normalizeProxy strips credentials from sanitized output and rejects SOCKS', () => {
  const p = normalizeProxy('http://user:secret@proxy.local:8080');
  assert.equal(p.sanitized, 'http://proxy.local:8080');
  assert.equal(p.auth, true);
  assert.equal(p.username, 'user');
  assert.equal(p.password, 'secret');
  assert.ok(!JSON.stringify(sanitizeDetection({proxy: p, proxies: {http: p, https: p}, noProxy: '', source: 'env', warnings: []})).includes('secret'));
  assert.throws(() => normalizeProxy('socks5://proxy.local:1080'), /SOCKS/);
  assert.throws(() => normalizeProxy('ftp://proxy.local:21'), /only HTTP\(S\)/);
  assert.equal(redact('http://u:p@host:1/x'), 'http://***@host:1/x');
});

test('splitProxyServer handles bare host:port and scheme mapping', () => {
  assert.deepEqual(splitProxyServer('proxy.local:8080'), {default: 'proxy.local:8080'});
  assert.deepEqual(splitProxyServer('http=proxy.local:8080;https=proxy.local:8443'), {
    http: 'proxy.local:8080',
    https: 'proxy.local:8443',
  });
});

test('WinINET system proxy is parsed (scheme mapping + ProxyOverride -> NO_PROXY)', () => {
  const runner = fakeRunner([
    ['Internet Settings', [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
      '    ProxyEnable    REG_DWORD    0x1',
      '    ProxyServer    REG_SZ    http=proxy.local:8080;https=proxy.local:8443',
      '    ProxyOverride    REG_SZ    *example.com;<local>',
    ].join('\r\n')],
  ]);
  const d = detectProxy({platform: 'win32', env: {}, runner});
  assert.equal(d.source, 'wininet');
  assert.equal(d.proxies.http.sanitized, 'http://proxy.local:8080');
  assert.equal(d.proxies.https.sanitized, 'http://proxy.local:8443');
  assert.equal(d.proxy.sanitized, 'http://proxy.local:8443');
  assert.match(d.noProxy, /example\.com/);
  assert.match(d.noProxy, /localhost/);
  assert.match(d.noProxy, /127\.0\.0\.1/);
});

test('WinINET SOCKS-only ProxyServer is rejected, and HKCU\\Environment is the fallback', () => {
  const socksRunner = fakeRunner([
    ['Internet Settings', '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    socks=proxy.local:1080'],
  ]);
  assert.throws(() => detectProxy({platform: 'win32', env: {}, runner: socksRunner}), /SOCKS/);

  const fallbackRunner = fakeRunner([
    ['Environment', '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    proxy.local:3128'],
  ]);
  const d = detectProxy({platform: 'win32', env: {}, runner: fallbackRunner});
  assert.equal(d.source, 'hkcu-env');
  assert.equal(d.proxy.sanitized, 'http://proxy.local:3128');
});

test('WSL loopback proxy is rewritten to the injected Windows gateway, not a hardcoded address', () => {
  const runner = fakeRunner([
    ['Internet Settings', '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:8080'],
    ['ip route show default', 'default via 198.51.100.1 dev eth0 proto static'],
  ]);
  const d = detectProxy({platform: 'linux', wsl: true, env: {}, runner});
  assert.equal(d.proxy.sanitized, 'http://198.51.100.1:8080');
  assert.equal(d.gateway, '198.51.100.1');
  assert.match(d.source, /wsl-gateway/);
});

test('WSL interop/gateway failure falls back explicitly instead of pretending', () => {
  const runner = () => ({status: 1, stdout: '', stderr: 'interop unavailable', error: null});
  const d = detectProxy({platform: 'linux', wsl: true, env: {}, runner});
  assert.equal(d.proxy, null);
  assert.ok(d.warnings.length > 0);
});

test('buildProxyEnv sets upper/lowercase proxy vars and merges NO_PROXY', () => {
  const http = normalizeProxy('http://user:secret@proxy.local:8080');
  const https = normalizeProxy('http://user:secret@proxy.local:8443');
  const d = {proxies: {http, https}, proxy: https, noProxy: 'example.com,.local', source: 'env', warnings: []};
  const env = buildProxyEnv(d, {env: {NO_PROXY: 'localhost', PATH: 'x'}});
  assert.equal(env.HTTP_PROXY, 'http://user:secret@proxy.local:8080');
  assert.equal(env.http_proxy, 'http://user:secret@proxy.local:8080');
  assert.equal(env.HTTPS_PROXY, 'http://user:secret@proxy.local:8443');
  assert.equal(env.ALL_PROXY, 'http://user:secret@proxy.local:8443');
  assert.match(env.NO_PROXY, /localhost/);
  assert.match(env.NO_PROXY, /example\.com/);
  assert.equal(env.no_proxy, env.NO_PROXY);
});

test('CLI env --json sanitizes credentials and rejects SOCKS', () => {
  const r = spawnSync(process.execPath, [NET, 'env', '--json'], {
    encoding: 'utf8',
    env: {...process.env, HTTP_PROXY: 'http://user:secret@proxy.local:8080', HTTPS_PROXY: 'http://user:secret@proxy.local:8080', NO_PROXY: ''},
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes('secret'), r.stdout);
  const data = JSON.parse(r.stdout);
  assert.equal(data.proxy, 'http://proxy.local:8080');
  assert.equal(data.auth, true);

  const bad = spawnSync(process.execPath, [NET, 'env', '--json'], {
    encoding: 'utf8',
    env: {...process.env, HTTP_PROXY: 'socks5://proxy.local:1080', HTTPS_PROXY: 'socks5://proxy.local:1080', NO_PROXY: ''},
  });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /SOCKS/);
});

test('CLI run injects proxy env into the child without echoing it', () => {
  const r = spawnSync(process.execPath, [NET, 'run', '--', process.execPath, '-e', 'console.log(process.env.HTTP_PROXY)'], {
    encoding: 'utf8',
    env: {...process.env, HTTP_PROXY: 'http://proxy.local:8080', HTTPS_PROXY: 'http://proxy.local:8080', NO_PROXY: ''},
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'http://proxy.local:8080');
});

test('download through an explicit local proxy fixture actually hits the proxy (not a direct fetch)', async () => {
  const dir = tmp();
  const {server, hits, port} = await startProxy((req, res) => {
    res.writeHead(200, {'content-type': 'text/plain'});
    res.end('PROXY-FIXTURE-OK');
  });
  try {
    const dest = path.join(dir, 'file.txt');
    const r = await download('http://example.invalid/file.txt', dest, {
      proxy: `http://127.0.0.1:${port}`,
      noProxy: '',
      retries: 0,
      timeoutMs: 10000,
    });
    assert.equal(fs.readFileSync(dest, 'utf8'), 'PROXY-FIXTURE-OK');
    assert.equal(r.viaProxy, true);
    assert.ok(hits.length >= 1, 'proxy fixture received no request');
    assert.match(hits[0].url, /example\.invalid\/file\.txt/);
  } finally {
    await closeServer(server);
    cleanup(dir);
  }
});

test('CLI fetch through the proxy fixture uses the proxy and writes the file', async () => {
  const dir = tmp();
  const {server, hits, port} = await startProxy((req, res) => {
    res.writeHead(200, {'content-type': 'text/plain'});
    res.end('CLI-PROXY-OK');
  });
  try {
    const dest = path.join(dir, 'cli.txt');
    const r = await runCliAsync([NET, 'fetch', 'http://example.invalid/cli.txt', dest, '--timeout', '10'], {
      ...process.env,
      HTTP_PROXY: `http://127.0.0.1:${port}`,
      HTTPS_PROXY: `http://127.0.0.1:${port}`,
      NO_PROXY: '',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'CLI-PROXY-OK');
    assert.ok(hits.length >= 1);
  } finally {
    await closeServer(server);
    cleanup(dir);
  }
});

test('404 is not retried; an existing destination is preserved', async () => {
  const dir = tmp();
  const {server, hits, port} = await startProxy((req, res) => {
    res.writeHead(404, {'content-type': 'text/html'});
    res.end('<html>not found</html>');
  });
  try {
    const dest = path.join(dir, 'keep.txt');
    fs.writeFileSync(dest, 'OLD', 'utf8');
    await assert.rejects(
      download('http://example.invalid/missing.txt', dest, {
        proxy: `http://127.0.0.1:${port}`,
        noProxy: '',
        retries: 2,
        retryDelayMs: 10,
        timeoutMs: 10000,
      }),
      /HTTP 404/,
    );
    assert.equal(hits.length, 1, '404 must not be retried');
    assert.equal(fs.readFileSync(dest, 'utf8'), 'OLD');
  } finally {
    await closeServer(server);
    cleanup(dir);
  }
});

test('5xx is retried and can succeed on a later attempt', async () => {
  const dir = tmp();
  let count = 0;
  const {server, hits, port} = await startProxy((req, res) => {
    count += 1;
    if (count === 1) {
      res.writeHead(503, {'content-type': 'text/plain'});
      res.end('busy');
    } else {
      res.writeHead(200, {'content-type': 'text/plain'});
      res.end('SECOND-TRY');
    }
  });
  try {
    const dest = path.join(dir, 'retry.txt');
    const r = await download('http://example.invalid/retry.txt', dest, {
      proxy: `http://127.0.0.1:${port}`,
      noProxy: '',
      retries: 1,
      retryDelayMs: 10,
      timeoutMs: 10000,
    });
    assert.equal(r.attempts, 2);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'SECOND-TRY');
    assert.equal(hits.length, 2);
  } finally {
    await closeServer(server);
    cleanup(dir);
  }
});

test('timeout is retried as a transient error and then fails without touching dest', async () => {
  const dir = tmp();
  const {server, port} = await startProxy((req, res) => {
    setTimeout(() => {
      res.writeHead(200, {'content-type': 'text/plain'});
      res.end('late');
    }, 1500);
  });
  try {
    const dest = path.join(dir, 'slow.txt');
    fs.writeFileSync(dest, 'OLD', 'utf8');
    await assert.rejects(
      download('http://example.invalid/slow.txt', dest, {
        proxy: `http://127.0.0.1:${port}`,
        noProxy: '',
        retries: 1,
        retryDelayMs: 10,
        timeoutMs: 300,
        connectTimeoutMs: 300,
      }),
      /curl exit 28|timed out|timeout/i,
    );
    assert.equal(fs.readFileSync(dest, 'utf8'), 'OLD');
  } finally {
    await closeServer(server);
    cleanup(dir);
  }
});

test('HTML error page for a .pdf URL is rejected (magic/content validation), not saved', async () => {
  const dir = tmp();
  const {server, port} = await startProxy((req, res) => {
    res.writeHead(200, {'content-type': 'text/html'});
    res.end('<!doctype html><html><body>login required</body></html>');
  });
  try {
    const dest = path.join(dir, 'fake.pdf');
    await assert.rejects(
      download('http://example.invalid/fake.pdf', dest, {
        proxy: `http://127.0.0.1:${port}`,
        noProxy: '',
        retries: 0,
        timeoutMs: 10000,
      }),
      /not a PDF/,
    );
    assert.ok(!fs.existsSync(dest));
  } finally {
    await closeServer(server);
    cleanup(dir);
  }
});

test('a real PDF magic is accepted and size cap is enforced', async () => {
  const dir = tmp();
  const {server, port} = await startProxy((req, res) => {
    const body = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(4000, 0x20)]);
    res.writeHead(200, {'content-type': 'application/pdf', 'content-length': String(body.length)});
    res.end(body);
  });
  try {
    const ok = path.join(dir, 'ok.pdf');
    const r = await download('http://example.invalid/ok.pdf', ok, {
      proxy: `http://127.0.0.1:${port}`,
      noProxy: '',
      retries: 0,
      timeoutMs: 10000,
    });
    assert.equal(r.kind, 'pdf');
    assert.ok(fs.readFileSync(ok).subarray(0, 5).toString('latin1') === '%PDF-');

    const tooSmall = path.join(dir, 'too-small.pdf');
    await assert.rejects(
      download('http://example.invalid/ok.pdf', tooSmall, {
        proxy: `http://127.0.0.1:${port}`,
        noProxy: '',
        retries: 0,
        maxBytes: 100,
        timeoutMs: 10000,
      }),
      /size limit|curl exit 63|exceeds/i,
    );
    assert.ok(!fs.existsSync(tooSmall));
  } finally {
    await closeServer(server);
    cleanup(dir);
  }
});

test('proxy credentials are never echoed in results or error messages', async () => {
  const dir = tmp();
  const {server, port} = await startProxy((req, res) => {
    res.writeHead(200, {'content-type': 'text/plain'});
    res.end('OK');
  });
  try {
    const dest = path.join(dir, 'cred.txt');
    const r = await download('http://example.invalid/cred.txt', dest, {
      proxy: `http://user:secret@127.0.0.1:${port}`,
      noProxy: '',
      retries: 0,
      timeoutMs: 10000,
    });
    assert.equal(fs.readFileSync(dest, 'utf8'), 'OK');
    assert.ok(!JSON.stringify(r).includes('secret'));
    assert.equal(r.proxy, `http://127.0.0.1:${port}`);
  } finally {
    await closeServer(server);
  }
  const bad = await startProxy((req, res) => {
    res.writeHead(403, {'content-type': 'text/html'});
    res.end('forbidden');
  });
  try {
    await assert.rejects(
      download('http://example.invalid/forbidden.txt', path.join(dir, 'forbidden.txt'), {
        proxy: `http://user:secret@127.0.0.1:${bad.port}`,
        noProxy: '',
        retries: 0,
        timeoutMs: 10000,
      }),
      (e) => {
        assert.ok(!String(e.message).includes('secret'), `credential leaked in error: ${e.message}`);
        assert.match(String(e.message), /HTTP 403/);
        return true;
      },
    );
  } finally {
    await closeServer(bad.server);
    cleanup(dir);
  }
});
