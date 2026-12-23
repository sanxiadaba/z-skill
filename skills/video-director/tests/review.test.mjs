import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {analyzeReviewReport, isPlanReviewReport, parseYamlSubset, splitFrontMatter} from '../scripts/review-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(here, '..');
const REVIEW_CHECK = path.join(SKILL, 'scripts', 'review-check.mjs');

const report = (verdict, mustFix = 'must_fix: []') => `---
id: r-test
reviewer: test
verdict:
  process: ${verdict.process}
  quality: ${verdict.quality}
${mustFix}
---
# 结论
`;

const writeReview = (dir, name, text) => {
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, name), text, 'utf8');
};

const sha256 = (text) => crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const planReviewDoc = '# 计划审\n\n- verdict: PASS\n- reviewedPlanSha256: ' + 'a'.repeat(64) + '\n\n## 结论\n\nPASS。\n';
const writeGate = (project, planReviews) => {
  fs.mkdirSync(path.join(project, '.dsh'), {recursive: true});
  fs.writeFileSync(path.join(project, '.dsh', 'gate.json'), JSON.stringify({planReviews}), 'utf8');
};

test('review-check rejects quality PASS and accepts UNVERIFIABLE/待用户否决', () => {
  const bad = analyzeReviewReport(report({process: 'PASS', quality: 'PASS'}));
  assert.equal(bad.skipped, false);
  assert.ok(bad.errors.some((e) => /quality must be UNVERIFIABLE or 待用户否决/.test(e)));
  assert.ok(bad.errors.some((e) => /cannot certify quality/.test(e)));

  const okUnverifiable = analyzeReviewReport(report({process: 'PASS', quality: 'UNVERIFIABLE'}));
  assert.deepEqual(okUnverifiable.errors, []);
  const okPending = analyzeReviewReport(report({process: 'PASS', quality: '待用户否决'}));
  assert.deepEqual(okPending.errors, []);
});

test('review-check rejects process FAIL that was not handled and accepts handled FAIL', () => {
  const noItems = analyzeReviewReport(report({process: 'FAIL', quality: 'UNVERIFIABLE'}, 'must_fix: []'));
  assert.ok(noItems.errors.some((e) => /FAIL but no must_fix/.test(e)));

  const open = analyzeReviewReport(report({process: 'FAIL', quality: 'UNVERIFIABLE'}, `must_fix:
  - id: MF-1
    status: open
    note: still broken`));
  assert.ok(open.errors.some((e) => /unresolved must_fix/.test(e)));

  const fixed = analyzeReviewReport(report({process: 'FAIL', quality: 'UNVERIFIABLE'}, `must_fix:
  - id: MF-1
    status: fixed
    note: fixed in commit abc`));
  assert.deepEqual(fixed.errors, []);

  const accepted = analyzeReviewReport(report({process: 'PASS', quality: '待用户否决'}, `must_fix:
  - id: MF-1
    status: accepted
    note: 主控接受，有理由`));
  assert.deepEqual(accepted.errors, []);

  const passWithOpen = analyzeReviewReport(report({process: 'PASS', quality: 'UNVERIFIABLE'}, `must_fix:
  - id: MF-1
    status: open
    note: still broken`));
  assert.ok(passWithOpen.errors.some((e) => /PASS but 1 must_fix/.test(e)));

  const fixedWithoutNote = analyzeReviewReport(report({process: 'FAIL', quality: 'UNVERIFIABLE'}, `must_fix:
  - id: MF-1
    status: fixed`));
  assert.ok(fixedWithoutNote.errors.some((e) => /requires a note\/evidence/.test(e)));
});

test('review-check fails closed on reports without front matter', () => {
  const legacy = analyzeReviewReport('# 旧报告\n\n没有 front matter。\n');
  assert.equal(legacy.skipped, false);
  assert.ok(legacy.errors.some((e) => /no front matter/.test(e)));

  const fm = splitFrontMatter(report({process: 'PASS', quality: 'UNVERIFIABLE'}));
  const data = parseYamlSubset(fm);
  assert.equal(data.verdict.process, 'PASS');
  assert.equal(data.verdict.quality, 'UNVERIFIABLE');
  assert.deepEqual(data.must_fix, []);

  const bad = analyzeReviewReport('---\nverdict: PASS\n---\n');
  assert.ok(bad.errors.some((e) => /verdict must be a mapping/.test(e)));
});

test('review-check rejects positive quality PASS claims in the body (body-pass/legacy-new) and allows negated/template wording', () => {
  const bodyPass = report({process: 'PASS', quality: 'UNVERIFIABLE'}) + '# 结论\n\n结论：质量 PASS，设计/可读性均通过。\n';
  const body = analyzeReviewReport(bodyPass);
  assert.ok(body.errors.some((e) => /positive quality declaration/.test(e)), JSON.stringify(body.errors));

  const legacyNew = analyzeReviewReport('# 结论\n\n结论：质量 PASS，所有项通过。\n');
  assert.ok(legacyNew.errors.some((e) => /no front matter/.test(e)));
  assert.ok(legacyNew.errors.some((e) => /positive quality declaration/.test(e)));

  // Honest template wording must pass.
  const honest = report({process: 'PASS', quality: '待用户否决'})
    + '# 结论\n\n质量：待用户否决（AI 审查不能给出质量 PASS）；设计/可读性由用户判断。\n';
  assert.deepEqual(analyzeReviewReport(honest).errors, []);

  // Reports may discuss the rule itself in code fences or quotes.
  const meta = report({process: 'PASS', quality: '待用户否决'})
    + '# 结论\n\n实测：\n\n```text\nlegacy-pass.md：正文“结论：质量 PASS，所有项通过。”\n```\n\n“质量 PASS 仍可绕过”是已修复的缺陷。\n';
  assert.deepEqual(analyzeReviewReport(meta).errors, []);
});

test('review-check CLI: bad reports exit 1, reports without front matter fail', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'));
  const dir = path.join(project, '.dsh', 'reviews');
  writeReview(dir, 'bad-quality.md', report({process: 'PASS', quality: 'PASS'}));
  const bad = spawnSync(process.execPath, [REVIEW_CHECK, '--project', project], {encoding: 'utf8'});
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /FAIL bad-quality\.md: verdict\.quality/);

  const project2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'));
  const dir2 = path.join(project2, '.dsh', 'reviews');
  writeReview(dir2, 'good.md', report({process: 'PASS', quality: '待用户否决'}));
  writeReview(dir2, 'legacy-new.md', '# new report without front matter\n');
  const good = spawnSync(process.execPath, [REVIEW_CHECK, '--project', project2], {encoding: 'utf8'});
  assert.equal(good.status, 1, good.stdout + good.stderr);
  assert.match(good.stderr, /FAIL legacy-new\.md: no front matter/);
  assert.match(good.stdout, /review-check: 2 checked, 0 plan-review skipped, 1 error\(s\)/);

  const project4 = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'));
  const dir4 = path.join(project4, '.dsh', 'reviews');
  writeReview(dir4, 'body-pass.md', report({process: 'PASS', quality: 'UNVERIFIABLE'}) + '# 结论\n\n结论：质量 PASS，所有项通过。\n');
  const bodyPass = spawnSync(process.execPath, [REVIEW_CHECK, '--project', project4], {encoding: 'utf8'});
  assert.equal(bodyPass.status, 1, bodyPass.stdout + bodyPass.stderr);
  assert.match(bodyPass.stderr, /FAIL body-pass\.md: body line \d+: positive quality declaration/);

  const empty = spawnSync(process.execPath, [REVIEW_CHECK, '--project', fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'))], {encoding: 'utf8'});
  assert.equal(empty.status, 0, empty.stdout + empty.stderr);
  assert.match(empty.stderr, /WARN no review directory/);
});

test('plan-review exemption is gate-bound: shape alone, or a wrong name/sha256, is never enough', () => {
  const doc = planReviewDoc;
  // Shape alone (no gate binding) is not an exemption.
  assert.equal(isPlanReviewReport(doc), false);
  // Matching name + sha256 from gate.json planReviews is an exemption.
  assert.equal(isPlanReviewReport(doc, {name: 'plan-evo.md', sha256: sha256(doc)}), true);
  // A binding with a different sha256 is not.
  assert.equal(isPlanReviewReport(doc, {name: 'plan-evo.md', sha256: '0'.repeat(64)}), false);
  // Acceptance front matter is never a plan review, even with a matching binding.
  const mixed = report({process: 'PASS', quality: 'PASS'})
    + '# 结论\n\nverdict: PASS\nreviewedPlanSha256: ' + 'c'.repeat(64) + '\n';
  assert.equal(isPlanReviewReport(mixed, {name: 'mixed.md', sha256: sha256(mixed)}), false);
  // A quoted example inside a fence is not a plan-review declaration.
  const quoted = report({process: 'PASS', quality: 'UNVERIFIABLE'})
    + '# 结论\n\n```text\nverdict: PASS\nreviewedPlanSha256: ' + 'b'.repeat(64) + '\n```\n';
  assert.equal(isPlanReviewReport(quoted, {name: 'quoted.md', sha256: sha256(quoted)}), false);
});

test('review-check skips only plan reviews bound by name + sha256 in gate.json; unbound/forged files fail', () => {
  const planReview = planReviewDoc;
  const boundSha = sha256(planReview);

  // Gate binds plan-evo.md by name + sha256 -> exempt; good.md is still checked.
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'));
  const dir = path.join(project, '.dsh', 'reviews');
  writeReview(dir, 'plan-evo.md', planReview);
  writeReview(dir, 'good.md', report({process: 'PASS', quality: '待用户否决'}));
  writeGate(project, [{path: '.dsh/reviews/plan-evo.md', sha256: boundSha}]);
  const ok = spawnSync(process.execPath, [REVIEW_CHECK, '--project', project], {encoding: 'utf8'});
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.doesNotMatch(ok.stderr, /FAIL plan-evo\.md/);
  assert.match(ok.stdout, /review-check: 1 checked, 1 plan-review skipped, 0 error\(s\)/);
  assert.match(ok.stderr, /WARN .*plan-review file\(s\) skipped/);

  // Forged acceptance.md with the plan-review shape (verdict + 64-hex sha) and
  // body "质量 PASS" but not bound in gate -> errors. A bound filename whose
  // content changed (sha mismatch) is also not exempt.
  const project2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'));
  const dir2 = path.join(project2, '.dsh', 'reviews');
  const forged = '# acceptance report\nverdict: PASS\nreviewedPlanSha256: ' + 'a'.repeat(64) + '\n\n质量 PASS。\n';
  writeReview(dir2, 'acceptance.md', forged);
  writeReview(dir2, 'plan-evo.md', planReview + '\n额外一行（sha 已变）\n');
  writeGate(project2, [{path: '.dsh/reviews/plan-evo.md', sha256: boundSha}]);
  const bad = spawnSync(process.execPath, [REVIEW_CHECK, '--project', project2], {encoding: 'utf8'});
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /FAIL acceptance\.md: no front matter/);
  assert.match(bad.stderr, /FAIL acceptance\.md: body line \d+: positive quality declaration/);
  assert.match(bad.stderr, /FAIL plan-evo\.md: no front matter/);
  assert.match(bad.stdout, /review-check: 2 checked, 0 plan-review skipped, 3 error\(s\)/);

  // Same content/sha but the gate binds a different filename -> name mismatch,
  // not exempt.
  const project3 = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'));
  const dir3 = path.join(project3, '.dsh', 'reviews');
  writeReview(dir3, 'plan-evo.md', planReview);
  writeGate(project3, [{path: '.dsh/reviews/other.md', sha256: boundSha}]);
  const nameMismatch = spawnSync(process.execPath, [REVIEW_CHECK, '--project', project3], {encoding: 'utf8'});
  assert.equal(nameMismatch.status, 1, nameMismatch.stdout + nameMismatch.stderr);
  assert.match(nameMismatch.stderr, /FAIL plan-evo\.md: no front matter/);
  assert.match(nameMismatch.stdout, /0 plan-review skipped/);

  // Missing gate.json -> fail closed, nothing exempt.
  const project4 = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'));
  const dir4 = path.join(project4, '.dsh', 'reviews');
  writeReview(dir4, 'plan-evo.md', planReview);
  const noGate = spawnSync(process.execPath, [REVIEW_CHECK, '--project', project4], {encoding: 'utf8'});
  assert.equal(noGate.status, 1, noGate.stdout + noGate.stderr);
  assert.match(noGate.stderr, /FAIL plan-evo\.md: no front matter/);
  assert.match(noGate.stdout, /0 plan-review skipped/);

  // Unreadable/malformed gate.json -> fail closed, nothing exempt.
  const project5 = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'));
  const dir5 = path.join(project5, '.dsh', 'reviews');
  writeReview(dir5, 'plan-evo.md', planReview);
  fs.mkdirSync(path.join(project5, '.dsh'), {recursive: true});
  fs.writeFileSync(path.join(project5, '.dsh', 'gate.json'), '{not json', 'utf8');
  const badGate = spawnSync(process.execPath, [REVIEW_CHECK, '--project', project5], {encoding: 'utf8'});
  assert.equal(badGate.status, 1, badGate.stdout + badGate.stderr);
  assert.match(badGate.stderr, /FAIL plan-evo\.md: no front matter/);
  assert.match(badGate.stdout, /0 plan-review skipped/);
});

test('acceptance reports named plan-* or mixed with plan-review fields are still checked', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-review-'));
  const dir = path.join(project, '.dsh', 'reviews');
  writeReview(dir, 'plan-fake.md', report({process: 'PASS', quality: 'PASS'}));
  writeReview(dir, 'plan-mixed.md', report({process: 'PASS', quality: 'PASS'})
    + '# 结论\n\nverdict: PASS\nreviewedPlanSha256: ' + 'c'.repeat(64) + '\n');
  writeReview(dir, 'acceptance.md', report({process: 'PASS', quality: 'PASS'}));
  const bad = spawnSync(process.execPath, [REVIEW_CHECK, '--project', project], {encoding: 'utf8'});
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /FAIL plan-fake\.md: verdict\.quality/);
  assert.match(bad.stderr, /FAIL plan-mixed\.md: verdict\.quality/);
  assert.match(bad.stderr, /FAIL acceptance\.md: verdict\.quality/);
  assert.match(bad.stdout, /review-check: 3 checked, 0 plan-review skipped, 3 error\(s\)/);
});
