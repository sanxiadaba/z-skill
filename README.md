# z-skill

DSH 的通用工作入口 + 一组可独立使用的工具技能。一个仓库、一次安装；常驻原则在根规则，流程只在 work。

## 它是什么

- **`work`**：默认工作流入门。在需要动手、查证、设计或交付的任务前自动加载它，也可手动 `/work`。它先复述目标、成功标准、约束和明确不做的；再决定是回答、设计、执行还是续做。
- **`rules/AGENTS.md`**：常驻根规则。安装后链接到 `~/.dsh/AGENTS.md`，不用每个会话重贴。
- **`skills/`**：`work` + `desktop`、`re`、`edge-browser`、`video-director` 四个工具技能。工具可直接使用，也可由工作流按需加载；增加技能不需要改 `work`。
- **`video-director`**：把文件夹里的文案做成 B站横屏计算机科普视频（晓晓配音、对齐字幕、Remotion 画面、混音、渲染、独立验收、交付成片）。用户只说文案在哪、开始制作。
- `COMPARISON.md`：工具技能与网上同类库的对比与查漏依据（改进前快照，最终状态以各技能 `SKILL.md`/源码为准）。
- 机器相关的私有信息不进本仓库；放本机 `~/.dsh/machine/`。

## 工作方式

- 接手先复述目标、成功标准、约束、明确不做的；再决定回答、设计还是执行。
- 技术问题由代理查事实、做决断；用户只决定目标、原则、范围、风险/不可逆/高成本取舍。用户的话是输入，不是命令——有证据就直接指出。
- 非只读任务：理解 → 写计划（含可检查验收）→ 独立子代理审查 → 向用户确认 → 执行（可独立块交子代理）→ 按用户实际使用方式验证 → 独立子代理审实际产物 → 如实交付；「直接做」只免用户确认，不免审查与验证，流程门见 `work`。
- 测试通过不等于能用：界面看实际渲染，服务真跑真调，外部依赖在真实环境验证。没验证的写“未验证”，不冒充通过。
- 审查只认证据；主代理裁决并修复；不无限加轮次。
- 交付逐项给状态与证据：做了什么、验证了什么、没验证什么、还剩什么。
- 纯问答直接答；`先只聊设计` 只读讨论；长任务状态存本机 `.dsh/state.md`，不入 Git。

## 设计原则

- 质量优先，治本不补丁；用户报一个问题就按一类查，相关范围一次改全。
- 通用流程，不按领域或工具写死；工具技能按需加载。
- 规范只写可迁移规则：工具、评分、检测不按项目名/应用名/型号写死；个案结论只作验证材料，不写进规则；规范文档与案例记录分离。
- 不为省事、速度或旧行为兼容牺牲质量；不用兼容层/guard 掩盖问题。
- 不自动复盘并改写规则；需要沉淀时只提提案，由用户确认后落地。
- 只在本机 Windows 使用，只用 DSH/SKILL；不引入 MCP、插件式额外流程、跨机同步。

## 安装

前提：Windows + DSH；PowerShell 5.1+（推荐 7）；按需准备 Python / Node / Rust。

```powershell
pwsh -NoProfile -File .\install.ps1
```

- `skills/<name>` 以 **junction** 接到 `~/.dsh/skills/<name>`，不复制文件。
- `rules/AGENTS.md` 以符号链接接到 `~/.dsh/AGENTS.md`；已有的非 z-skill `AGENTS.md` 默认不覆盖，备份后用 `-Force` 替换（备份到 `~/.dsh/backups/`）。
- `~/.dsh/browser/app` 接到 `skills/edge-browser/app`；浏览器数据不迁移。
- 目标位置已有真实技能目录时停止并报错，不替你删除；真实 `~/.dsh/browser/app` 默认也停止，迁移/备份后用 `-Force` 替换 junction。
- 安装只处理当前仓库的技能链接，不迁移旧版 profile 链接。
- 不在这里保存机器事实；缺失时只在 `~/.dsh/machine/` 建 README/skills/browser 空模板。
- `-NoAgents` 跳过根规则链接；`-Force` 允许备份替换真实 AGENTS/browser app。
- 新开一个 DSH 会话生效。验证：`pwsh -NoProfile -File .\install.ps1 -Check`；仓库自检：`pwsh -NoProfile -File .\scripts\doctor.ps1`。
- 运行时产物不入库：`desk.exe` 在 `skills/desktop` 用 `build.cmd` 构建或取 release 资产；`.venv` / `node_modules` / `target` 本地生成。
- 卸载：`pwsh -NoProfile -File .\uninstall.ps1`（只删 z-skill 自己的链接，不删真实目录、机器事实、备份）。

## 使用

- 每天直接说要做什么即可：根规则会让模型先加载 `work`；`/work` 只是手动入口。
- 只想聊设计/计划：`/work 先只聊设计，别动手`。
- 工具技能可以直接调用，也可由 `work` 按任务需要加载；日常不需要记它们的命令。
- `~/.dsh/machine/` 里的机器事实、备份和 `~/.dsh/AGENTS.md` 的旧备份不属于公开仓库。
- 交付默认只本地提交、不推送；项目 `AGENTS.md` 或用户明确指示可覆盖。

## 隐私

`~/.dsh/machine/`、`~/.dsh/backups/` 与项目 `.dsh/state.md` 不进入公开仓库。提交前跑 `scripts/doctor.ps1` 检查是否混入主机专用文本。

## 许可

MIT。
