import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {quoteWindowsArg, voiceKey} from '../scripts/_util.mjs';
import {buildMotionPlan, motionFramesForGroup, renderMotionPlanMarkdown} from '../scripts/_motion.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(here, '..');
const SCRIPTS = path.join(SKILL, 'scripts');
const CHECK = path.join(SCRIPTS, 'check.mjs');
const NEW = path.join(SCRIPTS, 'new.mjs');

function write(file, content) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, content, 'utf8');
}

function makeShotcraft() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-tools-lib-'));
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
  write(path.join(dir, 'gallery/api/library.json'), JSON.stringify({
    stats: {cardCount: 2, styleCount: 2},
    cards: [
      {name: 'card-a', category: 'effects', source: 'references/shots/effects/card-a.md', styles: [{key: 'card-a'}]},
      {name: 'card-b', category: 'typography', source: 'references/shots/typography/card-b.md', styles: [{key: 'card-b'}]},
    ],
  }));
  return dir;
}

const validStoryboard = () => ({
  version: 1,
  visualDirection: '纸面编辑感',
  motionPersonality: ['克制'],
  soundDirection: '无 BGM',
  bgm: {use: false, file: '', reason: '纯口播'},
  shots: [
    {id: 's01', cues: ['n01'], card: 'card-a', action: '代码卡片推近', transitionIn: 'cut', transitionOut: 'wipe-left', holdFrames: 24, sfx: []},
    {id: 's02', cues: ['n02', 'n03'], card: 'card-b', action: '结论逐字落下', transitionIn: 'wipe-left', transitionOut: 'cut', holdFrames: 30, sfx: []},
  ],
});

function makeProject({narration, storyboard, audioPlan} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-tools-project-'));
  write(path.join(dir, 'project.json'), JSON.stringify({title: 't', fps: 30, subtitle: {fontSize: 46}, mix: {bgmFile: ''}, publish: {chapters: []}}, null, 2));
  // check.mjs reads timeline.json unconditionally; `null` skips the timeline/vo block
  // so this fixture isolates narration + storyboard + audio-plan validation.
  write(path.join(dir, 'src/data/timeline.json'), 'null\n');
  write(path.join(dir, 'src/data/narration.json'), JSON.stringify(narration || [
    {id: 'n01', sec: 0, text: '第一句。', read: '第一句。', gap: 0.5},
    {id: 'n02', sec: 0, text: '第二句。', read: '第二句。', gap: 0.4},
    {id: 'n03', sec: 1, text: '第三句。', read: '第三句。', gap: 0.5},
  ], null, 2));
  if (storyboard !== null) write(path.join(dir, 'lab/storyboard.json'), JSON.stringify(storyboard || validStoryboard(), null, 2));
  if (audioPlan) write(path.join(dir, 'src/data/audio-plan.json'), JSON.stringify(audioPlan, null, 2));
  return dir;
}

const runCheck = (project, env = {}) =>
  spawnSync(process.execPath, [CHECK, '--project', project, '--no-tsc'], {encoding: 'utf8', env: {...process.env, ...env}});

test('quoteWindowsArg quotes spaces/specials but leaves plain args untouched', () => {
  assert.equal(quoteWindowsArg('remotion'), 'remotion');
  assert.equal(quoteWindowsArg('Hello World'), '"Hello World"');
  assert.equal(quoteWindowsArg('a&b'), '"a&b"');
  assert.equal(quoteWindowsArg(''), '');
});

test('motion plan: storyboard shot boundaries, frames per shot, markdown references', () => {
  const tl = {
    fps: 30,
    totalFrames: 160,
    lines: [
      {id: 'n01', sec: 0, start: 0, end: 30},
      {id: 'n02', sec: 0, start: 30, end: 60},
      {id: 'n03', sec: 1, start: 70, end: 100},
      {id: 'n04', sec: 1, start: 100, end: 130},
    ],
  };
  const sb = {
    shots: [
      {id: 's01', cues: ['n01', 'n02'], card: 'card-a', action: 'A', transitionIn: 'cut', transitionOut: 'wipe', holdFrames: 30, sfx: []},
      {id: 's02', cues: ['n03', 'n04'], card: 'card-b', action: 'B', transitionIn: 'wipe', transitionOut: 'cut', holdFrames: 20, sfx: ['whoosh']},
    ],
  };
  const plan = buildMotionPlan(tl, sb, {fps: 30});
  assert.equal(plan.usedStoryboard, true);
  assert.equal(plan.groups.length, 2);
  assert.deepEqual(plan.groups.map((g) => [g.id, g.start, g.end]), [['s01', 0, 60], ['s02', 70, 130]]);
  for (const g of plan.groups) {
    assert.ok(g.frames.length >= 1 && g.frames.length <= 16);
    assert.ok(g.frames.every((f) => Number.isInteger(f) && f >= 0 && f < tl.totalFrames));
    assert.ok(g.frames.includes(g.end - 1), `group ${g.id} should include final hold frame`);
  }
  const md = renderMotionPlanMarkdown(plan, {videoName: '成片.mp4'});
  assert.match(md, /lab\/storyboard\.json/);
  assert.match(md, /motion_s01\.png/);
  assert.match(md, /card=card-a/);
  assert.match(md, /card=card-b/);

  const fallback = buildMotionPlan(tl, undefined, {fps: 30});
  assert.equal(fallback.usedStoryboard, false);
  assert.equal(fallback.groups.length, 2);
  assert.ok(fallback.groups.every((g) => g.kind === 'sec' && g.frames.length >= 1 && g.frames.length <= 16));
  assert.ok(fallback.warnings.some((w) => /无法验证分镜一致性/.test(w)));
  assert.match(renderMotionPlanMarkdown(fallback, {videoName: '成片.mp4'}), /sec\(回退\)/);
});

test('motionFramesForGroup clamps short groups and never returns empty', () => {
  const g = motionFramesForGroup({start: 10, end: 12}, 20, 16);
  assert.ok(g.frames.length >= 1);
  assert.ok(g.frames.every((f) => f >= 0 && f < 20));
});

test('check.mjs end-to-end: bad speech fails, good passes, missing/invalid storyboard only warns, bad audio field fails', () => {
  const lib = makeShotcraft();
  const env = {VIDEO_SHOTCRAFT_DIR: lib};
  const badNarration = [
    {id: 'n01', sec: 0, text: '编译器会报重复定义。', read: '编译器会报重复定义。', gap: 0.5},
    {id: 'n02', sec: 0, text: '第二句。', read: '第二句。', gap: 0.4},
    {id: 'n03', sec: 1, text: '第三句。', read: '第三句。', gap: 0.5},
  ];
  const bad = runCheck(makeProject({narration: badNarration}), env);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /重复/);

  const goodNarration = badNarration.map((l) => l.id === 'n01' ? {...l, read: '编译器会报虫复定义。'} : l);
  const good = runCheck(makeProject({narration: goodNarration}), env);
  assert.equal(good.status, 0, good.stdout + good.stderr);

  const missing = runCheck(makeProject({storyboard: null}), env);
  assert.equal(missing.status, 0, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /WARN storyboard: lab\/storyboard\.json 未找到/);

  const invalidSb = makeProject({storyboard: {...validStoryboard(), shots: [
    {...validStoryboard().shots[0], card: 'not-a-real-card'},
    validStoryboard().shots[1],
  ]}});
  const invalid = runCheck(invalidSb, env);
  assert.equal(invalid.status, 0, invalid.stdout + invalid.stderr);
  assert.match(invalid.stderr, /WARN storyboard: .*unknown shotcraft card/);

  const project = makeProject({storyboard: {...validStoryboard(), shots: [
    {id: 's01', cues: ['n01'], card: 'card-a', action: 'A', transitionIn: 'cut', transitionOut: 'cut', holdFrames: 10, sfx: []},
    {id: 's02', cues: ['n02', 'n03'], card: 'card-b', action: 'B', transitionIn: 'cut', transitionOut: 'cut', holdFrames: 10, sfx: []},
  ]}, audioPlan: [{at: 0, fixed: true, file: 'a.wav', volume: -1}]});
  write(path.join(project, 'public/a.wav'), 'x');
  const badAudio = runCheck(project, env);
  assert.equal(badAudio.status, 1);
  assert.match(badAudio.stderr, /volume must be a non-negative/);
});

test('new.mjs prints the shotcraft/storyboard/speak next steps', () => {
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vd-new-')), 'proj');
  const r = spawnSync(process.execPath, [NEW, target, '--no-install'], {encoding: 'utf8', timeout: 120000});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /shotcraft\.mjs ensure/);
  assert.match(r.stdout, /storyboard init/);
  assert.match(r.stdout, /speak\.mjs/);
});

test('voice cache key includes raw | layout; check.mjs rejects a stale key', () => {
  const cfg = {name: 'zh-CN-XiaoxiaoNeural', rate: '+0%'};
  const readA = '第一段。|第二段。';
  const readB = '第一段|。第二段。';
  assert.notEqual(voiceKey(cfg, readA), voiceKey(cfg, readB));
  // Cross-language vector: must equal tts.py voice_key("v", "r", "甲|乙").
  assert.equal(voiceKey({name: 'v', rate: 'r'}, '甲|乙'), '246c47ffd744c2d3');
  assert.equal(voiceKey({name: 'v', rate: 'r'}, '甲乙'), 'b2c8b71d16e068d6');

  const narration = [{id: 'n01', sec: 0, text: readA, read: readA, gap: 0.2}];
  const project = makeProject({narration});
  write(path.join(project, 'project.json'), JSON.stringify({
    title: 't', fps: 30, tailSeconds: 0.5, referencesSeconds: 0,
    subtitle: {fontSize: 46}, mix: {bgmFile: ''}, publish: {chapters: []},
  }, null, 2));
  write(path.join(project, 'src/data/timeline.json'), JSON.stringify({
    fps: 30, totalFrames: 51, referencesSeconds: 0, referencesFrames: 0,
    lines: [{
      id: 'n01', sec: 0, text: '第一段。第二段。', start: 6, dur: 30, end: 36, words: [],
      subs: [{text: '第一段', start: 6, end: 21}, {text: '第二段', start: 21, end: 36}],
    }],
  }, null, 2));
  write(path.join(project, 'src/data/vo.json'), JSON.stringify({
    n01: {key: voiceKey(cfg, readA), dur: 1.0, words: []},
  }, null, 2));
  const ok = runCheck(project);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  // Same flattened text, old flat-read key -> stale and must fail.
  write(path.join(project, 'src/data/vo.json'), JSON.stringify({
    n01: {key: voiceKey(cfg, '第一段。第二段。'), dur: 1.0, words: []},
  }, null, 2));
  const stale = runCheck(project);
  assert.equal(stale.status, 1, stale.stdout + stale.stderr);
  assert.match(stale.stderr, /vo stale/);
});

test('template subtitles: reusable overlay, no text renders nothing, width reads project', () => {
  const subtitles = fs.readFileSync(path.join(SKILL, 'template/src/Subtitles.tsx'), 'utf8');
  const project = JSON.parse(fs.readFileSync(path.join(SKILL, 'template/project.json'), 'utf8'));
  const checkSrc = fs.readFileSync(path.join(SCRIPTS, 'check.mjs'), 'utf8');
  // Objective integration points only; colors, shadows, position and exact
  // defaults are style choices the using AI may change freely.
  assert.match(subtitles, /export const SubtitleOverlay/);
  assert.match(subtitles, /if \(!text\) return null/);
  assert.match(subtitles, /project\.subtitle\?\.fontSize/);
  assert.match(subtitles, /project\.subtitle\?\.maxWidth/);
  assert.match(checkSrc, /pj\.subtitle\?\.fontSize/);
  assert.match(checkSrc, /pj\.subtitle\?\.maxWidth/);
  assert.match(checkSrc, /TRAILING_PERIOD_RE/);
  assert.ok(project.subtitle && Number(project.subtitle.fontSize) > 0);
  assert.ok(Number.isFinite(Number(project.referencesSeconds)) && Number(project.referencesSeconds) >= 0);
  const timeline = JSON.parse(fs.readFileSync(path.join(SKILL, 'template/src/data/timeline.json'), 'utf8'));
  for (const line of timeline.lines) {
    for (const sub of line.subs) assert.doesNotMatch(String(sub.text), /。+[”’」』）】》〉]*$/u);
  }
});

test('timeline.py: subtitle display drops trailing 。 only; text keeps punctuation', () => {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-timeline-'));
  const lines = [
    {id: 'n01', sec: 0, text: '第一句。', read: '第一句。', gap: 0.2},
    {id: 'n02', sec: 0, text: '第二句。|第三部分！', read: '第二句。|第三部分！', gap: 0.2},
    {id: 'n03', sec: 0, text: '他说：“好。”', read: '他说：“好。”', gap: 0.2},
    {id: 'n04', sec: 0, text: '等等……', read: '等等……', gap: 0.2},
    {id: 'n05', sec: 0, text: '真的吗？', read: '真的吗？', gap: 0.2},
    {id: 'n06', sec: 0, text: '代码写作 return 0;', read: '代码写作 return 零', gap: 0.2},
    {id: 'n07', sec: 0, text: '缩写 e.g.', read: '缩写 e.g.', gap: 0.2},
  ];
  const vo = Object.fromEntries(lines.map((l) => [l.id, {
    dur: 1.0,
    words: [{t: 0.1, d: 0.4, text: '词'}, {t: 0.5, d: 0.4, text: '词'}],
  }]));
  write(path.join(dir, 'project.json'), JSON.stringify({title: 't', fps: 30, tailSeconds: 0, referencesSeconds: 0}, null, 2));
  write(path.join(dir, 'src/data/narration.json'), JSON.stringify(lines, null, 2));
  write(path.join(dir, 'src/data/vo.json'), JSON.stringify(vo, null, 2));
  const r = spawnSync(py, [path.join(SCRIPTS, 'timeline.py'), '--project', dir], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const tl = JSON.parse(fs.readFileSync(path.join(dir, 'src/data/timeline.json'), 'utf8'));
  const byId = Object.fromEntries(tl.lines.map((l) => [l.id, l]));
  assert.equal(byId.n01.text, '第一句。');
  assert.equal(byId.n01.subs[0].text, '第一句');
  assert.deepEqual(byId.n02.subs.map((s) => s.text), ['第二句', '第三部分！']);
  assert.equal(byId.n03.subs[0].text, '他说：“好”');
  assert.equal(byId.n04.subs[0].text, '等等……');
  assert.equal(byId.n05.subs[0].text, '真的吗？');
  assert.equal(byId.n06.subs[0].text, '代码写作 return 0;');
  assert.equal(byId.n07.subs[0].text, '缩写 e.g.');
});

test('check.mjs rejects stale timeline subtitles ending with a full stop', () => {
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vd-period-')), 'proj');
  const made = spawnSync(process.execPath, [NEW, target, '--no-install'], {encoding: 'utf8', timeout: 120000});
  assert.equal(made.status, 0, made.stdout + made.stderr);
  const tlPath = path.join(target, 'src/data/timeline.json');
  const tl = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  tl.lines[0].subs[0].text += '。';
  write(tlPath, JSON.stringify(tl, null, 2));
  const r = runCheck(target);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /ends with a full stop/);
});

test('timeline.py: line gaps and total are frame-exact (no float drift)', () => {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-gap-'));
  const lines = [
    {id: 'n01', sec: 0, text: '一。', read: '一。', gap: 0.2},
    {id: 'n02', sec: 0, text: '二。', read: '二。', gap: 0.2},
    {id: 'n03', sec: 0, text: '三。', read: '三。', gap: 0.25},
    {id: 'n04', sec: 0, text: '四。', read: '四。', gap: 0.2},
  ];
  const vo = {
    n01: {dur: 0.333, words: []},
    n02: {dur: 0.37, words: []},
    n03: {dur: 0.417, words: []},
    n04: {dur: 1.001, words: []},
  };
  write(path.join(dir, 'project.json'), JSON.stringify({title: 't', fps: 30, tailSeconds: 0.5, referencesSeconds: 0.3}, null, 2));
  write(path.join(dir, 'src/data/narration.json'), JSON.stringify(lines, null, 2));
  write(path.join(dir, 'src/data/vo.json'), JSON.stringify(vo, null, 2));
  const r = spawnSync(py, [path.join(SCRIPTS, 'timeline.py'), '--project', dir], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const tl = JSON.parse(fs.readFileSync(path.join(dir, 'src/data/timeline.json'), 'utf8'));
  // 30 fps: gap 0.2 -> 6 frames exactly; gap 0.25 -> 7.5 -> Python round() = 8.
  const expectedGaps = [6, 6, 8, 6];
  let prevEnd = 0;
  tl.lines.forEach((line, i) => {
    assert.equal(line.start - prevEnd, expectedGaps[i], `line ${line.id} gap`);
    prevEnd = line.end;
  });
  // total = last line end + round(tail*fps) + round(refs*fps) = prevEnd + 15 + 9.
  assert.equal(tl.totalFrames, prevEnd + 15 + 9);
});

const charTimeline = [
  {ch: 'i', start: 0, end: 18, highlight: false},
  {ch: 'n', start: 18, end: 40, highlight: false},
  {ch: 't', start: 40, end: 68, highlight: true},
];

const charNarration = (over = {}) => [
  {id: 'n01', sec: 0, text: '看 int。', read: '看 int。', gap: 0.4, explainChars: true, codeChars: 'int', char_timeline: charTimeline, ...over},
  {id: 'n02', sec: 0, text: '第二句。', read: '第二句。', gap: 0.4},
  {id: 'n03', sec: 0, text: '第三句。', read: '第三句。', gap: 0.4},
];

const sceneWithChars = (call = "charsAt('n01', f)") =>
  `import {charsAt} from '../lib/cues';\nexport const Scene = ({f}: {f: number}) => <div>{${call}.map((c) => c.ch)}</div>;\n`;

// Minimal stand-in for template/src/lib/cues.ts: the provider that reads the
// semantic timeline from timeline.json.
const cuesModuleSource = `import timeline from '../data/timeline.json';
type CharTiming = {ch: string; start: number; end: number; highlight: boolean};
type Line = {id: string; start: number; char_timeline?: CharTiming[]};
const LINES = (timeline as any).lines as Line[];
const byId = new Map(LINES.map((l) => [l.id, l]));
const line = (id: string) => { const l = byId.get(id); if (!l) throw new Error('unknown cue id ' + id); return l; };
export const charFrames = (id: string) => (line(id).char_timeline ?? []).map((c) => ({...c, start: line(id).start + c.start, end: line(id).start + c.end}));
export const charsAt = (id: string, frame: number) => charFrames(id).filter((c) => frame >= c.start);
export const highlightedAt = (id: string, frame: number) => charFrames(id).find((c) => c.highlight && frame >= c.start && frame < c.end);
`;
const writeCues = (project) => write(path.join(project, 'src/lib/cues.ts'), cuesModuleSource);

test('check.mjs: pronunciation warning requires locked/justified record in speech-decisions.json', () => {
  const narration = [
    {id: 'n01', sec: 0, text: '第一个参数。', read: '第一个参数。', gap: 0.4},
    {id: 'n02', sec: 0, text: '第二句。', read: '第二句。', gap: 0.4},
    {id: 'n03', sec: 0, text: '第三句。', read: '第三句。', gap: 0.4},
  ];
  const project = makeProject({narration, storyboard: null});
  const missing = runCheck(project);
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /speech-decisions: n01 多音字 warning「参数」未处理/);

  write(path.join(project, 'src/data/speech-decisions.json'), JSON.stringify({
    n01: {'参数': {status: 'justified', reason: 'TTS 在“参数”上稳定读 cān shù'}},
  }, null, 2));
  const ok = runCheck(project);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  write(path.join(project, 'src/data/speech-decisions.json'), JSON.stringify({
    n01: {'参数': {status: 'ignored', reason: 'x'}},
  }, null, 2));
  const bad = runCheck(project);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /status must be locked or justified/);
});

test('check.mjs: semantic char_timeline passes; uniform 2-frame typewriter / missing explainChars / comment-only use fail', () => {
  const project = makeProject({narration: charNarration(), storyboard: null});
  writeCues(project);
  write(path.join(project, 'src/scenes/Scene.tsx'), sceneWithChars());
  const ok = runCheck(project);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  const uniform = charNarration({char_timeline: [
    {ch: 'i', start: 0, end: 2, highlight: false},
    {ch: 'n', start: 2, end: 4, highlight: false},
    {ch: 't', start: 4, end: 6, highlight: true},
  ]});
  const p2 = makeProject({narration: uniform, storyboard: null});
  writeCues(p2);
  write(path.join(p2, 'src/scenes/Scene.tsx'), sceneWithChars());
  const r2 = runCheck(p2);
  assert.equal(r2.status, 1, r2.stdout + r2.stderr);
  assert.match(r2.stderr, /uniform typewriter/);

  const noFlag = charNarration();
  delete noFlag[0].explainChars;
  const p3 = makeProject({narration: noFlag, storyboard: null});
  writeCues(p3);
  write(path.join(p3, 'src/scenes/Scene.tsx'), sceneWithChars());
  const r3 = runCheck(p3);
  assert.equal(r3.status, 1, r3.stdout + r3.stderr);
  assert.match(r3.stderr, /explainChars is not true/);

  const p4 = makeProject({narration: charNarration(), storyboard: null});
  writeCues(p4);
  write(path.join(p4, 'src/scenes/Scene.tsx'), `// charsAt('n01', f)\nexport const note = "charFrames('n01')";\n`);
  const r4 = runCheck(p4);
  assert.equal(r4.status, 1, r4.stdout + r4.stderr);
  assert.match(r4.stderr, /no scene source calls charFrames\(\)\/charsAt\(\)\/highlightedAt\(\)/);
});

test('check.mjs: near-uniform jitter timeline and locally-defined/imported dummy charsAt fail', () => {
  // Jitter fake: starts 0, 2, 5 -> gaps 2, 3 (max-min <= 1 frame) is still a
  // mechanical typewriter, not a semantic timeline.
  const jitter = charNarration({char_timeline: [
    {ch: 'i', start: 0, end: 2, highlight: false},
    {ch: 'n', start: 2, end: 4, highlight: false},
    {ch: 't', start: 5, end: 7, highlight: true},
  ]});
  const p1 = makeProject({narration: jitter, storyboard: null});
  writeCues(p1);
  write(path.join(p1, 'src/scenes/Scene.tsx'), sceneWithChars());
  const r1 = runCheck(p1);
  assert.equal(r1.status, 1, r1.stdout + r1.stderr);
  assert.match(r1.stderr, /uniform typewriter/);

  // Local dummy function, no cues import: not consumption of the timeline.
  const p2 = makeProject({narration: charNarration(), storyboard: null});
  write(path.join(p2, 'src/scenes/Scene.tsx'), `const charsAt = (id: string, f: number) => [{ch: 'i', start: 0, end: 1, highlight: true}];\nexport const Scene = ({f}: {f: number}) => <div>{charsAt('n01', f).map((c) => c.ch)}</div>;\n`);
  const r2 = runCheck(p2);
  assert.equal(r2.status, 1, r2.stdout + r2.stderr);
  assert.match(r2.stderr, /defines a local charsAt\(\)/);
  assert.match(r2.stderr, /no scene source calls charFrames\(\)\/charsAt\(\)\/highlightedAt\(\)/);

  // Imported from a non-cues module.
  const p3 = makeProject({narration: charNarration(), storyboard: null});
  write(path.join(p3, 'src/lib/chars.ts'), `export const charsAt = (id: string, f: number) => [];\n`);
  write(path.join(p3, 'src/scenes/Scene.tsx'), `import {charsAt} from '../lib/chars';\nexport const Scene = ({f}: {f: number}) => <div>{charsAt('n01', f).map((c) => c.ch)}</div>;\n`);
  const r3 = runCheck(p3);
  assert.equal(r3.status, 1, r3.stdout + r3.stderr);
  assert.match(r3.stderr, /must come from the cues module/);

  // A fake module named cues.ts that does not read timeline.json is not the
  // semantic cues module.
  const p4 = makeProject({narration: charNarration(), storyboard: null});
  write(path.join(p4, 'src/lib/cues.ts'), `export const charsAt = (id: string, f: number) => [];\n`);
  write(path.join(p4, 'src/scenes/Scene.tsx'), sceneWithChars());
  const r4 = runCheck(p4);
  assert.equal(r4.status, 1, r4.stdout + r4.stderr);
  assert.match(r4.stderr, /does not import timeline\.json/);

  // Calling the real cues function for a cue without explainChars is an error.
  const p5 = makeProject({narration: charNarration(), storyboard: null});
  writeCues(p5);
  write(path.join(p5, 'src/scenes/Scene.tsx'), sceneWithChars("charsAt('n02', f)"));
  const r5 = runCheck(p5);
  assert.equal(r5.status, 1, r5.stdout + r5.stderr);
  assert.match(r5.stderr, /charsAt\('n02'\) is called for a cue without explainChars/);
});

test('check.mjs: shiki dead import fails; rendered tokens pass; version must be pinned 4.7.0', () => {
  const dead = makeProject({storyboard: null});
  write(path.join(dead, 'package.json'), JSON.stringify({
    title: 't', fps: 30, subtitle: {fontSize: 46}, mix: {bgmFile: ''}, publish: {chapters: []},
    dependencies: {shiki: '4.7.0'},
  }, null, 2));
  write(path.join(dead, 'src/scenes/Code.tsx'), `import {codeToTokens} from 'shiki';\nexport const load = async () => { const t = await codeToTokens('int', {lang: 'c', theme: 'vitesse-dark'}); console.log(t); return t; };\n`);
  const rDead = runCheck(dead);
  assert.equal(rDead.status, 1, rDead.stdout + rDead.stderr);
  assert.match(rDead.stderr, /token output is never rendered in the scene \(dead import\)/);

  const rendered = makeProject({storyboard: null});
  write(path.join(rendered, 'package.json'), JSON.stringify({
    title: 't', fps: 30, subtitle: {fontSize: 46}, mix: {bgmFile: ''}, publish: {chapters: []},
    dependencies: {shiki: '4.7.0'},
  }, null, 2));
  write(path.join(rendered, 'src/scenes/Code.tsx'), `import {codeToTokens} from 'shiki';\nconst tokens = await codeToTokens('int', {lang: 'c', theme: 'vitesse-dark'});\nexport const Code = () => <pre>{tokens.tokens.map((line) => <span>{line.map((t) => t.content)}</span>)}</pre>;\n`);
  const rOk = runCheck(rendered);
  assert.equal(rOk.status, 0, rOk.stdout + rOk.stderr);

  write(path.join(rendered, 'package.json'), JSON.stringify({
    title: 't', fps: 30, subtitle: {fontSize: 46}, mix: {bgmFile: ''}, publish: {chapters: []},
    dependencies: {shiki: '^4.7.0'},
  }, null, 2));
  const rVersion = runCheck(rendered);
  assert.equal(rVersion.status, 1, rVersion.stdout + rVersion.stderr);
  assert.match(rVersion.stderr, /shiki must be pinned to 4\.7\.0/);
});

test('check.mjs: explainChars without shiki needs a self highlight-decisions record (validated)', () => {
  const project = makeProject({narration: charNarration(), storyboard: null});
  writeCues(project);
  write(path.join(project, 'src/scenes/Scene.tsx'), sceneWithChars());
  const warnOnly = runCheck(project);
  assert.equal(warnOnly.status, 0, warnOnly.stdout + warnOnly.stderr);
  assert.match(warnOnly.stderr, /WARN n01: explains code characters but uses neither rendered shiki tokens nor a self-written highlight-decisions record/);

  write(path.join(project, 'src/data/highlight-decisions.json'), JSON.stringify({
    n01: {library: 'self', reason: 'int 按字符讲解', tokenBoundary: '按字符切分 i/n/t'},
  }, null, 2));
  const ok = runCheck(project);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.doesNotMatch(ok.stderr, /uses neither rendered shiki/);

  write(path.join(project, 'src/data/highlight-decisions.json'), JSON.stringify({
    n01: {library: 'self', reason: 'int 按字符讲解'},
  }, null, 2));
  const bad = runCheck(project);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /self-written highlighting requires tokenBoundary/);
});

test('check.mjs: 960 static hints are warnings only (lineNumbers on, small mono font)', () => {
  const project = makeProject({storyboard: null});
  write(path.join(project, 'src/scenes/Scene.tsx'), `const F = {mono: 'monospace'};\nexport const A = () => <pre style={{fontFamily: F.mono, fontSize: 18}} lineNumbers={true}>x</pre>;\n`);
  const r = runCheck(project);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /WARN 960: lineNumbers is switched on/);
  assert.match(r.stderr, /WARN 960: code\/terminal font size below 24px/);
});

test('timeline.py passes explainChars/codeChars/char_timeline through to timeline.json', () => {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-chartl-'));
  const ct = [{ch: 'i', start: 0, end: 10, highlight: false}, {ch: 'n', start: 10, end: 24, highlight: true}];
  const lines = [{id: 'n01', sec: 0, text: '看 in。', read: '看 in。', gap: 0.2, explainChars: true, codeChars: 'in', char_timeline: ct}];
  const vo = {n01: {dur: 1.0, words: [{t: 0.1, d: 0.4, text: '看 in'}]}};
  write(path.join(dir, 'project.json'), JSON.stringify({title: 't', fps: 30, tailSeconds: 0, referencesSeconds: 0}, null, 2));
  write(path.join(dir, 'src/data/narration.json'), JSON.stringify(lines, null, 2));
  write(path.join(dir, 'src/data/vo.json'), JSON.stringify(vo, null, 2));
  const r = spawnSync(py, [path.join(SCRIPTS, 'timeline.py'), '--project', dir], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const tl = JSON.parse(fs.readFileSync(path.join(dir, 'src/data/timeline.json'), 'utf8'));
  assert.equal(tl.lines[0].explainChars, true);
  assert.equal(tl.lines[0].codeChars, 'in');
  assert.deepEqual(tl.lines[0].char_timeline, ct);
});
