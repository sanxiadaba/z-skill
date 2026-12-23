// Source/render freshness guard: a final MP4 is only valid for the source tree
// that produced it. Build writes out/render-stamp.json after the silent render
// and out/build-stamp.json after final mux; strict check and publish refuse a
// stale or swapped output.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readJson} from './_util.mjs';
import {ffprobeBin} from './_ffmpeg.mjs';

const finalStampRel = 'out/build-stamp.json';
const renderStampRel = 'out/render-stamp.json';
const audioStampRel = 'out/audio-stamp.json';
const rootFiles = ['package.json', 'package-lock.json', 'remotion.config.ts', 'tsconfig.json'];
// These files feed the voice/mix, not the silent picture. A BGM/SFX-only edit
// may reuse the already-rendered video.
const audioOnlySrc = new Set(['src/data/vo.json', 'src/data/audio-plan.json']);
const walk = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile()) out.push(p);
  }
  return out;
};
const stableStringify = (v) => {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
};
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const collectFiles = (project, visual) => {
  const files = new Set();
  for (const rel of rootFiles) if (fs.existsSync(path.join(project, rel))) files.add(rel);
  for (const rel of ['src', 'public']) {
    for (const f of walk(path.join(project, rel))) {
      const norm = path.relative(project, f).split(path.sep).join('/');
      if (visual && (audioOnlySrc.has(norm) || norm.startsWith('public/audio/'))) continue;
      files.add(norm);
    }
  }
  return files;
};
const hashFor = (project, projectObj, files) => {
  const h = crypto.createHash('sha256');
  h.update('project.json\0');
  h.update(stableStringify(projectObj));
  h.update('\0');
  for (const rel of [...files].sort()) {
    h.update(rel);
    h.update('\0');
    h.update(fs.readFileSync(path.join(project, rel)));
    h.update('\0');
  }
  return h.digest('hex');
};
const readProject = (project) => {
  const p = path.join(project, 'project.json');
  return fs.existsSync(p) ? readJson(p) : {};
};

/** Hash everything that can change the final picture or sound. */
export const sourceHash = (project) => {
  const pj = readProject(project);
  // publish/credits are metadata generated/tuned after rendering; they must not
  // invalidate an otherwise-current final video.
  const {publish: _publish, credits: _credits, ...renderProject} = pj;
  return hashFor(project, renderProject, collectFiles(project, false));
};

/** Hash only what can change the silent picture. */
export const visualSourceHash = (project) => {
  const pj = readProject(project);
  const {publish: _publish, credits: _credits, mix: _mix, loudness: _loudness, voice: _voice, ...visualProject} = pj;
  return hashFor(project, visualProject, collectFiles(project, true));
};

/** Hash only what can change out/audio.wav. */
export const audioSourceHash = (project) => {
  const pj = readProject(project);
  const {publish: _publish, credits: _credits, ...audioProject} = pj;
  const files = new Set();
  for (const rel of ['src/data/timeline.json', 'src/data/vo.json', 'src/data/audio-plan.json']) {
    if (fs.existsSync(path.join(project, rel))) files.add(rel);
  }
  for (const f of walk(path.join(project, 'public/audio'))) {
    files.add(path.relative(project, f).split(path.sep).join('/'));
  }
  return hashFor(project, audioProject, files);
};

export const sha256File = (file) => sha(fs.readFileSync(file));

export const probeVideo = (file) => {
  const r = spawnSync(
    ffprobeBin(),
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate,nb_frames,duration', '-show_entries', 'format=duration', '-of', 'json', file],
    {encoding: 'utf8'},
  );
  if (r.status !== 0) return {error: (r.stderr || '').trim() || 'ffprobe failed'};
  try {
    const j = JSON.parse(r.stdout);
    const s = j.streams?.[0] || {};
    const [num, den] = String(s.r_frame_rate || '0/1').split('/').map(Number);
    const fps = den ? num / den : 0;
    const duration = Number(j.format?.duration ?? s.duration);
    const frames = s.nb_frames !== undefined && s.nb_frames !== 'N/A' ? Number(s.nb_frames) : Math.round(duration * fps);
    return {frames, duration, fps, width: s.width, height: s.height};
  } catch (e) {
    return {error: `ffprobe output unreadable: ${e.message}`};
  }
};

const makeStamp = (project, videoRel, hash, hashKey) => {
  const video = path.resolve(project, videoRel);
  const tl = readJson(path.join(project, 'src/data/timeline.json'));
  return {
    version: 1,
    [hashKey]: hash,
    video: path.relative(project, video).split(path.sep).join('/'),
    videoSha256: sha256File(video),
    fps: tl.fps,
    totalFrames: tl.totalFrames,
    createdAt: new Date().toISOString(),
  };
};

export const writeStamp = (project, videoRel = '成片.mp4') => {
  const stamp = makeStamp(project, videoRel, sourceHash(project), 'sourceHash');
  const out = path.join(project, finalStampRel);
  fs.mkdirSync(path.dirname(out), {recursive: true});
  fs.writeFileSync(out, JSON.stringify(stamp, null, 2) + '\n', 'utf8');
  return stamp;
};

export const writeRenderStamp = (project, videoRel = 'out/video.mp4') => {
  const stamp = makeStamp(project, videoRel, visualSourceHash(project), 'visualHash');
  const out = path.join(project, renderStampRel);
  fs.mkdirSync(path.dirname(out), {recursive: true});
  fs.writeFileSync(out, JSON.stringify(stamp, null, 2) + '\n', 'utf8');
  return stamp;
};

export const writeAudioStamp = (project, audioRel = 'out/audio.wav') => {
  const audio = path.resolve(project, audioRel);
  const stamp = {
    version: 1,
    audioSourceHash: audioSourceHash(project),
    audio: path.relative(project, audio).split(path.sep).join('/'),
    audioSha256: sha256File(audio),
    createdAt: new Date().toISOString(),
  };
  const out = path.join(project, audioStampRel);
  fs.mkdirSync(path.dirname(out), {recursive: true});
  fs.writeFileSync(out, JSON.stringify(stamp, null, 2) + '\n', 'utf8');
  return stamp;
};

/** Errors that mean the silent video cannot be used for the current source. */
export const verifyRenderStamp = (project, videoRel = 'out/video.mp4') => {
  const errors = [];
  const stampFile = path.join(project, renderStampRel);
  if (!fs.existsSync(stampFile)) {
    return ['no render stamp (out/render-stamp.json); run a final build before muxing'];
  }
  let stamp;
  try {
    stamp = readJson(stampFile);
  } catch (e) {
    return [`render stamp unreadable: ${e.message}`];
  }
  if (stamp.visualHash !== visualSourceHash(project)) errors.push('visual source changed after the silent video was rendered; run build (or render it again)');
  if (stamp.video !== videoRel) errors.push(`render stamp is for ${stamp.video}, not ${videoRel}`);
  const video = path.resolve(project, videoRel);
  if (!fs.existsSync(video)) errors.push(`silent video missing: ${videoRel}`);
  else {
    if (stamp.videoSha256 && sha256File(video) !== stamp.videoSha256) errors.push(`${videoRel} changed after it was rendered; re-render before muxing`);
    const pr = probeVideo(video);
    if (pr.error) errors.push(`cannot probe ${videoRel}: ${pr.error}`);
    else if (stamp.totalFrames !== undefined && pr.frames !== stamp.totalFrames) errors.push(`${videoRel} has ${pr.frames} frames, render stamp recorded ${stamp.totalFrames}`);
  }
  return errors;
};

/** Errors that mean out/audio.wav is not the mix of the current audio source. */
export const verifyAudioStamp = (project, audioRel = 'out/audio.wav') => {
  const errors = [];
  const stampFile = path.join(project, audioStampRel);
  if (!fs.existsSync(stampFile)) {
    return ['no audio stamp (out/audio-stamp.json); run mix (scripts/mix.mjs) before muxing'];
  }
  let stamp;
  try {
    stamp = readJson(stampFile);
  } catch (e) {
    return [`audio stamp unreadable: ${e.message}`];
  }
  if (stamp.audioSourceHash !== audioSourceHash(project)) errors.push('audio source changed after the last mix; run scripts/mix.mjs again');
  if (stamp.audio !== audioRel) errors.push(`audio stamp is for ${stamp.audio}, not ${audioRel}`);
  const audio = path.resolve(project, audioRel);
  if (!fs.existsSync(audio)) errors.push(`mixed audio missing: ${audioRel}`);
  else if (stamp.audioSha256 && sha256File(audio) !== stamp.audioSha256) errors.push(`${audioRel} changed after the last mix; run scripts/mix.mjs again`);
  return errors;
};

/** Errors that mean "成片.mp4 was not produced from the current source". */
export const verifyFreshness = (project, videoRel = '成片.mp4') => {
  const errors = [];
  const stampFile = path.join(project, finalStampRel);
  if (!fs.existsSync(stampFile)) {
    return ['no build stamp (out/build-stamp.json); run a final build before delivery'];
  }
  let stamp;
  try {
    stamp = readJson(stampFile);
  } catch (e) {
    return [`build stamp unreadable: ${e.message}`];
  }
  const tl = readJson(path.join(project, 'src/data/timeline.json'));
  if (stamp.sourceHash !== sourceHash(project)) errors.push('source changed after the last final build; re-render 成片.mp4');
  const video = path.resolve(project, stamp.video || videoRel);
  if (path.basename(video) !== videoRel) errors.push(`build stamp is for ${stamp.video}, not ${videoRel}`);
  if (!fs.existsSync(video)) errors.push(`final video missing: ${stamp.video || videoRel}`);
  else {
    if (stamp.videoSha256 && sha256File(video) !== stamp.videoSha256) errors.push(`${videoRel} changed after the last final build; re-render or re-mux`);
    const pr = probeVideo(video);
    if (pr.error) errors.push(`cannot probe ${videoRel}: ${pr.error}`);
    else {
      if (Number(tl.totalFrames) !== pr.frames) errors.push(`${videoRel} has ${pr.frames} frames, timeline has ${tl.totalFrames}; re-render from the current timeline`);
      const want = Number(tl.totalFrames) / Number(tl.fps);
      if (Math.abs(pr.duration - want) > 0.1) errors.push(`${videoRel} duration ${pr.duration.toFixed(2)}s != timeline ${want.toFixed(2)}s`);
    }
  }
  return errors;
};
