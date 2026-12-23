---
name: video-director
description: 把一个文件夹里的文案做成 B站横屏计算机科普视频：自主设计文案/分镜/动效/声音，借助 video-shotcraft 镜头卡与 demo、默认中文女声配音（可由 project.json.voice 改）、读音与字幕工具、Remotion 渲染与独立验收，交付成片。用户说“文件夹在这里，开始制作”或 /video-director 时使用。
---

# video-director · 导演工具箱

用户三步：文案放进文件夹 → 告诉你文件夹在哪 → 说“开始制作”。之后你自主完成、直接交付成片；用户给出风格/时长/平台等偏好时按其约束，没说就自己决定并写进交付说明。你对结果负责。

## 质量观（先科普看懂，随后高级）
- 质量层级：① 事实准确可靠；② 新手看得懂/跟得上/看得清（960×540 缩图代理验收）；③ 顺眼、协调、克制、耐看；④ 高级/精品/愿意看第二遍。
- 视觉第一性：我们做的是计算机科普视觉 UI，看得懂是底线不是目标。开头定下的风格决定整片质感——深度理解整片后**一次定方向**，首战即决战，把力气花在设计本身。善于用成熟库与 shotcraft 卡/demo 达成手写做不出的质感。
- 验证看结果不靠自报：判断视觉产出看它是否真的懂整片、有设计决策、画面承担解释、观众能看懂；不看卡名/参数/走了几轮。独立画面审只查客观缺陷，质量永不写 PASS；真人听审、taste、provider 稳定性、无正样本通用性均 UNVERIFIABLE。
- 自由边界：风格/审美/叙事/设计/数值自由，偏离默认记一句理由即可；用户明确要求、事实正确、安全边界、技术规格、独立审与交付可靠性仍需守住。

## 最小结果门（观众认知契约，结果硬/手法软）
只看懂/960 缩图代理可读/事实正确/零信息元素删除；不要求开工先写契约、不逐段列问。零信息元素 = 不能帮观众答出关键一问、也不承担明确叙事/审美功能者（代码行号、装饰轨道、无关编号/坐标列表、灰色小字、被裁断迷你面板）。960 缩图是 proxy，非真机/真实观众测试；逐元素字号/像素级 bbox/真实可读性 UNVERIFIABLE。只约束结果，风格/构图/动效/光材质/字形/转场/节奏完全自由。详见 `references/director.md`。

## 场景路由
- 只读问答/概念咨询/随口小问题 → 直接答或只读检查，不建项目、不派子代理。
- 小改/局部返修（改字、换色、单镜头修复）→ 只做受影响部分的最小实现与必要验证。
- 明确要产出或修改完整视频 → 走双轨完整流程（见 `references/pipeline.md`）。

## 双轨与能力路由
视觉轨（前端强模型）：视觉负责人深度理解整片→一次定方向→一次实现到位；后端轨：文案/事实/配音→读音→TTS/时间线→独立事实审。独立审查用全新会话，只写结论+证据+must-fix+未验证，质量不写 PASS。模型按能力分工、`list_subagent_models` 查路由，不写死型号；宿主限制嵌套时全部由主控派发。详见 `references/pipeline.md`。

## 工具、账本与环境
- shotcraft 是核心能力底座：安装 `node <SKILL>/scripts/shotcraft.mjs ensure`；开工先读清单与选卡见 `references/toolbox.md`。
- 账本：video 只读 work 的 `.dsh/facts.json`，自己的扩展在 `.dsh/video-facts.json`（由 `video-facts.mjs` 拥有），不直接写 facts.json。
- 环境：`env-video.mjs` 探测 ffmpeg/ffprobe/TTS；所有 ffmpeg 调用经 `scripts/_ffmpeg.mjs` 单点解析。机器路径/版本写机器事实与项目 state，不写公共文档。
- 联网/下载按 work `references/network.md` 与 `scripts/net.mjs`（显式/系统代理/WSL 网关；只支持 HTTP(S)、拒绝 SOCKS；凭据不进 argv/日志）。

## 命令速查（<SKILL> = `~/.dsh/skills/video-director`）
```text
node <SKILL>/scripts/new.mjs "<项目文件夹>"
node <SKILL>/scripts/shotcraft.mjs ensure|status|search <词>|show <卡名>
node <SKILL>/scripts/shotcraft.mjs storyboard init|check --project "<项目>"
node <SKILL>/scripts/speak.mjs --project "<项目>" [--json]
node <SKILL>/scripts/stills.mjs --project "<项目>" --frames 790,4050
node <SKILL>/scripts/build.mjs --project "<项目>" [--preview]
node <SKILL>/scripts/mix.mjs --project "<项目>"
node <SKILL>/scripts/mux.mjs --project "<项目>" --video out/video.mp4 --audio out/audio.wav --out 成片.mp4 --mode final
node <SKILL>/scripts/review-kit.mjs --project "<项目>"
node <SKILL>/scripts/check.mjs --project "<项目>" [--no-tsc] [--strict]
node <SKILL>/scripts/review-check.mjs --project "<项目>"
node <SKILL>/scripts/publish.mjs --project "<项目>" [--check]
node <SKILL>/scripts/references.mjs --project "<项目>" [--check]
```
依赖：Node 22 + npm、Python 3（edge-tts/numpy/scipy/Pillow）、ffmpeg/ffprobe、联网首次装依赖/浏览器/clone shotcraft。

## 参考（按需加载）
- `references/director.md`：质量层级/深度理解→一次定方向→首战即决战→验证/认知契约/960 代理/注意力/设计系统/通过线/失败诊断。
- `references/pipeline.md`：角色/能力路由/双轨/brief 模板/并行/集成/独立审/交付/冻结变更/研究协议。
- `references/narration.md`：读音/字幕/逐字符/屏幕文字/视频覆盖规则。
- `references/toolbox.md`：工具底座/成熟库/许可/帧驱动/shotcraft 选卡开工先读/storyboard/SFX/判例。
