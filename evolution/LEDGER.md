# evolution/LEDGER.md — 仓库级进化台账

跨会话跨项目的 Z-SKILL 框架级自进化台账，只记去重与摘要。项目根因候选先记 `.dsh/state.md`，确认后由 work 登记或重开旧事件；现场与事件互链，不双写。

- 归因层：`project`（项目/环境特例）、`framework`（Z-SKILL）、`DSH`（平台/插件/门）；外部故障另标。
- 状态：`open`→`fixed`（修复并验证）；复发改 `recurred` 并重开旧事件（注明上次为何无效/哪条回归没拦住），不建并行事件；`blocked` 写清缺什么。`fixed` 可带 `doc-only`：仅改文档/规则/测试/路由、未编译进机制或结果验证，标 `fixed（doc-only；效果未验证）`，不计已解决用户结果。**关闭事件（`fixed`/`recurred` 已并入）正文归档进 git ref `archive/pre-refactor`，工作树只留活跃正文 + 本表一行索引；状态以本表为准，不双写正文。**
- 证据：每事件 `evolution/events/<id>.md`（证据/复现/根因/独立确认/修复/回归/状态/owner），本表只放摘要与链接；只记已核证据，作者不自批。
- 去重：修复前按根因键/机制/同症状查重；ID `E-YYYY-MM-DD-NN`。
- 预算：work 内核 ≤10,000 bytes；新规则须有证据/测试并说明替换/合并；无证据不得新增规则/组件/watcher。
- 维护：由 work 在授权和独立确认后更新；项目 `.dsh/state.md`/`.dsh/evidence/` 只记项目证据，互链。

## 活跃事件（工作树有正文）

| ID/日期 | 症状/触发 | 归因 | 证据路径 | 根因 | 修复 | 验证 | 状态/reopen | owner |
|---|---|---|---|---|---|---|---|---|
| E-2026-12-21-08 / 2026-12-21 | 用户："越限制 AI 越垃圾、AI 擅长作弊""深度用 SHOTCRAFT、不闭门造车、彻底推翻重来只要结果"；E-06/07/08 fixed 后复发 | framework | `evolution/events/E-2026-12-21-08.md`；项目 `.dsh/state.md`、`.dsh/plan.md` v8；`skills/video-director/` | ①硬规则/门/配额让模型应付过规则而非观众看懂；②shotcraft 未成底座闭门造车；③验收奖励作弊；④多角色多评审代替深度理解与设计、切碎分发；⑤陈述≠执行，散文失效、工具修复稳定 | 2026-12-23 减法式根治：加"视觉第一性"，视觉线改"深度理解→一次定方向→首战即决战→验证"，删 Concept Sprint/概念竞标/匿名评审；留工具底线（facts/speak/timeline/check、review-check、ffmpeg）；详见事件文件 | contract 17/17、doctor OK、vd 0 fail、re 21/21；新会话回归/完工复审 PASS；成片 `a5213453…7a09`、check --strict 0 error | recurred/open（作品层质量/960 真机/读音听审/真实 CI 仍 UNVERIFIED，用户"先不做视频"，不写 fixed） | lead |
| E-2026-12-22-01 / 2026-12-22 | 用户：vd5"见过最好的一回""先不做视频，先进化 Z-SKILL""不要特例，要通用、有格局" | framework | `evolution/events/E-2026-12-22-01.md`；项目 `.dsh/plan-evolution-from-vd5.md`、`.dsh/reviews/plan-evo5-{content,eng}.md` | ①判断力/审美写进 prose（600+ 行）写不进；②Hello World 实例/像素过拟合公共 SKILL，病史经 research→pack 绕过干净 brief；③960 缩图说成真机、能力边界未标 UNVERIFIABLE；④验证靠自报，通过线无生产者/落点/消费点、规则只增不减 | 批准计划 A→B→C→D：A 删+实例下沉；B 查工具（`_static-hints.mjs`/`frame-verify.mjs`+Pillow，bbox 标 UNVERIFIABLE）；C 改结构（干净 brief、通过线=被消费的认知产物、规则准入门、验证看输出）；D 诚实标注（"真机"→"960 缩图代理验收"、质量永不 PASS、vd5 仅作观察范例） | facts 18/18、contract 15/15、network 17/17、context 8/8、gate 26/26、failover 10/10、speak 9/9、review 8/8、shotcraft 6/6、tools 17/17、frame-verify 7/7、tts 7/7、re 21/21；doctor OK 0 warning；内容/工程/完工审 PASS、MF-1..4 全关 | open（待完整生产回归与用户确认；第二题材未授权、听审/taste/provider 稳定性/无正样本通用性 UNVERIFIABLE；不写 fixed） | lead |

## 已关闭根因索引（正文见 `archive/pre-refactor` ref）

正文已归档进 `archive/pre-refactor`（路径 `evolution/events/<id>.md`，`git show archive/pre-refactor:evolution/events/<id>.md` 可恢复）；本表只留一行索引，不重复正文，状态以本表为准。

| id | 根因键 | 状态 | archive/pre-refactor 链接 |
|---|---|---|---|
| E-2026-12-19-01 | 规则只在提示词/完成靠自述 | fixed | `archive/pre-refactor` |
| E-2026-12-19-02 | 无活动门被当拦截条件 | fixed | `archive/pre-refactor` |
| E-2026-12-20-03 | shotcraft 可选化/规则只在文本无工具 | fixed | `archive/pre-refactor` |
| E-2026-12-20-04 | 取证优先/子代理只审查无产出 | fixed | `archive/pre-refactor` |
| E-2026-12-21-01 | 模板硬编码字幕带/样张无审 | fixed | `archive/pre-refactor` |
| E-2026-12-21-02 | 时长逻辑不复用/默认过短 | fixed | `archive/pre-refactor` |
| E-2026-12-21-03 | text/显示文本未分层 | fixed | `archive/pre-refactor` |
| E-2026-12-21-04 | 样张缺多前端独立审 | doc-only | `archive/pre-refactor` |
| E-2026-12-21-05 | 公共规则绑定本机模型/环境 | doc-only | `archive/pre-refactor` |
| E-2026-12-21-06 | SKILL 未声明定位/第一原则 | recurred→E-08 | `archive/pre-refactor` |
| E-2026-12-21-07 | 清晰降维成阈值/静态帧 | recurred→E-08 | `archive/pre-refactor` |
| E-2026-12-21-09 | 网络无统一 helper/安全边界 | fixed | `archive/pre-refactor` |
| E-2026-12-21-10 | 共享知识未分层/无机器快照 | fixed | `archive/pre-refactor` |
| E-2026-12-21-11 | 质量观缺"做好"层 | doc-only | `archive/pre-refactor` |
| E-2026-12-21-12 | 缺视觉调研步骤/角色 | doc-only | `archive/pre-refactor` |
| E-2026-12-21-13 | 缺美术指导/LookDev | doc-only | `archive/pre-refactor` |
| E-2026-12-21-14 | 角色边界弱/无一页 Pack | doc-only | `archive/pre-refactor` |
| E-2026-12-21-15 | 无活工具箱/研究验证循环 | doc-only | `archive/pre-refactor` |
