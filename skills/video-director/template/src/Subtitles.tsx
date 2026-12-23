import React from 'react';
import {useCurrentFrame} from 'remotion';
import {C, F} from './theme';
import {currentSub} from './lib/cues';
import project from '../project.json';

/**
 * Presentational lower-third subtitle overlay — no timeline/data dependency, so
 * sample stills and regression frames can import the exact production style.
 * Default: white text + dark outline/drop shadow, no background strip. Set
 * `subtitleScrim` in theme.ts to a non-transparent color only if you explicitly
 * want an optional dark bottom gradient; it is drawn only while text is shown.
 */
export const SubtitleOverlay: React.FC<{text?: string}> = ({text}) => {
  if (!text) return null;
  const size = Number(project.subtitle?.fontSize ?? 46) || 46;
  const bottom = Number(project.subtitle?.bottom ?? 84);
  const maxWidth = Number(project.subtitle?.maxWidth ?? 1760) || 1760;
  const chars = [...text];
  const em = chars.reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.55), 0);
  const fit = Math.min(1, maxWidth / (em * size + chars.length * 1.5));
  const scrim = String(C.subtitleScrim ?? 'transparent');
  return (
    <>
      {scrim !== 'transparent' ? (
        <div style={{position: 'absolute', left: 0, bottom: 0, width: 1920, height: 190, background: `linear-gradient(to top, ${scrim} 0%, transparent 100%)`, pointerEvents: 'none'}} />
      ) : null}
      <div
        style={{
          position: 'absolute',
          left: 0,
          width: 1920,
          bottom: Number.isFinite(bottom) ? bottom : 84,
          textAlign: 'center',
          fontFamily: F.sans,
          fontWeight: 700,
          fontSize: size * fit,
          lineHeight: 1.3,
          letterSpacing: 1.2,
          color: C.subtitleInk,
          whiteSpace: 'nowrap',
          textShadow: [
            `-3px -3px 0 ${C.subtitleStroke}`,
            `3px -3px 0 ${C.subtitleStroke}`,
            `-3px 3px 0 ${C.subtitleStroke}`,
            `3px 3px 0 ${C.subtitleStroke}`,
            `-3px 0 0 ${C.subtitleStroke}`,
            `3px 0 0 ${C.subtitleStroke}`,
            `0 -3px 0 ${C.subtitleStroke}`,
            `0 3px 0 ${C.subtitleStroke}`,
            '0 6px 12px rgba(0,0,0,0.55)',
          ].join(', '),
        }}
      >
        {text}
      </div>
    </>
  );
};

/** Burned-in subtitles from timeline.json (one cue per frame). */
export const Subtitles: React.FC = () => {
  const f = useCurrentFrame();
  const sub = currentSub(f);
  return <SubtitleOverlay text={sub?.text} />;
};
