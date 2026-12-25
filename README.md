<div align="center">

# MyFreeAPI CN

**本地优先的多提供方免费大模型聚合网关 —— 一个 OpenAI 兼容的 `/v1` 端点，聚合国内各家免费 / 免费额度模型。**

</div>

> 本仓库是 [tashfeenahmed/myfreeapi](https://github.com/tashfeenahmed/myfreeapi) 的中文本地化 fork：裁剪海外提供方与检索类服务，接入国内免费额度平台，新增免密钥 helper 通道、声明式配置与「只显示已连接提供方」模式，默认仅监听本机。本文描述仓库当前实际状态；本机日常运维细节见 [README-local.md](README-local.md)。

## 核心能力

- **OpenAI 兼容 API**：`/v1/chat/completions`、`/v1/models` 等，客户端零改造接入；另有 Anthropic、Gemini、Ollama 等协议线（`server/src/routes/`）。
- **优先级路由 + 失败转移**：`model: "auto"` 按 `config/muse-gateway.json` 的 `fallback` 顺序逐家尝试，限流 / 失败自动冷却并转移到下一家。
- **密钥加密存储**：所有平台 Key 加密落库（`ENCRYPTION_KEY`），面板 Keys 页统一管理，支持 `.env` / auth JSON 导入识别（`server/src/lib/key-parser.ts`）。
- **tool calling（模拟实现）**：无原生 tools 参数的模型，通过 system prompt 注入 + 输出解析转成标准 `tool_calls`（`server/src/providers/muse-helper.ts`、`server/src/lib/tool-call-rescue.ts`）；`config` 里未声明 `supportsTools: true` 的模型对带 tools 的请求返回 422。
- **声明式配置**：`config/muse-gateway.json` 每次启动重新 apply（keys / models / fallback / routing），见 `server/src/services/declarative-config.ts`。注意：keys 条目按 (platform, label) upsert 会**覆盖密钥**，真实 Key 必须写进配置文件，只改面板 UI 重启后会被回写。
- **Web 面板**：Keys、模型、Playground、分析页（平台名统一中文显示）。

## 技术栈与目录

| 模块 | 技术 | 说明 |
| --- | --- | --- |
| `server/` | Express 5 + TypeScript ESM + SQLite（better-sqlite3） | 网关本体，业务逻辑单一来源（`services/router.ts`、`lib/fallback-loop.ts`、`services/model-listing.ts`、`providers/index.ts`） |
| `client/` | React 19 + Vite 8 + TanStack Query + Tailwind 4 | 管理面板 |
| `cli/` | 纯 Node TypeScript | 命令行工具 |
| `shared/` | TypeScript | 前后端共享类型 |
| `desktop/` | Electron（esbuild 打包 server 进 `desktop/build/server.mjs`） | 桌面版，31415+ 端口扫描 |

**三个运行入口共用 `server/src`**：独立启动（dev 默认 3001）、本地常驻网关 `bin/run.sh`（31415）、Electron 宿主（`desktop/src/server-host.ts`）。

## 快速开始（其他机器）

前提：Node.js >= 20.18，npm >= 10。

```bash
git clone https://github.com/wml1994/MyFreeAPI.git
cd MyFreeAPI
npm install
ENCRYPTION_KEY="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
printf "ENCRYPTION_KEY=%s\nPORT=31415\n" "$ENCRYPTION_KEY" > .env
npm run build
npm run start -w server   # 注意：根目录没有 npm start 脚本
```

1. 浏览器打开 `http://127.0.0.1:31415`，首次进入按提示设置管理员 / 统一 Key。
2. Keys 页添加各平台 API Key（只加免费 / 免费额度模型对应的平台）。
3. 客户端配置：Base URL `http://127.0.0.1:31415/v1`，API Key 填面板统一 Key，Model 填 `auto` 或具体模型名。

开发模式：`npm run dev`（server 3001 + client 前端热更新），`.env` 需含 `ENCRYPTION_KEY`。

## 常驻运行

```bash
bin/start.sh   # supervisor 循环，崩溃 3 秒重启
bin/stop.sh
tail -f data/gateway.log
# 改代码后：npm run build -w server && bin/stop.sh && bin/start.sh
```

`bin/run.sh` 固定 `PORT=31415 HOST=127.0.0.1 NODE_ENV=production`，DB 在 `data/muse-gateway.db`，并设置 `CATALOG_SYNC_DISABLED=1`（关外部目录同步）、`BUILTIN_MODEL_DISCOVERY=off`、`CONNECTED_PROVIDERS_ONLY=1`（只列已配置 Key 的提供方与模型）。

## 内置提供方

全部在 `server/src/providers/index.ts` 注册，免费额度要点来自代码内注释：

| 平台 ID | 名称 | Base URL | 免费额度要点 |
| --- | --- | --- | --- |
| `qiniu` | 七牛云 | `https://api.qnaigc.com/v1` | 实名每日 1 亿 Token（活动至 2026-12-31） |
| `xfyun` | 讯飞星火 | `https://spark-api-open.xf-yun.com/v1` | Lite 模型免费 |
| `tokenhub` | 腾讯云TokenHub | `https://tokenhub.tencentmaas.com/v1` | 免费额度至 2027-12-18 |
| `scnet` | 超算互联网 | `https://api.scnet.cn/api/llm/v1` | 实名注册送免费额度 |
| `zhipu` | 智谱 | 专用适配器（`providers/zhipu.ts`） | GLM-4.5-Flash 免费 |
| `modelscope` | 魔搭社区 | `https://api-inference.modelscope.cn/v1` | 绑定账号后免费额度 |
| `volcengine` | 火山方舟 | `https://ark.cn-beijing.volces.com/api/v3` | 每模型每日 2M Token 奖励额度 |
| `siliconflow` | 硅基流动（国际站） | `https://api.siliconflow.com/v1` | 注册送额度；免费生图 / TTS |
| `siliconflowcn` | 硅基流动中国站 | `https://api.siliconflow.cn/v1` | 与国际站账号 / Key 不通用 |
| `antdigital` | 蚂蚁数科 DTMaaS | `https://maas-api.antdigital.com/v1` | Token Plan 100 次 / 5 小时、每周 1,000 次（需专属 Key） |
| `teleai` | 天翼AI | `https://api-maas.teleai.com.cn/v1` | 每模型约 1 亿 Token 试用（约 3 个月、5 QPS，模型 ID 区分大小写） |
| `xfmaas` | 讯飞星辰 MaaS | `https://maas-api.cn-huabei-1.xf-yun.com/v2` | 免费额度绑定订单；2026-12-21 起 403，恢复前勿当兜底 |
| `bailian` | 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | 免费额度模型 `qwen4-max` 等（各 1M，2026-12-25 实测）；Key 与 cn-beijing 地域绑定 |
| `qianfan` | 百度千帆 | `https://qianfan.baidubce.com/v2` | ERNIE-Speed/Lite/Tiny 按量免费（限速不限额） |
| `longcat` | 龙猫 | `https://api.longcat.chat/openai/v1` | 每日免费额度（邮箱注册即可） |
| `ollama` | Ollama Cloud | `https://ollama.com/v1` | Free 档：1 并发、按 GPU 时长计费 |
| `custom` | 自定义 | 用户填写 | 任意 OpenAI 兼容端点 |

## 免密钥 helper 通道（muse 平台）

`muse` 平台不存任何平台 Key：`MuseHelperProvider` 子进程调用外部 Python helper（`~/workspace/custom-connectors/custom.<slug>/bin/<slug>.py chat <model> <prompt>`），凭据交换在 helper 内部完成。网关模型 ID 形如 `<slug>:<上游模型>`；helper 清单在 `server/src/providers/muse-helper.ts` 的 `HELPERS` 表（qiniu、xfyun-maas、tencent-tokenhub、scnet、volcengine-ark、zhipu、google-gemini、modelscope、nvidia、openrouter、kilo、xkiro、cloudflare、amd-radeon、siliconflow、mistral、voidai、electronhub、requesty、antdigital-maas）。

**新增平台**：helper 接口确认 → `HELPERS` 表加一行 → `config/muse-gateway.json` 的 `models` / `fallback` 各加一条 → `npm run build -w server && bin/stop.sh && bin/start.sh`。

## 模型路由与别名

`auto` 默认链（`config/muse-gateway.json`，10 条，全部 `supportsTools: true`）：

1. `qiniu:qiniu/conatus-free`
2. `xfyun-maas:spark-x2.6`
3. `tencent-tokenhub:deepseek-v4.1-flash-1214`
4. `tencent-tokenhub:hy4-flash`
5. `scnet:GLM-5.3-Flash`
6. `zhipu:glm-4.5-flash`
7. `modelscope:Qwen/Qwen3.8-Flash-Next`
8. `volcengine-ark:deepseek-v4-flash-ga`
9. `siliconflow:Qwen/Qwen3-8B`
10. `antdigital-maas:ling-3.1-flash`（末位兜底）

内置别名：`auto` / `fusion` / `auto:<链名>`（`server/src/services/model-listing.ts`）。`CONNECTED_PROVIDERS_ONLY=1` 时 `/v1/models` 只列已配置 Key 的模型；不设该环境变量则列出目录内全部模型（`no_key` 模型不可路由）。

## 已知限制

- helper 通道只收 system + 单 prompt：多轮历史拍平成带角色标签的 transcript，图片内容只取文本。
- tool calling 依赖模型守输出格式，弱模型可能不调工具或参数不合 schema；参数只做工具名白名单校验。
- 流式输出是整段生成后一次性吐出，不是真流式。
- max_tokens 默认 4096、下限 1024；空回复自动放大重试一次。
- helper 的 401/403 映射为 502，避免网关把模型冷却 24 小时；429/402 原样保留冷却。

## 架构文档

`docs/architecture/`：overview、module-boundaries、dependency-map、data-flow、architecture-decisions、deprecated-implementations、known-issues、implementation-plan、issue-prioritization。所有条目附 `文件:行号` 证据；涉及架构的改动请同步更新对应文档。

## 安全红线

绝不进仓库：`.env`、`data/`（DB、密钥、token）、`ENCRYPTION_KEY`、任何平台 Key。提交前核对 `git status` 暂存清单。

## 与上游的差异

- 移除海外提供方与 search / decision 服务（OpenAPI 已同步清理幻影端点）。
- 新增国内提供方、`muse` 免密钥平台、`CONNECTED_PROVIDERS_ONLY` 模式、声明式配置。
- 仅保留简体中文 README（原多语言翻译已删除）。
- 公网访问已取消：唯一入口 `http://127.0.0.1:31415`，隧道相关脚本已删除。

## License

MIT（沿袭上游）。感谢上游项目 [tashfeenahmed/myfreeapi](https://github.com/tashfeenahmed/myfreeapi)。
