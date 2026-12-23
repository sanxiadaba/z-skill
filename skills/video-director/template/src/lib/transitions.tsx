import React from 'react';
import {useCurrentFrame} from 'remotion';
import {E, p} from './anim';

export type TransitionKind = 'wipe' | 'push' | 'zoom' | 'flash' | 'fade';
export type TransitionDirection = 'left' | 'right' | 'up' | 'down';

/**
 * Lightweight entering transition for a scene/shot wrapper. `at` is the first
 * frame of the incoming shot; `dur` is the transition length. No extra packages.
 * Example: <Transition kind="wipe" at={c('n04')} direction="left"><MyShot /></Transition>
 */
export const Transition: React.FC<{
  kind: TransitionKind;
  at: number;
  dur?: number;
  direction?: TransitionDirection;
  children: React.ReactNode;
}> = ({kind, at, dur = 14, direction = 'left', children}) => {
  const f = useCurrentFrame();
  const q = p(f, at, Math.max(1, dur), E.out);
  const style: React.CSSProperties = {position: 'absolute', inset: 0};

  if (kind === 'wipe') {
    const hidden = (1 - q) * 100;
    if (direction === 'left') style.clipPath = `inset(0 ${hidden}% 0 0)`;
    else if (direction === 'right') style.clipPath = `inset(0 0 0 ${hidden}% )`;
    else if (direction === 'up') style.clipPath = `inset(${hidden}% 0 0 0)`;
    else style.clipPath = `inset(0 0 ${hidden}% 0)`;
  } else if (kind === 'push') {
    const d = (1 - q) * 100;
    if (direction === 'left') style.transform = `translateX(${-d}%)`;
    else if (direction === 'right') style.transform = `translateX(${d}%)`;
    else if (direction === 'up') style.transform = `translateY(${-d}%)`;
    else style.transform = `translateY(${d}%)`;
  } else if (kind === 'zoom') {
    style.opacity = q;
    style.transform = `scale(${1.08 - 0.08 * q})`;
    style.filter = `blur(${(1 - q) * 8}px)`;
  } else if (kind === 'flash') {
    style.opacity = Math.min(1, q * 1.6);
    style.transform = `scale(${1.02 - 0.02 * q})`;
  } else {
    style.opacity = q;
  }

  return (
    <div style={style}>
      {children}
      {kind === 'flash' ? (
        <div style={{position: 'absolute', inset: 0, background: '#fff', opacity: Math.max(0, 1 - q * 2.2), pointerEvents: 'none'}} />
      ) : null}
    </div>
  );
};
