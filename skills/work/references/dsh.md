# DSH 操作与诊断

只读优先。DSH 是运行环境，不是可随手改的“配置文件夹”；能读不等于有写授权。需要写配置/安装/迁移时走 §4 的门和本文件的原生路径。

## 事实来源与版本
- 路径只从当场环境取：`DSH_INSTALL_DIR`（安装包）、`DSH_PROFILE` / `DSH_PROFILE_DIR`（当前 profile）、`DSH_HOME`（用户 DSH 目录）、`DSH_WEB_URL`（当前 Web 地址）。不把用户名、端口、机器名或旧基线写进规则；`~/.dsh` 只是 Windows 默认位置。
- 版本、profile、入口和 loaded 构建以当场 `cordis_inspect`（Host `Runtime.getVersion`、`Config.listConfigs`）、`--dump-config`、日志和外部 doctor 为准，不靠记忆或旧报告。2026-12-19 续做实测运行版本为 `0.3.0-rc.4`；本仓 `engines.dsh` 允许该版本，未来版本未测不声称兼容。
- 运行 CLI 用 `DSH_NODE_EXECUTABLE`（设置 `ELECTRON_RUN_AS_NODE=1`）加 `DSH_INSTALL_DIR\lib\bin.js`；PATH 上的 `dsh` shim 可能损坏。Desktop 不能由 CLI 当作普通 profile 启动；隔离验证用临时 `DSH_HOME` + `--profile web|headless`，不碰正在用的 desktop 会话。
- 新进程、新会话、插件重载是三件事：新会话不证明重载，新进程不证明当前会话；分别记证据（session id / build sha / pid / processStartedAt / 日志）。profile 被重建、清空或替换后，旧 loaded 证据立即失效，必须重新观察。

## 插件与 bundle 行
- 本仓 `dsh/work-always-on` 是一个 bundle 两行：`work-always-on`（`index.js`，`skills` + `systemPrompt` 注入并 adopt 现有主 agent）和 `zskill-gate`（`gate.js`，只 `inject=['tools']` 的写门）。同包 patch `cordis.patch.yml` 的 `insert` 列表；work 不持有写门，模块分离，但整个 bundle/engine/tools 失效时二者都会缺席。
- profile 依赖通过 `plugin_manager install_bundle` 或 `link:` 指向当前工作树。loaded 源码以 gate/work 日志 `build.entry`、`sourceSha256`、`dsh`、`pid`、`processStartedAt` 为准；只看文件或旧日志不等于 loaded。
- `--dump-config` 只证明组合后的配置行存在，不证明模块导入/激活成功。隔离 web/headless 启进程并读 `gate-applied`/`injected`（或 `error`）日志，才是加载证据；没有新日志就说未验证。
- 坏模块的 HMR 行为不能靠文档推断；按 G10/H5 隔离实测记录。失败时停写、保留日志/备份，用 known-good 备份恢复并触发 recomposition；需要新进程/重启 Desktop 时如实标 blocked，不自行杀会话，不自称“旧插件仍在”。

## 写路径与边界
- 用户可见/持久化改动只用原生 Settings、`plugin_manager` 和 DSH 支持的服务；审批语义由 DSH 执行，不包装、不绕过。`plugin_manager` 返回的 `application`/`nextStep`/`restart` 非 applied 或带 nextStep 就停在该步，不手写 profile 填补。
- 不手写 profile 的 `package.json`/`cordis.patch.yml`；不在 profile 跑 pnpm；不改 DSH 安装包。`configEditor` 没有 undo，也不能删 profile 的 override/bundle 行；本轮不做 `config.set` 或大配置写入工具。写权限和分析权限分开。
- 有效值 = bundle 基线 + profile 覆盖层。profile 里已有的 override（如 UI、模型/上下文）是用户层：不删、不静默改，不宣称仓库是唯一来源；先备份并记录有效值/来源/差异，再在授权下用原生路径改。profile 若已丢失/被清空，旧有效值/旧 pins/旧哈希已不可验证，只能按当前实际重建并记录缺失，不能沿用旧证据。
- 改任何交付物/配置/安装前，先备份现状（文件、哈希、link 目标、有效配置），再门/隔离验证/受控生效；回滚用备份和原生服务，不用 junction 或手改 profile。
- `.dsh` 与 `.dsh/gate.json` 是可选过程记录：缺失/已清理表示无活动任务，不是错误；不要先 glob/read 不存在的 `.dsh` 或 gate。active-gate-only：无 active 门（缺失或 draft/done/inactive）不拦普通工具；需要门流程的任务仍先建门。有 active 门时按门校验；坏 binding、活动但无效或不可读/未知状态 gate 仍 fail closed，不会因 cwd/`workdir` 跳过校验；无门 shell 可写任意路径是用户确认取舍。门内细节见 `dsh/work-always-on/README.md`。

## 读与诊断
- 只读可用：`cordis_inspect`（provider/method/schema；`Config.listConfigs` 是 schema/目录，不等于有效值）、`plugin_manager list_*`、`--dump-config`、profile 文件、日志、仓库静态 `scripts/doctor.ps1`、外部 live `scripts/dsh-doctor.ps1`（runtime/profile/gate 哈希/存活 build-pid/注入哈希/当前 session 选择；缺项返回 FAIL）。`configEditor.configuration()` 可读有效值与来源；密钥只记引用名/存在，不返回值。
- 外部 doctor 不依赖插件内存状态；查 DSH 版本、profile 依赖真实路径、bundle 行、最新/旧 build、pid、新会话注入、gate/plan 哈希。无法确认 loaded 时返回“未验证/失败”，不返回通过。插件内状态不能替代外部检查。
- 读不到/无法验证就写“无法验证”及原因；不把静态 YAML、旧日志、会话自述、agent 自评当 loaded/新会话/新进程证据。

## 重载与故障
- 改 bundle patch 或源码后，用 `plugin_manager` 触发 recomposition（`set_plugin`/`set_bundle` 的 enabled 变更）或按 DSH 支持的安装/重启路径；记录 `application`、build 哈希、pid、新会话表现。HMR 不是必然成功。
- 失败时停写、保留日志/备份，按 known-good 覆盖并触发 recomposition；需要新进程/重启 Desktop 时如实标 blocked，交给用户重启，不自行杀会话。
- 门与注入均可能因插件被禁/卸载/启动失败而缺席；work 不能拿 gate 激活当自证，gate 也不能拿日志当安全边界。独立审、doctor、新会话/新进程验证和完工审共同兜底。

## 中文与编码
- Windows PowerShell 5.1 的 `Get-Content` 默认按 ANSI 解码；读 UTF-8 中文文件必须显式 `Get-Content -LiteralPath <file> -Encoding UTF8`（或 `[IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)`）。
- 跨进程/管道输出（`node`、`ssh`、`git`、外部程序）另设 `$OutputEncoding = [Text.UTF8Encoding]::new($false)` 与 `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`；PowerShell 7 默认 UTF-8，但显式设置更稳。
- SSH 远程读 UTF-8 中文：远端 `chcp 65001`，或用 `-EncodedCommand`（UTF-16LE base64 传入 PowerShell 脚本），或让远端脚本显式 `-Encoding UTF8`；输出经本地 UTF-8 控制台显示。
- 发现乱码（如“浣滅敤”）立即按 UTF-8 重读源文件/重跑命令，确认真实内容后再引用；不得把乱码当内容、文件名、证据或交付。
