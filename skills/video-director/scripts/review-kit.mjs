#!/usr/bin/env node
// Build the review packet from the project's current final video.
//   node scripts/review-kit.mjs --project <dir> [--out out/acc]
//        [--interval 90] [--stills 790,4050,...]
// Only 成片.mp4 is accepted; previews and stale generations are rejected.
// Writes contact sheets, per-shot motion strips, full-res stills, timecode.md,
// words.md and motion.md. Subagent reviewers cannot play the MP4, so the motion
// strips (entry/cut window + evenly sampled interior frames per storyboard shot)
// are the evidence for rhythm, animation and transitions.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {parseArgs, readJson, resolveProject} from './_util.mjs';
import {verifyFreshness} from './_guard.mjs';
import {buildMotionPlan, renderMotionPlanMarkdown} from './_motion.mjs';
import {ffmpegBin} from './_ffmpeg.mjs';

const a = parseArgs();
const project = resolveProject(a);
const tl = readJson(path.join(project, 'src/data/timeline.json'));
const fps = Number(tl.fps || 30);
const total = Number(tl.totalFrames);
if (!Number.isFinite(total) || total <= 0) {
  console.error('review-kit: timeline.totalFrames is invalid');
  process.exit(1);
}
const video = path.resolve(project, a.video || '成片.mp4');
const finalVideo = path.resolve(project, '成片.mp4');
if (video !== finalVideo) {
  console.error(`review-kit: acceptance materials are built only from the final 成片.mp4 (got ${path.relative(project, video) || video})`);
  process.exit(1);
}
if (!fs.existsSync(video)) {
  console.error(`review-kit: video not found: ${video}`);
  process.exit(1);
}
const stale = verifyFreshness(project);
if (stale.length) {
  for (const msg of stale) console.error(`review-kit: ${msg}`);
  console.error('review-kit: final is stale or unverified; rebuild/remux before reviewing');
  process.exit(1);
}
const outDir = path.resolve(project, a.out || 'out/acc');
fs.mkdirSync(outDir, {recursive: true});
for (const name of fs.readdirSync(outDir)) {
  if (/^(f_\d+\.png|still_\d+\.png|sheet(?:_\d+)?\.png|motion(?:_[A-Za-z0-9_-]+)?\.png|m_[A-Za-z0-9_-]+_\d+\.png|timecode\.md|words\.md|motion\.md)$/.test(name)) {
    fs.rmSync(path.join(outDir, name));
  }
}
// Keep the global packet compact: 3 sheets (48 frames) + at most 5 stills.
// Motion strips are separate, one per storyboard shot (or sec for legacy projects).
const interval = a.interval ? Math.max(1, Math.floor(Number(a.interval))) : Math.max(1, Math.ceil(total / 48));
const pad = (n) => String(n).padStart(4, '0');
const ff = (args) => {
  const r = spawnSync(ffmpegBin(), ['-v', 'error', '-y', ...args], {cwd: project, stdio: 'inherit'});
  if (r.status !== 0) process.exit(r.status ?? 1);
};
const sheetPy = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sheet.py');
const pythonCmd = () => {
  const candidates = process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'];
  for (const cmd of candidates) {
    const r = spawnSync(cmd, ['--version'], {encoding: 'utf8', timeout: 8000});
    if (r.status === 0) return cmd;
  }
  return candidates[0];
};
const PY = pythonCmd();
const runPy = (args) => {
  const r = spawnSync(PY, [...(PY === 'py' ? ['-3'] : []), ...args], {cwd: project, stdio: 'inherit'});
  if (r.status !== 0) process.exit(r.status ?? 1);
};

// ---- contact-sheet frames --------------------------------------------------
const frames = [];
const start = Math.min(15, Math.max(0, total - 1));
for (let n = start; n < total; n += interval) frames.push(n);
const frameFiles = [];
for (const n of frames) {
  const file = path.join(outDir, `f_${pad(n)}.png`);
  ff(['-ss', (n / fps).toFixed(4), '-i', video, '-frames:v', '1', '-vf', 'scale=960:540', file]);
  frameFiles.push(file);
}
runPy([sheetPy, path.join(outDir, 'sheet.png'), '4', '16', ...frameFiles]);

// ---- per-shot motion strips ------------------------------------------------
let storyboard;
if (fs.existsSync(path.join(project, 'lab/storyboard.json'))) {
  try {
    storyboard = readJson(path.join(project, 'lab/storyboard.json'));
  } catch (e) {
    console.warn(`review-kit: lab/storyboard.json unreadable (${e.message}); fallback to sec groups`);
  }
}
const plan = buildMotionPlan(tl, storyboard, {fps});
for (const group of plan.groups) {
  const safeId = String(group.id).replace(/[^A-Za-z0-9_-]+/g, '_') || 'group';
  const files = [];
  for (const n of group.frames) {
    const file = path.join(outDir, `m_${safeId}_${pad(n)}.png`);
    ff(['-ss', (n / fps).toFixed(4), '-i', video, '-frames:v', '1', '-vf', 'scale=960:540', file]);
    files.push(file);
  }
  runPy([sheetPy, path.join(outDir, `motion_${safeId}.png`), '4', '16', ...files]);
  for (const f of files) fs.rmSync(f, {force: true});
}

// ---- still frames ----------------------------------------------------------
let stills;
if (a.stills) {
  stills = String(a.stills)
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0 && n < total);
} else {
  const groups = [];
  let cur = null;
  for (const l of tl.lines) {
    const sec = l.sec ?? 0;
    if (!cur || cur.sec !== sec) {
      cur = {sec, end: l.end};
      groups.push(cur);
    } else cur.end = l.end;
  }
  let picked = groups.map((g) => Math.max(0, Math.min(total - 1, g.end - 15)));
  if (picked.length > 4) {
    const keep = [...new Set(Array.from({length: 4}, (_, i) => Math.round((i * (picked.length - 1)) / 3)))];
    picked = keep.map((i) => picked[i]);
  }
  const finalFrame = Math.max(0, Math.min(total - 1, total - Math.round(fps * 0.6)));
  stills = [...new Set([...picked, finalFrame])].sort((x, y) => x - y);
}
for (const n of stills) {
  ff(['-ss', (n / fps).toFixed(4), '-i', video, '-frames:v', '1', path.join(outDir, `still_${pad(n)}.png`)]);
}

// ---- timecode + word timing ------------------------------------------------
const sec = (f) => (f / fps).toFixed(2);
const lines = [];
lines.push('# 验收材料：成片时间码', '');
lines.push(`- 视频：\`${path.basename(video)}\`（${sec(total)} s，${fps} fps，${total} 帧）`);
const audioReport = path.join(project, 'out/audio-report.json');
let audioLine = '- 音频：未生成 `out/audio-report.json`（先跑 build/mix）';
if (fs.existsSync(audioReport)) {
  try {
    const r = JSON.parse(fs.readFileSync(audioReport, 'utf8'));
    audioLine = `- 音频（构建客观项，审查者听不到）：${Number(r.lufs).toFixed(1)} LUFS，真峰值 ${Number(r.truePeakDb).toFixed(1)} dBFS，削波 ${r.clippedSamples}，${r.sfxEvents} 个音效，BGM=${r.bgm}`;
  } catch {
    audioLine = '- 音频：`out/audio-report.json` 无法解析';
  }
}
lines.push(audioLine);
lines.push(`- 抽帧拼图：\`sheet*.png\`（自第 ${start} 帧起每 ${interval} 帧一帧；看整体布局/遮挡。每 ${(interval / fps).toFixed(2)} 秒一帧，不能用来判断毫秒级音画同步）`);
lines.push(`- 运动条带：\`motion_*.png\` + \`motion.md\`（按 ${plan.usedStoryboard ? 'storyboard 逐镜' : 'sec 回退'} 分组，含切点窗口与镜内抽样；检查节奏/动效/转场/hold，不是连续播放）`);
lines.push(`- 关键帧原图：\`still_*.png\`（${stills.join(', ')}；看文字/字幕）`);
lines.push('- 字幕：`字幕.srt`；词级时间见 `words.md`（判断音画对齐用词级时间）');
lines.push('- 设计材料：`lab/storyboard.json`；审查方法：`references/director.md`、video-shotcraft `references/aesthetic-rules.md` / `final-review.md`');
lines.push('', '| 句 | 起帧 | 起(秒) | 止帧 | 止(秒) | 字幕 |', '|---|---|---|---|---|---|');
for (const l of tl.lines) {
  lines.push(`| ${l.id} | ${l.start} | ${sec(l.start)} | ${l.end} | ${sec(l.end)} | ${String(l.text).replace(/\|/g, '/')} |`);
}
fs.writeFileSync(path.join(outDir, 'timecode.md'), lines.join('\n') + '\n', 'utf8');

const wl = [];
wl.push('# 词时间码（秒／帧）', '');
wl.push('格式：`词@秒`；帧号 = 秒 × fps。判断口播与画面/字幕是否对齐，以本表为准。', '');
for (const l of tl.lines) {
  const words = (l.words || []).map((w) => `${w.text}@${sec(l.start + w.f)}`).join(' · ');
  wl.push(`- **${l.id}**（${sec(l.start)}–${sec(l.end)} s）：${words || '（无词边界）'}`);
}
fs.writeFileSync(path.join(outDir, 'words.md'), wl.join('\n') + '\n', 'utf8');

const motionMd = renderMotionPlanMarkdown(
  {...plan, warnings: [...plan.warnings, ...(storyboard ? [] : ['lab/storyboard.json 未找到'])]},
  {videoName: path.basename(video)},
);
fs.writeFileSync(path.join(outDir, 'motion.md'), motionMd, 'utf8');

console.log(`review-kit: ${frames.length} frames, ${plan.groups.length} motion strip(s), ${stills.length} stills -> ${path.relative(project, outDir)}`);
