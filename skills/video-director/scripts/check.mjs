#!/usr/bin/env node
// Static preflight for a video-director project.
//   node scripts/check.mjs --project <dir> [--no-tsc] [--strict]
// Core checks: narration structure, timeline/vo freshness, subtitle width,
// cue ids/words in source, audio-plan word bindings/files, publish config.
// --strict additionally checks delivery files and metadata consistency.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs, readJson, resolveProject} from './_util.mjs';
import {wordMatches} from './_words.mjs';
import {verifyFreshness} from './_guard.mjs';
import {parseSrt, srtTimeMs, timelineCues} from './_srt.mjs';
import {factsCheck, hasLedger} from './_facts.mjs';

const a = parseArgs();
const project = resolveProject(a);
const strict = !!a.strict;
const errors = [];
const warnings = [];
const err = (m) => errors.push(m);
const warn = (m) => warnings.push(m);
const exists = (p) => fs.existsSync(p);
const readJsonSafe = (rel) => {
  try {
    return readJson(path.join(project, rel));
  } catch (e) {
    err(`${rel}: ${e.message}`);
    return undefined;
  }
};

if (!exists(path.join(project, 'project.json'))) {
  console.error(`check: project.json not found in ${project}`);
  process.exit(1);
}
const pj = readJsonSafe('project.json') || {};
const fps = Number(pj.fps || 30);
const narration = readJsonSafe('src/data/narration.json');
const timeline = readJsonSafe('src/data/timeline.json');
const voPath = path.join(project, 'src/data/vo.json');
const vo = exists(voPath) ? readJsonSafe('src/data/vo.json') : undefined;
const scriptDir = path.dirname(fileURLToPath(import.meta.url));

// ---- shared facts ledger ---------------------------------------------------
// A project may start without a ledger (legacy projects), but once the ledger
// exists it must stay mechanically valid. Final delivery always requires it.
const ledgerPresent = hasLedger(project);
if (ledgerPresent) {
  const report = factsCheck(project, {video: strict});
  for (const message of report.errors) err(`facts: ${message}`);
} else if (strict) {
  err('facts: .dsh/facts.json is missing; --strict requires a video facts ledger (run new.mjs or facts init --video and fill claims/sources/environments/coverage/video.review)');
}

const pyRound = (x) => {
  const f = Math.floor(x);
  // Python's round() is half-to-even on the exact binary value. Do not use a
  // tolerance: 6625.499999999999 is below .5 and must round down to 6625.
  if (x - f === 0.5) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
};
const voiceCfg = pj.voice || {};
const voiceKey = (read) =>
  crypto.createHash('sha1').update(`${voiceCfg.name || 'zh-CN-XiaoxiaoNeural'}|${voiceCfg.rate || '+0%'}|${read}`).digest('hex').slice(0, 16);

const subtitleSize = Number(pj.subtitle?.fontSize ?? 46);
const subtitleFit = (text) => {
  const chars = [...text];
  const em = chars.reduce((s, ch) => s + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.55), 0);
  return Math.min(1, 1760 / (em * subtitleSize + chars.length * 1.5));
};

// ---- narration -------------------------------------------------------------
if (!Array.isArray(narration) || !narration.length) {
  err('src/data/narration.json must be a non-empty array');
}
const narrLines = Array.isArray(narration) ? narration : [];
const ids = new Set();
for (const [i, ln] of narrLines.entries()) {
  const id = ln?.id || `#${i}`;
  if (!ln || typeof ln !== 'object') {
    err(`narration[${i}]: not an object`);
    continue;
  }
  if (typeof ln.id !== 'string' || !ln.id) err(`narration[${i}]: missing id`);
  else if (ids.has(ln.id)) err(`narration: duplicate id "${ln.id}"`);
  else ids.add(ln.id);
  if (typeof ln.text !== 'string' || !ln.text.trim()) err(`${id}: missing text`);
  if (typeof ln.read !== 'string' || !ln.read.trim()) err(`${id}: missing read`);
  const gap = Number(ln.gap ?? 0.4);
  if (!Number.isFinite(gap) || gap < 0) err(`${id}: gap must be a non-negative number`);
  const tp = String(ln.text ?? '').split('|');
  const rp = String(ln.read ?? '').split('|');
  if (tp.length !== rp.length) err(`${id}: '|' count differs between text (${tp.length}) and read (${rp.length})`);
  for (const part of tp) {
    if (!part.trim()) err(`${id}: empty subtitle segment`);
    const fit = subtitleFit(part);
    if (fit < 0.7) err(`${id}: subtitle too long (auto-fit ${(subtitleSize * fit).toFixed(0)}px); split it with '|': ${part.slice(0, 28)}...`);
    else if (fit < 0.86) warn(`${id}: long subtitle (auto-fit ${(subtitleSize * fit).toFixed(0)}px); consider splitting: ${part.slice(0, 28)}...`);
  }
}

// ---- timeline + voice freshness -------------------------------------------
const referencesSeconds = Number(pj.referencesSeconds ?? 0);
if (!Number.isFinite(referencesSeconds) || referencesSeconds < 0) {
  err('project.json referencesSeconds must be a non-negative number');
}
const refsSecondsForTotal = Number.isFinite(referencesSeconds) && referencesSeconds >= 0 ? referencesSeconds : 0;
const refsFramesExpected = pyRound(refsSecondsForTotal * fps);
if (timeline) {
  if (Number(timeline.fps) !== fps) err(`timeline.fps=${timeline.fps} differs from project.json fps=${fps}`);
  const tlLines = Array.isArray(timeline.lines) ? timeline.lines : [];
  if (narrLines.length && tlLines.length !== narrLines.length) err(`timeline has ${tlLines.length} lines, narration has ${narrLines.length} (run timeline.py)`);
  const order = tlLines.map((l) => l.id).join(',');
  const narrOrder = narrLines.map((l) => l.id).join(',');
  if (order !== narrOrder) err('timeline line order differs from narration.json (run timeline.py)');
  if (!vo) err('src/data/vo.json is missing (run tts.py)');
  let t = 0;
  const byId = new Map(tlLines.map((l) => [l.id, l]));
  for (const ln of narrLines) {
    const l = byId.get(ln.id);
    if (!l) {
      err(`timeline: missing line ${ln.id}`);
      continue;
    }
    if (l.text !== String(ln.text ?? '').replace(/\|/g, '')) err(`timeline stale: text of ${ln.id} differs from narration (run timeline.py)`);
    const v = vo?.[ln.id];
    if (!v) {
      err(`vo: missing clip ${ln.id} (run tts.py)`);
      continue;
    }
    if (v.key !== voiceKey(String(ln.read ?? '').replace(/\|/g, ''))) err(`vo stale: read/voice of ${ln.id} changed (run tts.py)`);
    t += Number(ln.gap ?? 0.4);
    const expStart = pyRound(t * fps);
    const expDur = pyRound(Number(v.dur) * fps);
    if (l.start !== expStart || l.dur !== expDur) err(`timeline stale: ${ln.id} start/dur ${l.start}/${l.dur}, expected ${expStart}/${expDur} (run timeline.py)`);
    t += Number(v.dur);
    if (!Array.isArray(l.subs) || !l.subs.length) err(`timeline: no subtitle cues for ${ln.id}`);
    else if (l.subs.length !== String(ln.text ?? '').split('|').length) err(`timeline: subtitle cue count for ${ln.id} differs from '|' segments (run timeline.py)`);
  }
  const expTotal = pyRound((t + Number(pj.tailSeconds ?? 3.5) + refsSecondsForTotal) * fps);
  if (Number(timeline.totalFrames) !== expTotal) err(`timeline stale: totalFrames ${timeline.totalFrames}, expected ${expTotal} (run timeline.py)`);
  if (timeline.referencesFrames === undefined) {
    if (refsFramesExpected > 0) err('timeline is missing referencesFrames (run timeline.py)');
  } else if (Number(timeline.referencesFrames) !== refsFramesExpected) {
    err(`timeline stale: referencesFrames ${timeline.referencesFrames}, expected ${refsFramesExpected} (run timeline.py)`);
  }
  if (timeline.referencesSeconds !== undefined && Math.abs(Number(timeline.referencesSeconds) - refsSecondsForTotal) > 1e-9) {
    err(`timeline stale: referencesSeconds ${timeline.referencesSeconds}, expected ${refsSecondsForTotal} (run timeline.py)`);
  }

  // ---- source cues ---------------------------------------------------------
  const srcDir = path.join(project, 'src');
  const files = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name)) files.push(p);
    }
  };
  if (exists(srcDir)) walk(srcDir);
  let cueCalls = 0;
  let wtCalls = 0;
  for (const file of files) {
    const rel = path.relative(project, file);
    const text = fs.readFileSync(file, 'utf8');
    const checkId = (id) => {
      cueCalls++;
      if (!ids.has(id)) err(`${rel}: unknown cue id "${id}"`);
      return byId.get(id);
    };
    for (const m of text.matchAll(/\b(?:c|e|line)\(\s*(['"])([^'"]+)\1\s*\)/g)) checkId(m[2]);
    for (const m of text.matchAll(/\bw\(\s*(['"])([^'"]+)\1\s*,\s*(\d+)\s*\)/g)) checkId(m[2]);
    for (const m of text.matchAll(/\bsub\(\s*(['"])([^'"]+)\1\s*,\s*(\d+)\s*\)/g)) {
      const l = checkId(m[2]);
      const n = Number(m[3]);
      if (l && (!Array.isArray(l.subs) || !l.subs[n])) err(`${rel}: sub('${m[2]}', ${n}) out of range`);
    }
    for (const m of text.matchAll(/\bwt\(\s*(['"])([^'"]+)\1\s*,\s*(['"])([^'"]+)\3\s*(?:,\s*(\d+)\s*)?\)/g)) {
      wtCalls++;
      const l = checkId(m[2]);
      if (!l) continue;
      const nth = m[5] === undefined ? 0 : Number(m[5]);
      const matches = wordMatches(l, m[4]);
      const hit = matches[nth];
      if (hit === undefined) {
        const avail = (l.words ?? []).map((w) => w.text).join(' | ');
        err(`${rel}: wt('${m[2]}','${m[4]}',${nth}) not spoken; available: ${avail}`);
      } else if (hit.ambiguous) warn(`${rel}: wt('${m[2]}','${m[4]}',${nth}) matched inside token "${hit.token}" at frame ${hit.frame}; confirm it is not a substring of a longer spoken word`);
    }
  }

  // ---- publish config ------------------------------------------------------
  const chapters = Array.isArray(pj.publish?.chapters) ? pj.publish.chapters : [];
  for (const [i, ch] of chapters.entries()) {
    const tag = `publish.chapters[${i}]`;
    if (!ch || typeof ch !== 'object') {
      err(`${tag}: not an object`);
      continue;
    }
    if (typeof ch.label !== 'string' || !ch.label.trim()) err(`${tag}: missing label`);
    if (ch.at !== undefined) {
      if (!byId.has(String(ch.at))) err(`${tag}: unknown cue "${ch.at}"`);
    } else if (ch.frame !== undefined) {
      if (!Number.isFinite(Number(ch.frame))) err(`${tag}: frame must be a number`);
    } else err(`${tag}: needs "at" (cue id) or "frame"`);
    if (ch.offset !== undefined && !Number.isFinite(Number(ch.offset))) err(`${tag}: offset must be a number`);
  }
}

// ---- audio-plan ------------------------------------------------------------
const planPath = path.join(project, 'src/data/audio-plan.json');
let planCount = 0;
if (exists(planPath)) {
  const plan = readJsonSafe('src/data/audio-plan.json');
  if (!Array.isArray(plan)) err('src/data/audio-plan.json must be an array');
  else {
    planCount = plan.length;
    const tlLines = Array.isArray(timeline?.lines) ? timeline.lines : [];
    const byId = new Map(tlLines.map((l) => [l.id, l]));
    for (const [i, e] of plan.entries()) {
      const tag = `audio-plan[${i}]`;
      if (!e || typeof e !== 'object') {
        err(`${tag}: not an object`);
        continue;
      }
      let frame = null;
      if (e.at !== undefined) {
        frame = Number(e.at);
        if (!Number.isFinite(frame)) err(`${tag}: at must be a number`);
        if (e.fixed !== true) warn(`${tag}: absolute at=${e.at} will drift when narration changes; use {cue, word} or {cue, offset}, or mark "fixed": true for frame-anchored effects`);
      } else if (e.cue !== undefined) {
        const l = byId.get(String(e.cue));
        if (!l) err(`${tag}: unknown cue "${e.cue}"`);
        else if (e.word !== undefined) {
          const matches = wordMatches(l, e.word);
          const k = Number(e.nth ?? 0);
          if (!Number.isInteger(k) || k < 0) err(`${tag}: nth must be a non-negative integer`);
          else if (matches[k] === undefined) {
            const avail = (l.words ?? []).map((w) => w.text).join(' | ');
            err(`${tag}: word "${e.word}" #${k} not spoken in ${e.cue}; available: ${avail}`);
          } else {
            if (matches[k].ambiguous) warn(`${tag}: word "${e.word}" #${k} matched inside token "${matches[k].token}" at frame ${matches[k].frame}; confirm it is not a substring of a longer spoken word`);
            frame = matches[k].frame + Number(e.offset || 0);
          }
        } else frame = l.start + Number(e.offset || 0);
      } else err(`${tag}: needs "at" or "cue"`);
      if (frame !== null && timeline && (frame < 0 || frame > Number(timeline.totalFrames || 0))) err(`${tag}: frame ${frame} is outside the video (0..${timeline.totalFrames})`);
      const f = e.file || e.src;
      if (!f) err(`${tag}: needs "file" (relative to public/)`);
      else if (!exists(path.join(project, 'public', f))) err(`${tag}: missing public/${f}`);
    }
  }
}

// ---- TypeScript ------------------------------------------------------------
if (!a['no-tsc']) {
  const tsc = path.join(project, 'node_modules/typescript/bin/tsc');
  if (!exists(tsc)) warn('typescript not installed; skipped tsc --noEmit');
  else {
    const r = spawnSync(process.execPath, [tsc, '--noEmit'], {cwd: project, encoding: 'utf8'});
    if (r.status !== 0) {
      const out = `${r.stdout || ''}${r.stderr || ''}`.trim().split(/\r?\n/).slice(-15).join('\n');
      err(`tsc --noEmit failed:\n${out}`);
    }
  }
}

// ---- delivery checks (strict) ---------------------------------------------
if (strict) {
  try {
    for (const msg of verifyFreshness(project)) err(msg);
  } catch (e) {
    err(`freshness check failed: ${e.message}`);
  }
  for (const rel of ['成片.mp4', '字幕.srt', '封面.png', '发布信息.md', '来源与许可.md']) {
    if (!exists(path.join(project, rel))) err(`missing deliverable: ${rel}`);
  }
  // Generated views of the ledger must match the ledger itself. Both scripts
  // regenerate their view in memory and diff it against the delivered files.
  if (ledgerPresent) {
    for (const [script, label] of [['references.mjs', 'references'], ['publish.mjs', 'publish']]) {
      const r = spawnSync(process.execPath, [path.join(scriptDir, script), '--project', project, '--check'], {
        cwd: project,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      if (r.status !== 0) {
        const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
        const lines = raw
          ? raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-12)
          : [`${label} --check exited ${r.status}`];
        for (const line of lines) err(`${label} consistency: ${line.replace(/^(references|publish):\s*/, '')}`);
      }
    }
  }
  const infoPath = path.join(project, '发布信息.md');
  if (exists(infoPath) && timeline) {
    const info = fs.readFileSync(infoPath, 'utf8');
    const expectedSec = Math.floor(Number(timeline.totalFrames) / fps);
    const m = info.match(/时长[：:]\s*(\d+)\s*分\s*(\d+)\s*秒/);
    if (!m) err('发布信息.md: missing "时长：N 分 N 秒" line (run publish.mjs)');
    else {
      const sec = Number(m[1]) * 60 + Number(m[2]);
      if (sec !== expectedSec) err(`发布信息.md duration ${m[0]} != video ${expectedSec}s (run publish.mjs)`);
    }
    const pub = pj.publish || {};
    const expectedTitle = String(pub.title || pj.title || '').trim();
    if (!expectedTitle) err('project.json.publish.title (or project.json.title) is empty');
    else if (!info.includes(`标题：${expectedTitle}`)) err('发布信息.md title stale (run publish.mjs)');
    const expectedDesc = String(pub.description || '').trim();
    if (!expectedDesc) err('project.json.publish.description is empty (set it before publish)');
    else if (!info.includes(expectedDesc)) err('发布信息.md description stale (run publish.mjs)');
    const chapters = Array.isArray(pj.publish?.chapters) ? pj.publish.chapters : [];
    if (!chapters.length && /^## 章节\s*$/m.test(info)) err('发布信息.md has chapters but project.json.publish.chapters is empty (run publish.mjs)');
    const tlLines = Array.isArray(timeline.lines) ? timeline.lines : [];
    const byId = new Map(tlLines.map((l) => [l.id, l]));
    for (const ch of chapters) {
      if (!ch || typeof ch !== 'object') continue;
      const l = ch.at !== undefined ? byId.get(String(ch.at)) : undefined;
      if (ch.at !== undefined && !l) continue;
      const frame = ch.frame !== undefined ? Number(ch.frame) : l.start + Number(ch.offset || 0);
      if (!Number.isFinite(frame) || frame < 0 || frame > Number(timeline.totalFrames || 0)) {
        err(`publish.chapters: frame ${frame} is outside the video`);
        continue;
      }
      const sec = Math.floor(frame / fps);
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      if (!info.includes(`${mm}:${ss} ${ch.label}`)) err(`发布信息.md chapter stale: expected "${mm}:${ss} ${ch.label}" (run publish.mjs)`);
    }
    // SRT must be in sync with timeline's visible subtitles.
    const srtPath = path.join(project, '字幕.srt');
    if (exists(srtPath)) {
      const {cues: got, errors: parseErrors} = parseSrt(fs.readFileSync(srtPath, 'utf8'));
      const want = timelineCues(timeline);
      if (parseErrors.length) {
        for (const p of parseErrors) err(`字幕.srt is stale: ${p} (run build/srt.mjs)`);
      } else if (got.length !== want.length) {
        err(`字幕.srt is stale (${got.length} cues vs ${want.length} in timeline; run build/srt.mjs)`);
      } else {
        for (let i = 0; i < want.length; i++) {
          const g = got[i];
          const w = want[i];
          if (g.index !== w.index) {
            err(`字幕.srt is stale: cue ${i + 1} index is "${g.index}", expected "${w.index}" (run build/srt.mjs)`);
            break;
          }
          if (g.startMs !== w.startMs || g.endMs !== w.endMs) {
            err(`字幕.srt is stale: cue ${w.index} time ${srtTimeMs(g.startMs)} --> ${srtTimeMs(g.endMs)}, expected ${srtTimeMs(w.startMs)} --> ${srtTimeMs(w.endMs)} (run build/srt.mjs)`);
            break;
          }
          if (g.text.replace(/\r\n?/g, '\n') !== w.text.replace(/\r\n?/g, '\n')) {
            err(`字幕.srt is stale: cue ${w.index} text differs from timeline (run build/srt.mjs)`);
            break;
          }
        }
      }
    }
  }
}

for (const w of warnings) console.warn(`WARN ${w}`);
for (const e of errors) console.error(`FAIL ${e}`);
console.log(`check: ${errors.length} error(s), ${warnings.length} warning(s)${errors.length ? ' — fix before rendering/delivery' : ''}`);
if (errors.length) process.exit(1);
