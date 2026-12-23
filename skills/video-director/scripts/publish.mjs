#!/usr/bin/env node
// Generate 发布信息.md and 来源与许可.md from project.json + timeline + the
// shared facts ledger. Both documents cite the same ledger as the end screen.
//   node scripts/publish.mjs --project <dir> [--out 发布信息.md] [--video 成片.mp4] [--no-cover]
//   node scripts/publish.mjs --project <dir> --check   (diff generated documents, write nothing)
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {parseArgs, readJson, resolveProject} from './_util.mjs';
import {verifyFreshness} from './_guard.mjs';
import {ffmpegBin} from './_ffmpeg.mjs';
import {
  PUBLICATION_LABELS,
  PROVENANCE_LABELS,
  TYPE_LABELS,
  citationData,
  enrichCitations,
  hasLedger,
  label,
} from './_facts.mjs';

const a = parseArgs();
const project = resolveProject(a);
const checkMode = !!a.check;
const pj = readJson(path.join(project, 'project.json'));
const tl = readJson(path.join(project, 'src/data/timeline.json'));
const fps = Number(tl.fps || pj.fps || 30);
const total = Number(tl.totalFrames);

const fail = (message) => {
  console.error(`publish: ${message}`);
  process.exit(1);
};

const stale = verifyFreshness(project);
if (stale.length) {
  for (const msg of stale) console.error(`publish: ${msg}`);
  console.error('publish: refusing to write metadata for a stale or unverified final video');
  process.exit(1);
}

if (!hasLedger(project)) {
  fail(
    '.dsh/facts.json is missing; 发布信息.md/来源与许可.md must come from the video facts ledger ' +
      '(run new.mjs, then fill claims/sources/environments/coverage/review)',
  );
}

let citations;
try {
  citations = enrichCitations(project, citationData(project).data);
} catch (e) {
  fail(e.message);
}

const pub = pj.publish || {};
const title = String(pub.title || pj.title || '').trim();
const description = String(pub.description || '').trim();
const credits = String(pj.credits ?? '').trim();
if (!title) fail('project.json.publish.title (or project.json.title) is empty');
if (!description) fail('project.json.publish.description is empty');
if (!credits) {
  fail('project.json.credits is empty; list asset sources/licenses (write "无第三方素材" when there are none)');
}
const tags = Array.isArray(pub.tags) ? pub.tags.map((t) => String(t).trim()).filter(Boolean) : [];
const category = String(pub.category || '科技 → 计算机技术').trim();
const totalSec = Math.floor(total / fps);
const duration = `${Math.floor(totalSec / 60)} 分 ${totalSec % 60} 秒`;

const fmt = (frame) => {
  const s = Math.max(0, Math.floor(frame / fps));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
};
const byId = new Map(tl.lines.map((l) => [l.id, l]));
const chapters = [];
for (const [i, ch] of (Array.isArray(pub.chapters) ? pub.chapters : []).entries()) {
  if (!ch || typeof ch !== 'object' || !String(ch.label || '').trim()) {
    fail(`publish.chapters[${i}] needs label`);
  }
  let frame;
  if (ch.at !== undefined) {
    const l = byId.get(String(ch.at));
    if (!l) fail(`publish.chapters[${i}] unknown cue "${ch.at}"`);
    frame = l.start + Number(ch.offset || 0);
  } else if (ch.frame !== undefined) frame = Number(ch.frame);
  else fail(`publish.chapters[${i}] needs "at" or "frame"`);
  if (!Number.isFinite(frame) || frame < 0 || frame > total) {
    fail(`publish.chapters[${i}] frame ${frame} is outside the video`);
  }
  chapters.push(`${fmt(frame)} ${String(ch.label).trim()}`);
}

// ---- cover ----------------------------------------------------------------
const checkProblems = [];
const coverPath = path.join(project, '封面.png');
const videoPath = path.resolve(project, a.video || '成片.mp4');
const coverRequested = !a['no-cover'] && (pub.coverAtSeconds !== undefined || pub.coverFrame !== undefined);
let coverNote = '';
if (coverRequested) {
  if (!fs.existsSync(videoPath)) fail(`video not found for cover: ${videoPath}`);
  const t = pub.coverAtSeconds !== undefined ? Number(pub.coverAtSeconds) : Number(pub.coverFrame) / fps;
  if (!Number.isFinite(t) || t < 0 || t > total / fps) {
    fail(`coverAtSeconds ${t} is outside the video (0..${(total / fps).toFixed(2)})`);
  }
  if (checkMode) {
    if (!fs.existsSync(coverPath)) checkProblems.push('封面.png is missing (run publish.mjs)');
  } else {
    const r = spawnSync(ffmpegBin(), ['-v', 'error', '-y', '-ss', t.toFixed(4), '-i', videoPath, '-frames:v', '1', coverPath], {cwd: project, stdio: 'inherit'});
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
  coverNote = `- 封面：\`封面.png\`（成片 ${t} 秒处取帧）`;
} else if (fs.existsSync(coverPath)) {
  coverNote = '- 封面：`封面.png`';
}

// ---- 发布信息.md ------------------------------------------------------------
const lines = [];
lines.push('# 发布信息', '');
lines.push(`- 标题：${title}`);
lines.push(`- 时长：${duration}（1920×1080，${fps} fps）`);
if (coverNote) lines.push(coverNote);
lines.push('- 字幕：`字幕.srt`（成片已内嵌字幕，外挂字幕可不上传）');
lines.push(`- 分区建议：${category}`);
lines.push('', '## 简介', '', description, '');
if (chapters.length) lines.push('## 章节', '', '```', ...chapters, '```', '');
lines.push('## 标签', '', tags.join(', '), '');

const sources = citations.sources || [];
lines.push('## 引用资料', '');
lines.push('> 对外只列视频覆盖内 supported claims 引用的外部权威来源（本地实测证据、运行环境与 artifact 只保留在 `.dsh/facts.json`，不对外展示）；本节与片尾引用、`来源与许可.md` 同源，要改引用请更新账本后重新构建，不要手改本文件。', '');
if (sources.length) {
  sources.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.citation}`);
    const bits = [
      `类型：${label(TYPE_LABELS, s.type)}`,
      `来源：${label(PROVENANCE_LABELS, s.provenance)}`,
    ];
    if (s.type === 'standard') bits.push(`版次状态：${label(PUBLICATION_LABELS, s.publicationStatus || 'unknown')}`);
    if (s.locator) bits.push(`定位：${s.locator}`);
    lines.push(`   - ${bits.join('；')}`);
    if (s.url) lines.push(`   - URL：${s.url}`);
    if (s.license) lines.push(`   - 许可：${s.license}`);
  });
  lines.push('');
} else {
  lines.push('（本片没有外部引用资料）', '');
}

// ---- 来源与许可.md ----------------------------------------------------------
const srcLines = [];
srcLines.push('# 来源与许可', '');
srcLines.push('<!-- facts-source-doc:v1; generated from .dsh/facts.json; do not edit -->');
srcLines.push('> 本文件由 `facts` 账本自动生成，与片尾引用、`发布信息.md` 同源；请勿手改。对外只列外部权威来源；本地实测证据、运行环境与 artifact 保留在账本，不对外展示。来源/许可变更请更新 `.dsh/facts.json`（`facts source`/`facts claim` 与视频覆盖、独立审查），素材许可写 `project.json.credits`，然后重新构建。', '');
srcLines.push('- 账本：`.dsh/facts.json`（完整取证记录保留在账本；对外引用 = 视频覆盖内 supported claims 引用的外部权威来源）');
srcLines.push('- 生成规则：固定头 `facts-source-doc:v1`；`check.mjs --strict` 会重新生成并逐字比对，手改或账本漂移会失败');
srcLines.push('', '## 来源与引用', '');
if (sources.length) {
  sources.forEach((s, i) => {
    srcLines.push(`### ${i + 1}. ${s.citation}`, '');
    srcLines.push(`- id：\`${s.id}\``);
    srcLines.push(`- 类型：${label(TYPE_LABELS, s.type)}（${s.type}）`);
    srcLines.push(`- 来源身份：${label(PROVENANCE_LABELS, s.provenance)}（${s.provenance}）`);
    if (s.type === 'standard') {
      srcLines.push(`- 版次状态：${label(PUBLICATION_LABELS, s.publicationStatus || 'unknown')}（${s.publicationStatus || 'unknown'}）`);
    }
    srcLines.push(`- 定位：${s.locator}`);
    srcLines.push(`- URL：${s.url || '（无链接的外部权威来源：按标准/论文出处引用）'}`);
    srcLines.push(`- 许可：${s.license || '未标注'}`);
    if (s.note) srcLines.push(`- 备注：${s.note}`);
    srcLines.push('- 原文摘录：');
    for (const line of String(s.excerpt || '').split(/\r?\n/)) srcLines.push(`  > ${line}`);
    srcLines.push('');
  });
} else {
  srcLines.push('（本片没有外部权威引用来源）', '');
}
srcLines.push('## 素材许可（project.json.credits）', '', credits, '');
srcLines.push('## 说明', '');
srcLines.push('- 对外引用只列出视频覆盖内 fact segment 所引用且 supported 的 claim 涉及的外部权威来源；本地实测日志、本地头文件/artifact、运行环境与用户提供私有材料只保存在 `.dsh/facts.json`，不对外展示。', '');

const infoOut = path.resolve(project, a.out || '发布信息.md');
const sourceDocOut = path.resolve(project, '来源与许可.md');
const infoText = lines.join('\n');
const sourceDocText = srcLines.join('\n');

if (checkMode) {
  const problems = [...checkProblems];
  for (const [name, file, expected] of [
    ['发布信息.md', infoOut, infoText],
    ['来源与许可.md', sourceDocOut, sourceDocText],
  ]) {
    if (!fs.existsSync(file)) problems.push(`${name} is missing (run publish.mjs / build)`);
    else if (fs.readFileSync(file, 'utf8') !== expected) {
      problems.push(`${name} does not match the current ledger/project.json/timeline (run publish.mjs / build)`);
    }
  }
  if (problems.length) {
    for (const problem of problems) console.error(`publish: ${problem}`);
    process.exit(1);
  }
  console.log('publish: 发布信息.md and 来源与许可.md match the current ledger/project.json/timeline');
} else {
  fs.writeFileSync(infoOut, infoText, 'utf8');
  fs.writeFileSync(sourceDocOut, sourceDocText, 'utf8');
  if (!tags.length) console.warn('publish: warning: project.json.publish.tags is empty');
  console.log(`publish: ${path.relative(project, infoOut)} (${duration}, ${chapters.length} chapter(s), ${sources.length} citation(s))`);
  console.log(`publish: ${path.relative(project, sourceDocOut)} (${sources.length} external source(s); local evidence stays in .dsh/facts.json)`);
}
