# 已确认的错误实现与废弃方案

> 本文件只记录**能从代码直接证实**的错误实现、恒失败端点、废弃模块与失真文档。需要业务意图才能判定项见 [`known-issues.md`](known-issues.md) 第 4 节。所有条目均为**当前工作区现状**，未做修改。

## 1. 错误实现（仍被生产路径引用）

### D-01 决策路由永久空实现仍在主链路每请求调用
- **实现**：`server/src/services/routing-decision.ts`
  - 文件头注释 `:5-10` 说明决策平台随海外提供方一并移除，仅保留设置/统计 API 形态；
  - `decisionStateFor`（`:79-81`）恒返回 `''`；
  - `chooseRoutingPreset`（`:85-87`）恒返回 `{ strategy: 'balanced', source: 'unavailable' }`；
  - `applyDecisionRouting`（`:94-99`）恒返回 `null`。
- **仍被引用**：
  - `server/src/routes/proxy.ts:2577`（`/v1/chat/completions` 热路径）
  - `server/src/routes/anthropic.ts:957`
  - `server/src/routes/responses.ts:1298`
  - `server/src/routes/fallback.ts:22,47,153`（管理面 `decision` 状态）
- **事实性质**：这是有意的兼容外壳，不是运行崩溃；但每次推理请求仍执行一次无效果异步调用，且面板继续暴露无效配置。

### D-02 OpenAPI 声明 4 个已不存在的端点
- **证据**：`server/src/docs/openapi.ts` 中 `:179 '/v1/search'`、`:242 '/v1/search/engines'`、`:279 '/v1/decisions'`、`:352 '/v1/decisions/models'`。
- **反证**：`server/src/routes/*.ts` 中不存在 `(search|decisions)` 的路由处理器；`server/src/services/search.ts`、`server/src/services/decision.ts`、`server/src/lib/search.ts` 均不存在。
- **影响**：`/v1` 文档页（由 `server/src/routes/docs.ts:13` 挂载于 `server/src/app.ts:351`）对外承诺不存在的能力。

### D-03 恒失败端点 `DELETE /api/keys/:id/cooldowns/checkin`
- **证据**：`server/src/routes/keys.ts:565-585`：`:578` 要求 `row.platform === 'apinex'`，否则返回 400 `'Check-in recovery is only supported for APINex keys'`；成功分支调用 `clearApinexCheckinCooldownsForKey(id)`（`:583`）。
- **反证**：`shared/types.ts:59-139` 的 `Platform` 联合类型已不含 `'apinex'`；`server/data/freeapi.db` 为合法 key 不会持有该 platform。
- **影响**：对任何符合当前数据模型的 key 恒返回 400。

## 2. 已废弃但零引用的模块

全仓非测试源码静态引用扫描（解析相对导入与 `@/` 别名）共发现 10 个零引用文件，其中 8 个是合法的入口/脚本/模板（`client/src/main.tsx`、`server/src/index.ts`、`server/src/db/migrate/cli.ts`、`server/src/db/migrate/TEMPLATE.ts`、`server/src/scripts/export-catalog.ts`、`routing-sim.ts`、`test-all-models.ts`、`client/src/vite-env.d.ts`），以下 2 个为废弃死代码：

| 文件 | 内容依据 | 结论 |
|---|---|---|
| `server/src/services/specialist-allowance.ts` | `reserveMonthlyCalls(provider: 'nyckel' | 'cloudinary', ...)`（`:6`），`nyckel` / `cloudinary` 不在 `Platform` 中 | 零引用遗留 |
| `client/src/components/keys/apinex-checkin-notice.tsx` | 展示 `keys.apinexCheckinRequired` 与 `https://apinex.bond/`（`:10-16`），调用方零引用 | 零引用遗留 |

## 3. 空注册表与残留分支（仍被引用）

| 对象 | 证据 | 当前效果 |
|---|---|---|
| `server/src/lib/search-platforms.ts:6 SEARCH_PLATFORMS = []` | `isSearchPlatform`（`:11`）恒为 `false`；被 `server/src/routes/keys.ts:21,279,351,504` 引用 | 搜索类别分类失效 |
| `shared/types.ts:143 SEARCH_PLATFORMS = []` | `isSearchPlatform`（`:147`）恒为 `false`；`server/src/lib/search-platforms.ts:3` 注释说明是运行时副本 | 同上 |
| `server/src/services/media-modalities.ts:11-12` | `SEARCH_ENGINE_PLATFORMS = new Set<string>([])`、`CATALOG_DECISION_PLATFORMS = new Set<string>([])`；注释 `:1-9` 说明保留字符串用于旧行清理 | 空集合，仅用于 revoke 旧目录 |
| `apinex` 检查点分支 | `server/src/lib/fallback-loop.ts:494-509,1392-1393,1637`；`server/src/services/router.ts:1824`；`server/src/services/ratelimit.ts:1489,1494,1501` | 平台已移除，分支不可达 |
| 失效注释 | `server/src/routes/analytics.ts:50` 注释引用不存在的 `services/search.ts` | 误导性注释 |

## 4. 过时测试与文档

| 对象 | 证据 | 说明 |
|---|---|---|
| `client/src/components/keys/test-models-dialog.test.tsx:79,103,128,157` | mock `/api/search/engines` 返回 `[]` | 对已删除端点的测试残留 |
| `docs/en/architecture/00-high-level-index.md:9,40` | “~87 providers”、示意图 `Google / Groq / Cerebras / OpenRouter / HF …82 more`，及 `:80-84` ToS 表格 | 与 `shared/types.ts:59-139` 当前 `Platform` 联合类型冲突 |
| `docs/zh-cn/architecture/00-high-level-index.md:7,40` | “约 87 家提供方”、同一示意图 | 同上 |
| `docs/architecture.md:1-3` | 仅为跳转页，指向 `docs/en/architecture/00-high-level-index.md` | 跳转目标内容已过时 |

## 5. 重复实现（确认存在，但属于「待收敛」而非「废弃」）

| 对象 | 定义位置 | 差异说明 |
|---|---|---|
| `isAutoModel` | `server/src/routes/proxy.ts:61`、`server/src/routes/anthropic.ts:79`、`server/src/routes/responses.ts:77` | 3 份同名同语义实现 |
| `requireInferenceAuth` | `server/src/routes/proxy.ts:77`、`server/src/routes/moderation.ts:10` | 2 份；401 文案不同（见 [`known-issues.md`](known-issues.md) 第 1 节） |
| `quotaContextForRoute` | `server/src/routes/proxy.ts:103`、`server/src/routes/responses.ts:684` | 2 份，仅 `origin` 不同 |
| `stableStringify` | `server/src/lib/tool-validate.ts:56`、`server/src/services/cache.ts:152` | 2 份，语义相同 |
| `hourKey` | `server/src/lib/request-log.ts:12`、`server/src/db/migrations/20260628_120000_request_aggregates.ts:24` | 2 份，迁移文件注释自承重复 |
| `getActiveProfileId` / `active_profile_id` 解析 | `server/src/services/profile-models.ts:3`、`server/src/routes/fallback.ts:521`、`server/src/routes/profiles.ts:94,405` | 多处直接解析设置值；`server/src/routes/fallback.ts:521` 用 `parseInt(...) || null`，`server/src/services/profile-models.ts:7-9` 用 `Number.isInteger` + profile 存在性校验 |

## 6. 历史表与 schema 残留（不可直接删除）

`server/data/freeapi.db`（39 表）仍包含 `decision_requests`、`search_requests` 等已停用业务表；`server/src/services/media-modalities.ts:2-4` 注释明确说明 modality 字符串需保持稳定以便识别并清理旧目录行。此类残留**可能是为存量数据库有意保留**，归属未确认，详见 [`known-issues.md`](known-issues.md) 第 4 节。
