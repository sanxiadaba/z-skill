#!/usr/bin/env node
// Generate the references screen data from the shared facts ledger.
//   node scripts/references.mjs --project <dir> [--check]
//
// src/data/references.json is the public (external authoritative) view derived
// from `video-facts cite --format json`; local lab evidence, local headers,
// artifacts and environments stay in the facts ledger and are filtered out.
// src/data/references-layout.json adds a deterministic, readable pagination and
// font size for the tail screen. The two files are validated together with
// --check (used by check.mjs --strict).
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs, readJson, resolveProject} from './_util.mjs';
import {citationData, enrichCitations, hasLedger} from './_facts.mjs';
import {buildLayout} from './_refs.mjs';

const REFS_REL = 'src/data/references.json';
const LAYOUT_REL = 'src/data/references-layout.json';

const a = parseArgs();
const project = resolveProject(a);
const checkMode = !!a.check;
const refsPath = path.join(project, REFS_REL);
const layoutPath = path.join(project, LAYOUT_REL);

const fail = (message) => {
  console.error(`references: ${message}`);
  process.exit(1);
};

if (!hasLedger(project)) {
  fail('.dsh/facts.json and .dsh/video-facts.json are required (run new.mjs, then fill claims/sources/environments/coverage/review)');
}

let pj;
try {
  pj = readJson(path.join(project, 'project.json'));
} catch (e) {
  fail(`cannot read project.json: ${e.message}`);
}
const title = String(pj.referencesTitle ?? '引用资料');
const seconds = Number(pj.referencesSeconds ?? 0);

let cite;
try {
  cite = citationData(project);
} catch (e) {
  fail(e.message);
}

let layout;
try {
  layout = buildLayout(enrichCitations(project, cite.data), title, seconds);
} catch (e) {
  fail(e.message);
}
const layoutText = JSON.stringify(layout, null, 2) + '\n';

if (checkMode) {
  const problems = [];
  if (!fs.existsSync(refsPath)) problems.push(`${REFS_REL} is missing (run build or references.mjs)`);
  else if (fs.readFileSync(refsPath, 'utf8') !== cite.text) {
    problems.push(`${REFS_REL} does not match the public reference output derived from the ledger (run build or references.mjs)`);
  }
  if (!fs.existsSync(layoutPath)) problems.push(`${LAYOUT_REL} is missing (run build or references.mjs)`);
  else if (fs.readFileSync(layoutPath, 'utf8') !== layoutText) {
    problems.push(`${LAYOUT_REL} does not match the current ledger/project.json (run build or references.mjs)`);
  }
  if (problems.length) {
    for (const problem of problems) console.error(`references: ${problem}`);
    process.exit(1);
  }
  console.log(
    `references: OK (${cite.data.sources.length} source(s), ${cite.data.environments.length} environment(s), ` +
      `${layout.pages.length} page(s), tail ${seconds}s, needs >= ${layout.requiredSeconds}s)`,
  );
} else {
  fs.mkdirSync(path.dirname(refsPath), {recursive: true});
  fs.writeFileSync(refsPath, cite.text, 'utf8');
  fs.writeFileSync(layoutPath, layoutText, 'utf8');
  console.log(
    `references: ${cite.data.sources.length} source(s), ${cite.data.environments.length} environment(s), ` +
      `${layout.pages.length} page(s), tail ${seconds}s (needs >= ${layout.requiredSeconds}s) -> ` +
      `${REFS_REL}, ${LAYOUT_REL}`,
  );
}
