#!/usr/bin/env node
// One command: facts references -> tts -> timeline -> checks -> audio -> render
// -> mux -> subtitles -> publish/source docs -> final strict gate -> review-kit.
//   node scripts/build.mjs --project <dir>            final: <dir>/成片.mp4
//   node scripts/build.mjs --project <dir> --preview  fast half-res with sound: <dir>/预览.mp4
// The final path always runs the full delivery gate; there is no "remember to
// run --strict" step. A failed gate exits non-zero and never prints "done".
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs, readJson, resolveProject, run} from './_util.mjs';
import {writeRenderStamp} from './_guard.mjs';
import {hasLedger, hasVideoFacts} from './_facts.mjs';

const a = parseArgs();
const project = resolveProject(a);
const skillDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const S = path.join(skillDir, 'scripts');
const preview = !!a.preview;
const t0 = Date.now();
const pj = readJson(path.join(project, 'project.json'));
const refsSeconds = Number(pj.referencesSeconds ?? 0);
if (!Number.isFinite(refsSeconds) || refsSeconds < 0) {
  console.error('build: project.json referencesSeconds must be a non-negative number');
  process.exit(1);
}
const ledgerPresent = hasLedger(project);

const step = (name, fn) => {
  const t = Date.now();
  console.log(`\n== ${name} ==`);
  fn();
  console.log(`[ok] ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
};
const pythonCmd = () => {
  const candidates = process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'];
  for (const cmd of candidates) {
    const r = spawnSync(cmd, ['--version'], {encoding: 'utf8', timeout: 8000});
    if (r.status === 0) return cmd;
  }
  return candidates[0];
};
const PY = pythonCmd();
const py = (name) => run(PY, [...(PY === 'py' ? ['-3'] : []), path.join(S, name), '--project', project], project);
const node = (name, args = []) => run(process.execPath, [path.join(S, name), ...args], project);

step('references', () => {
  if (ledgerPresent) {
    node('references.mjs', ['--project', project]);
  } else if (refsSeconds > 0) {
    console.error(
      'build: project.json referencesSeconds > 0 requires .dsh/facts.json and .dsh/video-facts.json; ' +
        'run new.mjs and fill claims/sources/environments/coverage',
    );
    process.exit(1);
  } else {
    console.log('references: skipped (no .dsh/facts.json and referencesSeconds=0)');
  }
});

if (!preview) {
  // Fail before an expensive render when the final facts gate cannot pass.
  step('facts-preflight', () => {
    if (!ledgerPresent) {
      console.error(
        'build: final delivery requires .dsh/facts.json and .dsh/video-facts.json (claims/sources/environments/coverage/review); ' +
          'run new.mjs and fill them per skills/work/references/facts.md and references/narration.md',
      );
      process.exit(1);
    }
    if (!hasVideoFacts(project)) {
      console.error('build: final delivery requires .dsh/video-facts.json (run new.mjs or video-facts init)');
      process.exit(1);
    }
    run(process.execPath, [path.join(S, 'video-facts.mjs'), 'check', '--strict', '--project', project], project);
    node('references.mjs', ['--project', project, '--check']);
  });
}

step('tts', () => py('tts.py'));
step('timeline', () => py('timeline.py'));
step('check', () =>
  run(process.execPath, [path.join(S, 'check.mjs'), '--project', project, ...(a['no-tsc'] ? ['--no-tsc'] : [])], project),
);
step('charset', () => py('charset.py'));
step('mix', () => node('mix.mjs', ['--project', project]));

const relVideo = preview ? 'out/preview-video.mp4' : 'out/video.mp4';
const renderArgs = [
  'remotion',
  'render',
  'src/index.ts',
  'Main',
  relVideo,
  '--muted',
  ...(preview
    ? ['--scale=0.5', '--image-format=jpeg', '--jpeg-quality=80', '--crf=28']
    : ['--image-format=jpeg', '--jpeg-quality=95', '--color-space=bt709', '--pixel-format=yuv420p', '--crf=16']),
];
step('render', () => run('npx', renderArgs, project));
if (!preview) step('render-stamp', () => { writeRenderStamp(project, relVideo); });
const outName = preview ? '预览.mp4' : '成片.mp4';
step('mux', () =>
  node('mux.mjs', ['--project', project, '--video', relVideo, '--audio', 'out/audio.wav', '--out', outName, '--mode', preview ? 'preview' : 'final']),
);

if (!preview) {
  step('srt', () => node('srt.mjs', ['--project', project, '--out', '字幕.srt']));
  step('publish', () => node('publish.mjs', ['--project', project]));
  step('strict-gate', () =>
    node('check.mjs', ['--project', project, '--strict', ...(a['no-tsc'] ? ['--no-tsc'] : [])]),
  );
  if (!a['no-review']) {
    const reviewArgs = ['--project', project];
    if (a['review-stills']) reviewArgs.push('--stills', String(a['review-stills']));
    if (a['review-interval']) reviewArgs.push('--interval', String(a['review-interval']));
    step('review', () => node('review-kit.mjs', reviewArgs));
  }
}

if (preview) {
  console.log('\npreview: final facts/strict gate, publish info and source document were not run; preview is not a deliverable');
}
console.log(`\ndone in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${path.join(project, outName)}`);
