# re 底稿（baseline）

> 唯一项目理解来源。工人只读：本文件 + 自己的任务书 + 本簇文件。
> 本技能位于 z-skill 仓库的 `skills/re`；下面的路径都相对这个技能目录。

## 1. 是什么

`re` 是 DSH 技能 + Python CLI（包名 `pwre`）：看清已编译/打包产物（PE/ELF、HEX/SREC 固件、APK、安装包、两版差异），并连真硬件（J-Link/SWD、串口）。不依赖 GUI 或 MCP。

## 2. 入口

- Windows 入口：技能目录下的 `re.cmd`。首次运行会在本目录创建 `.venv` 并 `pip install -e .`，之后复用。
- Linux / macOS 入口：`re.sh`（需先在本目录创建 `.venv` 并安装依赖）。
- 虚拟环境里的 console script：`.venv\Scripts\re.exe`（`pip install -e .` 生成）；`re doctor` 的「入口」段会检查它。
- `re` 未必在 PATH。DSH 加载时会给出 Base directory，用它拼 `& "<base>\re.cmd" ...`。
- `.venv` 只属于本技能目录，不与仓库根或其他技能共享。
- 不想用 launcher 时：`$env:PYTHONPATH='src'; & .venv\Scripts\python.exe -m pwre ...`。

## 3. 模块职责

| 模块 | 职责 |
|---|---|
| `cli.py` | argparse + 全部子命令实现；`--json` 前置重排；异常→退出码 |
| `detect.py` | magic 嗅探（PE/ELF/Mach-O/DEX/zip/asar/CAB/OLE/HEX/SREC/文本/压缩包…）；PE 壳判定 |
| `native.py` | `re pe` / `re elf` 结构报告 |
| `scan.py` | ASCII/UTF-16/GBK 字符串扫描 + 分类 |
| `diff.py` | 4 KB 块差异 + PE 结构差异 |
| `disasm.py` | rizin 唯一入口（pdj/aflj/axtj/aa/af） |
| `engines.py` | 引擎/工具定位、下载（断点续传）、JDK、统一 `run()`（.bat 包装+超时+杀树）与 `run_plain()`（普通 argv，同样超时杀树） |
| `decompile.py` | Ghidra headless 单函数/全量；按 (sha256, 地址/符号, 装载基址) 缓存到 `cache/`，命中在 `--json.note` 标记；file_offset 在 CLI 现算 |
| `aot.py` | blutter 定位/初始化/调用与产物校验（`re setup --blutter` / `re aot`）；仅 Android arm64，首次按 Dart 版本构建 |
| `image.py` | 段表模型（合并/空洞/摊平，`MAX_FLAT=64MiB`） |
| `hexfile.py` | Intel HEX / S-record 解析 |
| `firmware.py` | 文件 → Image（裸 bin 需 `--base`） |
| `armvec.py` | Cortex-M 向量表 |
| `fwmap.py` | 固件结构分析（asm/函数/外设引用） |
| `proto.py` | 定长分帧（默认）+ 同步字/变长分帧（显式 `--magic`/`--varlen`）+ 恒定位/变化位 |
| `serialport.py` | 串口列端口/监听/环回/收发（8N1 写死） |
| `chip.py` | J-Link SWD（Windows-only） |
| `mem.py` | Windows 进程/模块/内存读 |
| `apk.py` | APK 结构、框架、加固、SDK 线索；`--java`（jadx）/`--smali`（apktool）；`arsc.py` 解资源表 |
| `axml.py` | Android 二进制 XML 解析 |
| `device.py` / `dyn.py` / `netcap.py` | AVD 与 adb（`re dev`）、frida 插桩（`re dyn`）、mitmproxy 抓包（`re net`） |
| `case.py` | 证据链：样本哈希、命令时间线、findings、report.md（`re case`） |
| `repack.py` | APK 重写/对齐/重签/校验 |
| `patch.py` | PE/ELF 补丁计划（x86/x64/ARM64 detour）；`asm` 字段走可选 keystone |
| `unpack.py` | zip/tar/gz/xz/bz2/zst/asar/cab/msi/7z/rar/PyInstaller/UPX；`--recursive` 走可选 binwalk/unblob |
| `gate.py` | 分诊：可改性障碍 / 闸门线索 / 下一步；HTTP probe 只作线索，不输出单一判决 |
| `out.py` / `errors.py` | 文本/JSON 输出；`ReError(message, hint, code)` |
| `fread.py` | 用户可控输入有界读入：`read_limited()`（stat+分块+2 GiB 上限，超限明确报错不截断）、`read_tail()` |
| `emu.py` / `pwn.py` / `liefwrap.py` | Unicorn 模拟执行 / pwntools 风格 pack/cyclic / 可选 LIEF 的 ELF RPATH 读写 |

## 4. 不变量（红线）

1. **不降级**：`dis/funcs/fwmap` 无 rizin 直接失败并给安装命令；`fwmap --partial` 是唯一显式降级，标 `degraded: true`。
2. **不猜**：认不出格式/架构/向量表/哈希不符，必须报错，不返回半成品。
3. **不特例**：不认识项目名、应用名、芯片型号；检测、评分、规则从文件内容与通用模式推；规范规则与案例记录分离。
4. **补丁只走计划文件**：所有改动写 JSON 计划（可 diff、可重放）；执行后必须 `自检 通过`；改副本不改原件。
5. **重签必须验**：`re repack --sign` 后必须 `校验=通过`。
6. **输出**：默认紧凑文本（十几行）；`--json` 全量；地址十六进制带前缀并标口径（PE/ELF 为 VA，裸 BIN 为 `--base+偏移`）；文件内偏移单列。
7. **错误与退出码**：`ReError(message, hint, code)`；0 成功 / 1 一般错误 / 2 用法或输入错误 / 3 依赖缺失或工具内部错误（引擎/JDK/模块未装给安装命令，未预期异常用 `RE_DEBUG=1` 看堆栈；与 `references/commands.md:13` 同一口径）。
8. **路径安全**：unpack/repack 防路径逃逸；2 GiB 炸弹上限。
9. **外部进程**：统一走 `engines.run()`（.bat 包装 + 超时 + 杀进程树）或 `engines.run_plain()`（普通 argv，同样超时杀树）；不要裸 `subprocess.run`。
10. **平台**：Windows 一等公民；`mem`/`chip`/CAB/MSI/build-tools 是 Windows-only，别在别的平台假装支持。
11. **证据只记路径与哈希**：case 目录不复制样本；report 不写凭证/流量正文；正文字段只放结论与证据。
12. **可选依赖不破坏主流程**：keystone/unicorn/lief/binwalk 都是可选；缺时 `ReError(code=3)` 给安装命令，不静默降级、不让 `doctor` 或无关命令崩。
13. **gate 是分诊不是判决**：返回 `patchability` / `reading` / `next_steps` / `caveat`，不返回单一 `verdict`/`confidence`；
    probe 只进线索，不参与定性；要改判定口径必须同步 CLI、测试和 `references/gate.md`。

## 5. 约定

- CLI：argparse；子命令在 `cli.py`；`--json` 由 `main()` 前置重排（`--case` 同样前后都认）。
- 证据：`re case init <样本> [--dir ROOT]` 建 `cases/<stem>-<sha256[:8]>`；`re --case <目录> <命令>` 记命令时间线（异常也记 exit_code）；`re case report` 出 report.md。`doctor --domain apk` 查 sdk/adb/emulator/镜像/AVD/accel/frida/mitmproxy/jadx/apktool/build-tools。
- 输出：`out.py` 的 `emit_text/emit_json/warn`；`--json` 统一走一个函数（带 `schema: 1`）。
- 引擎：`engines.require(name)` / `rizin_path()` / `jadx_path()` / `apktool_path()`；缺就 `ReError(code=3)` 并给安装命令。
- 测试：`tests/` 用 pytest；样本现场构造，不放二进制；在技能目录执行 `.venv\Scripts\python.exe -m pytest -q`（先 `.venv\Scripts\pip install -e ".[test]"`）。
- 数据：`%LOCALAPPDATA%\dsh-re`（`DSH_RE_DATA` 可改）；engines/ tools/ 不进仓库。
- 依赖：`pyproject.toml` 6 个运行时依赖（pefile/pyelftools/capstone/zstandard/pyserial/requests）；test extra 含 pytest + 可选依赖（keystone-engine/unicorn/lief），另有 `asm`/`emu`/`lief` 三个可选 extra。

## 6. 验收命令

以下都在 `skills/re` 技能目录执行：

```
# 全量（先装测试依赖）
.venv\Scripts\pip install -e ".[test]"
.venv\Scripts\python.exe -m pytest -q              # RE_E2E 未开时验收用例跳过

# 入口
.\re.cmd --version                                 # 必须 0
# 体检
.\re.cmd doctor
.venv\Scripts\python.exe -m pwre doctor --domain apk   # APK 端到端链路
.venv\Scripts\python.exe -m pwre case init <样本> --dir .dsh-work/cases
.venv\Scripts\python.exe -m pwre --case .dsh-work/cases/<目录> id <样本>
.venv\Scripts\python.exe -m pwre case report --dir .dsh-work/cases/<目录>
$env:RE_E2E='1'; .venv\Scripts\python.exe -m pytest -q tests/acceptance/test_apk_e2e.py
# 门（必须 exit 2）
.venv\Scripts\python.exe -m pwre hex LICENSE --base 0x08000000
.venv\Scripts\python.exe -m pwre proto LICENSE
```

## 7. 陷阱

- `re.cmd` 必须 CRLF；`.gitattributes` 的 `*.cmd text eol=crlf` 在某些检出工具里不生效，必须实测字节。
- `.venv`、`.pytest_cache` 不入 Git；每个技能在自己的目录建环境，不要从别的技能或旧仓库借 venv。
- `cli.py` 是共享文件：新增模块导出 `add_parser(subparsers)`，由 `cli.py` 懒加载，避免大改共享段。
- `engines.run()` 会 `.bat` 包装 + taskkill 杀树，`run_plain()` 不包装但同样杀树；不要绕过。
- `disasm.py` 的 rizin JSON 解析从后往前找候选 + 累计工作量上限，避免 O(n²)；类型特定校验只接受 list，不把嵌套 dict 交出去。
- `patch.py` 支持 x86/x64 PE detour 与 ARM64 ELF detour（B/BL ±128MB + ADRP+ADD 重定位）；`asm` 字段走可选 keystone。
- `unpack` 的 msiexec `/a` 会执行安装器自定义动作。
- 大文件：用户可控输入统一走 `fread.read_limited()`（stat + 分块读 + 2 GiB 上限，超限明确报错、绝不截断）；`diff`/`proto`/`blob`/`strings`/asar/PyInstaller 全字节读入但分块；`unpack` 的 PE cookie 探测只 `read_tail` 尾部 2 MiB。`patch`/`repack`/`firmware` 等需整份内存镜像的操作仍整读（代码注释说明豁免），`id` 仍只读头 4096；`detect.py` 的 JSON 探测上限 1 MiB，超过按 text 处理（安全权衡，避免用整读判定大文件类型）。
- 反编译缓存：键是 (文件 sha256, 地址)，命中在 `--json.note` 标 `cache:命中`；`--no-cache` 强制重算；缓存目录 `data_dir()/cache/<sha256>/`，每目录最多 256 条按 mtime 淘汰。
- 壳识别：节名 + 入口字节 + 高熵凑 ≥2 条独立信号才定性（签名只加权不单独定性），避免正常程序被误判。
- Ghidra 必须用 `engines` 里自带的 JDK，不依赖系统默认 `java`。
- frida 钉 `16.7.19`（frida-tools 13.7.1）：17 把 Java bridge 拆成 npm 包；server 在 `%LOCALAPPDATA%\dsh-re\tools\frida-server\<版本>\`。
- build-tools：`engines.buildtools_path()` 只认 `%LOCALAPPDATA%\dsh-re\engines\buildtools` 或 `ANDROID_HOME`/`ANDROID_SDK_ROOT`；`doctor --domain apk` 把它列为可选（只影响 `repack --sign`）。

## 8. 红线区（改动需谨慎）

- `cli.py`：所有子命令入口，改动要跑全量测试与 `re doctor`。
- `engines.py`：下载/安装/进程封装；改动要做断点续传与超时回归。
- `repack.py` / `patch.py`：高风险，已有测试；任务没点名不得改。
- `references/*.md`：文档跟随实现；改动要同步。
