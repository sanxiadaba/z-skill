# re

一条命令看清一个**已经编译/打包好的东西**：固件、PE/ELF、安装包、APK、两版差异；
需要动手时再连真硬件（J-Link/SWD、串口）。
DSH skill + 命令行，不依赖 GUI 或 MCP。

## 30 秒上手

需要 Python 3.11+。本技能位于 z-skill 仓库的 `skills/re` 目录；`.venv` 只建在本目录，
不与仓库里其他技能共享。

```powershell
git clone https://github.com/sanxiadaba/z-skill.git
cd z-skill\skills\re
.\re.cmd doctor                          # 首次运行自建 .venv 并装依赖
.\re.cmd setup --rizin                   # 反汇编引擎，必需
```

也可以手动建环境（跑测试时需要 `test` extra）：

```powershell
python -m venv .venv
.\.venv\Scripts\pip install -e ".[test]"  # pip 包名是 pwre，命令是 re
```

然后第一条命令永远是它：

```powershell
.\re.cmd id 你的文件
```

Linux / macOS 把 `.venv\Scripts` 换成 `.venv/bin`，`.\\re.cmd` 换成 `./re.sh`；
先在本目录执行 `python3 -m venv .venv` 和 `.venv/bin/pip install -e .`。

## 调用方式

`pip install -e .` 只把 `re` 装进虚拟环境。两种用法：

- 不激活环境：`.\re.cmd id x.exe`（Windows）、`./re.sh id x`（Linux/macOS）
- 激活环境后：`.\.venv\Scripts\Activate.ps1`，然后直接 `re id x.exe`

## 常用命令

```powershell
.\re.cmd id      xxx.exe          # 是什么、什么架构、什么壳、产品名/版本
.\re.cmd strings xxx.exe -c 关键词   # 找 URL / 路径 / 密钥（ASCII/UTF-16/GBK）
.\re.cmd fw      firmware.hex     # 向量表、入口、中断、向量目标
.\re.cmd dis     firmware.hex --at 0x08000114 -n 20
.\re.cmd unpack  app.exe -o out   # 剥包；UPX 壳直接脱
.\re.cmd apk     app.apk          # 包名、框架、加固、原生库、SDK 线索
.\re.cmd setup --blutter          # Flutter/Dart AOT 分析器（首次 aot 还会按 Dart 版本构建）
.\re.cmd aot     app.apk -o app_aot   # Android arm64 Flutter AOT：asm/、objs.txt、pp.txt
.\re.cmd chip    --compare firmware.hex   # 芯片里是不是这一版
.\re.cmd serial  -p COM11 --loopback      # 串口短接/接线自检
```

完整命令与参数见 [`SKILL.md`](SKILL.md) 和 [`references/commands.md`](references/commands.md)，
场景配方见 [`references/recipes.md`](references/recipes.md)。所有命令都支持 `--json`。

## 三条规矩

- **不降级**：`dis` 没有 rizin 就直接失败并给安装命令，不拿玩具凑数。
- **不猜**：认不出架构、找不到向量表、文本文件当二进制，都明确报错，不返回半成品。
- **不特例**：不认识项目名、不认识芯片型号，一切从文件内容推。

## 引擎与数据

`setup --rizin` 约 110 MB，`setup --ghidra` 约 570 MB（另外按需下 JDK，约 200 MB）；`setup --blutter`
克隆 blutter 并准备 ICU/Capstone，首次 `re aot` 还会按目标 Dart 版本构建 Dart VM（需要 CMake/Ninja/MSVC 和网络）。
下载支持断点续传与重试；网络慢/需要系统代理时先读 `skills/work/references/network.md`，
可用 `node <work>/scripts/net.mjs run -- .\re.cmd setup --rizin` 自动探测环境变量/系统代理并注入子进程
（只支持 HTTP(S) 代理，SOCKS 会明确拒绝；凭据不进 argv/日志）。可选工具（`upx`/`apktool`/`jadx`）放进
`%LOCALAPPDATA%\dsh-re\tools`，`re doctor` 会显示有没有；blutter 也在 `tools`，或用 `RE_BLUTTER_DIR` 指定已有 checkout。

都装在 `%LOCALAPPDATA%\dsh-re`（`DSH_RE_DATA` 可改），不进仓库、不进 PATH，卸载删掉这个目录即可。

## 装成 DSH skill

本技能由 z-skill 仓库根目录的安装脚本统一安装。手动装时，junction 要指向仓库的
`skills\re` 子目录，而不是仓库根：

```powershell
New-Item -ItemType Junction -Path "$env:USERPROFILE\.dsh\skills\re" -Target "<z-skill 仓库路径>\skills\re"
```

## 排错

- 卡住先跑 `.\re.cmd doctor`，它会列出缺的引擎/可选工具，JDK 版本不够也会说。
- `decompile` 第一次慢是正常的（Ghidra 要导入并分析）。
- 加壳/加密文件被 `funcs`/`dis` 拒绝是预期行为：`re id` 会说是哪种壳，UPX 用 `re unpack` 脱，其它从内存 dump。
- `re: 还没建虚拟环境` / `依赖没装好`：按提示在本技能目录（`skills\re`）执行 `python -m venv .venv` 和 `.venv\Scripts\pip install -e .`。

## 相关项目

- [flash-algos](https://github.com/sanxiadaba/flash-algos)：1056 个 CMSIS-Pack 烧录算法（`.FLM`），
  用 `re elf` / `re funcs` 可以直接看里面的 `Init` / `ProgramPage`。

## 许可

MIT。

### 第三方工具：blutter

`re setup --blutter` 按需 clone https://github.com/worawit/blutter（固定 commit），
blutter 不在本仓库中分发（not redistributed）。blutter 采用 MIT 许可：

MIT License

Copyright (c) 2023 Worawit Wangwarunyoo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

blutter 的 setup/下载脚本会从各自上游项目获取 ICU、Capstone 和 Dart SDK 产物；
这些下载内容仍适用其各自许可，本仓库不捆绑它们。
