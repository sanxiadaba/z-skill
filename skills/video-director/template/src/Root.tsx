import React from 'react';
import {Composition} from 'remotion';
import {ensureFonts} from './fonts';
import {World} from './World';
import {FRAME} from './theme';
import {TOTAL} from './lib/cues';

ensureFonts();

export const Root: React.FC = () => (
  <Composition id="Main" component={World} durationInFrames={TOTAL} fps={FRAME.fps} width={FRAME.w} height={FRAME.h} />
);
