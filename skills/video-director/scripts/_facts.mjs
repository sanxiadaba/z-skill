// Helpers around the shared work facts ledger and the video-owned extension.
// video-director reads .dsh/facts.json only; video-facts.mjs owns the video
// extension (.dsh/video-facts.json) and does the video-side mechanical checks.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
export const skillDir = path.dirname(scriptsDir);
export const workFactsScript = path.resolve(skillDir, '..', 'work', 'scripts', 'facts.mjs');
export const videoFactsScript = path.join(scriptsDir, 'video-facts.mjs');

export const ledgerFile = (project) => path.join(project, '.dsh', 'facts.json');
export const hasLedger = (project) => fs.existsSync(ledgerFile(project));
export const videoFactsFile = (project) => path.join(project, '.dsh', 'video-facts.json');
export const hasVideoFacts = (project) => fs.existsSync(videoFactsFile(project));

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

function runCli(script, project, args, {inherit = false} = {}) {
  if (!fs.existsSync(script)) {
    throw new Error(`tool not found: ${script}`);
  }
  const r = spawnSync(process.execPath, [script, ...args, '--project', project], {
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

export function runVideoFacts(project, args, opts = {}) {
  return runCli(videoFactsScript, project, args, opts);
}

/** Run the video facts check (which itself calls work facts check) or the plain work check. */
export function factsCheck(project, {video = false} = {}) {
  let r;
  try {
    r = video
      ? runVideoFacts(project, ['check', '--json'])
      : runFacts(project, ['check', '--json']);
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

/** Video-scoped citation data (video-facts cite), then public filtering (external authoritative sources only). */
export function citationData(project) {
  const r = runVideoFacts(project, ['cite', '--format', 'json']);
  if (r.status !== 0) {
    const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
    throw new Error(raw || `video-facts cite failed with exit ${r.status}`);
  }
  let data;
  try {
    data = JSON.parse(r.stdout);
  } catch (e) {
    throw new Error(`cannot parse facts cite JSON: ${e.message}`);
  }
  const ledger = readLedger(project);
  const enriched = enrichCitations(project, data);
  const filtered = filterPublicCitations(enriched, ledger);
  return {data: filtered, text: JSON.stringify(filtered, null, 2) + '\n'};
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
 * Public references then filter to external authoritative sources (see
 * filterPublicCitations); local evidence stays only in the ledger.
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

/** External http(s) URL, excluding loopback/private hosts and localhost. */
export function isExternalHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  let u;
  try {
    u = new URL(value.trim());
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host === '::1' || host === '[::1]') return false;
  if (/^127\./.test(host) || /^0\./.test(host)) return false;
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
  return true;
}

const normalizeUrl = (url) => {
  try {
    const u = new URL(String(url).trim());
    u.hash = '';
    return u.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return null;
  }
};

/**
 * Public references are for viewers: external authoritative sources only.
 * Local lab evidence, local headers/artifacts, local environments and
 * user-provided private material stay in the facts ledger, never here.
 * A URL is not mandatory: standards/books/papers can be cited without one.
 */
export function isPublicCitation(source) {
  if (!source || typeof source !== 'object') return false;
  const type = String(source.type || '');
  const prov = String(source.provenance || '');
  if (prov === 'user-provided') return false;
  const hasUrl = typeof source.url === 'string' && source.url.trim() !== '';
  // If a URL is given it must be external; localhost/private/local-file URLs
  // never count as a public authoritative source (URL is optional for docs/standards/papers).
  if (hasUrl && !isExternalHttpUrl(source.url)) return false;
  const external = isExternalHttpUrl(source.url);
  if (type === 'official-doc' || type === 'paper') return prov === 'official' || prov === 'independent';
  if (type === 'standard') {
    return (prov === 'official' || prov === 'independent') && ['formal', 'superseded'].includes(String(source.publicationStatus || ''));
  }
  if (type === 'source-code' || type === 'dynamic-data') {
    return (prov === 'official' || prov === 'independent') && external;
  }
  if (type === 'other') return external;
  return false;
}

/** Filter facts cite data to external authoritative sources; keep original ledger untouched. */
export function filterPublicCitations(data, ledger) {
  const byId = new Map((ledger?.sources || []).map((s) => [s.id, s]));
  const kept = [];
  const byUrl = new Map();
  for (const item of data?.sources || []) {
    const full = byId.get(item.id) || {};
    const merged = {...full, ...item};
    if (!isPublicCitation(merged)) continue;
    const key = normalizeUrl(merged.url);
    if (key && byUrl.has(key)) {
      const prev = byUrl.get(key);
      const used = new Set([...(prev.usedBy || []), ...(item.usedBy || [])]);
      prev.usedBy = [...used];
      continue;
    }
    const out = {...item};
    if (key) byUrl.set(key, out);
    kept.push(out);
  }
  return {...data, sources: kept, environments: []};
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
