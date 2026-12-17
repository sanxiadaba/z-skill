import {Easing, interpolate} from 'remotion';

export const E = {
  out: Easing.bezier(0, 0, 0.2, 1),
  inOut: Easing.bezier(0.4, 0, 0.6, 1),
  in: Easing.bezier(0.5, 0, 1, 1),
  soft: Easing.bezier(0.25, 0.46, 0.45, 0.94),
  pen: Easing.bezier(0.35, 0.05, 0.25, 1),
  pop: Easing.bezier(0.34, 1.4, 0.64, 1),
};

/** 0..1 progress starting at `start`, lasting `dur` frames, clamped. */
export const p = (frame: number, start: number, dur: number, easing: (n: number) => number = E.out) =>
  interpolate(frame, [start, start + Math.max(1, dur)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing,
  });

/** in/out envelope: fades in at `from`, fades out ending at `to` (if given). */
export const env = (frame: number, from: number, to?: number, inDur = 12, outDur = 10) => {
  const a = p(frame, from, inDur);
  const b = to === undefined ? 1 : 1 - p(frame, to - outDur, outDur, E.in);
  return Math.min(a, b);
};

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** deterministic pseudo random in [0,1) */
export const rnd = (seed: number) => {
  let t = (seed + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** seeded gaussian-ish noise in [-1,1] */
export const noise = (seed: number) => rnd(seed) * 2 - 1;
