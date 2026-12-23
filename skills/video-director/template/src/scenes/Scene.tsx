import React from 'react';
import {AbsoluteFill, useCurrentFrame} from 'remotion';
import {C, F} from '../theme';
import {E, camera, cameraCss, p, revealClip, springPop, stagger} from '../lib/anim';
import {c, charsAt, highlightedAt, TOTAL} from '../lib/cues';
import project from '../../project.json';

/**
 * Starter scene with a real motion arc. Replace it freely — the episode's
 * storyboard (lab/storyboard.json), selected video-shotcraft cards and their
 * demo TSX are the source of truth for shots, pacing, transitions and sound.
 * Draw with plain HTML/CSS/SVG; reusable helpers live in src/lib.
 */
export const Scene: React.FC = () => {
  const f = useCurrentFrame();
  const n1 = c('n01');
  const n2 = c('n02');
  const titleIn = p(f, n1, 24, E.out);
  const cam = camera(f, 0, TOTAL, {scale: 1.045, x: 10}, {scale: 1, x: 0}, E.inOut);
  const cards = stagger(f, n2 + 6, 3, 7, 18, E.out);
  const pop = springPop(f, n1 + 18);
  // Semantic character timeline starter: chars appear at the frames declared
  // in narration.json (char_timeline), and the character being explained is
  // highlighted while its window is open. Never replace this with an even
  // "2 frames per character" typewriter — check.mjs rejects uniform timelines.
  const chars = charsAt('n03', f);
  const currentChar = highlightedAt('n03', f);
  return (
    <AbsoluteFill style={{overflow: 'hidden', background: `radial-gradient(circle at 22% 18%, ${C.card} 0%, ${C.paper} 48%, #E8E1D2 100%)`, fontFamily: F.sans}}>
      {/* subtle paper grid: keep decoration behind the content */}
      <AbsoluteFill style={{opacity: 0.35, backgroundImage: `linear-gradient(${C.rule} 1px, transparent 1px), linear-gradient(90deg, ${C.rule} 1px, transparent 1px)`, backgroundSize: '72px 72px', maskImage: 'linear-gradient(to bottom, black, transparent 82%)'}} />
      <AbsoluteFill style={{transform: cameraCss(cam), transformOrigin: '50% 46%'}}>
        <div style={{position: 'absolute', left: 122, top: 168, fontFamily: F.mono, fontSize: 25, letterSpacing: 7, color: C.ink3, opacity: titleIn}}>
          VIDEO-DIRECTOR / STARTER
        </div>
        <div style={{position: 'absolute', left: 116, right: 116, top: 248, fontFamily: F.serif, fontWeight: 900, fontSize: 104, lineHeight: 1.12, color: C.ink, opacity: titleIn, transform: `translateY(${(1 - titleIn) * 34}px)`, clipPath: revealClip(titleIn, 'left')}}>
          {project.title}
        </div>
        <div style={{position: 'absolute', left: 124, top: 452, width: 420 * p(f, n1 + 14, 26, E.out), height: 8, borderRadius: 4, background: C.red, opacity: 0.92}} />
        <div style={{position: 'absolute', left: 124, top: 504, fontFamily: F.sans, fontSize: 38, lineHeight: 1.5, color: C.ink2, opacity: p(f, n1 + 16, 22, E.out)}}>
          把文案放进文件夹，其余交给分镜、动效与声音。
        </div>
        <div style={{position: 'absolute', left: 120, top: 680, display: 'flex', gap: 28}}>
          {['shotcraft 镜头卡', '分镜与节奏', '独立质量验收'].map((label, i) => (
            <div key={label} style={{padding: '22px 30px', borderRadius: 16, background: C.card, border: `1px solid ${C.rule}`, boxShadow: '0 18px 40px rgba(27,27,31,0.10)', fontFamily: F.mono, fontSize: 26, color: C.ink, opacity: cards[i], transform: `translateY(${(1 - cards[i]) * 26}px) scale(${0.96 + 0.04 * cards[i]})`}}>
              {label}
            </div>
          ))}
        </div>
        <div style={{position: 'absolute', right: 120, top: 610, width: 180, height: 180, borderRadius: 90, border: `2px solid ${C.rule}`, opacity: 0.7 * pop, transform: `scale(${0.7 + 0.3 * pop})`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: F.mono, fontSize: 22, color: C.ink3}}>
          30 fps
        </div>
        {chars.length > 0 && (
          <div style={{position: 'absolute', left: 124, top: 792, display: 'flex', gap: 4, fontFamily: F.mono, fontSize: 46, color: C.ink}}>
            {chars.map((ch) => {
              const active = currentChar && currentChar.start === ch.start && currentChar.end === ch.end;
              return (
                <span key={ch.start} style={{opacity: active ? 1 : 0.62, color: active ? C.red : C.ink, transform: `translateY(${active ? -4 : 0}px)`}}>
                  {ch.ch}
                </span>
              );
            })}
          </div>
        )}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
