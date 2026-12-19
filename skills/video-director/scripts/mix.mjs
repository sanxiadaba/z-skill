#!/usr/bin/env node
// Run mix.py, then stamp out/audio.wav against the current audio inputs.
// Use this wrapper (not mix.py directly) so the final mux can reject stale audio.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, resolveProject, run} from './_util.mjs';
import {writeAudioStamp} from './_guard.mjs';

const a = parseArgs();
const project = resolveProject(a);
const S = path.dirname(fileURLToPath(import.meta.url));
run('python', [path.join(S, 'mix.py'), '--project', project], project);
writeAudioStamp(project, 'out/audio.wav');
console.log('audio-stamp: out/audio-stamp.json');
