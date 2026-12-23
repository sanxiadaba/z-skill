#!/usr/bin/env node
// Owns .dsh/video-facts.json (video coverage / independent review / digest).
// Reads the shared work ledger .dsh/facts.json only; never writes it.
//   node video-facts.mjs <init|check|cite|digest> --project <dir> [options]
//   init   [--force]
//   check  [--strict] [--json]
//   cite   [--format json]
//   digest [--claim <id>] [--json]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs} from './_util.mjs';

const S = path.dirname(fileURLToPath(import.meta.url));
const workFactsScript = path.resolve(S, '..', '..', 'work', 'scripts', 'facts.mjs');
const SCHEMA = 1;

const videoFactsFile = (project) => path.join(project, '.dsh', 'video-facts.json');
const ledgerFile = (project) => path.join(project, '.dsh', 'facts.json');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = (data) => crypto.createHash('sha256').update(Buffer.from(data, 'utf8')).digest('hex');
const asArray = (v) => (Array.isArray(v) ? v : []);
const isNonEmpty = (s) => typeof s === 'string' && s.trim() !== '';
const normalizeText = (s) => String(s ?? '').replace(/\s+/g, '').trim();

/** Call the shared work facts CLI. video-director never touches facts.json directly. */
function runWorkFacts(project, args) {
  if (!fs.existsSync(workFactsScript)) {
    throw new Error(`work facts tool not found: ${workFactsScript} (video-director expects the sibling skills/work skill)`);
  }
  const r = spawnSync(process.execPath, [workFactsScript, ...args, '--project', project], {
    cwd: project,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
  return {status: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error ? r.error.message : null};
}

function claimDigest(project, id) {
  const r = runWorkFacts(project, ['digest', '--claim', String(id)]);
  if (r.status !== 0) {
    const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
    return {error: raw || `facts digest --claim ${id} failed with exit ${r.status}`};
  }
  try {
    const data = JSON.parse(r.stdout);
    return data.contentDigest;
  } catch (e) {
    return {error: `cannot parse facts digest for ${id}: ${e.message}`};
  }
}

/** Digest binds narration text, coverage and the claim digests it references. */
function videoDigest(project, vf, ledger) {
  const narrationRel = vf.narration || 'src/data/narration.json';
  const abs = path.resolve(project, narrationRel);
  if (!fs.existsSync(abs)) throw new Error(`narration file not found: ${narrationRel}`);
  const narrationSha = sha256(fs.readFileSync(abs, 'utf8'));
  const claimDigests = {};
  for (const cue of asArray(vf.coverage)) {
    for (const seg of asArray(cue.segments)) {
      for (const cid of asArray(seg.claims)) {
        if (claimDigests[cid] !== undefined) continue;
        claimDigests[cid] = claimDigest(project, cid);
      }
    }
  }
  return sha256(JSON.stringify({
    schema: SCHEMA,
    narration: narrationRel,
    narrationSha,
    coverage: asArray(vf.coverage),
    claimDigests,
  }));
}

function validateVideo(project, vf, ledger, {requireReview = false} = {}) {
  const errors = [];
  if (!vf || typeof vf !== 'object' || Array.isArray(vf)) return ['video-facts.json must be an object'];
  if (vf.schema !== SCHEMA) errors.push(`schema must be ${SCHEMA} (got ${JSON.stringify(vf.schema)})`);

  const coverage = asArray(vf.coverage);
  if (!Array.isArray(vf.coverage)) errors.push('coverage must be an array');
  const narrationRel = vf.narration || 'src/data/narration.json';
  const narrationAbs = path.resolve(project, narrationRel);
  let narration = null;
  if (!fs.existsSync(narrationAbs)) {
    errors.push(`narration file not found: ${narrationRel}`);
  } else {
    try {
      narration = JSON.parse(fs.readFileSync(narrationAbs, 'utf8'));
    } catch (e) {
      errors.push(`cannot parse narration ${narrationRel}: ${e.message}`);
    }
    if (narration && !Array.isArray(narration)) {
      errors.push('narration must be an array');
      narration = null;
    }
  }

  if (narration) {
    const narrationIds = new Set(narration.map((n) => n.id));
    if (narrationIds.size !== narration.length) errors.push('narration cue ids are not unique');
    const coverageIds = new Set();
    for (const [i, cue] of coverage.entries()) {
      if (!isNonEmpty(cue?.cue)) {
        errors.push(`coverage[${i}]: cue id is required`);
        continue;
      }
      if (coverageIds.has(cue.cue)) errors.push(`coverage: duplicate cue ${cue.cue}`);
      coverageIds.add(cue.cue);
      const n = narration.find((x) => x.id === cue.cue);
      if (!n) {
        errors.push(`coverage[${i}]: cue ${cue.cue} does not exist in narration`);
        continue;
      }
      if (!Array.isArray(cue.segments) || cue.segments.length === 0) {
        errors.push(`${cue.cue}: segments must be a non-empty array`);
        continue;
      }
      const expectedText = String(n.text ?? '').replace(/\|/g, '');
      const joined = cue.segments.map((s) => String(s.text ?? '')).join('');
      if (joined !== expectedText) {
        errors.push(`${cue.cue}: segment text concatenation does not equal narration text`);
      }
      for (const [j, seg] of cue.segments.entries()) {
        const kind = seg.kind;
        if (!['fact', 'opinion', 'transition'].includes(kind)) {
          errors.push(`${cue.cue} segment ${j}: kind must be fact, opinion or transition`);
          continue;
        }
        if (!isNonEmpty(seg.text)) errors.push(`${cue.cue} segment ${j}: text is required`);
        const claims = asArray(seg.claims);
        if (kind === 'fact') {
          if (claims.length !== 1) {
            errors.push(`${cue.cue} segment ${j}: one fact segment must map to exactly one claim`);
          } else {
            const c = (ledger.claims || []).find((x) => x.id === claims[0]);
            if (!c) errors.push(`${cue.cue} segment ${j}: unknown claim ${claims[0]}`);
            else {
              if (c.status !== 'supported') errors.push(`${cue.cue} segment ${j}: claim ${c.id} is ${c.status}, not supported`);
              if (normalizeText(c.statement) !== normalizeText(seg.text)) {
                errors.push(`${cue.cue} segment ${j}: claim ${c.id} statement does not equal the factual narration segment`);
              }
            }
          }
        } else if (claims.length) {
          errors.push(`${cue.cue} segment ${j}: ${kind} segment must not carry factual claims`);
        }
      }
    }
    for (const n of narration) if (!coverageIds.has(n.id)) errors.push(`missing coverage for narration cue ${n.id}`);
  }

  if (requireReview) {
    const r = vf.review;
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      errors.push('independent review is required');
    } else {
      if (!isNonEmpty(r.reviewer)) errors.push('review.reviewer is required');
      if (!isNonEmpty(r.at)) errors.push('review.at is required');
      if (r.independent !== true) errors.push('review.independent must be true');
      if (r.assertionsChecked !== true) errors.push('review.assertionsChecked must be true');
      if (r.readChecked !== true) errors.push('review.readChecked must be true');
      try {
        const expected = videoDigest(project, vf, ledger);
        if (String(r.contentDigest || '').toLowerCase() !== expected) {
          errors.push(`review.contentDigest does not match current narration/coverage/claims (expected ${expected})`);
        }
      } catch (e) {
        errors.push(`cannot compute video digest: ${e.message}`);
      }
    }
  }
  return errors;
}

function cmdInit(project, a) {
  const file = videoFactsFile(project);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  if (fs.existsSync(file) && !a.force) {
    console.error(`video-facts: already exists: ${file}; use --force to reset`);
    process.exit(1);
  }
  const data = {schema: SCHEMA, narration: 'src/data/narration.json', coverage: [], review: null};
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(`video-facts: initialized ${path.relative(project, file)}`);
}

function cmdCheck(project, a) {
  const errors = [];
  let workSummary = null;
  try {
    const r = runWorkFacts(project, ['check', '--json']);
    if (r.status === 0) {
      try { workSummary = JSON.parse(r.stdout).summary ?? null; } catch { /* successful check without JSON still passes */ }
    } else {
      try {
        const parsed = JSON.parse(r.stdout);
        if (Array.isArray(parsed.errors)) errors.push(...parsed.errors.map(String));
      } catch { /* fall through to raw diagnostics */ }
      if (!errors.length) {
        const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
        errors.push(...(raw ? raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [`facts check failed with exit ${r.status}`]));
      }
    }
  } catch (e) {
    errors.push(e.message);
  }

  const file = videoFactsFile(project);
  const ledgerPath = ledgerFile(project);
  let vf = null;
  let ledger = null;
  if (!fs.existsSync(file)) {
    errors.push('.dsh/video-facts.json is missing (run "video-facts init")');
  } else {
    try { vf = readJson(file); } catch (e) { errors.push(`cannot parse video-facts.json: ${e.message}`); }
  }
  if (!fs.existsSync(ledgerPath)) {
    errors.push('.dsh/facts.json is missing (work facts ledger; run "facts init")');
  } else {
    try { ledger = readJson(ledgerPath); } catch (e) { errors.push(`cannot parse facts.json: ${e.message}`); }
  }
  if (vf && ledger) errors.push(...validateVideo(project, vf, ledger, {requireReview: Boolean(a.strict)}));

  const summary = {
    work: workSummary,
    coverage: vf ? asArray(vf.coverage).length : 0,
    review: vf && vf.review ? true : false,
  };
  const out = {ok: errors.length === 0, errors, summary};
  if (a.json) console.log(JSON.stringify(out, null, 2));
  else {
    for (const e of errors) console.error(`video-facts: ${e}`);
    console.log(`video-facts: ${errors.length ? 'FAIL' : 'OK'} (coverage ${summary.coverage}, review ${summary.review ? 'present' : 'absent'})`);
  }
  if (errors.length) process.exitCode = 1;
}

function cmdCite(project, a) {
  const r = runWorkFacts(project, ['cite', '--format', 'json']);
  if (r.status !== 0) {
    const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
    throw new Error(raw || `facts cite failed with exit ${r.status}`);
  }
  const data = JSON.parse(r.stdout);
  const file = videoFactsFile(project);
  if (!fs.existsSync(file)) throw new Error('.dsh/video-facts.json is missing (run "video-facts init")');
  const vf = readJson(file);
  const claimIds = new Set();
  for (const cue of asArray(vf.coverage)) {
    for (const seg of asArray(cue.segments)) {
      if (seg.kind === 'fact') for (const cid of asArray(seg.claims)) claimIds.add(cid);
    }
  }
  const sources = (data.sources || []).filter((s) => asArray(s.usedBy).some((id) => claimIds.has(id)));
  const out = {...data, sources, environments: []};
  console.log(JSON.stringify(out, null, 2));
}

function cmdDigest(project, a) {
  const file = videoFactsFile(project);
  if (!fs.existsSync(file)) throw new Error('.dsh/video-facts.json is missing (run "video-facts init")');
  const vf = readJson(file);
  if (a.claim) {
    const r = runWorkFacts(project, ['digest', '--claim', String(a.claim)]);
    if (r.status !== 0) {
      const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
      throw new Error(raw || `facts digest --claim failed with exit ${r.status}`);
    }
    process.stdout.write(r.stdout);
    return;
  }
  const ledgerPath = ledgerFile(project);
  if (!fs.existsSync(ledgerPath)) throw new Error('.dsh/facts.json is missing');
  const ledger = readJson(ledgerPath);
  const digest = videoDigest(project, vf, ledger);
  console.log(JSON.stringify({digest}, null, 2));
}

const argv = process.argv.slice(2);
const command = argv[0];
const a = parseArgs(argv.slice(1));
const project = path.resolve(a.project || process.cwd());

try {
  switch (command) {
    case 'init': cmdInit(project, a); break;
    case 'check': cmdCheck(project, a); break;
    case 'cite': cmdCite(project, a); break;
    case 'digest': cmdDigest(project, a); break;
    case 'help':
    case '--help':
    case undefined:
      console.log('Usage: video-facts.mjs <init|check|cite|digest> --project <dir> [options]');
      break;
    default:
      throw new Error(`unknown command "${command}"`);
  }
} catch (e) {
  console.error(`video-facts: ${e.message}`);
  process.exitCode = 1;
}
