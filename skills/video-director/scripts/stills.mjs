#!/usr/bin/env node
// Render specific frames from the Remotion source without rendering the whole video.
//   node scripts/stills.mjs --project <dir> --frames 790,4050,5700 [--out out/stills]
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs, readJson, resolveProject, run} from './_util.mjs';

const a = parseArgs();
const project = resolveProject(a);
const frames = String(a.frames ?? '')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n >= 0);
if (!frames.length) {
  console.error('usage: node scripts/stills.mjs --project <dir> --frames 790,4050[,5700] [--out out/stills]');
  process.exit(1);
}
const tlPath = path.join(project, 'src/data/timeline.json');
if (fs.existsSync(tlPath)) {
  const tl = readJson(tlPath);
  const bad = frames.filter((n) => n >= Number(tl.totalFrames || Infinity));
  if (bad.length) {
    console.error(`stills: frame(s) outside timeline (0..${tl.totalFrames - 1}): ${bad.join(', ')}`);
    process.exit(1);
  }
}
const outDir = path.resolve(project, a.out || 'out/stills');
fs.mkdirSync(outDir, {recursive: true});
for (const n of frames) {
  const file = path.join(outDir, `f_${String(n).padStart(4, '0')}.png`);
  // Pass a project-relative output path: cmd.exe/shell quoting on Windows must
  // not depend on spaces or non-ASCII characters in the absolute project path.
  const rel = path.relative(project, file).split(path.sep).join('/');
  console.log(`still ${n} -> ${rel}`);
  run('npx', ['remotion', 'still', 'src/index.ts', 'Main', rel, `--frame=${n}`, '--log=error'], project);
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
    console.error(`stills: expected output was not written: ${file}`);
    process.exit(1);
  }
}
console.log(`stills: ${frames.length} frame(s) -> ${path.relative(project, outDir)}`);
