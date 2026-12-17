import React from 'react';
import {AbsoluteFill} from 'remotion';
import {C} from './theme';
import {Scene} from './scenes/Scene';
import {Subtitles} from './Subtitles';

/** Background + your scene + burned-in subtitles. Replace/extend freely. */
export const World: React.FC = () => (
  <AbsoluteFill style={{background: C.paper, overflow: 'hidden'}}>
    <Scene />
    <Subtitles />
  </AbsoluteFill>
);
