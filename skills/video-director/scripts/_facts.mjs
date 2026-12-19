// Helpers for the shared facts ledger maintained by ../work/scripts/facts.mjs.
// video-director never keeps its own copy of the evidence model: the ledger is
// the single source and the CLI in work does the mechanical validation.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
export const skillDir = path.dirname(scriptsDir);
export const workFactsScript = path.resolve(skillDir, '..', 'work', 'scripts', 'facts.mjs');

export const ledgerFile = (project) => path.join(project, '.dsh', 'facts.json');
export const hasLedger = (project) => fs.existsSync(ledgerFile(project));

export const readLedger = (project) => JSON.parse(fs.readFileSync(ledgerFile(project), 'utf8'));

export function runFacts(project, args, {inherit = false} = {}) {
  if (!fs.existsSync(workFactsScript)) {
    throw new Error(`work facts tool not found: ${workFactsScript} (video-director expects the sibling skills/work skill)`);
  }
  const r = spawnSync(process.execPath, [workFactsScript, ...args, '--project', project], {
    cwd: project,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    maxBuffer: 128 * 1024 * 1024,
  });
  return {
    status: r.status ?? 1,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    error: r.error ? r.error.message : null,
  };
}

/** Run `facts check --json` and turn its result into check.mjs error lines. */
export function factsCheck(project, {video = false} = {}) {
  let r;
  try {
    r = runFacts(project, [...(video ? ['check', '--video'] : ['check']), '--json']);
  } catch (e) {
    return {ok: false, errors: [e.message], summary: null};
  }
  if (r.status === 0) {
    let summary = null;
    try {
      summary = JSON.parse(r.stdout).summary ?? null;
    } catch {
      // A successful check without JSON still means the ledger passed.
    }
    return {ok: true, errors: [], summary};
  }
  let errors = [];
  try {
    const parsed = JSON.parse(r.stdout);
    if (Array.isArray(parsed.errors)) errors = parsed.errors.map(String);
  } catch {
    // Fall through to raw diagnostics (e.g. the ledger is missing or unreadable).
  }
  if (!errors.length) {
    const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
    errors = raw
      ? raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      : [`facts check failed with exit ${r.status}${r.error ? `: ${r.error}` : ''}`];
  }
  return {ok: false, errors, summary: null};
}

/** `facts cite --video --format json` (stdout is the canonical citation JSON). */
export function citationData(project) {
  const r = runFacts(project, ['cite', '--video', '--format', 'json']);
  if (r.status !== 0) {
    const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
    throw new Error(raw || `facts cite --video failed with exit ${r.status}`);
  }
  let data;
  try {
    data = JSON.parse(r.stdout);
  } catch (e) {
    throw new Error(`cannot parse facts cite JSON: ${e.message}`);
  }
  return {data, text: r.stdout};
}

const SOURCE_VIEW_FIELDS = [
  'publicationStatus',
  'license',
  'edition',
  'version',
  'commit',
  'publisher',
  'author',
  'year',
  'venue',
  'note',
];

/**
 * facts cite keeps the stable citation fields. Displaying edition status and
 * license needs a few more ledger fields, so join them back by source id.
 * references.json itself stays exactly what `facts cite` emitted.
 */
export function enrichCitations(project, data) {
  const ledger = readLedger(project);
  const byId = new Map((ledger.sources || []).map((s) => [s.id, s]));
  return {
    ...data,
    sources: (data.sources || []).map((s) => {
      const full = byId.get(s.id) || {};
      const out = {...s};
      for (const key of SOURCE_VIEW_FIELDS) if (full[key] !== undefined) out[key] = full[key];
      return out;
    }),
  };
}

export const TYPE_LABELS = {
  standard: '标准',
  'source-code': '源码',
  'official-doc': '官方文档',
  paper: '论文',
  'dynamic-data': '动态数据',
  other: '其他',
};

export const PROVENANCE_LABELS = {
  official: '官方',
  independent: '独立取得',
  'user-provided': '用户提供',
  secondary: '二手',
};

export const PUBLICATION_LABELS = {
  formal: '正式版',
  draft: '草案',
  superseded: '历史版本',
  unknown: '版本状态未知',
};

export const label = (map, value, fallback = '') => map[String(value || '')] || String(value || fallback);
