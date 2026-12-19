// Shared SRT timing/formatting/parsing for srt.mjs and check.mjs.
const TIME_RE = /^(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})$/;

export const frameToMs = (frame, fps) => Math.round((Number(frame) / Number(fps)) * 1000);

export const srtTimeMs = (ms) => {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
};

export const srtTime = (frame, fps) => srtTimeMs(frameToMs(frame, fps));

/** Cues in the same order as srt.mjs emits them. */
export const timelineCues = (timeline) => {
  const fps = Number(timeline.fps);
  const cues = [];
  for (const line of timeline.lines || []) {
    for (const sub of line.subs || []) {
      cues.push({
        index: String(cues.length + 1),
        startMs: frameToMs(sub.start, fps),
        endMs: frameToMs(sub.end, fps),
        text: String(sub.text ?? ''),
      });
    }
  }
  return cues;
};

export const buildSrt = (timeline) => {
  return timelineCues(timeline)
    .map((c) => `${c.index}\n${srtTimeMs(c.startMs)} --> ${srtTimeMs(c.endMs)}\n${c.text}\n`)
    .join('\n');
};

const ms = (h, m, s, r) => ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(r);

/**
 * Parse an SRT into {cues, errors}. A malformed block is an error, never
 * silently skipped. Text may span multiple lines.
 */
export const parseSrt = (raw) => {
  const clean = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!clean) return {cues: [], errors: []};
  const blocks = clean.split(/\n(?=\d+\n\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*)/);
  const cues = [];
  const errors = [];
  for (const [bi, rawBlock] of blocks.entries()) {
    const block = rawBlock.replace(/\n+$/, '');
    const lines = block.split('\n');
    if (lines.length < 3) {
      errors.push(`cue ${bi + 1}: expected index, time line and text`);
      continue;
    }
    const index = lines[0].trim();
    const m = lines[1].match(TIME_RE);
    if (!m) {
      errors.push(`cue ${bi + 1}: unreadable time line "${lines[1]}"`);
      continue;
    }
    cues.push({
      index,
      startMs: ms(m[1], m[2], m[3], m[4]),
      endMs: ms(m[5], m[6], m[7], m[8]),
      text: lines.slice(2).join('\n'),
    });
  }
  return {cues, errors};
};
