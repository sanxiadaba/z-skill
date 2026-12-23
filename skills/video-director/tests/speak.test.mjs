import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {checkSpeech, loadPolyphones} from '../scripts/_speech.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(here, '..');
const SPEAK = path.join(SKILL, 'scripts', 'speak.mjs');
const polyphones = loadPolyphones();

const line = (over = {}) => ({id: 'n01', sec: 0, gap: 0.4, text: '文本。', read: '文本。', ...over});

test('high-risk polyphone word is error until read locks it with a homophone', () => {
  const bad = checkSpeech([line({text: '编译器会直接报重复定义。', read: '编译器会直接报重复定义。'})], {polyphones});
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0], /重复/);
  assert.match(bad.errors[0], /chóng/);
  const good = checkSpeech([line({text: '编译器会直接报重复定义。', read: '编译器会直接报虫复定义。'})], {polyphones});
  assert.deepEqual(good.errors, []);
});

test('stable polyphone word is warning only (not a blanket ban)', () => {
  const r = checkSpeech([line({text: '第一个参数是数组。', read: '第一个参数是数组。'})], {polyphones});
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => /参数/.test(w)));
  assert.ok(r.warnings.some((w) => /数组/.test(w)));
  // Pronunciation warnings are structured so check.mjs can require a
  // locked/justified record instead of silently ignoring them.
  assert.ok(r.warningItems.some((w) => w.kind === 'polyphone' && w.id === 'n01' && w.word === '参数'));
  assert.ok(r.warningItems.some((w) => w.kind === 'polyphone' && w.word === '数组'));
});

test('template narration has zero speech errors', () => {
  const narration = JSON.parse(fs.readFileSync(path.join(SKILL, 'template/src/data/narration.json'), 'utf8'));
  const r = checkSpeech(narration, {polyphones});
  assert.deepEqual(r.errors, []);
});

test('acronyms, dotted terms, digits and symbols in read must be spelled out', () => {
  const bad = checkSpeech([line({
    text: '在本机 GCC 13.3 上，%d 是占位符。',
    read: '在本机 GCC 13.3 上，%d 是占位符。',
  })], {polyphones});
  assert.ok(bad.errors.some((e) => /GCC/.test(e)));
  assert.ok(bad.errors.some((e) => /13|1|3/.test(e)));
  assert.ok(bad.errors.some((e) => /%/.test(e)));
  const good = checkSpeech([line({
    text: '在本机 GCC 13.3 上，%d 是占位符。',
    read: '在本机 G C C 十三点三上，百分号 d 是占位符。',
  })], {polyphones});
  assert.deepEqual(good.errors, []);
});

test('pipe splits sequential subtitle cues, not two on-screen lines', () => {
  const ok = checkSpeech([line({
    text: '第一段结束，|第二段开始。',
    read: '第一段结束，|第二段开始。',
  })], {polyphones});
  assert.deepEqual(ok.errors, []);
  const mismatch = checkSpeech([line({
    text: '第一段，|第二段。',
    read: '第一段，第二段。',
  })], {polyphones});
  assert.ok(mismatch.errors.some((e) => /'\|' count differs/.test(e)));
});

test('subtitle typography: ASCII punctuation, leading punctuation, spacing, split warning', () => {
  const r = checkSpeech([
    line({id: 'n01', text: '第一段没有标点就切开|第二段开始。', read: '第一段没有标点就切开|第二段开始。'}),
    line({id: 'n02', text: '这一句,用了半角逗号。', read: '这一句，用了半角逗号。'}),
    line({id: 'n03', text: '，开头就是标点。', read: '，开头就是标点。'}),
    line({id: 'n04', text: 'C语言很好。', read: 'C 语言很好。'}),
  ], {polyphones});
  assert.ok(r.warnings.some((w) => /n01/.test(w) && /切点/.test(w)));
  assert.ok(r.errors.some((e) => /n02/.test(e) && /半角标点/.test(e)));
  assert.ok(r.errors.some((e) => /n03/.test(e) && /标点开头/.test(e)));
  assert.ok(r.warnings.some((w) => /n04/.test(w) && /空格/.test(w)));
});

test('lowercase code identifiers and acronyms in read must be spelled out', () => {
  const bad = checkSpeech([line({
    text: '参数 argc 和 argv 交给 printf，API 读 utf 文件。',
    read: '参数 argc 和 argv 交给 printf，API 读 utf 文件。',
  })], {polyphones});
  for (const token of ['argc', 'argv', 'printf', 'API', 'utf']) {
    assert.ok(bad.errors.some((e) => e.includes(`「${token}」`)), `missing error for ${token}`);
  }
  const good = checkSpeech([line({
    text: '参数 argc 和 argv 交给 printf，API 读 utf 文件。',
    read: '参数 a r g c 和 a r g v 交给 p r i n t f，A P I 读 u t f 文件。',
  })], {polyphones});
  assert.deepEqual(good.errors, []);
  // Plain English words stay allowed: TTS reads them as English, narration stays natural.
  const words = checkSpeech([line({
    text: 'Hello World，return 0，main 和 int。',
    read: 'Hello World，return 零，main 和 int。',
  })], {polyphones});
  assert.deepEqual(words.errors, []);
  // Mixed-case / underscore identifiers are flagged even when not in the token list.
  const mixed = checkSpeech([line({text: '看这个值。', read: '看这个 EXIT_SUCCESS 和 int32_t 值。'})], {polyphones});
  assert.ok(mixed.errors.some((e) => e.includes('EXIT_SUCCESS')));
  assert.ok(mixed.errors.some((e) => e.includes('int32_t')));
});

test('polyphone dictionary covers common CS words (integer/command line/line break)', () => {
  const r = checkSpeech([line({
    text: '命令行、换行、整数和个数都要读对。',
    read: '命令行、换行、整数和个数都要读对。',
  })], {polyphones});
  assert.ok(r.errors.some((e) => e.includes('命令行') && /háng/.test(e)));
  assert.ok(r.errors.some((e) => e.includes('换行') && /háng/.test(e)));
  assert.ok(r.warnings.some((w) => w.includes('整数')));
  assert.ok(r.warnings.some((w) => w.includes('个数')));
});

test('speak.mjs CLI fails bad narration and passes good narration (JSON output)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-speak-'));
  fs.mkdirSync(path.join(tmp, 'src/data'), {recursive: true});
  const run = (lines) => {
    fs.writeFileSync(path.join(tmp, 'src/data/narration.json'), JSON.stringify(lines, null, 2), 'utf8');
    return spawnSync(process.execPath, [SPEAK, '--project', tmp, '--json'], {encoding: 'utf8'});
  };
  const bad = run([line({text: '报重复定义。', read: '报重复定义。'})]);
  assert.equal(bad.status, 1, bad.stderr);
  const parsed = JSON.parse(bad.stdout);
  assert.ok(parsed.errors.length >= 1);
  const good = run([line({text: '报重复定义。', read: '报虫复定义。'})]);
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(good.stdout).errors, []);
});
