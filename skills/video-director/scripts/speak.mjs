#!/usr/bin/env node
// Pronunciation + subtitle preflight for narration.json.
//   node scripts/speak.mjs --project <dir> [--json] [--polyphones file]
// Exit 1 when there are errors (warnings are guidance only).
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs, readJson, resolveProject} from './_util.mjs';
import {checkSpeech, loadPolyphones, POLYPHONES_FILE} from './_speech.mjs';

const a = parseArgs();
const project = resolveProject(a);
const narrationPath = path.join(project, 'src/data/narration.json');
if (!fs.existsSync(narrationPath)) {
  console.error(`speak: narration not found: ${narrationPath}`);
  process.exit(1);
}
let narration;
try {
  narration = readJson(narrationPath);
} catch (e) {
  console.error(`speak: cannot parse ${narrationPath}: ${e.message}`);
  process.exit(1);
}
const polyphones = loadPolyphones(a.polyphones ? path.resolve(String(a.polyphones)) : POLYPHONES_FILE);
const report = checkSpeech(narration, {polyphones});
if (a.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  for (const m of report.warnings) console.warn(`WARN ${m}`);
  for (const m of report.errors) console.error(`FAIL ${m}`);
  console.log(`speak: ${report.errors.length} error(s), ${report.warnings.length} warning(s)`);
}
process.exit(report.errors.length ? 1 : 0);
