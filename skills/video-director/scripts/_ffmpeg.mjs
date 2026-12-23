#!/usr/bin/env node
// Single source of truth for ffmpeg/ffprobe binary resolution.
// Priority (same as work/scripts/env-scan.mjs): env.overrides.json > env vars
// > ~/.dsh/machine/env.json snapshot > PATH. All other video-director scripts
// must call ffmpegBin()/ffprobeBin() instead of spawning a bare command.
import fs from 'node:fs';
import path from 'node:path';
import {defaultMachineDir, loadOverrides, isStale} from '../../work/scripts/env-scan.mjs';

const exeName = (name, platform) => (platform === 'win32' ? `${name}.exe` : name);
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/**
 * Resolve a binary path. Pure-ish: pass {env, platform, machineDir} to test.
 * Throws a descriptive error for explicit-source failures; warns once for a
 * stale-but-present snapshot; falls back to PATH (resolved to absolute when
 * possible) and throws an actionable error when nothing is configured.
 */
export function resolve(name, {env = process.env, platform = process.platform, machineDir} = {}) {
  const exe = exeName(name, platform);
  const dir = machineDir || defaultMachineDir(env);
  const warn = (msg) => { try { process.stderr.write(`ffmpeg resolver: ${msg}\n`); } catch {} };
  const failExplicit = (source, p) => {
    throw new Error(`ffmpeg binary from ${source} is not a file: ${p}. Fix the source or remove it to fall back.`);
  };
  const checkExplicit = (p, source) => {
    if (!p) return null;
    // win32: only accept .exe (spawnSync shell:false fails on .cmd/.bat with EINVAL).
    if (platform === 'win32' && !/\.exe$/i.test(p)) {
      throw new Error(`ffmpeg binary from ${source} must be a .exe on Windows, got: ${p}`);
    }
    if (!isFile(p)) failExplicit(source, p);
    return p;
  };
  const joinDir = (d, source) => {
    if (!d) return null;
    const p = path.join(d, exe);
    return checkExplicit(p, source);
  };

  // 1) overrides (explicit, live)
  const {data: overrides} = loadOverrides(path.join(dir, 'env.overrides.json'));
  if (overrides) {
    const direct = overrides[name] || overrides[exe];
    if (direct) return checkExplicit(direct, 'env.overrides.json');
    if (overrides.ffmpegDir) {
      const p = joinDir(overrides.ffmpegDir, 'env.overrides.json ffmpegDir');
      if (p) return p;
    }
  }

  // 2) env vars (explicit, live)
  if (name === 'ffprobe') {
    const fp = checkExplicit(env.FFPROBE_PATH, 'FFPROBE_PATH');
    if (fp) return fp;
  }
  // FFMPEG_PATH may be a directory (env-scan.mjs:139-152) or an exe path.
  let envPath = null;
  if (env.FFMPEG_PATH) {
    if (isDir(env.FFMPEG_PATH)) envPath = joinDir(env.FFMPEG_PATH, 'FFMPEG_PATH');
    else envPath = checkExplicit(env.FFMPEG_PATH, 'FFMPEG_PATH');
  }
  if (envPath) {
    if (name === 'ffprobe') {
      // mirror env-scan.mjs: FFMPEG_PATH may point to ffmpeg; ffprobe is its sibling.
      const sibling = path.join(path.dirname(envPath), exeName('ffprobe', platform));
      if (isFile(sibling)) return sibling;
      throw new Error(`FFMPEG_PATH points to ffmpeg but sibling ffprobe not found: ${sibling}. Set FFPROBE_PATH.`);
    }
    return envPath;
  }
  const envDir = joinDir(env.ZSKILL_FFMPEG_DIR, 'ZSKILL_FFMPEG_DIR');
  if (envDir) return envDir;

  // 3) snapshot (env.json) — stale but present is usable with a warning.
  try {
    const snap = JSON.parse(fs.readFileSync(path.join(dir, 'env.json'), 'utf8'));
    const tool = snap.tools?.[name];
    if (tool?.available && tool.path && isFile(tool.path)) {
      if (isStale(snap)) warn(`env.json snapshot is stale (generatedAt ${snap.generatedAt}); using path anyway. Refresh with env-scan.mjs --write.`);
      return tool.path;
    }
  } catch {}

  // 4) PATH fallback — resolve to absolute so callers get a stable path.
  const found = which(name, env, platform);
  if (found) return found;

  throw new Error(
    `${name} not found. Set FFMPEG_PATH (and FFPROBE_PATH) or write ~/.dsh/machine/env.overrides.json, ` +
    `or run: node <work>/scripts/env-scan.mjs --write --ffmpeg <path> --ffprobe <path>`,
  );
}

function which(name, env, platform) {
  const pathenv = env.PATH || env.Path || '';
  // Only .exe: .cmd/.bat fail under spawnSync(shell:false) with EINVAL.
  const names = platform === 'win32' ? [name + '.exe'] : [name];
  for (const d of pathenv.split(path.delimiter)) {
    if (!d) continue;
    for (const n of names) {
      const p = path.join(d, n);
      if (isFile(p)) return p;
    }
  }
  return null;
}

let _ffmpeg, _ffprobe;
export const ffmpegBin = () => (_ffmpeg ||= resolve('ffmpeg'));
export const ffprobeBin = () => (_ffprobe ||= resolve('ffprobe'));

// CLI: node _ffmpeg.mjs --print ffmpeg|ffprobe  (used by the Python bridge).
// Detect by the --print flag itself: comparing process.argv[1] to import.meta.url
// breaks when the script is reached through a Junction/symlink (paths differ).
{
  const i = process.argv.indexOf('--print');
  if (i >= 0) {
    const which = process.argv[i + 1];
    if (which === 'ffmpeg' || which === 'ffprobe') {
      try { process.stdout.write((which === 'ffmpeg' ? ffmpegBin() : ffprobeBin()) + '\n'); }
      catch (e) { process.stderr.write(String(e.message || e) + '\n'); process.exitCode = 1; }
    } else {
      process.stderr.write('usage: node _ffmpeg.mjs --print ffmpeg|ffprobe\n');
      process.exitCode = 2;
    }
  }
  // No --print flag: this module was imported; do nothing (never set exitCode).
}
