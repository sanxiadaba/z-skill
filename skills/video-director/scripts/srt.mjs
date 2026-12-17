#!/usr/bin/env node
// Export subtitles as SRT from src/data/timeline.json.
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs, readJson, resolveProject} from './_util.mjs';

const a = parseArgs();
const project = resolveProject(a);
const tl = readJson(path.join(project, 'src/data/timeline.json'));
const out = path.resolve(project, a.out || 'out/subtitles.srt');
const ts = (frame) => {
  const ms = Math.round((frame / tl.fps) * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
};
const blocks = [];
let n = 0;
for (const l of tl.lines) {
  for (const s of l.subs ?? []) {
    n++;
    blocks.push(`${n}\n${ts(s.start)} --> ${ts(s.end)}\n${s.text}\n`);
  }
}
fs.mkdirSync(path.dirname(out), {recursive: true});
fs.writeFileSync(out, blocks.join('\n'), 'utf8');
console.log(`srt: ${n} cues -> ${path.relative(project, out)}`);
