import React from 'react';
import {useCurrentFrame} from 'remotion';
import {C, F} from '../theme';
import {E, p} from '../lib/anim';
import {c} from '../lib/cues';
import project from '../../project.json';

/**
 * Minimal starter scene. Replace this file with the episode's own visuals —
 * draw with plain HTML/CSS/SVG in React; reusable helpers live in src/lib.
 */
export const Scene: React.FC = () => {
  const f = useCurrentFrame();
  return (
    <div style={{position: 'absolute', left: 120, right: 120, top: 420, textAlign: 'center', fontFamily: F.serif, fontWeight: 900, fontSize: 88, lineHeight: 1.2, color: C.ink, opacity: p(f, c('n01'), 18, E.out)}}>
      {project.title}
    </div>
  );
};
