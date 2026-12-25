# 模块依赖关系

> 本文基于对当前源码的静态 import 图解析（相对导入，含 `.js` → `.ts` ESM 映射与 `@/` 别名；不含测试文件），所有边与环均可复现。统计口径见 [`overview.md`](overview.md) 第 7 节。

## 1. 总体统计

| 工作区 | 非测试文件数 | 内部相对导入边 | 文件级 SCC（>1） |
|---|---:|---:|---:|
| `server/src` | 278 | 961 | 4 |
| `client/src` | 162 | 678 | 0 |
| `desktop/src` | 26 | 63 | 0 |
| `cli/src` | 9 | 14 | 0 |

全仓相对导入完整性检查：1239 条中 1237 条在源码树解析成功；2 条未解析为 `desktop/src/main.ts:4 → ./server.mjs` 与 `desktop/src/stats.ts:1 → ./server.mjs`，由 `desktop/scripts/bundle-server.mjs:12-28` 的 esbuild 产物 `desktop/build/server.mjs` 提供。

## 2. 服务端层间依赖矩阵（961 条边）

行 = 导入方，列 = 被导入方；仅列非零项。

| 源层 → 目标层 | 边数 | 示例 |
|---|---:|---|
| `app.ts` → `routes` / `middleware` / `lib` | 29 / 6 / 2 | `server/src/app.ts:373` → `routes/proxy.ts` |
| `index.ts` → `services` / `lib` / `app.ts` / `db` / `env.ts` | 13 / 10 / 1 / 1 / 1 | `server/src/index.ts:2-25` |
| `routes` → `lib` / `services` / `db` / `routes` / `providers` / `docs` | 124 / 113 / 25 / 13 / 7 / 3 | 见第 3 节 |
| `services` → `services` / `lib` / `db` / `providers` / `routes` | 140 / 91 / 57 / 16 / 1 | `server/src/services/url-tokens.ts:3` → `routes/proxy.ts` |
| `lib` → `lib` / `db` / `services` / `providers` / `routes` | 60 / 19 / 14 / 3 / 1 | `server/src/lib/inbound-chat.ts:54` → `routes/proxy.ts` |
| `providers` → `lib` / `providers` / `services` | 15 / 11 / 4 | `server/src/providers/base.ts:10` → `services/provider-quota.ts` |
| `db` → `db` / `lib` / `env.ts` | 156 / 3 / 1 | `server/src/db/index.ts:21` |
| `middleware` → `lib` / `services` | 1 / 1 | `server/src/middleware/requireAuth.ts:2` → `services/auth.ts` |
| `scripts` → `services` / `db` / `lib` / `providers` | 4 / 3 / 2 / 2 | `server/src/scripts/` |

## 3. 路由层横向依赖（13 条 `routes → routes`）

| 源 | 目标 |
|---|---|
| `routes/anthropic.ts` | `routes/proxy.ts` |
| `routes/gemini.ts` | `routes/proxy.ts` |
| `routes/mcp.ts` | `routes/proxy.ts` |
| `routes/moderation.ts` | `routes/proxy.ts` |
| `routes/ollama.ts` | `routes/proxy.ts` |
| `routes/responses.ts` | `routes/proxy.ts` |
| `routes/status.ts` | `routes/proxy.ts` |
| `routes/url-tokens.ts` | `routes/proxy.ts` |
| `routes/url-tokens.ts` | `routes/ollama.ts` |
| `routes/url-tokens.ts` | `routes/responses.ts` |
| `routes/settings.ts` | `routes/mcp.ts` |
| `routes/settings.ts` | `routes/ollama.ts` |
| `routes/settings.ts` | `routes/update.ts` |

`routes/proxy.ts` 被 8 条横向边指向，是事实上的公共工具/路由依赖中心；`server/src/routes/proxy.ts:67` 的注释明确记录了为避免循环而做的重导出安排。

## 4. 反向分层依赖（18 条）

| 类型 | 数量 | 具体边 |
|---|---:|---|
| `lib → routes` | 1 | `server/src/lib/inbound-chat.ts` → `server/src/routes/proxy.ts` |
| `services → routes` | 1 | `server/src/services/url-tokens.ts` → `server/src/routes/proxy.ts` |
| `lib → services` | 14 | `lib/fallback-loop.ts` → `services/{router,ratelimit,health,key-budget,model-retirement,custom-endpoint,cloudflare-daily-quota}`；`lib/client-context.ts` → `services/scoring.ts`；`lib/reauth.ts` → `services/auth.ts`；`lib/request-log.ts` → `services/{budget-alerts,request-retention}.ts`；`lib/vision-gate.ts` → `services/router.ts`；`lib/inbound-chat.ts` → `services/{model-groups,router}.ts` |
| `providers → services` | 4 | `providers/{base,modelscope,openai-compat,zhipu}.ts` → `services/provider-quota.ts`（`server/src/providers/base.ts:10` 为 `import type`） |
| `db → lib` | 3 | `db/index.ts` 与 `db/migrations/20260101_000000_legacy_baseline.ts` → `lib/crypto.ts`；`db/index.ts` → `lib/file-permissions.ts` |

## 5. 文件级强连通分量（SCC > 1，共 4 组）

### 5.1 运行时循环（2 组）

1. **`lib/log-redaction.ts` ↔ `lib/server-logs.ts`**
   - `server/src/lib/log-redaction.ts:21` 导入 `recordConsoleLine`，`:22` 导入类型 `ServerLogLevel`；
   - `server/src/lib/server-logs.ts:38` 导入 `redactSecrets`。
   - 两侧均为值导入，构成运行时环；`server/src/lib/server-logs.ts:31` 与 `server/src/lib/log-redaction.ts:16` 注释说明了 console tap 的耦合设计。

2. **`services` 6 模块环**
   - `builtin-model-discovery.ts` → `catalog-sync.ts`、`model-state.ts`
   - `catalog-sync.ts` → `embeddings.ts`、`media.ts`、`model-state.ts`
   - `model-state.ts` → `catalog-sync.ts`
   - `embeddings.ts` → `health.ts`
   - `media.ts` → `health.ts`
   - `health.ts` → `builtin-model-discovery.ts`

### 5.2 类型级循环 / 无运行时风险（2 组，但文件级图存在）

3. **`providers/base.ts` ↔ `services/provider-quota.ts`**
   - `server/src/providers/base.ts:10`：`import type { QuotaObservationContext }`（类型级）；
   - `server/src/services/provider-quota.ts:4`：`import { parseRetryAfterMs } from '../providers/base.js'`（值导入）。
   - 由于一侧为 `import type`，不形成运行时环；但 `server/src/services/provider-quota.ts:3` 注释已记录 `parseRetryAfterMs` 曾经重复、现已收敛。

4. **`lib/attempt-trace.ts` / `lib/block-cause.ts` / `lib/request-log.ts` / `lib/fallback-loop.ts` 组**
   - `server/src/lib/fallback-loop.ts:33` → `block-cause.ts`（值），`:86` → `attempt-trace.ts`（值），`:87` → `request-log.ts`（值）；
   - `server/src/lib/attempt-trace.ts:20` → `fallback-loop.ts`（`import type { AttemptErrorClass }`）；
   - `server/src/lib/block-cause.ts:1` → `fallback-loop.ts`（`import type { AttemptRecord }`）；
   - `request-log.ts` 不直接导入 `fallback-loop.ts`，它通过 `attempt-trace.ts` 进入该 SCC。
   - 回边均为类型导入，无运行时环。

## 6. 关键业务模块依赖方向（已验证）

```
server/src/index.ts ──▶ server/src/app.ts ──▶ routes/* (29)
        │                     │                  ├──▶ lib/* (124)
        │                     │                  ├──▶ services/* (113)
        │                     │                  ├──▶ db/* (25)
        │                     │                  └──▶ routes/proxy.ts (13 条横向边)
        │                     └──▶ middleware/requireAuth.ts ──▶ services/auth.ts
        └──▶ services/* (13) ──▶ lib/fallback-loop.ts ──▶ services/router.ts, ratelimit.ts
                                       │
                                       └──▶ routes/proxy.ts 的 route/dispatch 回调注入
                                              └──▶ route.provider.chatCompletion / streamChatCompletion
```

`fallback-loop.ts` 通过 `FallbackHooks` 接收 `route` 与 `dispatch` 回调，避免在循环内部静态依赖具体路由；但 `fallback-loop.ts` 本身仍值导入 `services/router.ts`、`services/ratelimit.ts`、`services/health.ts` 等（见第 4 节），因此「lib 为无状态工具」的边界目前并不严格成立。

## 7. 依赖治理建议（未实施）

1. 将 `routes/proxy.ts` 中导出的公共函数下沉到 `lib/`，优先消除 `server/src/lib/inbound-chat.ts:54 → routes/proxy.ts` 与 `server/src/services/url-tokens.ts:3 → routes/proxy.ts`。
2. 拆解第 5.1 节两组运行时循环：`log-redaction`/`server-logs` 抽离公共 console tap；`health`/`builtin-model-discovery`/`catalog-sync`/`embeddings|media` 通过回调或独立统计模块解耦。
3. 保持 `client/src` / `desktop/src` / `cli/src` 当前 0 循环的现状；桌面端继续通过 `./server.mjs` 产物边界消费服务端。
