// Motion-strip planning shared by review-kit.mjs and its unit tests.
// Primary path: group frames by lab/storyboard.json shots (each shot maps to its
// consecutive narration cues). Fallback for legacy projects without a storyboard:
// group by timeline `sec`. Each strip always includes the entry/transition window
// and evenly sampled interior frames.
import {secGroups} from './_shotcraft.mjs';

const clampFrame = (n, total) => Math.max(0, Math.min(Math.max(0, total - 1), Math.round(n)));
const uniqSorted = (arr) => [...new Set(arr)].sort((a, b) => a - b);

/** Frames for one group: up to 8 frames around the entry cut + up to 8 interior frames. */
export const motionFramesForGroup = (group, totalFrames, maxFrames = 16) => {
  const total = Math.max(1, Number(totalFrames) || 1);
  const start = clampFrame(group.start, total);
  const end = Math.max(start + 1, Math.min(total, Math.round(group.end)));
  const boundaryOffsets = [-8, -4, 0, 4, 8, 12, 16, 20];
  const boundary = uniqSorted(boundaryOffsets.map((o) => clampFrame(start + o, total)));
  const interiorStart = Math.min(end - 1, start + 24);
  const interiorEnd = Math.max(interiorStart, end - 1);
  const interior = [];
  const n = 8;
  for (let i = 0; i < n; i++) {
    const f = interiorEnd === interiorStart ? interiorStart : interiorStart + ((interiorEnd - interiorStart) * i) / (n - 1);
    interior.push(clampFrame(f, total));
  }
  let frames = uniqSorted([...boundary, ...interior]);
  // Guarantee the final hold frame is represented for short/single-shot sections.
  if (!frames.includes(end - 1)) frames.push(clampFrame(end - 1, total));
  frames = uniqSorted(frames);
  if (frames.length > maxFrames) {
    const picked = [];
    for (let i = 0; i < maxFrames; i++) {
      picked.push(frames[Math.round((i * (frames.length - 1)) / (maxFrames - 1))]);
    }
    frames = uniqSorted(picked);
  }
  return {frames, boundary: uniqSorted(boundary.filter((f) => frames.includes(f))), interior: interior.filter((f) => frames.includes(f))};
};

/**
 * Build the motion plan from timeline + optional storyboard.
 * Storyboard path requires valid shots whose cues exist in timeline; otherwise
 * falls back to `sec` groups with an explicit warning (legacy compatibility).
 */
export const buildMotionPlan = (timeline, storyboard, options = {}) => {
  const fps = Number(options.fps ?? timeline?.fps ?? 30);
  const total = Number(timeline?.totalFrames ?? 0);
  if (!Number.isFinite(total) || total <= 0) throw new Error('timeline.totalFrames is invalid');
  const lines = Array.isArray(timeline?.lines) ? timeline.lines : [];
  const byId = new Map(lines.map((l) => [l.id, l]));
  const warnings = [];
  let usedStoryboard = false;
  let groups = [];

  const shots = Array.isArray(storyboard?.shots) ? storyboard.shots : [];
  if (shots.length) {
    const mapped = [];
    let ok = true;
    for (const shot of shots) {
      const cues = Array.isArray(shot?.cues) ? shot.cues : [];
      if (!cues.length || cues.some((id) => !byId.has(id))) {
        ok = false;
        break;
      }
      const ls = cues.map((id) => byId.get(id));
      const inOrder = cues.every((id, i) => i === 0 || lines.indexOf(ls[i]) > lines.indexOf(ls[i - 1]));
      if (!inOrder) {
        ok = false;
        break;
      }
      const start = Math.min(...ls.map((l) => Number(l.start)));
      const end = Math.max(...ls.map((l) => Number(l.end)));
      mapped.push({
        id: shot.id || `shot_${mapped.length + 1}`,
        title: shot.action || shot.card || '',
        start,
        end,
        kind: 'shot',
        shot,
        cues,
      });
    }
    if (ok && mapped.length) {
      groups = mapped;
      usedStoryboard = true;
    } else {
      warnings.push('lab/storyboard.json 存在但 shots/cues 无法与 timeline 对应；已回退按 sec 分组，无法验证分镜一致性');
    }
  } else {
    warnings.push('缺 lab/storyboard.json 或 shots 为空；按 timeline sec 分组回退，无法验证分镜一致性');
  }

  if (!usedStoryboard) {
    groups = secGroups(timeline).map((g) => ({...g, kind: 'sec', shot: null}));
  }
  const plan = groups.map((g) => ({
    ...g,
    frames: motionFramesForGroup(g, total, options.maxFrames ?? 16).frames,
  }));
  if (plan.some((g) => !g.frames.length)) throw new Error('motion plan produced an empty frame list');
  return {fps, totalFrames: total, groups: plan, usedStoryboard, warnings};
};

const sec = (f, fps) => (Number(f) / Number(fps)).toFixed(2);
const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\r?\n/g, ' ');

/** Markdown description for review-kit's motion.md (also unit-tested). */
export const renderMotionPlanMarkdown = (plan, options = {}) => {
  const fps = plan.fps;
  const lines = [];
  lines.push('# 验收材料：运动条带与分镜', '');
  lines.push(`- 视频：${options.videoName || '成片.mp4'}（${sec(plan.totalFrames, fps)} s，${fps} fps，${plan.totalFrames} 帧）`);
  lines.push(`- 分组依据：${plan.usedStoryboard ? '`lab/storyboard.json` 的逐镜边界（每镜 = 首 cue start .. 末 cue end）' : '`timeline.json` 的 sec 分组（回退；无法验证分镜一致性）'}`);
  for (const w of plan.warnings || []) lines.push(`- 注意：${w}`);
  lines.push('- 每张 `motion_*.png`：4 列；帧号顺序见下表（每格左上角也有帧号）。条带含入场/切点窗口与镜内均匀抽样，用于检查节奏、动效、转场与 hold；**不是连续播放，听感/连续播放需人工复核**。');
  lines.push('');
  lines.push('| 组 | 类型 | 起始帧(秒) | 结束帧(秒) | 帧数 | 帧号顺序 | 条带 | 分镜/Card |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const g of plan.groups) {
    const frames = g.frames.join(',');
    const shot = g.shot;
    const meta = shot
      ? `card=${shot.card}; action=${shot.action}; in=${shot.transitionIn}; out=${shot.transitionOut}; hold=${shot.holdFrames}f; sfx=${Array.isArray(shot.sfx) ? shot.sfx.length : 0}`
      : `sec=${g.sec}`;
    lines.push(`| ${cell(g.id)} | ${g.kind === 'shot' ? 'shot' : 'sec(回退)'} | ${sec(g.start, fps)} (${g.start}) | ${sec(g.end, fps)} (${g.end}) | ${g.frames.length} | ${frames} | motion_${cell(g.id)}.png | ${cell(meta)} |`);
  }
  lines.push('');
  return lines.join('\n') + '\n';
};
