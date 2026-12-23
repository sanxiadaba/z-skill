#!/usr/bin/env node
// Mux silent video + mixed audio into the final MP4 and verify the technical spec.
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {parseArgs, resolveProject, readJson} from './_util.mjs';
import {verifyAudioStamp, verifyRenderStamp, writeStamp} from './_guard.mjs';
import {ffmpegBin, ffprobeBin} from './_ffmpeg.mjs';

const a = parseArgs();
const project = resolveProject(a);
const tl = readJson(path.join(project, 'src/data/timeline.json'));
const video = path.resolve(project, a.video);
const audio = path.resolve(project, a.audio);
const out = path.resolve(project, a.out);
const mode = a.mode || 'final';
if (mode === 'final') {
  const videoRel = path.relative(project, video).split(path.sep).join('/');
  const audioRel = path.relative(project, audio).split(path.sep).join('/');
  const stale = [...verifyRenderStamp(project, videoRel), ...verifyAudioStamp(project, audioRel)];
  if (stale.length) {
    for (const msg of stale) console.error(`mux: ${msg}`);
    console.error('mux: refusing to mux stale media into the final');
    process.exit(1);
  }
}
const ff = spawnSync(ffmpegBin(), ['-y', '-v', 'error', '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', out], {stdio: 'inherit'});
if (ff.status !== 0) process.exit(ff.status ?? 1);
const pr = spawnSync(ffprobeBin(), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', out], {encoding: 'utf8'});
if (pr.status !== 0) {
  console.error(pr.stderr);
  process.exit(1);
}
const info = JSON.parse(pr.stdout);
const v = info.streams.find((s) => s.codec_type === 'video') || {};
const au = info.streams.find((s) => s.codec_type === 'audio') || {};
const dur = parseFloat(info.format.duration);
const expectedDur = tl.totalFrames / tl.fps;
const problems = [];
if (v.codec_name !== 'h264') problems.push(`video codec ${v.codec_name}`);
if (String(v.r_frame_rate) !== `${tl.fps}/1`) problems.push(`fps ${v.r_frame_rate}`);
if (au.codec_name !== 'aac') problems.push(`audio codec ${au.codec_name}`);
if (Number(au.sample_rate) !== 48000 || au.channels !== 2) problems.push(`audio ${au.sample_rate}Hz ${au.channels}ch`);
if (Math.abs(dur - expectedDur) > 0.2) problems.push(`duration ${dur} vs expected ${expectedDur}`);
if (mode === 'final') {
  if (v.width !== 1920 || v.height !== 1080) problems.push(`size ${v.width}x${v.height}`);
  if (v.pix_fmt !== 'yuv420p') problems.push(`pix_fmt ${v.pix_fmt}`);
  if (v.color_space !== 'bt709') problems.push(`color_space ${v.color_space}`);
  if (v.color_range !== 'tv') problems.push(`color_range ${v.color_range}`);
  if (v.nb_frames && Number(v.nb_frames) !== tl.totalFrames) problems.push(`frames ${v.nb_frames} != ${tl.totalFrames}`);
} else if (v.nb_frames && Number(v.nb_frames) !== tl.totalFrames) {
  problems.push(`frames ${v.nb_frames} != ${tl.totalFrames}`);
}
if (problems.length) {
  console.error('mux spec FAILED: ' + problems.join('; '));
  process.exit(1);
}
if (mode === 'final') {
  const rel = path.relative(project, out).split(path.sep).join('/');
  if (rel.startsWith('..')) console.warn('mux: output is outside the project; no build stamp written');
  else {
    writeStamp(project, rel);
    console.log(`stamp: out/build-stamp.json (${rel})`);
  }
}
console.log(`mux OK: ${path.relative(project, out)} (${v.width}x${v.height}, ${dur.toFixed(2)}s, ${v.pix_fmt}, ${v.color_space}/${v.color_range}, audio ${au.codec_name} ${au.sample_rate}Hz ${au.channels}ch)`);
