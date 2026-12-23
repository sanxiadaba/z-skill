#!/usr/bin/env node
// Video-specific environment probe on top of the shared work env snapshot.
// Reuses work/env-scan.mjs exports (defaultMachineDir / loadOverrides / isStale)
// and the video ffmpeg resolver; probes ffmpeg/ffprobe and Python TTS packages.
//   node env-video.mjs [--json] [--machine-dir <dir>] [--python <cmd>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {defaultMachineDir, loadOverrides, isStale} from '../../work/scripts/env-scan.mjs';
import {resolve as resolveFfmpeg} from './_ffmpeg.mjs';
import {parseArgs} from './_util.mjs';

const S = path.dirname(fileURLToPath(import.meta.url));
const TTS_PACKAGES = ['edge_tts', 'numpy', 'scipy', 'PIL'];

function pythonCandidates(explicit, env) {
  const list = explicit ? [explicit] : (process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python']);
  return list.filter(Boolean);
}

function probePythonPackages(python, env) {
  const out = {};
  const cmd = process.platform === 'win32' && python === 'py' ? ['py', '-3'] : [python];
  const code = `import importlib.util,json;print(json.dumps({n:bool(importlib.util.find_spec(n)) for n in ${JSON.stringify(TTS_PACKAGES)}}))`;
  const r = spawnSync(cmd[0], [...cmd.slice(1), '-c', code], {encoding: 'utf8', timeout: 15000, env});
  if (r.status === 0) {
    try {
      const found = JSON.parse(r.stdout.trim());
      for (const n of TTS_PACKAGES) out[n] = {available: Boolean(found[n])};
      return out;
    } catch { /* fall through to error */ }
  }
  const reason = (r.error?.message || r.stderr || r.stdout || `exit ${r.status}`).trim().split(/\r?\n/)[0];
  for (const n of TTS_PACKAGES) out[n] = {available: false, reason};
  return out;
}

function probePython(env, explicit) {
  for (const candidate of pythonCandidates(explicit, env)) {
    const args = candidate === 'py' ? ['-3', '--version'] : ['--version'];
    const r = spawnSync(candidate, args, {encoding: 'utf8', timeout: 8000, env});
    if (r.status === 0 && /python/i.test(`${r.stdout || ''}${r.stderr || ''}`)) {
      const version = (`${r.stdout || ''}${r.stderr || ''}`.match(/Python\s+([\d.]+)/i) || [])[1] || '';
      return {command: candidate === 'py' ? 'py -3' : candidate, version, packages: probePythonPackages(candidate, env)};
    }
  }
  return {command: null, version: '', packages: probePythonPackages(pythonCandidates(explicit, env)[0] || 'python', env)};
}

function probeFfmpeg(name, env, machineDir) {
  try {
    const bin = resolveFfmpeg(name, {env, platform: process.platform, machineDir});
    return {available: true, path: bin, source: 'resolver'};
  } catch (e) {
    return {available: false, reason: e.message};
  }
}

function envVideo(options = {}) {
  const env = options.env || process.env;
  const machineDir = options.machineDir || defaultMachineDir(env);
  const overrides = loadOverrides(path.join(machineDir, 'env.overrides.json'));
  const basePath = path.join(machineDir, 'env.json');
  let base = null;
  let baseError = null;
  if (fs.existsSync(basePath)) {
    try { base = JSON.parse(fs.readFileSync(basePath, 'utf8')); }
    catch (e) { baseError = `cannot parse ${basePath}: ${e.message}`; }
  }
  const warnings = [];
  if (overrides.warning) warnings.push(overrides.warning);
  if (baseError) warnings.push(baseError);
  const stale = base ? isStale(base) : true;

  const ffmpeg = probeFfmpeg('ffmpeg', env, machineDir);
  const ffprobe = probeFfmpeg('ffprobe', env, machineDir);
  const python = probePython(env, options.python);
  const tts = {
    edgeTts: python.packages.edge_tts || {available: false},
    numpy: python.packages.numpy || {available: false},
    scipy: python.packages.scipy || {available: false},
    pillow: python.packages.PIL || {available: false},
  };
  const ready = ffmpeg.available && ffprobe.available && python.command &&
    Object.values(tts).every((p) => p.available);

  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    base: base ? {generatedAt: base.generatedAt || null, staleAfter: base.staleAfter || null} : null,
    stale,
    ffmpeg,
    ffprobe,
    python: {command: python.command, version: python.version},
    tts,
    ready,
    warnings,
  };
}

function formatHuman(s) {
  const lines = [];
  lines.push(`env-video ${s.generatedAt} (base stale: ${s.stale})`);
  lines.push(`ffmpeg: ${s.ffmpeg.available ? s.ffmpeg.path : `unavailable (${s.ffmpeg.reason})`}`);
  lines.push(`ffprobe: ${s.ffprobe.available ? s.ffprobe.path : `unavailable (${s.ffprobe.reason})`}`);
  lines.push(`python: ${s.python.command || 'not found'}${s.python.version ? ` ${s.python.version}` : ''}`);
  for (const [k, v] of Object.entries(s.tts)) lines.push(`  ${k}: ${v.available ? 'available' : `missing${v.reason ? ` (${v.reason})` : ''}`}`);
  lines.push(`ready: ${s.ready}`);
  for (const w of s.warnings) lines.push(`WARN: ${w}`);
  return lines.join('\n');
}

const a = parseArgs();
const machineDir = a['machine-dir'] ? path.resolve(String(a['machine-dir'])) : defaultMachineDir(process.env);
const snapshot = envVideo({env: process.env, machineDir, python: a.python ? String(a.python) : undefined});
if (a.json) console.log(JSON.stringify(snapshot, null, 2));
else console.log(formatHuman(snapshot));
