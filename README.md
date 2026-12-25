<div align="center">

# MyFreeAPI CN

**本地优先的多提供方免费大模型聚合网关 —— 一个 OpenAI 兼容的 `/v1` 端点，聚合国内各家免费 / 免费额度模型。**

</div>

> 本仓库是 [tashfeenahmed/myfreeapi](https://github.com/tashfeenahmed/myfreeapi) 的中文本地化 fork：裁剪海外提供方与检索类服务，接入国内免费额度平台，新增免密钥 helper 通道、声明式配置与「只显示已连接提供方」模式，默认仅监听本机。本文描述仓库当前实际状态；本机日常运维细节见 [README-local.md](README-local.md)。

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

## 免密钥 helper 通道（muse 平台）

`muse` 平台不存任何平台 Key：`MuseHelperProvider` 子进程调用外部 Python helper（`~/workspace/custom-connectors/custom.<slug>/bin/<slug>.py chat <model> <prompt>`），凭据交换在 helper 内部完成。网关模型 ID 形如 `<slug>:<上游模型>`；helper 清单在 `server/src/providers/muse-helper.ts` 的 `HELPERS` 表（qiniu、xfyun-maas、tencent-tokenhub、scnet、volcengine-ark、zhipu、google-gemini、modelscope、nvidia、openrouter、kilo、xkiro、cloudflare、amd-radeon、siliconflow、mistral、voidai、electronhub、requesty、antdigital-maas）。

**新增平台**：helper 接口确认 → `HELPERS` 表加一行 → `config/muse-gateway.json` 的 `models` / `fallback` 各加一条 → `npm run build -w server && bin/stop.sh && bin/start.sh`。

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

## License

MIT（沿袭上游）。感谢上游项目 [tashfeenahmed/myfreeapi](https://github.com/tashfeenahmed/myfreeapi)。
