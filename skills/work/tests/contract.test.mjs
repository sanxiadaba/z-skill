import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// All reads are lazy (inside tests): no module-load-time file reads, so deleting
// a file yields a normal per-test failure, never a whole-suite crash.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => readFileSync(path.join(repo, rel), 'utf8');
const exists = (rel) => existsSync(path.join(repo, rel));
const bytes = (rel) => statSync(path.join(repo, rel)).size;
const skillDirs = () => readdirSync(path.join(repo, 'skills'), { withFileTypes: true })
  .filter((d) => d.isDirectory()).map((d) => d.name);

test('work kernel exists, stays within budget, and keeps numbered sections', () => {
  assert.ok(exists('skills/work/SKILL.md'), 'work kernel missing');
  const n = bytes('skills/work/SKILL.md');
  assert.ok(n <= 10000, `work kernel is ${n} bytes, over 10,000`);
  const text = read('skills/work/SKILL.md');
  const sections = (text.match(/^## \d+\. /gm) || []).length;
  assert.ok(sections >= 3, `work kernel has only ${sections} numbered sections (need >=3)`);
  assert.match(text, /^name: work/m, 'work kernel missing frontmatter name');
});

test('every skill directory has a SKILL.md with valid frontmatter', () => {
  for (const name of skillDirs()) {
    const rel = `skills/${name}/SKILL.md`;
    assert.ok(exists(rel), `skill ${name} missing SKILL.md`);
    const text = read(rel);
    assert.match(text, /^name:\s*\S+/m, `${rel} missing frontmatter name`);
    assert.match(text, /^description:\s*\S+/m, `${rel} missing frontmatter description`);
  }
});

test('core work scripts and tests exist (core file existence guard)', () => {
  for (const rel of [
    'skills/work/scripts/facts.mjs',
    'skills/work/scripts/net.mjs',
    'skills/work/scripts/env-scan.mjs',
    'skills/work/tests/facts.test.mjs',
    'skills/work/tests/network.test.mjs',
    'skills/work/tests/context.test.mjs',
    'skills/work/tests/contract.test.mjs',
  ]) {
    assert.ok(exists(rel), `core work file missing: ${rel}`);
  }
});

test('public docs carry no private host facts or local absolute paths', () => {
  // Generic-library guard: no machine-specific paths, ports, or credentials in
  // committed text. Patterns mirror scripts/doctor.ps1 private mode.
  {
    const forbidden = [
      /[A-Za-z]:\\Users\\/,
      /[A-Za-z]:\\(?:software|repo|test|work)\\/,
      // Built at runtime so the guard's own source never contains the literal
      // tokens it scans for (no private facts in public guard code).
      new RegExp('D:' + '\\\\' + '\u0042\u7ad9\u89c6\u9891'),
      new RegExp('Space' + 'Frp'),
      new RegExp(('id_' + 'rsa') + '|' + ('id_' + 'ed' + '25519')),
    ];
    const dirs = ['skills', 'dsh', 'rules', 'scripts']; // evolution/events is archived history, not public product docs
    const files = [];
    const walk = (d) => {
      for (const e of readdirSync(path.join(repo, d), { withFileTypes: true })) {
        if (e.name === '.venv' || e.name === 'node_modules' || e.name === '__pycache__' || e.name === '.git') continue;
        const rel = `${d}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (/\.(md|ps1|mjs|js|json|py|yml|yaml|ts|tsx)$/.test(e.name)) files.push(rel);
      }
    };
    for (const d of dirs) if (exists(d)) walk(d);
    files.push('README.md', 'install.ps1', 'uninstall.ps1');
    for (const rel of files) {
      if (!exists(rel)) continue;
      if (rel.endsWith('contract.test.mjs')) continue; // guard code itself contains the patterns
      const text = read(rel);
      for (const re of forbidden) {
        const m = text.match(re);
        assert.ok(!m, `${rel} leaks private host fact: ${m?.[0]}`);
      }
    }
  }
});

test('contract test is wired into doctor and CI', () => {
  assert.ok(read('scripts/doctor.ps1').includes('contract.test.mjs'), 'doctor must require contract.test.mjs');
  assert.ok(read('.github/workflows/skill-check.yml').includes('contract.test.mjs'), 'CI must run contract.test.mjs');
});
