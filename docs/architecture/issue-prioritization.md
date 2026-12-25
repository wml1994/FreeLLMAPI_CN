# 问题分类与优先级排序

> 本文对已确认的架构问题做统一分级，所有条目均可追溯到 [`known-issues.md`](known-issues.md)、[`deprecated-implementations.md`](deprecated-implementations.md)、[`dependency-map.md`](dependency-map.md) 与当前源码。**不修改业务代码**；分级判据、升级条件与实施方案纠偏一并记录。

## 1. 分级判据

| 级别 | 定义 | 判定边界 |
|---|---|---|
| **P0** | 影响数据正确性、系统安全或核心业务 | 必须已证实会造成：数据损坏/丢失、权限绕过或凭据泄露、核心推理链路失败或返回错误结果；**仅结构风险或配置失效不自动升为 P0**，需列升级观察项 |
| **P1** | 架构错误、重复实现、严重依赖问题 | 破坏分层边界、单一业务来源被复制、运行时循环依赖、恒失败接口、错误实现仍在生产路径被调用 |
| **P2** | 代码冗余、可维护性问题 | 不可达分支、空注册表、零引用模块、文档/契约失真、类型级循环、文案不一致、过时测试 |
| **P3** | 命名、注释、格式等问题 | 不影响行为的注释、命名或说明性文字 |

**同级排序规则**：影响面（核心链路 > 管理面 > 文档/测试）× 确定性（已证实 > 待确认）× 阻塞关系（被其他整改依赖者优先）。

## 2. 分级总览

| 级别 | 数量 | 说明 |
|---|---:|---|
| P0 | **0** | 当前未证实存在数据损坏、权限绕过、凭据泄露或核心推理失败；3 项升级观察项见第 3 节 |
| P1 | 9 | 架构边界、重复实现、运行时循环、错误实现（含 1 项待业务确认的重复实现） |
| P2 | 8 | 冗余分支、死代码、文档失真、类型级环、文案与产物问题 |
| P3 | 4 | 过时或误导性注释 |
| 单列 | 3 + 5 | 3 项待业务确认（KU-01~03）、5 类未执行检查，不参与优先级排序 |

**推荐执行顺序**：P1-01（工具下沉）→ P1-02（拆环，按第 8 节纠偏方案）→ P1-03（settings 单入口）→ P1-04 / P1-05（清理错误实现）→ P1-06（重复函数）→ P1-07（启动统一）→ P1-08（其余反向依赖）→ P1-09（待 G-02）→ P2 → P3。其中 P1-01 先行，因为它能直接消除两条最危险的反向边（`lib → routes`、`services → routes`）。

---

## 3. P0：0 项（附升级观察项）

**为什么 P0 为空（基于已验证事实）**：

- 核心推理链路 `server/src/routes/proxy.ts:1834` → `server/src/services/router.ts:2448 routeRequest` → `server/src/lib/fallback-loop.ts:1918 runFallbackLoop` → `server/src/providers/index.ts:258 resolveProvider` 均为唯一正确实现，无第二套选路或重试逻辑。
- 推理认证 `server/src/lib/system-prompt.ts:71 resolveAuth` 与管理面认证 `server/src/middleware/requireAuth.ts:8 requireAuth` 均正确拒绝非法凭证；`server/src/routes/moderation.ts:10-18` 虽然文案不同，但同样执行 `resolveAuth` 并返回 401。
- 凭据脱敏有唯一 console wrapper（`server/src/lib/log-redaction.ts:152-177`）：`redactArg` 先于 `recordConsoleLine` 执行；绕过 console 的 `providerLog` 显式调用 `redactSecrets`（`server/src/lib/server-logs.ts:302`）；并有 `server/src/__tests__/lib/log-redaction.test.ts`、`server/src/__tests__/routes/logs.test.ts` 覆盖。
- `server/src/services/router.ts:486-489` 私有 `setSetting` 会调用 `invalidateRouterSettingsCache()`，`:514-515` 的 DELETE 分支同样失效缓存；因此不存在「私有写入后缓存不失效」的数据错误。外部写 `settings` 只存在 1 秒 TTL 的有界陈旧读（`SETTINGS_CACHE_TTL_MS = 1_000`，`:455`）。

| 观察项 | 现状证据 | 升级为 P0 的触发条件 |
|---|---|---|
| W-01 日志脱敏环与顺序耦合 | `server/src/lib/log-redaction.ts:21` ↔ `server/src/lib/server-logs.ts:38`；`server/src/lib/server-logs.ts:292-302` 依赖 `redactSecrets` 保护绕过 console 的 `providerLog` | 任何拆环改法若移除或绕过 `providerLog` 的脱敏，将直接写入未脱敏凭据到日志库 → 立即升 P0（见第 8 节纠偏） |
| W-02 决策路由配置失效 | `server/src/services/routing-decision.ts:94-99` 恒返回 `null`，`server/src/routes/fallback.ts:22,47,153` 仍暴露配置与状态 | 若业务确认「决策策略」为必需的选路能力，则核心选路业务实际不可用 → 升 P0 |
| W-03 构建产物等价性未证实 | `server/src` 300 个 `.ts` 新于 `server/dist/index.js`（按 mtime，未做内容 diff，见 KI-11） | 若内容 diff 证实线上产物与源码不一致且包含核心链路差异 → 升 P0（部署正确性） |

---

## 4. P1：架构错误、重复实现、严重依赖问题（9 项）

| 排序 | 编号 | 问题与代码证据 | 影响与排序理由 | 对应阶段 |
|---|---|---|---|---|
| 1 | **P1-01** | `server/src/routes/proxy.ts` 充当公共工具中心：13 条 `routes→routes`、2 条反向边 `server/src/lib/inbound-chat.ts:54 → routes/proxy.ts` 与 `server/src/services/url-tokens.ts:3 → routes/proxy.ts`；`server/src/routes/proxy.ts:67-70` 自承为避免循环而重导出 | 破坏分层边界，是 P1-08 两条最危险反向边的直接成因；下沉后其余路由导入即可一次性收敛 | Phase 3 |
| 2 | **P1-02** | 运行时循环依赖 2 组：① `server/src/lib/log-redaction.ts:21` ↔ `server/src/lib/server-logs.ts:38`；② `server/src/services/health.ts:13` → `server/src/services/builtin-model-discovery.ts:10` → `server/src/services/catalog-sync.ts:5-7` → `server/src/services/embeddings.ts:23` / `server/src/services/media.ts:26` → `server/src/services/health.ts:499` | 启动与调用顺序敏感；第 ① 组耦合凭据脱敏（W-01），拆环方案必须按第 8 节纠偏执行 | Phase 4 |
| 3 | **P1-03** | `settings` 双实现与无仓储：`server/src/db/index.ts:348 getSetting` / `:354 setSetting` 与 `server/src/services/router.ts:473 getSetting`（1s TTL 缓存）/ `:486 setSetting` 并存；17 文件直写、64 文件 637 处 `.prepare()` | 缓存归属不清导致外部写存在 1 秒有界陈旧读；是后续所有数据访问治理的前置 | Phase 3 |
| 4 | **P1-04** | 决策路由永久空实现仍在生产热路径：`server/src/services/routing-decision.ts:94-99` 恒返回 `null`，被 `server/src/routes/proxy.ts:2577`、`server/src/routes/anthropic.ts:957`、`server/src/routes/responses.ts:1298` 调用；管理面 `server/src/routes/fallback.ts:22,47,153` 仍暴露配置 | 错误实现仍被引用，核心选路策略配置完全无效（W-02）；每请求一次无效果异步调用 | Phase 1A / 1B |
| 5 | **P1-05** | 恒失败端点 `server/src/routes/keys.ts:565-585`：`:578` 仅允许 `row.platform === 'apinex'`，而 `shared/types.ts:59-139` 已无该平台 | 管理面接口对任何合法 key 恒返回 400，是明确的错误实现 | Phase 1A |
| 6 | **P1-06** | 重复实现：`isAutoModel` ×3（`server/src/routes/proxy.ts:61`、`server/src/routes/anthropic.ts:79`、`server/src/routes/responses.ts:77`）；`stableStringify` ×2（`server/src/lib/tool-validate.ts:56`、`server/src/services/cache.ts:152`）；`quotaContextForRoute` ×2（`server/src/routes/proxy.ts:103`、`server/src/routes/responses.ts:684`）；`requireInferenceAuth` ×2（`server/src/routes/proxy.ts:77`、`server/src/routes/moderation.ts:10`）；`getActiveProfileId` 多处（`server/src/services/profile-models.ts:3`、`server/src/routes/fallback.ts:521`、`server/src/routes/profiles.ts:94,405`） | 同一业务规则多份实现，存在维护漂移风险；`server/src/routes/fallback.ts:522` 与 `server/src/services/profile-models.ts:7-9` 解析语义略有差异（但两者都校验 profile 存在性，未造成已证实的数据错误） | Phase 2 |
| 7 | **P1-07** | 启动引导手工镜像：`server/src/index.ts:33-136` ↔ `desktop/src/server-host.ts:135-215`；`desktop/src/server-host.ts:123-133` 注释 `#949` 自承；历史漏过 `restoreProxySettings()`，现靠 `desktop/src/__tests__/server-host-boot.test.ts:204-231` 文本级护栏 | 单一 boot 来源缺失，新增启动步骤极易在桌面端遗漏；护栏测试依赖源码文本，抽离时须同步改造 | Phase 5 |
| 8 | **P1-08** | 其余反向分层依赖：`lib → services` 14 条（如 `server/src/lib/fallback-loop.ts` 导入 `services/router.ts`、`ratelimit.ts`）、`providers → services` 4 条（`server/src/providers/base.ts:10` 等 → `services/provider-quota.ts`）、`db → lib` 3 条 | 分层边界模糊；`lib` 并非无状态工具层。不阻塞主链路，放在 P1 末尾渐进治理 | Phase 3/4 |
| 9 | **P1-09** | `maskKey` 双实现策略差异：`server/src/routes/premium.ts:19-22`（`length <= 10` 原样返回）与 `server/src/lib/crypto.ts:262-266`（`<5` 或 `<=8` 返回 `****` 系列） | 若非有意的展示差异，则属敏感信息脱敏逻辑重复实现；因无法从代码判定意图（KU-01），排在 P1 末位待确认 | 待 G-02 |

---

## 5. P2：代码冗余、可维护性问题（8 项）

| 排序 | 编号 | 问题与代码证据 | 对应阶段 |
|---|---|---|---|
| 1 | **P2-01** | OpenAPI 声明 4 个不存在的端点：`server/src/docs/openapi.ts:179 '/v1/search'`、`:242 '/v1/search/engines'`、`:279 '/v1/decisions'`、`:352 '/v1/decisions/models'`，及 `tags` `:38-39`；`server/src/routes/*.ts` 无对应处理器 | Phase 1A |
| 2 | **P2-02** | 空注册表与不可达分支：`server/src/lib/search-platforms.ts:6 SEARCH_PLATFORMS = []`、`shared/types.ts:143`、`server/src/services/media-modalities.ts:11-12`；apinex 分支 `server/src/lib/fallback-loop.ts:494-509,1392-1393,1637`、`server/src/services/router.ts:1824`、`server/src/services/ratelimit.ts:1483,1489,1494,1501` | Phase 1B（条件） |
| 3 | **P2-03** | 零引用死模块：`server/src/services/specialist-allowance.ts`（`:6` 依赖已移除的 `nyckel`/`cloudinary`）、`client/src/components/keys/apinex-checkin-notice.tsx`（`:10-16`） | Phase 1A |
| 4 | **P2-04** | 过时测试与文档：`client/src/components/keys/test-models-dialog.test.tsx:79,103,128,157` mock `/api/search/engines`；`docs/en/architecture/00-high-level-index.md:9,40` 与 `docs/zh-cn/architecture/00-high-level-index.md:7,40` 描述约 87 家提供方，与 `shared/types.ts:59-139` 冲突；`docs/architecture.md:1-3` 跳转页指向过时文档（KI-10） | Phase 1A |
| 5 | **P2-05** | 类型级循环 2 组（无运行时风险）：`server/src/providers/base.ts:10` ↔ `server/src/services/provider-quota.ts:4`；`server/src/lib/attempt-trace.ts:20` / `server/src/lib/block-cause.ts:1` → `server/src/lib/fallback-loop.ts`（均为 `import type`） | Phase 4 复查 |
| 6 | **P2-06** | 推理认证 401 文案不一致：`server/src/routes/moderation.ts:10-18` 固定 `'Invalid API key'`，`server/src/routes/proxy.ts:77-85` 使用 `invalidApiKeyMessage(token)`（`server/src/lib/system-prompt.ts:63`）；两者均正确拒绝，仅许可 key 提示不同（KI-02） | Phase 2 |
| 7 | **P2-07** | 构建产物按 mtime 滞后于源码（KI-11）：`server/src` 300 个 `.ts`、`client/src` 54 个文件、`desktop/src`+`server/src` 761 个文件分别新于对应产物；**尚未做内容 diff**，不能断言产物内容必然不同 | Phase 6 验证 |
| 8 | **P2-08** | `hourKey` 重复：`server/src/lib/request-log.ts:12` 与 `server/src/db/migrations/20260628_120000_request_aggregates.ts:24`；历史迁移不可变，前者 `:9-11` 已注释说明原因，仅作冗余记录，不安排改动 | 不安排 |

---

## 6. P3：命名、注释、格式问题（4 项）

| 排序 | 编号 | 问题与代码证据 | 对应阶段 |
|---|---|---|---|
| 1 | **P3-01** | `server/src/routes/analytics.ts:50` 注释引用已删除的 `services/search.ts` | Phase 1A |
| 2 | **P3-02** | `server/src/routes/proxy.ts:67-70` 注释解释 `timingSafeStringEqual` 重导出避循环的临时安排；工具下沉完成后应删除该注释 | Phase 3 |
| 3 | **P3-03** | `server/src/services/scoring.ts:33-34` 注释把 `'decision'` 描述为「决策模型每请求选择预设」，实际 `server/src/services/routing-decision.ts:94-99` 恒返回 `null`；若保留兼容面，注释需标注已停用 | Phase 1A / 1B |
| 4 | **P3-04** | `client/src/pages/KeysPage.tsx:41` 注释以「Decision routing setup guide」举例说明 `?add=<platform>` 用途；若 G-01 批准移除决策面，需更换示例 | Phase 1B（条件） |

> 已排除：`server/src/lib/request-log.ts:9-11` 已明确注释 `hourKey` 重复的原因，无注释缺陷。

---

## 7. 不参与优先级排序的事项

**待业务确认（阻塞对应分级项的执行）**

| 编号 | 事项 | 证据 | 关联 |
|---|---|---|---|
| KU-01 / G-02 | `maskKey` 双实现是否有意区分 | `server/src/routes/premium.ts:19-22`、`server/src/lib/crypto.ts:262-266` | P1-09 |
| KU-02 / G-01 | 是否彻底移除 decision / APINex 兼容面 | `server/src/services/routing-decision.ts:5-10`、`server/src/services/media-modalities.ts:2-9`、`server/src/routes/keys.ts:565` | P1-04、P1-05、P2-02、P3-03、P3-04 |
| KU-03 / G-03 | 历史表 `decision_requests`、`search_requests` 与 modality 标签保留期限 | `server/src/services/media-modalities.ts:2-4`；只读库 39 表中含两表 | P2-02 |

**未执行检查**（见 [`known-issues.md`](known-issues.md) 第 4 节）：全量测试套件、全量源码逐行审阅、运行时状态、仓库外 Python helper / Vault 上游、端到端请求验证。这些不是「问题」，而是认知边界，不得据此编造分级。

---

## 8. 实施方案纠偏（重要）

在本次分级核验中，对真实代码的复核**推翻了** [`implementation-plan.md`](implementation-plan.md) Phase 4 关于 `log-redaction` / `server-logs` 拆环的一处设计：

- **原方案错误**：「`server/src/lib/server-logs.ts` 删除 `:38` 对 `redactSecrets` 的导入，由装配层注册为脱敏后的 sink」，并让 `log-redaction.ts` 通过 `setServerLogSink(fn)` 注入 `recordConsoleLine`。
- **反证**：`server/src/lib/server-logs.ts:292-302` 的 `providerLog` 绕过 console wrapper 直接写库，必须显式调用 `redactSecrets(message)` 脱敏；`server/src/__tests__/routes/logs.test.ts:11,158-164` 覆盖该路径。删除导入会让 `providerLog` 把未脱敏的 provider/model 错误信息写入 `server_logs` 表，触发 W-01 升格为 P0 的安全缺陷。
- **修正方案（已同步到实施方案）**：把纯脱敏函数 `redactSecrets` 抽到零依赖的 `server/src/lib/redact-secrets.ts`；`log-redaction.ts` 与 `server-logs.ts` 均从该模块导入（`log-redaction.ts` 保留 re-export 以兼容 `server/src/__tests__/lib/log-redaction.test.ts:2`）；`log-redaction.ts` 仍保留唯一 console wrapper 与 `recordConsoleLine` 调用；**不引入 `setServerLogSink` 回调**。

---

## 9. 与实施方案的映射

| 阶段 | 处理的分级问题 |
|---|---|
| Phase 0 | 关闭 G-01~G-03，建立测试基线（P0 观察项 W-03 验证） |
| Phase 1A | P1-04（热路径空调用）、P1-05、P2-01、P2-03、P2-04、P3-01、P3-03 |
| Phase 1B（条件） | P1-04（兼容外壳）、P2-02、P3-04 |
| Phase 2 | P1-06、P2-06 |
| Phase 3 | P1-01、P1-03、P2-06 的导入收敛、P3-02 |
| Phase 4 | P1-02（按第 8 节纠偏）、P2-05 复查 |
| Phase 5 | P1-07 |
| Phase 6 | P2-07 验证、文档同步 |
