import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {spawn, spawnSync} from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const FACTS = path.resolve(here, '..', 'scripts', 'facts.mjs');

function newProject() {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'zskill-facts-'));
  const r = run(p, ['init']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return p;
}

function run(project, args) {
  return spawnSync(process.execPath, [FACTS, ...args], {
    cwd: project,
    encoding: 'utf8',
    timeout: 120000,
  });
}

function runAsync(project, args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [FACTS, ...args], {cwd: project, env, windowsHide: true});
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

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({server, port: server.address().port}));
  });
}

const closeServer = (server) => new Promise((resolve) => server.close(resolve));

function downloadSpec(id, url, extra = {}) {
  return {
    id,
    type: 'paper',
    provenance: 'independent',
    title: `Fixture ${id}`,
    year: '2026',
    locator: 'fixture download',
    excerpt: 'fixture excerpt',
    url,
    ...extra,
  };
}

function writeJson(project, name, data) {
  const file = path.join(project, name);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  return file;
}

function readLedger(project) {
  return JSON.parse(fs.readFileSync(path.join(project, '.dsh', 'facts.json'), 'utf8'));
}

function writeLedger(project, data) {
  writeJson(project, '.dsh/facts.json', data);
}

function addTextSource(project, id, {
  type = 'standard',
  provenance = 'independent',
  excerpt = 'The moon is made of green cheese.',
  text = 'Fixture standard. The moon is made of green cheese. Additional clause.',
  extra = {},
} = {}) {
  const file = `materials/${id}.txt`;
  fs.mkdirSync(path.join(project, 'materials'), {recursive: true});
  fs.writeFileSync(path.join(project, file), text, 'utf8');
  const spec = {
    id,
    type,
    provenance,
    title: `Fixture ${id}`,
    locator: 'fixture §1',
    excerpt,
    artifactPath: file,
    ...extra,
  };
  if (type === 'standard') {
    spec.edition = spec.edition || 'Fixture-1';
    spec.publicationStatus = spec.publicationStatus || 'formal';
  }
  if (type === 'source-code') spec.commit = spec.commit || 'abc123';
  if (type === 'official-doc') spec.version = spec.version || '1.0';
  if (type === 'paper') spec.year = spec.year || '2026';
  if (type === 'dynamic-data') {
    spec.queriedAt = spec.queriedAt || new Date().toISOString();
    spec.queryMethod = spec.queryMethod || 'fixture query';
  }
  const f = writeJson(project, `spec-${id}-source.json`, spec);
  const r = run(project, ['source', '--spec', f]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return readLedger(project).sources.find((s) => s.id === id);
}

function addClaim(project, id, sourceId, statement, {
  modality = 'normative',
  scope = 'fixture scope',
  extra = {},
} = {}) {
  const spec = {
    id,
    statement,
    modality,
    scope,
    sources: sourceId ? [sourceId] : [],
    status: 'unverified',
    ...extra,
  };
  const f = writeJson(project, `spec-${id}-claim.json`, spec);
  const r = run(project, ['claim', '--spec', f]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
}

function signClaim(project, id, {reviewer = 'fixture-reviewer', independent = true} = {}) {
  const digestResult = run(project, ['digest', '--claim', id]);
  assert.equal(digestResult.status, 0, digestResult.stderr + digestResult.stdout);
  const digest = JSON.parse(digestResult.stdout).contentDigest;
  const ledger = readLedger(project);
  const c = ledger.claims.find((x) => x.id === id);
  c.status = 'supported';
  c.review = {
    reviewer,
    at: new Date().toISOString(),
    independent,
    verdict: 'supports',
    contentDigest: digest,
    note: 'fixture semantic review (gate test, not a factual claim about the fixture)',
  };
  writeLedger(project, ledger);
}

test('valid normative claim with a real excerpt passes; missing source fails', () => {
  const p = newProject();
  addTextSource(p, 's1');
  addClaim(p, 'c1', 's1', 'The fixture says the moon is made of green cheese.');
  signClaim(p, 'c1');
  const ok = run(p, ['check', '--json']);
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  const ledger = readLedger(p);
  ledger.claims.find((c) => c.id === 'c1').sources = [];
  writeLedger(p, ledger);
  const bad = run(p, ['check']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /unknown source|contentDigest|primary standard/);
  fs.rmSync(p, {recursive: true, force: true});
});

test('a fake excerpt on a real text artifact fails', () => {
  const p = newProject();
  addTextSource(p, 's1', {excerpt: 'This sentence does not occur in the fixture.'});
  const r = run(p, ['check']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /excerpt does not occur/);
  fs.rmSync(p, {recursive: true, force: true});
});

test('changing an artifact after recording it makes the evidence stale', () => {
  const p = newProject();
  addTextSource(p, 's1');
  addClaim(p, 'c1', 's1', 'The fixture says the moon is made of green cheese.');
  signClaim(p, 'c1');
  const ledger = readLedger(p);
  const source = ledger.sources.find((s) => s.id === 's1');
  fs.appendFileSync(path.join(p, source.artifact.path), '\nchanged', 'utf8');
  const r = run(p, ['check']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /artifact hash changed/);
  fs.rmSync(p, {recursive: true, force: true});
});

test('review contentDigest binds claim text and fails after a post-review edit', () => {
  const p = newProject();
  addTextSource(p, 's1');
  addClaim(p, 'c1', 's1', 'The fixture says the moon is made of green cheese.');
  signClaim(p, 'c1');
  const ledger = readLedger(p);
  ledger.claims.find((c) => c.id === 'c1').statement = 'A rewritten claim.';
  writeLedger(p, ledger);
  const r = run(p, ['check']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /review\.contentDigest does not match/);
  fs.rmSync(p, {recursive: true, force: true});
});

test('user-provided standard image requires artifact inspection, not fake independence', () => {
  const p = newProject();
  fs.mkdirSync(path.join(p, 'materials'), {recursive: true});
  fs.writeFileSync(path.join(p, 'materials', 'page.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  const spec = {
    id: 's-img',
    type: 'standard',
    provenance: 'user-provided',
    title: 'User supplied standard page',
    edition: 'Fixture-1',
    publicationStatus: 'formal',
    locator: 'page 1',
    excerpt: 'visible standard text',
    artifactPath: 'materials/page.png',
    artifactType: 'image',
  };
  const f = writeJson(p, 'spec-image.json', spec);
  const r = run(p, ['source', '--spec', f]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  addClaim(p, 'c1', 's-img', 'The visible standard value is ten.');
  signClaim(p, 'c1');
  const missing = run(p, ['check']);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /artifactReview/);
  const ledger = readLedger(p);
  const source = ledger.sources.find((s) => s.id === 's-img');
  source.artifactReview = {
    reviewer: 'fixture-image-reviewer',
    at: new Date().toISOString(),
    sha256: source.artifact.sha256,
    artifactInspected: true,
    note: 'fixture gate test',
  };
  writeLedger(p, ledger);
  const ok = run(p, ['check']);
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.equal(source.provenance, 'user-provided');
  fs.rmSync(p, {recursive: true, force: true});
});

test('probe records executable hash and detects a changed tool', () => {
  const p = newProject();
  const tool = path.join(p, 'tool.cmd');
  fs.writeFileSync(tool, '@echo off\r\necho v1\r\n', 'utf8');
  const spec = {
    id: 'env-fake',
    label: 'Fixture tool',
    tool: 'fixture-tool',
    executable: tool,
    version: 'v1',
    target: 'x64',
    abi: 'fixture-abi',
    network: 'offline',
    dependencies: 'none',
    args: ['--version'],
    commands: [{label: 'version', cmd: `"${tool}" --version`}],
  };
  const f = writeJson(p, 'spec-env.json', spec);
  const probe = run(p, ['probe', '--spec', f]);
  assert.equal(probe.status, 0, probe.stderr + probe.stdout);
  const ledger = readLedger(p);
  const env = ledger.environments.find((e) => e.id === 'env-fake');
  assert.equal(env.ok, true);
  assert.match(env.executableSha256, /^[a-f0-9]{64}$/);
  const ok = run(p, ['check']);
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  fs.writeFileSync(tool, '@echo off\r\necho v2\r\n', 'utf8');
  const stale = run(p, ['check']);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /executable hash changed/);
  fs.rmSync(p, {recursive: true, force: true});
});

test('probe resolves a tool through the host PATH and records its real version', () => {
  const p = newProject();
  const spec = {
    id: 'env-node',
    label: 'Host Node resolved from PATH',
    tool: 'node',
    target: process.arch,
    abi: 'fixture-abi',
    network: 'local probe; no network used',
    dependencies: 'host node from PATH',
    commands: [{label: 'version', cmd: 'node --version'}],
  };
  const f = writeJson(p, 'spec-env-node.json', spec);
  const probe = run(p, ['probe', '--spec', f]);
  assert.equal(probe.status, 0, probe.stderr + probe.stdout);
  const env = readLedger(p).environments.find((e) => e.id === 'env-node');
  assert.equal(env.ok, true);
  assert.match(env.version, /^v\d+/);
  assert.ok(fs.existsSync(env.executable), env.executable);
  assert.match(env.executableSha256, /^[a-f0-9]{64}$/);
  const ok = run(p, ['check']);
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  fs.rmSync(p, {recursive: true, force: true});
});

test('dynamic claims need queriedAt/queryMethod; missing time fails', () => {
  const p = newProject();
  addTextSource(p, 'd1', {type: 'dynamic-data', extra: {queriedAt: new Date().toISOString(), queryMethod: 'fixture API call'}});
  addClaim(p, 'c1', 'd1', 'The dynamic value is 42.', {modality: 'dynamic'});
  signClaim(p, 'c1');
  assert.equal(run(p, ['check']).status, 0);
  const ledger = readLedger(p);
  delete ledger.sources.find((s) => s.id === 'd1').queriedAt;
  writeLedger(p, ledger);
  const bad = run(p, ['check']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /queriedAt/);
  fs.rmSync(p, {recursive: true, force: true});
});

test('a draft standard cannot support a normative claim as if it were formal', () => {
  const p = newProject();
  addTextSource(p, 's1', {extra: {publicationStatus: 'draft'}});
  addClaim(p, 'c1', 's1', 'The draft says the moon is made of green cheese.');
  signClaim(p, 'c1');
  const r = run(p, ['check']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /publicationStatus formal\/superseded|primary standard/);
  fs.rmSync(p, {recursive: true, force: true});
});

test('source download succeeds with validation and records url/http fields', async () => {
  const {server, port} = await startServer((req, res) => {
    const body = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('fixture pdf body')]);
    res.writeHead(200, {'content-type': 'application/pdf', 'content-length': String(body.length)});
    res.end(body);
  });
  const p = newProject();
  try {
    const spec = writeJson(p, 'spec-download-ok.json', downloadSpec('s-dl', `http://127.0.0.1:${port}/ok.pdf`));
    const r = await runAsync(p, ['source', '--spec', spec, '--timeout', '5', '--retries', '0'], {...process.env, NO_PROXY: '*', no_proxy: '*', HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: ''});
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const source = readLedger(p).sources.find((s) => s.id === 's-dl');
    assert.equal(source.httpStatus, 200);
    assert.equal(source.contentType, 'application/pdf');
    assert.match(source.url, /\/ok\.pdf$/);
    assert.equal(source.artifact.type, 'pdf');
    assert.ok(fs.existsSync(path.join(p, source.artifact.path)));
    assert.match(source.artifact.sha256, /^[a-f0-9]{64}$/);
  } finally {
    await closeServer(server);
    fs.rmSync(p, {recursive: true, force: true});
  }
});

test('source download 404 fails without destroying an existing artifact', async () => {
  const {server, port} = await startServer((req, res) => {
    res.writeHead(404, {'content-type': 'text/html'});
    res.end('<html>missing</html>');
  });
  const p = newProject();
  try {
    const dir = path.join(p, '.dsh', 'evidence', 's-404');
    fs.mkdirSync(dir, {recursive: true});
    const existing = path.join(dir, 'missing.pdf');
    fs.writeFileSync(existing, 'OLD', 'utf8');
    const spec = writeJson(p, 'spec-download-404.json', downloadSpec('s-404', `http://127.0.0.1:${port}/missing.pdf`));
    const r = await runAsync(p, ['source', '--spec', spec, '--timeout', '5', '--retries', '0'], {...process.env, NO_PROXY: '*', no_proxy: '*', HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: ''});
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /HTTP 404/);
    assert.equal(fs.readFileSync(existing, 'utf8'), 'OLD');
    assert.equal(readLedger(p).sources.length, 0);
  } finally {
    await closeServer(server);
    fs.rmSync(p, {recursive: true, force: true});
  }
});

test('source download rejects an HTML error page served for a .pdf URL', async () => {
  const {server, port} = await startServer((req, res) => {
    res.writeHead(200, {'content-type': 'text/html'});
    res.end('<!doctype html><html><body>login required</body></html>');
  });
  const p = newProject();
  try {
    const spec = writeJson(p, 'spec-download-html.json', downloadSpec('s-html', `http://127.0.0.1:${port}/fake.pdf`));
    const r = await runAsync(p, ['source', '--spec', spec, '--timeout', '5', '--retries', '0'], {...process.env, NO_PROXY: '*', no_proxy: '*', HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: ''});
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not a PDF/);
    assert.ok(!fs.existsSync(path.join(p, '.dsh', 'evidence', 's-html', 'fake.pdf')));
  } finally {
    await closeServer(server);
    fs.rmSync(p, {recursive: true, force: true});
  }
});

test('source download timeout fails boundedly', async () => {
  const {server, port} = await startServer((req, res) => {
    setTimeout(() => {
      res.writeHead(200, {'content-type': 'text/plain'});
      res.end('late');
    }, 2000);
  });
  const p = newProject();
  try {
    const spec = writeJson(p, 'spec-download-timeout.json', downloadSpec('s-slow', `http://127.0.0.1:${port}/slow.txt`));
    const started = Date.now();
    const r = await runAsync(p, ['source', '--spec', spec, '--timeout', '0.5', '--retries', '0'], {...process.env, NO_PROXY: '*', no_proxy: '*', HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: ''});
    const elapsed = Date.now() - started;
    assert.notEqual(r.status, 0);
    assert.ok(elapsed < 5000, `timeout took too long: ${elapsed}ms`);
    assert.match(r.stderr, /timeout|aborted|download failed/i);
  } finally {
    await closeServer(server);
    fs.rmSync(p, {recursive: true, force: true});
  }
});
