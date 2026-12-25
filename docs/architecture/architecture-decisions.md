# 架构决策与基线

> 本文分两部分：**A. 已从代码证实的既有决策**（含代码内注释明确记录的用户决策）；**B. 基于审计提出的基线决策（未实施）**。两者不可混淆。

## A. 已落地的架构决策（代码依据）

| 编号 | 决策 | 证据 |
|---|---|---|
| AD-01 | **选路与重试分离**：`services/router.ts` 负责选路，`lib/fallback-loop.ts` 负责重试编排并通过 `FallbackHooks` 回调（`route` / `dispatch`）解耦具体线协议 | `server/src/services/router.ts:2448`、`server/src/lib/fallback-loop.ts:1918`、`server/src/routes/proxy.ts:2580-2604` |
| AD-02 | **双认证平面**：管理面 `/api/*` 用会话 token（`requireAuth` → `validateSession`），推理面 `/v1/*` 用统一 API key 或 client profile key（`resolveAuth`） | `server/src/middleware/requireAuth.ts:4-17`、`server/src/services/auth.ts:147`、`server/src/lib/system-prompt.ts:71` |
| AD-03 | **单一模型列表来源**：各线协议 `/v1/models` 复用 `server/src/services/model-listing.ts:209 buildModelListing` 与 `readyNowFilter` | `server/src/services/model-listing.ts:92,209`、`server/src/routes/proxy.ts:354-440` |
| AD-04 | **SQLite 单库 + 双驱动**：优先 `better-sqlite3`，不可用时回退 `node:sqlite`；71 个迁移文件按序演进 | `server/src/db/index.ts:79`、`server/src/db/migrations/`（71 个文件）、只读库 `migrations` 表 71 行 |
| AD-05 | **统一 key 加密落盘**：`db/index.ts` 与迁移使用 `lib/crypto.ts` 的加密能力；`bin/run.sh:6-13` 生成 600 权限的 `data/encryption-key` | `server/src/db/index.ts`、`server/src/lib/crypto.ts`、`bin/run.sh:6-13` |
| AD-06 | **本地 Muse 网关声明式配置**：`FREEAPI_CONFIG_PATH` 指向 JSON，启动时 `applyDeclarativeConfigFromEnv()` 将 keys/models 应用到 SQLite，配合 `CATALOG_SYNC_DISABLED=1`、`BUILTIN_MODEL_DISCOVERY=off`、`CONNECTED_PROVIDERS_ONLY=1` | `server/src/services/declarative-config.ts:185,662`、`bin/run.sh:16-20`、`config/muse-gateway.json:1-30`、`server/src/index.ts:50` |
| AD-07 | **「仅显示已连接提供方」默认关闭**：`server/src/lib/connected-only.ts:1-10` 注释记录为用户决策 `2026-12-21`，仅 Muse 本地网关通过 `CONNECTED_PROVIDERS_ONLY=1` 开启 | `server/src/lib/connected-only.ts:1-11`、`bin/run.sh:20` |
| AD-08 | **Provider 注册表 + 按 key 构建 custom 实例**：内置平台注册单例，`custom` 按 `api_keys.base_url` 即时构造 `OpenAICompatProvider` | `server/src/providers/index.ts:8,236-273`、`server/src/providers/base.ts:255` |
| AD-09 | **桌面端复用服务端源码**：`desktop/scripts/bundle-server.mjs` 用 esbuild 将 `desktop/src/server-host.ts` 和 server 源码打进 `build/server.mjs`，仅 `better-sqlite3`、`sharp` 外置 | `desktop/scripts/bundle-server.mjs:1-28`、`desktop/src/server-host.ts:1,13-14` |
| AD-10 | **日志脱敏与控制台捕获一体**：`lib/log-redaction.ts` 安装 console 包装并调用 `lib/server-logs.ts` 的 `recordConsoleLine`，避免二次 console tap | `server/src/lib/log-redaction.ts:16,21-22`、`server/src/lib/server-logs.ts:31,38`、`server/src/index.ts:30` |
| AD-11 | **决策路由兼容外壳**：决策提供方被裁剪后保留 `services/routing-decision.ts` 的设置/统计接口以维持面板形态，`applyDecisionRouting` 恒返回 `null` | `server/src/services/routing-decision.ts:5-10,77-99`、`server/src/routes/fallback.ts:22,47,153` |
| AD-12 | **启动引导镜像 + 测试护栏**：桌面端手工重复 `index.ts` 启动步骤（注释 `#949`），并用 `desktop/src/__tests__/server-host-boot.test.ts` 防止漂移 | `desktop/src/server-host.ts:124-133`、该测试文件存在性已核验 |

## B. 建议基线决策（未实施，供后续治理）

以下为本次审计提出的治理方向，**当前代码尚未按此实现**，不得当作既有架构引用：

| 编号 | 建议决策 | 对应问题与证据 |
|---|---|---|
| BP-01 | 清理裁剪残留：移除 `applyDecisionRouting` 热路径空调用及其面板设置/统计，`apinex` 分支与恒失败端点，`specialist-allowance.ts`、空注册表、OpenAPI 失效路径与过时测试 mock | [`deprecated-implementations.md`](deprecated-implementations.md) |
| BP-02 | 收敛 `routes/proxy.ts` 公共工具到 `lib/`，消除 13 条 `routes→routes` 与 2 条 `lib|services → routes` 反向边；统一两处 `requireInferenceAuth` 的 401 文案 | [`dependency-map.md`](dependency-map.md) 第 3、4 节；`server/src/routes/proxy.ts:77`、`server/src/routes/moderation.ts:10` |
| BP-03 | 合并重复实现：`isAutoModel`（3 份）、`quotaContextForRoute`（2 份）、`stableStringify`（2 份）、`getActiveProfileId`（2 份） | [`known-issues.md`](known-issues.md) 第 1 节 |
| BP-04 | 拆解两组运行时循环：`log-redaction` ↔ `server-logs`；`health` → `builtin-model-discovery` → `catalog-sync` → `embeddings|media` → `health` | [`dependency-map.md`](dependency-map.md) 第 5.1 节 |
| BP-05 | 数据访问收敛：以 `server/src/db/index.ts:348,354` 为 `settings` 唯一入口（补缓存失效），长期按域引入 repository，降低 637 处裸 `.prepare()` 的耦合 | [`module-boundaries.md`](module-boundaries.md) 第 5 节 |
| BP-06 | 统一启动引导：将 `index.ts` 与 `server-host.ts` 的公共步骤抽为 `createRuntime()`，保留 `server-host-boot.test.ts` 护栏 | [`data-flow.md`](data-flow.md) 第 6 节 |
| BP-07 | 同步或标注既有 `docs/en/architecture/`、`docs/zh-cn/architecture/` 文档，消除“~87 providers / Google / Groq / Cerebras / OpenRouter”等与当前 `Platform` 联合类型冲突的表述 | [`deprecated-implementations.md`](deprecated-implementations.md) 第 6 节 |
