#!/usr/bin/env node
// One command: tts -> timeline -> charset -> mix audio -> render video -> mux.
//   node scripts/build.mjs --project <dir>            final: <dir>/成片.mp4
//   node scripts/build.mjs --project <dir> --preview  fast half-res with sound: <dir>/预览.mp4
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, resolveProject, run} from './_util.mjs';

const a = parseArgs();
const project = resolveProject(a);
const skillDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const S = path.join(skillDir, 'scripts');
const preview = !!a.preview;
const t0 = Date.now();

const step = (name, fn) => {
  const t = Date.now();
  console.log(`\n== ${name} ==`);
  fn();
  console.log(`[ok] ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
};
const py = (name) => run('python', [path.join(S, name), '--project', project], project);

step('tts', () => py('tts.py'));
step('timeline', () => py('timeline.py'));
step('charset', () => py('charset.py'));
step('mix', () => py('mix.py'));

const relVideo = preview ? 'out/preview-video.mp4' : 'out/video.mp4';
const renderArgs = [
  'remotion',
  'render',
  'src/index.ts',
  'Main',
  relVideo,
  '--muted',
  '--log=error',
  ...(preview ? ['--scale=0.5', '--image-format=jpeg', '--crf=28'] : ['--image-format=png', '--color-space=bt709', '--pixel-format=yuv420p', '--crf=16']),
];
step('render', () => run('npx', renderArgs, project));
const outName = preview ? '预览.mp4' : '成片.mp4';
step('mux', () => run(process.execPath, [path.join(S, 'mux.mjs'), '--project', project, '--video', relVideo, '--audio', 'out/audio.wav', '--out', outName, '--mode', preview ? 'preview' : 'final'], project));
if (!preview) step('srt', () => run(process.execPath, [path.join(S, 'srt.mjs'), '--project', project, '--out', '字幕.srt'], project));
console.log(`\ndone in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${path.join(project, outName)}`);
