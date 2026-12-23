// Static readability hints for 1920x1080 sources (warnings only).
//
// These are empirical hints, not aesthetic hard rules: the pixel numbers are
// adjustable defaults. They only catch source-visible patterns that are worth
// looking at on the 960x540 thumbnail. Pixel-level cropping, per-element font
// size and real readability stay UNVERIFIABLE by static analysis — see the
// 960 thumbnail review and the independent visual review for those.
export const STATIC_HINT_THRESHOLDS = {
  // Text meant to be read at 1920x1080 (code, terminal, annotations).
  minReadTextPx: 24,
  // Burned-in dialogue subtitles (the template default is 46px).
  minSubtitlePx: 36,
  // A "gray" color: near-equal RGB channels, mid luminance.
  grayChroma: 12,
  grayLumMin: 0.3,
  grayLumMax: 0.8,
};

const THRESHOLD_NOTE = 'static hint; thresholds are empirical/adjustable, not an aesthetic hard rule';

const MONO_NEAR_RE = /fontFamily[^,}]*\b(?:mono|monospace)\b|F\.mono|FONT_MONO|CODE_FONT|TERMINAL_FONT/i;
const FONT_SIZE_RE = /\b(?:fontSize[A-Za-z0-9_$]*|FONT_SIZE[A-Za-z0-9_$]*)\s*[:=]\s*(\d+(?:\.\d+)?)/g;
const LINE_NUMBERS_RE = /\blineNumbers\s*(?:=\s*\{?\s*([^}\s>]+)|:\s*([^,}\s]+))/g;
const COLOR_RE = /(?:^|[^A-Za-z])(?:color|fill|stroke)\s*[:=]\s*['"]?(#[0-9A-Fa-f]{3,8}|rgba?\([^)]*\))/g;

const toUnit = (n) => Math.max(0, Math.min(255, Number(n))) / 255;

/** Parse a CSS hex/rgb/rgba color into unit RGB(A), or null if not a color literal. */
export const parseCssColor = (value) => {
  const s = String(value ?? '').trim();
  let m = s.match(/^#([0-9a-fA-F]{3,8})$/);
  if (m) {
    const hex = m[1];
    if (hex.length === 3 || hex.length === 4) {
      const [r, g, b, a] = hex.split('').map((c) => parseInt(c + c, 16));
      return {r: toUnit(r), g: toUnit(g), b: toUnit(b), a: hex.length === 4 ? toUnit(a) : 1};
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
      return {r: toUnit(r), g: toUnit(g), b: toUnit(b), a: toUnit(a)};
    }
    return null;
  }
  m = s.match(/^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
  if (m) {
    let a = 1;
    if (m[4] !== undefined) {
      const raw = m[4];
      a = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
    }
    return {r: toUnit(m[1]), g: toUnit(m[2]), b: toUnit(m[3]), a};
  }
  return null;
};

/** True for a hard-coded mid-tone gray literal (the classic low-contrast annotation color). */
export const isGrayLiteral = (value) => {
  const c = parseCssColor(value);
  if (!c) return false;
  const chroma = (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) * 255;
  if (chroma > STATIC_HINT_THRESHOLDS.grayChroma) return false;
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  return lum >= STATIC_HINT_THRESHOLDS.grayLumMin && lum <= STATIC_HINT_THRESHOLDS.grayLumMax;
};

/**
 * Scan source texts for source-visible readability hints.
 * @param {{sources: Array<{rel: string, text: string}>, subtitleSize?: number}} input
 * @returns {{warnings: string[], hits: {lineNumbers: string[], smallText: string[], grayText: string[], smallSubtitle: string[]}}}
 */
export const scanStaticHints = ({sources = [], subtitleSize} = {}) => {
  const warnings = [];
  const hits = {lineNumbers: [], smallText: [], grayText: [], smallSubtitle: []};

  const subSize = Number(subtitleSize);
  if (Number.isFinite(subSize) && subSize > 0 && subSize < STATIC_HINT_THRESHOLDS.minSubtitlePx) {
    const msg = `project.json subtitle.fontSize ${subSize}px is below ${STATIC_HINT_THRESHOLDS.minSubtitlePx}px (${THRESHOLD_NOTE}); check the 960x540 thumbnail`;
    hits.smallSubtitle.push(`project.json: ${subSize}px`);
    warnings.push(`960: ${msg}`);
  }

  for (const {rel, text} of sources) {
    for (const m of text.matchAll(LINE_NUMBERS_RE)) {
      const raw = String(m[1] ?? m[2] ?? '').replace(/^['"]|['"]$/g, '');
      if (raw === 'false') continue;
      hits.lineNumbers.push(`${rel}: lineNumbers=${raw || 'on'}`);
    }
    for (const m of text.matchAll(FONT_SIZE_RE)) {
      const size = Number(m[1]);
      if (!Number.isFinite(size) || size >= STATIC_HINT_THRESHOLDS.minReadTextPx) continue;
      // Classify on the same line so one mono block does not reclassify the
      // next line's annotation text.
      const lineStart = text.lastIndexOf('\n', m.index) + 1;
      const lineEnd = text.indexOf('\n', m.index);
      const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd);
      if (MONO_NEAR_RE.test(line)) hits.smallText.push(`${rel}: code/terminal fontSize ${size}px`);
      else hits.smallText.push(`${rel}: text fontSize ${size}px`);
    }
    for (const m of text.matchAll(COLOR_RE)) {
      if (isGrayLiteral(m[1])) hits.grayText.push(`${rel}: ${m[1]}`);
    }
  }

  if (hits.lineNumbers.length) {
    warnings.push(`960: lineNumbers is switched on in ${[...new Set(hits.lineNumbers.map((h) => h.split(':')[0]))].join(', ')} — code line numbers are usually zero-information for beginners; check 960x540 or turn them off (${THRESHOLD_NOTE})`);
  }
  const codeHits = hits.smallText.filter((h) => h.includes('code/terminal'));
  const textHits = hits.smallText.filter((h) => h.includes('text fontSize'));
  if (codeHits.length) {
    warnings.push(`960: code/terminal font size below ${STATIC_HINT_THRESHOLDS.minReadTextPx}px at 1920×1080 (${codeHits.slice(0, 8).join('; ')}) — verify on 960×540; pixel-level cropping/gray text stays UNVERIFIABLE by static check (${THRESHOLD_NOTE})`);
  }
  if (textHits.length) {
    warnings.push(`960: readable text font size below ${STATIC_HINT_THRESHOLDS.minReadTextPx}px at 1920×1080 (${textHits.slice(0, 8).join('; ')}) — if it must be read on a phone, verify on 960×540; decoration can stay (${THRESHOLD_NOTE})`);
  }
  if (hits.grayText.length) {
    warnings.push(`960: hard-coded mid-tone gray text color (${[...new Set(hits.grayText)].slice(0, 8).join('; ')}) — check contrast on 960×540; pixel contrast stays UNVERIFIABLE by static check (${THRESHOLD_NOTE})`);
  }
  return {warnings, hits};
};
