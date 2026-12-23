import timeline from '../data/timeline.json';

export type Word = {f: number; d?: number; text: string};
export type Sub = {start: number; end: number; text: string};
export type CharTiming = {ch: string; start: number; end: number; highlight: boolean};
export type Line = {
  id: string;
  sec?: number;
  text: string;
  start: number;
  dur: number;
  end: number;
  words: Word[];
  subs: Sub[];
  explainChars?: boolean;
  codeChars?: string;
  char_timeline?: CharTiming[];
};

export const TOTAL = timeline.totalFrames;
export const LINES = timeline.lines as Line[];
const byId = new Map(LINES.map((l) => [l.id, l]));

/** The narration line with this id (throws with a clear message if the id is wrong). */
export const line = (id: string): Line => {
  const l = byId.get(id);
  if (!l) throw new Error(`unknown cue id "${id}"; available: ${[...byId.keys()].join(', ')}`);
  return l;
};
/** Start frame of narration line `id`. */
export const c = (id: string): number => line(id).start;
/** End frame of narration line `id`. */
export const e = (id: string): number => line(id).end;

const norm = (s: string) => s.replace(/[^0-9A-Za-z\u4e00-\u9fff]/g, '');

/**
 * Frame where `word` starts being spoken in line `id`.
 * Match one normalized stream of all tokens, then pick occurrences in spoken
 * order. Do not prefer exact tokens: TTS may split a word across tokens.
 */
export const wt = (id: string, word: string, nth = 0): number => {
  const l = line(id);
  const words = l.words ?? [];
  const target = norm(word);
  const toks = words.map((w) => norm(w.text));
  const starts: number[] = [];
  let acc = 0;
  for (const t of toks) {
    starts.push(acc);
    acc += t.length;
  }
  const joined = toks.join('');
  const res: number[] = [];
  let from = 0;
  for (;;) {
    const i = target ? joined.indexOf(target, from) : -1;
    if (i < 0) break;
    // Pick the non-empty token whose normalized range contains i.
    const wi = toks.findIndex((t, j) => t.length > 0 && starts[j] <= i && i < starts[j] + t.length);
    if (wi < 0) {
      from = i + Math.max(1, target.length);
      continue;
    }
    const off = i - starts[wi];
    const tlen = toks[wi].length;
    let frame = l.start + words[wi].f;
    if (off > 0 && words[wi].d) frame += Math.floor((words[wi].d * off) / tlen);
    res.push(frame);
    from = i + Math.max(1, target.length);
  }
  if (res[nth] !== undefined) return res[nth];
  throw new Error(`word "${word}" (#${nth}) is not spoken in ${id}; available: ${words.map((w) => w.text).join(' | ')}`);
};

/** Start frame of the n-th subtitle cue (0-based) of line `id`. */
export const sub = (id: string, n: number): number => {
  const subs = line(id).subs ?? [];
  if (!subs[n]) throw new Error(`subtitle cue ${n} not found in ${id}`);
  return subs[n].start;
};

/** Start frame of the i-th spoken word of a line. */
export const w = (id: string, i: number): number => {
  const l = line(id);
  const words = l.words ?? [];
  if (!words.length) return l.start;
  const idx = Math.max(0, Math.min(i, words.length - 1));
  return l.start + words[idx].f;
};

export const SUBS: Sub[] = LINES.flatMap((l) => l.subs ?? [{start: l.start, end: l.end, text: l.text}]);
export const currentSub = (frame: number): Sub | undefined => SUBS.find((s) => frame >= s.start && frame < s.end);

/**
 * Per-character frames of a cue that declares explainChars/char_timeline.
 * Frames in timeline.json are relative to the cue start (like words); this
 * helper returns absolute frames. Returns [] when the cue has no semantic
 * char timeline; check.mjs requires explainChars cues to carry one and the
 * scene to consume it.
 */
export const charFrames = (id: string): CharTiming[] => {
  const l = line(id);
  return (l.char_timeline ?? []).map((c) => ({
    ch: c.ch,
    start: l.start + c.start,
    end: l.start + c.end,
    highlight: !!c.highlight,
  }));
};

/** Characters already revealed at `frame` (progress from the semantic timeline). */
export const charsAt = (id: string, frame: number): CharTiming[] => charFrames(id).filter((c) => frame >= c.start);

/** The character being explained at `frame` (its highlight window), if any. */
export const highlightedAt = (id: string, frame: number): CharTiming | undefined =>
  charFrames(id).find((c) => c.highlight && frame >= c.start && frame < c.end);
