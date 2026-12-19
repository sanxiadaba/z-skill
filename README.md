# z-skill

面向 DSH 的通用工作入口与按需工具技能：**一个仓库、一个常驻入口**。`work` 是领导者内核，其他参考按需加载；写交付物/配置/安装由独立 task gate 守卫。

当前工作树是唯一有效产品：本仓有不少尚未提交的进化改动，不能把 `HEAD` 或干净 clone 当作完整版本。不自动 commit/push；交接以工作树、哈希清单和实际测试为准。

## 组成

- **`skills/work/SKILL.md`**（≤10,000 bytes）：领导者内核。六节：角色/决策权、模式路由、对齐/许可、计划/门/独立审、执行/验证/交付、自进化触发。用户定目标/范围/风险/取舍，代理定事实/根因/方案/实现/验证。方法不堆在常驻文本里，按需读：
  - `references/design.md`：根因、前提质疑、二/三阶影响、跨领域、红队、真分叉；
  - `references/audit.md`：全项目/Git 史/接手/认知成本/性能/干净快照；
  - `references/evolution.md`：触发/归因/确认/修复/回归/台账/规则预算；
  - `references/dsh.md`：DSH 版本/插件/配置/重载/恢复/只读诊断；
  - `references/facts.md`：claim/来源/环境/哈希/独立语义审的取证协议。
  内核中的 `grilling`/澄清是行为，不恢复已删除的 `clarify.md` 等旧参考，避免双源。
- **`rules/AGENTS.md`**：常驻根规则（6 条编号约定）。安装为 `~/.dsh/AGENTS.md`；负责入口分诊、多主题原话台账、作者守门。
- **`dsh/work-always-on/`**：`@local/zskill-work-always-on`，一个 bundle 两行：
  - `work-always-on`：把当前安装的 `work/SKILL.md` 原文注入每个新建主 agent 的 system prompt（`zskill:work`），子代理跳过；插件重载时 adopt 存活主 agent，当前会话不丢 section。
  - `zskill-gate`：只依赖 `tools` 的写门，依据目标项目的 `.dsh/gate.json` 与 root-session binding，**不看 work 激活**。只读/协调工具白名单；其余工具默认要门；plan/review 哈希、L1/L2、allowedRoots、路径、apply_patch 多目标、未知工具等机械检查。门是防忘的义务提醒，**不是安全边界**；插件未加载就没有 guard，作者也可改 gate/审查文件，独立审、外部 doctor、日志/构建/PID、新会话/新进程验证才是实锤。
- **`dsh/personalize/`**：从旧 `dsh-personalize` 仓库（HEAD `38661c0`，旧仓保留）吸收的 `@local/zskill-personalize` 基线：模型路由、subagent 选择、CUA/session-log 设置、OpenDesign failover。不复制 `.git`/真实凭据，不用 junction；不再声称是唯一来源。profile 覆盖层（若存在）优先于 bundle；按用户 P23 报告，旧配置被助手删除且永久丢失（现场确认 profile 已重置；原因未经独立判定），之后须按当前实际重新记录，不能沿用旧有效值。详见其 `README.md`。
- **`evolution/LEDGER.md` + `evolution/events/`**：仓库级框架自进化台账（跨会话去重，事件含证据/根因/独立确认/修复/回归/状态）。当前事件 `E-2026-12-19-01`。
- **工具技能**：`desktop`、`re`、`edge-browser`、`video-director`，按需加载。`video-director` 从文件夹文案做 B站横屏计算机科普视频（晓晓配音、对齐字幕、Remotion、混音、独立验收、成片/来源/许可同账本）；终版走 facts/strict 门。工具技能只在纯只读时可单独用，做成结果先加载 `work`。
- **`COMPARISON.md`**：工具技能与同类库对比的改进前快照；最终状态以各 `SKILL.md`/源码为准。
- 机器私有信息不进本仓库；默认放本机 `~/.dsh/machine/`。

## 工作方式

- 先判请求类型：**给方案/你看看/怎么改/审查/审计/评估/只读检查**是设计/只读，不产生执行许可、不写交付物、不建 plan/gate；仍在 state 写最小原话台账。执行须明确执行请求或在已授权任务范围内继续；范围明确的“直接开干/一直执行/睡觉续做/一切由你判断/小问题不要问”按原话/范围记许可，四词不是唯一形式。“睡觉/你决定/全程自主”不是新范围或设计请求的首次许可；只有新目标/范围/成功标准/成本/风险/不可逆/外部承诺才问用户，一次一问、推荐在前；技术问题自己定。
- 写任何交付物/配置/规则/技能/安装（哪怕一行 typo）都要 task 门：`.dsh/gate.json` 的 `status/scope/allowedRoots/userAuthorization/plan.sha256/planReviews[]/brainstorms` 按上述规则验证；项目内 `.dsh` 流程记录、只读、纯问答免完整门。L1 低风险单点也要一次独立确认+短变更记录+验证；框架/规则/配置/触发/数据/多模块是 L2，至少两名不同角度独立计划审。计划改了要复审，旧 review 哈希失效。门未过停写，只读/记录并说明缺项。
- 独立审查只收会改变决定的阻塞，不设配额；作者不自批；无独立能力标 blocked。交付按实际使用方式验证（库=单测+构建，服务=真启真调，界面=真打开，数据=真实 artifact/哈希），未验证/失败如实写；问题台账逐条“完成+证据”或用户明确放弃（原话）才 done，真实外部阻塞标 blocked、不判 done；不用“后续/建议/未验证”结束可执行项。
- 自进化是内核：反复/返工/回滚/流程/工具/门失败或新证据推翻规则 → 记 state/台账并归因 project / framework / DSH / 外部 → 独立确认 → 在根因所属层修 → 回归 → 规则/测试/自动化沉淀。普通项目确认框架根因后停项目补丁、报告等授权；当前已授权进化任务范围内直接修。**不自动把一次抱怨变规则、不新增 watcher/独立进化门**；规则预算：work 内核硬上限 10,000 bytes，新增要有证据并说明替换/合并，无依据时不改。
- 子代理只做可独立验收的块，写工具逐次过门；`work` 不注入子代理，但 gate 沿父会话链判定。
- 本机与跨机：Windows、当前机器、只用 DSH/SKILL；不接 MCP；默认不跨机、只读当前项目与点名路径、不无界扫盘；仅在用户明确授权或用户已定任务范围内做必要跨机/远程，先读机器事实、做最小必要操作；不改用户视频/外部仓库/DSH 安装包；不自动 commit/push，不删旧仓与证据。

## DSH 插件与配置

- 本机 DSH 运行版本以当场 `cordis_inspect` Host `Runtime.getVersion` 为准；2026-12-19 复测为 `0.3.0-rc.4`。未来版本未测；升级前读安装内 upgrade-guide 并重跑隔离/实际加载回归。
- 安装/重载/回滚只用原生 `plugin_manager`（`install_bundle`/`set_bundle`/`set_plugin`/`remove_bundle`）或 Settings。看返回的 `application`/`nextStep`/`restart`；非 `applied` 就停。**不手写 profile、不在 profile 跑 pnpm、不用 junction 迁移**。`configEditor.configuration()` 可读有效值/来源但无 undo、不能删 profile override；本仓不做 `config.set` 或大 zskill 工具。`plugin_manager` 的审批语义由 DSH 执行，不绕过。
- `work-always-on` 日志：`~/.dsh/work-always-on/injections.jsonl`（`injected/skipped/error`、sessionId/source、skillPath、sha256、bytes、resolution、build 的 package/version/entry/sourceSha256/dsh/pid）。gate 日志：`~/.dsh/zskill/logs/gate.jsonl`（`gate-applied` + 每次 allow/block、targets、projectRoot、gate/plan 哈希、session/root/parent、build）；日志不含完整参数/文件内容/密钥、会增长，快照要带时间/大小/哈希。
- 门细节：目标按 session cwd 解析相对路径再按绝对路径向上找项目，**cwd 不选项目**；shell 及无静态目标工具通过 root-session binding 定位；binding 只由 gate 写 `~/.dsh/zskill/session-bindings/<rootSessionId>.json`，agent 不写。只有真实项目内 `.dsh/**` 豁免；`$DSH_HOME` 不豁免、symlink/junction 逃出拒绝、混合 `.dsh`+交付物/跨项目整体拒绝。详细规则与测试见 `dsh/work-always-on/README.md`。
- 当前 profile 被重建或删空时（本次 P23 即此情形，用户报告是助手删除、永久丢失）：旧依赖、旧 pins、旧 live 日志/旧 binding 全部失效。先记录当前 profile 快照，再 `install.ps1` 重建 skills/根规则链接，用 `plugin_manager install_bundle` 安装本仓 bundle，并重新取 build/pid/injection/gate 决策证据。旧证据只作历史，不能当当前 loaded。

## 安装

前提：Windows + DSH（本机验证 rc.4）；PowerShell 5.1+（推荐 7）；按需 Python / Node / Rust。

```powershell
pwsh -NoProfile -File .\install.ps1
```

- `skills/<name>` 以 **junction** 接到 `~/.dsh/skills/<name>`（不复制文件）；`rules/AGENTS.md` 以符号链接接到 `~/.dsh/AGENTS.md`（已有真实文件默认不覆盖；`-Force` 先备份替换到 `~/.dsh/backups/`）；`~/.dsh/browser/app` 接 `skills/edge-browser/app`。目标已有真实目录/文件时默认停止，不替你删。`-NoAgents` 跳过根规则；`-Check` 只检查已装链接。
- 缺失的本机事实模板建在 `~/.dsh/machine/`。install 只处理本仓库自己的技能/根规则/browser 链接；**不迁移或操作用户 DSH profile**。
- 插件不由 install.ps1 安装：装完链接后，用 DSH 原生 `plugin_manager install_bundle`，target 为 `dsh\work-always-on` 的绝对路径（或插件管理页添加目录）。它在同一 bundle 内激活 work 注入与 zskill-gate 两行。`plugin_manager` 返回 applied 后，下一次项目内写 `.dsh` 流程记录会建立 root binding，之后 shell/目标less 工具按有效 gate 放行。当前会话可通过 toggle `include:work-always-on` enabled off/on 触发 recomposition/adopt；新会话读新状态。不要靠 root 假设自动生效。
- 卸载：`pwsh -NoProfile -File .\uninstall.ps1` 只删本仓技能/根规则/browser 链接，不删真实目录、机器事实、备份；DSH profile 插件需另用 `plugin_manager remove_bundle`（或停用）清理，不能用脚本手改 profile。

## 验证与自检

```powershell
pwsh -NoProfile -File .\scripts\doctor.ps1
pwsh -NoProfile -File .\scripts\dsh-doctor.ps1   # 本机 live 外部只读检查，需已安装/当前 DSH_HOME
node .\skills\work\tests\facts.test.mjs
node .\dsh\work-always-on\test\gate.test.mjs
node .\dsh\work-always-on\test\index.test.mjs
```

`doctor.ps1` 查仓库结构/skill 元数据/work 内核预算/隐私模式/忽略本地文件；`dsh-doctor.ps1` 不依赖插件，只读检查运行安装版本、profile 依赖与 bundle 行、gate/plan/review 哈希（含 L2 两份审查/不同 agent/角度/路径、L1 不得用于配置或 targetless）、当前存活进程的 gate-applied build、最新 injected build/skill 哈希、当前 session model/permission；无法确认 loaded 时报 FAIL，不返回通过。`gate.test.mjs` 现 26 项门单元；`index.test.mjs` 现 9 项 work 注入/adopt/跳过/失败可见/释放/竞态单元；`facts.test.mjs` 14 项；video-director 的 `.mjs`/`.py` 做 `node --check`/`py_compile` 静态回归。CI workflow 已包含这些本地可重复命令（live doctor 依赖本机运行环境，不在 CI 跑）；**远程 GitHub Actions 未运行**，不得当远程通过。实际新会话/新进程/插件 loaded/HMR 证据放本机 `.dsh/evidence/` 并在 state 逐条记。

## 三层资产边界

- **本仓自有**：`work`、`desktop`、`re`、`edge-browser`、`video-director`、`dsh/work-always-on`、`dsh/personalize`、`evolution`、rules/scripts/tests/docs——版本化、可测试，`work` 是唯一常驻入口。
- **外部可选领域**：`video-shotcraft` 是独立 clone（不在本仓），仅按固定 commit 合作/回归，不 vendor、不修改、不进本仓 CI。
- **DSH 官方/内置**：如 office/dsh-doc 等不复制；需要时按安装页版本读取。未来插件/技能优先在自有层按需扩展，不把官方或第三方资产说成本仓资产。

## 隐私与许可

`~/.dsh/machine/`、`~/.dsh/backups/`、`~/.dsh/work-always-on/`、`~/.dsh/zskill/` 与项目 `.dsh/state.md`、`.dsh/plan.md`、`.dsh/evidence/`、`.dsh/gate.json` 不入公开仓库；不把密钥、完整对话、私有路径写进交付。提交前跑 `scripts/doctor.ps1`。MIT，见 `LICENSE`。
