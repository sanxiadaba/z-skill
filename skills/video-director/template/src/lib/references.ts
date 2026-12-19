import timeline from '../data/timeline.json';

type TimelineShape = {totalFrames?: number; referencesFrames?: number};
const tl = timeline as unknown as TimelineShape;

const total = Number(tl.totalFrames ?? 0);
const frames = Number(tl.referencesFrames ?? 0);

/** Frames reserved for the references end screen (written by timeline.py). */
export const REFERENCES_FRAMES = Number.isFinite(frames) && frames > 0 ? Math.round(frames) : 0;
/** First frame of the references end screen. */
export const REFERENCES_START = Math.max(0, total - REFERENCES_FRAMES);
