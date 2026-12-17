import timeline from '../data/timeline.json';

export type Word = {f: number; d?: number; text: string};
export type Sub = {start: number; end: number; text: string};
export type Line = {id: string; sec?: number; text: string; start: number; dur: number; end: number; words: Word[]; subs: Sub[]};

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

/** Frame where `word` starts being spoken in line `id`; matches an exact spoken token first, then a phrase across tokens. */
export const wt = (id: string, word: string, nth = 0): number => {
  const l = line(id);
  const words = l.words ?? [];
  const exact = words.filter((w) => w.text === word).map((w) => l.start + w.f);
  if (exact[nth] !== undefined) return exact[nth];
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
    let wi = 0;
    for (let j = 0; j < starts.length; j++) if (starts[j] <= i) wi = j;
    res.push(l.start + words[wi].f);
    from = i + Math.max(1, target.length);
  }
  if (res[nth] !== undefined) return res[nth];
  throw new Error(`word "${word}" (#${nth}) is not spoken in ${id}; available: ${words.map((w) => w.text).join(' | ')}`);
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
