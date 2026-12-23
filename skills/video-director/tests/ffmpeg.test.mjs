import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const mjs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/_ffmpeg.mjs');
const url = 'file:///' + mjs.replace(/\\/g, '/');
const {resolve} = await import(url);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ffmpeg-resolver-'));
const fake = (name) => { const p = path.join(tmp, name); fs.writeFileSync(p, ''); return p; };
const ffmpeg = fake('ffmpeg.exe'), ffprobe = fake('ffprobe.exe'), ffprobe2 = fake('ffprobe-b.exe');

test('env.overrides.json wins over env vars and snapshot', () => {
  const md = fs.mkdtempSync(path.join(tmp, 'md-'));
  fs.writeFileSync(path.join(md, 'env.overrides.json'), JSON.stringify({ffmpeg, ffprobe}));
  fs.writeFileSync(path.join(md, 'env.json'), JSON.stringify({tools:{ffmpeg:{available:true, path:ffprobe2}}}));
  assert.equal(resolve('ffmpeg', {env:{}, platform:'win32', machineDir:md}), ffmpeg);
  assert.equal(resolve('ffprobe', {env:{FFPROBE_PATH:ffprobe2}, platform:'win32', machineDir:md}), ffprobe);
});

test('FFMPEG_PATH overrides snapshot; ffprobe sibling derived', () => {
  const md = fs.mkdtempSync(path.join(tmp, 'md-'));
  fs.writeFileSync(path.join(md, 'env.json'), JSON.stringify({tools:{ffmpeg:{available:true, path:ffprobe2}}}));
  assert.equal(resolve('ffmpeg', {env:{FFMPEG_PATH:ffmpeg}, platform:'win32', machineDir:md}), ffmpeg);
  assert.equal(resolve('ffprobe', {env:{FFMPEG_PATH:ffmpeg}, platform:'win32', machineDir:md}), ffprobe);
});

test('explicit source pointing to a missing file throws with source name', () => {
  const md = fs.mkdtempSync(path.join(tmp, 'md-'));
  const missing = path.join(tmp, 'nope.exe');
  assert.throws(() => resolve('ffmpeg', {env:{FFMPEG_PATH:missing}, platform:'win32', machineDir:md}), /FFMPEG_PATH/);
});

test('snapshot-only: resolves from env.json when no overrides/env and PATH has no ffmpeg', () => {
  const md = fs.mkdtempSync(path.join(tmp, 'md-'));
  fs.writeFileSync(path.join(md, 'env.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    tools: {ffmpeg: {available: true, path: ffmpeg}, ffprobe: {available: true, path: ffprobe}},
  }));
  // No env.overrides.json, no env vars, empty PATH -> snapshot branch (the real machine path).
  assert.equal(resolve('ffmpeg', {env: {PATH: ''}, platform: 'win32', machineDir: md}), ffmpeg);
  assert.equal(resolve('ffprobe', {env: {PATH: ''}, platform: 'win32', machineDir: md}), ffprobe);
});

test('FFMPEG_PATH pointing to a directory resolves to its exe', () => {
  const md = fs.mkdtempSync(path.join(tmp, 'md-'));
  const dir = path.join(tmp, 'ffmpeg-dir'); fs.mkdirSync(dir, {recursive:true});
  fs.writeFileSync(path.join(dir, 'ffmpeg.exe'), '');
  assert.equal(resolve('ffmpeg', {env: {FFMPEG_PATH: dir}, platform: 'win32', machineDir: md}), path.join(dir, 'ffmpeg.exe'));
});

test('win32 rejects .cmd shim', () => {
  const md = fs.mkdtempSync(path.join(tmp, 'md-'));
  const shim = path.join(tmp, 'ffmpeg.cmd'); fs.writeFileSync(shim, '');
  assert.throws(() => resolve('ffmpeg', {env:{FFMPEG_PATH:shim}, platform:'win32', machineDir:md}), /\.exe/);
});

test('CLI --print works via a REAL junction and import has no side effect', () => {
  const r = spawnSync(process.execPath, [mjs, '--print', 'ffmpeg'], {encoding:'utf8'});
  assert.equal(r.status, 0);
  assert.ok(r.stdout.trim().length > 0);
  // Real junction: reproduce the bug found by behavior-recheck (path comparison broke CLI).
  if (process.platform === 'win32') {
    const link = path.join(tmp, 'junction-link');
    try { fs.symlinkSync(path.dirname(mjs), link, 'junction'); } catch { /* symlink may be restricted */ }
    if (fs.existsSync(link)) {
      const viaLink = spawnSync(process.execPath, [path.join(link, '_ffmpeg.mjs'), '--print', 'ffmpeg'], {encoding:'utf8'});
      assert.equal(viaLink.status, 0, `junction CLI failed: ${viaLink.stderr}`);
      assert.ok(viaLink.stdout.trim().length > 0, 'junction CLI stdout empty');
    }
  }
  const imp = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(url)}).then(()=>console.log('OK'))`], {encoding:'utf8'});
  assert.equal(imp.status, 0);
  assert.equal(imp.stdout.trim(), 'OK');
});

test('path with spaces is returned unchanged', () => {
  const md = fs.mkdtempSync(path.join(tmp, 'md-'));
  const spaced = path.join(tmp, 'Program Files'); fs.mkdirSync(spaced, {recursive:true});
  const exe = path.join(spaced, 'ffmpeg.exe'); fs.writeFileSync(exe, '');
  assert.equal(resolve('ffmpeg', {env:{FFMPEG_PATH:spaced}, platform:'win32', machineDir:md}), exe);
});

test('nothing configured throws an actionable error', () => {
  const md = fs.mkdtempSync(path.join(tmp, 'md-'));
  const emptyEnv = {PATH: ''};
  assert.throws(() => resolve('ffmpeg', {env:emptyEnv, platform:'win32', machineDir:md}), /FFMPEG_PATH|env\.overrides|env-scan/);
});

test('JS and Python resolvers agree on the same binary', {skip: process.platform === 'win32' && !hasPython()}, () => {
  const r = spawnSync(process.execPath, [mjs, '--print', 'ffmpeg'], {encoding:'utf8'});
  assert.equal(r.status, 0);
  const pr = spawnSync('python', ['-c', `import sys; sys.path.insert(0, r'${path.dirname(mjs)}'); import _ffmpeg; print(_ffmpeg.ffmpeg_bin())`], {encoding:'utf8'});
  assert.equal(pr.status, 0, `python bridge failed: ${pr.stderr}`);
  assert.ok(pr.stdout.trim(), 'python bridge produced no output');
  assert.equal(pr.stdout.trim(), r.stdout.trim());
});

function hasPython() {
  const r = spawnSync('python', ['--version'], {encoding:'utf8'});
  return r.status === 0;
}

test.after(() => { try { fs.rmSync(tmp, {recursive:true, force:true}); } catch {} });
