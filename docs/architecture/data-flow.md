# 核心业务调用链与数据流

> 所有调用点均带实际行号。主链路以 `POST /v1/chat/completions` 为例，其余线协议与管理面单列。

## 1. 入口装配与前置中间件

`server/src/app.ts:117 createApp` 按顺序安装：主机防护 `server/src/app.ts:132`、Helmet `server/src/app.ts:155`、路径规范化 `server/src/app.ts:214-217`、CORS `server/src/app.ts:218`、客户端上下文 `server/src/app.ts:259`、推理面限流 `server/src/app.ts:360` / `server/src/app.ts:366`、管理面压缩与限流 `server/src/app.ts:290-291`、各路由 `server/src/app.ts:296-395`、404 兜底 `server/src/app.ts:400`、错误处理 `server/src/app.ts:413`、可选静态前端 `server/src/app.ts:432-451`。

管理面 `/api/*` 由 `server/src/middleware/requireAuth.ts:8 requireAuth` 拦截并调用 `server/src/services/auth.ts:147 validateSession`；推理面 `/v1/*` 由各路由自行调用 `server/src/lib/system-prompt.ts:71 resolveAuth`（统一 key `myfreeapi-…` 或 `sk-cp-` client profile key）。

## 2. 主链路：`POST /v1/chat/completions`

```
客户端
  │  Authorization: Bearer <unified key / sk-cp-...>
  ▼
server/src/app.ts:366  createProxyRateLimiter(cfg.proxyRateLimitRpm)
  ▼
server/src/app.ts:373  proxyRouter
  ▼
server/src/routes/proxy.ts:1834  chat/completions handler
  ├─ :1843  requireInferenceAuth → server/src/lib/system-prompt.ts:71 resolveAuth
  ├─ :1847  chatCompletionSchema.safeParse（Zod 校验，400 短路）
  ├─ :1997  compressRequest（server/src/services/compression/pipeline.ts:95）
  ├─ :2007  maybeInjectSystemDate / :2014 prependSystemPrompt
  ├─ :2038-2067  视觉容量与工具能力闸门（hasImage / checkVisionCapacity / hasEnabledToolsModel）
  ├─ :2259-2335  响应缓存短路（services/cache.ts；getCachedResponse / getCachedStreamResponse）
  ├─ :2335+       Idempotency-Key 幂等短路（services/idempotency.ts）
  ├─ :2391        resolveRoutingChain（server/src/services/router.ts:1576）
  └─ :2577        applyDecisionRouting（server/src/services/routing-decision.ts:94，恒返回 null）
       ▼
  :2580  runFallbackLoop（server/src/lib/fallback-loop.ts:1918）
       │  hooks.route（server/src/routes/proxy.ts:2592-2603）
       │    └─ :2602 routeRequest（server/src/services/router.ts:2448）→ RouteResult{provider, modelId, apiKey, keyId, platform}
       │  hooks.dispatch（server/src/routes/proxy.ts:2604+）
       │    ├─ :2769 route.provider.streamChatCompletion（流）
       │    └─ :3157 route.provider.chatCompletion（非流）
       │       └─ server/src/providers/openai-compat.ts:453 / :621 → 上游 HTTP
       │    ├─ 成功：server/src/lib/fallback-loop.ts:1042 recordUpstreamSuccess
       │    │          └─ :1052 recordRequest / :1053 recordTokens（server/src/services/ratelimit.ts:868,880）
       │    └─ 日志：server/src/routes/proxy.ts:3119 / :3147 / :3377 / :3394 logRequest
       │               └─ server/src/lib/request-log.ts:81 → requests / request_attempts / request_hourly
       ▼
  响应写回客户端（含 X-Routed-Via、X-MyFree-Compress 等头）
```

### 2.1 关键节点说明

1. **认证**：`server/src/routes/proxy.ts:77-85 requireInferenceAuth` 调用 `extractApiToken(req)` 与 `resolveAuth(token)`；401 文案由 `server/src/lib/system-prompt.ts:63 invalidApiKeyMessage` 生成。
2. **预处理**：`server/src/routes/proxy.ts:1847` Zod 校验请求体；`server/src/routes/proxy.ts:1997` 压缩消息；`server/src/routes/proxy.ts:2014` 注入 server-enforced system prompt，置于压缩之后以防被压缩掉。
3. **能力闸门**：`server/src/routes/proxy.ts:2038` 判断是否有图并调 `checkVisionCapacity`；`server/src/routes/proxy.ts:2066-2067` 若请求带 tools 但无可用工具模型则拒绝。
4. **短路**：`server/src/routes/proxy.ts:2259-2335` 响应缓存命中直接回放并设置 `X-Routed-Via: cache`；`server/src/routes/proxy.ts:2335+` 幂等键命中回放并设置 `X-Routed-Via: idempotency`，两者均跳过后续记账。
5. **选路**：`server/src/lib/fallback-loop.ts:1918 runFallbackLoop` 在每次尝试中调用 `hooks.route()`，即 `server/src/routes/proxy.ts:2602 routeRequest(...)`；`RouteResult` 定义于 `server/src/services/router.ts:254-268`，内含已解析的 `provider: BaseProvider`。
6. **分发**：`server/src/routes/proxy.ts:2769`（流）/ `:3157`（非流）直接调用 `route.provider.streamChatCompletion` / `chatCompletion`；抽象在 `server/src/providers/base.ts:286,294`，主要实现在 `server/src/providers/openai-compat.ts:453,621`。`server/src/providers/index.ts:258 resolveProvider` 负责为 `custom` 按 key 的 baseUrl 构造实例，其余返回注册单例。
7. **记账**：`server/src/lib/fallback-loop.ts:1042 recordUpstreamSuccess` 调用 `server/src/services/ratelimit.ts:868 recordRequest`、`server/src/services/ratelimit.ts:880 recordTokens` 与 `recordSuccess`。请求日志由各线协议的 dispatch 调用 `server/src/lib/request-log.ts:81 logRequest` 落库；取消场景由 `server/src/lib/fallback-loop.ts:2210` 记录。
8. **决策路由空调用**：`server/src/routes/proxy.ts:2577` 调用 `server/src/services/routing-decision.ts:94 applyDecisionRouting`，该函数固定返回 `null`（详见 [`deprecated-implementations.md`](deprecated-implementations.md)）。

## 3. 其他推理线协议

| 协议 | 入口 | 共用核心 |
|---|---|---|
| `/v1/completions` | `server/src/routes/proxy.ts:1339` | `resolveRoutingChain`（`:1393`）、`runFallbackLoop`（`:1511`）、`routeRequest`（`:1524`）、`streamChatCompletion`（`:1590`）/ `chatCompletion`（`:1692`）、`logRequest`（`:1660,1685,1765,1780`） |
| `/v1/responses` | `routes/responses.ts`（`server/src/app.ts:377`） | `applyDecisionRouting`（`:1298`）、`runFallbackLoop`、`quotaContextForRoute`（`:684`） |
| `/v1/messages`（Anthropic） | `routes/anthropic.ts`（`server/src/app.ts:372`） | `applyDecisionRouting`（`:957`）、`runFallbackLoop` |
| `/v1beta/*`（Gemini）、Ollama `/api/*`、MCP `/mcp` | `server/src/routes/gemini.ts:23`、`server/src/routes/ollama.ts:17`、`server/src/routes/mcp.ts:36` | 共享 `lib/inbound-chat.ts` 并走 `server/src/lib/fallback-loop.ts:1918 runFallbackLoop` |
| `/v1/embeddings`、`/v1/images/generations`、`/v1/videos/generations`、`/v1/audio/*` | `server/src/routes/proxy.ts:915,1014,1060,1116,1170`；`server/src/routes/media.ts:11`；`services/embeddings.ts` | 经 `services/embeddings.ts` / `services/media.ts`，其中 `server/src/services/embeddings.ts:610-611` 自行记账 |
| `fusion` 模型特例 | `services/fusion.ts`（`FUSION_MODEL_ID`，`:27`） | `server/src/services/router.ts:2264 getOrderedFusionChain`、`server/src/services/fusion.ts:369 runModelCall`，`:441-442` 与 `:604-605` 自行记账 |
| `/v1/t/:token/*` | `server/src/routes/url-tokens.ts:9`（`server/src/app.ts:360-361`） | 令牌作用域映射到 `proxy` / `ollama` / `responses` 路由 |

`runFallbackLoop` 的 5 处生产调用：`server/src/routes/proxy.ts:1511`、`server/src/routes/proxy.ts:2580`、`routes/responses.ts`、`routes/anthropic.ts`、`lib/inbound-chat.ts`。

## 4. 管理面数据流（`/api/*`）

```
浏览器 /apiFetch (client/src/lib/api.ts:26)
  ▼
server/src/app.ts:291 adminRateLimiter → server/src/app.ts:296-343 requireAuth (server/src/middleware/requireAuth.ts:8)
  ▼
routes/*.ts（keys / models / fallback / profiles / settings / analytics / backups / ...）
  ▼
直接 SQL：getDb() → server/src/db/index.ts:21 → SQLite (server/data/freeapi.db)
  └─ 配置读写：server/src/db/index.ts:348 getSetting / :354 setSetting（另有 17 个文件直接 SQL 访问 settings）
```

示例：`GET /api/fallback` 通过 `server/src/routes/fallback.ts:22` 导入 `getDecisionRoutingStatus`，在 `:47` 与 `:153` 返回 `decision` 状态；`server/src/routes/profiles.ts:94,405` 直接读取 `active_profile_id`。

## 5. 桌面端与配置数据流

- **桌面内嵌服务**：`desktop/src/main.ts:4` 导入打包产物 `./server.mjs`（由 `desktop/scripts/bundle-server.mjs:12-28` 从 `desktop/src/server-host.ts` 生成）；`desktop/src/server-host.ts:135 startServer` 复用 `createApp`（`:186`）与 `initDb`（`:169`），通过 `listenWithScan`（`:187,227`）绑定端口。
- **IPC**：`desktop/src/main.ts:134-197` 与 `desktop/src/agent-setup.ts:71` 注册 `freeapi:*` 通道，`desktop/src/preload.ts` 提供给渲染进程；`desktop/src/stats.ts:1` 从 `./server.mjs` 直接获取 `getDb()`。
- **本地 Muse 网关**：`bin/run.sh:6-20` 生成 `data/encryption-key`，设置 `FREEAPI_CONFIG_PATH=config/muse-gateway.json`、`CATALOG_SYNC_DISABLED=1`、`CONNECTED_PROVIDERS_ONLY=1` 后执行 `server/dist/index.js`；`server/src/index.ts:50` 调用 `applyDeclarativeConfigFromEnv()` 将声明式配置应用到 SQLite；推理时 `providers/muse-helper.ts` 通过子进程调用仓库外的 Python helper。

## 6. 定时任务与后台数据流

`server/src/index.ts:86-97` 在监听就绪后启动 9 个定时任务：`startHealthChecker`、`startCatalogSync`、`startCooldownProbe`、`startModelProbe`、`startDbBackupPump`、`startBackupScheduler`、`startCustomModelSync`、`startBuiltinModelDiscovery`、`startRetentionSweep`；`server/src/index.ts:105` 启动 `startWakeDetect`，唤醒时 `flushProxyCache()` + `checkAllKeys({ force: true })`；`server/src/index.ts:136` 安装优雅退出。

桌面端 `desktop/src/server-host.ts:192-201` 手工重复其中大部分定时任务，缺少 `startDbBackupPump`（见 `desktop/src/server-host.ts:132` 注释与 [`known-issues.md`](known-issues.md)）。
