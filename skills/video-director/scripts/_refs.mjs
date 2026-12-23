// Shared references layout/pagination logic. Single source for references.mjs
// (generation) and check.mjs (early referencesSeconds budget check).
import {
  PUBLICATION_LABELS,
  PROVENANCE_LABELS,
  TYPE_LABELS,
  label,
} from './_facts.mjs';

// These numbers mirror src/References.tsx. CONTENT_* are deliberately smaller
// than the visible content box so the estimate has margin and never clips,
// truncates or overlaps real text.
const CONTENT_WIDTH = 1620;
const CONTENT_HEIGHT = 760;
const FONT_CANDIDATES = [32, 30, 28, 26, 24, 22, 20, 18, 16];
const MIN_FONT = FONT_CANDIDATES[FONT_CANDIDATES.length - 1];
const MIN_SECONDS_PER_PAGE = 3;
const MAX_SOURCES_PER_PAGE = 4;
const MAX_ENVIRONMENTS_PER_PAGE = 2;

function weightedEm(text) {
  let units = 0;
  for (const ch of String(text ?? '')) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x2e80) units += 1;
    else if (ch === ' ') units += 0.32;
    else if (/[A-Z0-9]/.test(ch)) units += 0.62;
    else units += 0.52;
  }
  return units;
}

function wrappedLines(text, fontSize, width) {
  const usable = width * 0.94;
  const perLine = Math.max(1, Math.floor(usable / fontSize));
  let lines = 0;
  for (const part of String(text ?? '').split(/\r?\n/)) {
    lines += Math.max(1, Math.ceil(weightedEm(part) / perLine));
  }
  return Math.max(1, lines);
}

function sourceMeta(source) {
  const parts = [
    `类型：${label(TYPE_LABELS, source.type)}`,
    `来源：${label(PROVENANCE_LABELS, source.provenance)}`,
  ];
  if (source.type === 'standard') {
    parts.push(`版次状态：${label(PUBLICATION_LABELS, source.publicationStatus || 'unknown')}`);
  }
  parts.push(`定位：${source.locator}`);
  return parts.join(' · ');
}

function sourceHeight(source, fs) {
  let h = wrappedLines(source.citation, fs, CONTENT_WIDTH) * fs * 1.35;
  h += fs * 0.18;
  h += wrappedLines(sourceMeta(source), fs * 0.7, CONTENT_WIDTH) * fs * 0.7 * 1.4;
  if (source.url) {
    h += fs * 0.12;
    h += wrappedLines(`URL：${source.url}`, fs * 0.62, CONTENT_WIDTH) * fs * 0.62 * 1.35;
  }
  // Bottom padding + a conservative share of the flex gap between items.
  h += fs * 0.55 + fs * 0.95;
  return h;
}

function environmentHeight(environment, fs) {
  return wrappedLines(environment.summary, fs * 0.78, CONTENT_WIDTH) * fs * 0.78 * 1.4 + fs * 0.7;
}

function pageHeight(page, fs, sourceById, environmentById) {
  let h = 0;
  if (page.sources.length) {
    h += fs * 1.9;
    for (const id of page.sources) {
      const source = sourceById.get(id);
      if (source) h += sourceHeight(source, fs);
    }
  }
  if (page.environments.length) {
    h += fs * 1.9;
    for (const id of page.environments) {
      const environment = environmentById.get(id);
      if (environment) h += environmentHeight(environment, fs);
    }
  }
  return h;
}

function splitPage(page, sourceById, environmentById) {
  for (const fs of FONT_CANDIDATES) {
    if (pageHeight(page, fs, sourceById, environmentById) <= CONTENT_HEIGHT) {
      return [{...page, fontPx: fs}];
    }
  }
  const itemCount = page.sources.length + page.environments.length;
  if (itemCount <= 1) {
    const which = page.sources.length
      ? `source "${page.sources[0]}"`
      : `environment "${page.environments[0]}"`;
    throw new Error(
      `reference ${which} is too long to fit one references page at ${MIN_FONT}px; shorten its citation/locator (or the environment summary) so it can be read without truncation`,
    );
  }
  if (page.sources.length && page.environments.length) {
    return [
      ...splitPage({sources: page.sources, environments: []}, sourceById, environmentById),
      ...splitPage({sources: [], environments: page.environments}, sourceById, environmentById),
    ];
  }
  if (page.sources.length > 1) {
    const mid = Math.ceil(page.sources.length / 2);
    return [
      ...splitPage({sources: page.sources.slice(0, mid), environments: []}, sourceById, environmentById),
      ...splitPage({sources: page.sources.slice(mid), environments: []}, sourceById, environmentById),
    ];
  }
  const mid = Math.ceil(page.environments.length / 2);
  return [
    ...splitPage({sources: [], environments: page.environments.slice(0, mid)}, sourceById, environmentById),
    ...splitPage({sources: [], environments: page.environments.slice(mid)}, sourceById, environmentById),
  ];
}

export function buildLayout(data, title, seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error('project.json referencesSeconds must be a non-negative number');
  }
  const sourceById = new Map(data.sources.map((s) => [s.id, s]));
  const environmentById = new Map(data.environments.map((e) => [e.id, e]));
  const sourceIds = data.sources.map((s) => s.id);
  const environmentIds = data.environments.map((e) => e.id);
  const pageCount = Math.max(
    1,
    Math.ceil(sourceIds.length / MAX_SOURCES_PER_PAGE),
    Math.ceil(environmentIds.length / MAX_ENVIRONMENTS_PER_PAGE),
  );
  const initial = [];
  for (let i = 0; i < pageCount; i++) {
    initial.push({
      sources: sourceIds.slice(i * MAX_SOURCES_PER_PAGE, (i + 1) * MAX_SOURCES_PER_PAGE),
      environments: environmentIds.slice(
        i * MAX_ENVIRONMENTS_PER_PAGE,
        (i + 1) * MAX_ENVIRONMENTS_PER_PAGE,
      ),
    });
  }
  const pages = initial.flatMap((page) => splitPage(page, sourceById, environmentById));
  const requiredSeconds = Math.round(pages.length * MIN_SECONDS_PER_PAGE * 1000) / 1000;
  if (seconds + 1e-9 < requiredSeconds) {
    throw new Error(
      `project.json referencesSeconds=${seconds} is too short for ${pages.length} references page(s); ` +
        `need at least ${requiredSeconds}s (${MIN_SECONDS_PER_PAGE}s per page). ` +
        'Increase referencesSeconds or shorten/split the citations.',
    );
  }
  const publicationStatus = {};
  for (const source of data.sources) {
    if (source.type === 'standard') publicationStatus[source.id] = source.publicationStatus || 'unknown';
  }
  return {
    generatedFrom: '.dsh/facts.json',
    title,
    seconds,
    minSecondsPerPage: MIN_SECONDS_PER_PAGE,
    requiredSeconds,
    pages,
    publicationStatus,
  };
}
