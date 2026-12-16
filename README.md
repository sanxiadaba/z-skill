# z-skill

DSH 的瑞士军刀：一个通用工作入口 + 一组可独立使用的工具技能。一个仓库、一次安装；规则与流程只写一份。

## 它是什么

- **`work`**：默认工作流入口。模型会在需要动手、查证、设计或交付的任务前自动加载它；也可以手动 `/work` 强制进入。它会判断你要的是信息、方案、交付还是续做，再按需加载协议和当前可用的技能。设计访谈已内置于其中（需要拍板时自动进入单问协议），**不需要另一个 `/grill-me` 命令**。
- **`rules/AGENTS.md`**：5 条常驻规则。安装后链接到 `~/.dsh/AGENTS.md`，不用每个会话重贴。
- **`skills/`**：当前包含 `work`，以及 `desktop`、`re`、`edge-browser` 三个工具技能。工具可独立使用，也可由 `work` 按任务需要加载；增加新技能不要求改 `work`。
- 机器相关的私有信息不进本仓库；放各机 `~/.dsh/machine/`，根 `AGENTS.md` 只留指针。

## 设计原则

- 按“用户要什么结果”分模式，不按领域名或工具名写死流程。
- 小事轻，大事重：一句话问题不被拖进仪式；非琐碎任务先探查、一次计划确认、做完给证据。
- 不堆规则：常驻只放 5 条；细节按需加载；不顺手新增规则或文档。
- 不自动复盘/进化；不自动推送、删库、改远端；确实要改时由用户点名。

## 安装

前提：Windows + DSH；PowerShell 5.1+（推荐 7）；按需准备好 Python / Node / Rust。

```powershell
pwsh -NoProfile -File .\install.ps1
```

- 把 `skills/<name>` 以 **junction** 接到 `~/.dsh/skills/<name>`，不复制文件。
- 把 `rules/AGENTS.md` 以符号链接接到 `~/.dsh/AGENTS.md`；已有的非 z-skill `AGENTS.md` 默认不覆盖，迁移/备份后用 `-Force` 才替换（替换时备份到 `~/.dsh/backups/`）。
- 把 `~/.dsh/browser/app` 接到 `skills/edge-browser/app`；浏览器数据不迁移。
- 不在这里保存机器事实；缺失时只在 `~/.dsh/machine/` 建空模板。
- 目标位置已有真实技能目录时会停止并报错，不会替你删；真实 `~/.dsh/browser/app` 默认也停止，迁移/备份后加 `-Force` 才换 junction。`-NoAgents` 可跳过根链接，`-KeepLegacyLinks` 可保留旧链接。
- 安装后新开一个 DSH 会话。验证：`pwsh -NoProfile -File .\install.ps1 -Check`；仓库自检：`pwsh -NoProfile -File .\scripts\doctor.ps1`。
- 运行时产物不入库：`desk.exe` 在 `skills/desktop` 用 `build.cmd` 构建或取 release 资产；`.venv` / `node_modules` / `target` 本地生成。
- 卸载：`pwsh -NoProfile -File .\uninstall.ps1`（只删 z-skill 自己的链接，不删真实目录与数据）。

## 使用

- 每天直接说要做什么即可：根常驻规则会让模型在动手前自动加载 `work`，不需要专门的命令；`/work` 只是强制入口。需要时它自己一次问一个问题；不要再贴常驻规则、项目背景或交接文案。
- 只想聊设计/计划：`/work 先只聊设计，别动手`。
- 工具技能也可以直接调用；但日常不需要记住它们。
- 当前任务状态保存在项目 `.dsh/state.md`（不入 Git）；同一台机器换会话时可用它继续。不做跨机同步。
- 交付默认只本地提交、不推送；由项目 `AGENTS.md` 或你的明确指示覆盖。

## 隐私

`~/.dsh/machine/`、`~/.dsh/backups/` 与项目 `.dsh/state.md` 不进入公开仓库。提交前可跑 `scripts/doctor.ps1` 检查本仓库是否混入主机专用文本。

## 许可

MIT。
