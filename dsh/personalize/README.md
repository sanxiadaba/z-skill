# zskill-personalize

通用的凭据池自动切换插件（bundle 名 `@local/zskill-personalize`）。当某个 provider 请求因配额/凭据失败时，在源密钥池内轮换活动指针并同轮重试；池耗尽后切换到配置的后备路由。所有 provider、模型、凭据引用都来自配置，本库不含任何具体账号或模型。

## 配置

插件在 `apply()` 时读取以下环境变量：

| 变量 | 含义 |
|---|---|
| `ZSKILL_FAILOVER_PROVIDER` | 要监听的 provider 名称（未设置则插件空转） |
| `ZSKILL_FAILOVER_ACTIVE_REF` | 活动指针的凭据引用名 |
| `ZSKILL_FAILOVER_SOURCE_KEYS` | 源密钥引用名，逗号分隔、按轮换顺序 |
| `ZSKILL_FAILOVER_TRIGGER_CODES` | 可选，覆盖默认触发码（quota/auth/…） |
| `ZSKILL_FAILOVER_FALLBACK` | JSON：`{"provider":"…","model":"…","reasoningEffort":"high"}` |

示例：

```sh
export ZSKILL_FAILOVER_PROVIDER=my-provider
export ZSKILL_FAILOVER_ACTIVE_REF=ACTIVE_KEY
export ZSKILL_FAILOVER_SOURCE_KEYS=SOURCE_KEY_A,SOURCE_KEY_B,SOURCE_KEY_C
export ZSKILL_FAILOVER_FALLBACK='{"provider":"my-provider","model":"backup-model","reasoningEffort":"high"}'
```

凭据引用名写入 `~/.dsh/.credentials.yaml`（仓库内 `credentials.example.yaml` 只是名字模板，无密钥值）。

## 机制

- 触发：配额/凭据类错误码或 HTTP 402。
- 轮换：写活动指针到下一个未试用源密钥，同轮重试；缺指针从第一个源开始。
- 兜底：全部源耗尽后选后备路由，待当前轮空闲后排队空重试消息，下一轮在后备路由继续。
- 每个 agent 独立记账，新轮重置；日志不记录密钥值。

## 验证

`node --test test/failover.test.mjs`（10 项机制测试，使用通用夹具）。

## 许可

MIT — 见 `LICENSE`。
