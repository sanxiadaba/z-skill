// Shared word matching for check.mjs. The template (src/lib/cues.ts) and mix.py
// implement the same rule: one normalized stream over all spoken tokens, then
// occurrences in spoken order. Never prefer exact tokens first: TTS can split
// a word across tokens (e.g. "对数" + "组"), and that would reorder occurrences.
export const normWord = (s) => String(s ?? '').replace(/[^0-9A-Za-z\u4e00-\u9fff]/g, '');

/**
 * Matches for `word` in a timeline line, in spoken order. `frame` interpolates
 * inside the token when TTS split the word mid-token; `ambiguous` marks a match
 * wholly inside a longer token (e.g. "数据" inside "数据库"), where the author
 * may have meant a different word.
 */
export const wordMatches = (line, word) => {
  const words = line?.words ?? [];
  const target = normWord(word);
  if (!target) return [];
  const toks = words.map((w) => normWord(w.text));
  const starts = [];
  let acc = 0;
  for (const t of toks) {
    starts.push(acc);
    acc += t.length;
  }
  const joined = toks.join('');
  const matches = [];
  let from = 0;
  for (;;) {
    const i = joined.indexOf(target, from);
    if (i < 0) break;
    // Pick the non-empty token whose normalized range contains i. Punctuation
    // tokens have length 0 and must not steal the match.
    const wi = toks.findIndex((t, j) => t.length > 0 && starts[j] <= i && i < starts[j] + t.length);
    if (wi < 0) {
      from = i + Math.max(1, target.length);
      continue;
    }
    const off = i - starts[wi];
    const tlen = toks[wi].length;
    const w = words[wi];
    let frame = line.start + w.f;
    if (off > 0 && w.d) frame += Math.floor((w.d * off) / tlen);
    const inside = off + target.length <= tlen;
    matches.push({
      frame,
      token: w.text,
      offset: off,
      ambiguous: inside && target.length < tlen,
    });
    from = i + Math.max(1, target.length);
  }
  return matches;
};

/** Frames where `word` starts being spoken, in spoken order. */
export const wordFrames = (line, word) => wordMatches(line, word).map((m) => m.frame);
