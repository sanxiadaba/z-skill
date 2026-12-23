#!/usr/bin/env node
// Machine environment snapshot for z-skill (Node 22 built-ins only).
//
// Writes a timestamped snapshot (default ~/.dsh/machine/env.json) so new
// sessions/subagents can read known facts instead of re-probing the same tools.
// No network, no global config changes, no credentials, bounded command timeouts.
//
// CLI:
//   node env-scan.mjs [--json] [--write] [--out <path>]
//                     [--overrides <path>] [--no-wsl] [--stale-days <n>]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {detectProxy, sanitizeDetection} from './net.mjs';

export const SCHEMA = 1;
export const SNAPSHOT_VERSION = 1;
export const DEFAULT_STALE_DAYS = 7;

const defaultRunner = (cmd, args, options = {}) => {
  const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(cmd));
  const quote = (arg) => {
    const s = String(arg);
    if (!/[\s"&|<>^()%!]/.test(s)) return s;
    return `"${s.replace(/"/g, '\\"')}"`;
  };
  const r = isCmd
    ? spawnSync(`${quote(cmd)} ${args.map(quote).join(' ')}`, [], {
        encoding: 'utf8',
        windowsHide: true,
        shell: true,
        timeout: options.timeoutMs || 8000,
        env: options.env || process.env,
      })
    : spawnSync(cmd, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: options.timeoutMs || 8000,
        env: options.env || process.env,
      });
  return {
    status: r.status,
    stdout: typeof r.stdout === 'string' ? r.stdout : String(r.stdout ?? ''),
    stderr: typeof r.stderr === 'string' ? r.stderr : String(r.stderr ?? ''),
    error: r.error ? r.error.message : null,
  };
};

export function defaultMachineDir(env = process.env) {
  const home = env.DSH_HOME || path.join(env.USERPROFILE || env.HOME || os.homedir(), '.dsh');
  return path.join(home, 'machine');
}

export function loadOverrides(file) {
  if (!file) return {data: {}, warning: null};
  if (!fs.existsSync(file)) return {data: {}, warning: null};
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return {data: {}, warning: `overrides ${file} must be a JSON object; ignored`};
    }
    return {data, warning: null};
  } catch (e) {
    return {data: {}, warning: `cannot parse overrides ${file}: ${e.message}; ignored`};
  }
}

function parseFirstLine(text) {
  return String(text ?? '').split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '';
}

function firstMatch(text, regex, fallback = '') {
  const m = String(text ?? '').match(regex);
  return m ? m[1] : fallback;
}

function whichTool(name, {platform, runner, env}) {
  if (platform === 'win32') {
    const r = runner('where', [name], {env, timeoutMs: 5000});
    if (r.status !== 0) return null;
    const lines = String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return lines.find((l) => /\.(exe|cmd|bat|com)$/i.test(l)) || lines[0] || null;
  }
  const r = runner('sh', ['-c', `command -v ${name}`], {env, timeoutMs: 5000});
  if (r.status !== 0) return null;
  return String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null;
}

function runVersion(exe, args, {runner, env, timeoutMs = 8000}) {
  return runner(exe, args, {env, timeoutMs});
}

function makeTool({available, version, command, toolPath, source, reason}) {
  const out = {available: Boolean(available), source: source || 'missing'};
  if (version) out.version = version;
  if (command) out.command = command;
  if (toolPath) out.path = toolPath;
  if (reason) out.reason = reason;
  return out;
}

function probeFromPath(name, {platform, runner, env, versionArgs, parse}) {
  const found = whichTool(name, {platform, runner, env});
  if (!found) return makeTool({available: false, source: 'missing', reason: 'not found on PATH'});
  const r = runVersion(found, versionArgs, {runner, env});
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  if (r.status !== 0) {
    return makeTool({available: false, command: found, toolPath: found, source: 'PATH', reason: r.error || parseFirstLine(text) || `exit ${r.status}`});
  }
  return makeTool({available: true, version: parse(text), command: found, toolPath: found, source: 'PATH'});
}

function pythonCandidates(platform) {
  return platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
}

function scanPython({platform, runner, env}) {
  for (const candidate of pythonCandidates(platform)) {
    const found = whichTool(candidate, {platform, runner, env});
    if (!found) continue;
    const args = candidate === 'py' ? ['-3', '--version'] : ['--version'];
    const r = runVersion(found, args, {runner, env});
    const text = `${r.stdout || ''}\n${r.stderr || ''}`;
    if (r.status === 0 && /python/i.test(text)) {
      const version = firstMatch(text, /Python\s+([\d.]+)/i, parseFirstLine(text));
      return {found, version, candidate};
    }
  }
  return null;
}

function scanWsl({runner, env}) {
  const list = runner('wsl', ['-l', '-q'], {env, timeoutMs: 8000});
  if (list.status !== 0) return {available: false, reason: 'wsl not available or not responding'};
  const distros = String(list.stdout || '')
    .replace(/\u0000/g, '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!distros.length) return {available: false, reason: 'no WSL distributions found'};
  const distro = distros[0];
  const probe = runner('wsl', ['-d', distro, '--', 'bash', '-lc', 'gcc --version | head -1; node --version'], {env, timeoutMs: 8000});
  if (probe.status !== 0) {
    return {available: false, distro, reason: probe.error || parseFirstLine(probe.stderr) || `exit ${probe.status}`};
  }
  const lines = String(probe.stdout || '').replace(/\u0000/g, '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const gccLine = lines.find((l) => /gcc/i.test(l)) || '';
  const nodeLine = lines.find((l) => /^v?\d+\.\d+/.test(l)) || '';
  return {
    available: true,
    distro,
    gcc: gccLine ? {available: true, version: firstMatch(gccLine, /gcc(?:\.exe)?\s+\([^)]*\)\s+([\d.]+)/i, gccLine)} : {available: false, reason: 'gcc not found in WSL'},
    node: nodeLine ? {available: true, version: nodeLine} : {available: false, reason: 'node not found in WSL'},
  };
}

export function isStale(snapshot, now = new Date()) {
  const staleAt = Date.parse(snapshot?.staleAfter || '');
  if (!Number.isFinite(staleAt)) return true;
  return now.getTime() > staleAt;
}

export function atomicWriteJson(file, data) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

/**
 * Scan the local environment. All commands are bounded and failures are recorded
 * instead of aborting the scan.
 */
export function scanEnvironment(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const runner = options.runner || defaultRunner;
  const now = options.now instanceof Date ? options.now : new Date();
  const staleDays = Number.isFinite(Number(options.staleDays)) ? Number(options.staleDays) : DEFAULT_STALE_DAYS;
  const warnings = [];
  if (!options.overrides) {
    const machineDir = options.machineDir || defaultMachineDir(env);
    const file = options.overridesPath || path.join(machineDir, 'env.overrides.json');
    const loaded = loadOverrides(file);
    if (loaded.warning) warnings.push(loaded.warning);
  }

  const tools = {};
  tools.node = makeTool({
    available: true,
    version: process.version,
    command: process.execPath,
    toolPath: process.execPath,
    source: 'process',
  });

  tools.npm = probeFromPath('npm', {
    platform, runner, env,
    versionArgs: ['--version'],
    parse: (t) => firstMatch(t, /(\d+\.\d+\.\d+[^\s]*)/, parseFirstLine(t)),
  });
  tools.git = probeFromPath('git', {
    platform, runner, env,
    versionArgs: ['--version'],
    parse: (t) => firstMatch(t, /git version\s+(\S+)/i, parseFirstLine(t)),
  });
  tools.curl = probeFromPath('curl', {
    platform, runner, env,
    versionArgs: ['--version'],
    parse: (t) => firstMatch(t, /curl\s+(\S+)/i, parseFirstLine(t)),
  });
  tools.gcc = probeFromPath('gcc', {
    platform, runner, env,
    versionArgs: ['--version'],
    parse: (t) => firstMatch(t, /gcc(?:\.exe)?\s+\([^)]*\)\s+([\d.]+)/i, parseFirstLine(t)),
  });

  const python = scanPython({platform, runner, env});
  if (python) {
    tools.python = makeTool({available: true, version: python.version, command: python.found, toolPath: python.found, source: 'PATH'});
    const pip = runVersion(python.found, python.candidate === 'py' ? ['-3', '-m', 'pip', '--version'] : ['-m', 'pip', '--version'], {runner, env, timeoutMs: 8000});
    const pipText = `${pip.stdout || ''}\n${pip.stderr || ''}`;
    tools.pip = pip.status === 0
      ? makeTool({available: true, version: firstMatch(pipText, /pip\s+([\d.]+)/i, parseFirstLine(pipText)), command: `${python.found} -m pip`, source: 'python'})
      : makeTool({available: false, command: `${python.found} -m pip`, source: 'python', reason: pip.error || parseFirstLine(pipText) || `exit ${pip.status}`});
  } else {
    tools.python = makeTool({available: false, source: 'missing', reason: 'python not found on PATH'});
    tools.pip = makeTool({available: false, source: 'missing', reason: 'python not found on PATH'});
  }
  if (platform === 'win32' && !options.skipWsl) {
    tools.wsl = scanWsl({runner, env});
  }

  let proxy;
  try {
    if (typeof options.proxyProbe === 'function') {
      proxy = options.proxyProbe({env, platform, runner});
    } else if (options.proxyProbe && typeof options.proxyProbe === 'object') {
      proxy = options.proxyProbe;
    } else {
      proxy = detectProxy({env, platform, runner, wsl: options.wsl});
    }
    proxy = sanitizeDetection(proxy);
  } catch (e) {
    proxy = {proxy: null, auth: false, proxies: {http: null, https: null}, noProxy: '', source: 'error', warnings: [e.message]};
    warnings.push(e.message);
  }

  const staleAfter = new Date(now.getTime() + staleDays * 24 * 60 * 60 * 1000).toISOString();
  return {
    schema: SCHEMA,
    version: SNAPSHOT_VERSION,
    generatedAt: now.toISOString(),
    staleAfter,
    host: {platform, release: os.release(), arch},
    tools,
    proxy,
    warnings,
  };
}

export function formatHuman(snapshot) {
  const lines = [];
  lines.push(`env snapshot ${snapshot.generatedAt} (stale after ${snapshot.staleAfter})`);
  lines.push(`host: ${snapshot.host.platform}/${snapshot.host.arch} ${snapshot.host.release}`);
  for (const [name, tool] of Object.entries(snapshot.tools || {})) {
    if (name === 'wsl') {
      lines.push(`wsl: ${tool.available ? `available (${tool.distro || '?'})` : `unavailable${tool.reason ? ` (${tool.reason})` : ''}`}`);
      continue;
    }
    lines.push(`${name}: ${tool.available ? `${tool.version || '?'} [${tool.source}]` : `unavailable (${tool.reason || tool.source})`}`);
  }
  const p = snapshot.proxy || {};
  lines.push(`proxy: ${p.proxy || '(none)'}${p.auth ? ' (auth hidden)' : ''} [${p.source || 'none'}]`);
  for (const w of snapshot.warnings || []) lines.push(`WARN: ${w}`);
  return lines.join('\n');
}

function parseCli(argv) {
  const out = {flags: {}};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) out.flags[a.slice(2, eq)] = a.slice(eq + 1);
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out.flags[a.slice(2)] = argv[++i];
    else out.flags[a.slice(2)] = true;
  }
  return out;
}

async function main() {
  const {flags} = parseCli(process.argv.slice(2));
  const env = process.env;
  const machineDir = flags['machine-dir'] ? path.resolve(String(flags['machine-dir'])) : defaultMachineDir(env);
  const outFile = flags.out ? path.resolve(String(flags.out)) : path.join(machineDir, 'env.json');
  const overridesPath = flags.overrides ? path.resolve(String(flags.overrides)) : path.join(machineDir, 'env.overrides.json');
  const snapshot = scanEnvironment({
    env,
    overridesPath,
    machineDir,
    skipWsl: Boolean(flags['no-wsl']),
    staleDays: flags['stale-days'] !== undefined ? Number(flags['stale-days']) : undefined,
  });
  if (flags.write) {
    atomicWriteJson(outFile, snapshot);
    console.error(`env-scan: wrote ${outFile}`);
  }
  if (flags.json) {
    console.log(JSON.stringify(snapshot, null, 2));
  } else {
    console.log(formatHuman(snapshot));
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((e) => {
    console.error(`env-scan: ${e.message}`);
    process.exitCode = 1;
  });
}
