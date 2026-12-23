#!/usr/bin/env node
// Pixel-proxy metrics for 960x540 video thumbnails, via Python + Pillow.
//
//   node scripts/frame-verify.mjs --project <dir> [--dir out/acc] [--pattern f_*.png] [--json]
//   node scripts/frame-verify.mjs --dir <frames dir> [--pattern '*.png'] [--json]
//
// PROXY SIGNAL ONLY: whole-frame brightness distribution, blank/pure-color
// frames, overall contrast and border-edge density. It is NOT a real-device
// check and NOT per-element; per-element font size, text bboxes and real
// readability stay UNVERIFIABLE (look at the 960x540 thumbnails + independent
// visual review). This script reports signals and always exits 0 once images
// are measured; it is not a quality verdict and never writes "PASS".
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs, resolveProject} from './_util.mjs';

const a = parseArgs();
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const helper = path.join(scriptDir, 'frame_verify.py');
const python = process.platform === 'win32' ? 'python' : 'python3';

const patternToRe = (pattern) => {
  const esc = String(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
};

let images = [];
if (a.image) {
  images = [path.resolve(String(a.image))];
} else {
  const project = a.project ? resolveProject(a) : null;
  const dir = path.resolve(a.dir ? String(a.dir) : path.join(project || process.cwd(), 'out/acc'));
  if (!fs.existsSync(dir)) {
    console.error(`frame-verify: directory not found: ${dir}`);
    process.exit(1);
  }
  // review-kit keeps 960x540 contact frames as f_*.png (m_*.png motion frames
  // are deleted after the motion sheets are assembled), so the default looks
  // for either individual 960 frame name.
  const filter = a.pattern
    ? patternToRe(a.pattern)
    : a.dir
      ? patternToRe('*.png')
      : /^(?:f_\d+|m_[A-Za-z0-9_-]+_\d+)\.png$/i;
  images = fs
    .readdirSync(dir)
    .filter((name) => filter.test(name))
    .sort()
    .map((name) => path.join(dir, name));
}
if (!images.length) {
  console.error('frame-verify: no matching images (default: <project>/out/acc/f_*.png 960x540 frames from review-kit)');
  process.exit(1);
}
for (const file of images) {
  if (!fs.existsSync(file)) {
    console.error(`frame-verify: image not found: ${file}`);
    process.exit(1);
  }
}

const r = spawnSync(python, [helper, ...images], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
if (r.status !== 0) {
  const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
  if (/PILLOW_MISSING|No module named ['"]?PIL/i.test(raw)) {
    console.error('frame-verify: Pillow is not installed for this Python. Install pillow (documented video-director dependency) and re-run.');
  } else {
    console.error(`frame-verify: Python helper failed (exit ${r.status}): ${raw}`);
  }
  process.exit(1);
}
let results;
try {
  results = JSON.parse(r.stdout);
} catch (e) {
  console.error(`frame-verify: cannot parse helper output: ${e.message}`);
  process.exit(1);
}

if (a.json) {
  console.log(JSON.stringify(results, null, 2));
} else {
  console.log('frame-verify: PROXY signal only — not a real device, not per-element; per-element font size/bbox/real readability stay UNVERIFIABLE.');
  for (const item of results) {
    const dims = `${item.width}x${item.height}`;
    console.log(`${item.image}: ${dims} mean=${item.meanLuma} std=${item.stdLuma} p05..p95=${item.p05}..${item.p95} borderEdge=${item.borderEdgeDensity}`);
    for (const signal of item.signals) console.log(`  SIGNAL: ${signal} (proxy; may be intentional bleed/animation — verify visually)`);
    for (const note of item.notes) console.log(`  NOTE: ${note}`);
    if (!item.signals.length) console.log('  no proxy signal detected (proxy, not a quality verdict)');
  }
}
