---
name: desktop
description: >
  Control Windows desktop apps without stealing focus: list windows, read the
  UIA tree, click/type/scroll by ref; semantic UIA actions first, background
  window-message injection as fallback. Use for operating Windows GUI
  applications, reading screen state, filling fields, shortcuts, screenshots,
  or 后台操作/控制桌面/点击按钮.
---

# 桌面控制

`desk.exe` 是自包含的 Windows 命令行工具：观察界面、执行动作、验证结果，全程不抢前台、不发物理输入。源码在 `<Base directory>`，exe 本地构建（`build.cmd` 或 `cargo build --release`），被 `.gitignore` 排除、不进仓。

```powershell
$base = '<Base directory>'                       # DSH 注入；执行时换成实际路径
$desk = Join-Path $base 'desk.exe'
if (-not (Test-Path $desk) -and $env:RE_DESK) { $desk = $env:RE_DESK }
if (-not (Test-Path $desk)) { $c = Get-Command desk.exe -ErrorAction SilentlyContinue; if ($c) { $desk = $c.Source } }
if (-not (Test-Path $desk)) { throw "desk.exe 不存在：在 $base 运行 build.cmd 本地构建" }
```

非管理员会话下除 `status`/`help`/`elevate` 外所有命令返回 `NEED_ADMIN`；单条提权用 `& $desk elevate -- <原命令>`。

**每个命令输出一个 JSON 信封**：`{"ok":true,"command":"...","data":{...}}` 或 `{"ok":false,"error":{"code":"...","message":"...","retry":"safe|unsafe"}}`；用 `| ConvertFrom-Json` 解析，完整字段、示例与错误码见本技能 `README.md`（权威定义在 `src/main.rs`）。

## 三条铁律

1. 动作前先 `snap` 拿本次 `@ref`，不要复用旧 ref。
2. 动作后重新 `snap` / 读值验证：`ok:true` 只代表消息投递成功，不代表界面变了。
3. 不抢前台：工具没有把窗口切到前台的命令，默认走后台。

## 命令速查

| 类别 | 命令 |
| --- | --- |
| 观察 | `windows [--all] [--pid N] [--title 文本]`、`watch --seconds N [--interval-ms 200] [--uia --window id]`、`state [--pid N\|--window id]`、`snap --window id [--actionable] [--name 文本]`、`find <role:名字>`、`info <@ref>`、`shot --window id --out 路径`、`status`、`help [命令]` |
| 动作 | `click <@ref> [--mode semantic\|bg] [--verify] [--verify-ms N] [--fallback] [--observe]`、`rclick <@ref>`、`dclick <@ref>`、`select <@ref>`、`toggle <@ref>`、`set <@ref> <值>`、`expand <@ref>`、`collapse <@ref>`、`scrollitem <@ref>`、`realize <@ref>`、`scroll <@ref> <增量>`、`wheel [--window id --delta N]`、`drag "x,y" "x,y"`、`key <组合键>`、`type <文本> [--method auto\|value\|keys\|paste]` |
| 窗口 | `launch <exe>`、`minimize` / `maximize` / `restore` / `close <id>`、`move <id> x y`、`resize <id> 宽 高` |
| 其它 | `clipboard get\|set 文本`、`wait --window id --text 文本 --timeout-ms N`、`guard --seconds N`、`run -`（stdin 读 `{"steps":[...]}`）、`elevate -- <命令>`、`selftest` |

动作类命令必须显式给目标：`--window <id>` / `--ref <@ref>` / `--pid N` / `--exe 名`（exe 不区分大小写、跳幽灵窗口）；工具不默认操作前台窗口。输出是紧凑 JSON（一行），人看加 `--pretty`。

## 主循环

```powershell
$wins = (& $desk windows | ConvertFrom-Json).data.windows
$win  = $wins | Where-Object { $_.title -like '*记事本*' } | Select-Object -First 1
$s = & $desk snap --window $win.id --actionable | ConvertFrom-Json   # 默认 limit 300
$ref = ($s.data.elements | Where-Object { $_.name -eq '保存' } | Select-Object -First 1).ref
& $desk click $ref --window $win.id | ConvertFrom-Json              # 语义优先，走不通自动后台注入
& $desk snap --window $win.id --actionable --name 保存 | ConvertFrom-Json  # 验证
```

`snap` 输出扁平列表，`depth` 是层级；元素的 `actions` 决定能怎么动（`click`/`select`/`toggle`/`set`/`expand`/`scrollitem`/`range`/`grid`/`realize`）。动作返回的 `mode` 说明实际路径：`semantic:*` 是 UIA 动作，`bg:*` 是后台注入。回读预算 `--verify-ms N`（默认 400ms）；`select`/列表项 `click` 回读没变会自动退回后台点击，`toggle` 默认不回退，只返回 `semantic:toggle-unverified` + `note`——先重新 `snap` 读状态，确认没反应才加 `--fallback`。

## 观察变化

给任意动作加 `--observe`，动作前后各看一眼，`data.observation` 返回 changes-only 差异（`changed`/`appeared`/`disappeared`/`value_changed`/`state_changed`），不额外落盘。窗口排障用 `windows` / `watch` / `state`（都只读）：`watch` 只返回变化事件 `events[]`（kind 为 add/remove/title/shown/hidden/hung/respond），`--uia` 改订阅该窗口的结构变化事件；`state` 按进程报响应、挂起、线程数。

## 失败处理

失败信封的 `error.retry`：`safe` 表示动作肯定没落地，可重试；`unsafe` 表示可能已生效，先重新读状态再决定，不要盲目重试。常见码：`STALE_REF`/`AMBIGUOUS_TARGET` → 重新 `snap`；`POINT_OUTSIDE` → 先 `scrollitem`；`ELEVATION_MISMATCH`/`NEED_ADMIN` → 管理员运行或 `elevate`；`NO_PATTERN`/`ACTION_FAILED` → 换动作或 `--mode bg`；`WINDOW_GONE` → 重新 `windows`。完整错误码表见 `README.md`。

读不到 UIA 的程序（自绘界面、部分 Electron）用 `shot` 截图配合 `read_image` 看，再按坐标 `--mode bg` 点击/拖动；Chromium 网页内容改用 `edge-browser` 技能走 CDP。

## 自检

`& $desk selftest`：不依赖外部程序，验证消息注入、子窗口点击/双击/滚轮、键盘、文本、枚举、截图、前台与光标不变量。全绿说明注入层正常，问题在目标程序。
