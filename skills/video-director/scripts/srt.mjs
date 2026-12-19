#!/usr/bin/env node
// Export subtitles as SRT from src/data/timeline.json.
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs, readJson, resolveProject} from './_util.mjs';
import {buildSrt, timelineCues} from './_srt.mjs';

const a = parseArgs();
const project = resolveProject(a);
const tl = readJson(path.join(project, 'src/data/timeline.json'));
const out = path.resolve(project, a.out || 'out/subtitles.srt');
const n = timelineCues(tl).length;
fs.mkdirSync(path.dirname(out), {recursive: true});
fs.writeFileSync(out, buildSrt(tl), 'utf8');
console.log(`srt: ${n} cues -> ${path.relative(project, out)}`);
