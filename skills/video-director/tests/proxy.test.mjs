import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {boundedNetworkEnv, getProxyEnv} from '../scripts/_util.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, '..', 'scripts');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zskill-vd-proxy-'));
const cleanup = (dir) => fs.rmSync(dir, {recursive: true, force: true});

test('getProxyEnv injects env proxy and bounded npm/git network settings', () => {
  const p = getProxyEnv({PATH: process.env.PATH, HTTP_PROXY: 'http://proxy.local:8080', HTTPS_PROXY: 'http://proxy.local:8080', NO_PROXY: ''});
  assert.equal(p.env.HTTP_PROXY, 'http://proxy.local:8080');
  assert.equal(p.env.http_proxy, 'http://proxy.local:8080');
  assert.equal(p.env.HTTPS_PROXY, 'http://proxy.local:8080');
  assert.equal(p.detection.proxy.sanitized, 'http://proxy.local:8080');
  const bounded = boundedNetworkEnv(p.env);
  assert.ok(Number(bounded.npm_config_fetch_timeout) > 0);
  assert.ok(Number(bounded.npm_config_fetch_retries) >= 0);
  assert.equal(bounded.GIT_HTTP_LOW_SPEED_TIME, '60');
});

test('getProxyEnv rejects SOCKS instead of misusing it', () => {
  assert.throws(
    () => getProxyEnv({PATH: process.env.PATH, HTTP_PROXY: 'socks5://proxy.local:1080', HTTPS_PROXY: 'socks5://proxy.local:1080', NO_PROXY: ''}),
    /SOCKS/,
  );
});

test('_util.run passes opts.env to the child process', () => {
  const dir = tmp();
  try {
    const script = path.join(dir, 'check-run.mjs');
    const utilUrl = pathToFileURL(path.join(scripts, '_util.mjs')).href;
    fs.writeFileSync(script, [
      `import {run} from ${JSON.stringify(utilUrl)};`,
      `run(process.execPath, ['-e', 'console.log("ENV=" + process.env.HTTP_PROXY)'], process.cwd(), {env: {HTTP_PROXY: 'http://proxy.local:8080'}});`,
    ].join('\n'), 'utf8');
    const r = spawnSync(process.execPath, [script], {cwd: dir, encoding: 'utf8'});
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /ENV=http:\/\/proxy\.local:8080/);
  } finally {
    cleanup(dir);
  }
});

test('new.mjs npm install receives the proxy env (fake npm entry test)', () => {
  const dir = tmp();
  try {
    const target = path.join(dir, 'video');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, {recursive: true});
    const log = path.join(bin, 'npm-proxy.log');
    fs.writeFileSync(path.join(bin, 'npm.cmd'), `@echo off\r\necho %HTTP_PROXY%> "${log}"\r\nexit /b 0\r\n`, 'utf8');
    const env = {
      ...process.env,
      PATH: `${bin};${process.env.PATH}`,
      HTTP_PROXY: 'http://proxy.local:8080',
      HTTPS_PROXY: 'http://proxy.local:8080',
      NO_PROXY: '',
    };
    const r = spawnSync(process.execPath, [path.join(scripts, 'new.mjs'), target], {cwd: dir, encoding: 'utf8', env});
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(fs.readFileSync(log, 'utf8').trim(), 'http://proxy.local:8080');
  } finally {
    cleanup(dir);
  }
});

test('shotcraft.mjs git fetch receives the proxy env and bounded low-speed args (fake git entry test)', () => {
  const dir = tmp();
  try {
    const target = path.join(dir, 'shotcraft');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, {recursive: true});
    const log = path.join(bin, 'git.log');
    const fakeGit = path.join(bin, 'fake-git.js');
    const pin = '94b137823f3ecc727b72b15bab47877f99f4d2b2';
    fs.writeFileSync(fakeGit, `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const log = ${JSON.stringify(log)};
fs.appendFileSync(log, JSON.stringify({args, httpProxy: process.env.HTTP_PROXY || null}) + '\\n');
const target = args[1];
const has = (x) => args.includes(x);
if (has('rev-parse')) { console.log(${JSON.stringify(pin)}); process.exit(0); }
if (has('checkout')) {
  const dirs = ['references/shots', 'references/sequences', 'demos', 'assets/lib', 'gallery/api'];
  for (const d of dirs) fs.mkdirSync(path.join(target, d), {recursive: true});
  for (const f of ['SKILL.md', 'references/pipeline.md', 'references/aesthetic-rules.md', 'references/final-review.md', 'references/sound-design.md']) {
    fs.mkdirSync(path.dirname(path.join(target, f)), {recursive: true});
    fs.writeFileSync(path.join(target, f), 'fixture\\n', 'utf8');
  }
  fs.writeFileSync(path.join(target, 'gallery/api/library.json'), JSON.stringify({cards: [{name: 'fixture-card', category: 'fixture'}]}), 'utf8');
}
process.exit(0);
`, 'utf8');
    fs.writeFileSync(path.join(bin, 'git.cmd'), `@echo off\r\nnode "%~dp0fake-git.js" %*\r\n`, 'utf8');
    const env = {
      ...process.env,
      PATH: `${bin};${process.env.PATH}`,
      ZSKILL_GIT_BIN: path.join(bin, 'git.cmd'),
      HTTP_PROXY: 'http://proxy.local:8080',
      HTTPS_PROXY: 'http://proxy.local:8080',
      NO_PROXY: '',
    };
    const r = spawnSync(process.execPath, [path.join(scripts, 'shotcraft.mjs'), 'ensure', '--dir', target, '--no-link'], {cwd: dir, encoding: 'utf8', env});
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const lines = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
    const fetch = lines.find((l) => l.args.includes('fetch'));
    assert.ok(fetch, 'fake git never saw fetch');
    assert.equal(fetch.httpProxy, 'http://proxy.local:8080');
    assert.ok(fetch.args.includes('http.lowSpeedLimit=1000'));
    assert.ok(fetch.args.includes('http.lowSpeedTime=60'));
    assert.match(r.stdout, /network: proxy env/);
  } finally {
    cleanup(dir);
  }
});
