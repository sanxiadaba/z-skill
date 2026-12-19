# evolution/LEDGER.md — 仓库级进化台账

本文件是 Z-SKILL 仓库的框架级自进化台账，跨会话、跨项目记录与去重；不存会话摘要。普通项目的框架根因候选先记在项目 `.dsh/state.md`，确认后由 work 在此登记或重开旧事件；项目现场与事件互链，不双写。

- 归因层：`project`（项目/环境特例，不进入本仓库规则）；`framework`（Z-SKILL 自身）；`DSH`（平台、插件、注入/门生命周期）；外部故障可另标。
- 状态：`open`（待确认/进行中）→ `fixed`（修复并有验证）；同根因复发时改为 `recurred` 并重开；`blocked` 表示真实外部阻塞（写清缺什么）。复发重开旧事件并注明“上次为何无效、哪条回归没拦住”，不建并行事件/规则；修复后回归失败即重开。
- 证据：每个事件有 `evolution/events/<id>.md`，记录证据、复现、根因、独立确认（审查者/角度/产物/哈希/结论）、修复、回归、状态与 owner；本表只放摘要与链接。只记录已核证据，不编造事件或验证；作者不自批。
- 去重：修复前按根因键/机制/同症状查重；事件 ID 用 `E-YYYY-MM-DD-NN`。
- 预算：work 内核 ≤10,000 bytes；新规则须有证据/测试并说明替换/合并；无证据不得新增规则、组件或 watcher。
- 维护：本文件由 work 在授权和独立确认后更新；项目现场 `.dsh/state.md` 与 `.dsh/evidence/` 只记项目证据，与本台账互链。

| ID/日期 | 症状/触发 | 归因（project/framework/DSH） | 证据路径 | 根因 | 修复 | 验证 | 状态/reopen | owner |
|---|---|---|---|---|---|---|---|---|
| E-2026-12-19-01 / 2026-12-19 | 计划 v1 两审 FAIL；(287) 痛点与旧 guard 漏工具/无留痕；旧参考被删；**P27 复发**：交付留问题/未逐条正面回答/擅停测试隧道 1104/远程 UTF-8 乱码 | framework + DSH | `evolution/events/E-2026-12-19-01.md`；`.dsh/evidence/evolution/*`；`.dsh/plan.md`；`.dsh/plan-p27.md`；`.dsh/evidence/reviews/plan-p27-*.md`；`.dsh/evidence/rebuild-20261219-1040/`；`.dsh/evidence/regression-20261219/`；`.dsh/evidence/p25-20261219/`；`.dsh/evidence/p27-20261219/` | 规则只在提示词/完成靠自述/教训不跨会话/规则只增不减；work 写门快照不符合真实工具面；DSH 配置与生命周期无基线；设计规则只在未加载的参考里导致 Q2/Q5/Q9 行为回归；P26 复发：完成契约未闭环、AGENTS #4 与用户跨机授权冲突、machine 事实缺失、编码默认未纳入 | 计划 v2.2 PASS；P23/P24 后 rc.4 重建 live gate/work/personalize；P25 修 Q 初判 5 must-fix；P27 重开本事件，work 收口/用户资产条款、AGENTS #4/#7、machine 事实、dsh 编码、contract 测试接入 CI/doctor、三隧道恢复；计划 P27 双审 PASS；最终独立审双 PASS | P25 38 会话 Q/C 15/15、T 7/7；102 tests 全过；doctor VERIFIED；dsh-doctor VERIFIED；live 注入新 skill 5a2ac1f3/9971B；judge-p27/judge-p27-cross PASS；三隧道公网端口 True；后台 job 现场 sshProcesses=0/listen40389=0；Z_FRAMEWORK CSS/NMI 仍 blocked/已一次一问（283 重新上电） | fixed | lead |

> 占位行仅示意结构；新增真实事件时替换。事件文件与证据补齐前，不得写 `fixed`。
