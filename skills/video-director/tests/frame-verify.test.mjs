import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {STATIC_HINT_THRESHOLDS, isGrayLiteral, parseCssColor, scanStaticHints} from '../scripts/_static-hints.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(here, '..');
const SCRIPTS = path.join(SKILL, 'scripts');
const CHECK = path.join(SCRIPTS, 'check.mjs');
const FRAME_VERIFY = path.join(SCRIPTS, 'frame-verify.mjs');
const python = process.platform === 'win32' ? 'python' : 'python3';

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, content, 'utf8');
};

// ---- B1: source static hints (fixtures, warning only) ----------------------

test('B1 static hints: small text/subtitle constants, lineNumbers, gray text -> warnings', () => {
  const sources = [
    {
      rel: 'src/scenes/Scene.tsx',
      text: `const F = {mono: 'monospace'};
export const A = () => <pre style={{fontFamily: F.mono, fontSize: 18}} lineNumbers={true}>x</pre>;
export const B = () => <p style={{fontSize: 14, color: '#777777'}}>annotation</p>;
`,
    },
  ];
  const result = scanStaticHints({sources, subtitleSize: 28});
  const text = result.warnings.join('\n');
  assert.match(text, /960: lineNumbers is switched on/);
  assert.match(text, /code\/terminal font size below 24px/);
  assert.match(text, /readable text font size below 24px/);
  assert.match(text, /hard-coded mid-tone gray text color/);
  assert.match(text, /subtitle\.fontSize 28px is below 36px/);
  assert.match(text, /empirical\/adjustable, not an aesthetic hard rule/);
  assert.equal(STATIC_HINT_THRESHOLDS.minReadTextPx, 24);
  assert.equal(STATIC_HINT_THRESHOLDS.minSubtitlePx, 36);
});

test('B1 static hints: normal source has no hints; lineNumbers={false} is allowed', () => {
  const sources = [
    {
      rel: 'src/scenes/Scene.tsx',
      text: `const F = {mono: 'monospace'};
export const A = () => <pre style={{fontFamily: F.mono, fontSize: 30}} lineNumbers={false}>x</pre>;
export const B = () => <p style={{fontSize: 48, color: '#111111'}}>title</p>;
`,
    },
  ];
  const result = scanStaticHints({sources, subtitleSize: 46});
  assert.deepEqual(result.warnings, []);
});

test('B1 static hints: color parsing distinguishes gray mid-tone from dark/brand colors', () => {
  assert.deepEqual(parseCssColor('#fff'), {r: 1, g: 1, b: 1, a: 1});
  assert.deepEqual(parseCssColor('rgba(255, 255, 255, 0.5)'), {r: 1, g: 1, b: 1, a: 0.5});
  assert.equal(isGrayLiteral('#8a8a8a'), true);
  assert.equal(isGrayLiteral('rgb(120, 120, 120)'), true);
  assert.equal(isGrayLiteral('#111111'), false, 'near-black is not mid-tone gray');
  assert.equal(isGrayLiteral('#d9480f'), false, 'brand orange is not gray');
});

test('B1 static hints are wired into check.mjs as warnings only (status 0)', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-frame-b1-'));
  write(path.join(project, 'project.json'), JSON.stringify({title: 't', fps: 30, subtitle: {fontSize: 46}, mix: {bgmFile: ''}, publish: {chapters: []}}, null, 2));
  write(path.join(project, 'src/data/timeline.json'), 'null\n');
  write(path.join(project, 'src/data/narration.json'), JSON.stringify([{id: 'n01', sec: 0, text: '第一句。', read: '第一句。', gap: 0.5}], null, 2));
  write(path.join(project, 'src/scenes/Scene.tsx'), `const F = {mono: 'monospace'};
export const A = () => <pre style={{fontFamily: F.mono, fontSize: 18}} lineNumbers={true}>x</pre>;
export const B = () => <p style={{fontSize: 14, color: '#777777'}}>annotation</p>;
`);
  const r = spawnSync(process.execPath, [CHECK, '--project', project, '--no-tsc'], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /WARN 960: lineNumbers is switched on/);
  assert.match(r.stderr, /WARN 960: readable text font size below 24px/);
  assert.match(r.stderr, /WARN 960: hard-coded mid-tone gray text color/);
});

// ---- B2: Pillow pixel proxy (fixtures; normal frame has no signal) ---------

const hasPillow = spawnSync(python, ['-c', 'import PIL'], {encoding: 'utf8'}).status === 0;

const makeFrames = (dir) => {
  const code = `
import sys
from PIL import Image, ImageDraw
d = sys.argv[1]
Image.new('RGB', (960, 540), (128, 128, 128)).save(d + '/solid.png')
im = Image.new('RGB', (960, 540), (128, 128, 128))
px = im.load()
for x in range(960):
    for y in range(540):
        v = 124 if (x // 40) % 2 == 0 else 132
        px[x, y] = (v, v, v)
im.save(d + '/low.png')
im = Image.new('RGB', (960, 540), (245, 242, 235))
dr = ImageDraw.Draw(im)
dr.rectangle([80, 80, 880, 460], fill=(30, 35, 45))
dr.rectangle([160, 160, 520, 260], fill=(220, 90, 40))
dr.rectangle([160, 300, 700, 380], fill=(240, 220, 80))
im.save(d + '/normal.png')
`;
  const r = spawnSync(python, ['-c', code, dir], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stdout + r.stderr);
};

test('B2 frame-verify: solid -> blank proxy signal, low contrast -> contrast signal, normal -> no signal', {skip: hasPillow ? false : 'Pillow not installed'}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-frame-b2-'));
  makeFrames(dir);
  const r = spawnSync(process.execPath, [FRAME_VERIFY, '--dir', dir, '--json'], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const results = JSON.parse(r.stdout);
  const byName = Object.fromEntries(results.map((x) => [path.basename(x.image), x]));
  assert.ok(byName['solid.png'].signals.includes('blank-or-pure-color'));
  assert.ok(byName['low.png'].signals.includes('low-overall-contrast'));
  assert.deepEqual(byName['normal.png'].signals, []);
  assert.equal(byName['normal.png'].width, 960);
  assert.equal(byName['normal.png'].height, 540);
  assert.equal(byName['normal.png'].proxy, true);
  assert.equal(byName['normal.png'].perElement, false);
});

test('B2 frame-verify: human output labels proxy / not-per-element and never claims PASS', {skip: hasPillow ? false : 'Pillow not installed'}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-frame-b2-'));
  makeFrames(dir);
  const r = spawnSync(process.execPath, [FRAME_VERIFY, '--image', path.join(dir, 'normal.png')], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PROXY signal only/);
  assert.match(r.stdout, /not per-element/);
  assert.match(r.stdout, /UNVERIFIABLE/);
  assert.match(r.stdout, /no proxy signal detected/);
  assert.doesNotMatch(r.stdout, /\bPASS\b/);
});

test('B2 frame-verify: missing directory fails with a clear usage error', () => {
  const r = spawnSync(process.execPath, [FRAME_VERIFY, '--dir', path.join(os.tmpdir(), 'vd-frame-nope')], {encoding: 'utf8'});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /directory not found/);
});
