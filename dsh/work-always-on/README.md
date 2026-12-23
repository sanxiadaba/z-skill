# Work always-on + zskill-gate

一个 bundle、两行，彼此独立。

## 1. 两行是什么

- `work-always-on`（`index.js`，inject `skills` + `systemPrompt`）：新建主 agent 时，按该 agent 的 scope/cwd 读取当前安装的 `work` 技能（`ctx.skills.get('work')`，解析不到回退 `$DSH_HOME/skills/work/SKILL.md`），把 SKILL.md 原始字节注册为系统提示 section `zskill:work`；重载时 adopt 已存活主 agent。子代理（`origin === 'subagent'`）跳过。注入失败写 error 日志并注入“work 未加载”说明，不伪造 section。每次注入/跳过/失败追加到 `$DSH_HOME/work-always-on/injections.jsonl`。
- `zskill-gate`（`gate.js`，只 inject `tools`）：写门。授权依据是目标项目 `.dsh/gate.json` 与 root-session binding；只读/协调工具直接放行。门是义务提醒，不是安全边界。

两行同包但模块分离：单独停用一行不影响另一行；bundle/engine 失效时二者都缺席。

## 2. 门行为

- **active-gate-only**：只有当目标项目存在 active 任务门时才执行约束。没有 gate 文件，或 status 为 `draft`/`done`/`inactive`，gated 工具（shell 任意命令/路径、写类工具任意目标、`plugin_manager` 写、`schedule_*`、未知工具）一律放行。
- 任一候选为 active：按 plan/review 哈希、L2 独立审查、brainstorms、authorization、allowedRoots 完整评估；任一候选 invalid/unreadable/未知 status 则 fail closed。
- 路径安全（symlink/junction、非法目标）与 root/binding 解析失败按原规则拒绝，不因无活动门放开。
- 有 active gate 时外部/DSH/profile 目标需 `scope:"project+dsh"` + allowedRoots。
- 决策写入 `$DSH_HOME/zskill/logs/gate.jsonl`；只记决策与目标，不记 arguments/文件内容/密钥。

## 3. 安装与验证

- 安装：`plugin_manager install_bundle`，target 为本目录；返回非 `applied` 或有 nextStep 就停并如实记录。不手写 profile、不用 junction。
- 改源码后触发 recomposition，核对新日志里的 `sourceSha256`/`dsh`/pid；写文件不等于加载，新会话也不等于重载。
- 测试：`node test/index.test.mjs`（9 项）、`node test/gate.test.mjs`（26 项）。
- 静态检查：`scripts/doctor.ps1`；运行时检查：`scripts/dsh-doctor.ps1`（需要 live loaded/注入/门证据，缺日志或死进程记 FAIL/UNVERIFIED）。

MIT — 见 `LICENSE`。
