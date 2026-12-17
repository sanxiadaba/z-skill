import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/700.css';
import '@fontsource/jetbrains-mono/800.css';
import '@fontsource/noto-sans-sc/400.css';
import '@fontsource/noto-sans-sc/500.css';
import '@fontsource/noto-sans-sc/700.css';
import '@fontsource/noto-serif-sc/600.css';
import '@fontsource/noto-serif-sc/700.css';
import '@fontsource/noto-serif-sc/900.css';
import 'lxgw-wenkai-webfont/lxgwwenkai-regular.css';
import 'lxgw-wenkai-webfont/lxgwwenkai-bold.css';
import {cancelRender, continueRender, delayRender} from 'remotion';
import charset from './data/charset.json';

const SPECS = [
  '400 40px "JetBrains Mono"',
  '500 40px "JetBrains Mono"',
  '700 40px "JetBrains Mono"',
  '800 40px "JetBrains Mono"',
  '400 40px "Noto Sans SC"',
  '500 40px "Noto Sans SC"',
  '700 40px "Noto Sans SC"',
  '600 40px "Noto Serif SC"',
  '700 40px "Noto Serif SC"',
  '900 40px "Noto Serif SC"',
  '400 40px "LXGW WenKai"',
  '700 40px "LXGW WenKai"',
];

let started = false;

/** Load every font face needed for the characters used on screen; blocks rendering until ready. */
export const ensureFonts = () => {
  if (started || typeof document === 'undefined') return;
  started = true;
  const handle = delayRender('load fonts');
  Promise.all(SPECS.map((s) => document.fonts.load(s, charset.text)))
    .then(() => document.fonts.ready)
    .then(() => continueRender(handle))
    .catch((err) => cancelRender(err));
};
