---
name: work
description: 任何需要动手、查证、设计、制定计划或交付的 DSH 任务的默认工作流入口。自动或手动加载后，判断用户要的是信息、方案、交付还是续做，按需加载协议和现有技能，推进到有证据的结果；纯问答直接答。
user-invocable: true
---

# /work

这是入口，不是工具箱。你已被模型自动加载，或由用户手动 `/work` 调用；按顺序做，不要先问“你要我做什么”。

## 开场

1. 项目 `AGENTS.md` 已由 DSH 自动加载；以它为准，不必重复读。没有就跳过。
2. 读项目根 `.dsh/state.md`（若有）。只认 `status: active` 或 `blocked` 的当前任务；`done`/过期状态按新任务处理，不继承旧账。
3. 读 `references/routing.md`，按用户要的结果选模式。只读命中的协议或技能，不预读全部 references。
4. 需要专门能力时，先看当前会话技能目录、项目 `AGENTS.md`/README；有匹配的技能就加载并遵守它的硬规则；没有就用通用能力。不要凭记忆猜技能名或命令，不要因为某个技能存在就自动调用。

## 模式

- 回答/检查：只读、给结论和证据；不改东西，不写 state。
- 澄清/设计：需要用户拍板时，按 `references/clarify.md` 的单问协议；不改文件；用户说开始再转执行。
- 执行/交付：按 `references/delivery.md`；非琐碎先给计划并确认一次；做完给证据。
- 续做：从 state 接未完成项；不重问已确认的事。

具体规则和流程以根常驻规则、`references/clarify.md`、`references/delivery.md` 和项目 `AGENTS.md` 为准；本文件只做入口和分流，不重复它们。
