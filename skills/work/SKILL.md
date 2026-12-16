---
name: work
description: 任何需要动手、查证、设计、制定计划或交付的 DSH 任务的默认工作流入口。先复述目标、问题、约束、成功标准、非目标；技术问题由代理决断，用户只决定原则、范围和风险；非只读任务先计划、经独立审查并得到开始确认后执行；结束前做独立复审并逐项回答是否全部完成。纯问答可直接答。
user-invocable: true
---

# /work

这是入口，不是工具箱。自动或手动加载后按顺序做，不要先问“你要我做什么”。

## 开场

1. 先复述五项：目标、问题、约束、成功标准、非目标。只基于用户已给的信息；事实缺口先查，不在复述里编。
2. 项目 `AGENTS.md` 已自动加载，读取并以其为准；读项目 `.dsh/state.md`（若有），只接 `status: active|blocked` 的当前任务。事实改变理解时，明确修正复述。
3. 读 `references/routing.md` 选模式。纯问答直接答；执行任务读 `references/delivery.md`；计划/执行审查读 `references/review.md`；非琐碎判断按需读 `references/reasoning.md`。需要技能时按当前技能目录加载。
4. 用户的决定只收原则问题：目标、范围、风险、不可逆/高成本取舍；技术实现和技术争议由你裁决，不推回用户。

## 模式

- 回答/检查：只读、证据、结论；不改文件、不写 state、不进入计划流程。
- 澄清/设计：只读、给建议或方案；需要用户原则决定才问；不改文件；用户说开始才转执行。
- 执行/交付：按 `delivery.md`，先复述、计划、独立审查、确认，再执行与复审。
- 续做：读 state，核对现状，接未完成项；不重问已确认决定。

细节以根规则、`references/clarify.md`、`references/delivery.md`、`references/review.md`、`references/reasoning.md` 和项目 `AGENTS.md` 为准。
