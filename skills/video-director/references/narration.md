# 朗读稿 / 读音 / 字幕 / 视频覆盖

`src/data/narration.json` 一行一句：

```json
{"id": "n23", "sec": 3, "gap": 0.35,
 "text": "写两个 main 函数，编译器会直接报重复定义。",
 "read": "写两个 main 函数，编译器会直接报虫复定义。"}
```

- `text` = 字幕（正确写法；给观众看）；`read` = 朗读稿（给 TTS；只允许缩写展开、数字/符号汉字化、多音字同音字锁定、断句 `|`）。**不得**在 `read` 里改事实/加词/漏词，或把读法写进 `text`。
- `gap` = 句前停顿秒（默认 0.4；段落转折 0.8–1.0）；`sec` = 章节/段落编号。

## 1. `|` 的真实语义：一句拆成顺序字幕 cue
`text` 与 `read` 用同样数量的 `|` 拆分（数量不一致 `check.mjs`/`timeline.py` 失败）。`timeline.py` 把 `|` 两侧变成两条按时间先后播放的字幕 cue（各自 start/end，依据 word boundary），`Subtitles.tsx` 每帧只显示一条、不换行（过长自动缩字号）；`tts.py` 按 `|` 分段合成、段间插 0.20 秒静音。切点放语义停顿/标点后（`，`/`；`/`。`/`？`/`！`），不切断词/数字/英文术语；不要为"两行"滥用 `|`；切成 3 段以上 warning；每段非空、首段/末段不以关闭标点开头。

## 2. `read` 读音硬规则
1. **英文缩写/标识符逐字母分写**：`GCC`→`G C C`；带点术语 `stdio.h`→`S T D I O 点 H`；`argv`/`printf`/`EXIT_SUCCESS` 等会被 TTS 误读的标识符 error；普通英文词（`Hello`/`main`/`int`）可保留。
2. **数字写中文读法**：`13.3`→`十三点三`；`32 位`→`三十二位`；`%d`→`百分号 d`。`read` 里出现 ASCII 数字或 `% # * & = < > + _ [ ] { } ^ ~ \ @ $` 等符号 error。
3. **多音字按语义锁定**：把该字替换成同音字（或改写成不含该多音字的口播句），`text` 保持正确写法。例：`重复定义`(chóng)→`虫复定义`；`最后一行`(háng)→`最后航`；`调试`(tiáo)→`条试`；`调用`(diào)→`掉用`；`角色`(jué)→`决色`。高风险词与默认稳定 warning 词见 `scripts/polyphones.json`。
4. 词典可维护：每项 `{word,char,pinyin,severity,hint}`；发现漏词/误报在任务内补词并加测试。
5. 运行：`node <SKILL>/scripts/speak.mjs --project "<项目>" [--json]`；`check.mjs`/build 跑同一套 rules，error 失败构建、warning 提示。

### 2.1 读音 warning 不默认忽略：`src/data/speech-decisions.json`
多音字 warning 逐条看、能锁定就锁定；`check.mjs` 要求每条读音 warning 都有记录，否则 error：

```json
{"n02": {"交给": {"status": "justified", "reason": "「交给」读 gěi 是默认读音，TTS 稳定"}}}
```

`status` 只许 `locked`（read 已用同音字/改写锁定）或 `justified`（保留原字，说明为何 TTS 读对）；`reason` 必填；记录对不上当前 warning 只 warning（stale）。

## 2.5 逐字符讲解（语义时间线，不是打字动画）
逐字符讲代码字符/关键字的 cue 在 `narration.json` 声明：
- `codeChars`：被逐字符讲解的代码字符/关键字原文；`explainChars: true`：有 `codeChars` 就必须设；`char_timeline`：每字符 `{ch, start, end, highlight}`，帧相对本 cue 起点，`ch` 拼接等于 `codeChars`，时间单调不重叠，`highlight: true` 至少一个。
- 时间必须来自旁白/词结构（语义），不能"每字固定 2 帧"等距打字（error）。
- 生产链：`narration.json`→`timeline.py` 透传→`timeline.json`→`template/src/lib/cues.ts` 的 `charFrames/charsAt/highlightedAt`→场景真调用（注释/字符串不算，否则 error）。
- 代码高亮：用 shiki 4.7.0 把 token 真正渲染进场景（死 import error），或在 `src/data/highlight-decisions.json` 记 `{library:"self", reason, tokenBoundary}`。

## 3. 字幕（`text`）排版规则
- 正确写法：`return 0`、`stdio.h`、`GCC 13.3`、`%d` 原样；中文全角标点，中文后不用半角（小数点除外）→ error。
- 中英文/数字与汉字之间留空格：`C 语言`、`4 个字节`；紧贴 warning。
- 不在字幕写"这里读作…"读音提示，读音只进 `read`。
- 单条字幕过长用 `|` 拆 cue（`check.mjs` 自动缩放，需缩到 <70% error）。
- **段尾不带句号 `。`**：`text` 照常写句号（事实/读音/切点准绳），`timeline.py` 生成 `subs[].text` 时去掉每段末尾 `。`（其后中文收尾引号/括号保留）；问号/感叹号/省略号按语义保留，ASCII 代码标点不改。`check.mjs` 拦旧 timeline 残留段尾句号。
- 字幕默认 46px 白字+深色描边、底部居中（`project.subtitle`/`theme.ts` 可改）；由 timeline 自动烧录，不手写 `字幕.srt`。

## 4. 屏幕文字
场景内所有标注/小字与旁白同受事实约束；样张 README/实现维护屏幕文字原文清单，纳入独立事实审与画面审；锁版未批准或清单漂移是 must-fix。

## 5. 视频覆盖 / 审查 / digest（video-facts.json）
视频侧事实扩展在 `.dsh/video-facts.json`：`{schema: 1, narration, coverage, review}`，由 `scripts/video-facts.mjs` 拥有；work 的 `.dsh/facts.json` 只读。
- `narration`：旁白文件路径（默认 `src/data/narration.json`）。
- `coverage`：每 cue 一条 `{cue, segments: [{text, kind, claims}]}`；`segments` 拼接的 `text` 必须等于该 cue 的 `text`（去掉 `|`）；`kind` 为 `fact`/`opinion`/`transition`；`fact` 段必须恰好映射一个 supported claim，且 `text` 等于 claim statement，`opinion`/`transition` 段不得带 claim；每个 narration cue 都必须有 coverage。
- `review`：独立审查结论 `{reviewer, at, independent: true, assertionsChecked: true, readChecked: true, contentDigest}`；`contentDigest` 由 narration 原文 sha + coverage + 各 claim digest 绑定，narration/coverage/claims 任一变化都会失配（重跑 `video-facts.mjs digest` 更新）。
- 命令：`node <SKILL>/scripts/video-facts.mjs init|check|cite|digest --project "<项目>"`；`check` 先调 work `facts.mjs check --json` 再校验 video-facts.json。
- 写入 coverage/review：直接编辑 `.dsh/video-facts.json`（video 自有文件）；不改 work 的 facts.json。

## 6. 自检流程
1. 写完/改完文案先跑 `speak.mjs`，error 清零；warning 逐条看。
2. `build`/`check` 重新验证；`read` 变化会让 vo/timeline 过期，改后重跑 build。
3. 事实断言变化同步 `.dsh/facts.json` 与 `.dsh/video-facts.json` 的 coverage/review。
4. 读音无法自动确认：交付说明如实写"未人工听审/多音字按词典与规则锁定"；TTS 联网按 work `network.md` 与 `net.mjs`。
