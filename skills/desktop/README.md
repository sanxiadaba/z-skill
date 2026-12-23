# desktop（z-skill）

给 DSH 用的 Windows 桌面控制工具。一个 exe，零运行时依赖。
本技能位于 z-skill 仓库的 `skills/desktop`。agent 用法见同目录的 `SKILL.md`；本文只讲设计、安装与完整输出 schema。

**它不做物理输入：不发 `SendInput`、不移动光标、不把窗口切到前台。**

## 为什么要有它

常见的桌面自动化工具只有两层动作：UIA 语义动作，和物理输入（SendInput）。
语义动作在"有树、没动作"的控件上直接失败；物理输入则必须把窗口拉到前台、真实移动光标。

中间那层——**把鼠标/键盘消息直接投递给目标窗口，不动光标也不抢前台**——通常没有。
Qt 程序、Win32 自绘界面、把控件拆成子 HWND 的上位机，恰好只有这一层能用。

`desktop` 补的就是这一层，并把它做成默认兜底：语义动作走不通时自动改用消息注入。

## 能力

| 类别 | 命令 |
| --- | --- |
| 观察 | `windows`（含 `watch` 窗口变化事件流、`state` 进程/窗口健康）、`status`、`snap`（UIA 树，带 `@ref`）、`info`、`find`、`shot`（客户区 1:1 PNG） |
| 语义动作 | `click`、`select`、`toggle`、`set`、`expand`/`collapse`、`scrollitem` |
| 后台注入 | `click --mode bg`、`rclick`、`dclick`、`key`、`type`、`scroll`、`drag` |
| 窗口 | `minimize`、`maximize`、`restore`、`close`、`move`、`resize`、`launch`（都不激活窗口） |
| 其它 | `wait`、`guard`、`run`（批量步骤）、`clipboard`、`selftest` |

设计细节：

- **快照是扁平的**（带 `depth`），输出是紧凑 JSON（`--pretty` 可读）；默认 `limit 300`，截断时 `truncated:true`。
- **快照只保留最近 30 份**；`wait` 和 `--verify` 不落盘，不会挤掉你的 ref。
- **元素身份 = 路径 +（角色、名字、automation_id）**。按快照路径取元素时（快路径）再校验实时矩形：
  中心距 ≤ 8px 或重叠 > 50% 才算命中，两个同名按钮换位也不会静默点错。快照里取不到矩形的元素
  跳过这一步，靠身份唯一性保护。路径失效后退回 `locate`：按同一身份找候选，唯一命中直接用，
  多个候选再按矩形重叠 > 30% 消歧——窗口整体移动/滚动时 ref 不会全部失效。
- **属性走 UIA CacheRequest**，一个元素一次跨进程调用。Qt 窗口 130 个元素约 30 ms。
- **每个动作后的回读验证**：`select`/`toggle` 读状态、列表项 `invoke` 读选中态、`set` 返回 `value_matches`。
   回读预算 `--verify-ms N`（默认 400ms）。`select` / 列表项 `invoke`（Becomes）回读没变
   会自动退回后台点击；`toggle`（Flips）默认**不回退**——响应慢的程序回读时状态还没更新，再点一次会把它
   翻回去造成双动作，所以只返回 `semantic:toggle-unverified` + `note` 提示重新读状态确认。
   确认目标确实没反应时才加 `--fallback`。结果的 `mode` 为 `semantic:*` /
   `bg:*-fallback` / `semantic:*-unverified`；`before` 读不到状态时也纳入验证，不直接放行。
- **后台点击会做客户区边界检查**：元素滚出视口时直接报 `POINT_OUTSIDE`，不会静默点空。
- **消息投给坐标下最深的子窗口**：经典 Win32 程序把页签/工具条做成子 HWND，投给顶层窗口等于没点。
- **键盘消息发给真正有焦点的子控件**（线程 `hwndFocus` → 可聚焦的 edit/document → 顶层窗口），
  否则 Win32 程序收不到。
- **文本输入**逐 UTF-16 code unit 投 `WM_CHAR`，ASCII、中文、emoji（BMP 外字符占两个 code unit）
  都走这条路（绕过输入法）；返回的 `chars` 是 **UTF-16 code unit 数**（与实际投递的 WM_CHAR 数一致），
  不是 Unicode 标量字符数。`--method paste` 只在目标不认 `WM_CHAR` 时用。
- **截图是客户区 1:1 像素**：和 UIA 报的屏幕坐标能直接对上。

## 安装

技能随 z-skill 提供，源码在 `skills/desktop`。`desk.exe` 由本地构建得到，`target/` 与 `desk.exe`
都在 `.gitignore` 里，不进仓：装好 Rust 工具链，在技能根目录运行 `build.cmd`
（或 `cargo build --release` 后把 `target\release\desk.exe` 复制到技能根）。

安装到 DSH 时让技能目录指向仓库里的 `skills/desktop`（junction，本机不留副本）。
用 z-skill 根目录的 `install.ps1` 会自动完成；手工则是把技能根链接到本机的技能目录，
例如 `~/.dsh/skills/desktop` → `<z-skill>/skills/desktop`，具体位置以本机机器文档为准。

CI（z-skill 根 `.github/workflows/desktop-ci.yml`）：改动 `skills/desktop/**` 或 `desktop-*.yml`
时在 Windows 上跑 fmt / clippy / test / release build。

## 用法

```powershell
$base = '<Base directory>'            # DSH 注入的技能根，执行时替换
$desk = Join-Path $base 'desk.exe'
# 无 Base directory 时回退：$env:RE_DESK，或 PATH 上的 desk.exe
if (-not (Test-Path $desk) -and $env:RE_DESK) { $desk = $env:RE_DESK }
if (-not (Test-Path $desk)) { $desk = (Get-Command desk.exe).Source }

& $desk windows                        # 有哪些窗口
& $desk windows --all --title 记事本   # 连隐藏窗口一起看，按标题过滤
& $desk watch --seconds 5 --all        # 5 秒内的窗口变化事件（轮询 HWND）
& $desk watch --uia --window w-1234 --seconds 5  # 订阅 UIA 结构变化（控件增删/重排）
& $desk state --pid $pid               # 进程/窗口健康（响应、挂起、线程）
& $desk snap --window w-1234 --actionable   # 读界面，拿 @ref
& $desk click '@smwvx9pfk:e7' --window w-1234   # 语义优先，走不通自动后台注入
& $desk key ctrl+s --pid 2080         # 按 pid 定位目标窗口（也可 --exe notepad.exe）
& $desk type "hi" --exe Code.exe      # 按进程名定位（不区分大小写，跳幽灵/隐藏窗口）
& $desk type "hello" --window w-1234  # 后台打字，不抢前台
& $desk shot --window w-1234 --out C:\temp\a.png
& $desk selftest                       # 自测，不需要任何外部程序
```

每个命令输出一个 JSON：

```json
{"version":"0.1.0","ok":true,"command":"snap","elapsed_ms":31,
 "side_effects":{"foreground_restored":false,"foreground_stolen":false},"data":{...}}
{"version":"0.1.0","ok":false,"command":"click",
  "error":{"code":"STALE_REF","message":"界面已变化…","retry":"safe"}}
```

失败信封的 `error.retry`：`safe` 表示动作肯定没落地，可重试；`unsafe` 表示可能已生效，先重新读状态再决定，不要盲目重试。完整错误码：

| 错误码 | 含义 | 处理 |
| --- | --- | --- |
| `STALE_REF` | 界面变了，旧 ref 失效 | 重新 `snap`，用新 ref |
| `AMBIGUOUS_TARGET` | 同名元素太多，无法确定 | 重新 `snap` 换 ref；或 `--mode bg` 按坐标点 |
| `POINT_OUTSIDE` | 元素滚出视口，坐标点不到 | 先 `scrollitem`，再点 |
| `NO_PATTERN` | 该元素没有这个 UIA 动作 | 换动作（`select`/`toggle`）或加 `--mode bg` |
| `BG_DELIVER_FAILED` | 目标不处理投递的消息 | 目标可能挂起，或在 DirectX/UIPI 环境里 |
| `WINDOW_GONE` | 窗口已关闭 | 重新 `windows` 找 |
| `PROCESS_NOT_FOUND` | `state --pid` 的进程不存在 | 用 `windows --all` 确认 pid / 进程是否已退出 |
| `ELEVATION_MISMATCH` | 目标完整性比你高，UIPI 会拦消息 | 管理员运行 DSH，或 `desk elevate -- <同样的命令>` |
| `WAIT_TIMEOUT` | 等待条件没出现 | 加大 `--timeout-ms`；先确认程序真的在执行 |
| `WATCHDOG_TIMEOUT` | 命令超时（目标挂死） | 先 `status`/`windows` 确认，必要时重启目标 |
| `POINT_UNKNOWN` | 元素在视口外且滚不进来 | 先 `scrollitem`，或用语义动作 |
| `NEED_ADMIN` | 当前不是管理员 | 管理员启动 DSH/终端，或 `desk elevate -- ...` |
| `BAD_ARGS` | 参数/选项不对（含拼错、缺值） | 按 `desk help` 改；动作类命令必须给 `--window`/`--ref` |
| `BAD_REF` | ref 格式不对或快照 id 非法 | ref 必须来自本次 `desk snap` |
| `BAD_WINDOW_ID` | 窗口 id 格式不对 | 形如 `w-1a2b3c` |
| `SNAPSHOT_NOT_FOUND` | 快照被清理（只保留最近 30 份） | 重新 `desk snap`；`wait`/`--verify` 不落盘 |
| `ACTION_FAILED` | UIA 动作本身失败 | 换动作或 `--mode bg` |
| `TARGET_PROTECTED` | 读不到目标进程令牌（PPL/受保护进程） | 无法自动化，走官方接口 |
| `ELEVATE_FAILED` / `ELEVATE_TIMEOUT` / `ELEVATED_COMMAND_FAILED` | 提权执行失败/超时/子命令失败 | 看 `details.result` |

## 窗口遥测（排障 / 逆向）

`windows` / `watch` / `state` 都是只读的：不激活窗口、不改 Z 序、不移动光标。
它们回答的不是"怎么点"，而是"窗口为什么不对"：

- 有哪些顶层窗口（**包括隐藏的**）？各自属于哪个进程、哪个线程？
- 窗口是不是已经挂起（`IsHungAppWindow`），消息循环还回不回话？
- 这几秒里窗口集合怎么变的：谁先出现、谁后消失、什么时候停止响应？
- 哪个窗口是 DWM 留下的幽灵窗口（class 为 `Ghost`，或进程是 `dwm.exe`）？

### `desk windows --json [--all] [--pid N] [--title SUBSTR]`

```powershell
& $desk windows                       # 默认：可见、非工具窗口、标题非空、非本进程
& $desk windows --all                 # 连隐藏窗口 / DWM 幽灵窗口一起列
& $desk windows --all --pid 2080      # 只看某个进程的窗口
& $desk windows --title 记事本        # 标题子串；不区分 ASCII 大小写
```

输出 `data = {"count":N,"windows":[...]}`，每个窗口的字段：

| 字段 | 含义 |
| --- | --- |
| `id` | 稳定 id，形如 `w-1d080a`，可以回传给 `--window` |
| `hwnd` | 原始 HWND（十进制 u64） |
| `title` / `class` | 窗口标题 / 窗口类名 |
| `visible` / `minimized` | `IsWindowVisible` / `IsIconic` |
| `hung` | `IsHungAppWindow`：窗口线程已 5 秒没处理消息 |
| `pid` / `tid` | 所属进程 / 创建该窗口的线程 |
| `exe` | 进程映像名（读不到时为 `""`，例如受保护进程） |
| `owner_hwnd` | owner 窗口；没有 owner 时为 `0` |
| `exstyle` | `GWL_EXSTYLE` 原始值（`0x8` topmost、`0x80` toolwindow、`0x80000` layered、`0x8000000` noactivate） |
| `rect` | `{x,y,w,h}`，屏幕坐标 |
| `topmost` | `exstyle & WS_EX_TOPMOST` |
| `ghost` | class 为 `Ghost` 或进程是 `dwm.exe`（DWM 幽灵窗口） |
| `focused` / `dpi` / `elevated` / `integrity` | 是否前台、DPI、是否提权、完整性级别 |

```json
{"ok":true,"command":"windows","data":{"count":2,"windows":[
 {"id":"w-20238","hwnd":131640,"title":"新标签页 - Microsoft Edge","class":"Chrome_WidgetWin_1",
  "visible":true,"minimized":false,"hung":false,"pid":3144,"tid":6692,"exe":"msedge.exe",
  "owner_hwnd":0,"exstyle":256,"rect":{"x":0,"y":0,"w":1920,"h":1040},
  "topmost":false,"ghost":false,"focused":true,"dpi":96,"elevated":true,"integrity":"high (0x3000)"},
 {"id":"w-1004e","hwnd":65614,"title":"DWM Notification Window","class":"Dwm",
  "visible":false,"minimized":true,"hung":false,"pid":1716,"tid":1720,"exe":"dwm.exe",
  "owner_hwnd":0,"exstyle":0,"rect":{"x":-32000,"y":-32000,"w":160,"h":28},
  "topmost":false,"ghost":true,"focused":false,"dpi":96,"elevated":false,"integrity":"system (0x4000)"}]}}
```

### `desk watch --json --seconds N [--interval-ms 200] [--pid N] [--title 文本] [--all]`

在 N 秒内按间隔采样窗口集合，只返回**变化**。`--seconds` 支持小数（`0.6`）。
`data = {"seconds","interval_ms","samples","events":[],"final":[]}`：

- `events[]`：`{t_ms, kind, hwnd, title, class, pid}`，`t_ms` 是相对开始采样的毫秒。
- `kind`：`add`、`remove`、`title`、`shown`、`hidden`、`hung`、`respond`。
- `final[]`：最后一次采样的完整快照（字段同 `windows`）。
- `samples`：实际采样次数（含第一次基线）。

默认集合与 `windows` 默认视图一致（可见、非工具窗口、标题非空、非本进程）；
已经在集合里的窗口变成隐藏时报 `hidden`（不是 `remove`），再出现报 `shown`。
想连一开始就隐藏的窗口一起跟踪就加 `--all`。
`hung` 由 `IsHungAppWindow` 得出，变成 true 报 `hung`，回到 false 报 `respond`。

示例（3 秒 / 200ms，期间跑了一次 `selftest` 开关窗口）：

```json
{"ok":true,"command":"watch","data":{"seconds":3.0,"interval_ms":200,"samples":15,
 "events":[
  {"t_ms":961,"kind":"add","hwnd":19793818,"title":"desk selftest","class":"DeskSelftestWindow","pid":2336},
  {"t_ms":2250,"kind":"remove","hwnd":19793818,"title":"desk selftest","class":"DeskSelftestWindow","pid":2336}
 ],
 "final":[{"id":"w-20238","hwnd":131640,"title":"新标签页 - Microsoft Edge","class":"Chrome_WidgetWin_1",
  "visible":true,"minimized":false,"hung":false,"pid":3144,"tid":6692,"exe":"msedge.exe",
  "owner_hwnd":0,"exstyle":256,"rect":{"x":0,"y":0,"w":1920,"h":1040},
  "topmost":false,"ghost":false,"focused":false,"dpi":96,"elevated":true,"integrity":"high (0x3000)"}]}}
```

### `desk state --json [--pid N | --window ID]`

按进程汇总窗口健康：

```powershell
& $desk state --pid 3144                        # 一个进程
& $desk state --window w-20238                  # 由窗口反查进程，并附该窗口详情
& $desk state                                   # 所有拥有顶层窗口的进程
```

`data = {"count":N,"processes":[{pid,exe,responding,responding_hwnd,threads,
windows_total,visible,hidden,hung,windows:[...]}],"window":null|{...}}`：

| 字段 | 含义 |
| --- | --- |
| `responding` | 给一个有代表性的窗口发 `WM_NULL`（`SendMessageTimeout` + `SMTO_ABORTIFHUNG`，200ms），能回就是 true |
| `responding_hwnd` | 上面那次探测用的窗口；没有窗口时为 0 |
| `threads` | Toolhelp 快照里的线程数 |
| `windows_total` / `visible` / `hidden` / `hung` | 窗口总数 / 可见数 / 隐藏数 / 挂起数 |
| `windows[].foreground` | 这个窗口是不是当前前台 |
| `windows[].hung` / `ghost` / `owner` | 单个窗口的挂起 / 幽灵 / owner |

`--window` 会额外返回 `data.window = {id,hwnd,pid,tid,exe,title,class,visible,minimized,
hung,ghost,owner,foreground}`。

```json
{"ok":true,"command":"state","data":{"count":1,"processes":[
 {"pid":3144,"exe":"msedge.exe","responding":true,"responding_hwnd":131640,"threads":50,
  "windows_total":1,"visible":1,"hidden":0,"hung":0,
  "windows":[{"id":"w-20238","hwnd":131640,"title":"新标签页 - Microsoft Edge",
   "class":"Chrome_WidgetWin_1","visible":true,"minimized":false,"hung":false,
   "ghost":false,"owner":0,"foreground":true}]}],
 "window":{"id":"w-20238","hwnd":131640,"pid":3144,"tid":6692,"exe":"msedge.exe",
  "title":"新标签页 - Microsoft Edge","class":"Chrome_WidgetWin_1","visible":true,
  "minimized":false,"hung":false,"ghost":false,"owner":0,"foreground":true}}}
```

## 运行前提：管理员

本技能要求执行它的进程具备管理员权限（完整性 `high`）。非管理员时除 `status`/`help`/`elevate`
之外的命令一律返回 `NEED_ADMIN`——桌面自动化在低完整性下只会"看起来成功、实际没动"，
所以在入口就拒绝，而不是事后打补丁。

## 安全模型

**这个工具里没有任何物理输入。** 代码中不存在 `SendInput`、`SetCursorPos`、`mouse_event`、`keybd_event`，
所以它不可能移动你的鼠标、也不可能往你的前台窗口里打字。

- 动作只有两条路：UIA 语义（Invoke/Select/Toggle/SetValue/Expand/Scroll/ScrollItem），
  或向目标窗口投递消息（`WM_LBUTTONDOWN/UP`、`WM_CHAR`、`WM_KEYDOWN`、`WM_MOUSEWHEEL`）。
- 每条命令结束时都会核对前台窗口：被目标程序（Qt、模态对话框）抢走就立刻还原。
  抢占是**三态**的：每个动作输出 `foreground: {stolen, restored}`，顶层
  `side_effects.foreground_restored` / `side_effects.foreground_stolen` 采用同一判定。
  `stolen:true, restored:false` 表示发生过抢占但 `SetForegroundWindow` 被拒绝（Unrestored），
  需要人工注意；`stolen:false` 表示没人抢前台。
- `launch` / `restore` 用 `SW_SHOWNOACTIVATE`，`move` / `resize` 用 `SWP_NOACTIVATE`，都不激活窗口。
- 需要临时压住"自己定时置顶"的上位机时用 `desk guard --seconds N`。

## 完整性级别（UIPI）

Windows 给每个进程一个完整性级别：`untrusted < low < medium < high < system < protected`。
UIPI（User Interface Privilege Isolation）规定：**低级别进程不能把窗口消息、钩子、模拟输入投给高级别进程**，
高打低没问题，低打高会被内核直接丢弃，表现就是"点了没反应"或 `ERROR_ACCESS_DENIED`。

本工具的处理：

- `status` 报自身的级别，`windows` / `info` 报目标的级别（如 `high (0x3000)`）。
- 动作前先比较：低于目标就直接返回 `ELEVATION_MISMATCH`，附上两边的级别和目标进程，
  不会让动作"静默失败"。窗口管理（`close` / `move` / `resize` / `minimize` / `maximize` /
  `restore`）也做同样的前置检查。
- `close` 发完 `WM_CLOSE` 不会只看"消息投递成功"：会短轮询 `IsWindow`（最多 500ms）回读，
  返回 `closed:true/false`（同时保留 `close_sent`），避免"发成功了但窗口还在"的假成功。
- `desk elevate -- <命令>`：以管理员身份重新执行同一条命令（弹一次 UAC），
  结果通过临时文件带回并原样返回。

彻底解决只有三条路：

1. **让 DSH / 终端以管理员身份运行**——最简单，之后所有命令天然同级。
2. **只在个别目标上提权**——用 `desk elevate -- ...` 包一层。
3. **protected / PPL 进程**（杀软、反作弊等）用户态无法投递，也别想着注入 DLL 或关掉 UIPI，
   那是降低整机安全，不是解决问题；这类目标只能走它自己的官方接口。

## 已知边界

- **Chromium / Electron 的网页内容**：投递鼠标消息通常进不去（它只看真实输入），
  这类目标应该用 CDP（`edge-browser` 技能）。
- **最小化窗口**：UIA 语义动作通常还能用；坐标点击不行（没有布局），先 `restore`。
- **提权窗口**：本进程需要与目标同级或更高完整性，否则消息会被 UIPI 丢弃。
- **输入法**：`type` 默认走 `WM_CHAR`，会绕过输入法；`--method paste` 会临时占用剪贴板，命令结束会恢复原文本；不是文本（图片/文件）时无法还原，返回里 `clipboard_restored:false`。
- **看门狗**：UIA / PrintWindow 都是阻塞调用，单条命令默认 60 秒（`DESK_WATCHDOG_MS` 可调）没返回就报 `WATCHDOG_TIMEOUT` 并退出，不会永久挂住；`--timeout-ms` / `--seconds` 会按声明值放宽。
- **`key` 是 best-effort**：`WM_KEYDOWN/UP` 用 `PostMessage` 投进目标线程消息队列，消息循环有机会跑 `TranslateAccelerator` / `IsDialogMessage`；但少数程序只认真实输入，快捷键仍可能不触发。返回里的 `mode` 会说明走的是投递路径。
- 只支持 Windows 10 1809+ / Windows 11。

## 开发

```powershell
cargo fmt
cargo clippy --all-targets -- -D warnings
cargo test                       # 纯单元测试，不需要桌面
& .\target\debug\desk.exe selftest   # 自测：自己开窗验证消息注入（含子窗口双击/滚轮），不碰你的桌面
```

CI 在 z-skill 根 `.github/workflows/desktop-ci.yml`（Windows）；行为依赖真实桌面环境的
`selftest` 仍需在本机跑。

## 许可

MIT
