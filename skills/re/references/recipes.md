# 场景配方

每条都是"从拿到文件到能下结论"的最短路径。命令里的地址换成你实际看到的。不知道该走哪条？先 `re id`，再按下面编号的场景对号。

## 1. 陌生固件（HEX / S-record / bin）

```powershell
re id firmware.hex          # 先确认是 Intel HEX 还是裸 BIN
re hex firmware.hex         # 段、范围、空洞、校验
re fw firmware.hex          # SP / Reset / 异常 / 中断表
re dis firmware.hex --at <Reset> -n 40
re funcs firmware.hex       # 按大小排，挑最大的几个看
re decompile firmware.hex --at <大函数地址>
re fwmap firmware.hex -o fwmap   # 一次出全量反汇编 + 函数地图 + 外设引用
```

判断依据：`re fw` 给出的 Reset 落在映像内且带 Thumb 位，说明是 Cortex-M；
`独立处理` 那一行列出的才是真正注册了的中断（其余多半是默认死循环）。
裸 BIN 必须给加载地址：`--base 0x08000000`；架构和向量种子会自动推，推不出才要 `--arch/--bits`。

## 2. 加壳的 PE

```powershell
re id app.exe               # "壳"那一行会给壳名：UPX / ASPack / VMProtect …
re unpack app.exe -o out    # UPX 直接脱，产出 out\<名字>.unpacked.exe
re id out\<脱壳后的文件>     # 节表恢复正常、入口回到 .text 就对了
re strings out\... -c 关键词   # 脱壳后中文串也能读（GBK）
```

`re id` 认不出具体壳时会说"疑似"并列出理由。不是 UPX 的壳（VMProtect/Themida/自定义）静态到这一步就停：
下一步是动态——把进程跑起来、从内存 dump（`re mem --pid`），再对 dump 出来的映像跑 `re id`。

## 3. 两个版本差在哪

```powershell
re diff old.exe new.exe
```

输出顺序：字节差异段 → 相同比例 → 节变化 → 导入新增/删除 → 导出增减 → 入口/时间戳。
先看"差异段"落在哪个节，再看导入增减，基本能判断是修 bug 还是加了功能。

## 4. 安装包

```powershell
re id setup.exe             # 可能是 MSI/CAB/PyInstaller，也可能是 NSIS/Inno 自解压
re unpack setup.exe -o out  # 支持的直接摊开
```

MSI 走管理安装（`msiexec /a`）；CAB 用 `expand`；7z/rar 需要 PATH 上有 `7z.exe`；
NSIS/Inno 不在 `re unpack` 支持内，装 7-Zip 用 `7z x`。

## 5. Electron / asar

```powershell
re id resources\app.asar
re unpack resources\app.asar -o app_unpacked   # 条目哈希会校验
re strings app_unpacked\main.js -k url
```

asar 里的 `.node` 是原生模块，回到第 2/3 条按 PE 处理。

## 6. APK

```powershell
re apk app.apk                  # 包名/版本/框架/壳/原生库/SDK 线索，一条命令
re unpack app.apk -o apk_raw    # 摊开 zip：dex、so、assets、resources.arsc
re strings apk_raw\classes.dex -e gbk -l 40
```

- Flutter 应用（`libflutter.so` + `libapp.so`）：逻辑在 Dart AOT 快照里，Java 层基本是壳；
  `re strings lib\arm64-v8a\libapp.so` 能看到 `package:xxx/...dart` 源码路径与类名。
- 有 `appComponentFactory` 自定义类 + 小 classes.dex + 高熵 assets：是加固壳，先确认壳类型再谈改包。
- 要看 Java 源码：`jadx`（`re doctor` 会显示装没装）指向 apk 或 dex 即可。

## 7. .NET

```powershell
re id app.exe               # 看导入里有没有 mscoree / 节名 .NET 特征
ilspycmd app.exe -o out     # 需要另装 ilspycmd
```

## 8. 协议字段

```powershell
re proto capture.bin --frame 16
```

恒定位连续的区间是协议头/固定参数，变化位才是载荷。再结合 `re dis` / `re decompile`
找到打包函数，就能把偏移和字段名对上。变长/带同步字的协议先自己切好再喂。

## 9. 运行时内存

```powershell
re mem --list --filter 目标进程
re mem --pid 1234 --modules
re mem --pid 1234 --addr 0x401000 --size 0x2000 -o dump.bin
re id dump.bin
```

dump 出来的段先 `re id` 认类型，再按前面几条走。`-o` 已存在要 `--force`。

## 10. 芯片里跑的是不是这一版（J-Link / SWD）

```powershell
re chip --info                          # CPUID、SP、Reset
re chip --compare firmware.hex          # 逐字节比对；"完全相同"才算同一版
re chip --dump chip.bin                 # 读回来当普通固件分析
re chip --flash firmware.hex --device PY32F030 --yes   # 擦+写+读回校验
```

`--compare` 报不同字节数并列出前几处差异地址——这是判断"这份 HEX 是不是芯片里那版"的唯一可靠办法。
烧写会擦整个 flash，务必先 `--compare` 确认目标。

## 11. 串口到底通不通（短接/接线/波特率）

```powershell
re serial --list                        # 端口名与驱动
re serial -p COM11 --loopback           # 发探针、校验回显：短接对不对一次说清
re serial -p COM11 --listen 3           # 听 3 秒，看芯片有没有主动吐数据
re serial -p COM11 --send "hex:01 03 00 00" --wait 1
```

回显一致 = TX/RX 短接正确、端口和波特率可用；`--listen` 收到 0 字节 = 芯片没在发（或不在这个口上）。

## 常用组合

- 认不出格式：`re id` → 看 magic 与"线索"里的字符串 → 再决定用哪条
- 想知道某个字符串谁在用：`re strings -c 关键词` 拿偏移 → `re dis --at` 附近 → `re xref --at`
- 想知道某地址在哪个函数：`re funcs` 找包含它的区间 → `re decompile --at` 该函数入口
- 静态看不出所以然：`re chip --compare` + `re serial --listen`，先确认硬件那一半

## 打一个跳板（改判定、改返回值）

```powershell
# 1) 先复制样本，别动原始文件
Copy-Item .\目标.exe .\目标.副本.exe

# 2) 写计划：在函数入口装 5 字节跳板，补丁代码 = mov eax,2; ret
#    plan.json 内容（file 用副本的绝对路径）：
#    {"file": "<副本的绝对路径>",
#     "ops": [{"kind": "detour", "at": "0x475224", "section": ".pwre",
#              "code": "b802000000c3", "note": "判定恒返回 2"}]}

# 3) 先演算，再落地
re patch --plan .\plan.json --dry-run
re patch --plan .\plan.json          # 必须看到「自检 通过」

# 4) 复核：入口变成 jmp，洞里是补丁代码 + 被搬走的原指令
re dis .\目标.副本.exe --at 0x475224 -n 3
re dis .\目标.副本.exe --at 0x61b000 -n 4
re pe  .\目标.副本.exe --json | Select-String '\.pwre'
```

判据：`re dis` 看到 `jmp section..pwre`、洞里有你的代码与 `E9` 回跳、`自检 通过`，才算打对。

## 改过的 APK 重打包 + 重签

```powershell
# 1) 准备要替换的文件，相对路径与包内一致：替换目录\lib\arm64-v8a\libapp.so

re repack in.apk -o out.apk -r .\替换目录 --sign --gen-key .\my.jks --ks-pass pass:123456 --key-alias re

# 2) 必须看到「签名 v2,v3  校验=通过」
re apk out.apk            # 复核包结构
adb install -r -t out.apk # 上机
```

顺序不能反：先替换再签名；签完再替换等于没签。改过 `lib/*.so` 的包，v1/v2/v3 摘要全变，必须重签。

## 动手前先判：结果由谁计算

```powershell
re gate 目标.apk                                # 分诊：可改性障碍、客户端落点、闸门线索
re gate 目标.apk --probe https://example.com/api/health   # probe 只作线索，不参与定性
```

- `re gate` 不再给出"可改 / 服务端权威"的单一判决。先看受保护结果的渲染 / 放行点，再追输入来源，
  最后用最小改动做行为验证；判定程序和反例见 `references/gate.md`。
- 加壳 / 完整性校验是**改包前置障碍**，不是"结果在服务端"；有支付接口不等于权限由服务端判；
  加密响应只说明响应不可读，不说明本地没有判定。
- 客户端的会员 getter、付费墙字段、页面置空，只改变部分层；必须核对状态、到期、每内容字段、
  渲染分支与数据来源，逐层验证。
- 客户端的接口拒绝访问时，先确认是否确有**同一内容的另一条数据源**（网页接口、旧协议、镜像、公开 API）；
  有则按换源流程验证完整播放链路，不要把独立播放器说成"官方 App 已破解"。



## 12. LabVIEW 打包的工业软件（LLB / VI / 资源里的 30 MB）

症状：exe 只有几 MB 的代码段，`.rsrc` 却几十 MB，熵接近 8；`re strings` 几乎没东西。

```bash
re res big.exe                      # 看资源占比，最大的那个 RCDATA 就是负载
re res big.exe --extract RCDATA --name 2 --out app.llb
re lv app.llb --extract vi_tree     # 解出 2000+ 个 VI/ctl
re lv vi_tree/Main.vi               # 单 VI 块表 + VICD 代码大小
re lv vi_tree/Main.vi --code --out main.bin
re dis main.bin --base 0 --arch x86 --bits 32 -n 40
```

判断"负载在资源里"的硬信号：`re res` 里最大一项 ≥ 文件一半，且 `head` 以 `RSRC\r\n` 开头。
VI 里的字符串（注册、提示、SQL、路径）用 `re strings vi_tree/` 批量捞，比反汇编快得多。

## 13. 给 PE 注入一个"先跑"的 DLL

```bash
re inject app.exe --dll Gate.dll --func GateEntry --dry-run   # 先算
re inject app.exe --dll Gate.dll --func GateEntry --smoke 3   # 真打 + 真跑
re pe app.exe                                                  # 复核导入与入口
```

自检会拦住三类事故：落盘字节不够（"不是有效的 Win32 应用程序"）、
IAT 用了 RVA（启动即 0xC0000005）、导入链断裂。
DLL 的 `DllMain` 会被加载器调用，入口桩还会再调一次导出函数——把门禁逻辑放在导出函数里，
DllMain 只做最小初始化，避免 loader lock 里做重活。

## 14. 点了 X 但进程不退 / 任务栏留个点不动的图标

先分清"进程还在"还是"进程没了但窗口幽灵还在"：

```bash
re win --all --title RealTest        # 有没有隐藏窗、有没有 hung
re win --state --pid <pid>           # responding / threads / windows_hung
re win --watch 5 --pid <pid>         # 看它是什么时候开始不响应的
```

三种常见成因与判据：

* **窗口被隐藏**（不是销毁）：`--all` 能看到 `visible:false` 的同一个 hwnd；进程还在，
  任务栏按钮点了没反应。
* **模态 VI 卡住**（LabVIEW 特有）：关掉它弹出的面板会让持有它的 VI 永远等下去；
  正确做法是 **隐藏面板** 而不是 `WM_CLOSE`，或干脆不让它出现。
* **DWM 幽灵窗**：`class=Ghost`、`pid` 是 dwm.exe；进程已死/已挂，窗口由 DWM 代管。

排查时要记住：**任何同步窗口 API 都会在目标挂死时把你自己一起卡死**。
用非阻塞调用（`IsWindow/IsWindowVisible/IsHungAppWindow/ShowWindowAsync`），
或者干脆交给 desk 的 `state/watch`。

## 15. 字符串是谁在用（string-xref）

```powershell
re strings app.exe -c "License"          # 拿文件内偏移，换算出 VA
re xref app.exe --at <VA>                # 谁引用；0 命中≠没有引用
```
Go/C++/ObjC 的字面量常在代码里拼接，`re strings` 未必捞到完整串，转 #19。

## 16. 这个调用点传了什么参数（callargs）

```powershell
re funcs app.exe --deep | Select-String 目标
re decompile app.exe --at <函数入口>      # C 签名与实参就在伪代码里
re dis app.exe --at <call 地址> -n 12     # 调用点寄存器/栈传参
```

## 17. 在反编译结果里搜（search-ins）

```powershell
re decompile-all app.exe -o all.c         # 一次导入拿全部函数（现成缓存）
Select-String all.c -Pattern 'strcmp|license|check'
re xref app.exe --at <命中函数入口>
```
反复看同一文件多个函数 → 一律 `re decompile-all -o all.c` 一次再 grep；单函数 `re decompile` 才按
(sha256, 地址/符号, 装载基址) 缓存，换 base 不会复用旧结果。

## 18. 批量分析并留痕（批量 + --case）

```powershell
re case init sample.exe --dir .dsh-work/cases
foreach ($f in Get-ChildItem *.exe) {
  re --case .dsh-work/cases/<case> id $f
  re --case .dsh-work/cases/<case> strings $f -k url
}
re case report --dir .dsh-work/cases/<case>   # 「未闭环」栏列出非「确认」项
```
判定后必须用 `re dis`/`re decompile`/`re chip --compare` 复核才升为「确认」；静态判定与推断留在「未闭环」。

## 19. Go/C++/ObjC 的字符串覆盖边界

```powershell
re strings app.exe -l 200                     # 默认 ASCII/UTF-16/GBK，拼接串可能不出现
re decompile-all app.exe -o all.c              # 交给 Ghidra，常量在 C 里更全
Select-String all.c -Pattern 'http|key|token'
```

## 20. Flutter / Dart AOT 快照里的逻辑

```powershell
re apk app.apk                                # 框架、壳、原生库
re unpack app.apk -o apk_raw
re id apk_raw\lib\arm64-v8a\libapp.so
re elf apk_raw\lib\arm64-v8a\libapp.so        # 先看 PT_LOAD 的 vaddr/offset
re strings apk_raw\lib\arm64-v8a\libapp.so -c 'package:' -l 50
```

- AOT 反解用 `re setup --blutter` 获取并初始化 blutter，再 `re aot <apk|lib目录> -o <目录>`；产物是
  `asm/`、`objs.txt`、`pp.txt`、`blutter_frida.js`。blutter 仅支持 Android arm64；Windows 首次按 Dart 版本构建
  需要 CMake/Ninja/MSVC 和网络，`re aot` 会自动捕获 `vcvars64.bat` 环境，构建慢时调大 `--timeout`。
  blutter 不在仓库里（二进制/包/临时 Dart SDK 都在工具目录或 `RE_BLUTTER_DIR`），用内置 `re strings` / `re dis`
  做交叉验证；不要把“未安装/未构建”留成结论，按 setup 错误修环境后再跑。
- Dart AOT 的业务逻辑在 `libapp.so`，Java/Kotlin 多数只做壳、权限和桥接；先用字符串里的
  `package:...` 路径、类名和用户提示反查函数，再用 AOT 反解器或 `re dis` 看分支。
- 从用户可见的提示 / 按钮 / 弹窗反查放行分支，不要从自己猜的 getter 往里推。
- `async` 函数不要在入口硬写“返回常量”：先找 `InitAsync` 之后的真实分支 / 提前返回路径，
  只改判定或返回值；改完必须实际触发一次异步流程。
- AOT 的 true / false / 空列表 / 空组件是运行时对象。优先复用函数已有的返回桩或空值路径；
  新建返回桩前用 `re dis` 验证寄存器和栈，未知常量不要猜。
- AOT 分析器常报文件偏移；`re dis`/`re xref`/`re decompile`/`re funcs` 同时报地址与 `file_offset`，
  `re decompile-all` 的偏移在 `all.c.offsets.tsv`。补丁计划二选一但要写清口径，不要把偏移直接写进 VA。
- 验证以用户实际入口为准（打开目标内容、触发目标动作、重启后再试），不能只看某个页面截图。
- 在 x86_64 镜像上运行 arm64 应用时，Frida 可能看不到 arm64 原生库；先确认设备 ABI，native/AOT
  插桩优先 arm64 环境（见 `commands.md` 的 `re dyn` ABI 说明），不要据一次失败判定不可 hook。

## 21. 外壳、加载器与加密载荷

- 先认结构：自定义 `Application` / `appComponentFactory`、很小的 `classes.dex`、高熵 assets、
  加密或压缩的 payload、native 加载器，往往说明真实代码不在可见的 dex 里。
- 静态解不开时先看加载器的解密/校验链，必要时用运行时 dump 解密后的映像；先保存原始样本与哈希。
- 完整性 / 签名校验：查找校验结果与消费点（比较、条件跳转、失败分支），先确认它比较的是
  摘要、签名、证书还是包内字段，再决定只改比较结果还是先过壳。
- 把“过完整性/启动”和“改业务逻辑”分开验证：先让重签包能冷启动，再验证目标行为。
- 壳存在只说明改客户端有前置障碍，不说明权益由服务端计算；不要拿壳给判定结论。

## 22. 共享助手：先查调用点，再决定改哪里

```powershell
re xref 目标.副本 --at <通用函数入口>
re decompile 目标.副本 --at <调用方业务函数>
```

- `isConfigured`、字符串非空、配置读取、路径拼接、通用返回包装等函数可能被登录、启动自检、
  广告、线路检测等无关功能共用；把它当业务开关改，往往会破坏无关路径。
- 优先改**业务判定 / 渲染分支**；只有确认调用方也属于目标功能时才改共享助手。
- 改动共享助手后至少回归：启动、网络/配置检查、登录、目标功能四条路径。没有跑过就写“未验证”。

## 23. 多层判定与数据来源

- 同一个“能不能用”可能由多层独立决定：状态/身份、到期时间、每类内容字段、每条内容字段、
  UI 渲染分支、服务端响应字段。先逐层列清单，再找用户看到的结果对应哪一层。
- 先复现用户原话的入口和提示，再追对应的判定；不要用“界面显示会员”替代“内容已放行”。
- 对同一内容至少准备一个应放行、一个应拒绝的对照，比较响应字段与运行时行为；
  只测一个样本不能宣布全部。
- 如果服务端对受限内容不返回播放地址/密钥，客户端强制本地标志只会得到空结果，不能算解锁；
  把这一层查清并如实写明边界。

## 24. 地址口径与补丁落点

| 来源 | 口径 |
|---|---|
| `re dis` / `re xref` / `re decompile` | PE/ELF 是虚拟地址（VA）；裸 BIN 是 `--base + 文件偏移` |
| `re dis` 输出 | 同时给地址与 `file_offset`（映射不到为 `-`） |
| `re strings` / `re emu --at` | 文件内偏移 |
| `re patch --plan` | `offset` 文件偏移；`va` 虚拟地址；同时给出时按 offset |

- ELF 的 VA 与文件偏移可能相差一个段偏移；先 `re elf` 看 `PT_LOAD`，不要直接把 VA 当 offset。
- 第三方 AOT 分析器、静态扫描器和反汇编器可能各自报 VA、RVA 或文件偏移；写补丁前用
  `re dis` 的对应行复核一次。
- 映射不到（HEX/SREC 文本、没有对应文件字节的节、未给 `--base` 的裸输入等）就写“映射不到”，
  不要用地址减法猜文件偏移。

## 25. 重签、完整性校验与冷启动

```powershell
re repack in.apk -o out.apk -r .\替换目录 --sign --gen-key .\my.jks --ks-pass pass:123456 --key-alias re
re apk out.apk
```

- 替换 `lib/*.so` 或 `classes*.dex` 后，v1/v2/v3 摘要都变了；必须重签，且必须看到
  `签名 v2,v3 校验=通过`。
- 冷启动失败先查签名/摘要/证书校验的**比较点与消费方**，不要先怀疑业务补丁写错；
  校验可能是壳加载器、Java 层和 native 层的任一层的独立闸门。
- 完整性校验和业务权限是两件事：先让重签包能启动，再验证目标功能是否改变。
- 保留原始包、最终包、替换文件、签名证书指纹与每次安装/启动结果；签完再替换等于没签。

## 26. 验证矩阵

把共享同一判定的入口、内容类型和环境列成矩阵，逐项标记“已验证 / 未验证 / 失败”：

| 维度 | 至少覆盖 |
|---|---|
| 入口 | 用户实际使用的入口；同类列表/详情/播放/下载入口 |
| 内容 | 应放行与应拒绝各一个；不同内容类型（免费/受限/不同权限） |
| 时机 | 首次安装、重启、重装/升级、重新登录 |
| 包状态 | 原包、重签包、替换不同文件的版本 |
| 环境 | 真机优先；无真机时模拟器并写明 ABI/API 与环境限制 |

只测一个页面或一个特例，结论最多写“该样例已验证”；矩阵中没跑过的格子不能写成通过。

## 27. 取证与交付

```powershell
re case init 样本 --dir .dsh-work/cases
re --case .dsh-work/cases\<case> id 样本
re --case .dsh-work/cases\<case> dis 样本 --at <地址>
re case report --dir .dsh-work/cases\<case>
```

- 记录：样本哈希、修改前/后哈希、命令与时间、地址/文件偏移/文件条目、设备与系统版本、
  关键响应字段、截图/日志路径、实际使用的入口。
- 把“确认”（有复现/调用点/响应证据）、“推断”（静态线索）和“未验证”分开；报告中的结论
  必须能回到其中一项。
- 取证材料留在本地证据目录，不把单个样本的标识符、结论或凭据写进规范文档。
- 交付写明：已验证什么、没验证什么、还缺什么、复现命令；失败和未闭环项不要用“后续”掩盖。

## 28. 平行数据源 / 旧协议

当主接口拒绝或下发受限字段时，先别下“客户端无解”的结论；检查同一内容是否另有出口：

- 网页版 / 镜像站 / 旧版客户端 / 公开 API / 独立播放器，是否能在没有当前受限账号的情况下
  取到**同一条内容**；
- 是否拿到完整链路：列表 ↔ 详情 ↔ 播放地址 ↔ 密钥/分片/鉴权头，而不是只有元数据或一个 URL；
- 该来源的鉴权、CDN 头、密钥和过期时间是什么；PC 侧取到不等于目标 App 里能播；
- 来源是否稳定发布（官方域名清单/镜像机制），还是一次性域名；
- 最后在目标设备/目标 App 里实际播放并验证进度；如果实际交付的是独立播放器，明确说明
  它不是“官方 App 已破解”，不要混淆范围。

没有完整链路或无法在目标内验证时，只能记录“发现另一条数据源，未达到可用”；不要拿
元数据或单个 m3u8 地址冒充播放验证。

## 29. 字符串噪音与收敛

- 先缩小范围：`strings` 用 `-c` / `-k` / `-e` / `-l` 过滤，优先看符号、资源、rodata、
  用户可见提示和调用点；不要把海量字符串全读进上下文。
- 单个字符串只是线索：用 `re xref` / `re decompile` 找到真的消费它的分支，
  或用编译期/运行时行为确认；不要凭“包里出现了这个词”定性。
- 代码注释、库自带字符串、权限声明和错误文案都可能误导；结论必须落到调用点或响应。
