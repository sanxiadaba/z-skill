// Shared helpers for the external video-shotcraft dependency.
// It is installed as an independent clone (never vendored) at a fixed commit;
// video-director reads its shot library and validates storyboard cards against it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const SHOTCRAFT_PIN = '94b137823f3ecc727b72b15bab47877f99f4d2b2';
export const SHOTCRAFT_URL = 'https://github.com/Vincentwei1021/video-shotcraft.git';
export const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SHOTCRAFT_DIR = path.resolve(SKILL_DIR, '..', '..', '..', 'video-shotcraft');
export const CORE_FILES = [
  'SKILL.md',
  'references/pipeline.md',
  'references/aesthetic-rules.md',
  'references/final-review.md',
  'references/sound-design.md',
  'gallery/api/library.json',
];
export const CORE_DIRS = ['references/shots', 'references/sequences', 'demos', 'assets/lib'];

export const resolveDshHome = (dshHome) =>
  path.resolve(dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));

export const shotcraftLink = (dshHome) => path.join(resolveDshHome(dshHome), 'skills', 'video-shotcraft');

/** Existing shotcraft clone directory, or null. Resolution: explicit dir -> env -> sibling of z-skill -> DSH skill link. */
export const resolveShotcraftDir = (options = {}) => {
  const candidates = [];
  if (options.dir) candidates.push(path.resolve(String(options.dir)));
  if (process.env.VIDEO_SHOTCRAFT_DIR) candidates.push(path.resolve(process.env.VIDEO_SHOTCRAFT_DIR));
  candidates.push(DEFAULT_SHOTCRAFT_DIR);
  const link = shotcraftLink(options.dshHome);
  if (fs.existsSync(link)) {
    try {
      candidates.push(fs.realpathSync(link));
    } catch {
      candidates.push(link);
    }
  }
  const seen = new Set();
  for (const candidate of candidates) {
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (fs.existsSync(path.join(candidate, 'SKILL.md'))) return candidate;
  }
  return null;
};

export const validateInstall = (dir) => {
  const errors = [];
  const missing = [];
  for (const rel of CORE_FILES) {
    if (!fs.existsSync(path.join(dir, rel))) {
      missing.push(rel);
      errors.push(`missing core file: ${rel}`);
    }
  }
  for (const rel of CORE_DIRS) {
    if (!fs.existsSync(path.join(dir, rel))) {
      missing.push(rel);
      errors.push(`missing core directory: ${rel}`);
    }
  }
  let library = null;
  const libFile = path.join(dir, 'gallery/api/library.json');
  if (fs.existsSync(libFile)) {
    try {
      library = JSON.parse(fs.readFileSync(libFile, 'utf8'));
      if (!Array.isArray(library.cards) || !library.cards.length) errors.push('gallery/api/library.json has no cards');
    } catch (e) {
      errors.push(`gallery/api/library.json unreadable: ${e.message}`);
    }
  }
  return {errors, missing, library};
};

export const loadLibrary = (dir) => {
  const lib = JSON.parse(fs.readFileSync(path.join(dir, 'gallery/api/library.json'), 'utf8'));
  if (!lib || !Array.isArray(lib.cards)) throw new Error('gallery/api/library.json: cards[] missing');
  return lib;
};

/** Find a card by card name or by a style key. */
export const findCard = (lib, query) => {
  const q = String(query ?? '').trim();
  if (!q) return null;
  const exact = lib.cards.find((c) => c.name === q);
  if (exact) return {card: exact, style: null};
  for (const card of lib.cards) {
    const style = (card.styles || []).find((s) => s.key === q || s.label === q);
    if (style) return {card, style};
  }
  const lower = q.toLowerCase();
  const ci = lib.cards.find((c) => String(c.name).toLowerCase() === lower);
  if (ci) return {card: ci, style: null};
  for (const card of lib.cards) {
    const style = (card.styles || []).find((s) => String(s.key).toLowerCase() === lower || String(s.label).toLowerCase() === lower);
    if (style) return {card, style};
  }
  return null;
};

const walkFiles = (dir, predicate, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, predicate, out);
    else if (ent.isFile() && predicate(p, ent.name)) out.push(p);
  }
  return out;
};

export const cardDetails = (dir, lib, query) => {
  const found = findCard(lib, query);
  if (!found) return null;
  const {card, style} = found;
  let cardFile = path.join(dir, String(card.source || ''));
  if (!card.source || !fs.existsSync(cardFile)) {
    const hit = walkFiles(path.join(dir, 'references/shots'), (p, n) => n === `${card.name}.md`)[0];
    cardFile = hit || null;
  }
  const demoDir = path.join(dir, 'demos', String(card.category || ''), String(card.name || ''));
  let demoFiles = walkFiles(demoDir, (p) => /\.(tsx|ts)$/.test(p));
  if (!demoFiles.length) {
    demoFiles = walkFiles(path.join(dir, 'demos'), (p, n) => n.startsWith(`${card.name}`) && /\.(tsx|ts)$/.test(p));
  }
  demoFiles.sort();
  const media = (card.styles || [])
    .map((s) => ({key: s.key, label: s.label, media: s.media ?? s.preview ?? null}))
    .filter((s) => s.media);
  return {
    card,
    style: style ? {key: style.key, label: style.label, description: style.description} : null,
    cardFile: cardFile && fs.existsSync(cardFile) ? cardFile : null,
    demoFiles,
    preview: media.length ? media : null,
  };
};

/** Parse timeline lines grouped by narration `sec`, used when a project has no storyboard. */
export const secGroups = (timeline) => {
  const groups = [];
  const lines = Array.isArray(timeline?.lines) ? timeline.lines : [];
  for (const line of lines) {
    const sec = line.sec ?? 0;
    let cur = groups[groups.length - 1];
    if (!cur || cur.sec !== sec) {
      cur = {id: `sec_${sec}`, sec, start: Number(line.start), end: Number(line.end), cues: []};
      groups.push(cur);
    }
    cur.cues.push(line.id);
    cur.start = Math.min(cur.start, Number(line.start));
    cur.end = Math.max(cur.end, Number(line.end));
  }
  return groups;
};

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const isPlaceholder = (v) => /^(TODO|TBD|待填|待补充|占位)$/i.test(String(v ?? '').trim());

/**
 * Validate lab/storyboard.json.
 * Rules: shots follow narration cue order; every narration cue belongs to exactly
 * one shot (no duplicate/missing/out-of-order cues); shot boundary = first cue
 * start .. last cue end (a shot cannot start/stop inside a cue).
 */
export const storyboardCheck = (project, options = {}) => {
  const errors = [];
  const warnings = [];
  const err = (m) => errors.push(m);
  const warn = (m) => warnings.push(m);
  const shotcraftDir = options.shotcraftDir || resolveShotcraftDir({dir: options.dir, dshHome: options.dshHome});
  if (!shotcraftDir) {
    err('video-shotcraft 未安装或找不到；先运行 node <SKILL>/scripts/shotcraft.mjs ensure，或设置 VIDEO_SHOTCRAFT_DIR');
    return {errors, warnings, shotcraftDir: null};
  }
  const install = validateInstall(shotcraftDir);
  for (const e of install.errors) err(`shotcraft install: ${e}`);
  let lib = install.library;
  try {
    if (!lib) lib = loadLibrary(shotcraftDir);
  } catch (e) {
    err(`shotcraft library: ${e.message}`);
  }

  const narrationFile = path.join(project, 'src/data/narration.json');
  let narration = [];
  if (!fs.existsSync(narrationFile)) err('src/data/narration.json missing; storyboard cues cannot be validated');
  else {
    try {
      narration = JSON.parse(fs.readFileSync(narrationFile, 'utf8'));
      if (!Array.isArray(narration)) err('src/data/narration.json must be an array');
    } catch (e) {
      err(`src/data/narration.json unreadable: ${e.message}`);
    }
  }
  const narrationIds = narration.filter((l) => l && typeof l.id === 'string').map((l) => l.id);
  const order = new Map(narrationIds.map((id, i) => [id, i]));

  const sbFile = path.join(project, 'lab/storyboard.json');
  if (!fs.existsSync(sbFile)) {
    const msg = 'lab/storyboard.json 未找到；建议用 "shotcraft.mjs storyboard init/check" 规划分镜（缺失时 review-kit 回退 sec 分组，无法验证分镜一致性）';
    if (options.missingIsWarning) warn(msg);
    else err(msg);
    return {errors, warnings, shotcraftDir};
  }
  let sb;
  try {
    sb = JSON.parse(fs.readFileSync(sbFile, 'utf8'));
  } catch (e) {
    err(`lab/storyboard.json unreadable: ${e.message}`);
    return {errors, warnings, shotcraftDir};
  }
  if (!sb || typeof sb !== 'object' || Array.isArray(sb)) {
    err('lab/storyboard.json must be a JSON object');
    return {errors, warnings, shotcraftDir};
  }
  if (!nonEmpty(sb.visualDirection)) err('storyboard.visualDirection must be a non-empty string');
  if (!Array.isArray(sb.motionPersonality) || !sb.motionPersonality.length || !sb.motionPersonality.every(nonEmpty)) {
    err('storyboard.motionPersonality must be a non-empty array of strings');
  }
  if (!nonEmpty(sb.soundDirection)) err('storyboard.soundDirection must be a non-empty string');

  let projectObj = {};
  try {
    projectObj = JSON.parse(fs.readFileSync(path.join(project, 'project.json'), 'utf8'));
  } catch {
    err('project.json missing or unreadable; storyboard BGM decision cannot be checked');
  }
  const bgm = sb.bgm;
  if (!bgm || typeof bgm !== 'object' || Array.isArray(bgm)) err('storyboard.bgm must be an object {use,file,reason}');
  else {
    if (typeof bgm.use !== 'boolean') err('storyboard.bgm.use must be boolean');
    if (!nonEmpty(bgm.reason)) err('storyboard.bgm.reason must explain the BGM decision (including why no BGM)');
    const projectBgm = String(projectObj.mix?.bgmFile ?? '');
    if (bgm.use === true) {
      if (!nonEmpty(bgm.file)) err('storyboard.bgm.use=true requires bgm.file');
      else {
        if (!fs.existsSync(path.join(project, 'public', bgm.file))) err(`storyboard.bgm.file not found: public/${bgm.file}`);
        if (projectBgm !== bgm.file) err(`storyboard.bgm.file "${bgm.file}" differs from project.json.mix.bgmFile "${projectBgm}"`);
      }
    } else if (bgm.use === false) {
      if (projectBgm) err(`storyboard.bgm.use=false but project.json.mix.bgmFile is "${projectBgm}"`);
    }
  }

  const shots = sb.shots;
  if (!Array.isArray(shots) || !shots.length) {
    err('storyboard.shots must be a non-empty array');
    return {errors, warnings, shotcraftDir};
  }
  let realCards = 0;
  const shotIds = new Set();
  const cueOwner = new Map();
  const flattened = [];
  let lastOrder = -1;
  for (const [i, shot] of shots.entries()) {
    const tag = `storyboard.shots[${i}]${shot && shot.id ? ` (${shot.id})` : ''}`;
    if (!shot || typeof shot !== 'object' || Array.isArray(shot)) {
      err(`${tag}: not an object`);
      continue;
    }
    if (!nonEmpty(shot.id)) err(`${tag}: missing id`);
    else if (shotIds.has(shot.id)) err(`${tag}: duplicate id "${shot.id}"`);
    else shotIds.add(shot.id);

    if (!nonEmpty(shot.card)) err(`${tag}: missing card`);
    else if (shot.card === 'custom') {
      if (!nonEmpty(shot.customReason) || isPlaceholder(shot.customReason)) err(`${tag}: card="custom" requires a non-empty customReason`);
      else warn(`${tag}: custom card — cite the shotcraft card you adapted in customReason`);
    } else if (lib) {
      const found = findCard(lib, shot.card);
      if (!found) err(`${tag}: unknown shotcraft card "${shot.card}" (use "shotcraft.mjs search <keyword>" / "show <card>"，或 card:"custom" + customReason)`);
      else realCards++;
    }
    if (!Array.isArray(shot.cues) || !shot.cues.length) {
      err(`${tag}: cues must be a non-empty array of narration ids`);
    } else {
      for (const [ci, cue] of shot.cues.entries()) {
        if (typeof cue !== 'string' || !order.has(cue)) {
          err(`${tag}: unknown cue "${cue}"`);
          continue;
        }
        if (cueOwner.has(cue)) err(`${tag}: cue "${cue}" already belongs to shot "${cueOwner.get(cue)}" (each cue belongs to exactly one shot)`);
        else cueOwner.set(cue, shot.id || `#${i}`);
        const idx = order.get(cue);
        if (idx <= lastOrder) err(`${tag}: cue "${cue}" is out of narration order`);
        else lastOrder = idx;
        if (ci > 0) {
          const prevIdx = order.get(shot.cues[ci - 1]);
          if (prevIdx !== undefined && idx !== prevIdx + 1) err(`${tag}: cues must be consecutive narration lines within one shot ("${shot.cues[ci - 1]}" -> "${cue}")`);
        }
        flattened.push(cue);
      }
    }
    if (!nonEmpty(shot.action) || isPlaceholder(shot.action)) err(`${tag}: action must describe the shot's main visual action`);
    if (!nonEmpty(shot.transitionIn) || isPlaceholder(shot.transitionIn)) err(`${tag}: transitionIn must be a non-empty string (use "cut"/"none" if there is no transition)`);
    if (!nonEmpty(shot.transitionOut) || isPlaceholder(shot.transitionOut)) err(`${tag}: transitionOut must be a non-empty string (use "cut"/"none" if there is no transition)`);
    if (!Number.isInteger(shot.holdFrames) || shot.holdFrames < 0) err(`${tag}: holdFrames must be a non-negative integer`);
    if (!Array.isArray(shot.sfx)) err(`${tag}: sfx must be an array (may be empty)`);
  }
  if (lib && realCards === 0) err('storyboard must use at least one real video-shotcraft card (not only custom)');
  for (const id of narrationIds) if (!cueOwner.has(id)) err(`storyboard: narration cue "${id}" is not covered by any shot`);
  if (flattened.length === narrationIds.length && flattened.some((id, i) => id !== narrationIds[i])) {
    // Detailed order errors are already emitted per shot; this catches gaps/misordering globally.
    err('storyboard: shot cues do not follow the full narration order');
  }
  if (shots.some((s) => Array.isArray(s?.sfx) && s.sfx.length)) {
    const ap = path.join(project, 'src/data/audio-plan.json');
    let hasPlan = false;
    try {
      const plan = JSON.parse(fs.readFileSync(ap, 'utf8'));
      hasPlan = Array.isArray(plan) && plan.length > 0;
    } catch {}
    if (!hasPlan) warn('storyboard lists SFX but src/data/audio-plan.json is empty/missing; bind them to cues/words when implementing sound.');
  }
  return {errors, warnings, shotcraftDir};
};

/** Create lab/storyboard.json skeleton (one placeholder shot per narration cue; merge/design freely). */
export const storyboardInit = (project, options = {}) => {
  const narration = JSON.parse(fs.readFileSync(path.join(project, 'src/data/narration.json'), 'utf8'));
  if (!Array.isArray(narration) || !narration.length) throw new Error('narration.json is empty; cannot create storyboard skeleton');
  const data = {
    version: 1,
    visualDirection: '',
    motionPersonality: [],
    soundDirection: '',
    bgm: {use: false, file: '', reason: ''},
    shots: narration.map((line, i) => ({
      id: `s${String(i + 1).padStart(2, '0')}`,
      cues: [line.id],
      card: 'TODO',
      action: 'TODO',
      transitionIn: 'TODO',
      transitionOut: 'TODO',
      holdFrames: 0,
      sfx: [],
    })),
  };
  const out = path.join(project, 'lab/storyboard.json');
  if (!options.force && fs.existsSync(out)) throw new Error(`refusing to overwrite existing ${out} (use --force to regenerate)`);
  fs.mkdirSync(path.dirname(out), {recursive: true});
  fs.writeFileSync(out, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return out;
};
