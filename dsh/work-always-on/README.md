# Work always-on + zskill-gate

一个 bundle、两行：

- `work-always-on`（`index.js`，skills + systemPrompt 注入）：在新建的主 agent 启动时，按该 agent 的 scope/cwd 读取当前安装的 `work` 技能（`ctx.skills.get('work')`，解析不到时回退 `$DSH_HOME/skills/work/SKILL.md`），把 SKILL.md 的原始字节注册为系统提示常驻 section `zskill:work`。同一文件，不手抄流程，不依赖模型先调用 `skill(work)`。插件重载时还会 adopt 已经存活的主 agent，所以当前会话不会因重载丢掉 section。
- `zskill-gate`（`gate.js`，只 `inject=['tools']`）：写门。授权依据是目标项目的 `.dsh/gate.json` 与 root-session binding，不看 work activation，也不需要 work 已注入。门只做义务提醒，不是安全沙箱；审查独立性、证据和真实产物由独立审/外部 doctor/完工审负责。

两行同包但模块分离：work 不持有写门，gate 不依赖 skills/systemPrompt；单独停用 work 不清 gate，单独停用 gate 不影响已有 section。整个 bundle/engine/tools 失效时二者都会缺席。

## 范围

- 注入只给主 agent（`SessionHeader.origin !== 'subagent'`，包括普通会话、side、rewind）。
- 子代理（`origin === 'subagent'`，含 spawn/fork 子代理及其后代）跳过注入；子代理写门仍逐次按自身执行与父会话链判定。
- section 注册在 `agent.ctx` 上，随 agent 销毁；停用/卸载插件时由插件 own 的 effect 一并移除。
- 注入失败（技能读不到/为空/异常）不静默：写 `error` 日志、Host logger 报错，并给该 agent 注入一条“work 未加载”的说明。它不会伪造 work section；此时写门仍独立工作。

## 日志

每次注入、跳过或失败追加 JSON 到 `$DSH_HOME/work-always-on/injections.jsonl`（默认 `~/.dsh/work-always-on/injections.jsonl`），包含：

- `event`: `injected` / `skipped` / `error`
- `time`, `sessionId`, `sessionOrigin`, `parentSession`, `delegationDepth`, `agentPreset`, `sessionStartSource` (`agent/created` 的来源值；adopt 时为 `plugin-load`)
- 注入时：`skillPath`, `sha256`, `bytes`, `resolution` (`skills.get` 或 `fallback-file`)
- `build`: package/version/entry/sourceSha256/dsh/pid/processStartedAt。`sourceSha256` 是实际加载的模块源码哈希；重载/升级后看新记录，不看旧文件。

gate 另写 `$DSH_HOME/zskill/logs/gate.jsonl`：`gate-applied`、每次 `tool-guard` 的 allow/block、目标、projectRoot、gate/plan sha256、session/root/parent、build。日志不记完整 arguments/文件内容/密钥；持续增长，证据快照需带时间、大小、哈希，并说明截断/滚动。

## 写门行为与边界

- 只读白名单与协调工具免完整门；`plugin_manager` 只读 list 动作免门。其他工具默认要门（`write/edit/apply_patch/delete/move/present`、shell、`schedule_*`、`plugin_manager` 写、`team_task_*` 写、未知/新增工具）。
- 目标文件按 session cwd 解析相对路径，再按目标绝对路径向上找项目 gate；**cwd 不用于选项目**。targetless 工具通过 root-session binding 定位项目；外部/DSH/profile 目标必须 binding + `scope:"project+dsh"` + allowedRoots。
- 只有真实项目内 `<projectRoot>/.dsh/**` 流程记录免完整门；`$DSH_HOME` 不豁免，symlink/junction 目标逃出会被拒。混合 `.dsh` 与交付物、跨项目多目标整体拒。
- 有效 gate 要求 `status=active`、plan 当前哈希匹配、每份 planReview 的文件/审查计划哈希匹配当前 plan 且 PASS、L2 ≥2 不同 agent/angle、brainstorms 完整、authorization kind/quote/at/scope/taskId 完备；L1 不能用于框架/保护路径。风险级别由项目/路径规则机械约束，语义高影响仍由 work/独立审判定。
- 首次在项目内写非 `.dsh` 目标或写 `.dsh` 流程记录时，gate 为 root session 写 `$DSH_HOME/zskill/session-bindings/<rootSessionId>.json`；agent 不手写 binding。gate 未加载/未绑定/解析失败就 block；这条“缺门可见”不靠 activation。
- 读不到 gate、逻辑异常或未知工具默认 fail closed。shell 没有静态目标，所以 shell 全部要有效 gate 与 binding；无只读 shell 白名单（保持简单可验证）。
- **插件缺失/禁用/加载失败等于没有这道门**；DSH/danger-full-access 下它不是安全边界，也不阻止任意代码。不得把“日志有 allow”当人工授权；真正的约束是独立计划和完工审查。

## 安装、重载、恢复

通过 DSH 原生 `plugin_manager install_bundle`（target 为本目录）或插件管理页安装。返回 `application` 非 `applied` 或有 `nextStep` 就停在该步并如实记录；不手写 profile、不用 junction 迁移旧 bundle。

修改源码后需触发 recomposition（例如切 `work-always-on` row 的 enabled off/on）并核对新的 `gate-applied` / `injected` 日志里的 `sourceSha256`、`dsh`、pid；只写文件不等于加载，新会话也不等于重载。整个过程中先保留 known-good 备份 `.dsh/evidence/baseline/work-always-on-known-good-*/`。失败时停写保留日志，用备份覆盖并触发 recomposition；需要新进程/重启 Desktop 时如实标 blocked。

`$DSH_HOME` 被重建/清空后，旧 profile 依赖、live 日志、旧 binding 全部失效；需在当前环境重新 `install.ps1`（skills/根规则链接）和 `plugin_manager install_bundle`，然后重新取 loaded、注入和门决策证据。旧日志不能当新环境证明。

## 回归

- `node dsh\work-always-on\test\gate.test.mjs`：当前 26 项门单元（分类、路径/binding、apply_patch、plan/review 哈希、L2 两份独立审查/不同 agent/角度/路径、L1 不得用于配置或 targetless、日志等）。
- `node dsh\work-always-on\test\index.test.mjs`：work 注入/adopt/子代理跳过/失败可见等单元（见测试文件）。
- live 证据见 `.dsh/evidence/`；`scripts/doctor.ps1` 只做仓库静态检查，外部只读 live doctor 是 `scripts/dsh-doctor.ps1`（runtime/profile/gate 哈希/build-pid/注入构建/当前 session 模型；缺日志或只余死进程/旧版本记录时返回 FAIL/UNVERIFIED）。静态 YAML 或旧文件不能代替 live loaded。

## License

MIT（与 z-skill 仓库一致）。
