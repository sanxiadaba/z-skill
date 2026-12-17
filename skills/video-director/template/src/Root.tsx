import React from 'react';
import {Composition} from 'remotion';
import {ensureFonts} from './fonts';
import {World} from './World';
import {FRAME} from './theme';
import {TOTAL} from './lib/cues';
import project from '../project.json';

ensureFonts();

export const Root: React.FC = () => (
  <Composition id="Main" component={World} durationInFrames={TOTAL} fps={project.fps ?? 30} width={FRAME.w} height={FRAME.h} />
);
