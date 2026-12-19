# 三技能与网上同类库对比（查漏/进化依据）

> 本文是 2026-12-16 审查的可重放产物：对 `re` / `desktop` / `edge-browser`
> 三个技能与网上同类优秀库做彻底对比，作为"查漏、进化、参考优秀实现"的依据。
> 结论通过 web_search / web_fetch 实际获取（链接见文末），并对照本仓库源码验证。
> 用户约束：Windows + DSH，不接 MCP、不依赖云端/付费服务；默认不跨机，仅在用户明确授权或用户已定任务范围内做必要跨机/远程。
>
> **状态说明**：本文是 2026-12-16 的**改进前快照**——表中"本轮未做/列为后续"的能力
> （如反编译缓存、ARM64 detour、Unicorn 模拟、UIA Pattern/事件、network/console 补全、iframe 动作等）
> **已在后续进化中全部实现**。最终状态以各技能 `SKILL.md` 与源码为准；本文只保留"当时查到什么差距、
> 参考了哪些优秀库"的可重放分析，不代表当前缺失。

## 1. re（逆向军刀）— Python CLI + rizin/Ghidra/APK 工具链

| 能力维度 | 本库 `re` | 对手 | 判定 / 采纳 |
|---|---|---|---|
| 格式识别 | magic + 节名表（`detect.py`） | [LIEF](https://lief.re/doc/latest/index.html) 统一抽象 ELF/PE/Mach-O/Android | 本库 Windows 细节强；LIEF 进程内改写更强。采纳点：壳识别签名库（P1，未纳入本轮） |
| 反汇编 | rizin CLI 包装 + capstone 线性兜底 | [rizin/rzpipe](https://github.com/rizinorg/book/blob/master/src/scripting/rz-pipe.md) 持久会话；[Capstone](https://www.capstone-engine.org/) 多架构 | 引擎不弱；本轮修 O(n²) JSON 解析（P0-1），持久会话列为后续 |
| 反编译 | Ghidra headless + Java 脚本 | [PyGhidra](https://pypi.org/project/pyghidra/2.1.0/) / rz-ghidra 进程内 API | 每次重导入、无缓存；缓存列为 P1 后续 |
| 二进制改写 | 计划文件 + pefile + capstone，x86/x64 | LIEF Builder + [Keystone](https://www.keystone-engine.org/) 汇编器 | 缺 ARM64 detour / 汇编器 / ELF hooking（P1 后续） |
| APK 静态/动态 | 自研 + 外调 jadx/apktool/frida/mitmproxy | [Androguard 5](https://github.com/androguard/androguard) 类/方法/CFG；[binwalk v3](https://github.com/ReFirmLabs/binwalk) 固件递归提取 | 静态结构/真硬件(J-Link/串口)是强项；协议/模拟（Scapy/Kaitai/Unicorn）空白 |
| 工程纪律 | 六条硬规则在代码里有落点；证据链 `re case` | 同类库罕见 | 本库独有强项，保留 |

## 2. desktop（desk.exe）— Rust 单 exe + UIA + 后台输入注入

| 能力维度 | 本库 `desk` | 对手 | 判定 / 采纳 |
|---|---|---|---|
| 不抢前台 / 后台注入 | 消息定向 HWND，无物理输入；前台不变量 selftest | pyautogui/pynput 需前台；AHK `ControlClick` 用 PostMessage | **本库核心强项**，保留并本轮加固三态可观测（A3） |
| backend / 等待 | 仅 UIA + 轮询；本轮加 actionability 式回读 | [pywinauto](https://pywinauto.readthedocs.io/en/latest/) 双 backend + 默认超时重试；[FlaUI](https://github.com/FlaUI/FlaUI) UIA2/3 | 本轮 A2 引入 `--verify-ms`/`--fallback`；完整 backend 切换列为后续 |
| Control Pattern / 事件 | 8/32，无事件订阅，全轮询 | [微软 32 种 Pattern](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-controlpatternsoverview)；`IUIAutomation` 四类事件 | 列为 P1 后续（本轮未做） |
| 遥测 | windows/watch/state（hung/ghost/完整性/DPI） | 多数库无此维度 | 本库独有强项 |
| 零依赖单 exe | 静态 CRT，约 1.2 MB | Python/.NET/Node 需运行时 | 本库强项 |

## 3. edge-browser（dshedge）— 零依赖 Node CDP bridge

| 能力维度 | 本库 `dshedge 1.3.0` | 对手 | 判定 / 采纳 |
|---|---|---|---|
| auto-wait / actionability | 原无；本轮加存在→可见→enabled→稳定→双 hit-test | [Playwright](https://playwright.dev/docs/actionability) 内置；[Puppeteer](https://pptr.dev/api/puppeteer.page.waitforselector) 显式等待 | **本轮 C1 采纳**，对齐 Playwright 语义 |
| 定位器 / ref | CSS/text/xpath/单层 shadow；snapshot.mjs 死代码 | Playwright `getByRole/Label/TestId` + snapshot uid + generation | **本轮 C2 接线** RefRegistry + frameNavigated generation；丰富 selector 列为后续 |
| network / console | 元数据 + body，无 WebSocket/timing，3000 条上限 | Playwright/Puppeteer 完整 Network 面板级 | 列为 P1 后续（本轮未做） |
| iframe 动作 | 读可 frame 化，动作不行 | Playwright `frameLocator()` 跨 frame | 列为 P2 后续 |
| 账号态复用 | 持久 daily profile 免登录、零 npm 依赖 | Playwright 需 storageState、依赖重 | **本库强项**，保留 |
| 本地安全 | token 头 + 127.0.0.1；本轮删无鉴权 `/ext.crx` 端点 | 库本身无鉴权概念 | 本轮 C3a/C3b 加固 |

## 参考链接（均来自本次实际 web 调研）

- rizin/rzpipe: https://github.com/rizinorg/book/blob/master/src/scripting/rz-pipe.md
- LIEF: https://lief.re/doc/latest/index.html
- Capstone: https://www.capstone-engine.org/
- PyGhidra: https://pypi.org/project/pyghidra/2.1.0/
- Keystone: https://www.keystone-engine.org/
- Androguard: https://github.com/androguard/androguard
- pywinauto: https://pywinauto.readthedocs.io/en/latest/
- FlaUI: https://github.com/FlaUI/FlaUI
- UIA Control Patterns: https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-controlpatternsoverview
- Playwright actionability: https://playwright.dev/docs/actionability
- Playwright locators: https://playwright.dev/docs/locators
- Puppeteer waitForSelector: https://pptr.dev/api/puppeteer.page.waitforselector
- CDP Network: https://chromedevtools.github.io/devtools-protocol/tot/Network
