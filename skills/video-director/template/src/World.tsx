import React from 'react';
import {AbsoluteFill, useCurrentFrame} from 'remotion';
import {C} from './theme';
import {Scene} from './scenes/Scene';
import {Subtitles} from './Subtitles';
import {References} from './References';
import {REFERENCES_START} from './lib/references';

/** Background + your scene + burned-in subtitles. Replace/extend freely. */
export const World: React.FC = () => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{background: C.paper, overflow: 'hidden'}}>
      <Scene />
      {frame < REFERENCES_START ? <Subtitles /> : null}
      <References />
    </AbsoluteFill>
  );
};
