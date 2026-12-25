# 架构整改实施方案（文件级）

> 本方案严格基于 [`overview.md`](overview.md)、[`module-boundaries.md`](module-boundaries.md)、[`dependency-map.md`](dependency-map.md)、[`data-flow.md`](data-flow.md)、[`deprecated-implementations.md`](deprecated-implementations.md)、[`known-issues.md`](known-issues.md) 及当前源码逐条核验编写；优先级排序见 [`issue-prioritization.md`](issue-prioritization.md)。**尚未执行任何代码修改**。每一项均给出「文件 → 动作 → 承担职责 → 代码依据」，无法从代码判定的业务意图列为执行前门禁，不擅自决策。

## 0. 执行原则与前置门禁

1. **阶段可独立回滚**：每个 Phase 结束后都必须通过对应验证门禁再进入下一阶段；不跨阶段合并提交。
2. **不改历史迁移**：`server/src/db/migrations/` 下 71 个迁移文件只追加不修改；重复逻辑以注释说明，不消除历史代码（见 `server/src/db/migrations/20260628_120000_request_aggregates.ts:24`）。
3. **不动数据模型**：`shared/types.ts:59-139` 的 `Platform` 联合类型、历史表 `decision_requests`/`search_requests` 保持原样，直到业务确认数据保留策略（KU-02、KU-03）。
4. **Phase 0 为硬门禁**：以下三项未确认前，Phase 1B 及涉及 apinex/decision 全量清理的步骤不得执行。

| 门禁 | 对应档案条目 | 需确认内容 | 影响文件 |
|---|---|---|---|
| G-01 | KU-02 | 是否彻底移除 decision / APINex 兼容面（含管理面设置、前端决策面板、历史冷却清除函数） | `server/src/services/routing-decision.ts`、`server/src/routes/fallback.ts:22,47,153`、`server/src/services/ratelimit.ts:1483`、`server/src/__tests__/lib/apinex-checkin-preservation.test.ts`、`client/src/components/command-palette.tsx:116`、`client/src/components/models-tabs.tsx:22` |
| G-02 | KU-01 | `maskKey` 双实现是否需统一 | `server/src/routes/premium.ts:19-22`、`server/src/lib/crypto.ts:262-266` |
| G-03 | KU-03 / KI-11 | 历史表保留期限；构建产物与源码的内容级差异 | `server/data/freeapi.db`、`server/dist`、`client/dist`、`desktop/build` |

**Phase 0 动作（只读，无文件修改）**：运行 `npm test` 建立测试基线（当前 434+85+9+25 个测试文件均未执行过，见 [`known-issues.md`](known-issues.md) 第 4 节）；对 `server/dist`、`client/dist`、`desktop/build` 做内容级 diff 确认 KI-11；逐项关闭 G-01~G-03。

---

## 1. 阶段总览

| 阶段 | 目标 | 风险 | 涉及文件数 | 完成判据 |
|---|---|---|---:|---|
| Phase 0 | 建立测试基线、关闭业务门禁 | 无（只读） | 0 | 测试基线记录 + G-01~G-03 结论 |
| Phase 1A | 删除已证实错误实现、恒失败端点、零引用死代码、失真文档 | 低 | 13 | `tsc` 0 错误；OpenAPI 路径与实际挂载路由一致 |
| Phase 1B（条件） | 若 G-01 批准，全量移除 decision/APINex 兼容面 | 中 | 见 3.2 条件清单 | 前端与后端无 decision/apinex 残留引用 |
| Phase 2 | 收敛重复工具函数与推理认证 401 文案 | 低-中 | 17（15 改 + 2 增） | `isAutoModel`/`stableStringify`/`requireInferenceAuth` 各仅 1 处；3 个协议面 401 文案一致 |
| Phase 3 | 解除 `routes/proxy.ts` 工具中心与 2 条反向分层边，统一 settings 读入口 | 中 | 24（22 改 + 2 增；另 1 条件核查 + 8 条件写入点） | `routes→routes` 由 13 降至 6（仅 router 挂载与设置查询）；`lib|services → routes` 为 0 |
| Phase 4 | 拆解 2 组运行时循环依赖 | 中-高 | 10（7 改 + 3 增；另 2 入口复用 Phase 5 注入） | 文件级 SCC 中运行时环为 0，且 `providerLog` 脱敏不退化 |
| Phase 5 | 统一服务端与桌面端启动引导 | 中-高 | 4 + 1 新增 | 两入口共用同一 boot 函数；桌面启动护栏测试改写后通过 |
| Phase 6 | 全量验证、重建产物、更新架构档案基线 | 低 | 7（文档） | 全量测试通过；依赖图、文档与代码一致 |

---

## 2. 文件级改动总表

> 动作：**改** = 修改现有文件；**删** = 删除文件；**增** = 新建文件；**文档** = 同步档案。职责列说明该文件在整改后承担的角色。

| 文件路径 | 动作 | 阶段 | 承担职责 / 具体改动 |
|---|---|---|---|
| `server/src/docs/openapi.ts` | 改 | 1A | 仅声明实际挂载的 API 契约；删除 4 个不存在端点与 `Search`/`Decisions` tags |
| `server/src/routes/keys.ts` | 改 | 1A | 密钥管理 API；删除恒失败 `DELETE /:id/cooldowns/checkin` 及其导入 |
| `server/src/routes/proxy.ts` | 改 | 1A/2/3 | OpenAI 兼容主协议适配；移除决策空调用、重复工具函数与公共工具实现，回归纯路由 |
| `server/src/routes/anthropic.ts` | 改 | 1A/2/3 | Anthropic Messages 协议适配；移除决策空调用，改从 `lib/` 导入公共工具 |
| `server/src/routes/responses.ts` | 改 | 1A/2/3 | OpenAI Responses 协议适配；移除决策空调用、重复辅助函数，改从 `lib/` 导入 |
| `server/src/services/routing-decision.ts` | 改 | 1A | 仅保留管理面设置/状态兼容外壳；删除热路径恒返回 `null` 的函数 |
| `server/src/routes/analytics.ts` | 改 | 1A | 统计查询 API；修正引用已删除 `services/search.ts` 的注释 |
| `client/src/components/keys/test-models-dialog.test.tsx` | 改 | 1A | 密钥测试弹窗测试；删除对 `/api/search/engines` 的过时 mock |
| `server/src/services/specialist-allowance.ts` | 删 | 1A | 零引用遗留（`nyckel`/`cloudinary`），无职责可承担 |
| `client/src/components/keys/apinex-checkin-notice.tsx` | 删 | 1A | 零引用遗留（APINex 检查点提示），无职责可承担 |
| `docs/en/architecture/00-high-level-index.md` | 文档 | 1A | 标注为 upstream 历史文档或更新提供方名单，消除与 `Platform` 的冲突 |
| `docs/zh-cn/architecture/00-high-level-index.md` | 文档 | 1A | 同上（中文版） |
| `docs/architecture.md` | 文档 | 1A | 跳转页说明目标文档为 upstream 历史资料，避免误导 |
| `server/src/lib/auto-model.ts` | **增** | 2 | `AUTO_MODEL_ID` 与 `isAutoModel` 的唯一定义处 |
| `server/src/lib/system-prompt.ts` | 改 | 2 | **推理面认证与系统提示唯一归属**：新增 `extractApiToken`、`requireInferenceAuth`，统一 401 文案 |
| `server/src/lib/json-canonical.ts` | **增** | 2 | `stableStringify` 的唯一实现（稳定键序 JSON 序列化） |
| `server/src/lib/tool-validate.ts` | 改 | 2 | 工具参数校验；改为从 `lib/json-canonical.ts` 导入 `stableStringify` |
| `server/src/services/cache.ts` | 改 | 2 | 响应缓存；删除本地 `stableStringify`，改从 `lib/json-canonical.ts` 导入 |
| `server/src/services/profile-models.ts` | 改 | 2 | **active profile 解析唯一入口**：导出 `getActiveProfileId` |
| `server/src/routes/fallback.ts` | 改 | 2 | 回退策略管理 API；用 `getActiveProfileId` 替换 `:521` 直接 SQL |
| `server/src/routes/profiles.ts` | 改 | 2 | 客户端 profile 管理 API；读取 active profile 时调用 `getActiveProfileId`，保留写操作 |
| `server/src/routes/gemini.ts` | 改 | 2/3 | Gemini 协议适配；改从 `lib/system-prompt.ts` 导入 `extractApiToken` |
| `server/src/routes/mcp.ts` | 改 | 2/3 | MCP 协议适配；改从 `lib/system-prompt.ts` 导入 token 与常量时间比较 |
| `server/src/routes/moderation.ts` | 改 | 2/3 | `/v1/moderations` 适配；用统一 `requireInferenceAuth` 替换本地副本，401 文案对齐 |
| `server/src/routes/ollama.ts` | 改 | 2/3 | Ollama 协议适配；改从 `lib/system-prompt.ts` 导入公共工具 |
| `server/src/routes/status.ts` | 改 | 2/3 | Provider 状态路由；改从 `lib/system-prompt.ts` 导入公共工具 |
| `server/src/routes/url-tokens.ts` | 改 | 2/3 | URL 令牌作用域路由；改从 `lib/system-prompt.ts` 导入 `timingSafeStringEqual`，保留 3 条 router 挂载 |
| `server/src/lib/sticky-model.ts` | **增** | 3 | 会话粘滞模型与会话身份消息（`getStickyModel`/`setStickyModel`/`sessionIdentityMessages`）唯一归属 |
| `server/src/lib/request-context.ts` | **增** | 3 | 请求分组与路由事件追踪（`getRequestGroupId`/`traceRouteEvent`）唯一归属 |
| `server/src/lib/sampling-params.ts` | 改 | 3 | 采样参数唯一归属；接纳 `providerSafeStop` |
| `server/src/lib/content.ts` | 改 | 3 | 消息内容处理；接纳 `streamChunkText`/`streamReasoningText`/`completionReasoningText` |
| `server/src/lib/inbound-chat.ts` | 改 | 3 | 共享入站聊天适配；改从 `lib/sticky-model.ts` 导入，消除 `lib → routes` 反向边 |
| `server/src/services/url-tokens.ts` | 改 | 3 | URL 令牌校验与作用域；改从 `lib/system-prompt.ts` 导入，消除 `services → routes` 反向边 |
| `server/src/__tests__/routes/proxy-stream-chunk.test.ts`、`proxy-tools.test.ts`、`client-profiles.test.ts`、`proxy-stream-integrity.test.ts`、`proxy-retry.test.ts`、`responses.test.ts` | 改 | 3 | 同步更新对 `routes/proxy.ts` 工具函数的导入路径（`lib/content.ts`、`lib/sticky-model.ts`、`lib/error-classify.ts`），避免测试编译失败 |
| `server/src/routes/settings.ts` | 改（条件） | 3 | 系统设置 API；该文件已统一走 `db/index.ts:setSetting`（`server/src/routes/settings.ts:3`），仅在缓存下沉需要同步失效时核查，默认不改 |
| `server/src/db/index.ts` | 改 | 3 | **settings 唯一仓储入口**：`getSetting`/`setSetting` 承担缓存与失效，供全项目复用 |
| `server/src/services/router.ts` | 改 | 3 | 选路规则唯一归属；删除私有 `getSetting`（`:473-484`）与 `setSetting`（`:486`），改用 `db/index.ts` |
| `server/src/lib/crypto.ts`、`server/src/lib/request-log.ts`、`server/src/routes/keys.ts`、`server/src/routes/premium.ts`、`server/src/routes/profiles.ts`、`server/src/scripts/rotate-encryption-key.ts`、`server/src/services/catalog-sync.ts`、`server/src/services/ratelimit.ts` | 改（条件） | 3 | 仅当缓存下沉到 `db/index.ts` 时，把这 8 个文件中直接写 `settings` 表的语句改为调用 `setSetting`，保证缓存一致；各自业务职责不变 |
| `server/src/lib/key-health-signals.ts` | **增** | 4 | 请求成功后的 key 健康信号（`markKeyHealthyFromRequest`），不依赖 `health.ts` |
| `server/src/lib/model-platform-sets.ts` | **增** | 4 | 各模态平台常量集合（embedding/media/video/transcription），打破服务层常量环 |
| `server/src/lib/redact-secrets.ts` | **增** | 4 | **零依赖的凭据脱敏纯函数归属**（`redactSecrets` 与正则常量），供 `log-redaction.ts` 与 `server-logs.ts` 共同导入 |
| `server/src/services/health.ts` | 改 | 4 | 周期健康检查；改用 `key-health-signals.ts`，并以回调注入替代静态导入 `builtin-model-discovery.ts` |
| `server/src/services/embeddings.ts` | 改 | 4 | 向量请求适配；改从 `key-health-signals.ts` 与 `model-platform-sets.ts` 导入 |
| `server/src/services/media.ts` | 改 | 4 | 媒体请求适配；改从 `key-health-signals.ts` 与 `model-platform-sets.ts` 导入 |
| `server/src/services/builtin-model-discovery.ts` | 改 | 4 | 内置模型发现；改从 `model-platform-sets.ts` / 常量模块导入，由装配层注入触发 |
| `server/src/services/catalog-sync.ts` | 改 | 4 | 目录同步唯一归属；改从 `model-platform-sets.ts` 导入平台集合 |
| `server/src/lib/log-redaction.ts` | 改 | 4 | 唯一的 console 脱敏包装；从 `lib/redact-secrets.ts` 导入并 re-export `redactSecrets`，保留 `recordConsoleLine` 调用 |
| `server/src/lib/server-logs.ts` | 改 | 4 | 日志环形缓冲归属；`:38` 改从 `lib/redact-secrets.ts` 导入 `redactSecrets`，**必须保留 `:302 providerLog` 的脱敏调用** |
| `server/src/runtime/create-runtime.ts` | **增** | 5 | **启动引导唯一归属**：封装 `index.ts` 与 `server-host.ts` 共有的 boot 步骤 |
| `server/src/index.ts` | 改 | 5 | 独立服务端入口：配置加载、监听与优雅退出，业务 boot 委托 `createRuntime`，并注入 Phase 4 的内置发现回调 |
| `desktop/src/server-host.ts` | 改 | 5 | Electron 内嵌宿主：桌面特有 env/IPC/端口扫描，共有 boot 委托 `createRuntime`，并注入 Phase 4 的内置发现回调 |
| `desktop/src/__tests__/server-host-boot.test.ts` | 改 | 5 | 启动漂移护栏：由读取 `index.ts` 源码改为校验 `create-runtime.ts` 步骤与两入口调用 |
| `docs/architecture/overview.md` | 文档 | 6 | 更新技术栈统计与新增模块归属 |
| `docs/architecture/module-boundaries.md` | 文档 | 6 | 将越界清单更新为整改后状态，保留历史对照 |
| `docs/architecture/dependency-map.md` | 文档 | 6 | 重算层间矩阵、横向边、反向边与 SCC |
| `docs/architecture/data-flow.md` | 文档 | 6 | 更新调用链中下沉函数的归属路径 |
| `docs/architecture/architecture-decisions.md` | 文档 | 6 | 追加已落地决策 AD-13~ |
| `docs/architecture/deprecated-implementations.md` | 文档 | 6 | 标记已移除项，保留审计追溯 |
| `docs/architecture/known-issues.md` | 文档 | 6 | 关闭已修复 KI 条目，保留未决与未验证项 |

> 说明：`server/src/services/model-state.ts:2` 仅为 `import type`，无需改动（Phase 4 仅复查）；`server/src/routes/settings.ts:3` 已统一调用 `db/index.ts:setSetting`，默认不改。

---

## 3. 分阶段实施细节

### 3.1 Phase 1A — 错误实现与零引用残留清理

| 文件 | 职责与具体改动 | 代码依据 |
|---|---|---|
| `server/src/docs/openapi.ts` | 删除 `/v1/search`（`:179`）、`/v1/search/engines`（`:242`）、`/v1/decisions`（`:279`）、`/v1/decisions/models`（`:352`）四个 path 块及 `tags` 中的 `Search`/`Decisions`（`:38-39`）；只保留实际挂载端点 | 路由目录中 `(search\|decisions)` 处理器为 0；`server/src/services/search.ts` 等不存在 |
| `server/src/routes/keys.ts` | 删除 `DELETE /:id/cooldowns/checkin`（`:565-585`）及 `:15` 的 `clearApinexCheckinCooldownsForKey` 导入；职责收敛为合法 `Platform` 的密钥管理 | `shared/types.ts:59-139` 已无 `'apinex'`；`:578` 对任何合法 key 恒返 400 |
| `server/src/routes/proxy.ts` | 删 `:50` 导入、`:2577-2578` 的 `applyDecisionRouting` 与 `X-MyFree-Routing-Strategy` 设置 | `server/src/services/routing-decision.ts:94-99` 恒返回 `null`，`routingStrategyHeader` 永不执行 |
| `server/src/routes/anthropic.ts` | 删 `:61` 导入、`:957-958` 调用 | 同上 |
| `server/src/routes/responses.ts` | 删 `:69` 导入、`:1298-1299` 调用 | 同上 |
| `server/src/services/routing-decision.ts` | 删除 `decisionStateFor`（`:79`）、`chooseRoutingPreset`（`:85`）、`applyDecisionRouting`（`:94`）、`routingStrategyHeader`（`:102`）及 `stats`；保留 `getDecisionRoutingSettings`/`setDecisionRoutingSettings`/`getDecisionRoutingStatus` 供 `server/src/routes/fallback.ts:22,47,153` 管理面兼容 | 文件头 `:5-10` 自承为兼容外壳，但热路径空调用无价值 |
| `server/src/routes/analytics.ts` | 修正 `:50` 注释中已不存在的 `services/search.ts` 引用 | `server/src/services/search.ts` 不存在 |
| `client/src/components/keys/test-models-dialog.test.tsx` | 删除 `:79,103,128,157` 的 `/api/search/engines` mock 分支 | 该端点无处理器 |
| `server/src/services/specialist-allowance.ts` | 删除文件 | 零引用；`reserveMonthlyCalls(provider: 'nyckel' \| 'cloudinary')`（`:6`）依赖已移除平台 |
| `client/src/components/keys/apinex-checkin-notice.tsx` | 删除文件 | 零引用；`:10-16` 展示 `https://apinex.bond/` 检查点提示 |

**验证**：`tsc -p server/tsconfig.json --noEmit`、`tsc -p client/tsconfig.app.json --noEmit` 均 0 错误；OpenAPI `paths` 键集合与 `server/src/app.ts:296-395` 挂载端点逐项比对；`npm test -w server` 中与 decision/search/apinex 相关用例通过或同步移除。

### 3.2 Phase 1B（条件执行，须先关闭 G-01）

仅当业务确认「彻底移除 decision/APINex 兼容面」后执行；否则整个 Phase 1B 跳过，允许兼容外壳保留但不得再进入推理热路径。

| 文件 | 职责与改动 | 代码依据 |
|---|---|---|
| `server/src/services/routing-decision.ts` | 删除整个文件，兼容外壳不再存在 | `:5-10` 注释；Phase 1A 后仅剩管理面状态函数 |
| `server/src/routes/fallback.ts` | 删 `:22` 导入、`:47,153` 的 `decision` 字段、`:65` 的 `'decision'` 策略枚举、`:96-97,131` 的 decision 设置字段 | 这些字段全部依赖恒不可用能力 |
| `server/src/lib/search-platforms.ts` | 删除空注册表 `SEARCH_PLATFORMS = []`（`:6`）及 `isSearchPlatform`（`:11`） | 与 `shared/types.ts:143` 同为运行时空副本 |
| `shared/types.ts` | 删 `:143` 空 `SEARCH_PLATFORMS` 与 `:147` `isSearchPlatform` | 空集合恒为 false |
| `server/src/routes/keys.ts` | 删除 `:21` 导入与 `:279,351,504` 的 `isSearchPlatform` 分类分支 | 空判断使类别恒为 `'chat'` |
| `server/src/services/media-modalities.ts` | 若 G-01 同时批准放弃旧行清理，删除空集合 `:11-12`；否则保留（KU-03） | `:2-9` 注释说明用于识别旧目录行 |
| `server/src/lib/fallback-loop.ts` | 删除 `:494-509,1392-1393,1637` 的 apinex 检查点分支 | 平台已不在 `Platform` 中 |
| `server/src/services/router.ts` | 删除 `:1824` apinex 分支 | 同上 |
| `server/src/services/ratelimit.ts` | 删除 `:1489,1494,1501` apinex 分支与 `clearApinexCheckinCooldownsForKey`（`:1483`） | 同上；删除前须同步处理测试引用 |
| `server/src/__tests__/lib/apinex-checkin-preservation.test.ts` | 随 `:1483` 删除而移除该测试文件 | 全文件仅测试 APINex 检查点冷却保留 |
| `client/src/components/command-palette.tsx` | 删除 `:116` 的 `p-decision` 命令项 | 指向 `/models/decision` |
| `client/src/components/models-tabs.tsx` | 删除 `:22` 的 Decision 页签 | 指向 `/models/decision` |
| `client/src/components/keys/custom-provider-section.tsx` | 若 G-01 确认同时移除自定义决策端点，删除 `DecisionFormat`（`:55`）、`customType` 的 `'decision'` 联合项（`:73`）及 `:138,147,222,239,252-260,281,419-431` 相关分支 | 该组件仍承担 chat/embedding/image/audio/transcription 自定义端点，不可整体删除 |
| `client/src/components/keys/shared.tsx` | 删除 `:78` 的 `decision: 'keys.customTypeDecision'` 映射 | 与上联动 |
| `client/src/pages/KeysPage.tsx` | 更新 `:41` 关于 decision 路由设置向导的注释 | 注释描述已移除能力 |

### 3.3 Phase 2 — 重复函数与认证文案收敛

| 文件 | 职责与改动 | 代码依据 |
|---|---|---|
| `server/src/lib/auto-model.ts`（新增） | 承担 `AUTO_MODEL_ID = 'auto'` 与 `isAutoModel(modelId)` 的唯一定义；导出供 3 个协议面使用 | 三份逐字相同实现：`server/src/routes/proxy.ts:61`、`server/src/routes/anthropic.ts:79`、`server/src/routes/responses.ts:77` |
| `server/src/lib/system-prompt.ts` | 扩展为**推理面认证与系统提示唯一归属**：接纳 `extractApiToken`（由 `server/src/routes/proxy.ts:90` 迁入）与 `requireInferenceAuth`（由 `server/src/routes/proxy.ts:77` 迁入），401 统一调用已有 `invalidApiKeyMessage`（`server/src/lib/system-prompt.ts:63`）；`timingSafeStringEqual` 已在此定义 | `server/src/routes/moderation.ts:10-18` 固定 `'Invalid API key'`，与 `server/src/routes/proxy.ts:81` 不一致 |
| `server/src/lib/json-canonical.ts`（新增） | 承担 `stableStringify` 唯一实现（递归排序对象键） | `server/src/lib/tool-validate.ts:56` 与 `server/src/services/cache.ts:152` 语义相同 |
| `server/src/lib/tool-validate.ts` | 删除本地 `stableStringify`（`:56`），改从 `lib/json-canonical.ts` 导入；保留工具参数校验职责 | 同上 |
| `server/src/services/cache.ts` | 删除本地 `stableStringify`（`:152`），改从 `lib/json-canonical.ts` 导入；保留响应缓存职责 | 同上 |
| `server/src/services/profile-models.ts` | 将 `:3-10` 的 active profile 解析导出为 `getActiveProfileId`，保留 `Number.isInteger` + profile 存在性校验语义 | `server/src/routes/fallback.ts:521` 用 `parseInt(...) \|\| null`，语义更宽松 |
| `server/src/routes/fallback.ts` | 用 `getActiveProfileId` 替换 `:521` 直接 SQL；保留回退策略管理 API | 同上 |
| `server/src/routes/profiles.ts` | `:94,405` 读取 active profile 改为调用 `getActiveProfileId`；`:105,117,414` 写操作保留（或下沉到 `profile-models.ts` 的 setter 作为后续项） | 同上 |
| `server/src/routes/proxy.ts` | 删 `isAutoModel`（`:61`）、`requireInferenceAuth`（`:77`）、`extractApiToken`（`:90`）、`quotaContextForRoute`（`:103`，与 `server/src/routes/responses.ts:684` 仅 `origin` 不同；将 `origin` 参数化后下沉至 `server/src/lib/fallback-loop.ts` 或 `server/src/services/provider-quota.ts`），改从新归属导入 | 消除 3 处 `isAutoModel`、2 处认证、2 处 quota 上下文 |
| `server/src/routes/anthropic.ts`、`server/src/routes/responses.ts` | 删除本地 `isAutoModel`（`:79` / `:77`）、`quotaContextForRoute`（`server/src/routes/responses.ts:684`），改导入 | 同上 |
| `server/src/routes/moderation.ts` | 删除本地 `requireInferenceAuth`（`:10`），改从 `lib/system-prompt.ts` 导入 | 统一 401 文案 |
| `server/src/routes/gemini.ts`、`mcp.ts`、`ollama.ts`、`status.ts`、`url-tokens.ts` | 将 `extractApiToken` / `timingSafeStringEqual` 导入源从 `routes/proxy.ts` 改为 `lib/system-prompt.ts`；删除 `server/src/routes/proxy.ts:70` 的重导出 | `server/src/routes/proxy.ts:67-70` 注释已说明该重导出仅为避循环 |
| `server/src/lib/request-log.ts` | **不修改函数**，仅在 `:12 hourKey` 处加注释指向迁移 `server/src/db/migrations/20260628_120000_request_aggregates.ts:24` 说明历史迁移不可变 | 避免改动已应用迁移 |

**验证**：`grep -rn "function isAutoModel\|function stableStringify\|function requireInferenceAuth\|function quotaContextForRoute" server/src` 各仅 1 处；`tsc` 三工作区 0 错误；3 个协议面拒绝 `fla_` 许可 key 的 401 文案一致。

### 3.4 Phase 3 — 解除 `routes/proxy.ts` 工具中心与反向分层

> **精确目标**：13 条 `routes→routes` 边中，7 条是工具函数导入（要消除），6 条是合理的 router 挂载或设置查询契约（`server/src/routes/url-tokens.ts:38-42` 三条、`server/src/routes/settings.ts:14,16,30` 三条，**保留**）。因此目标是 13 → 6，而非归零。

| 文件 | 职责与改动 | 代码依据 |
|---|---|---|
| `server/src/lib/sticky-model.ts`（新增） | 承担 `getStickyModel`、`setStickyModel`、`sessionIdentityMessages` 的唯一定义与会话粘滞逻辑 | 现位于 `server/src/routes/proxy.ts:277,310,327`；被 `server/src/lib/inbound-chat.ts:54`、`server/src/routes/anthropic.ts:28`、`server/src/routes/responses.ts:37` 引用 |
| `server/src/lib/request-context.ts`（新增） | 承担 `getRequestGroupId`、`traceRouteEvent` | 现位于 `server/src/routes/proxy.ts:114,141`；被 `server/src/routes/responses.ts:37` 引用 |
| `server/src/lib/sampling-params.ts` | 接纳 `providerSafeStop` | 现位于 `server/src/routes/proxy.ts:827`；职责与采样/输出形状参数一致（见文件头注释） |
| `server/src/lib/content.ts` | 接纳 `streamChunkText`、`streamReasoningText`、`completionReasoningText` | 现位于 `server/src/routes/proxy.ts:879,889,1310`；职责与消息内容处理一致 |
| `server/src/routes/proxy.ts` | 删除上述公共函数的实现与导出，只保留 `proxyRouter`（`:53`）与 OpenAI 协议处理；改从 `lib/` 导入自身所需函数；同时删除 4 处历史「避循环重导出」：`timingSafeStringEqual`（`:67-70`）、`exhaustedRetryError`（`:174-177`）、`isRetryableError` 等 4 个错误分类器（`:867-871`）、`logRequest`（`:3450-3453`） | [`dependency-map.md`](dependency-map.md) 第 3 节，8 条边指向 `proxy.ts`；4 处重导出注释均自承为历史兼容 |
| `server/src/routes/anthropic.ts`、`server/src/routes/responses.ts` | 改从 `lib/sticky-model.ts`、`lib/request-context.ts`、`lib/content.ts` 导入；`server/src/routes/responses.ts:36` 的 `logRequest` 改从 `server/src/lib/request-log.ts` 导入 | `server/src/routes/responses.ts:27-37`、`server/src/routes/anthropic.ts:27-28` |
| `server/src/__tests__/routes/proxy-stream-chunk.test.ts`、`proxy-tools.test.ts`、`client-profiles.test.ts`、`proxy-stream-integrity.test.ts`、`proxy-retry.test.ts`、`responses.test.ts` | 6 个测试文件直接导入 `server/src/routes/proxy.ts` 的工具符号（`streamChunkText`、`clearReasoningMemory`、`getStickyModel`/`setStickyModel`、`isRetryableError` 等 4 个分类器）；随下沉同步改从 `lib/content.ts`、`lib/sticky-model.ts`、`lib/error-classify.ts` 导入，避免测试编译失败 | `server/src/__tests__/routes/proxy-stream-chunk.test.ts:2`、`server/src/__tests__/routes/proxy-tools.test.ts:6`、`server/src/__tests__/routes/client-profiles.test.ts:15`、`server/src/__tests__/routes/proxy-stream-integrity.test.ts:6`、`server/src/__tests__/routes/proxy-retry.test.ts:2`、`server/src/__tests__/routes/responses.test.ts:14` |
| `server/src/lib/inbound-chat.ts` | `:54` 改从 `lib/sticky-model.ts` 导入；**消除 `lib → routes` 反向边** | [`dependency-map.md`](dependency-map.md) 第 4 节 |
| `server/src/services/url-tokens.ts` | `:3` 改从 `lib/system-prompt.ts` 导入 `timingSafeStringEqual`；**消除 `services → routes` 反向边** | 同上 |
| `server/src/db/index.ts` | 成为 `settings` 唯一仓储入口：`getSetting`（`:348`）与 `setSetting`（`:354`）承担缓存与显式失效（`setSetting` 写库后清缓存），避免缓存版与直连版并存 | 17 个文件直接读写 `settings`；`server/src/services/router.ts:473` 私有缓存 |
| `server/src/services/router.ts` | 删除私有 `getSetting`（`:473-484`）与 `setSetting`（`:486`），改用 `db/index.ts`；保留 `setRouterSettingsCacheForTests`（`:468`）作为测试兼容钩子或同步迁移相关测试 | 读、写两套私有实现并存 |
| `server/src/lib/crypto.ts`、`server/src/lib/request-log.ts`、`server/src/routes/keys.ts`、`server/src/routes/premium.ts`、`server/src/routes/profiles.ts`、`server/src/scripts/rotate-encryption-key.ts`、`server/src/services/catalog-sync.ts`、`server/src/services/ratelimit.ts` | 仅当 `db/index.ts` 下沉缓存时，把这 8 个文件中直接写 `settings` 表的语句改为调用 `setSetting`，保证缓存一致；其余职责不变 | 这 8 个文件 + `server/src/routes/settings.ts` + `server/src/services/router.ts` 是全部 10 个直接写 `settings` 表的非迁移文件 |

> **数据访问边界说明**：本阶段只收敛 `settings`（17 文件），不推进 64 文件 / 637 处 `.prepare()` 的全量 DAO 化——那是独立的大型重构，不属于本实施方案的最小闭环。

**验证**：重算静态 import 图，`lib → routes` 与 `services → routes` 均为 0；`routes → routes` = 6；`tsc` 0 错误；`npm test -w server` 中 settings/routing 相关用例通过。

### 3.5 Phase 4 — 拆解 2 组运行时循环

| 文件 | 职责与改动 | 代码依据 |
|---|---|---|
| `server/src/lib/key-health-signals.ts`（新增） | 承接 `markKeyHealthyFromRequest`（由 `server/src/services/health.ts:499` 迁出），仅依赖 `db/index.ts`；`health.ts` 可 re-export 保持兼容 | `server/src/services/embeddings.ts:23,616`、`server/src/services/media.ts:26,424` 均导入 `health.ts` |
| `server/src/lib/model-platform-sets.ts`（新增） | 承接 `EMBEDDING_PLATFORMS`（`server/src/services/embeddings.ts:193`）、`MEDIA_PLATFORMS`/`VIDEO_PLATFORMS`/`TRANSCRIPTION_PLATFORMS`（`server/src/services/media.ts:30,36,41`）等纯常量集合；`server/src/services/catalog-sync.ts:5-7` 与各定义处统一从此处导入 | `server/src/services/catalog-sync.ts` 仅因常量导入而依赖 `embeddings.ts` / `media.ts` |
| `server/src/services/health.ts` | 删除 `:13` 对 `builtin-model-discovery.ts` 的静态导入，改为导出 `setBuiltinDiscoveryHook(fn)` 并在 `:353` 调用注入的回调；由装配层注入 `triggerBuiltinModelDiscovery` | `:13` + `server/src/services/builtin-model-discovery.ts:10` 构成 `health → builtin-model-discovery → catalog-sync → embeddings\|media → health` 闭环 |
| `server/src/services/embeddings.ts` | `:23` 改从 `key-health-signals.ts` 导入；`:193` 平台集合迁至 `model-platform-sets.ts` | 同上 |
| `server/src/services/media.ts` | `:26` 改从 `key-health-signals.ts` 导入；`:30,36,41` 平台集合迁至 `model-platform-sets.ts` | 同上 |
| `server/src/services/catalog-sync.ts` | `:5-7` 改从 `model-platform-sets.ts` 导入平台集合；保留目录应用与同步职责（`applyCatalog:531`、`syncCatalog:1168`） | 同上 |
| `server/src/services/builtin-model-discovery.ts` | `:10` 的 `appliedCatalogPlatforms`、`DISCOVERED_MODEL_SOURCE` 保持在 `catalog-sync.ts` → `builtin-model-discovery.ts` 单向（不再形成环）；`triggerBuiltinModelDiscovery` 由装配层注入 `health.ts` | 同上 |
| `server/src/services/model-state.ts` | `:2` 为 `import type { applyCatalog }`，无运行时环；仅复查不改动 | [`dependency-map.md`](dependency-map.md) 第 5.1 节 |
| `server/src/lib/redact-secrets.ts`（新增） | 承接 `redactSecrets` 及其正则/常量，零依赖；解除 `log-redaction.ts` ↔ `server-logs.ts` 的运行时环 | `server/src/lib/log-redaction.ts:21` 与 `server/src/lib/server-logs.ts:38` 构成运行时环；`server/src/lib/server-logs.ts:292-302` 的 `providerLog` 绕过 console wrapper，必须显式脱敏 |
| `server/src/lib/log-redaction.ts` | 从 `lib/redact-secrets.ts` 导入并 re-export `redactSecrets`（兼容 `server/src/__tests__/lib/log-redaction.test.ts:2`）；保留 `:152-177` 唯一 console wrapper 与 `recordConsoleLine` 调用 | `server/src/lib/log-redaction.ts:163-171` 先 `redactArg` 再 `recordConsoleLine`，保持「先脱敏、后写日志」 |
| `server/src/lib/server-logs.ts` | `:38` 改从 `lib/redact-secrets.ts` 导入，删除对 `log-redaction.ts` 的依赖；**保留 `:302 providerLog` 的 `redactSecrets(message)` 调用**，保留日志环形缓冲职责 | `server/src/lib/server-logs.ts:292-302` 注释明确说明绕过 console 时必须脱敏；`server/src/__tests__/routes/logs.test.ts:11,158-164` 覆盖该路径 |
| `server/src/index.ts`、`desktop/src/server-host.ts` | 仅注入 `setBuiltinDiscoveryHook(triggerBuiltinModelDiscovery)`；桌面端日志 tap 顺序（`desktop/src/server-host.ts:136-143`）保持不变，无需额外注入 | 两入口均为装配层 |

**验证**：重算文件级 SCC，运行时环 = 0；`providerLog` 写库前仍调用 `redactSecrets`，`server/src/__tests__/lib/log-redaction.test.ts` 与 `server/src/__tests__/routes/logs.test.ts` 通过；桌面端日志顺序仍满足 `desktop/src/server-host.ts:136-143`。

### 3.6 Phase 5 — 启动引导统一

> **强约束**：`desktop/src/__tests__/server-host-boot.test.ts:204-231` 直接读取 `server/src/index.ts` 源码，用正则提取每个 `step()` 调用并断言 `server-host.ts` 均已调用。抽取 `createRuntime()` 后该测试必然失效，必须同步改造，不能只改两个入口。

| 文件 | 职责与改动 | 代码依据 |
|---|---|---|
| `server/src/runtime/create-runtime.ts`（新增） | **启动引导唯一归属**：封装共有 boot 步骤——`initDb`、`cleanupExpiredCooldowns`、`restoreProxySettings`、`trustSystemCertificates`、`loadCacheFromDb`、`createApp`、9 个定时任务、`startWakeDetect`；暴露 `bootRuntime(opts)` 供两入口调用 | `server/src/index.ts:49-118` 与 `desktop/src/server-host.ts:169-217` 手工镜像；`desktop/src/server-host.ts:123-133` 注释 `#949` 自承 |
| `server/src/index.ts` | 独立服务端入口：保留 `loadConfig`、`warnOnEnvDrift`、`installProcessSafetyNet`、`restoreDbBackupIfNeeded`、`applyDeclarativeConfigFromEnv`、`warnOnRoutingOverrideDrift`、`generateSetupCode`、`startDbBackupPump`、`listen`、keepAlive 调优与优雅退出；共有步骤委托 `bootRuntime` | `:34-136`，以及 `desktop/src/server-host.ts:130-134` 列出的「有意不镜像」项 |
| `desktop/src/server-host.ts` | Electron 内嵌宿主：保留 `installLogRedaction`、`buildSha/buildInstall` 环境变量回填、`FREEAPI_DESKTOP=1`、`opts.clientDist`、`listenWithScan`；共有步骤委托 `bootRuntime` | `:135-219` |
| `desktop/src/__tests__/server-host-boot.test.ts` | 启动漂移护栏：将 `:205` 读取 `server/src/index.ts` 改为读取 `server/src/runtime/create-runtime.ts`，并断言两入口均调用 `bootRuntime`、且共有步骤只在 `create-runtime.ts` 中出现一次；保留 `:161-176` 的顺序断言 | `:176-231` |

**验证**：`desktop` 测试套件通过；`npm run build:server` 与 `desktop/scripts/bundle-server.mjs:12-28` 打包产物包含 `runtime/create-runtime.ts`（esbuild 打包 server 源码，需确认新目录被纳入入口图）。

### 3.7 Phase 6 — 验证、重建与基线冻结

| 文件 | 职责与改动 | 依据 |
|---|---|---|
| `docs/architecture/overview.md` | 更新技术栈统计与核心模块归属（新增 `lib/auto-model.ts`、`lib/sticky-model.ts`、`lib/request-context.ts`、`lib/json-canonical.ts`、`lib/key-health-signals.ts`、`lib/model-platform-sets.ts`、`runtime/create-runtime.ts`） | 本方案第 2 节 |
| `docs/architecture/module-boundaries.md` | 将第 5 节「已确认越界」更新为整改后状态，保留历史对照 | 同上 |
| `docs/architecture/dependency-map.md` | 重算并更新层间矩阵、`routes→routes`、反向依赖与 SCC 数量 | Phase 3、4 验证结果 |
| `docs/architecture/data-flow.md` | 更新调用链中下沉后的函数归属路径 | Phase 2、3 结果 |
| `docs/architecture/architecture-decisions.md` | 追加 AD-13~ 已落地决策（公共工具下沉、boot 统一、settings 单入口） | 本方案各阶段 |
| `docs/architecture/deprecated-implementations.md` | 将已删除项标记为「已移除」，保留审计追溯 | Phase 1A/1B 结果 |
| `docs/architecture/known-issues.md` | 关闭已修复 KI 条目，保留未决与未验证项 | 全量验证结果 |

同时执行：`npm test`、`npm run lint`、`npm run build`、`npm --prefix desktop run build:server`（或对应打包脚本）、五类静态检查（依赖图 / 导入断链 / 引用行号 / `tsc` / 端点比对）。

---

## 4. 明确不修改的文件与原因

| 文件 / 目录 | 原因 |
|---|---|
| `server/src/db/migrations/`（71 个） | 已应用迁移不可变；`hourKey` 重复以注释说明，见 `server/src/db/migrations/20260628_120000_request_aggregates.ts:24` |
| `server/data/freeapi.db` | 只读审计对象；历史表 `decision_requests`、`search_requests` 的清理须待 KU-03 确认 |
| `shared/types.ts:59-139` 的 `Platform` 联合类型 | 当前平台集合是本地裁剪后的事实模型，不扩张 |
| `server/src/services/routing-decision.ts`（Phase 1B 未批准时） | G-01 未确认前仅删热路径空调用，保留管理面兼容外壳 |
| `server/src/lib/fallback-loop.ts`、`server/src/services/router.ts` 的业务主干 | 已确认为唯一业务归属（[`module-boundaries.md`](module-boundaries.md) 第 2 节），仅做导入源与条件分支清理 |
| `client/src`、`cli/src`、`desktop/src` 的业务页面与 CLI 命令 | 当前 0 循环、职责清晰；除 Phase 1A/1B 明确列出的文件外不改动 |

---

## 5. 验证矩阵与完成判据

| 验证项 | 命令 / 方法 | 完成判据 |
|---|---|---|
| 类型检查 | `tsc -p server/tsconfig.json --noEmit`、`-p client/tsconfig.app.json`、`-p cli/tsconfig.json` | 三工作区 0 错误 |
| 全量测试 | `npm test`、`npm run test:migrations` | 全通过；Phase 1A/1B 删除的过时用例同步移除 |
| Lint | `npm run lint` | 0 错误 |
| 依赖图 | 重算静态 import 图（含 `.js → .ts` 映射与 `@/` 别名） | 运行时 SCC = 0；`lib → routes` = 0；`services → routes` = 0；`routes → routes` = 6 |
| 导入完整性 | 全仓相对导入解析 | 除 `desktop/src/main.ts:4`、`desktop/src/stats.ts:1` 的 `./server.mjs` 构建产物外 0 断链 |
| 端点一致性 | OpenAPI `paths` 与 `server/src/app.ts:296-395` 挂载比对 | 文档声明路径与实现一一对应 |
| 文档一致性 | 校验 `docs/architecture/*.md` 中所有 `路径:行号` 引用与内部链接 | 全部有效（当前基线：343 处引用、34 个内部链接全通过） |
| 构建产物 | `npm run build` 与桌面 bundle | 构建成功，产物与源码内容一致（关闭 KI-11） |

---

## 6. 风险与未决项

1. **测试基线未知**：当前未运行过任何测试套件，Phase 1A 之前必须执行 Phase 0；若现有测试已失败，需先区分预存失败与本方案引入的回归。
2. **桌面启动护栏强耦合**：`desktop/src/__tests__/server-host-boot.test.ts:204-231` 对 `index.ts` 源码做文本级断言，Phase 5 改动必须同步改写该测试，否则桌面 CI 会误报「boot 步骤漂移」。
3. **日志脱敏顺序不可破坏**：`desktop/src/server-host.ts:136-143` 要求 `installLogRedaction` 在 `installFileLogger` 之后、且仅有一个 console wrapper；Phase 4 拆解 `log-redaction`/`server-logs` 环时采用「抽离零依赖 `redact-secrets.ts`」方案，**必须保留 `server/src/lib/server-logs.ts:302 providerLog` 的显式脱敏**，否则会写入未脱敏凭据（详见 [`issue-prioritization.md`](issue-prioritization.md) 第 8 节）。
4. **业务确认阻塞**：G-01（decision/APINex 兼容面）、G-02（`maskKey` 策略）、G-03（历史表与产物）未关闭前，对应改动不得执行。
5. **不在本方案范围**：全量 DAO 化（637 处 `.prepare()`）、压缩与融合引擎重写、60 个 i18n 语言包治理、`docs/` 190 篇文档逐篇校订、provider quirks 逐项复核，均需另行立项。
