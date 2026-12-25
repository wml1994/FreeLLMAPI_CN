# MyFreeAPI 架构档案 · 总览

> 本文是**代码事实档案**，不是设计愿景。所有结论均来自当前工作区实际代码、静态 import 图、只读类型检查与只读数据库查询；每条架构描述都附有 `路径:行号` 证据。未验证或未确认的内容见 [`known-issues.md`](known-issues.md)。
>
> 审计基准：`/Users/wangmaolin/project/MyFreeAPI`，HEAD `7fef5a74`。工作区相对 HEAD 有本地裁剪与新增（海外 provider 与 search/decision 服务被裁剪，加入 Muse 本地网关），因此**本工作区源码与 upstream 文档/既有架构文档可能不一致**，详见 [`deprecated-implementations.md`](deprecated-implementations.md)。

## 1. 档案索引

| 文档 | 内容 |
|---|---|
| [`overview.md`](overview.md) | 技术栈、工程结构、运行入口、数据库与核心模块总览（本文） |
| [`module-boundaries.md`](module-boundaries.md) | 模块职责、边界、核心业务逻辑唯一归属与当前越界点 |
| [`dependency-map.md`](dependency-map.md) | 静态依赖矩阵、反向依赖、循环依赖与导入完整性 |
| [`data-flow.md`](data-flow.md) | 核心业务调用链与各平面数据流 |
| [`architecture-decisions.md`](architecture-decisions.md) | 已落地的架构决策与基线建议（明确区分「已实现」和「未实施」） |
| [`deprecated-implementations.md`](deprecated-implementations.md) | 已确认的错误实现、恒失败端点、废弃模块与失真文档 |
| [`known-issues.md`](known-issues.md) | 未解决问题、未验证项与认知盲区 |

## 2. 技术栈（代码依据）

| 维度 | 事实 | 依据 |
|---|---|---|
| 工程组织 | npm workspaces：`shared` / `server` / `client` / `cli`；`desktop` 为独立包，不在 workspaces 中 | `package.json:4-9`、`desktop/package.json:1-4` |
| Node 版本 | `>=20.18.0`，npm `>=10.0.0` | `package.json:38-41` |
| 后端 | Express `^5.1.0` + TypeScript ESM，`zod ^4.6.7`、`ajv ^8.20.0`、`openid-client ^6.9.1`、`undici ^6.29.1`、`sharp ^0.35.5`、`multer ^2.5.0` | `server/package.json:23-36` |
| 数据库 | SQLite 单库：`better-sqlite3 ^12.10.0`（可选优先）+ Node 内置 `node:sqlite` 兜底，WAL 模式 | `server/src/db/index.ts:74-83`、`desktop/package.json:31` |
| 前端 | React `^19.2.4` + Vite `^8.0.4`（`@tailwindcss/vite ^4.2.2`）+ `react-router-dom ^7.14.0` + `@tanstack/react-query ^5.97.0` + Tailwind `^4.2.2` + `@base-ui/react ^1.3.0` | `client/package.json:14-35,52` |
| CLI | `myfreeapi` v0.8.7，纯 Node TypeScript，通过 HTTP 访问网关，不导入 server 代码 | `cli/package.json:2-3`、`cli/src` |
| 桌面端 | Electron `^38.8.6` 壳，`esbuild` 将 `desktop/src/server-host.ts` 与整个 server 源码打成 `build/server.mjs`；仅 `better-sqlite3`、`sharp` 外置 | `desktop/package.json:2,39`、`desktop/scripts/bundle-server.mjs:1-28` |

## 3. 目录与规模（非测试源码）

| 工作区 | 规模 | 说明 |
|---|---|---|
| `server/src` | 278 个 `.ts` 文件，961 条内部相对导入边 | 29 个路由模块（`server/src/routes/*.ts`）；434 个测试文件位于 `server/src/__tests__` |
| `client/src` | 162 个 `.ts`/`.tsx` 文件，678 条内部导入边；60 个 i18n 语言包（`client/src/i18n/locales/*.json`） | 85 个前端测试文件 |
| `cli/src` | 9 个非测试 `.ts` 文件，14 条内部导入边 | 9 个测试文件 |
| `desktop/src` | 26 个非测试 `.ts` 文件，63 条内部导入边 | 25 个桌面端测试文件 |
| `shared` | `shared/types.ts`、`shared/package.json` | 事实仅 server 使用；client/cli 各自定义类型 |

## 4. 三个运行入口（共用 `createApp` + `initDb`）

| 入口 | 监听 / 数据库 / 特性 | 依据 |
|---|---|---|
| `server/src/index.ts` | 默认 `PORT=3001`、`HOST='::'`、`FREEAPI_DB_PATH` 未设时用默认库路径；9 个定时任务 + 唤醒探测 + 优雅退出 | `server/src/lib/config.ts:80-85`、`server/src/index.ts:33-136` |
| `bin/run.sh` | Muse 本地网关：`127.0.0.1:31415`，`data/muse-gateway.db`，`config/muse-gateway.json`，`CATALOG_SYNC_DISABLED=1`、`BUILTIN_MODEL_DISCOVERY=off`、`CONNECTED_PROVIDERS_ONLY=1`，执行 `server/dist/index.js` | `bin/run.sh:1-23` |
| `desktop/src/server-host.ts` | Electron 内嵌服务：`listenWithScan` 从 `opts.preferredPort` 起扫描端口；由 `desktop/scripts/bundle-server.mjs` 打包为 `desktop/build/server.mjs` | `desktop/src/server-host.ts:135-243`、`desktop/scripts/bundle-server.mjs:12-28` |

`server/src/index.ts` 与 `desktop/src/server-host.ts` 的启动步骤目前是手工镜像，`desktop/src/server-host.ts:124-133` 的注释明确记录该问题（详见 [`known-issues.md`](known-issues.md)）。

## 5. 数据库事实（只读核验）

- 迁移文件 71 个：`server/src/db/migrations/*.ts`；只读查询 `server/data/freeapi.db` 显示 `migrations` 表已应用 71 条、共 39 张业务/系统表。
- 与当前裁剪相关的历史表仍在库中：`decision_requests`、`search_requests`、`server_logs`、`requests`、`request_attempts`、`request_hourly`、`rate_limit_usage`、`rate_limit_cooldowns`、`provider_quota_state`、`provider_quota_observations`、`settings`、`api_keys`、`models`、`profiles`、`client_profiles`、`url_tokens`、`response_cache`、`idempotency_claims`（完整 39 表见只读查询结果，迁移定义见 `server/src/db/migrations/`）。
- 数据访问为直接 SQL，无 DAO 层：64 个文件调用 `getDb()`，637 处 `.prepare()`；17 个文件直接读写 `settings` 表（详见 [`module-boundaries.md`](module-boundaries.md)）。

## 6. 核心模块总览

| 分层 | 关键文件 | 职责一句话 |
|---|---|---|
| 装配 | `server/src/app.ts:117 createApp` | Express 中间件、限流、29 个路由挂载与静态资源 |
| 认证 | `server/src/middleware/requireAuth.ts:8`、`server/src/lib/system-prompt.ts:71 resolveAuth` | `/api/*` 会话认证与 `/v1/*` 统一 key / profile key 认证 |
| 选路 | `server/src/services/router.ts:2448 routeRequest` | 依据链、评分、冷却与配额选择 RouteResult |
| 故障转移 | `server/src/lib/fallback-loop.ts:1918 runFallbackLoop` | 重试、冷却、熔断、时间预算、失败归因与记账调度 |
| 线协议适配 | `server/src/routes/proxy.ts:1834`、`responses.ts`、`anthropic.ts`、`server/src/lib/inbound-chat.ts`、`gemini.ts`、`ollama.ts`、`mcp.ts` | 将各协议请求适配到统一选路/回退循环 |
| Provider | `server/src/providers/index.ts:258 resolveProvider`、`server/src/providers/base.ts:255 BaseProvider`、`server/src/providers/openai-compat.ts:199`、`zhipu.ts`、`modelscope.ts`、`muse-helper.ts` | 上游 HTTP 或本地 helper 子进程调用 |
| 目录与健康 | `server/src/services/catalog-sync.ts:531 applyCatalog`、`model-state.ts`、`server/src/services/model-listing.ts:209 buildModelListing`、`health.ts` | 模型目录同步、状态、统一列表与健康探测 |
| 限流与配额 | `server/src/services/ratelimit.ts:373 canMakeRequest`、`provider-quota.ts`、`key-budget.ts` | RPM/RPD/TPM/TPD 账本、冷却与月度预算 |
| 前端 / 桌面 / CLI | `client/src/App.tsx`、`client/src/lib/api.ts`、`desktop/src/main.ts`、`cli/src` | 管理面板、Electron 壳、命令行客户端 |

`shared/types.ts:59-139` 定义合法 `Platform` 联合类型；`server/src/providers/index.ts:16-238` 注册对应 provider 实例。当前平台集合已收缩为国内与自建平台（含 `muse`、`custom`），但代码中仍残留旧平台分支，见 [`deprecated-implementations.md`](deprecated-implementations.md)。

## 7. 证据采集方法（可复现）

1. 源码逐文件读取与 `grep` 定位（`路径:行号`）。
2. 静态 import 图：解析 `server/src` / `client/src` / `cli/src` / `desktop/src` 的相对导入（含 `.js` → `.ts` ESM 映射与 `@/` 别名），统计层间矩阵与 Tarjan 强连通分量，结果见 [`dependency-map.md`](dependency-map.md)。
3. 只读类型检查：`tsc -p server/tsconfig.json --noEmit`、`client/tsconfig.app.json`、`cli/tsconfig.json` 均 **0 错误**。
4. 只读 SQLite 查询：`sqlite3.connect('file:server/data/freeapi.db?mode=ro', uri=True)`。
5. 全仓相对导入解析：1239 条中仅 2 条未在源码树解析（`desktop/src/main.ts:4`、`desktop/src/stats.ts:1` 的 `./server.mjs`，由 esbuild 产物提供）。

**未执行任何测试套件**，因此运行时行为未验证；完整未检查范围见 [`known-issues.md`](known-issues.md) 第 5 节。
