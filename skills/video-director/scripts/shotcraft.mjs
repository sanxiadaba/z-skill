#!/usr/bin/env node
// video-shotcraft installer/browser/validator for video-director.
//   node scripts/shotcraft.mjs ensure [--dir <path>] [--no-link] [--dsh-home <path>]
//   node scripts/shotcraft.mjs status [--dir <path>]
//   node scripts/shotcraft.mjs list [--category <cat>] [--json]
//   node scripts/shotcraft.mjs search <query> [--category <cat>] [--limit N]
//   node scripts/shotcraft.mjs show <card|style-key>
//   node scripts/shotcraft.mjs storyboard init --project <dir> [--force]
//   node scripts/shotcraft.mjs storyboard check --project <dir>
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {boundedNetworkEnv, getProxyEnv, parseArgs} from './_util.mjs';
import {
  CORE_DIRS,
  CORE_FILES,
  DEFAULT_SHOTCRAFT_DIR,
  SHOTCRAFT_PIN,
  SHOTCRAFT_URL,
  cardDetails,
  loadLibrary,
  resolveDshHome,
  resolveShotcraftDir,
  shotcraftLink,
  storyboardCheck,
  storyboardInit,
  validateInstall,
} from './_shotcraft.mjs';

const a = parseArgs();
const cmd = a._[0] || '';
const dshHome = a['dsh-home'] || undefined;
const GIT_BIN = process.env.ZSKILL_GIT_BIN || 'git';
const GIT_SHELL = /\.(cmd|bat)$/i.test(GIT_BIN);
const die = (msg) => {
  console.error(`shotcraft: ${msg}`);
  process.exit(1);
};
const gitHead = (dir) => {
  const r = spawnSync(GIT_BIN, ['-C', dir, 'rev-parse', 'HEAD'], {encoding: 'utf8', shell: GIT_SHELL});
  return r.status === 0 ? String(r.stdout || '').trim() : null;
};
const requireDir = () => {
  const dir = resolveShotcraftDir({dir: a.dir, dshHome});
  if (!dir) die(`video-shotcraft not found; run "node <SKILL>/scripts/shotcraft.mjs ensure" (expected ${DEFAULT_SHOTCRAFT_DIR})`);
  return dir;
};
const printReport = (report, label = 'shotcraft') => {
  for (const w of report.warnings || []) console.warn(`WARN ${w}`);
  for (const e of report.errors || []) console.error(`FAIL ${e}`);
  console.log(`${label}: ${(report.errors || []).length} error(s), ${(report.warnings || []).length} warning(s)`);
};
const printStatus = (dir) => {
  const install = validateInstall(dir);
  const head = gitHead(dir);
  console.log(`path: ${dir}`);
  console.log(`commit: ${head || 'unknown'} (pinned ${SHOTCRAFT_PIN}${head === SHOTCRAFT_PIN ? ', match' : ', MISMATCH'})`);
  if (install.library) {
    const s = install.library.stats || {};
    console.log(`cards: ${Array.isArray(install.library.cards) ? install.library.cards.length : 0} (stats cardCount=${s.cardCount ?? '?'}, styleCount=${s.styleCount ?? '?'})`);
  }
  console.log(`core files: ${CORE_FILES.filter((f) => fs.existsSync(path.join(dir, f))).length}/${CORE_FILES.length}; core dirs: ${CORE_DIRS.filter((d) => fs.existsSync(path.join(dir, d))).length}/${CORE_DIRS.length}`);
  if (install.errors.length) {
    for (const e of install.errors) console.error(`FAIL ${e}`);
    return false;
  }
  return true;
};

try {
  if (cmd === 'ensure') {
    let net;
    try {
      net = getProxyEnv();
    } catch (e) {
      die(e.message);
    }
    for (const w of net.warnings) console.warn(`WARN ${w}`);
    const netEnv = boundedNetworkEnv(net.env);
    console.log(`network: ${net.detection.proxy ? `proxy ${net.detection.source}` : 'direct (no proxy detected)'}`);
    const target = path.resolve(a.dir || process.env.VIDEO_SHOTCRAFT_DIR || DEFAULT_SHOTCRAFT_DIR);
    let created = false;
    if (!fs.existsSync(path.join(target, 'SKILL.md'))) {
      if (fs.existsSync(target) && fs.readdirSync(target).length) die(`target exists but is not a video-shotcraft checkout: ${target}`);
      fs.mkdirSync(target, {recursive: true});
      console.log(`cloning ${SHOTCRAFT_URL} @ ${SHOTCRAFT_PIN} -> ${target}`);
      const init = spawnSync(GIT_BIN, ['-C', target, 'init', '-q'], {encoding: 'utf8', env: netEnv, shell: GIT_SHELL});
      if (init.status !== 0) die(`git init failed: ${(init.stderr || init.stdout || '').trim()}`);
      const remote = spawnSync(GIT_BIN, ['-C', target, 'remote', 'add', 'origin', SHOTCRAFT_URL], {encoding: 'utf8', env: netEnv, shell: GIT_SHELL});
      if (remote.status !== 0) die(`git remote add failed: ${(remote.stderr || remote.stdout || '').trim()}`);
      const fetch = spawnSync(GIT_BIN, [
        '-C', target,
        '-c', 'http.lowSpeedLimit=1000',
        '-c', 'http.lowSpeedTime=60',
        'fetch', '--depth', '1', 'origin', SHOTCRAFT_PIN,
      ], {encoding: 'utf8', stdio: 'inherit', env: netEnv, shell: GIT_SHELL});
      if (fetch.status !== 0) die(`git fetch failed for pinned commit ${SHOTCRAFT_PIN} (network/access? check proxy/mirror per work/references/network.md); not silently falling back`);
      const checkout = spawnSync(GIT_BIN, ['-C', target, 'checkout', '-q', 'FETCH_HEAD'], {encoding: 'utf8', env: netEnv, shell: GIT_SHELL});
      if (checkout.status !== 0) die(`git checkout failed: ${(checkout.stderr || checkout.stdout || '').trim()}`);
      created = true;
    }
    const head = (() => {
      const r = spawnSync(GIT_BIN, ['-C', target, 'rev-parse', 'HEAD'], {encoding: 'utf8', env: netEnv, shell: GIT_SHELL});
      if (r.status !== 0) die(`git rev-parse HEAD failed: ${(r.stderr || r.stdout || '').trim()}`);
      return String(r.stdout || '').trim();
    })();
    if (head !== SHOTCRAFT_PIN) die(`existing checkout HEAD ${head} != pinned ${SHOTCRAFT_PIN}; refusing to modify it silently (fetch/checkout the pin yourself or pass --dir)`);
    const install = validateInstall(target);
    if (install.errors.length) {
      for (const e of install.errors) console.error(`FAIL ${e}`);
      die('video-shotcraft checkout is incomplete');
    }
    if (!a['no-link']) {
      const link = shotcraftLink(dshHome);
      fs.mkdirSync(path.dirname(link), {recursive: true});
      if (fs.existsSync(link)) {
        const st = fs.lstatSync(link);
        const current = st.isSymbolicLink() ? fs.realpathSync(link) : link;
        if (current.toLowerCase() !== fs.realpathSync(target).toLowerCase()) {
          die(`existing path ${link} is not the managed link to ${target}; refusing to delete it`);
        }
        console.log(`link ok: ${link} -> ${target}`);
      } else {
        fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
        console.log(`linked: ${link} -> ${target}`);
      }
      if (!fs.existsSync(path.join(link, 'SKILL.md'))) die(`link verification failed: ${link}`);
    }
    printStatus(target);
    console.log(`shotcraft ensure: ${created ? 'installed' : 'ok'}`);
    process.exit(0);
  }

  if (cmd === 'status') {
    const dir = requireDir();
    const ok = printStatus(dir);
    process.exit(ok ? 0 : 1);
  }

  if (cmd === 'list' || cmd === 'search') {
    const dir = requireDir();
    const lib = loadLibrary(dir);
    if (a.category === true) die(`--category needs a value; categories: ${[...new Set(lib.cards.map((c) => c.category))].filter(Boolean).join(', ')}`);
    if (a.query === true) die('--query needs a value');
    let query = '';
    if (cmd === 'search') {
      query = String(a.query ?? a.q ?? a._[1] ?? '').trim();
      if (!query) die('usage: shotcraft.mjs search <query> [--category <cat>] [--limit N]');
    } else query = String(a.query ?? a.q ?? '').trim();
    const category = a.category ? String(a.category).toLowerCase() : '';
    const limit = a.limit !== undefined ? Math.max(1, Number(a.limit) || 20) : 20;
    const q = query.toLowerCase();
    const hits = lib.cards.filter((c) => {
      if (category && String(c.category || '').toLowerCase() !== category) return false;
      if (!q) return true;
      const hay = [c.name, c.category, c.summary, c.use, c.energy, c.intention, ...(c.tags || []), ...(c.styles || []).flatMap((s) => [s.key, s.label, s.description])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
    const out = {
      total: hits.length,
      query,
      category: category || null,
      cards: hits.slice(0, limit).map((c) => ({
        name: c.name,
        category: c.category,
        energy: c.energy,
        use: c.use,
        summary: c.summary,
        source: c.source,
        styles: (c.styles || []).map((s) => s.key),
      })),
    };
    if (a.json) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      for (const c of out.cards) {
        console.log(`${c.name} [${c.category}]${c.styles.length > 1 ? ` (${c.styles.length} styles)` : ''}`);
        console.log(`  energy: ${c.energy || '-'}`);
        console.log(`  use: ${c.use || '-'}`);
        console.log(`  card: ${c.source}`);
      }
      console.log(`shotcraft ${cmd}: ${hits.length} match(es)${hits.length > limit ? `, showing ${limit}` : ''}`);
    }
    process.exit(0);
  }

  if (cmd === 'show') {
    const query = a._[1] || a.card;
    if (!query) die('usage: shotcraft.mjs show <card|style-key>');
    const dir = requireDir();
    const lib = loadLibrary(dir);
    const details = cardDetails(dir, lib, query);
    if (!details) die(`card/style not found: ${query}`);
    if (a.json) {
      console.log(JSON.stringify(details, null, 2));
    } else {
      const c = details.card;
      console.log(`card: ${c.name} [${c.category}]`);
      console.log(`style: ${details.style ? details.style.key : '(card)'}`);
      console.log(`summary: ${c.summary || '-'}`);
      console.log(`use: ${c.use || '-'}`);
      console.log(`duration: ${c.duration || '-'}`);
      console.log(`energy: ${c.energy || '-'}`);
      console.log(`card file: ${details.cardFile || '(not found)'}`);
      console.log(`demo files: ${details.demoFiles.length ? details.demoFiles.join(' | ') : '(none found; card may be custom-only)'}`);
      console.log(details.demoFiles.length
        ? 'next: read the card file and the exact demo TSX before implementing; treat demo params as tuned truth; copy needed assets/lib components into the project (do not import from the clone).'
        : 'next: read the card file; no demo TSX found — implement from the card parameters/intent and record your adaptation reason in .dsh/state.md.');
    }
    process.exit(0);
  }

  if (cmd === 'storyboard' && a._[1] === 'init') {
    const project = path.resolve(a.project || a._[2] || process.cwd());
    const out = storyboardInit(project, {force: !!a.force});
    console.log(`storyboard skeleton: ${out}`);
    console.log('next: fill visualDirection/motionPersonality/soundDirection/bgm and every shot card/action/transition/holdFrames/sfx, then run "shotcraft.mjs storyboard check --project <dir>".');
    process.exit(0);
  }

  if (cmd === 'storyboard' && a._[1] === 'check') {
    const project = path.resolve(a.project || a._[2] || process.cwd());
    const report = storyboardCheck(project, {dir: a.dir, dshHome});
    printReport(report, 'storyboard');
    process.exit(report.errors.length ? 1 : 0);
  }

  console.log(`usage:
  shotcraft.mjs ensure [--dir <path>] [--no-link] [--dsh-home <path>]
  shotcraft.mjs status [--dir <path>]
  shotcraft.mjs list [--category <cat>] [--json]
  shotcraft.mjs search <query> [--category <cat>] [--limit N] [--json]
  shotcraft.mjs show <card|style-key> [--json]
  shotcraft.mjs storyboard init --project <dir> [--force]
  shotcraft.mjs storyboard check --project <dir>`);
  process.exit(cmd ? 1 : 0);
} catch (e) {
  die(e.message);
}
