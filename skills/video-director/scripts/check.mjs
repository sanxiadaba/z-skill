#!/usr/bin/env node
// Static preflight for a video-director project.
//   node scripts/check.mjs --project <dir> [--no-tsc] [--strict]
// Core checks: narration structure, timeline/vo freshness, subtitle width,
// cue ids/words in source, audio-plan word bindings/files, publish config.
// --strict additionally checks delivery files and metadata consistency.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs, readJson, resolveProject, voiceKey} from './_util.mjs';
import {wordMatches} from './_words.mjs';
import {verifyFreshness} from './_guard.mjs';
import {parseSrt, srtTimeMs, timelineCues} from './_srt.mjs';
import {citationData, factsCheck, hasLedger, hasVideoFacts} from './_facts.mjs';
import {buildLayout} from './_refs.mjs';
import {checkSpeech} from './_speech.mjs';
import {storyboardCheck} from './_shotcraft.mjs';
import {scanStaticHints} from './_static-hints.mjs';

const a = parseArgs();
const project = resolveProject(a);
const strict = !!a.strict;
const errors = [];
const warnings = [];
const err = (m) => errors.push(m);
const warn = (m) => warnings.push(m);
const exists = (p) => fs.existsSync(p);
const readJsonSafe = (rel) => {
  try {
    return readJson(path.join(project, rel));
  } catch (e) {
    err(`${rel}: ${e.message}`);
    return undefined;
  }
};

if (!exists(path.join(project, 'project.json'))) {
  console.error(`check: project.json not found in ${project}`);
  process.exit(1);
}
const pj = readJsonSafe('project.json') || {};
const fps = Number(pj.fps || 30);
const narration = readJsonSafe('src/data/narration.json');
const timeline = readJsonSafe('src/data/timeline.json');
const voPath = path.join(project, 'src/data/vo.json');
const vo = exists(voPath) ? readJsonSafe('src/data/vo.json') : undefined;
const scriptDir = path.dirname(fileURLToPath(import.meta.url));

// ---- shared facts ledger ---------------------------------------------------
// A project may start without ledgers; once they exist they must stay valid.
// Final delivery (--strict) requires both the work ledger and the video extension.
const ledgerPresent = hasLedger(project);
const videoFactsPresent = hasVideoFacts(project);
if (ledgerPresent && videoFactsPresent) {
  const report = factsCheck(project, {video: strict});
  for (const message of report.errors) err(`facts: ${message}`);
} else if (strict) {
  err('facts: --strict requires .dsh/facts.json and .dsh/video-facts.json (run new.mjs, then facts init / video-facts init and fill claims/sources/environments/coverage/review)');
}

const pyRound = (x) => {
  const f = Math.floor(x);
  // Python's round() is half-to-even on the exact binary value. Do not use a
  // tolerance: 6625.499999999999 is below .5 and must round down to 6625.
  if (x - f === 0.5) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
};
const voiceCfg = pj.voice || {};

const subtitleSize = Number(pj.subtitle?.fontSize ?? 46);
const subtitleMaxWidth = Number(pj.subtitle?.maxWidth ?? 1760) || 1760;
// Subtitle display text drops trailing full-width periods (。), keeping
// question/exclamation marks and ASCII code tokens. Must match timeline.py.
const TRAILING_PERIOD_RE = /。+[”’」』）】》〉]*$/u;
const subtitleFit = (text) => {
  const chars = [...text];
  const em = chars.reduce((s, ch) => s + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.55), 0);
  return Math.min(1, subtitleMaxWidth / (em * subtitleSize + chars.length * 1.5));
};

// ---- narration -------------------------------------------------------------
if (!Array.isArray(narration) || !narration.length) {
  err('src/data/narration.json must be a non-empty array');
}
const narrLines = Array.isArray(narration) ? narration : [];
const ids = new Set();
for (const [i, ln] of narrLines.entries()) {
  const id = ln?.id || `#${i}`;
  if (!ln || typeof ln !== 'object') {
    err(`narration[${i}]: not an object`);
    continue;
  }
  if (typeof ln.id !== 'string' || !ln.id) err(`narration[${i}]: missing id`);
  else if (ids.has(ln.id)) err(`narration: duplicate id "${ln.id}"`);
  else ids.add(ln.id);
  if (typeof ln.text !== 'string' || !ln.text.trim()) err(`${id}: missing text`);
  if (typeof ln.read !== 'string' || !ln.read.trim()) err(`${id}: missing read`);
  const gap = Number(ln.gap ?? 0.4);
  if (!Number.isFinite(gap) || gap < 0) err(`${id}: gap must be a non-negative number`);
  const tp = String(ln.text ?? '').split('|');
  const rp = String(ln.read ?? '').split('|');
  if (tp.length !== rp.length) err(`${id}: '|' count differs between text (${tp.length}) and read (${rp.length})`);
  for (const part of tp) {
    if (!part.trim()) err(`${id}: empty subtitle segment`);
    const fit = subtitleFit(part);
    if (fit < 0.7) err(`${id}: subtitle too long (auto-fit ${(subtitleSize * fit).toFixed(0)}px); split it with '|': ${part.slice(0, 28)}...`);
    else if (fit < 0.86) warn(`${id}: long subtitle (auto-fit ${(subtitleSize * fit).toFixed(0)}px); consider splitting: ${part.slice(0, 28)}...`);
  }
}
const speechReport = narrLines.length ? checkSpeech(narrLines) : {errors: [], warnings: [], warningItems: []};
for (const m of speechReport.errors) err(m);
for (const m of speechReport.warnings) warn(m);

// ---- pronunciation warning decisions --------------------------------------
// Warnings are not ignorable by default: every pronunciation (polyphone)
// warning must be locked or justified in src/data/speech-decisions.json.
const speechDecisionsPath = path.join(project, 'src/data/speech-decisions.json');
let speechDecisions = {};
if (exists(speechDecisionsPath)) {
  try {
    const raw = readJson(speechDecisionsPath);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      err('src/data/speech-decisions.json must be an object keyed by cue id');
    } else speechDecisions = raw;
  } catch (e) {
    err(`src/data/speech-decisions.json: ${e.message}`);
  }
}
const usedSpeechDecisions = new Set();
const seenPronWarnings = new Set();
for (const w of speechReport.warningItems ?? []) {
  if (w.kind !== 'polyphone') continue;
  const key = `${w.id}\u0000${w.word}`;
  if (seenPronWarnings.has(key)) continue;
  seenPronWarnings.add(key);
  const rec = speechDecisions?.[w.id]?.[w.word];
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    err(`speech-decisions: ${w.id} 多音字 warning「${w.word}」未处理 — add {"${w.id}": {"${w.word}": {"status": "locked|justified", "reason": "..."}}} to src/data/speech-decisions.json (warnings are not ignorable by default)`);
    continue;
  }
  usedSpeechDecisions.add(key);
  const status = String(rec.status ?? '').trim();
  if (status !== 'locked' && status !== 'justified') {
    err(`speech-decisions: ${w.id}/${w.word} status must be locked or justified (got ${JSON.stringify(rec.status)})`);
  }
  if (!String(rec.reason ?? '').trim()) {
    err(`speech-decisions: ${w.id}/${w.word} needs a non-empty reason`);
  }
}
for (const [id, words] of Object.entries(speechDecisions)) {
  if (!words || typeof words !== 'object' || Array.isArray(words)) {
    warn(`speech-decisions: ${id} must map warning words to {status, reason}`);
    continue;
  }
  for (const word of Object.keys(words)) {
    if (!usedSpeechDecisions.has(`${id}\u0000${word}`)) {
      warn(`speech-decisions: ${id}/${word} does not match any current pronunciation warning (stale?)`);
    }
  }
}

// ---- source files -----------------------------------------------------------
const srcDir = path.join(project, 'src');
const sourceFiles = [];
const walkSrc = (d) => {
  for (const name of fs.readdirSync(d)) {
    const p = path.join(d, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walkSrc(p);
    else if (/\.(ts|tsx)$/.test(name)) sourceFiles.push(p);
  }
};
if (exists(srcDir)) walkSrc(srcDir);
const sourceTexts = sourceFiles.map((file) => ({
  file,
  rel: path.relative(project, file),
  text: fs.readFileSync(file, 'utf8'),
}));

// Strip comments and string/template literals while preserving length, so
// indices still line up with the raw source. Only real code remains: a call
// inside a comment or a string is not a call.
const stripCommentsAndStrings = (source) => {
  const s = String(source ?? '');
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (ch === '/' && next === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (ch === "'") { state = 'single'; out += ' '; i++; continue; }
      if (ch === '"') { state = 'double'; out += ' '; i++; continue; }
      if (ch === '`') { state = 'template'; out += ' '; i++; continue; }
      out += ch;
      i++;
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; out += '\n'; } else out += ' ';
      i++;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; out += '  '; i += 2; } else { out += ch === '\n' ? '\n' : ' '; i++; }
      continue;
    }
    if (state === 'single' || state === 'double') {
      const q = state === 'single' ? "'" : '"';
      if (ch === '\\') { out += '  '; i += 2; continue; }
      if (ch === q) { state = 'code'; out += ' '; i++; continue; }
      out += ch === '\n' ? '\n' : ' ';
      i++;
      continue;
    }
    // Template literal: strip everything (interpolations are not used for the
    // calls this check looks for; a comment/string must not satisfy them).
    if (ch === '\\') { out += '  '; i += 2; continue; }
    if (ch === '`') { state = 'code'; out += ' '; i++; continue; }
    out += ch === '\n' ? '\n' : ' ';
    i++;
  }
  return out;
};
const strippedTexts = sourceTexts.map((s) => ({...s, stripped: stripCommentsAndStrings(s.text)}));
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- 960×540 static hints (warnings only) ----------------------------------
// Pixel-level cropping / per-element font size / real readability is
// UNVERIFIABLE by static analysis: verify it on 960×540 thumbnails and in the
// independent visual review. The scan below only flags source-visible defaults
// (line numbers, small text/subtitle constants, hard-coded gray text) with
// empirical, adjustable thresholds — never an aesthetic hard rule.
const staticHints = scanStaticHints({sources: sourceTexts, subtitleSize: pj.subtitle?.fontSize});
for (const m of staticHints.warnings) warn(m);

// ---- char-level explanation (semantic timeline) ---------------------------
// narration declares the cues that explain code characters with codeChars;
// they must carry explainChars:true + a semantic char_timeline. A uniform
// per-character typewriter timeline is rejected: timing must come from the
// narration/word structure, not a fixed step.
const charCues = [];
const isInt = Number.isInteger;
for (const [i, ln] of narrLines.entries()) {
  if (!ln || typeof ln !== 'object') continue;
  const id = ln.id || `#${i}`;
  const hasCodeChars = typeof ln.codeChars === 'string' && ln.codeChars.length > 0;
  const explain = ln.explainChars === true;
  if (ln.explainChars !== undefined && typeof ln.explainChars !== 'boolean') err(`${id}: explainChars must be true or false`);
  if (ln.codeChars !== undefined && typeof ln.codeChars !== 'string') err(`${id}: codeChars must be a string of the exact characters/keyword being explained`);
  if (ln.codeChars === '') err(`${id}: codeChars must not be empty`);
  if (hasCodeChars && !explain) err(`${id}: explains code characters (codeChars="${ln.codeChars}") but explainChars is not true — set explainChars: true and add char_timeline`);
  if (explain && !hasCodeChars) err(`${id}: explainChars: true requires codeChars (the exact characters/keyword being explained)`);
  const hasCt = ln.char_timeline !== undefined;
  if (!explain && hasCt) err(`${id}: char_timeline is present but explainChars is not true`);
  if (explain || hasCt) {
    const ct = ln.char_timeline;
    if (!Array.isArray(ct) || !ct.length) {
      err(`${id}: char_timeline must be a non-empty array of {ch,start,end,highlight} (frames relative to the cue start)`);
    } else {
      let joined = '';
      let prevEnd = 0;
      let valid = true;
      const starts = [];
      for (const [ci, c] of ct.entries()) {
        if (!c || typeof c !== 'object' || Array.isArray(c)) { err(`${id}: char_timeline[${ci}] must be an object`); valid = false; continue; }
        if (typeof c.ch !== 'string' || !c.ch) { err(`${id}: char_timeline[${ci}].ch must be a non-empty string`); valid = false; continue; }
        joined += c.ch;
        if (!isInt(c.start) || !isInt(c.end) || c.start < 0 || c.end <= c.start) { err(`${id}: char_timeline[${ci}] needs integer frames start >= 0 and end > start`); valid = false; continue; }
        if (c.start < prevEnd) { err(`${id}: char_timeline[${ci}] overlaps or is out of order (start ${c.start} < previous end ${prevEnd})`); valid = false; }
        if (typeof c.highlight !== 'boolean') { err(`${id}: char_timeline[${ci}].highlight must be true or false`); valid = false; }
        prevEnd = c.end;
        starts.push(c.start);
      }
      if (valid) {
        if (joined !== ln.codeChars) err(`${id}: char_timeline characters ${JSON.stringify(joined)} do not match codeChars ${JSON.stringify(ln.codeChars)}`);
        if (!ct.some((c) => c && c.highlight === true)) err(`${id}: char_timeline needs at least one highlight:true character (the character being explained at that moment)`);
        if (ct.length >= 3) {
          // Reject near-uniform typing too, not just perfectly equal steps:
          // if every character start gap differs by at most 1 frame, the
          // timeline is mechanical (a fixed per-character cadence with jitter).
          const gaps = [];
          for (let k = 1; k < starts.length; k++) gaps.push(starts[k] - starts[k - 1]);
          const spread = Math.max(...gaps) - Math.min(...gaps);
          if (spread <= 1) err(`${id}: char_timeline is a uniform typewriter (mechanical typing: character start gaps differ by at most 1 frame, ${JSON.stringify(gaps)}) — timings must be semantic (from narration/word structure), not a fixed per-character typing animation`);
        } else if (ct.length === 2) {
          // Two characters only give one gap, so variance cannot judge whether
          // the spacing is semantic. Require a data-layer derivation note.
          const source = ln.char_timeline_source ?? ln.charTimelineSource;
          if (typeof source !== 'string' || !source.trim()) {
            warn(`${id}: char_timeline has only 2 characters — uniform spacing cannot be judged by variance; whether the timing derives from narration words is UNVERIFIABLE (record char_timeline_source or explain 3+ characters)`);
          }
        }
      }
    }
  }
  if (explain) charCues.push(id);
}
// Guard against "never declare it": if the narration itself promises a
// character-by-character explanation, at least one cue must declare one.
if (!charCues.length && narrLines.some((ln) => ln && typeof ln === 'object' && /逐字符|逐个字符/.test(String(ln.text ?? '')))) {
  err('char_timeline: narration mentions 逐字符/逐个字符 explanation but no cue declares explainChars:true (+codeChars+char_timeline) — a promised character-by-character explanation must be declared and rendered, not only narrated');
}

// ---- code highlighting (shiki rendered, or recorded self-written) ----------
const pkgPath = path.join(project, 'package.json');
let pkgJson = {};
if (exists(pkgPath)) {
  try {
    pkgJson = readJson(pkgPath);
  } catch (e) {
    err(`package.json: ${e.message}`);
  }
}
const SHIKI_VERSION = '4.7.0';
const declaredShiki = pkgJson?.dependencies?.shiki ?? pkgJson?.devDependencies?.shiki;
const shikiCallRe = /\b(codeToTokens|codeToTokensBase|codeToTokensWithThemes)\s*\(/g;
const shikiCallTest = /\b(?:codeToTokens|codeToTokensBase|codeToTokensWithThemes)\s*\(/;
const shikiImportRe = /(?:from\s*|require\(\s*|import\s*\(\s*)['"]shiki(?:\/[^'"]*)?['"]/;
const typeOnlyShikiRe = /\bimport\s+type\b[^;]*['"]shiki(?:\/[^'"]*)?['"]/;
const isTypeOnlyShikiImport = (text) => {
  if (!typeOnlyShikiRe.test(text)) return false;
  const withoutTypeImports = text.replace(/\bimport\s+type\b[^;]*;?/g, '');
  return !shikiImportRe.test(withoutTypeImports);
};
const varRenderedInJsx = (stripped, name) => {
  const esc = escapeRe(name);
  const occ = stripped.match(new RegExp(`\\b${esc}\\b`, 'g'));
  if (!occ || occ.length < 2) return false;
  const re = new RegExp(`(?:\\{\\s*${esc}\\s*[.}\\[=])|(?:\\b${esc}\\s*\\.\\s*(?:[A-Za-z_$][\\w$]*\\s*\\.\\s*)*map\\s*\\()`);
  return re.test(stripped);
};
const shikiImportFiles = [];
const shikiCallsInSrc = [];
const shikiRenderFiles = [];
const shikiDeadCandidates = [];
for (const {rel, text, stripped} of strippedTexts) {
  const imported = shikiImportRe.test(text) && !isTypeOnlyShikiImport(text);
  const calls = [...stripped.matchAll(shikiCallRe)];
  if (imported) shikiImportFiles.push(rel);
  if (!calls.length && !imported) continue;
  if (calls.length) shikiCallsInSrc.push(rel);
  const vars = [];
  for (const m of stripped.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*(?:await\s+)?codeToTokens(?:Base|WithThemes)?\s*\(/g)) vars.push(m[1]);
  const direct = /\{\s*(?:await\s+)?codeToTokens(?:Base|WithThemes)?\s*\(/.test(stripped);
  const rendered = direct || vars.some((v) => varRenderedInJsx(stripped, v));
  const generatorLike = calls.length > 0 && /writeFile(?:Sync)?\s*\(/.test(stripped);
  if (rendered) shikiRenderFiles.push(rel);
  else shikiDeadCandidates.push({rel, generator: generatorLike});
}
const hasTokenShape = (value, depth = 0) => {
  if (depth > 8 || value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.some((v) => hasTokenShape(v, depth + 1));
  if (typeof value === 'object') {
    if (typeof value.content === 'string' && (typeof value.color === 'string' || typeof value.offset === 'number')) return true;
    return Object.values(value).some((v) => hasTokenShape(v, depth + 1));
  }
  return false;
};
const dataDir = path.join(project, 'src/data');
const tokenJsonNames = [];
if (exists(dataDir)) {
  for (const name of fs.readdirSync(dataDir)) {
    if (!/\.json$/i.test(name) || !/highlight|token/i.test(name)) continue;
    try {
      const data = readJson(path.join(dataDir, name));
      if (hasTokenShape(data)) tokenJsonNames.push(name);
    } catch { /* not a token JSON */ }
  }
}
const staticRendered = [];
for (const name of tokenJsonNames) {
  const esc = escapeRe(name);
  const importRe = new RegExp(`import\\s+([A-Za-z_$][\\w$]*)\\s+from\\s*['"][^'"]*${esc}['"]`);
  for (const {text, stripped} of strippedTexts) {
    const m = text.match(importRe);
    if (!m) continue;
    if (varRenderedInJsx(stripped, m[1])) { staticRendered.push(name); break; }
  }
}
let generatorEvidence = false;
if (staticRendered.length) {
  const projectFiles = [];
  const walkProject = (d) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      if (/(^|[\\/])(node_modules|out|\.cache|\.git|dist|build)([\\/]|$)/.test(path.relative(project, p))) continue;
      const st = fs.statSync(p);
      if (st.isDirectory()) walkProject(p);
      else if (/\.(mjs|cjs|js|ts|tsx)$/.test(name)) projectFiles.push(p);
    }
  };
  try { walkProject(project); } catch { /* ignore unreadable dirs */ }
  for (const f of projectFiles) {
    const t = fs.readFileSync(f, 'utf8');
    const stripped = stripCommentsAndStrings(t);
    if (shikiCallTest.test(stripped) && staticRendered.some((name) => t.includes(name))) {
      generatorEvidence = true;
      break;
    }
  }
}
const shikiRendered = shikiRenderFiles.length > 0 || (staticRendered.length > 0 && generatorEvidence);
const deadShiki = shikiDeadCandidates.filter(({rel, generator}) => {
  if (!shikiRendered) return true;
  if (!generator) return true;
  const t = sourceTexts.find((s) => s.rel === rel)?.text ?? '';
  return !staticRendered.some((name) => t.includes(name));
});
for (const {rel} of deadShiki) {
  err(`${rel}: shiki is imported/called but its token output is never rendered in the scene (dead import) — render codeToTokens() output in JSX (or generate a token JSON that the scene imports and renders)`);
}
if (staticRendered.length && !generatorEvidence) {
  warn(`highlight: token JSON (${staticRendered.join(', ')}) is rendered, but no project script calling codeToTokens() that references it was found — cannot verify shiki produced it`);
}
const shikiUsed = shikiImportFiles.length > 0 || shikiCallsInSrc.length > 0 || generatorEvidence;
if (shikiUsed) {
  if (!declaredShiki) err(`shiki is used but package.json has no "shiki" dependency (pin ${SHIKI_VERSION})`);
  else if (String(declaredShiki) !== SHIKI_VERSION) err(`shiki must be pinned to ${SHIKI_VERSION} (verified in toolbox.md); package.json has ${JSON.stringify(declaredShiki)}`);
}

// ---- highlight decisions (self-written highlighting / per-shot deviation) --
const shotByCue = new Map();
if (exists(path.join(project, 'lab/storyboard.json'))) {
  try {
    const sb = readJson(path.join(project, 'lab/storyboard.json'));
    for (const shot of Array.isArray(sb?.shots) ? sb.shots : []) {
      for (const cue of Array.isArray(shot?.cues) ? shot.cues : []) if (!shotByCue.has(cue)) shotByCue.set(cue, shot.id);
    }
  } catch { /* storyboard is advisory; its own check reports parse errors */ }
}
const highlightDecisionsPath = path.join(project, 'src/data/highlight-decisions.json');
let highlightDecisions = {};
if (exists(highlightDecisionsPath)) {
  try {
    const raw = readJson(highlightDecisionsPath);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) err('src/data/highlight-decisions.json must be an object keyed by cue id or shot id');
    else highlightDecisions = raw;
  } catch (e) {
    err(`src/data/highlight-decisions.json: ${e.message}`);
  }
}
const knownDecisionKeys = new Set([...ids, ...shotByCue.values()]);
for (const [key, d] of Object.entries(highlightDecisions)) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) { err(`highlight-decisions[${key}]: must be an object {library, reason, tokenBoundary}`); continue; }
  if (d.library !== 'shiki' && d.library !== 'self') err(`highlight-decisions[${key}]: library must be "shiki" or "self" (got ${JSON.stringify(d.library)})`);
  if (!String(d.reason ?? '').trim()) err(`highlight-decisions[${key}]: reason is required (one sentence: why this choice)`);
  if (d.library === 'self' && !String(d.tokenBoundary ?? '').trim()) err(`highlight-decisions[${key}]: self-written highlighting requires tokenBoundary (how tokens/characters are split and colored)`);
  if (!knownDecisionKeys.has(key)) warn(`highlight-decisions[${key}]: key is neither a narration cue id nor a storyboard shot id`);
  if (d.library === 'shiki' && !shikiRendered) err(`highlight-decisions[${key}]: declares shiki but no rendered shiki token output was found (dead/absent import)`);
}
for (const ln of narrLines) {
  if (!ln || ln.explainChars !== true) continue;
  const shotId = shotByCue.get(ln.id);
  const d = highlightDecisions[ln.id] ?? (shotId ? highlightDecisions[shotId] : undefined);
  if (shikiRendered) continue;
  if (d && d.library === 'self' && String(d.reason ?? '').trim() && String(d.tokenBoundary ?? '').trim()) continue;
  if (d && d.library === 'shiki') continue; // already reported as an error above
  warn(`${ln.id}: explains code characters but uses neither rendered shiki tokens nor a self-written highlight-decisions record`);
}

// ---- scene must consume the semantic character timeline --------------------
// A local dummy function, or an import from a module that is not the cues
// module reading timeline.json, is not consumption of the semantic timeline.
const charFnNames = ['charFrames', 'charsAt', 'highlightedAt'];
const charFnSet = new Set(charFnNames);

const resolveCuesModule = (fromFile, spec) => {
  if (!String(spec).startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base];
  if (/\.(?:js|jsx|mjs|cjs)$/i.test(base)) {
    const stem = base.replace(/\.(?:js|jsx|mjs|cjs)$/i, '');
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  }
  for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']) candidates.push(`${base}${ext}`);
  for (const ext of ['.ts', '.tsx', '.js', '.jsx']) candidates.push(path.join(base, `index${ext}`));
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* try the next candidate */ }
  }
  return null;
};

const cuesModuleCache = new Map();
const validateCuesModule = (target) => {
  if (cuesModuleCache.has(target)) return cuesModuleCache.get(target);
  let res;
  try {
    const raw = fs.readFileSync(target, 'utf8');
    const modStripped = stripCommentsAndStrings(raw);
    if (!/timeline\.json/.test(raw)) {
      res = {ok: false, error: `${path.relative(project, target)} does not import timeline.json (not the semantic cues module)`};
    } else if (!/\bchar_timeline\b/.test(modStripped)) {
      res = {ok: false, error: `${path.relative(project, target)} does not read char_timeline (not the semantic cues module)`};
    } else {
      res = {ok: true, stripped: modStripped};
    }
  } catch (e) {
    res = {ok: false, error: `${path.relative(project, target)} cannot be read (${e.message})`};
  }
  cuesModuleCache.set(target, res);
  return res;
};

const parseCharImports = (raw, stripped) => {
  const bindings = [];
  const namespaces = [];
  const importRe = /(?:^|\n)\s*import\s+(type\s+)?([^;]*?)\s+from\b/g;
  for (const m of stripped.matchAll(importRe)) {
    if (m[1]) continue; // type-only import binds no runtime function
    const clause = m[2];
    const after = m.index + m[0].length;
    const sm = raw.slice(after).match(/^\s*(['"])([^'"]+)\1/);
    if (!sm) continue;
    const spec = sm[2];
    const named = clause.match(/\{([\s\S]*?)\}/);
    if (named) {
      for (const part of named[1].split(',')) {
        const p = part.trim();
        if (!p || /^type\b/.test(p)) continue;
        const mm = p.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
        if (!mm) continue;
        if (charFnSet.has(mm[1])) bindings.push({local: mm[2] || mm[1], canonical: mm[1], spec});
      }
    }
    const ns = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (ns) namespaces.push({local: ns[1], spec});
  }
  return {bindings, namespaces};
};

if (charCues.length) {
  const parsedFiles = strippedTexts.map(({file, rel, text, stripped}) => ({
    file, rel, text, stripped, ...parseCharImports(text, stripped),
  }));
  // Files that are themselves the resolved cues module (the provider) are not
  // "local reimplementations" and their internal helper calls are not scene
  // consumption.
  const cuesModules = new Set();
  for (const f of parsedFiles) {
    for (const b of [...f.bindings, ...f.namespaces]) {
      const cleanSpec = String(b.spec).split(/[?#]/)[0];
      const base = path.basename(cleanSpec).replace(/\.(?:[cm]?[jt]sx?)$/i, '');
      if (base !== 'cues') continue;
      const target = resolveCuesModule(f.file, cleanSpec);
      if (target) cuesModules.add(path.resolve(target));
    }
  }

  const validateCuesImport = (rel, file, spec, label, requiredName) => {
    const cleanSpec = String(spec).split(/[?#]/)[0];
    const base = path.basename(cleanSpec).replace(/\.(?:[cm]?[jt]sx?)$/i, '');
    if (base !== 'cues') {
      err(`${rel}: imports ${label} from '${spec}' — charFrames/charsAt/highlightedAt must come from the cues module (the module that reads src/data/timeline.json)`);
      return;
    }
    const target = resolveCuesModule(file, cleanSpec);
    if (!target) {
      err(`${rel}: imports ${label} from '${spec}' but the cues module file was not found`);
      return;
    }
    const mod = validateCuesModule(target);
    if (!mod.ok) {
      err(`${rel}: imports ${label} from '${spec}' but ${mod.error}`);
      return;
    }
    if (requiredName && !new RegExp(`\\b${escapeRe(requiredName)}\\b`).test(mod.stripped)) {
      err(`${rel}: imports ${requiredName} from '${spec}' but ${path.relative(project, target)} does not define/export ${requiredName}`);
    }
  };

  let charCalls = 0;
  for (const {file, rel, text, stripped, bindings, namespaces} of parsedFiles) {
    if (cuesModules.has(path.resolve(file))) continue;
    for (const name of charFnNames) {
      if (new RegExp(`\\b(?:const|let|var|function|class)\\s+${name}\\b`).test(stripped)) {
        err(`${rel}: defines a local ${name}() — charFrames/charsAt/highlightedAt must be imported from the cues module, not locally reimplemented`);
      }
    }
    for (const b of bindings) validateCuesImport(rel, file, b.spec, b.canonical, b.canonical);
    for (const ns of namespaces) validateCuesImport(rel, file, ns.spec, `* as ${ns.local}`, null);

    const checkCall = (fn, m) => {
      charCalls++;
      const after = text.slice(m.index + m[0].length);
      const idm = after.match(/^\s*(['"])([^'"]+)\1/);
      if (!idm) {
        warn(`${rel}: ${fn}(...) uses a non-literal cue id — cannot verify it targets an explainChars cue (UNVERIFIABLE)`);
        return;
      }
      const cueId = idm[2];
      if (!ids.has(cueId)) {
        err(`${rel}: ${fn}('${cueId}') references an unknown cue id`);
        return;
      }
      const ln = narrLines.find((x) => x && x.id === cueId);
      if (!ln || ln.explainChars !== true) {
        err(`${rel}: ${fn}('${cueId}') is called for a cue without explainChars/char_timeline — char functions must target an explainChars cue`);
      }
    };
    for (const b of bindings) {
      const callRe = new RegExp(`\\b${escapeRe(b.local)}\\s*\\(`, 'g');
      for (const m of stripped.matchAll(callRe)) checkCall(b.canonical, m);
    }
    for (const ns of namespaces) {
      const callRe = new RegExp(`\\b${escapeRe(ns.local)}\\s*\\.\\s*(charFrames|charsAt|highlightedAt)\\s*\\(`, 'g');
      for (const m of stripped.matchAll(callRe)) checkCall(m[1], m);
    }
  }
  if (!charCalls) err(`char_timeline: narration has explainChars cues (${charCues.join(', ')}) but no scene source calls charFrames()/charsAt()/highlightedAt() from the cues module — the semantic character timeline is not rendered`);
}

// ---- video-shotcraft storyboard (optional planning tool; advisory only) ----
const sbReport = storyboardCheck(project, {dir: a.shotcraft, missingIsWarning: true});
// Storyboard is an optional planning tool, not a build gate: advisory only.
for (const m of sbReport.errors) warn(`storyboard: ${m}`);
for (const m of sbReport.warnings) warn(`storyboard: ${m}`);

// ---- timeline + voice freshness -------------------------------------------
const referencesSeconds = Number(pj.referencesSeconds ?? 0);
if (!Number.isFinite(referencesSeconds) || referencesSeconds < 0) {
  err('project.json referencesSeconds must be a non-negative number');
}
const refsSecondsForTotal = Number.isFinite(referencesSeconds) && referencesSeconds >= 0 ? referencesSeconds : 0;
const refsFramesExpected = pyRound(refsSecondsForTotal * fps);
// Early references budget check: fail before timeline/visual freeze if the
// public references would need more tail seconds than project.json provides.
// Other ledger errors stay owned by the facts check above; only report the
// references-layout budget errors here so messages are not duplicated.
if (ledgerPresent && Number.isFinite(refsSecondsForTotal)) {
  try {
    const cite = citationData(project);
    buildLayout(cite.data, String(pj.referencesTitle ?? '引用资料'), refsSecondsForTotal);
  } catch (e) {
    const message = String(e?.message || e);
    if (/referencesSeconds|too long to fit/.test(message)) err(`references: ${message}`);
  }
}
if (timeline) {
  // Validate every subtitle cue independently of vo freshness so a stale or
  // missing voice clip never hides a punctuation regression in timeline data.
  for (const line of Array.isArray(timeline.lines) ? timeline.lines : []) {
    for (const sub of Array.isArray(line?.subs) ? line.subs : []) {
      const text = String(sub?.text ?? '');
      if (TRAILING_PERIOD_RE.test(text)) {
        err(`timeline subtitle ${line?.id ?? '?'} ends with a full stop (。): "${text.slice(-18)}" — run timeline.py; subtitle display omits trailing 。`);
      }
      if (!text.trim()) err(`timeline subtitle ${line?.id ?? '?'}: empty display text (run timeline.py)`);
    }
  }
  if (Number(timeline.fps) !== fps) err(`timeline.fps=${timeline.fps} differs from project.json fps=${fps}`);
  const tlLines = Array.isArray(timeline.lines) ? timeline.lines : [];
  if (narrLines.length && tlLines.length !== narrLines.length) err(`timeline has ${tlLines.length} lines, narration has ${narrLines.length} (run timeline.py)`);
  const order = tlLines.map((l) => l.id).join(',');
  const narrOrder = narrLines.map((l) => l.id).join(',');
  if (order !== narrOrder) err('timeline line order differs from narration.json (run timeline.py)');
  if (!vo) err('src/data/vo.json is missing (run tts.py)');
  let tFrames = 0;
  const byId = new Map(tlLines.map((l) => [l.id, l]));
  for (const ln of narrLines) {
    const l = byId.get(ln.id);
    if (!l) {
      err(`timeline: missing line ${ln.id}`);
      continue;
    }
    if (l.text !== String(ln.text ?? '').replace(/\|/g, '')) err(`timeline stale: text of ${ln.id} differs from narration (run timeline.py)`);
    const v = vo?.[ln.id];
    if (!v) {
      err(`vo: missing clip ${ln.id} (run tts.py)`);
      continue;
    }
    if (v.key !== voiceKey(voiceCfg, String(ln.read ?? ''))) err(`vo stale: read/voice of ${ln.id} changed (run tts.py)`);
    tFrames += pyRound(Number(ln.gap ?? 0.4) * fps);
    const expStart = tFrames;
    const expDur = pyRound(Number(v.dur) * fps);
    if (l.start !== expStart || l.dur !== expDur) err(`timeline stale: ${ln.id} start/dur ${l.start}/${l.dur}, expected ${expStart}/${expDur} (run timeline.py)`);
    tFrames += expDur;
    if (!Array.isArray(l.subs) || !l.subs.length) err(`timeline: no subtitle cues for ${ln.id}`);
    else if (l.subs.length !== String(ln.text ?? '').split('|').length) err(`timeline: subtitle cue count for ${ln.id} differs from '|' segments (run timeline.py)`);
    // Semantic character timeline must survive timeline.py into timeline.json
    // (cues.ts reads timeline.json, not narration.json).
    if (ln.explainChars === true) {
      if (l.explainChars !== true) err(`timeline: ${ln.id} explainChars missing (run timeline.py)`);
      if (String(l.codeChars ?? '') !== String(ln.codeChars ?? '')) err(`timeline stale: ${ln.id} codeChars differs from narration (run timeline.py)`);
      if (JSON.stringify(l.char_timeline ?? null) !== JSON.stringify(ln.char_timeline ?? null)) {
        err(`timeline stale: ${ln.id} char_timeline differs from narration (run timeline.py)`);
      } else {
        for (const [ci, c] of (l.char_timeline ?? []).entries()) {
          if (c.end > l.dur || c.start < 0) err(`timeline: ${ln.id} char_timeline[${ci}] is outside the cue window 0..${l.dur} frames`);
        }
      }
    } else if (l.char_timeline !== undefined) {
      err(`timeline: ${ln.id} has char_timeline but narration does not (run timeline.py)`);
    }
  }
  const expTotal = tFrames + pyRound(Number(pj.tailSeconds ?? 3.5) * fps) + refsFramesExpected;
  if (Number(timeline.totalFrames) !== expTotal) err(`timeline stale: totalFrames ${timeline.totalFrames}, expected ${expTotal} (run timeline.py)`);
  if (timeline.referencesFrames === undefined) {
    if (refsFramesExpected > 0) err('timeline is missing referencesFrames (run timeline.py)');
  } else if (Number(timeline.referencesFrames) !== refsFramesExpected) {
    err(`timeline stale: referencesFrames ${timeline.referencesFrames}, expected ${refsFramesExpected} (run timeline.py)`);
  }
  if (timeline.referencesSeconds !== undefined && Math.abs(Number(timeline.referencesSeconds) - refsSecondsForTotal) > 1e-9) {
    err(`timeline stale: referencesSeconds ${timeline.referencesSeconds}, expected ${refsSecondsForTotal} (run timeline.py)`);
  }

  // ---- source cues ---------------------------------------------------------
  let cueCalls = 0;
  let wtCalls = 0;
  for (const file of sourceFiles) {
    const rel = path.relative(project, file);
    const text = fs.readFileSync(file, 'utf8');
    const checkId = (id) => {
      cueCalls++;
      if (!ids.has(id)) err(`${rel}: unknown cue id "${id}"`);
      return byId.get(id);
    };
    for (const m of text.matchAll(/\b(?:c|e|line)\(\s*(['"])([^'"]+)\1\s*\)/g)) checkId(m[2]);
    for (const m of text.matchAll(/\bw\(\s*(['"])([^'"]+)\1\s*,\s*(\d+)\s*\)/g)) checkId(m[2]);
    for (const m of text.matchAll(/\bsub\(\s*(['"])([^'"]+)\1\s*,\s*(\d+)\s*\)/g)) {
      const l = checkId(m[2]);
      const n = Number(m[3]);
      if (l && (!Array.isArray(l.subs) || !l.subs[n])) err(`${rel}: sub('${m[2]}', ${n}) out of range`);
    }
    for (const m of text.matchAll(/\bwt\(\s*(['"])([^'"]+)\1\s*,\s*(['"])([^'"]+)\3\s*(?:,\s*(\d+)\s*)?\)/g)) {
      wtCalls++;
      const l = checkId(m[2]);
      if (!l) continue;
      const nth = m[5] === undefined ? 0 : Number(m[5]);
      const matches = wordMatches(l, m[4]);
      const hit = matches[nth];
      if (hit === undefined) {
        const avail = (l.words ?? []).map((w) => w.text).join(' | ');
        err(`${rel}: wt('${m[2]}','${m[4]}',${nth}) not spoken; available: ${avail}`);
      } else if (hit.ambiguous) warn(`${rel}: wt('${m[2]}','${m[4]}',${nth}) matched inside token "${hit.token}" at frame ${hit.frame}; confirm it is not a substring of a longer spoken word`);
    }
  }

  // ---- publish config ------------------------------------------------------
  const chapters = Array.isArray(pj.publish?.chapters) ? pj.publish.chapters : [];
  for (const [i, ch] of chapters.entries()) {
    const tag = `publish.chapters[${i}]`;
    if (!ch || typeof ch !== 'object') {
      err(`${tag}: not an object`);
      continue;
    }
    if (typeof ch.label !== 'string' || !ch.label.trim()) err(`${tag}: missing label`);
    if (ch.at !== undefined) {
      if (!byId.has(String(ch.at))) err(`${tag}: unknown cue "${ch.at}"`);
    } else if (ch.frame !== undefined) {
      if (!Number.isFinite(Number(ch.frame))) err(`${tag}: frame must be a number`);
    } else err(`${tag}: needs "at" (cue id) or "frame"`);
    if (ch.offset !== undefined && !Number.isFinite(Number(ch.offset))) err(`${tag}: offset must be a number`);
  }
}

// ---- audio-plan ------------------------------------------------------------
const planPath = path.join(project, 'src/data/audio-plan.json');
let planCount = 0;
if (exists(planPath)) {
  const plan = readJsonSafe('src/data/audio-plan.json');
  if (!Array.isArray(plan)) err('src/data/audio-plan.json must be an array');
  else {
    planCount = plan.length;
    const tlLines = Array.isArray(timeline?.lines) ? timeline.lines : [];
    const byId = new Map(tlLines.map((l) => [l.id, l]));
    for (const [i, e] of plan.entries()) {
      const tag = `audio-plan[${i}]`;
      if (!e || typeof e !== 'object') {
        err(`${tag}: not an object`);
        continue;
      }
      let frame = null;
      if (e.at !== undefined) {
        frame = Number(e.at);
        if (!Number.isFinite(frame)) err(`${tag}: at must be a number`);
        if (e.fixed !== true) warn(`${tag}: absolute at=${e.at} will drift when narration changes; use {cue, word} or {cue, offset}, or mark "fixed": true for frame-anchored effects`);
      } else if (e.cue !== undefined) {
        const l = byId.get(String(e.cue));
        if (!l) err(`${tag}: unknown cue "${e.cue}"`);
        else if (e.word !== undefined) {
          const matches = wordMatches(l, e.word);
          const k = Number(e.nth ?? 0);
          if (!Number.isInteger(k) || k < 0) err(`${tag}: nth must be a non-negative integer`);
          else if (matches[k] === undefined) {
            const avail = (l.words ?? []).map((w) => w.text).join(' | ');
            err(`${tag}: word "${e.word}" #${k} not spoken in ${e.cue}; available: ${avail}`);
          } else {
            if (matches[k].ambiguous) warn(`${tag}: word "${e.word}" #${k} matched inside token "${matches[k].token}" at frame ${matches[k].frame}; confirm it is not a substring of a longer spoken word`);
            frame = matches[k].frame + Number(e.offset || 0);
          }
        } else frame = l.start + Number(e.offset || 0);
      } else err(`${tag}: needs "at" or "cue"`);
      if (frame !== null && timeline && (frame < 0 || frame > Number(timeline.totalFrames || 0))) err(`${tag}: frame ${frame} is outside the video (0..${timeline.totalFrames})`);
      const f = e.file || e.src;
      if (!f) err(`${tag}: needs "file" (relative to public/)`);
      else if (!exists(path.join(project, 'public', f))) err(`${tag}: missing public/${f}`);
      for (const key of ['vol', 'volume']) {
        if (e[key] !== undefined && (!Number.isFinite(Number(e[key])) || Number(e[key]) < 0)) {
          err(`${tag}: ${key} must be a non-negative number`);
        }
      }
      if (e.durationFrames !== undefined && (!Number.isFinite(Number(e.durationFrames)) || Number(e.durationFrames) <= 0)) {
        err(`${tag}: durationFrames must be a positive number`);
      }
      if (e.durationInFrames !== undefined && (!Number.isFinite(Number(e.durationInFrames)) || Number(e.durationInFrames) <= 0)) {
        err(`${tag}: durationInFrames must be a positive number`);
      }
      if (e.duration !== undefined && (!Number.isFinite(Number(e.duration)) || Number(e.duration) <= 0)) {
        err(`${tag}: duration must be a positive number of seconds`);
      }
    }
  }
}

// ---- TypeScript ------------------------------------------------------------
if (!a['no-tsc']) {
  const tsc = path.join(project, 'node_modules/typescript/bin/tsc');
  if (!exists(tsc)) warn('typescript not installed; skipped tsc --noEmit');
  else {
    const r = spawnSync(process.execPath, [tsc, '--noEmit'], {cwd: project, encoding: 'utf8'});
    if (r.status !== 0) {
      const out = `${r.stdout || ''}${r.stderr || ''}`.trim().split(/\r?\n/).slice(-15).join('\n');
      err(`tsc --noEmit failed: ${out}`);
    }
  }
}

// ---- delivery checks (strict) ---------------------------------------------
if (strict) {
  try {
    for (const msg of verifyFreshness(project)) err(msg);
  } catch (e) {
    err(`freshness check failed: ${e.message}`);
  }
  for (const rel of ['成片.mp4', '字幕.srt', '封面.png', '发布信息.md', '来源与许可.md']) {
    if (!exists(path.join(project, rel))) err(`missing deliverable: ${rel}`);
  }
  // Generated views of the ledger must match the ledger itself. Both scripts
  // regenerate their view in memory and diff it against the delivered files.
  if (ledgerPresent) {
    for (const [script, label] of [['references.mjs', 'references'], ['publish.mjs', 'publish']]) {
      const r = spawnSync(process.execPath, [path.join(scriptDir, script), '--project', project, '--check'], {
        cwd: project,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      if (r.status !== 0) {
        const raw = `${r.stderr || ''}${r.stdout || ''}`.trim();
        const lines = raw
          ? raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-12)
          : [`${label} --check exited ${r.status}`];
        for (const line of lines) err(`${label} consistency: ${line.replace(/^(references|publish):\s*/, '')}`);
      }
    }
  }
  const infoPath = path.join(project, '发布信息.md');
  if (exists(infoPath) && timeline) {
    const info = fs.readFileSync(infoPath, 'utf8');
    const expectedSec = Math.floor(Number(timeline.totalFrames) / fps);
    const m = info.match(/时长[：:]\s*(\d+)\s*分\s*(\d+)\s*秒/);
    if (!m) err('发布信息.md: missing "时长：N 分 N 秒" line (run publish.mjs)');
    else {
      const sec = Number(m[1]) * 60 + Number(m[2]);
      if (sec !== expectedSec) err(`发布信息.md duration ${m[0]} != video ${expectedSec}s (run publish.mjs)`);
    }
    const pub = pj.publish || {};
    const expectedTitle = String(pub.title || pj.title || '').trim();
    if (!expectedTitle) err('project.json.publish.title (or project.json.title) is empty');
    else if (!info.includes(`标题：${expectedTitle}`)) err('发布信息.md title stale (run publish.mjs)');
    const expectedDesc = String(pub.description || '').trim();
    if (!expectedDesc) err('project.json.publish.description is empty (set it before publish)');
    else if (!info.includes(expectedDesc)) err('发布信息.md description stale (run publish.mjs)');
    const chapters = Array.isArray(pj.publish?.chapters) ? pj.publish.chapters : [];
    if (!chapters.length && /^## 章节\s*$/m.test(info)) err('发布信息.md has chapters but project.json.publish.chapters is empty (run publish.mjs)');
    const tlLines = Array.isArray(timeline.lines) ? timeline.lines : [];
    const byId = new Map(tlLines.map((l) => [l.id, l]));
    for (const ch of chapters) {
      if (!ch || typeof ch !== 'object') continue;
      const l = ch.at !== undefined ? byId.get(String(ch.at)) : undefined;
      if (ch.at !== undefined && !l) continue;
      const frame = ch.frame !== undefined ? Number(ch.frame) : l.start + Number(ch.offset || 0);
      if (!Number.isFinite(frame) || frame < 0 || frame > Number(timeline.totalFrames || 0)) {
        err(`publish.chapters: frame ${frame} is outside the video`);
        continue;
      }
      const sec = Math.floor(frame / fps);
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      if (!info.includes(`${mm}:${ss} ${ch.label}`)) err(`发布信息.md chapter stale: expected "${mm}:${ss} ${ch.label}" (run publish.mjs)`);
    }
    // SRT must be in sync with timeline's visible subtitles.
    const srtPath = path.join(project, '字幕.srt');
    if (exists(srtPath)) {
      const {cues: got, errors: parseErrors} = parseSrt(fs.readFileSync(srtPath, 'utf8'));
      const want = timelineCues(timeline);
      if (parseErrors.length) {
        for (const p of parseErrors) err(`字幕.srt is stale: ${p} (run build/srt.mjs)`);
      } else if (got.length !== want.length) {
        err(`字幕.srt is stale (${got.length} cues vs ${want.length} in timeline; run build/srt.mjs)`);
      } else {
        for (let i = 0; i < want.length; i++) {
          const g = got[i];
          const w = want[i];
          if (g.index !== w.index) {
            err(`字幕.srt is stale: cue ${i + 1} index is "${g.index}", expected "${w.index}" (run build/srt.mjs)`);
            break;
          }
          if (g.startMs !== w.startMs || g.endMs !== w.endMs) {
            err(`字幕.srt is stale: cue ${w.index} time ${srtTimeMs(g.startMs)} --> ${srtTimeMs(g.endMs)}, expected ${srtTimeMs(w.startMs)} --> ${srtTimeMs(w.endMs)} (run build/srt.mjs)`);
            break;
          }
          if (g.text.replace(/\r\n?/g, '\n') !== w.text.replace(/\r\n?/g, '\n')) {
            err(`字幕.srt is stale: cue ${w.index} text differs from timeline (run build/srt.mjs)`);
            break;
          }
        }
      }
    }
  }

  // Review reports are self-consistency checked, not quality-gated: an AI
  // review may not certify quality (only UNVERIFIABLE / 待用户否决) and a
  // process FAIL must be handled. Legacy reports without front matter are
  // skipped with a warning by review-check itself.
  {
    const r = spawnSync(process.execPath, [path.join(scriptDir, 'review-check.mjs'), '--project', project], {
      cwd: project,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    const raw = `${r.stdout || ''}${r.stderr || ''}`;
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let sawFail = false;
    for (const line of lines) {
      if (line.startsWith('FAIL ')) { sawFail = true; err(`review: ${line.slice(5)}`); }
      else if (line.startsWith('WARN ')) warn(`review: ${line.slice(5)}`);
    }
    if (r.status !== 0 && !sawFail) err(`review-check failed (exit ${r.status})`);
  }

}

for (const w of warnings) console.warn(`WARN ${w}`);
for (const e of errors) console.error(`FAIL ${e}`);
console.log(`check: ${errors.length} error(s), ${warnings.length} warning(s)${errors.length ? ' — fix before rendering/delivery' : ''}`);
if (errors.length) process.exit(1);
