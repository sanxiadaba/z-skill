import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => readFileSync(path.join(repo, rel), 'utf8');
const work = read('skills/work/SKILL.md');
const agents = read('rules/AGENTS.md');
const dsh = read('skills/work/references/dsh.md');
const readme = read('README.md');
const comparison = read('COMPARISON.md');
const doctor = read('scripts/doctor.ps1');
const ci = read('.github/workflows/skill-check.yml');

test('work kernel stays within 10KB and keeps six sections', () => {
  const bytes = statSync(path.join(repo, 'skills/work/SKILL.md')).size;
  assert.ok(bytes <= 10000, `work kernel is ${bytes} bytes, over 10,000`);
  for (const n of [1, 2, 3, 4, 5, 6]) {
    assert.match(work, new RegExp(`^## ${n}\\. `, 'm'), `missing section ${n}`);
  }
});

test('work kernel contains the P27 close-out and user-asset contract', () => {
  for (const phrase of [
    '收口：彻底/全部/所有时穷尽授权内可做项',
    '有独立可做项不得因阻塞结束',
    '真缺信息/权限/物理动作才一次一问',
    '不得把可问/可做项写成后续/建议/边界',
    '最终回复逐条正面回答',
    '完工审同时审最终回复',
    '不得擅自停用/删除/改现有服务、隧道、配置、数据',
    '用户说“都要打开”即硬约束',
  ]) {
    assert.ok(work.includes(phrase), `work kernel missing: ${phrase}`);
  }
});

test('work kernel keeps key old invariants after compression', () => {
  for (const phrase of [
    '执行须明确执行请求',
    '门约束交付物',
    '无独立能力＝blocked',
    '不自审冒充',
    'done＝成功标准逐项有证据',
    '触发即记',
  ]) {
    assert.ok(work.includes(phrase), `work kernel lost invariant: ${phrase}`);
  }
});

test('AGENTS allows cross-machine only on user authorization and protects user assets', () => {
  assert.ok(!agents.includes('不做跨机'), 'AGENTS still contains unconditional no-cross-machine rule');
  assert.ok(agents.includes('仅在用户明确授权、或用户已定任务范围内的必要操作可跨机/远程'));
  assert.ok(agents.includes('不得擅自停用/删除/改用户现有服务/隧道/配置/数据'));
  assert.ok(agents.includes('不接 MCP'));
});

test('AGENTS and dsh reference carry the encoding rule', () => {
  assert.match(agents, /编码：中文\/远程输出必须显式 UTF-8/);
  assert.ok(agents.includes('发现乱码立即重读并修正'));
  for (const phrase of ['-Encoding UTF8', '$OutputEncoding', '[Console]::OutputEncoding', 'chcp 65001', '发现乱码']) {
    assert.ok(dsh.includes(phrase), `dsh.md missing encoding detail: ${phrase}`);
  }
});

test('public docs no longer claim unconditional no-cross-machine', () => {
  assert.ok(!readme.includes('不做跨机'));
  assert.ok(!comparison.includes('不跨机、不依赖云端'));
  assert.ok(readme.includes('默认不跨机'));
  assert.ok(comparison.includes('默认不跨机'));
});

test('contract test is wired into doctor required files and CI', () => {
  assert.ok(doctor.includes("'skills\\work\\tests\\contract.test.mjs'"));
  assert.ok(ci.includes('node .\\skills\\work\\tests\\contract.test.mjs'));
  assert.ok(doctor.includes("'不做跨机'"));
});
