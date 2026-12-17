#!/usr/bin/env node
// Scaffold a new video project from the template.
// usage: node scripts/new.mjs <target-dir> [--no-install]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, run} from './_util.mjs';

const a = parseArgs();
const targetArg = a._[0] || a.dir;
if (!targetArg) {
  console.error('usage: node scripts/new.mjs <target-dir> [--no-install]');
  process.exit(1);
}
const skillDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const template = path.join(skillDir, 'template');
const target = path.resolve(targetArg);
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
if (!a['no-install']) {
  console.log(`installing dependencies in ${target} ...`);
  run('npm', ['install'], target);
}
console.log(`\nproject ready: ${target}`);
console.log('next: edit project.json / src/data/narration.json / src/scenes/, then run build.mjs with --project "' + target + '"');
