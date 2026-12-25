# 未解决问题、未验证项与认知盲区

> 本文记录审计中**尚未解决**的问题与**无法确认**的事项，按「代码已证实的问题」「需要业务确认的事项」「未执行的检查」「架构认知盲区」分组。所有条目均未修改代码。

## 1. 代码已证实、尚未修复的问题

| 编号 | 问题 | 证据 | 建议动作 |
|---|---|---|---|
| KI-01 | 重复工具函数未收敛 | `isAutoModel` ×3（`server/src/routes/proxy.ts:61`、`server/src/routes/anthropic.ts:79`、`server/src/routes/responses.ts:77`）；`quotaContextForRoute` ×2（`server/src/routes/proxy.ts:103`、`server/src/routes/responses.ts:684`）；`stableStringify` ×2（`server/src/lib/tool-validate.ts:56`、`server/src/services/cache.ts:152`）；`hourKey` ×2（`server/src/lib/request-log.ts:12`、`server/src/db/migrations/20260628_120000_request_aggregates.ts:24`） | 下沉到 `lib/` 并逐处替换 |
| KI-02 | 两处推理认证 401 文案不一致 | `server/src/routes/proxy.ts:77-85` 使用 `invalidApiKeyMessage(token)`（对 `fla_` 许可 key 给出说明）；`server/src/routes/moderation.ts:10-18` 固定 `'Invalid API key'` | 统一调用 `server/src/lib/system-prompt.ts:63` |
| KI-03 | active profile 解析重复且语义略有差异 | `server/src/services/profile-models.ts:3-10`（`Number.isInteger` + profile 校验）与 `server/src/routes/fallback.ts:521`（`parseInt(...) || null`）；另 `server/src/routes/profiles.ts:94,405` 直接读 `settings` | 统一使用 `getActiveProfileId` |
| KI-04 | `settings` 无统一仓储，且存在两套读取实现 | 17 个文件直接 SQL 读写 `settings`；`server/src/db/index.ts:348 getSetting` / `:354 setSetting` 与 `server/src/services/router.ts:473 getSetting`（带 TTL 缓存）并存；64 个文件 `getDb()`、637 处 `.prepare()` | 以 `db/index.ts` 为唯一入口并补齐缓存失效，长期引入 repository |
| KI-05 | `routes/proxy.ts` 成为事实上的公共工具中心 | 13 条 `routes→routes` 边（详见 [`dependency-map.md`](dependency-map.md) 第 3 节）；`server/src/lib/inbound-chat.ts:54`、`server/src/services/url-tokens.ts:3` 反向导入 `routes/proxy.ts` | 将公共工具下沉至 `lib/` |
| KI-06 | 2 组运行时依赖环 | `server/src/lib/log-redaction.ts:21` ↔ `server/src/lib/server-logs.ts:38`；`services/health.ts` → `builtin-model-discovery.ts` → `catalog-sync.ts` → `embeddings.ts|media.ts` → `health.ts` | 抽离 console tap；将健康回调用化或下沉统计模块 |
| KI-07 | 启动引导手工镜像 | `server/src/index.ts:33-136` ↔ `desktop/src/server-host.ts:135-215`；`desktop/src/server-host.ts:124-133` 注释 `#949` 自承；桌面端缺少 `startDbBackupPump`（`desktop/src/server-host.ts:132`） | 抽取 `createRuntime()`，保留 `server-host-boot.test.ts` 护栏 |
| KI-08 | 决策路由空调用与 OpenAPI 失效路径 | `server/src/services/routing-decision.ts:94` 恒返回 `null`，但 `server/src/routes/proxy.ts:2577`、`server/src/routes/anthropic.ts:957`、`server/src/routes/responses.ts:1298` 仍调用；`server/src/docs/openapi.ts:179,242,279,352` 声明 4 个不存在端点 | 见 [`deprecated-implementations.md`](deprecated-implementations.md) D-01、D-02 |
| KI-09 | 恒失败端点与废弃分支 | `server/src/routes/keys.ts:565-585` 只允许 `apinex`；`server/src/lib/search-platforms.ts:6`、`shared/types.ts:143` 空注册表；`server/src/lib/fallback-loop.ts:494-509,1392,1637`、`server/src/services/router.ts:1824`、`server/src/services/ratelimit.ts:1489,1494,1501` 残留 | 按裁剪策略清理 |
| KI-10 | 既有架构文档与当前代码冲突 | `docs/en/architecture/00-high-level-index.md:9,40`、`docs/zh-cn/architecture/00-high-level-index.md:7,40` 仍描述约 87 家提供方与 Google/Groq/Cerebras/OpenRouter，而 `shared/types.ts:59-139` 已收缩 | 更新文档或明确标注为 upstream 历史文档 |
| KI-11 | 构建产物滞后于源码（按文件修改时间） | `server/src` 有 300 个 `.ts` 比 `server/dist/index.js` 新；`client/src` 有 54 个文件比 `client/dist/index.html` 新；`desktop/src`+`server/src` 有 761 个文件比 `desktop/build/server.mjs` 新 | 重新构建并验证；mtime 受检出/复制影响，尚需内容 diff 确认 |

## 2. 需要业务/人工确认的事项（当前标记「无法确认」）

| 编号 | 事项 | 证据 | 为何无法确认 |
|---|---|---|---|
| KU-01 | `maskKey` 双实现是否为有意区分 | `server/src/routes/premium.ts:19-22`（`length <= 10` 原样返回，否则 `前7…后4`）与 `server/src/lib/crypto.ts:262-266`（`<5` 返回 `****`，`<=8` 返回 `****`+末2位，其余 `前4...后4`） | 两者服务不同对象（许可 key vs 通用 key）且都可能为展示策略，源码无注释说明是否有意 |
| KU-02 | 裁剪后是否计划保留 decision / APINex 兼容面 | `server/src/services/routing-decision.ts:5-10` 注释称保留面板形态；`server/src/services/media-modalities.ts:2-9` 注释称保留字符串以便清理旧行；但 `server/src/routes/keys.ts:565` 端点实际上恒失败 | 无法从代码区分「为存量数据有意保留」与「待清理残留」 |
| KU-03 | 历史表 `decision_requests`、`search_requests` 与 modality 标签的保留期限 | 只读库查询显示两表仍在 `server/data/freeapi.db` 的 39 张表中；`server/src/services/media-modalities.ts:2-4` 注释说明标签用于识别旧行 | 数据保留/迁移策略未在代码中规定 |

## 3. 已执行的静态检查结果（通过）

| 检查 | 结果 | 依据 |
|---|---|---|
| `tsc -p server/tsconfig.json --noEmit` | 0 错误 | 本次复核 |
| `tsc -p client/tsconfig.app.json --noEmit` | 0 错误 | 本次复核 |
| `tsc -p cli/tsconfig.json --noEmit` | 0 错误 | 本次复核 |
| 全仓相对导入解析 | 1239 条中 1237 条解析成功；2 条为 `desktop/src/main.ts:4`、`desktop/src/stats.ts:1` 的 `./server.mjs`（构建产物提供） | [`dependency-map.md`](dependency-map.md) 第 1 节 |
| client / desktop / cli 循环依赖 | 均为 0 | [`dependency-map.md`](dependency-map.md) 第 1 节 |

## 4. 未执行的检查（明确声明）

1. **未运行任何测试套件**：`server/src/__tests__` 434 个测试文件、client 85 个、cli 9 个、desktop 25 个，均未执行；运行时行为、测试通过率、迁移 roundtrip **未验证**。
2. **未逐行审阅全部源码**：`server/src` 278 个非测试 `.ts`（约 69.8k 行）与 `client/src` 162 个非测试文件（约 27k 行）仅做结构、入口、调用链与问题点核查；各 provider 的 quirks、压缩引擎细节、限流参数、60 个 i18n 语言包、`docs/` 190 篇文档、`desktop/` 打包与签名脚本、`.github/workflows` 未逐篇核查。
3. **未验证运行时状态**：进程实际监听端口、当前是否有服务在跑、构建产物与源码的内容级差异、动态加载路径（如 `import()` 字符串拼接）均未验证。
4. **外部依赖不可见**：`providers/muse-helper.ts` 通过子进程调用的 `~/workspace/custom-connectors` 下 Python helper（见 `README-local.md:6-9`）、`config/muse-gateway.json` 对应的上游 Vault 服务、以及根 `data/` 目录（当前不存在，说明 `bin/run.sh` 未在本工作区运行过）均在仓库外，无法确认其真实行为。
5. **未做端到端请求验证**：裁剪后的 `/v1/chat/completions`、`/v1/models`、管理面接口在真实数据库与上游 helper 下的可用性未验证。

## 5. 当前架构认知盲区

- **最大盲区**：本地 Muse 网关的真实运行时行为与上游裁剪策略的业务边界。`Platform` 联合类型已收缩，但代码中仍保留大量旧平台兼容分支；仅靠静态代码无法判定哪些分支是为存量数据库有意保留、哪些是待删除残留。
- **第二盲区**：`server/dist`、`client/dist`、`desktop/build` 产物与当前源码的等价性。按 mtime 判断产物滞后，但未做内容 diff，无法断言线上运行产物是否与本档案描述一致。
- **第三盲区**：既有 `docs/en/architecture/`、`docs/zh-cn/architecture/` 中的深层机制描述（bandit 评分、压缩与流式管线等）与当前源码是否仅在 provider 名单上过时，还是存在更多语义漂移，未逐篇比对。
