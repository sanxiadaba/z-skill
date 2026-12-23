import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(here, '..');
const read = (rel) => fs.readFileSync(path.join(SKILL, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(SKILL, rel));

// Migrated from skills/work/tests/contract.test.mjs so the work tree can be
// free of video terms. Every script that spawns ffmpeg/ffprobe must resolve the
// binary through scripts/_ffmpeg.mjs (single point of resolution).
test('video scripts resolve ffmpeg via the single helper, never bare calls', () => {
  const mustUseHelper = ['_guard.mjs', 'mux.mjs', 'publish.mjs', 'review-kit.mjs', 'mix.py', 'tts.py', 'tests/publish.test.mjs'];
  for (const name of mustUseHelper) {
    const rel = name.startsWith('tests/') ? name : `scripts/${name}`;
    if (!exists(rel)) continue;
    const text = read(rel);
    assert.ok(text.includes('_ffmpeg'), `${name} must import the ffmpeg resolver`);
    assert.ok(
      !/spawnSync\(['"](ffmpeg|ffprobe)['"]|\[["'](ffmpeg|ffprobe)["']/.test(text),
      `${name} still spawns a bare ffmpeg/ffprobe`,
    );
  }
  assert.ok(exists('scripts/_ffmpeg.mjs'), 'missing _ffmpeg.mjs resolver');
});
