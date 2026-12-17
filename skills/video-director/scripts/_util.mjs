import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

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

/** Run a child process with inherited stdio; fail fast on non-zero exit. */
export const run = (cmd, args, cwd) => {
  const shell = process.platform === 'win32' && /^(npm|npx|pnpm|yarn)$/i.test(cmd);
  const r = spawnSync(cmd, args, {cwd, stdio: 'inherit', shell});
  if (r.status !== 0) {
    console.error(`\n[FAIL] ${cmd} ${args.join(' ')} (exit ${r.status}${r.error ? ', ' + r.error.message : ''})`);
    process.exit(r.status ?? 1);
  }
};
