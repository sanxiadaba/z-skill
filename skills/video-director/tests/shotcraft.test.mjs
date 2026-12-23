import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {DEFAULT_SHOTCRAFT_DIR, SKILL_DIR, resolveShotcraftDir, storyboardCheck, storyboardInit} from '../scripts/_shotcraft.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(here, '..');
const CLI = path.join(SKILL, 'scripts', 'shotcraft.mjs');

function write(file, content) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, content, 'utf8');
}

function makeShotcraft() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-shotcraft-lib-'));
  for (const rel of [
    'SKILL.md',
    'references/pipeline.md',
    'references/aesthetic-rules.md',
    'references/final-review.md',
    'references/sound-design.md',
    'references/sequences/demo.md',
    'references/shots/effects/card-a.md',
    'references/shots/typography/card-b.md',
    'demos/effects/card-a/CardA.tsx',
    'assets/lib/README.md',
  ]) write(path.join(dir, rel), `# ${rel}\n`);
  write(path.join(dir, 'demos/effects/card-a/CardA.tsx'), 'export const CardA = () => null;\n');
  write(path.join(dir, 'gallery/api/library.json'), JSON.stringify({
    stats: {cardCount: 2, styleCount: 2},
    cards: [
      {name: 'card-a', category: 'effects', summary: 'A summary', use: 'use A', energy: '中', duration: '90f', source: 'references/shots/effects/card-a.md', styles: [{key: 'card-a', label: 'card-a', description: 'a'}]},
      {name: 'card-b', category: 'typography', summary: 'B summary', use: 'use B', energy: '低', duration: '60f', source: 'references/shots/typography/card-b.md', styles: [{key: 'card-b-v2', label: 'card-b-v2', description: 'b'}]},
    ],
  }, null, 2));
  return dir;
}

function makeProject({storyboard} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-sb-project-'));
  write(path.join(dir, 'project.json'), JSON.stringify({title: 't', fps: 30, mix: {bgmFile: ''}, publish: {chapters: []}}, null, 2));
  write(path.join(dir, 'src/data/narration.json'), JSON.stringify([
    {id: 'n01', sec: 0, text: '第一句。', read: '第一句。', gap: 0.5},
    {id: 'n02', sec: 0, text: '第二句。', read: '第二句。', gap: 0.4},
    {id: 'n03', sec: 1, text: '第三句。', read: '第三句。', gap: 0.5},
  ], null, 2));
  if (storyboard !== undefined) write(path.join(dir, 'lab/storyboard.json'), JSON.stringify(storyboard, null, 2));
  return dir;
}

const validStoryboard = () => ({
  version: 1,
  visualDirection: '纸面编辑感，左侧代码右侧讲解',
  motionPersonality: ['克制精密', '推近聚焦'],
  soundDirection: '无 BGM，少量真实拟音',
  bgm: {use: false, file: '', reason: '先保证人声清晰'},
  shots: [
    {id: 's01', cues: ['n01', 'n02'], card: 'card-a', action: '代码卡片推近并聚焦首行', transitionIn: 'cut', transitionOut: 'push-left', holdFrames: 30, sfx: []},
    {id: 's02', cues: ['n03'], card: 'card-b-v2', action: '逐字落下结论', transitionIn: 'wipe-left', transitionOut: 'cut', holdFrames: 30, sfx: ['whoosh']},
  ],
});

const cli = (args, env = {}, cwd = process.cwd()) => spawnSync(process.execPath, [CLI, ...args], {cwd, encoding: 'utf8', env: {...process.env, ...env}});

test('resolveShotcraftDir: default is the z-skill sibling video-shotcraft; env overrides', () => {
  assert.equal(DEFAULT_SHOTCRAFT_DIR, path.resolve(SKILL_DIR, '../../..', 'video-shotcraft'));
  assert.equal(path.basename(DEFAULT_SHOTCRAFT_DIR), 'video-shotcraft');
  const fixture = makeShotcraft();
  const old = process.env.VIDEO_SHOTCRAFT_DIR;
  process.env.VIDEO_SHOTCRAFT_DIR = fixture;
  try {
    assert.equal(resolveShotcraftDir(), fixture);
  } finally {
    if (old === undefined) delete process.env.VIDEO_SHOTCRAFT_DIR;
    else process.env.VIDEO_SHOTCRAFT_DIR = old;
  }
});

test('valid storyboard passes; card-name and style-key both resolve', () => {
  const lib = makeShotcraft();
  const project = makeProject({storyboard: validStoryboard()});
  const r = storyboardCheck(project, {dir: lib});
  assert.deepEqual(r.errors, []);
});

test('storyboard rejects unknown card, duplicate/missing/out-of-order cues, custom without reason, BGM mismatch', () => {
  const lib = makeShotcraft();
  const cases = [];
  let sb = validStoryboard();
  sb.shots[0].card = 'not-a-card';
  cases.push([sb, /unknown shotcraft card/]);
  sb = validStoryboard();
  sb.shots[1].cues = ['n02'];
  cases.push([sb, /already belongs|not covered|order/]);
  sb = validStoryboard();
  sb.shots[1].cues = ['n03', 'n01'];
  cases.push([sb, /out of narration order|already belongs|consecutive/]);
  sb = validStoryboard();
  sb.shots[1].cues = [];
  cases.push([sb, /not covered|cues must be/]);
  sb = validStoryboard();
  sb.shots[0].card = 'custom';
  cases.push([sb, /customReason/]);
  sb = validStoryboard();
  sb.bgm = {use: true, file: 'audio/bgm/x.mp3', reason: '测试'};
  cases.push([sb, /not found|differs/]);
  sb = validStoryboard();
  sb.shots[0].holdFrames = -1;
  cases.push([sb, /holdFrames/]);
  for (const [storyboard, re] of cases) {
    const project = makeProject({storyboard});
    const r = storyboardCheck(project, {dir: lib});
    assert.ok(r.errors.some((e) => re.test(e)), `expected ${re}, got: ${r.errors.join(' | ')}`);
  }
});

test('custom shot is allowed if customReason is given and one real card is still used', () => {
  const lib = makeShotcraft();
  const sb = validStoryboard();
  sb.shots[0] = {...sb.shots[0], card: 'custom', customReason: '借鉴 card-a 的推近语法，场景需要自定义代码高亮'};
  const r = storyboardCheck(makeProject({storyboard: sb}), {dir: lib});
  assert.deepEqual(r.errors, []);
});

test('storyboard init creates one placeholder shot per cue; check then fails until filled', () => {
  const lib = makeShotcraft();
  const project = makeProject();
  const out = storyboardInit(project);
  const sb = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(sb.shots.length, 3);
  assert.deepEqual(sb.shots.map((s) => s.cues), [['n01'], ['n02'], ['n03']]);
  assert.equal(sb.shots[0].card, 'TODO');
  const r = storyboardCheck(project, {dir: lib});
  assert.ok(r.errors.length > 0);
  assert.throws(() => storyboardInit(project), /refusing to overwrite/);
});

test('CLI: status/list/search/show/storyboard check work against fixture library', () => {
  const lib = makeShotcraft();
  const env = {VIDEO_SHOTCRAFT_DIR: lib};
  const st = cli(['status'], env);
  assert.equal(st.status, 0, st.stderr + st.stdout);
  assert.match(st.stdout, /cards: 2/);
  const list = cli(['list', '--json'], env);
  assert.equal(list.status, 0, list.stderr);
  assert.equal(JSON.parse(list.stdout).total, 2);
  const search = cli(['search', 'card-a', '--json'], env);
  assert.equal(search.status, 0, search.stderr);
  assert.equal(JSON.parse(search.stdout).cards[0].name, 'card-a');
  const show = cli(['show', 'card-b-v2', '--json'], env);
  assert.equal(show.status, 0, show.stderr);
  const details = JSON.parse(show.stdout);
  assert.equal(details.card.name, 'card-b');
  assert.ok(details.cardFile.endsWith('card-b.md'));
  const project = makeProject({storyboard: validStoryboard()});
  const check = cli(['storyboard', 'check', '--project', project], env);
  assert.equal(check.status, 0, check.stderr + check.stdout);
  const badProject = makeProject({storyboard: {...validStoryboard(), visualDirection: ''}});
  const bad = cli(['storyboard', 'check', '--project', badProject], env);
  assert.equal(bad.status, 1);
});
