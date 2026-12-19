# 事实、证据与环境记录

这是 `work` 的可迁移规则，不记录具体案例。目的：让“结论为什么成立、在什么条件下成立、依赖哪个真实文件”可被机械检查，也可被独立语义审查。具体案例、原文摘录和本机探测结果放在项目 `.dsh/facts.json` / `.dsh/evidence/`，不写进本文件。

## 文件与命令

- 账本：项目 `.dsh/facts.json`。
- 证据：项目 `.dsh/evidence/<source-id>/<artifact>`。
- 工具：`skills/work/scripts/facts.mjs`（Node 22，无外部依赖）。
- 工具测试：`node --test skills/work/tests/facts.test.mjs`。

```text
node <work>/scripts/facts.mjs init   --project <项目>
node <work>/scripts/facts.mjs probe  --project <项目> --spec <probe.json>
node <work>/scripts/facts.mjs source --project <项目> --spec <source.json>
node <work>/scripts/facts.mjs claim  --project <项目> --spec <claim.json>
node <work>/scripts/facts.mjs check  --project <项目> [--video] [--json]
node <work>/scripts/facts.mjs cite   --project <项目> [--video] [--format md|json] [--out <文件>]
node <work>/scripts/facts.mjs digest --project <项目> [--claim <id> | --video]
```

`check` 只做机械校验：字段、真实 artifact、哈希、摘录是否出现在 text artifact、环境是否仍匹配、有无独立审查记录及其内容摘要、视频覆盖的文本/claim 对应。它不判断“摘录在语义上是否支持这句话”；这必须由独立审查者读原文/看图片后写入 `review`。`check` 通过不等于事实正确。

## 记录模型

账本顶层：`schema`（当前为 1）、`claims`、`sources`、`environments`，视频项目另有 `video`。

### source

`id` 之外，常见字段：

- `type`：`standard` | `source-code` | `official-doc` | `paper` | `dynamic-data` | `other`。`standard` 还必须写 `publicationStatus`：`formal` | `draft` | `superseded` | `unknown`；草案/未知状态不能单独支撑 normative claim（正式版或历史版本可以，但 review 要核范围）。
- `provenance`：`official` | `independent` | `user-provided` | `secondary`。用户提供的标准图片是 `type=standard, provenance=user-provided`，不是独立取得；二手摘要不能单独支持 supported claim。
- `title`、`locator`、`excerpt`：必须写。`locator` 要能回到具体条款/页/文件行/URL；`excerpt` 是原文摘录，不是概括。
- `edition`（standard）、`version`/`commit`（source-code/official-doc）、`year`（paper）、`queriedAt`/`queryMethod`（dynamic-data）。
- `url`、`acquiredAt`、`acquisitionMethod`、`license`、`note`、`citation`。
- `artifact: {path, sha256, type, bytes}`：`path` 位于项目内，通常是 `.dsh/evidence/<id>/<name>`；`type` 为 `text`/`markdown`/`json`/`html`/`xml`/`pdf`/`image`/`binary`/`other`。
- `artifactReview`：PDF/图片/扫描件/其他不能自动文本抽取的 artifact，在用于 supported claim 前必须有 `{reviewer, at, sha256, artifactInspected: true, note}`；`sha256` 必须等于 artifact 哈希。

text/markdown/json/html/xml artifact 由 `check` 验证摘录确实出现；HTML 会按原文本和去标签文本各试一次。PDF/图片等由独立审查者实际打开 artifact；不能只读账本里的 excerpt。截图/图片中的内容可以先作为 `user-provided` 来源登记，再由审查者看原图确认定位。

`source` 的 spec 示例（可复制到项目内临时文件，跑完删除；示例中的文字不是实际证据）：

```json
{
  "id": "s1",
  "type": "standard",
  "provenance": "independent",
  "title": "Example standard",
  "edition": "Edition-1",
  "publicationStatus": "formal",
  "locator": "clause 1.2",
  "excerpt": "The sentence that is actually present in the artifact.",
  "artifactPath": "materials/standard-page.txt"
}
```

`facts source` 会把本地 artifact 复制到 `.dsh/evidence/<id>/` 并记录哈希。若 spec 只有 `url`，会按该 URL 下载（不绕过登录/付费墙）；也可以先用别的工具取得真实文件，再用 `artifactPath` 登记。

### environment

环境也是“结论成立条件”，不是工具名清单。`facts probe` 的 spec：

```json
{
  "id": "env1",
  "label": "A specific local runtime",
  "tool": "node",
  "executable": "C:/path/to/node.exe",
  "version": "v22.x",
  "target": "x64",
  "abi": "platform-specific",
  "args": ["--version"],
  "network": "offline or proxy/mirror conditions",
  "dependencies": "lockfile or dependency snapshot",
  "commands": [
    {"label": "version", "cmd": "\"C:/path/to/node.exe\" --version"}
  ]
}
```

实际执行的命令由 spec 决定；`commands` 的输出、退出码与哈希都记入账本。`probe` 解析实际可执行文件并记哈希。没有 `executable` 时会按 `tool` 查询；WSL/远程路径无法在 Windows 直接读取时，可在 spec 给 `executableSha256`（并由审查者确认）并给 `recheck` 命令，`check` 会执行 `recheck` 并核对哈希。

使用环境时要分清 `tested_in` 与 `claimed_for`：一次 Windows/某 target 的实测只能支撑该条件下的 claim；扩大范围要另证。更换工具链/路径后旧环境记录会被 `check` 判为 stale。

`recheck` 命令还可以把会改变结论的网络条件一起核验：例如在确认 HTTPS_PROXY/HTTP_PROXY 未设置、镜像或离线状态一致时才输出可执行文件哈希，条件变了就不输出，旧实测会被判 stale。网络条件按需探测；不要为一次实测推断未测环境的连通性。

### claim

字段：`id`、`statement`、`modality`、`scope`、`sources`、`environments`、`supportClaims`、`derivation`、`status`、`core`、`outputs`、`review`。

- `modality`：`normative` | `implementation` | `measured` | `dynamic` | `derived` | `opinion`。
- `scope`：标准版次/编译器版本/target/ABI/时间/方法/适用范围。不能空。
- 硬条件：`normative` 至少一个非 secondary 的 `standard` 来源；`implementation` 至少一个非 secondary 的 `source-code`/`official-doc`；`measured` 至少一个 environment；`dynamic` 至少一个非 secondary 的 `dynamic-data`；`derived` 要 `derivation` 与来源/环境/supportClaims 之一。`opinion` 不能标成 factual `supported`，视频里用 opinion segment 表示。
- `status`：`supported` | `partial` | `refuted` | `unverified` | `stale` | `disputed`。`supported` 必须有 `review`：`reviewer`、`at`、`independent: true`、`verdict: "supports"`、`contentDigest`、`note`。`contentDigest` 通过 `facts digest --claim <id>` 获取；它绑定 statement、模态、范围、来源摘录/定位/artifact 哈希、环境内容与 supportClaims。审查后改动这些内容会让 digest 过期。

review 必须由独立子代理/审查者看原文（图片/PDF 还要看 artifact）后给出；主代理不能自己签“独立审查”，也不能在内容改过后沿用旧 review。`check` 能校验“有签名且摘要匹配”，不能验证签名者是否独立/看懂语义；完工审核对。

## 视频覆盖

`video`：`narration`（默认 `src/data/narration.json`）、`coverage`、`review`。

`coverage` 不是“每段有个 claim 就行”。每个 narration cue 必须由 segment 精确覆盖：

- segment.text 依次连接（去掉 `|` 后）必须等于 cue.text（包括标点/空格，按原文）；一个 cue 内多个事实断言拆成多个 fact segment/claim。
- segment.kind：`fact` | `opinion` | `transition`。`mixed` 不接受，必须拆成 fact 和 opinion；不要用混合 segment 偷渡未审内容。
- fact segment：恰好一个 claim，该 claim 必须 `status=supported`，且 `claim.statement` 与 segment.text 规范化（空白/NFKC）相等。
- opinion/transition segment 不能携带 factual claims；观点不伪装成事实。
- `check` 的机械启发式：fact segment 中间出现多个中文句末/分号会报错，要求拆段；英文/并列结构等语义上的多断言必须由 `video.review.assertionsChecked` 的独立审查发现。
- `video.review`：`{reviewer, at, independent: true, assertionsChecked: true, readChecked: true, contentDigest}`。`facts digest --video` 取得摘要；它绑定 narration 文件、coverage 与所引 claim 的内容。旁白、覆盖或 claim/证据改动后都要重审。`assertionsChecked` 要求审字幕 `text` 的断言覆盖；`readChecked` 要求同时审真正送入 TTS 的朗读稿 `read`：即使 `read` 与 `text` 不同，也必须确认差异只是读音/断句/缩写展开，不是新增或改变事实断言。机械覆盖以 `text` 为准，`read` 的语义判断由独立 `video.review` 负责。

视频最终门要求：未覆盖的旁白、无证据的 fact segment、未支持的 claim、缺失/过期的 video.review 都必须失败。`video-director` 的 `--strict` 调用 `facts check --video`，终版构建必须走这条门。

## 取证顺序与实验室边界

1. 先列 claim 及模态/范围，不先写结论再补引用。
2. 明确需要标准/源码/官方文档/论文/实测/动态数据；主动找一手原文；用户不知道时也去查官方/标准组织/源码 tag/commit。搜索摘要/二手只当线索。
3. 标准区分正式版、草案、旧版；源码用具体 commit/tag；实现行为要实测并绑定环境；计数/链接等动态事实记录查询方法、时点和快照，链接只是入口。
4. 取得真实 artifact，登记 `facts source`；文本摘录必须真实存在，图片/PDF 要独立审查者实看。取不到正式原文就登记缺口，不把核心命题标成 supported，不凭模型记忆补原文。
5. 每条 claim 取证后跑 `facts digest` → 独立审查 → 写入 review → 更新状态 → `facts check`。
6. 交稿/视频前由同源账本生成引用（`facts cite`），不要手写一份会和证据漂移的引用。

实验室用途下，版权/收费不作为内部取证阻塞；完整受版权材料留在本机项目证据目录，不整份进入公开 z-skill 仓库，不自动绕过登录/付费墙。对外展示成片按用户原话处理。不要建常驻全局环境清单；环境按需探测，执行前重新解析；不自动安装或改全局 PATH/工具链。
