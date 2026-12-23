#!/usr/bin/env node
// Review-report self-consistency checker (NOT a quality gate).
//   node scripts/review-check.mjs --project <dir> [--reviews <dir>]
//
// Reads .dsh/reviews/*.md, parses the YAML-subset front matter and verifies
// only that the report is honest about what it can and cannot verify:
//   - verdict.process: PASS | FAIL   (process completeness: facts / speech /
//     960 samples / spec / build — things a reviewer can check)
//   - verdict.quality: UNVERIFIABLE | 待用户否决   (never PASS; taste, design
//     and "did a human understand it" cannot be certified by an AI review)
//   - process FAIL must be handled: every must_fix item marked fixed/accepted
//   - a PASS must not carry open must_fix items
//   - the body must not claim a positive quality PASS ("质量 PASS" / "quality
//     PASS" / "质量通过" / "质量已达标" without a nearby negation)
// Reports without front matter fail closed.
// Gate-bound plan reviews are not acceptance reports: they declare a scalar
// `verdict: PASS|FAIL` plus `reviewedPlanSha256`, not `verdict.process`/
// `verdict.quality` front matter. review-check skips a file only when its
// name AND sha256 are bound in the project's `.dsh/gate.json` planReviews (the
// gate validates the plan-review binding itself). A plan-review-shaped file
// that is not gate-bound is validated as an acceptance report, and when
// `.dsh/gate.json` is missing/unreadable nothing is exempt (fail closed).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {parseArgs, resolveProject} from './_util.mjs';

const QUALITY_VALUES = new Set(['UNVERIFIABLE', '待用户否决']);
const MUST_FIX_STATUS = new Set(['open', 'fixed', 'accepted']);

const BODY_QUALITY_PASS_PATTERNS = [
  /(?:质量|品质)(?:检查|验收|审查)?\s*(?:[:：=]\s*)?(?:PASS|通过|已达标)(?=\s*(?:[，。；、,.;!！?？）)」』”"'’]|$))/gi,
  /\bquality\s*(?:[:=]\s*|\s+is\s+|\s+)(?:PASS|passed)(?=\s*(?:[.,;!?)]|$))/gi,
];
const BODY_QUALITY_PASS_QUOTED_VERDICT_RE =
  /(?:结论|判定|总结|最终|验收|总体|结果)[^\n]{0,12}?[“"「『`]\s*(?:质量|品质)(?:检查|验收|审查)?\s*(?:[:：=]\s*)?(?:PASS|通过|已达标)/gi;
const BODY_NEGATION_RE = /不|未|待|UNVERIFIABLE/i;
const QUOTED_SEGMENT_RE = /“[^”]*”|「[^」]*」|『[^』]*』|`[^`]*`|"[^"]*"|‘[^’]*’/g;

/**
 * Minimal (non-NLP) scan of a report body for a positive quality PASS claim.
 * Quoted mentions, fenced code blocks, blockquotes and negated phrases are
 * ignored so reports can still discuss the anti-cheat rule itself.
 */
export const findBodyQualityPass = (text) => {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const fm = src.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  const fmLines = fm ? fm[0].split(/\r?\n/).length - 1 : 0;
  const body = fm ? src.slice(fm[0].length) : src;
  const hits = [];
  let inFence = false;
  for (const [i, line] of body.split(/\r?\n/).entries()) {
    if (/^\s*(?:```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (/^\s*>/.test(line)) continue;
    const lineNo = i + 1 + fmLines;
    const unquoted = line.replace(QUOTED_SEGMENT_RE, ' ');
    for (const re of BODY_QUALITY_PASS_PATTERNS) {
      for (const m of unquoted.matchAll(re)) {
        const near = unquoted.slice(Math.max(0, m.index - 12), m.index + m[0].length + 12);
        if (BODY_NEGATION_RE.test(near)) continue;
        hits.push({line: lineNo, text: m[0].trim()});
      }
    }
    // A quoted verdict such as 结论：“质量 PASS” is still a declaration.
    for (const m of line.matchAll(BODY_QUALITY_PASS_QUOTED_VERDICT_RE)) {
      const near = line.slice(Math.max(0, m.index - 12), m.index + m[0].length + 12);
      if (BODY_NEGATION_RE.test(near)) continue;
      hits.push({line: lineNo, text: m[0].trim()});
    }
  }
  return hits;
};

/** Split a Markdown document into its YAML-subset front matter body, or null. */
export const splitFrontMatter = (text) => {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  return m ? m[1] : null;
};

const stripInlineComment = (s) => {
  // Remove " # ..." comments outside quotes.
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trimEnd();
  }
  return s;
};

export const parseScalar = (raw) => {
  const s = stripInlineComment(String(raw ?? '')).trim();
  if (s === '') return '';
  if (s === '[]') return [];
  if (s === '{}') return {};
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?\d+$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\(["'\\])/g, '$1');
  }
  return s;
};

const isBlank = (line) => !line.trim() || line.trim().startsWith('#');
const indentOf = (line) => line.match(/^\s*/)[0].length;

/** Minimal YAML subset: nested maps, sequences, sequences of maps, scalars. */
export const parseYamlSubset = (source) => {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const parseBlock = (i, indent) => {
    // Find the first real line of the block.
    while (i < lines.length && isBlank(lines[i])) i++;
    if (i >= lines.length) return [null, i];
    const first = lines[i];
    if (indentOf(first) !== indent) throw new Error(`unexpected indentation on line ${i + 1}`);
    if (/^\s*-/.test(first)) {
      const arr = [];
      while (i < lines.length) {
        const line = lines[i];
        if (isBlank(line)) { i++; continue; }
        if (indentOf(line) < indent) break;
        if (indentOf(line) > indent) throw new Error(`unexpected indentation on line ${i + 1}`);
        const m = line.match(/^\s*-\s*(.*)$/);
        if (!m) break;
        const rest = m[1].trim();
        if (rest === '') {
          // Nested block under a bare "-".
          let j = i + 1;
          while (j < lines.length && isBlank(lines[j])) j++;
          if (j >= lines.length || indentOf(lines[j]) <= indent) {
            arr.push(null);
            i = j;
          } else {
            const [val, ni] = parseBlock(j, indentOf(lines[j]));
            arr.push(val);
            i = ni;
          }
        } else if (/^[A-Za-z_][\w-]*\s*:/.test(rest)) {
          // Sequence item that starts a map: "- id: MF-1".
          const obj = {};
          const km = rest.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
          obj[km[1]] = parseScalar(km[2]);
          i++;
          while (i < lines.length) {
            const l2 = lines[i];
            if (isBlank(l2)) { i++; continue; }
            if (indentOf(l2) <= indent) break;
            const km2 = l2.match(/^\s*([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
            if (!km2) throw new Error(`expected "key: value" on line ${i + 1}`);
            obj[km2[1]] = parseScalar(km2[2]);
            i++;
          }
          arr.push(obj);
        } else {
          arr.push(parseScalar(rest));
          i++;
        }
      }
      return [arr, i];
    }
    const obj = {};
    while (i < lines.length) {
      const line = lines[i];
      if (isBlank(line)) { i++; continue; }
      if (indentOf(line) < indent) break;
      if (indentOf(line) > indent) throw new Error(`unexpected indentation on line ${i + 1}`);
      const m = line.match(/^\s*([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
      if (!m) throw new Error(`expected "key: value" on line ${i + 1}`);
      const key = m[1];
      const rest = m[2].trim();
      if (rest === '') {
        let j = i + 1;
        while (j < lines.length && isBlank(lines[j])) j++;
        if (j < lines.length) {
          const ind2 = indentOf(lines[j]);
          const startsList = /^\s*-/.test(lines[j]);
          if (ind2 > indent || (ind2 === indent && startsList)) {
            const [val, ni] = parseBlock(j, ind2);
            obj[key] = val;
            i = ni;
            continue;
          }
        }
        obj[key] = null;
        i++;
      } else {
        obj[key] = parseScalar(rest);
        i++;
      }
    }
    return [obj, i];
  };
  const [value] = parseBlock(0, indentOf(lines.find((l) => !isBlank(l)) ?? ''));
  return value;
};

const normalizeProcess = (v) => String(v ?? '').trim().toUpperCase();
const normalizeQuality = (v) => String(v ?? '').trim();

// A gate-bound plan review has a different document shape from an acceptance
// report: a scalar `verdict: PASS|FAIL` line plus the 64-hex
// `reviewedPlanSha256` it is bound to (usually top-level, sometimes a bullet).
// The exemption is granted only after matching the file's name + sha256 to the
// project's `.dsh/gate.json` planReviews; the shape alone is never enough, so
// an acceptance report cannot dodge the quality check by adding these fields
// or by being renamed plan-*.md, and a quoted example inside a fence is
// ignored.
const PLAN_REVIEW_VERDICT_RE = /^[ \t]*(?:[-*][ \t]+)?verdict[ \t]*:[ \t]*(?:PASS|FAIL)[ \t]*$/mi;
const PLAN_REVIEW_SHA_RE = /^[ \t]*(?:[-*][ \t]+)?reviewedPlanSha256[ \t]*:[ \t]*[0-9a-fA-F]{64}[ \t]*$/mi;
const ACCEPTANCE_FRONT_MATTER_VERDICT_RE =
  /^[ \t]*(?:[-*][ \t]+)?verdict[ \t]*:[ \t]*\r?\n[ \t]+(?:process|quality)[ \t]*:/m;

const stripFencedAndQuotedLines = (src) => {
  let inFence = false;
  const kept = [];
  for (const line of src.split(/\r?\n/)) {
    if (/^[ \t]*(?:```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (/^[ \t]*>/.test(line)) continue;
    kept.push(line);
  }
  return kept.join('\n');
};

export const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

/**
 * Load the plan-review bindings declared in the project's `.dsh/gate.json`.
 * Returns Map<basename, Set<lowercase sha256>>. A missing, unreadable or
 * malformed gate yields an empty map: nothing is exempt (fail closed).
 */
export const loadGatePlanReviewBindings = (projectDir) => {
  const bindings = new Map();
  const gatePath = path.join(path.resolve(projectDir), '.dsh', 'gate.json');
  let gate;
  try {
    gate = JSON.parse(fs.readFileSync(gatePath, 'utf8'));
  } catch {
    return bindings;
  }
  const reviews = Array.isArray(gate?.planReviews) ? gate.planReviews : [];
  for (const review of reviews) {
    if (!review || typeof review !== 'object' || Array.isArray(review)) continue;
    const rel = typeof review.path === 'string' ? review.path.trim() : '';
    const sha = typeof review.sha256 === 'string' ? review.sha256.trim().toLowerCase() : '';
    if (!rel || !/^[0-9a-f]{64}$/.test(sha)) continue;
    const name = rel.replace(/\\/g, '/').split('/').pop();
    if (!name) continue;
    const set = bindings.get(name) || new Set();
    set.add(sha);
    bindings.set(name, set);
  }
  return bindings;
};

/**
 * Return the gate binding for one review file, or null. The file must match
 * both the bound basename and the bound content sha256.
 */
export const gatePlanReviewBinding = (bindings, fileName, fileSha256) => {
  const sha = String(fileSha256 ?? '').trim().toLowerCase();
  const set = bindings instanceof Map ? bindings.get(fileName) : null;
  return set && set.has(sha) ? {name: fileName, sha256: sha} : null;
};

/**
 * True for a gate-bound plan-review file (structured `verdict: PASS|FAIL` +
 * `reviewedPlanSha256`). The caller must pass the binding matched against
 * `.dsh/gate.json` planReviews (file name + sha256); without a binding this is
 * always false, so the shape alone never grants an exemption. A file declaring
 * the acceptance-report verdict mapping (verdict.process/quality) is never
 * treated as a plan review, even if it also carries plan-review fields.
 */
export const isPlanReviewReport = (text, gateBinding = null) => {
  if (!gateBinding || typeof gateBinding !== 'object') return false;
  const boundSha = typeof gateBinding.sha256 === 'string' ? gateBinding.sha256.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(boundSha)) return false;
  // The binding must also match this text, so a caller cannot exempt a file by
  // passing a stale/forged binding object.
  if (sha256Hex(Buffer.from(String(text ?? ''), 'utf8')) !== boundSha) return false;
  const src = stripFencedAndQuotedLines(String(text ?? '').replace(/^\uFEFF/, ''));
  if (ACCEPTANCE_FRONT_MATTER_VERDICT_RE.test(src)) return false;
  return PLAN_REVIEW_VERDICT_RE.test(src) && PLAN_REVIEW_SHA_RE.test(src);
};

/** Analyze one review report's honesty metadata. Returns {skipped, errors, warnings}. */
export const analyzeReviewReport = (text, options = {}) => {
  const errors = [];
  const warnings = [];
  const fm = splitFrontMatter(text);
  if (fm === null) {
    errors.push('no front matter — reports must declare verdict.process and verdict.quality');
    for (const h of findBodyQualityPass(text)) {
      errors.push(`body line ${h.line}: positive quality declaration ${JSON.stringify(h.text)} — an AI review cannot certify quality; state UNVERIFIABLE or 待用户否决`);
    }
    return {skipped: false, errors, warnings};
  }
  let data;
  try {
    data = parseYamlSubset(fm);
  } catch (e) {
    return {skipped: false, errors: [`front matter parse error: ${e.message}`], warnings};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return {skipped: false, errors: ['front matter must be a mapping with verdict.process / verdict.quality'], warnings};
  }
  const verdict = data.verdict;
  if (!verdict || typeof verdict !== 'object' || Array.isArray(verdict)) {
    errors.push('verdict must be a mapping with process and quality');
    return {skipped: false, errors, warnings};
  }
  const process = normalizeProcess(verdict.process);
  if (process !== 'PASS' && process !== 'FAIL') {
    errors.push(`verdict.process must be PASS or FAIL (got ${JSON.stringify(verdict.process)})`);
  }
  const quality = normalizeQuality(verdict.quality);
  if (!QUALITY_VALUES.has(quality)) {
    errors.push(`verdict.quality must be UNVERIFIABLE or 待用户否决; an AI review cannot certify quality (got ${JSON.stringify(verdict.quality)})`);
  }
  const mf = data.must_fix;
  if (mf !== undefined && mf !== null && !Array.isArray(mf)) {
    errors.push('must_fix must be a list of {id, status, note}');
  }
  const items = Array.isArray(mf) ? mf : [];
  for (const [i, item] of items.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`must_fix[${i}] must be a mapping with status (open|fixed|accepted)`);
      continue;
    }
    const status = String(item.status ?? '').trim();
    if (!MUST_FIX_STATUS.has(status)) {
      errors.push(`must_fix[${i}] status must be open|fixed|accepted (got ${JSON.stringify(item.status)})`);
    }
    if (status === 'fixed' || status === 'accepted') {
      const note = String(item.note ?? item.evidence ?? '').trim();
      if (!note) errors.push(`must_fix[${i}] status ${status} requires a note/evidence`);
    }
  }
  const unresolved = items.filter((it) => !it || typeof it !== 'object' || !['fixed', 'accepted'].includes(String(it.status ?? '').trim()));
  if (process === 'FAIL') {
    if (!items.length) {
      errors.push('verdict.process is FAIL but no must_fix items were recorded; FAIL must be handled (items marked fixed/accepted)');
    } else if (unresolved.length) {
      errors.push(`verdict.process is FAIL with ${unresolved.length} unresolved must_fix item(s); mark them fixed/accepted before the report is complete`);
    }
  } else if (process === 'PASS' && unresolved.length) {
    errors.push(`verdict.process is PASS but ${unresolved.length} must_fix item(s) are still open`);
  }
  for (const h of findBodyQualityPass(text)) {
    errors.push(`body line ${h.line}: positive quality declaration ${JSON.stringify(h.text)} — an AI review cannot certify quality; state UNVERIFIABLE or 待用户否决`);
  }
  return {skipped: false, errors, warnings};
};

export const runReviewCheck = (projectDir, options = {}) => {
  const project = path.resolve(projectDir);
  const dir = path.resolve(options.reviews || path.join(project, '.dsh', 'reviews'));
  const gateBindings = loadGatePlanReviewBindings(project);
  const result = {checked: 0, planReviews: [], errors: [], warnings: [], files: []};
  if (!fs.existsSync(dir)) {
    result.warnings.push(`no review directory: ${dir}`);
    return result;
  }
  const files = fs
    .readdirSync(dir)
    .filter((name) => /\.md$/i.test(name))
    .sort();
  for (const name of files) {
    let text;
    let fileSha;
    const full = path.join(dir, name);
    try {
      const bytes = fs.readFileSync(full);
      text = bytes.toString('utf8');
      fileSha = sha256Hex(bytes);
    } catch (e) {
      result.errors.push(`${name}: cannot read (${e.message})`);
      continue;
    }
    // Only plan reviews bound by name + sha256 in gate.json are not acceptance
    // reports; skip them before the acceptance-report front matter check.
    const binding = gatePlanReviewBinding(gateBindings, name, fileSha);
    if (isPlanReviewReport(text, binding)) {
      result.files.push(name);
      result.planReviews.push(name);
      continue;
    }
    const r = analyzeReviewReport(text);
    result.files.push(name);
    if (r.skipped) {
      continue;
    }
    result.checked++;
    for (const e of r.errors) result.errors.push(`${name}: ${e}`);
    for (const w of r.warnings) result.warnings.push(`${name}: ${w}`);
  }
  if (result.planReviews.length) {
    const sample = result.planReviews.slice(0, 3).join(', ');
    result.warnings.push(
      `${result.planReviews.length} plan-review file(s) skipped (name + sha256 bound in .dsh/gate.json planReviews; validated by the gate, not as acceptance reports): ${sample}${result.planReviews.length > 3 ? ', ...' : ''}`,
    );
  }
  return result;
};

const main = () => {
  const a = parseArgs();
  const project = resolveProject(a);
  const result = runReviewCheck(project, {reviews: a.reviews});
  for (const w of result.warnings) console.warn(`WARN ${w}`);
  for (const e of result.errors) console.error(`FAIL ${e}`);
  console.log(
    `review-check: ${result.checked} checked, ${result.planReviews.length} plan-review skipped, ${result.errors.length} error(s), ${result.warnings.length} warning(s)`,
  );
  process.exit(result.errors.length ? 1 : 0);
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
