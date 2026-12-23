import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  atomicWriteJson,
  isStale,
  scanEnvironment,
} from '../scripts/env-scan.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const ENV_SCAN = path.resolve(here, '..', 'scripts', 'env-scan.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zskill-context-test-'));
const cleanup = (dir) => fs.rmSync(dir, {recursive: true, force: true});
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');

function ok(stdout, stderr = '') {
  return {status: 0, stdout, stderr, error: null};
}
function missing() {
  return {status: 1, stdout: '', stderr: 'not found', error: null};
}

function baseRunner(overrides = {}) {
  return (cmd, args) => {
    const key = `${cmd} ${args.join(' ')}`;
    for (const [pattern, value] of Object.entries(overrides)) {
      if (key.includes(pattern)) return typeof value === 'function' ? value(cmd, args) : value;
    }
    if (cmd === 'sh' && args[0] === '-c') return missing();
    if (cmd === 'where') return missing();
    return missing();
  };
}

test('isStale handles valid/invalid inputs', () => {
  assert.equal(isStale({staleAfter: '2020-01-01T00:00:00.000Z'}, new Date('2026-01-01T00:00:00.000Z')), true);
  assert.equal(isStale({staleAfter: '2030-01-01T00:00:00.000Z'}, new Date('2026-01-01T00:00:00.000Z')), false);
});

test('scanEnvironment records tools, packages, freshness and sanitized proxy with an injected runner', () => {
  const runner = baseRunner({
    'sh -c command -v npm': ok('/usr/bin/npm\n'),
    'npm --version': ok('10.9.4\n'),
    'sh -c command -v python3': ok('/usr/bin/python3\n'),
    'python3 --version': ok('Python 3.11.9\n'),
    'python3 -m pip --version': ok('pip 24.0 from /usr/lib/python3/dist-packages/pip (python 3.11)\n'),
    'sh -c command -v git': ok('/usr/bin/git\n'),
    'git --version': ok('git version 2.45.0\n'),
  });
  const now = new Date('2026-01-01T00:00:00.000Z');
  const snap = scanEnvironment({
    platform: 'linux',
    env: {PATH: '/usr/bin'},
    runner,
    now,
    staleDays: 7,
    skipWsl: true,
    overrides: {},
    proxyProbe: {proxy: 'http://user:secret@proxy.local:8080', proxies: {http: {sanitized: 'http://proxy.local:8080', auth: true}, https: null}, source: 'env', warnings: []},
  });
  assert.equal(snap.schema, 1);
  assert.equal(snap.generatedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(snap.staleAfter, '2026-01-08T00:00:00.000Z');
  assert.equal(snap.host.platform, 'linux');
  assert.equal(snap.tools.npm.available, true);
  assert.equal(snap.tools.npm.version, '10.9.4');
  assert.equal(snap.tools.npm.source, 'PATH');
  assert.equal(snap.tools.npm.path, '/usr/bin/npm');
  assert.equal(snap.tools.python.version, '3.11.9');
  assert.equal(snap.tools.git.version, '2.45.0');
  assert.equal(snap.proxy.proxy, 'http://proxy.local:8080');
  assert.ok(!JSON.stringify(snap).includes('secret'));
  assert.equal(snap.tools.curl.available, false);
  assert.equal(snap.tools.curl.source, 'missing');
});

test('missing tools and command failures are recorded without aborting the scan', () => {
  const runner = baseRunner({
    'sh -c command -v npm': ok('/usr/bin/npm\n'),
    'npm --version': {status: null, stdout: '', stderr: '', error: 'spawnSync npm ETIMEDOUT'},
    'sh -c command -v python3': ok('/usr/bin/python3\n'),
    'python3 --version': missing(),
  });
  const snap = scanEnvironment({platform: 'linux', env: {}, runner, skipWsl: true, overrides: {}, proxyProbe: {proxy: null, proxies: {http: null, https: null}, source: 'none', warnings: []}});
  assert.equal(snap.tools.npm.available, false);
  assert.match(snap.tools.npm.reason, /ETIMEDOUT/);
  assert.equal(snap.tools.python.available, false);
});

test('Windows PATH resolution prefers .cmd over extensionless shims', () => {
  const runner = baseRunner({
    'where npm': ok('C:\\tools\\npm\r\nC:\\tools\\npm.cmd\r\n'),
    'C:\\tools\\npm.cmd --version': ok('10.9.4\r\n'),
    'where git': missing(),
    'where curl': missing(),
    'where gcc': missing(),
    'where python': missing(),
  });
  const snap = scanEnvironment({platform: 'win32', env: {PATH: 'C:\\tools'}, runner, skipWsl: true, overrides: {}, proxyProbe: {proxy: null, proxies: {http: null, https: null}, source: 'none', warnings: []}});
  assert.equal(snap.tools.npm.available, true);
  assert.equal(snap.tools.npm.command, 'C:\\tools\\npm.cmd');
  assert.equal(snap.tools.npm.version, '10.9.4');
});

test('invalid overrides JSON is tolerated with a warning', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'env.overrides.json');
    fs.writeFileSync(file, '{not json', 'utf8');
    const snap = scanEnvironment({platform: process.platform, env: {PATH: ''}, runner: baseRunner(), skipWsl: true, overridesPath: file, proxyProbe: {proxy: null, proxies: {http: null, https: null}, source: 'none', warnings: []}});
    assert.ok(snap.warnings.some((w) => /cannot parse overrides/.test(w)));
  } finally {
    cleanup(dir);
  }
});

test('atomicWriteJson writes parseable JSON and CLI --json/--write works', () => {
  const dir = tmp();
  try {
    const out = path.join(dir, 'env.json');
    const overrides = path.join(dir, 'env.overrides.json');
    fs.writeFileSync(overrides, JSON.stringify({}), 'utf8');
    const r = spawnSync(process.execPath, [
      ENV_SCAN, '--json', '--write', '--out', out, '--overrides', overrides,
      '--no-wsl',
    ], {
      encoding: 'utf8',
      env: {...process.env, HTTP_PROXY: 'http://user:secret@proxy.local:8080', HTTPS_PROXY: 'http://user:secret@proxy.local:8080', NO_PROXY: ''},
      timeout: 60000,
    });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(!r.stdout.includes('secret'), 'CLI output leaked a proxy credential');
    const snap = JSON.parse(r.stdout);
    assert.equal(snap.proxy.proxy, 'http://proxy.local:8080');
    assert.ok(fs.existsSync(out));
    const written = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.ok(written.generatedAt && written.staleAfter);

    atomicWriteJson(out, {hello: 'world'});
    assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), {hello: 'world'});
  } finally {
    cleanup(dir);
  }
});

test('context templates and routes are present and single-writer rules are documented', () => {
  const contextRef = read('skills/work/references/context.md');
  const template = read('skills/work/templates/context.md');
  const glossary = read('skills/work/templates/glossary.md');
  const work = read('skills/work/SKILL.md');
  for (const phrase of ['机器事实', '项目上下文', '可验证断言', '主控唯一写者', 'generatedAt', 'staleAfter', '先读再探', '增量', '注意力预算', '变更控制', '长任务/卡住止损']) {
    assert.ok(contextRef.includes(phrase), `context.md missing: ${phrase}`);
  }
  for (const phrase of ['目标与权威指针', '机器环境引用', '统一口径', '冻结产物与哈希', '变更 / 交接 / 决策记录']) {
    assert.ok(template.includes(phrase), `context template missing: ${phrase}`);
  }
  for (const phrase of ['术语/标准写法', '读法/展开', '来源/owner']) {
    assert.ok(glossary.includes(phrase), `glossary template missing: ${phrase}`);
  }
  assert.ok(work.includes('context.md'), 'work kernel does not route to context.md');
  assert.ok(work.includes('network.md'), 'work kernel does not route to network.md');
});
