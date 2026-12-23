#!/usr/bin/env node
// Scaffold a new video project from the template.
// usage: node scripts/new.mjs <target-dir> [--no-install]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {boundedNetworkEnv, getProxyEnv, parseArgs, run} from './_util.mjs';
import {hasLedger, hasVideoFacts, runFacts, runVideoFacts, workFactsScript} from './_facts.mjs';

const a = parseArgs();
const targetArg = a._[0] || a.dir;
if (!targetArg) {
  console.error('usage: node scripts/new.mjs <target-dir> [--no-install]');
  process.exit(1);
}
const skillDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const template = path.join(skillDir, 'template');
const target = path.resolve(targetArg);
if (!fs.existsSync(workFactsScript)) {
  console.error(`new: work facts tool not found: ${workFactsScript} (video-director expects the sibling skills/work skill)`);
  process.exit(1);
}
if (fs.existsSync(path.join(target, 'project.json'))) {
  console.error(`target is already a video-director project (project.json exists): ${target}`);
  process.exit(1);
}
const hadPackageJson = fs.existsSync(path.join(target, 'package.json'));
fs.mkdirSync(target, {recursive: true});
fs.cpSync(template, target, {
  recursive: true,
  force: false,
  errorOnExist: false,
  filter: (src) => {
    const rel = path.relative(template, src);
    return !/(^|[\\/])(node_modules|out|\.cache|dist|build)([\\/]|$)/.test(rel);
  },
});
const pkgPath = path.join(target, 'package.json');
if (!hadPackageJson) {
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.name = path.basename(target).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'video-project';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  } catch {}
}

// Every new video project gets a work facts ledger + a video extension ledger.
// Existing ledgers are never reset; nothing here invents claims/sources/coverage.
if (!hasLedger(target)) {
  const r = runFacts(target, ['init']);
  if (r.status !== 0) {
    console.error(`new: facts init failed: ${(r.stderr || r.stdout || '').trim()}`);
    process.exit(1);
  }
  console.log('facts ledger: initialized .dsh/facts.json');
}
if (!hasVideoFacts(target)) {
  const r = runVideoFacts(target, ['init']);
  if (r.status !== 0) {
    console.error(`new: video-facts init failed: ${(r.stderr || r.stdout || '').trim()}`);
    process.exit(1);
  }
  console.log('video facts: initialized .dsh/video-facts.json (narration, empty coverage)');
}

if (!a['no-install']) {
  let proxy;
  try {
    proxy = getProxyEnv();
  } catch (e) {
    console.error(`new: ${e.message}`);
    process.exit(1);
  }
  for (const w of proxy.warnings) console.warn(`WARN: ${w}`);
  console.log(`installing dependencies in ${target} (proxy: ${proxy.detection.proxy ? proxy.detection.source : 'direct'}) ...`);
  run('npm', ['install'], target, {env: boundedNetworkEnv(proxy.env)});
}
console.log(`\nproject ready: ${target}`);
console.log('next (recommended: make full use of video-shotcraft; see references/shotcraft.md):');
console.log('  1) node <SKILL>/scripts/shotcraft.mjs ensure');
console.log('  2) read video-shotcraft SKILL.md + references/{pipeline,aesthetic-rules,final-review,sound-design}.md;');
console.log('     scan cards with shotcraft.mjs search <keyword>; read chosen card (+ demo TSX if present) before implementing');
console.log('  3) node <SKILL>/scripts/shotcraft.mjs storyboard init --project "' + target + '"');
console.log('     fill lab/storyboard.json (visualDirection/motionPersonality/soundDirection/bgm + every shot card/cues/action/transitions/holdFrames/sfx)');
console.log('     then: node <SKILL>/scripts/shotcraft.mjs storyboard check --project "' + target + '"');
console.log('  4) edit project.json / src/data/narration.json (speech+subtitle rules); run speak.mjs:');
console.log('     node <SKILL>/scripts/speak.mjs --project "' + target + '"');
console.log('  5) write src/scenes/ from the storyboard + selected shotcraft cards; check stills before full render.');
console.log('facts ledger: fill claims/sources/environments per skills/work/references/facts.md, then coverage/review in .dsh/video-facts.json:');
console.log('      one fact segment = one supported claim; independent review binds narration+coverage+claims');
console.log('      final build automatically generates references/publish/source files and runs the strict facts gate:');
console.log('      node scripts/build.mjs --project "' + target + '"');
