import React from 'react';
import {useCurrentFrame} from 'remotion';
import {C, F} from './theme';
import {currentSub} from './lib/cues';
import project from '../project.json';

/** Burned-in subtitles from timeline.json (one line per cue). */
export const Subtitles: React.FC = () => {
  const f = useCurrentFrame();
  const sub = currentSub(f);
  const size = project.subtitle?.fontSize ?? 46;
  // Shrink a long cue instead of letting it run off-screen.
  const chars = sub ? [...sub.text] : [];
  const em = chars.reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.55), 0);
  const fit = sub ? Math.min(1, 1760 / (em * size + chars.length * 1.5)) : 1;
  return (
    <>
      <div style={{position: 'absolute', left: 0, bottom: 0, width: 1920, height: 190, background: `linear-gradient(to top, ${C.paper} 0%, rgba(243,238,227,0.95) 52%, rgba(243,238,227,0) 100%)`}} />
      {sub ? (
        <div style={{position: 'absolute', left: 0, width: 1920, bottom: 54, textAlign: 'center', fontFamily: F.sans, fontWeight: 500, fontSize: size * fit, lineHeight: 1.25, letterSpacing: 1.5, color: C.ink, whiteSpace: 'nowrap', textShadow: `0 0 6px ${C.paper}, 0 0 14px ${C.paper}, 0 0 22px ${C.paper}`}}>
          {sub.text}
        </div>
      ) : null}
    </>
  );
};
