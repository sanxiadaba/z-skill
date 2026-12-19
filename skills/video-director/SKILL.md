---
name: video-director
description: 把一个文件夹里的文案做成 B站横屏计算机科普视频：改写文案、晓晓配音、对齐字幕、写 Remotion 画面、混音、渲染、独立验收、交付成片。用户只说“文件夹在这里，开始制作”。Use when the user wants a Bilibili landscape CS/science explainer video from a script in a folder, or invokes /video-director.
---

# video-director · 导演与总制作人

用户只做三步：把文案放进一个文件夹 → 告诉你文件夹在哪 → 说“开始制作”。之后全部由你自主完成，直接交付最终成片。**不问用户风格/时长/分镜/技术问题**；缺信息、缺素材自己决定并写进交付说明。用户是新手，你负责判断和结果。

创作标准（用户随消息给出长提示词时，以它为准）：保留原稿意图；面向没接触过本期主题的观众；画面承担讲解而不是字幕卡；先出低清整片粗剪；朗读稿与字幕分开、读音按语义；核实关键事实、不虚构；独立验收（陌生观众 + 原稿作者两个视角，先看作品再看说明）；如实说明未验证处。没有提示词时按同一精神做。

## 工作方式
- 流程门以 work 为准：开工许可、计划审查、完工审都走 work；本 skill 的“自动完成”不豁免这些门。
- 事实门（与 work 共用同一账本）：项目 `.dsh/facts.json` 是唯一事实源。`new.mjs` 只初始化 `video.narration`/`video.coverage`，不预填证据；最终视频前必须按 `skills/work/references/facts.md` 为每个旁白事实断言建立 claim/source/environment，完成独立语义审查并写 `video.coverage`（一条 fact segment 恰好一个 supported claim，claim.statement 与 segment 文本一致；opinion/transition 不携带事实 claim）和独立的 `video.review`。`video.review` 必须同时写 `assertionsChecked: true` 与 `readChecked: true`；后者要求审查者核对真正送入 TTS 的 `read`，任何与 `text` 的差异只能是读音/断句，不得夹带未审断言。缺账本、缺覆盖、未支持的 claim、过期环境/来源、过期 review 都会让最终构建失败。
- 片尾引用、`发布信息.md` 的“引用资料”、`来源与许可.md` 全部由同一账本生成：`facts cite --video` → `src/data/references.json`，`references-layout.json` 控制分页/字号；片尾时长和标题由 `project.json.referencesSeconds`/`referencesTitle` 明确配置（totalFrames = 旁白 + `tailSeconds` + `referencesSeconds`，最后 `referencesSeconds` 秒是引用尾屏），`timeline.py`/check 的 totalFrames 包含它。`project.json.credits` 必须非空。不要手写引用清单、发布信息中的引用段或来源与许可副本；要改就改账本/`credits` 后重建。`standard` 来源要写 `publicationStatus`（formal/draft/superseded/unknown），片尾与来源文件会显示版次状态。
- 先读文案再动手。能跑的命令/代码真跑取证（存到项目 `lab/`）；查不到依据的宁可不写。先把一页判断写进项目 `.dsh/state.md`：观点、观众、3–5 个核心画面、时长、风险。画面每期现写，不套固定风格；需要镜头/审美/声音设计参考时按需查 video-shotcraft 的参考文档，不必通读，也不要修改或复制它的本体。不要额外生造 `怎么用.md` 之类的说明文件。
- 文案写进 `src/data/narration.json`：一条一句；`text` 是字幕（正确写法），`read` 是朗读稿（缩写逐字母、数字/符号写汉字、多音字用同音字锁定）；`gap` 是句前停顿秒；一句拆两行字幕用 `|`（text 与 read 的 `|` 数相同）。字幕自动烧录，时长由配音决定。改文案后重跑 build，cue 与音效会按时间线自动跟随。
- 画面写在 `src/scenes/Scene.tsx`（模板只是最小骨架，可完全重写）；`src/lib/cues.ts` 提供 `c(id)` 开始帧、`e(id)` 结束帧、`wt(id,'口语词')` 该词开始帧、`w(id,i)` 第 i 个词、`sub(id,n)` 第 n 条字幕开始帧。cue id 就是 narration.json 的 id。`wt` 按整条词流匹配，能跨 TTS 分词边界按出现次序取词。
- 效率（硬规则）：
  - 开工时在 state 记预计工时、预览/终版次数与审查预算；到点或到次数仍不能交付就停，报告剩余阻塞项与已花时间。
  - 第一次粗剪自己抽帧看（`sheet/stills`）查布局、节奏、可读性；讲法不成立先改讲法，再精修终版。
  - 改画面先用静帧核对改动处：`node <SKILL>/scripts/stills.mjs --project "<项目>" --frames 5500,5700`；确认没有裁切/重叠/空帧再跑整片。不要改一句或一个坐标就整片重渲。
  - 整片只在交付候选和修完阻塞项后渲染；粗剪用 `--preview`。一次汇总修完所有阻塞项再统一重渲，不要一条一渲。
  - 终版 build 自动生成 `字幕.srt` 与 `out/acc/`（拼图、关键帧、时间码、词时间码）。
  - 只改声音/BGM 不重渲视频。
  - 音效优先写 `{cue:'n03', word:'输出', offset:2}` 或 `{cue:'n03', offset:-14}`；只有按固定帧的（倒计时 tick 等）才写 `"at"` 并标 `"fixed": true`。改稿后绝对帧会漂。
- 交付物：只交付**一个**最终 MP4（要不要 BGM 由你按内容决定）。build 自动生成 `成片.mp4`、`字幕.srt`、`发布信息.md`、`封面.png`（`project.json.publish` 填标题/简介/标签/章节/封面秒数）和 `来源与许可.md`；后两者与片尾引用同源，不要手写。素材许可写进 `project.json.credits`。回复用户：成片绝对路径 + 3–5 句说明 + 未验证项（如听感）+ 独立审查结论；结论写进 state 与交付说明。
- 音效/BGM：音频放 `public/audio/`；BGM 放 `public/audio/bgm/`，把 `project.json` 的 `mix.bgmFile` 填成相对 public 的路径（如 `audio/bgm/bed.mp3`），留空即无 BGM。
- 终版 build 已自动跑 `check.mjs --strict`（含 `facts check --video`、引用/来源/发布信息与当前账本一致、交付物/时长/章节/字幕与成片一致）；不需要也不要靠人工另跑 strict。预览不跑终版门，也不能当交付物。

## 命令（<SKILL> = 本 skill 目录，位于 `~/.dsh/skills/video-director`）
- 项目目录就是**用户给的文件夹**：里面已有文案/素材也可以直接跑 new（模板文件加进去，不覆盖已有文件；已有 `project.json` 说明建过，别再 new）；之后成片、字幕、封面等都输出到用户这个文件夹根目录。
- 新项目：`node <SKILL>/scripts/new.mjs "<用户给的文件夹>"`（复制模板、安装依赖并初始化 `.dsh/facts.json` 的 video 块；已有账本保留，不重置；不预填 claim/source/coverage；首次渲染会自动下载浏览器）
- 已有视频项目接入账本：已有 `.dsh/facts.json` 就沿用并确保有 `video.narration`/`coverage`；没有时用 `node <同级 work>/scripts/facts.mjs init --video --project "<项目>"` 创建，再补 claim/source/environment/覆盖/审查；不要用 `--force` 重置已有账本。
- 整片（改完任何东西后重做）：`node <SKILL>/scripts/build.mjs --project "<项目目录>"` → `<项目>/成片.mp4`。终版顺序固定：生成引用 → `facts check --video` 预检 → tts/timeline/check/mix/render/mux/字幕 → 发布信息与来源文件 → `check --strict`（内部再跑 `facts check --video`）→ review-kit；任一步失败即非零退出，不打印完成（`--no-review` 只关 review-kit，不关事实/交付门；`--review-stills 790,4050` 指定关键帧）
- 快速预览（半分辨率带声）：`node <SKILL>/scripts/build.mjs --project "<项目目录>" --preview` → `<项目>/预览.mp4`（跳过终版发布/严格门；账本存在时仍校验其机械有效性）
- 只改声音/BGM（不重渲视频）：`node <SKILL>/scripts/mix.mjs --project "<项目目录>"`，再
  `node <SKILL>/scripts/mux.mjs --project "<项目目录>" --video out/video.mp4 --audio out/audio.wav --out 成片.mp4 --mode final`（终版 mux 会先核对画面渲染戳与音频混音戳，确认画面源和声音源都未变，再更新 `out/build-stamp.json`）
- 静态预检：`node <SKILL>/scripts/check.mjs --project "<项目>" [--no-tsc] [--strict]`（cue/词是否存在、音效词绑定与文件、字幕过长、TTS/timeline 是否过期、publish 配置；默认跑 tsc；账本存在时跑 `facts check`；`--strict` 要求账本存在并跑 `facts check --video`，额外检查交付物、成片与当前源/时间线是否一致、发布信息时长/章节、SRT 与时间线同步、引用尾屏时长/分页、`references.json`/来源文件/发布信息与当前账本一致）
- 指定帧静帧：`node <SKILL>/scripts/stills.mjs --project "<项目>" --frames 790,4050,5700 [--out out/stills]`
- 验收材料：`node <SKILL>/scripts/review-kit.mjs --project "<项目>" [--stills 790,4050] [--interval 90] [--out out/acc]`（build 终版已自动运行；默认限约 8 张：3 张拼图 + 最多 5 张静帧；只接受 final 戳校验通过的 `成片.mp4`，预览/旧项目无戳拒绝且不清理已有 `out/acc`）
- 发布信息与来源文件：`node <SKILL>/scripts/publish.mjs --project "<项目>"`（按 `project.json.publish` 生成 `发布信息.md`，同时从账本生成“引用资料”和 `来源与许可.md`；`coverAtSeconds` 会同时取 `封面.png`；成片不是当前源的终版时拒绝执行；`--check` 只比对不写入）；引用预览生成：`node <SKILL>/scripts/references.mjs --project "<项目>" [--check]`
- 抽帧拼图（手工场景）：`python <SKILL>/scripts/sheet.py out/sheet.png 4 16 out/frames/f_001.png ...`（超过 16 张会分成 `sheet_1.png` 等）
- 依赖：Node 22 + npm、Python 3（edge-tts、numpy、scipy、Pillow）、ffmpeg、联网（首次装依赖/下浏览器）。本机已具备。
- 脚本会自动拦的硬错：缺配音、字幕、响度/削波/真峰值、封装规格（1920×1080 / 30fps / yuv420p / BT.709 / AAC 48k 立体声 / 帧数 / 时长）、cue/音效词不存在、字幕过长。报错就修根因，不要绕过。

## 验收（交付前一次门，不是逐轮打磨）
只有阻塞项才返工。阻塞项＝下列之一，且给得出位置/证据：
- 事实/技术断言错，或与用户原稿、目标相反；
- 画面文字被遮挡/截断/出框/互压，字幕出画或错位；旧元素残留、整段空帧；
- 缺句、字幕/画面 cue 与词时间码明显不一致；音频客观项（响度/真峰值/削波）以构建报告为准；
- 陌生观众说不出该段在讲什么或核心结论；交付物缺失或与成片不一致（时长、章节、字幕）。
留白、字号、配色、节奏口味、措辞偏好、额外补充建议都是**非阻塞项**：记录，不改，不重渲。审查者不改稿；主代理按用户原稿、目标与证据裁决。两位意见冲突时按原稿裁决，不按最后一轮意见来回改；没有证据的技术质疑不算阻塞项；已裁定的问题不因换人重开。

全量验收只做一次，在交付候选上：两个全新子代理各看一次——
- **观众**：给 `out/acc/sheet*.png`（看布局/遮挡）、3–5 张 `still_*.png`（看文字/字幕）、`字幕.srt`、`timecode.md`、`words.md`；不给原稿、源码、state。看完先复述各段讲了什么，再列阻塞项。
- **原稿作者**：必须给原稿 md 全文；再给拼图/关键帧/字幕/时间码。核对事实、立场、例子、语气有没有走样。
- **材料 ≤ 8 张图**（拼图优先，关键处给原图；不要给整段视频、全部帧、源码、state）。子代理上下文有限，给最小必要材料；失败就减材料重试一次。
- 审查者看的是图与文本，听不到声音；不要让他们判断听感/爆音。声音的客观项由 mix 报告与 build/mux 的校验负责，交付说明写明未人工听审。
- 提示词只问阻塞项；不要打分、不要“最多 N 条”、不要审美评论。可直接用：
  ```
  你是第一次看这个视频的观众（或：这篇文案的原作者）。
  只判断阻塞问题：事实错误；文字被遮挡/截断/出框/互压；字幕出画或错位；旧元素/空帧；缺句或字幕/画面 cue 与词时间码不一致；复述不出结论；交付物不符。其余（留白/字号/配色/措辞/口味/补充建议）不算。
  材料：<out/acc>、字幕.srt、timecode.md、words.md（作者另给原稿全文）。
  输出：VERDICT: PASS|FAIL；BLOCKERS: 每行 [秒/帧或文件名] 问题 + 证据；NON-BLOCKING: 最多 3 条（可空）。只读，不改文件，不要打分或凑条数。
  ```
- 有阻塞项：一次汇总修完 → 重出终版 → **只复核改动项与受影响项**（stills + 重抽相关帧，给一名子代理看）；不重新开全量审美轮。无阻塞就交付。
- 预算：预览 ≤ 1 次；终版渲染 ≤ 3 次（交付候选 + 阻塞项返修 1–2 次）。超出预算就停下，向用户报告剩余阻塞项与已花时间，不继续为措辞/审美烧渲染；单次验收提示写明限时 10 分钟。
- 交付前由一名全新子代理做一次**完工审**（与 work 的完工审是同一个门，不重复做第二遍）：对照原稿、本 skill 的交付物清单、state 的问题台账与最终回复，查遗漏/假解决/元数据过期；这不是第三轮审美评审。结论写进交付说明与 state。
