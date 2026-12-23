#!/usr/bin/env node
// Shared facts / evidence / environment ledger for z-skill.
// Node 22 built-ins only. The ledger lives at <project>/.dsh/facts.json.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {download as netDownload} from './net.mjs';

const SCHEMA = 1;
const SOURCE_TYPES = new Set(['standard', 'source-code', 'official-doc', 'paper', 'dynamic-data', 'other']);
const PROVENANCES = new Set(['official', 'independent', 'user-provided', 'secondary']);
const PUBLICATION_STATUSES = new Set(['formal', 'draft', 'superseded', 'unknown']);
const ARTIFACT_TYPES = new Set(['text', 'markdown', 'json', 'html', 'xml', 'pdf', 'image', 'binary', 'other']);
const MODALITIES = new Set(['normative', 'implementation', 'measured', 'dynamic', 'derived', 'opinion']);
const STATUSES = new Set(['supported', 'partial', 'refuted', 'unverified', 'stale', 'disputed']);
const TEXT_TYPES = new Set(['text', 'markdown', 'json', 'html', 'xml']);
const BOOLEAN_OPTIONS = new Set(['json', 'force', 'help']);

function parseArgs(argv) {
  const out = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 0) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
      continue;
    }
    const k = a.slice(2);
    if (BOOLEAN_OPTIONS.has(k) || argv[i + 1] === undefined || argv[i + 1].startsWith('--')) out[k] = true;
    else out[k] = argv[++i];
  }
  return out;
}

const nowIso = () => new Date().toISOString();
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const isNonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;
const asArray = (v) => (Array.isArray(v) ? v : []);
const uniq = (xs) => [...new Set(xs)];

function fail(message) {
  throw new Error(message);
}

function readJsonFile(file, label = 'file') {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    fail(`cannot read ${label} ${file}: ${e.message}`);
  }
}

function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function ledgerPath(project) {
  return path.join(project, '.dsh', 'facts.json');
}

function defaultLedger(task = '') {
  return {schema: SCHEMA, task, claims: [], sources: [], environments: []};
}

function loadLedger(project, {create = false} = {}) {
  const file = ledgerPath(project);
  if (!fs.existsSync(file)) {
    if (!create) fail(`ledger not found: ${file}; run "facts init --project <dir>"`);
    const data = defaultLedger();
    writeJsonFile(file, data);
    return data;
  }
  const data = readJsonFile(file, 'facts ledger');
  if (data.schema !== SCHEMA) fail(`unsupported facts schema ${data.schema}; expected ${SCHEMA}`);
  for (const k of ['claims', 'sources', 'environments']) {
    if (!Array.isArray(data[k])) fail(`facts ledger ${file}: "${k}" must be an array`);
  }
  return data;
}

function saveLedger(project, data) {
  writeJsonFile(ledgerPath(project), data);
}

function resolveProject(a) {
  return path.resolve(a.project || process.cwd());
}

function readSpec(a) {
  if (!a.spec) fail('--spec <json> is required');
  const p = path.resolve(a.spec);
  return readJsonFile(p, 'spec');
}

function normalizeText(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/\uFEFF/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeBasicEntities(s) {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function stripHtml(s) {
  return decodeBasicEntities(
    s
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  );
}

function artifactTypeFromName(name) {
  const ext = path.extname(String(name)).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff'].includes(ext)) return 'image';
  if (['.html', '.htm'].includes(ext)) return 'html';
  if (ext === '.json') return 'json';
  if (ext === '.xml') return 'xml';
  if (['.md', '.markdown'].includes(ext)) return 'markdown';
  if (['.txt', '.log', '.csv', '.tsv', '.yaml', '.yml', '.toml', '.ini', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.c', '.h', '.hpp', '.cpp', '.cc', '.rs', '.go', '.java', '.cs', '.sh', '.ps1', '.srt'].includes(ext)) return 'text';
  return 'binary';
}

function artifactTypeFromContentType(contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('application/pdf')) return 'pdf';
  if (ct.startsWith('image/')) return 'image';
  if (ct.includes('application/json')) return 'json';
  if (ct.includes('html')) return 'html';
  if (ct.includes('xml')) return 'xml';
  if (ct.startsWith('text/')) return 'text';
  return 'binary';
}

function sourceTextVariants(source, raw) {
  const out = [raw];
  if (source.artifact?.type === 'html' || /<html[\s>]/i.test(raw)) out.push(stripHtml(raw));
  if (source.artifact?.type === 'json') {
    try {
      out.push(JSON.stringify(JSON.parse(raw)));
    } catch {
      // Keep the raw text variant; invalid JSON is a source problem, not a crash.
    }
  }
  return out.map(normalizeText);
}

function sourceExcerptFound(source, artifactText) {
  const needle = normalizeText(source.excerpt);
  if (!needle) return false;
  return sourceTextVariants(source, artifactText).some((hay) => hay.includes(needle));
}

function readSourceArtifactText(source, project) {
  if (!source.artifact?.path) return null;
  const abs = path.resolve(project, source.artifact.path);
  if (!fs.existsSync(abs)) return null;
  if (!TEXT_TYPES.has(source.artifact.type)) return null;
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

function isInsideProject(project, abs) {
  const rel = path.relative(project, abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function runShell(command, {cwd, env, timeout = 120000} = {}) {
  const r = spawnSync(command, {
    cwd,
    shell: true,
    env: {...process.env, ...(env || {})},
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout,
    windowsHide: true,
  });
  return {
    status: r.status,
    stdout: typeof r.stdout === 'string' ? r.stdout : String(r.stdout ?? ''),
    stderr: typeof r.stderr === 'string' ? r.stderr : String(r.stderr ?? ''),
    error: r.error ? r.error.message : null,
  };
}

function clip(s, max = 20000) {
  const text = String(s ?? '');
  return text.length > max ? `${text.slice(0, max)}\n...[truncated ${text.length - max} chars]` : text;
}

function shellQuote(s) {
  // These probes use simple tool names. Still quote explicitly so spaces do not split the command.
  return `"${String(s).replace(/"/g, '\\"')}"`;
}

function commandLabel(spec, i) {
  return spec.label || `command ${i + 1}`;
}

function normalizeCommands(spec) {
  if (!Array.isArray(spec.commands) || spec.commands.length === 0) fail('probe spec.commands must be a non-empty array');
  return spec.commands.map((c, i) => {
    if (typeof c === 'string') return {label: `command ${i + 1}`, cmd: c};
    if (!c || !isNonEmpty(c.cmd)) fail(`probe spec.commands[${i}].cmd is required`);
    return {label: commandLabel(c, i), cmd: c.cmd, cwd: c.cwd, env: c.env, timeout: c.timeout};
  });
}

function resolveExecutable(spec, project, cwd) {
  let exe = isNonEmpty(spec.executable) ? String(spec.executable) : '';
  if (!exe) {
    if (!isNonEmpty(spec.tool)) fail('probe spec needs tool or executable');
    const q = shellQuote(spec.tool);
    const cmd = process.platform === 'win32' ? `where.exe ${q}` : `command -v ${q}`;
    const r = runShell(cmd, {cwd});
    if (r.status !== 0) fail(`cannot resolve executable for tool "${spec.tool}": ${clip(r.stderr || r.stdout, 2000)}`);
    exe = (r.stdout || '').split(/\r?\n/).map((x) => x.trim()).find(Boolean) || '';
    if (!exe) fail(`cannot resolve executable for tool "${spec.tool}"`);
  }
  let hash = isNonEmpty(spec.executableSha256) ? String(spec.executableSha256) : '';
  const abs = path.isAbsolute(exe) ? exe : path.resolve(cwd || project, exe);
  if (!hash) {
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      fail(`executable not found and no executableSha256 supplied: ${abs}`);
    }
    hash = sha256(fs.readFileSync(abs));
  }
  // Keep Windows/Unix paths as supplied, but make relative local paths absolute for a stable probe record.
  const stored = path.isAbsolute(exe) ? exe : abs;
  return {executable: stored, executableSha256: hash.toLowerCase()};
}

async function downloadSource(url, destDir, fallbackName, options = {}) {
  let name = '';
  try {
    name = path.basename(new URL(url).pathname);
  } catch {
    name = '';
  }
  if (!name) name = fallbackName || 'artifact';
  fs.mkdirSync(destDir, {recursive: true});
  const firstDest = path.join(destDir, name);
  let result;
  try {
    result = await netDownload(url, firstDest, {
      timeoutMs: options.timeoutMs,
      maxBytes: options.maxBytes,
      retries: options.retries,
      expect: options.expect || 'auto',
      retryDelayMs: options.retryDelayMs,
    });
  } catch (e) {
    fail(`download failed for ${url}: ${e.message}`);
  }
  let dest = result.dest;
  if (!path.extname(dest)) {
    const ext = {pdf: '.pdf', image: '.img', json: '.json', html: '.html', xml: '.xml', text: '.txt'}[artifactTypeFromContentType(result.contentType)] || '.bin';
    const renamed = `${dest}${ext}`;
    fs.renameSync(dest, renamed);
    dest = renamed;
  }
  return {
    dest,
    bytes: result.bytes,
    finalUrl: result.finalUrl,
    httpStatus: result.httpStatus,
    contentType: result.contentType,
    fetchedAt: result.fetchedAt,
  };
}

function upsert(list, record, id) {
  const i = list.findIndex((x) => x.id === id);
  if (i >= 0) list[i] = record;
  else list.push(record);
  return record;
}

function baseSource(spec) {
  const s = {
    id: spec.id,
    type: spec.type,
    provenance: spec.provenance,
    title: spec.title,
    locator: spec.locator,
    excerpt: spec.excerpt,
    acquiredAt: spec.acquiredAt || nowIso(),
    acquisitionMethod: spec.acquisitionMethod,
  };
  for (const k of [
    'publisher', 'author', 'edition', 'version', 'commit', 'venue', 'year',
    'url', 'license', 'note', 'citation', 'queriedAt', 'queryMethod', 'maxAgeDays',
    'artifactReview', 'publicationStatus',
  ]) {
    if (spec[k] !== undefined) s[k] = spec[k];
  }
  return s;
}

function validateSource(s, project, errors, usedBySupported) {
  const id = s?.id || '(missing id)';
  const bad = (msg) => errors.push(`source ${id}: ${msg}`);
  if (!s || typeof s !== 'object') {
    bad('must be an object');
    return;
  }
  if (!isNonEmpty(s.id)) bad('id is required');
  if (!SOURCE_TYPES.has(s.type)) bad(`type must be one of ${[...SOURCE_TYPES].join(', ')}`);
  if (!PROVENANCES.has(s.provenance)) bad(`provenance must be one of ${[...PROVENANCES].join(', ')}`);
  if (!isNonEmpty(s.title)) bad('title is required');
  if (!isNonEmpty(s.locator)) bad('locator is required');
  if (!isNonEmpty(s.excerpt)) bad('excerpt is required');
  if (!isNonEmpty(s.acquiredAt)) bad('acquiredAt is required');
  if (!isNonEmpty(s.acquisitionMethod)) bad('acquisitionMethod is required');
  if (s.type === 'standard' && !isNonEmpty(s.edition) && !isNonEmpty(s.version)) bad('standard needs edition (or version)');
  if (s.type === 'standard' && !PUBLICATION_STATUSES.has(s.publicationStatus)) bad('standard needs publicationStatus: formal | draft | superseded | unknown');
  if (s.type === 'source-code' && !isNonEmpty(s.commit) && !isNonEmpty(s.version)) bad('source-code needs commit (or version)');
  if (s.type === 'official-doc' && !isNonEmpty(s.version) && !isNonEmpty(s.edition)) bad('official-doc needs version');
  if (s.type === 'paper' && !isNonEmpty(s.year)) bad('paper needs year');
  if (s.type === 'dynamic-data') {
    if (!isNonEmpty(s.queriedAt)) bad('dynamic-data needs queriedAt');
    if (!isNonEmpty(s.queryMethod)) bad('dynamic-data needs queryMethod');
  }
  if (!s.artifact || !isNonEmpty(s.artifact.path)) {
    bad('local artifact path is required');
    return;
  }
  if (!ARTIFACT_TYPES.has(s.artifact.type)) bad(`artifact.type must be one of ${[...ARTIFACT_TYPES].join(', ')}`);
  if (!/^[a-f0-9]{64}$/i.test(String(s.artifact.sha256 || ''))) bad('artifact.sha256 must be a 64-char hex digest');
  const abs = path.resolve(project, s.artifact.path);
  if (!isInsideProject(project, abs) || !fs.existsSync(abs)) {
    bad(`artifact does not exist inside project: ${s.artifact.path}`);
    return;
  }
  let actualHash = '';
  try {
    actualHash = sha256(fs.readFileSync(abs));
  } catch (e) {
    bad(`cannot read artifact: ${e.message}`);
    return;
  }
  if (s.artifact.sha256 && actualHash !== String(s.artifact.sha256).toLowerCase()) {
    bad(`artifact hash changed (recorded ${s.artifact.sha256}, actual ${actualHash}); evidence is stale`);
  }
  if (Number.isFinite(Number(s.maxAgeDays)) && s.type === 'dynamic-data') {
    const ageMs = Date.now() - Date.parse(s.queriedAt);
    if (!Number.isFinite(ageMs) || ageMs < 0) bad('queriedAt is not a valid past/current date');
    else if (ageMs > Number(s.maxAgeDays) * 86400000) bad(`dynamic source older than maxAgeDays=${s.maxAgeDays}`);
  }
  const text = readSourceArtifactText(s, project);
  if (TEXT_TYPES.has(s.artifact.type)) {
    if (text === null) bad('text artifact cannot be read as UTF-8');
    else if (!sourceExcerptFound(s, text)) bad('excerpt does not occur in the text artifact at all (check locator/excerpt/artifact)');
  }
  if (s.artifactReview) {
    const r = s.artifactReview;
    if (!isNonEmpty(r.reviewer)) bad('artifactReview.reviewer is required');
    if (!isNonEmpty(r.at)) bad('artifactReview.at is required');
    if (r.artifactInspected !== true) bad('artifactReview.artifactInspected must be true');
    if (r.sha256 !== s.artifact.sha256) bad('artifactReview.sha256 must match artifact.sha256');
  }
  if (usedBySupported && s.artifact.type && !TEXT_TYPES.has(s.artifact.type)) {
    if (!s.artifactReview || s.artifactReview.artifactInspected !== true) {
      bad('binary/PDF/image artifact needs independent artifactReview.artifactInspected=true before it can support a claim');
    }
  }
}

function envDigestPayload(env) {
  return {
    id: env.id,
    tool: env.tool,
    executable: env.executable,
    executableSha256: env.executableSha256,
    version: env.version,
    target: env.target,
    abi: env.abi,
    os: env.os,
    arch: env.arch,
    network: env.network,
    dependencies: env.dependencies,
    args: env.args,
    commands: asArray(env.commands).map((c) => ({
      label: c.label,
      cmd: c.cmd,
      exitCode: c.exitCode,
      stdoutSha256: c.stdoutSha256,
      stderrSha256: c.stderrSha256,
    })),
  };
}

function verifyEnvironment(env, project, errors) {
  const id = env?.id || '(missing id)';
  const bad = (msg) => errors.push(`environment ${id}: ${msg}`);
  if (!env || typeof env !== 'object') {
    bad('must be an object');
    return;
  }
  for (const k of ['id', 'label', 'tool', 'executable', 'executableSha256', 'version', 'target', 'abi', 'os', 'arch', 'network', 'dependencies', 'recordedAt']) {
    if (!isNonEmpty(env[k])) bad(`${k} is required`);
  }
  if (!/^[a-f0-9]{64}$/i.test(String(env.executableSha256 || ''))) bad('executableSha256 must be a 64-char hex digest');
  if (!Array.isArray(env.args) || env.args.length === 0) bad('args (recorded command/argument list) is required');
  if (!Array.isArray(env.commands) || env.commands.length === 0) bad('commands must be a non-empty array');
  if (env.ok !== true) bad('probe did not finish successfully (ok must be true)');
  for (const [i, c] of asArray(env.commands).entries()) {
    if (!isNonEmpty(c.label)) bad(`commands[${i}].label is required`);
    if (!isNonEmpty(c.cmd)) bad(`commands[${i}].cmd is required`);
    if (typeof c.exitCode !== 'number') bad(`commands[${i}].exitCode is required`);
    if (!/^[a-f0-9]{64}$/i.test(String(c.stdoutSha256 || ''))) bad(`commands[${i}].stdoutSha256 is required`);
  }
  const expected = String(env.executableSha256 || '').toLowerCase();
  let verified = false;
  if (isNonEmpty(env.recheck)) {
    const r = runShell(env.recheck, {cwd: project, timeout: 180000});
    const out = `${r.stdout}\n${r.stderr}`.toLowerCase();
    if (out.includes(expected)) verified = true;
    else bad(`recheck did not report executableSha256 ${expected}; environment may be stale`);
  } else {
    const abs = path.isAbsolute(env.executable) ? env.executable : path.resolve(project, env.executable);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const actual = sha256(fs.readFileSync(abs));
      if (actual === expected) verified = true;
      else bad(`executable hash changed (recorded ${expected}, actual ${actual}); environment is stale`);
    } else {
      bad(`cannot verify executable ${env.executable}; supply env.recheck or a local executable`);
    }
  }
  if (verified && env.executableSha256 !== expected) bad('executableSha256 should be lowercase hex');
}

function sourceDigestPayload(s, stack = {}) {
  if (!s) return {missing: true};
  return {
    id: s.id,
    type: s.type,
    provenance: s.provenance,
    title: s.title,
    edition: s.edition,
    publicationStatus: s.publicationStatus,
    version: s.version,
    commit: s.commit,
    locator: s.locator,
    excerpt: s.excerpt,
    artifact: {
      path: s.artifact?.path,
      sha256: s.artifact?.sha256,
      type: s.artifact?.type,
    },
  };
}

function claimDigestPayload(ledger, id, stack = []) {
  const c = ledger.claims.find((x) => x.id === id);
  if (!c) throw new Error(`claim ${id} not found`);
  if (stack.includes(id)) throw new Error(`claim support cycle: ${[...stack, id].join(' -> ')}`);
  const sources = asArray(c.sources).map((sid) => sourceDigestPayload(ledger.sources.find((s) => s.id === sid)));
  const environments = asArray(c.environments).map((eid) => {
    const e = ledger.environments.find((x) => x.id === eid);
    return e ? envDigestPayload(e) : {id: eid, missing: true};
  });
  const supportClaims = asArray(c.supportClaims).map((sid) => {
    try {
      return {id: sid, contentDigest: claimDigest(ledger, sid, [...stack, id])};
    } catch (e) {
      return {id: sid, error: e.message};
    }
  });
  return {
    schema: SCHEMA,
    id: c.id,
    statement: c.statement,
    modality: c.modality,
    scope: c.scope,
    derivation: c.derivation || '',
    sources,
    environments,
    supportClaims,
  };
}

function claimDigest(ledger, id, stack = []) {
  return sha256(JSON.stringify(claimDigestPayload(ledger, id, stack)));
}

function validateClaim(c, ledger, project, errors, sourceUsage) {
  const id = c?.id || '(missing id)';
  const bad = (msg) => errors.push(`claim ${id}: ${msg}`);
  if (!c || typeof c !== 'object') {
    bad('must be an object');
    return;
  }
  if (!isNonEmpty(c.id)) bad('id is required');
  if (!isNonEmpty(c.statement)) bad('statement is required');
  if (!MODALITIES.has(c.modality)) bad(`modality must be one of ${[...MODALITIES].join(', ')}`);
  if (!STATUSES.has(c.status)) bad(`status must be one of ${[...STATUSES].join(', ')}`);
  if (!isNonEmpty(c.scope)) bad('scope is required');
  const srcIds = asArray(c.sources);
  const envIds = asArray(c.environments);
  const supportIds = asArray(c.supportClaims);
  for (const sid of srcIds) if (!ledger.sources.some((s) => s.id === sid)) bad(`unknown source ${sid}`);
  for (const eid of envIds) if (!ledger.environments.some((e) => e.id === eid)) bad(`unknown environment ${eid}`);
  for (const sid of supportIds) if (!ledger.claims.some((x) => x.id === sid)) bad(`unknown support claim ${sid}`);
  if (c.status !== 'supported') {
    if (c.review && c.review.contentDigest) {
      try {
        const expected = String(c.review.contentDigest).toLowerCase();
        if (expected !== claimDigest(ledger, c.id)) bad('review.contentDigest is stale');
      } catch (e) {
        bad(`cannot compute review digest: ${e.message}`);
      }
    }
    return;
  }
  if (c.modality === 'opinion') {
    bad('an opinion cannot have status=supported');
    return;
  }
  const review = c.review;
  if (!review || typeof review !== 'object') {
    bad('supported claim needs an independent review');
    return;
  }
  if (!isNonEmpty(review.reviewer)) bad('review.reviewer is required');
  if (!isNonEmpty(review.at)) bad('review.at is required');
  if (review.independent !== true) bad('review.independent must be true');
  if (review.verdict !== 'supports') bad('review.verdict must be "supports" for supported claims');
  let digest = '';
  try {
    digest = claimDigest(ledger, c.id);
  } catch (e) {
    bad(`cannot compute review digest: ${e.message}`);
  }
  if (digest && String(review.contentDigest || '').toLowerCase() !== digest) bad(`review.contentDigest does not match current claim/source/artifact content (expected ${digest})`);
  if (!isNonEmpty(c.scope)) bad('scope is required');
  if (c.modality === 'normative') {
    const ok = srcIds.some((sid) => {
      const s = ledger.sources.find((x) => x.id === sid);
      return s && s.type === 'standard' && s.provenance !== 'secondary' && (s.publicationStatus === 'formal' || s.publicationStatus === 'superseded');
    });
    if (!ok) bad('normative claim needs a primary standard source with publicationStatus formal/superseded (not draft/unknown)');
  } else if (c.modality === 'implementation') {
    const ok = srcIds.some((sid) => {
      const s = ledger.sources.find((x) => x.id === sid);
      return s && (s.type === 'source-code' || s.type === 'official-doc') && s.provenance !== 'secondary';
    });
    if (!ok) bad('implementation claim needs a primary source-code or official-doc source');
  } else if (c.modality === 'measured') {
    if (envIds.length === 0) bad('measured claim needs an environment record');
  } else if (c.modality === 'dynamic') {
    const ok = srcIds.some((sid) => {
      const s = ledger.sources.find((x) => x.id === sid);
      return s && s.type === 'dynamic-data' && s.provenance !== 'secondary';
    });
    if (!ok) bad('dynamic claim needs a primary dynamic-data source');
  } else if (c.modality === 'derived') {
    if (!isNonEmpty(c.derivation)) bad('derived claim needs derivation text');
    if (srcIds.length === 0 && envIds.length === 0 && supportIds.length === 0) bad('derived claim needs sources, environments or support claims');
  }
  const referencedSources = uniq(srcIds);
  if (referencedSources.length > 0) {
    const nonSecondary = referencedSources
      .map((sid) => ledger.sources.find((x) => x.id === sid))
      .filter(Boolean)
      .some((s) => s.provenance !== 'secondary');
    if (!nonSecondary) bad('supported claim cannot rely only on secondary sources');
  }
  for (const sid of referencedSources) {
    const s = ledger.sources.find((x) => x.id === sid);
    if (s) sourceUsage.set(sid, (sourceUsage.get(sid) || new Set()).add(c.id));
  }
  for (const eid of envIds) if (!ledger.environments.some((x) => x.id === eid && x.ok === true)) {
    // Missing/non-ok entries are reported elsewhere; keep claim message specific.
    bad(`environment ${eid} is not a successful probe`);
  }
}

function validateLedger(project, ledger) {
  const errors = [];
  const summary = {
    claims: ledger.claims.length,
    sources: ledger.sources.length,
    environments: ledger.environments.length,
  };
  for (const [label, items] of [['claim', ledger.claims], ['source', ledger.sources], ['environment', ledger.environments]]) {
    const seen = new Set();
    for (const item of items) {
      if (seen.has(item.id)) errors.push(`${label} ${item.id}: duplicate id`);
      seen.add(item.id);
    }
  }
  const sourceUsage = new Map();
  for (const s of ledger.sources) validateSource(s, project, errors, false);
  for (const e of ledger.environments) verifyEnvironment(e, project, errors);
  for (const c of ledger.claims) validateClaim(c, ledger, project, errors, sourceUsage);
  // A binary artifact must have been inspected if it supports any supported claim. This is checked after source usage is known.
  for (const [sid, claims] of sourceUsage.entries()) {
    const s = ledger.sources.find((x) => x.id === sid);
    if (!s || TEXT_TYPES.has(s.artifact?.type)) continue;
    if (!s.artifactReview || s.artifactReview.artifactInspected !== true || s.artifactReview.sha256 !== s.artifact.sha256) {
      errors.push(`source ${sid}: binary/PDF/image artifact needs artifactReview bound to a supported claim (used by ${[...claims].join(', ')})`);
    }
  }
  const sourceErrors = errors.filter((e) => e.startsWith('source '));
  if (sourceErrors.length) {
    // Keep all specific source errors; remove any accidental duplicate wording only.
  }
  for (const c of ledger.claims) {
    if (c.status === 'supported') {
      try {
        claimDigest(ledger, c.id);
      } catch (e) {
        errors.push(`claim ${c.id}: ${e.message}`);
      }
    }
  }
  return {errors: uniq(errors), summary};
}

function citationFor(s) {
  if (isNonEmpty(s.citation)) return String(s.citation);
  const authors = isNonEmpty(s.author) ? `${s.author}` : isNonEmpty(s.publisher) ? `${s.publisher}` : '';
  if (s.type === 'paper') {
    const parts = [];
    if (authors) parts.push(authors.endsWith('.') ? authors : `${authors}.`);
    if (isNonEmpty(s.title)) parts.push(s.title);
    if (isNonEmpty(s.venue)) parts.push(s.venue);
    if (isNonEmpty(s.year)) parts.push(String(s.year));
    if (isNonEmpty(s.locator)) parts.push(s.locator);
    return parts.join(' ');
  }
  if (s.type === 'source-code') {
    const version = s.commit || s.version || '';
    return `${s.title}${version ? ` @ ${version}` : ''}${s.locator ? `, ${s.locator}` : ''}`;
  }
  if (s.type === 'standard') {
    return `${s.title}${s.edition || s.version ? ` (${s.edition || s.version})` : ''}${s.locator ? `, ${s.locator}` : ''}`;
  }
  if (s.type === 'official-doc') {
    return `${s.title}${s.version || s.edition ? ` (${s.version || s.edition})` : ''}${s.locator ? `, ${s.locator}` : ''}`;
  }
  if (s.type === 'dynamic-data') {
    return `${s.title}${s.queryMethod ? ` — ${s.queryMethod}` : ''}${s.queriedAt ? ` (${s.queriedAt})` : ''}${s.locator ? `, ${s.locator}` : ''}`;
  }
  return [s.title, s.locator].filter(Boolean).join(', ');
}

function envSummary(e) {
  return `${e.label}：${e.tool} ${e.version}；target=${e.target}；abi=${e.abi}；${e.os}/${e.arch}；network=${e.network}；dependencies=${e.dependencies}`;
}

function buildReferenceData(project, ledger) {
  const claimIds = new Set(ledger.claims.filter((c) => c.status === 'supported').map((c) => c.id));
  const usedClaims = ledger.claims.filter((c) => claimIds.has(c.id));
  const sourceIds = new Set();
  const envIds = new Set();
  for (const c of usedClaims) {
    for (const sid of asArray(c.sources)) sourceIds.add(sid);
    for (const eid of asArray(c.environments)) envIds.add(eid);
  }
  const usedBy = new Map();
  for (const c of usedClaims) {
    for (const sid of asArray(c.sources)) if (!usedBy.has(sid)) usedBy.set(sid, []);
    for (const sid of asArray(c.sources)) usedBy.get(sid).push(c.id);
  }
  const sources = ledger.sources
    .filter((s) => sourceIds.has(s.id))
    .map((s) => ({
      id: s.id,
      citation: citationFor(s),
      type: s.type,
      provenance: s.provenance,
      locator: s.locator,
      excerpt: s.excerpt,
      url: s.url,
      artifact: s.artifact,
      usedBy: uniq(usedBy.get(s.id) || []),
      core: usedClaims.some((c) => usedBy.get(s.id)?.includes(c.id) && c.core === true),
    }));
  const environments = ledger.environments
    .filter((e) => envIds.has(e.id))
    .map((e) => {
      const usedByEnv = usedClaims.filter((c) => asArray(c.environments).includes(e.id)).map((c) => c.id);
      return {
        id: e.id,
        label: e.label,
        tool: e.tool,
        version: e.version,
        target: e.target,
        abi: e.abi,
        os: e.os,
        arch: e.arch,
        network: e.network,
        dependencies: e.dependencies,
        summary: envSummary(e),
        usedBy: usedByEnv,
      };
    });
  return {
    generatedFrom: '.dsh/facts.json',
    sources,
    environments,
  };
}

function printJson(obj) {
  console.log(JSON.stringify(obj, null, 2));
}

function cmdInit(project, a) {
  const file = ledgerPath(project);
  if (fs.existsSync(file) && !a.force) fail(`ledger already exists: ${file}; use --force to reset`);
  const data = defaultLedger(a.task || '');
  saveLedger(project, data);
  console.log(`facts: initialized ${path.relative(project, file)}`);
}

function cmdProbe(project, a) {
  const spec = readSpec(a);
  if (!isNonEmpty(spec.id)) fail('probe spec.id is required');
  if (!isNonEmpty(spec.label)) fail('probe spec.label is required');
  if (!isNonEmpty(spec.tool)) fail('probe spec.tool is required');
  const commands = normalizeCommands(spec);
  const cwd = isNonEmpty(spec.cwd) ? path.resolve(project, spec.cwd) : project;
  const results = [];
  for (const c of commands) {
    const ccwd = c.cwd ? path.resolve(project, c.cwd) : cwd;
    const r = runShell(c.cmd, {cwd: ccwd, env: c.env, timeout: c.timeout || spec.timeout || 120000});
    results.push({
      label: c.label,
      cmd: c.cmd,
      exitCode: r.status === null ? -1 : r.status,
      stdout: clip(r.stdout),
      stderr: clip(r.stderr),
      stdoutSha256: sha256(r.stdout),
      stderrSha256: sha256(r.stderr),
      error: r.error,
    });
  }
  const resolved = resolveExecutable(spec, project, cwd);
  const version = isNonEmpty(spec.version)
    ? String(spec.version)
    : (results.find((r) => /version/i.test(r.label) || /--version\b/i.test(r.cmd))?.stdout || '').trim();
  const target = isNonEmpty(spec.target)
    ? String(spec.target)
    : (results.find((r) => /target|triple|arch/i.test(r.label) || /-dumpmachine\b/i.test(r.cmd))?.stdout || '').trim();
  const env = {
    id: spec.id,
    label: spec.label,
    tool: spec.tool,
    executable: resolved.executable,
    executableSha256: resolved.executableSha256,
    version,
    target,
    abi: isNonEmpty(spec.abi) ? String(spec.abi) : '',
    args: Array.isArray(spec.args) && spec.args.length ? spec.args.map(String) : commands.map((c) => c.cmd),
    os: isNonEmpty(spec.os) ? String(spec.os) : `${os.platform()} ${os.release()}`,
    arch: isNonEmpty(spec.arch) ? String(spec.arch) : os.arch(),
    host: isNonEmpty(spec.host) ? String(spec.host) : (process.platform === 'win32' ? 'windows' : process.platform),
    network: isNonEmpty(spec.network) ? String(spec.network) : null,
    dependencies: isNonEmpty(spec.dependencies) ? String(spec.dependencies) : null,
    shell: isNonEmpty(spec.shell) ? String(spec.shell) : null,
    cwd,
    recordedAt: nowIso(),
    commands: results,
    ok: results.every((r) => r.exitCode === 0),
  };
  if (isNonEmpty(spec.recheck)) env.recheck = String(spec.recheck);
  if (isNonEmpty(spec.note)) env.note = String(spec.note);
  const ledger = loadLedger(project, {create: true});
  upsert(ledger.environments, env, env.id);
  saveLedger(project, ledger);
  console.log(`facts: environment ${env.id} -> ${path.relative(project, ledgerPath(project))}`);
  if (!env.ok) fail(`environment probe ${env.id} has a non-zero command; ledger saved with ok=false`);
}

async function cmdSource(project, a) {
  const spec = readSpec(a);
  if (!isNonEmpty(spec.id)) fail('source spec.id is required');
  if (!isNonEmpty(spec.type)) fail('source spec.type is required');
  if (!isNonEmpty(spec.provenance)) fail('source spec.provenance is required (official/independent/user-provided/secondary)');
  if (!isNonEmpty(spec.title) || !isNonEmpty(spec.locator) || !isNonEmpty(spec.excerpt)) {
    fail('source spec needs title, locator and excerpt');
  }
  let artifactPath = '';
  if (typeof spec.artifact === 'string') artifactPath = spec.artifact;
  else if (spec.artifact && isNonEmpty(spec.artifact.path)) artifactPath = spec.artifact.path;
  if (isNonEmpty(spec.artifactPath)) artifactPath = spec.artifactPath;
  const destDir = path.join(project, '.dsh', 'evidence', spec.id);
  let download = null;
  if (!artifactPath) {
    if (!isNonEmpty(spec.url)) fail('source spec needs artifact path or url');
    const timeoutSeconds = a.timeout !== undefined ? Number(a.timeout) : Number(spec.downloadTimeoutSeconds ?? 90);
    const maxBytes = a['max-bytes'] !== undefined ? Number(a['max-bytes']) : Number(spec.downloadMaxBytes ?? 256 * 1024 * 1024);
    const retries = a.retries !== undefined ? Number(a.retries) : Number(spec.downloadRetries ?? 2);
    download = await downloadSource(spec.url, destDir, spec.id, {
      timeoutMs: Number.isFinite(timeoutSeconds) && timeoutSeconds > 0 ? timeoutSeconds * 1000 : 90_000,
      maxBytes: Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 256 * 1024 * 1024,
      retries: Number.isFinite(retries) && retries >= 0 ? retries : 2,
      expect: spec.artifactType === 'pdf' ? 'pdf' : (spec.artifactType === 'zip' ? 'zip' : 'auto'),
    });
    artifactPath = download.dest;
  }
  const abs = path.resolve(project, artifactPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) fail(`artifact not found: ${abs}`);
  fs.mkdirSync(destDir, {recursive: true});
  const dest = path.join(destDir, path.basename(abs));
  if (path.resolve(abs) !== path.resolve(dest)) fs.copyFileSync(abs, dest);
  const buf = fs.readFileSync(dest);
  const artifactType = isNonEmpty(spec.artifactType)
    ? String(spec.artifactType)
    : (spec.artifact && isNonEmpty(spec.artifact.type) ? String(spec.artifact.type) : (download ? artifactTypeFromContentType(download.contentType) : artifactTypeFromName(dest)));
  const s = baseSource({...spec, acquiredAt: spec.acquiredAt || download?.fetchedAt || nowIso()});
  s.artifact = {
    path: path.relative(project, dest).split(path.sep).join('/'),
    sha256: sha256(buf),
    type: artifactType,
    bytes: buf.length,
  };
  if (download) {
    s.url = download.finalUrl;
    s.acquisitionMethod = spec.acquisitionMethod || 'http-get';
    s.fetchedAt = download.fetchedAt;
    s.httpStatus = download.httpStatus;
    s.contentType = download.contentType;
  }
  if (!isNonEmpty(s.acquisitionMethod)) {
    s.acquisitionMethod = s.provenance === 'user-provided' ? 'user-provided' : 'copy';
  }
  if (isNonEmpty(spec.citation)) s.citation = String(spec.citation);
  if (spec.artifactReview) s.artifactReview = spec.artifactReview;
  const ledger = loadLedger(project, {create: true});
  upsert(ledger.sources, s, s.id);
  saveLedger(project, ledger);
  console.log(`facts: source ${s.id} -> ${s.artifact.path}`);
}

function cmdClaim(project, a) {
  const spec = readSpec(a);
  if (!isNonEmpty(spec.id)) fail('claim spec.id is required');
  if (!isNonEmpty(spec.statement)) fail('claim spec.statement is required');
  const ledger = loadLedger(project, {create: true});
  upsert(ledger.claims, spec, spec.id);
  saveLedger(project, ledger);
  console.log(`facts: claim ${spec.id} -> ${path.relative(project, ledgerPath(project))}`);
}

function cmdDigest(project, a) {
  const ledger = loadLedger(project);
  if (a.claim) {
    printJson({claim: a.claim, contentDigest: claimDigest(ledger, String(a.claim))});
    return;
  }
  const claims = Object.fromEntries(ledger.claims.map((c) => [c.id, claimDigest(ledger, c.id)]));
  printJson({claims});
}

function cmdCheck(project, a) {
  const ledger = loadLedger(project);
  const report = validateLedger(project, ledger);
  const reportOut = {ok: report.errors.length === 0, errors: report.errors, summary: report.summary};
  if (a.json) console.log(JSON.stringify(reportOut, null, 2));
  else {
    for (const e of report.errors) console.error(`facts: ${e}`);
    console.log(`facts: ${report.errors.length ? 'FAIL' : 'OK'} (claims ${report.summary.claims}, sources ${report.summary.sources}, environments ${report.summary.environments})`);
  }
  if (report.errors.length) process.exitCode = 1;
}

function cmdCite(project, a) {
  const ledger = loadLedger(project);
  const format = String(a.format || 'md').toLowerCase();
  if (!['md', 'json'].includes(format)) fail('--format must be md or json');
  const data = buildReferenceData(project, ledger);
  let out = '';
  if (format === 'json') out = JSON.stringify(data, null, 2) + '\n';
  else {
    const lines = ['# 引用资料', ''];
    lines.push(`> 由 \`.dsh/facts.json\` 生成（supported claims）。`, '');
    if (data.sources.length) {
      lines.push('## 来源', '');
      data.sources.forEach((s, i) => {
        lines.push(`${i + 1}. ${s.citation}`);
        lines.push(`   - id：${s.id}；类型：${s.type}；来源身份：${s.provenance}；定位：${s.locator}`);
        if (s.url) lines.push(`   - URL：${s.url}`);
        lines.push(`   - 用于：${s.usedBy.join(', ') || '(未标记)'}`);
      });
      lines.push('');
    }
    if (data.environments.length) {
      lines.push('## 实测环境', '');
      for (const e of data.environments) lines.push(`- ${e.summary}`);
      lines.push('');
    }
    if (!data.sources.length && !data.environments.length) lines.push('（无已支持的来源/环境）', '');
    out = lines.join('\n');
  }
  if (a.out) {
    const dest = path.resolve(project, a.out);
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.writeFileSync(dest, out, 'utf8');
    console.log(`facts: citations -> ${path.relative(project, dest)}`);
  } else {
    process.stdout.write(out);
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const a = parseArgs(rest);
  const project = resolveProject(a);
  switch (command) {
    case 'init':
      cmdInit(project, a);
      break;
    case 'probe':
      cmdProbe(project, a);
      break;
    case 'source':
      await cmdSource(project, a);
      break;
    case 'claim':
      cmdClaim(project, a);
      break;
    case 'check':
      cmdCheck(project, a);
      break;
    case 'cite':
      cmdCite(project, a);
      break;
    case 'digest':
      cmdDigest(project, a);
      break;
    case 'help':
    case '--help':
    case undefined:
      console.log(`Usage: facts.mjs <init|probe|source|claim|check|cite|digest> --project <dir> [options]
  init   [--force]
  probe  --spec <spec.json>
  source --spec <spec.json> [--timeout <seconds>] [--max-bytes <n>] [--retries <n>]
  claim  --spec <spec.json>
  check  [--json]
  cite   [--format md|json] [--out <file>]
  digest [--claim <id>]`);
      break;
    default:
      fail(`unknown command "${command}"`);
  }
}

main().catch((e) => {
  console.error(`facts: ${e.message}`);
  process.exitCode = 1;
});
