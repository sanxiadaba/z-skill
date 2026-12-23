import {Easing, interpolate, spring} from 'remotion';

export const E = {
  out: Easing.bezier(0, 0, 0.2, 1),
  inOut: Easing.bezier(0.4, 0, 0.6, 1),
  in: Easing.bezier(0.5, 0, 1, 1),
  soft: Easing.bezier(0.25, 0.46, 0.45, 0.94),
  pen: Easing.bezier(0.35, 0.05, 0.25, 1),
  pop: Easing.bezier(0.34, 1.4, 0.64, 1),
  snap: Easing.bezier(0.16, 1, 0.3, 1),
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

/** Progress per item with an accelerating/erratic start — use for lists, tokens, cards. */
export const stagger = (
  frame: number,
  start: number,
  count: number,
  interval = 4,
  dur = 18,
  easing: (n: number) => number = E.out,
) => Array.from({length: count}, (_, i) => p(frame, start + i * interval, dur, easing));

/** Spring/overshoot for moments that should land with physical weight (use sparingly). */
export const springPop = (
  frame: number,
  start: number,
  fps = 30,
  config: {damping?: number; stiffness?: number; mass?: number} = {damping: 14, stiffness: 120, mass: 0.7},
) => spring({frame: Math.max(0, frame - start), fps, config});

export type CameraState = {x?: number; y?: number; scale?: number; rotate?: number};

/** Interpolate a camera state with a single easing; pair with cameraCss(). */
export const camera = (
  frame: number,
  start: number,
  dur: number,
  from: CameraState = {},
  to: CameraState = {},
  easing: (n: number) => number = E.inOut,
): Required<CameraState> => {
  const t = p(frame, start, Math.max(1, dur), easing);
  return {
    x: lerp(from.x ?? 0, to.x ?? 0, t),
    y: lerp(from.y ?? 0, to.y ?? 0, t),
    scale: lerp(from.scale ?? 1, to.scale ?? 1, t),
    rotate: lerp(from.rotate ?? 0, to.rotate ?? 0, t),
  };
};

export const cameraCss = ({x, y, scale, rotate}: Required<CameraState>) =>
  `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)}) rotate(${rotate.toFixed(3)}deg)`;

/** Clip-path reveal (0..1) from one edge; useful for titles, cards and underlines. */
export const revealClip = (progress: number, from: 'left' | 'right' | 'top' | 'bottom' = 'left') => {
  const hidden = (1 - clamp01(progress)) * 100;
  switch (from) {
    case 'right':
      return `inset(0 0 0 ${hidden.toFixed(2)}%)`;
    case 'top':
      return `inset(0 0 ${hidden.toFixed(2)}% 0)`;
    case 'bottom':
      return `inset(${hidden.toFixed(2)}% 0 0 0)`;
    default:
      return `inset(0 ${hidden.toFixed(2)}% 0 0)`;
  }
};

/** Type-on text at `cps` characters per second (deterministic). */
export const typeOn = (frame: number, start: number, text: string, fps = 30, cps = 18) => {
  const chars = [...text];
  const n = Math.max(0, Math.min(chars.length, Math.floor(((frame - start) / fps) * cps)));
  return chars.slice(0, n).join('');
};

/** Marker/highlight sweep progress: put in background-size or a clipped bar width. */
export const highlight = (frame: number, start: number, dur = 16) => p(frame, start, dur, E.out);

/** deterministic pseudo random in [0,1) */
export const rnd = (seed: number) => {
  let t = (seed + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** seeded gaussian-ish noise in [-1,1] */
export const noise = (seed: number) => rnd(seed) * 2 - 1;
