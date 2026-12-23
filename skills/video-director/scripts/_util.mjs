import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {buildProxyEnv, detectProxy} from '../../work/scripts/net.mjs';

export const parseArgs = (argv = process.argv.slice(2)) => {
  const out = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 0) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
      continue;
    }
    const k = a.slice(2);
    if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
    else out[k] = true;
  }
  return out;
};

export const resolveProject = (a) => path.resolve(a.project || a._[0] || process.cwd());
export const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

/**
 * Voice cache key. The raw `read` text (including `|` cue breaks) is part of
 * the key: moving a `|` changes the segmented synthesis and subtitle cut, so
 * the cached clip must be rebuilt even when the flattened text is unchanged.
 * Must stay identical to tts.py `voice_key()`.
 */
export const voiceKey = (voiceCfg, read) =>
  crypto
    .createHash('sha1')
    .update(`${voiceCfg?.name || 'zh-CN-XiaoxiaoNeural'}|${voiceCfg?.rate || '+0%'}|${read}`)
    .digest('hex')
    .slice(0, 16);

/**
 * Proxy environment for child installs (npm/git/etc.).
 * Uses the shared work network helper: env -> OS system proxy -> WSL gateway.
 * Throws on unsupported SOCKS configuration instead of misusing it.
 */
export const getProxyEnv = (baseEnv = process.env) => {
  const detection = detectProxy({env: baseEnv});
  return {
    env: buildProxyEnv(detection, {env: baseEnv}),
    detection,
    warnings: detection.warnings || [],
  };
};

/** npm/git bounded-network env (timeouts/retries) for child installs. */
export const boundedNetworkEnv = (baseEnv = process.env) => ({
  ...baseEnv,
  npm_config_fetch_timeout: baseEnv.npm_config_fetch_timeout || '120000',
  npm_config_fetch_retries: baseEnv.npm_config_fetch_retries || '2',
  npm_config_fetch_retry_mintimeout: baseEnv.npm_config_fetch_retry_mintimeout || '10000',
  npm_config_fetch_retry_maxtimeout: baseEnv.npm_config_fetch_retry_maxtimeout || '60000',
  GIT_HTTP_LOW_SPEED_LIMIT: baseEnv.GIT_HTTP_LOW_SPEED_LIMIT || '1000',
  GIT_HTTP_LOW_SPEED_TIME: baseEnv.GIT_HTTP_LOW_SPEED_TIME || '60',
  GIT_TERMINAL_PROMPT: baseEnv.GIT_TERMINAL_PROMPT || '0',
});

/**
 * Quote one argument for cmd.exe when spawnSync uses shell:true. Node joins
 * command and args with spaces without quoting, so paths containing spaces
 * (e.g. a project folder named "Hello World") otherwise break apart.
 */
export const quoteWindowsArg = (arg) => {
  const s = String(arg);
  if (!/[\s"&|<>^()%!]/.test(s)) return s;
  return `"${s.replace(/"/g, '\\"')}"`;
};

/** Run a child process with inherited stdio; fail fast on non-zero exit. */
export const run = (cmd, args, cwd, opts = {}) => {
  const shell = process.platform === 'win32' && /^(npm|npx|pnpm|yarn)$/i.test(cmd);
  const safeArgs = shell ? args.map(quoteWindowsArg) : args;
  const env = opts.env ? {...process.env, ...opts.env} : process.env;
  const r = spawnSync(cmd, safeArgs, {cwd, stdio: 'inherit', shell, env, timeout: opts.timeout});
  if (r.status !== 0) {
    console.error(`\n[FAIL] ${cmd} ${args.join(' ')} (exit ${r.status}${r.error ? ', ' + r.error.message : ''})`);
    process.exit(r.status ?? 1);
  }
};
