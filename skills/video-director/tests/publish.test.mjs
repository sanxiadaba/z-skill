import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {writeStamp} from '../scripts/_guard.mjs';
import {ffmpegBin, ffprobeBin} from '../scripts/_ffmpeg.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(here, '..');
const PUBLISH = path.join(SKILL, 'scripts', 'publish.mjs');

const hasFfmpeg = () => {
  try {
    const a = spawnSync(ffmpegBin(), ['-version'], {encoding: 'utf8'});
    const b = spawnSync(ffprobeBin(), ['-version'], {encoding: 'utf8'});
    return a.status === 0 && b.status === 0;
  } catch { return false; }
};

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, content, 'utf8');
};

test('publish non-check writes external-only citations and does not crash on missing environments', {skip: !hasFfmpeg()}, () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-publish-'));
  write(path.join(project, 'project.json'), JSON.stringify({
    title: 't',
    fps: 30,
    referencesSeconds: 0,
    subtitle: {fontSize: 46},
    mix: {bgmFile: ''},
    publish: {title: '标题', description: '简介', tags: ['x'], chapters: []},
    credits: '无第三方素材',
  }, null, 2));
  write(path.join(project, 'src/data/timeline.json'), JSON.stringify({
    fps: 30,
    totalFrames: 30,
    referencesSeconds: 0,
    referencesFrames: 0,
    lines: [],
  }, null, 2));
  const sources = [
    {id: 's-doc', type: 'official-doc', provenance: 'official', title: 'GCC docs', locator: 'Overview', url: 'https://gcc.gnu.org/onlinedocs/cpp/Overview.html', excerpt: 'x'},
    {id: 's-local', type: 'other', provenance: 'independent', title: 'Lab run', locator: 'lab/logs/x.txt', excerpt: 'x'},
  ];
  const claims = sources.map((s, i) => ({id: `c${i + 1}`, status: 'supported', statement: `claim ${i + 1}`, sources: [s.id]}));
  write(path.join(project, '.dsh/facts.json'), JSON.stringify({
    schema: 1,
    task: 'fixture',
    claims,
    sources,
    environments: [{id: 'env', label: 'local', tool: 'gcc', version: '13', target: 'x', abi: 'x', os: 'linux', arch: 'x', network: 'off', dependencies: 'none'}],
  }, null, 2));
  write(path.join(project, '.dsh/video-facts.json'), JSON.stringify({
    schema: 1,
    narration: 'src/data/narration.json',
    coverage: [{cue: 'n01', segments: claims.map((c, i) => ({text: `seg${i}`, kind: 'fact', claims: [c.id]}))}],
    review: null,
  }, null, 2));
  const video = path.join(project, '成片.mp4');
  const r = spawnSync(ffmpegBin(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30', '-frames:v', '30', '-pix_fmt', 'yuv420p', video], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
  writeStamp(project, '成片.mp4');

  const run = spawnSync(process.execPath, [PUBLISH, '--project', project], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const info = fs.readFileSync(path.join(project, '发布信息.md'), 'utf8');
  const srcDoc = fs.readFileSync(path.join(project, '来源与许可.md'), 'utf8');
  assert.match(info, /GCC docs/);
  assert.match(info, /https:\/\/gcc\.gnu\.org/);
  assert.ok(!info.includes('Lab run'), 'local lab source must not appear in 发布信息.md');
  assert.ok(!srcDoc.includes('Lab run'), 'local lab source must not appear in 来源与许可.md');
  assert.ok(!srcDoc.includes('实测环境'), 'local environment section must not appear');
  assert.match(srcDoc, /不对外展示/);
});
