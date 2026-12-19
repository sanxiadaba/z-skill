#!/usr/bin/env node
// Scaffold a new video project from the template.
// usage: node scripts/new.mjs <target-dir> [--no-install]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, run} from './_util.mjs';
import {hasLedger, ledgerFile, runFacts, workFactsScript} from './_facts.mjs';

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

// Every new video project gets a video facts ledger. An existing ledger is
// never reset, and nothing here invents claims, sources or coverage.
if (hasLedger(target)) {
  const file = ledgerFile(target);
  let ledger;
  try {
    ledger = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`new: cannot parse existing ledger ${file}: ${e.message}`);
    process.exit(1);
  }
  if (!ledger.video || typeof ledger.video !== 'object') {
    ledger.video = {narration: 'src/data/narration.json', coverage: []};
    fs.writeFileSync(file, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
    console.log(`facts ledger: kept existing ${path.relative(target, file)} and added video.narration/coverage`);
  } else {
    console.log(`facts ledger: kept existing ${path.relative(target, file)}`);
  }
} else {
  const r = runFacts(target, ['init', '--video']);
  if (r.status !== 0) {
    console.error(`new: facts init failed: ${(r.stderr || r.stdout || '').trim()}`);
    process.exit(1);
  }
  console.log('facts ledger: initialized .dsh/facts.json (video.narration, empty coverage)');
}

if (!a['no-install']) {
  console.log(`installing dependencies in ${target} ...`);
  run('npm', ['install'], target);
}
console.log(`\nproject ready: ${target}`);
console.log('next: edit project.json / src/data/narration.json / src/scenes/; fill the facts ledger per skills/work/references/facts.md:');
console.log('      claim/source/environment records, video.coverage (one fact segment = one supported claim), independent reviews, then video.review');
console.log('      final build automatically generates references/publish/source files and runs the strict facts gate:');
console.log('      node scripts/build.mjs --project "' + target + '"');
