# z-skill

面向 DSH 的通用工作入口与按需工具技能：**一个仓库、一个常驻入口**。`work` 是唯一常驻领导者内核，其他技能/参考按需加载；写交付物/配置/安装由 task gate 守卫。

## 它是什么
- 常驻入口只有一个：`work`（`skills/work/SKILL.md`），定义角色/决策权许可、模式路由、计划门独立审、执行验证交付、自进化触发五节内核。
- 其余技能与参考按需加载，不进常驻文本；工作规则见 [skills/work/SKILL.md](skills/work/SKILL.md)。
- 本机 DSH 版本以当场 runtime（`cordis_inspect` Host `Runtime.getVersion`）为准，不固化版本快照；升级前读安装内 upgrade-guide 并做隔离/加载回归。

## 组成地图
- 常驻规则：[rules/AGENTS.md](rules/AGENTS.md)（安装为 `~/.dsh/AGENTS.md`）。
- 内核：[work](skills/work/SKILL.md)；方法参考按需见其 `references/`（design/audit/evolution/dsh/facts/network/context）。
- 工具技能：[desktop](skills/desktop/SKILL.md)、[re](skills/re/SKILL.md)、[edge-browser](skills/edge-browser/SKILL.md)、[video-director](skills/video-director/SKILL.md)（B站横屏计算机科普视频：配音/字幕/Remotion/混音/独立验收）。纯只读时可单独用；做成结果先加载 `work`。
- DSH 插件：[work-always-on](dsh/work-always-on)（`@local/zskill-work-always-on`，注入 work 到主 agent + `zskill-gate` 门）、[personalize](dsh/personalize)（`@local/zskill-personalize`，模型路由/子代理/会话设置/failover）。
- 框架自进化台账：[evolution/LEDGER.md](evolution/LEDGER.md)（跨会话去重，事件含证据/根因/独立确认/修复/回归/状态；活跃事件见 LEDGER）。
- 门细节（active-gate-only：无 active 门不拦截也不强制、有 active 门按候选完整评估、坏门 fail closed；门是防忘提醒非安全边界）见 [dsh/work-always-on/README.md](dsh/work-always-on/README.md)。

## 安装
前提：Windows + DSH；PowerShell 5.1+（推荐 7）；按需 Python / Node / Rust。

```powershell
pwsh -NoProfile -File .\install.ps1
```

- `skills/<name>` 以 **junction** 接到 `~/.dsh/skills/<name>`（不复制文件）；`rules/AGENTS.md` 以符号链接接到 `~/.dsh/AGENTS.md`（已有真实文件默认不覆盖，`-Force` 先备份到 `~/.dsh/backups/`）；`~/.dsh/browser/app` 接 `skills/edge-browser/app`。目标已存在默认停止，不替你删。`-NoAgents` 跳过根规则，`-Check` 只检查已装链接。
- 安装/卸载/doctor 使用 `DSH_HOME`（若设置），否则默认 `~/.dsh`；不把本机 DSH 目录写死成固定路径。缺失的本机事实模板建在 `~/.dsh/machine/`。install 只处理本仓技能/根规则/browser 链接，不迁移或操作用户 DSH profile。
- 插件不由 install 安装：装完链接后用 DSH 原生 `plugin_manager install_bundle`，target 为 `dsh\work-always-on` 绝对路径；返回 `applied` 后新会话生效。当前会话可 toggle `include:work-always-on` 触发 recomposition/adopt。
- 卸载：`pwsh -NoProfile -File .\uninstall.ps1` 只删本仓链接，不删真实目录/机器事实/备份；插件另用 `plugin_manager remove_bundle` 清理。

## 验证
```powershell
pwsh -NoProfile -File .\scripts\doctor.ps1
pwsh -NoProfile -File .\scripts\dsh-doctor.ps1   # 本机 live 只读检查，需已安装/当前 DSH_HOME
node .\skills\work\tests\facts.test.mjs
node .\skills\work\tests\contract.test.mjs
node .\skills\work\tests\network.test.mjs
node .\skills\work\tests\context.test.mjs
node .\skills\video-director\tests\speak.test.mjs
node .\skills\video-director\tests\review.test.mjs
node .\skills\video-director\tests\frame-verify.test.mjs
node .\skills\video-director\tests\shotcraft.test.mjs
node .\skills\video-director\tests\tools.test.mjs
node .\skills\video-director\tests\citations.test.mjs
node .\skills\video-director\tests\publish.test.mjs
node .\skills\video-director\tests\proxy.test.mjs
node .\skills\video-director\tests\ffmpeg.test.mjs
node .\skills\video-director\tests\ffmpeg-guard.test.mjs
python -m unittest tests.test_tts   # 在 skills\video-director 下
node .\dsh\work-always-on\test\gate.test.mjs
node .\dsh\work-always-on\test\index.test.mjs
node .\dsh\personalize\test\failover.test.mjs
```

`skills/re` 用 `python -m unittest tests.test_tools`（在 `skills/re` 下，pytest 可选）；`node --check`/`py_compile` 做静态回归；真实外部 shotcraft 安装用 `node .\skills\video-director\scripts\shotcraft.mjs ensure`（CI 不联网 clone）。新会话/新进程/插件 loaded/HMR 证据放本机 `.dsh/evidence/`，在 state 逐条记。

## 三层资产边界
- **本仓自有**：`work`、`desktop`、`re`、`edge-browser`、`video-director`、`dsh/work-always-on`、`dsh/personalize`、`evolution`、rules/scripts/tests/docs——版本化、可测试，`work` 是唯一常驻入口。
- **外部领域依赖**：`video-shotcraft` 独立 clone（不在本仓、不 vendor、不修改、不进本仓 CI），按固定 commit `94b137823f3ecc727b72b15bab47877f99f4d2b2` 装到本仓同级并链接到 `~/.dsh/skills/video-shotcraft`；`install.ps1` 调 `skills\video-director\scripts\shotcraft.mjs ensure` 完成克隆/校验/链接（`-NoShotcraft` 可跳过）。
- **DSH 官方/内置**：如 office/dsh-doc 等不复制，按需按安装页版本读取；不把官方或第三方资产说成本仓资产。

## 隐私与许可
`~/.dsh/machine/`、`~/.dsh/backups/`、`~/.dsh/work-always-on/`、`~/.dsh/zskill/` 与项目 `.dsh/state.md`、`.dsh/plan.md`、`.dsh/evidence/`、`.dsh/gate.json` 不入公开仓库；不把密钥、完整对话、私有路径写进交付。提交前跑 `scripts/doctor.ps1`。MIT，见 [LICENSE](LICENSE)。
