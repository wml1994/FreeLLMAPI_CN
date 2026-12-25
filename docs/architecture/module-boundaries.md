# 模块职责与边界

> 本文区分两类内容：**「当前实际职责」**（由代码直接证实）与**「建议边界」**（架构基线，尚未实施）。越界现状逐条列在文末，并与 [`dependency-map.md`](dependency-map.md)、[`known-issues.md`](known-issues.md) 交叉引用。

## 1. 分层职责基线

| 层 | 目录 | 当前实际职责 | 建议边界（基线） |
|---|---|---|---|
| 装配层 | `server/src/env.ts`、`server/src/index.ts`、`server/src/app.ts` | 环境变量引导、DB 初始化、恢复与定时任务、中间件与路由装配 | 只做装配与生命周期，不含业务规则 |
| 中间件层 | `server/src/middleware/` | 会话认证、管理面限流 | 只做前置拦截与上下文注入 |
| 协议适配层 | `server/src/routes/`（29 个模块） | 解析 HTTP 参数、Zod 校验、调用服务、序列化响应；管理面路由直接读写 SQLite | 只做协议/参数/响应适配；不得承载选路、评分与重试策略 |
| 业务服务层 | `server/src/services/` | 选路、目录同步、模型列表、健康、限流、配额、融合、压缩等规则 | 业务规则唯一归属地；不反向依赖 `routes/` |
| 循环与编排层 | `server/src/lib/` | 无状态工具、`fallback-loop.ts` 重试编排、`request-log.ts`、`system-prompt.ts` 认证、缓存与日志 | 工具与跨面循环；不反向依赖 `routes/` |
| Provider 层 | `server/src/providers/` | 上游 HTTP 协议适配（`BaseProvider` 及子类）、Muse helper 子进程调用 | 只做上游适配，不感知选路与管理面 |
| 数据层 | `server/src/db/` | SQLite 连接、迁移（71 个）、`getSetting`/`setSetting`、加密密钥落盘 | 连接与 schema 演进；上层数据访问应收敛到仓储 |
| 前端 | `client/src/` | React 管理面板、Playground、i18n；主要经 `apiFetch` 访问 `/api/*` | UI 与状态管理，经统一 HTTP 客户端访问后端 |
| 桌面壳 | `desktop/src/` | Electron 主进程、IPC、内嵌服务宿主与打包 | 桌面生命周期与原生能力，不复制启动业务逻辑 |
| CLI | `cli/src/` | 命令行客户端，经 HTTP 调用网关 | 仅通过公开 HTTP 接口访问网关 |

装配依据：`server/src/app.ts:117 createApp`，路由挂载 `server/src/app.ts:296-395`；认证依据 `server/src/middleware/requireAuth.ts:8`、`server/src/lib/system-prompt.ts:71`；服务入口见第 2 节。

## 2. 核心业务逻辑唯一归属（已验证）

| 业务能力 | 唯一归属 | 证据 |
|---|---|---|
| 选路 / 链解析 / 选 key | `server/src/services/router.ts` | `routeRequest`（`:2448`）、`resolveRoutingChain`（`:1576`）、`selectKeyForModel`（`:1727`）、`getOrderedFusionChain`（`:2264`）、`RouteResult`（`:254-255` 含 `provider`） |
| 重试 / 冷却 / 熔断 / 时间预算 / 失败归因 | `server/src/lib/fallback-loop.ts` | `runFallbackLoop`（`:1918`）、`runFallbackLoopAttempts`（`:1939`）、`recordUpstreamSuccess`（`:1042`） |
| 模型列表渲染 | `server/src/services/model-listing.ts` | `readyNowFilter`（`:92`）、`buildModelListing`（`:209`），被 `server/src/routes/proxy.ts:354-440` 等复用 |
| 推理面认证 | `server/src/lib/system-prompt.ts` | `resolveAuth`（`:71`）、`invalidApiKeyMessage`（`:63`）、`prependSystemPrompt`（`:94`） |
| 管理面会话认证 | `server/src/middleware/requireAuth.ts` + `server/src/services/auth.ts` | `requireAuth`（`:8`）、`validateSession`（`server/src/services/auth.ts:147`） |
| Provider 注册与解析 | `server/src/providers/index.ts` | 注册表 `providers`（`:8`）、`getProvider`（`:248`）、`resolveProvider`（`:258`）、`getAllProviders`（`:272`）、`hasProvider`（`:276`） |
| Provider 抽象 | `server/src/providers/base.ts` | `BaseProvider`（`:255`）、`chatCompletion`（`:286`）、`streamChatCompletion`（`:294`） |
| 目录应用与同步 | `server/src/services/catalog-sync.ts` | `applyCatalog`（`:531`）、`syncCatalog`（`:1168`）、`startCatalogSync`（`:1393`） |
| 限流账本 | `server/src/services/ratelimit.ts` | `canMakeRequest`（`:373`）、`canUseTokens`（`:395`）、`recordRequest`（`:868`）、`recordTokens`（`:880`）、`cleanupExpiredCooldowns`（`:1295`） |
| 请求日志与聚合 | `server/src/lib/request-log.ts` | `hourKey`（`:12`）、`logRequest`（`:81`）、`persistRequestAttempts`（`:186`，由 `server/src/lib/fallback-loop.ts:87` 导入） |
| 融合与压缩特例 | `server/src/services/fusion.ts`、`server/src/services/compression/pipeline.ts` | `FUSION_MODEL_ID`（`server/src/services/fusion.ts:27`）、`runModelCall`（`:369`）、`compressRequest`（`server/src/services/compression/pipeline.ts:95`） |
| 网关配置 | `server/src/lib/config.ts` | `loadConfig`（`:81`），默认端口 3001、host `'::'` |
| 声明式本地配置 | `server/src/services/declarative-config.ts` | 由 `server/src/index.ts:52` 启动时调用 `applyDeclarativeConfigFromEnv()` |

## 3. 路由模块职责清单（29 个）

### 3.1 推理面（`/v1`、`/v1beta`、`/mcp`、Ollama `/api/*`）

| 模块 | 挂载位置 | 职责 |
|---|---|---|
| `server/src/routes/proxy.ts:53` | `server/src/app.ts:373` | OpenAI 兼容主协议：`/v1/chat/completions`（`:1834`）、`/v1/completions`（`:1339`）、`/v1/models`（`:354`）、`/v1/embeddings`（`:915`）、图像/视频/音频等 |
| `server/src/routes/responses.ts:73` | `server/src/app.ts:377` | OpenAI Responses 协议 |
| `server/src/routes/anthropic.ts:75` | `server/src/app.ts:372` | Anthropic Messages 协议 |
| `server/src/lib/inbound-chat.ts` | 由 `routes/gemini.ts` / `routes/ollama.ts` / `routes/mcp.ts` 等调用 | 共享入站聊天适配 |
| `server/src/routes/gemini.ts:23` | `server/src/app.ts:380-381` | Gemini `/v1beta/*` 协议 |
| `server/src/routes/ollama.ts:17` | `server/src/app.ts:272` | Ollama 兼容 `/api/*` 协议 |
| `server/src/routes/mcp.ts:36` | `server/src/app.ts:388-389` | MCP 端点 |
| `server/src/routes/moderation.ts:8` | `server/src/app.ts:375` | `/v1/moderations` |
| `server/src/routes/url-tokens.ts:9` | `server/src/app.ts:360-361` | `/v1/t/:token/*` URL 令牌作用域 |
| `routes/providers.ts`（不存在；`server/src/routes/status.ts:26 providersRouter`） | `server/src/app.ts:357` | Provider 状态路由，定义于 `server/src/routes/status.ts:26` |

> 注意：`server/src/routes/` 下**没有** `providers.ts`；`/v1` 的 `providersRouter` 来自 `server/src/routes/status.ts:26`。

### 3.2 管理面（`/api/*`，除 `/api/auth` 与 `/api/ping` 外均经 `requireAuth`）

挂载依据 `server/src/app.ts:296-343`：

`server/src/routes/auth.ts:37`（`/api/auth`）、`server/src/routes/keys.ts:43`、`server/src/routes/client-profiles.ts:14`、`server/src/routes/conversations.ts:29`、`server/src/routes/logs.ts:26`、`server/src/routes/models.ts:33`、`server/src/routes/profiles.ts:14`、`server/src/routes/fallback.ts:25`、`server/src/routes/embeddings.ts:18`、`server/src/routes/media.ts:11`、`server/src/routes/analytics.ts:18`、`server/src/routes/health.ts:11`、`server/src/routes/free-tier.ts:30`、`server/src/routes/settings.ts:46`、`server/src/routes/premium.ts:17`、`server/src/routes/backups.ts:18`、`server/src/routes/cache.ts:14`、`server/src/routes/compression.ts:10`、`server/src/routes/update.ts:704`。

### 3.3 文档与状态

`server/src/routes/docs.ts:13`（`/v1` OpenAPI 与文档页，`server/src/app.ts:351`）、`server/src/routes/status.ts:25`（`statusRouter`，`server/src/app.ts:395`）。

## 4. 客户端 / 桌面 / CLI 边界

- **前端**：`client/src/App.tsx` 定义路由；`client/src/lib/api.ts:26 apiFetch` 是主要 HTTP 客户端（57 个文件复用）。少数场景直接使用原生 `fetch`：二进制下载 `client/src/components/keys/export-keys-dialog.tsx:43`、`client/src/components/keys/backups-section.tsx:42`，附件 `client/src/lib/playground-attachments.ts:50`，Playground 流式推理 `client/src/pages/PlaygroundPage.tsx:928`，语音转写 `client/src/components/playground/dictation-button.tsx:96`。
- **桌面**：`desktop/src/main.ts:4` 导入打包产物 `./server.mjs` 的 `startServer` 等；IPC 通道在 `desktop/src/main.ts:134-197`（`freeapi:*`）与 `desktop/src/agent-setup.ts:71` 注册；`desktop/src/preload.ts` 暴露给渲染层。
- **CLI**：`cli/src` 9 个模块仅通过 HTTP 调用网关，不引用 `@myfreeapi/server` 源码。

## 5. 已确认的边界越界（现状，非建议）

| 越界类型 | 具体位置 | 说明 |
|---|---|---|
| `routes/proxy.ts` 成为公共工具中心 | 13 条 `routes→routes` 边，详见 [`dependency-map.md`](dependency-map.md) 第 3 节 | 6 个路由模块以 `proxy.ts` 导出的工具函数/路由为依赖 |
| `lib → routes` 反向依赖 | `server/src/lib/inbound-chat.ts:54` → `routes/proxy.ts` | 导入 `getStickyModel` 等 |
| `services → routes` 反向依赖 | `server/src/services/url-tokens.ts:3` → `routes/proxy.ts` | 导入 `timingSafeStringEqual`；`server/src/routes/proxy.ts:67` 注释为避循环而将其放到 `lib/system-prompt.ts` 后重导出 |
| `providers → services` 反向依赖 | `server/src/providers/base.ts:10`、`modelscope.ts`、`openai-compat.ts`、`zhipu.ts` → `services/provider-quota.ts`（4 条） | `server/src/providers/base.ts:10` 为 `import type`；`server/src/services/provider-quota.ts:4` 反向导入 `parseRetryAfterMs` |
| 无数据仓储层 | 64 个文件调用 `getDb()`，637 处 `.prepare()`；17 个文件直接 SQL 读写 `settings` | `server/src/db/index.ts:348 getSetting`、`server/src/db/index.ts:354 setSetting` 与 `server/src/services/router.ts:473` 私有缓存版并存 |
| 启动引导手工镜像 | `server/src/index.ts:33-136` ↔ `desktop/src/server-host.ts:135-215` | `desktop/src/server-host.ts:124-133` 注释 `#949` 自承 |

## 6. 建议边界（架构基线，未实施）

1. `app.ts` 只装配；`routes/*` 只做协议适配，把公共工具下沉至 `lib/`，消除 13 条 `routes→routes` 与 2 条 `lib|services → routes` 反向边。
2. 业务规则保持在 `services/*` 与 `lib/fallback-loop.ts` 的唯一归属，不再新增跨层反向导入。
3. 以 `server/src/db/index.ts:348/354` 为 `settings` 唯一入口（补齐缓存失效），按域逐步引入 repository。
4. 将 `index.ts` 与 `server-host.ts` 的共同启动步骤抽为 `createRuntime()`，保留 `desktop/src/__tests__/server-host-boot.test.ts` 漂移护栏（该测试文件存在性已核验）。

以上建议**均未实施**；当前代码状态以第 2、3、5 节为准。
