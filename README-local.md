# Muse 本地聚合网关（myfreeapi 改造）

唯一入口：`http://127.0.0.1:31415/v1`（OpenAI 兼容，只监听本机）。

各平台真实 Key 在 Muse Secure Vault，不可导出。网关不存任何平台 Key：
新增 keyless 平台 `muse`，子进程调用
`~/workspace/custom-connectors/custom.<slug>/bin/<slug>.py chat <model> <prompt>`，
helper 内部走 surrogate 凭据交换。网关模型 ID 形如 `<slug>:<上游模型>`，
`/v1/models` 里另有友好别名（如 `qiniu-conatus`、`scnet-glm-5.3-flash`）和 `auto`。

## 启动 / 停止

```bash
bin/start.sh   # supervisor 循环，崩溃 3 秒重启（仓库根执行）
bin/stop.sh
tail -f data/gateway.log
```

`bin/run.sh` 前台运行：`PORT=31415 HOST=127.0.0.1`、生产构建
`server/dist/index.js`、`CATALOG_SYNC_DISABLED=1`（关外部目录同步）、
`BUILTIN_MODEL_DISCOVERY=off`、`CONNECTED_PROVIDERS_ONLY=1`（只列已连接服务方，见下）、DB 在 `data/muse-gateway.db`、
声明式配置 `config/muse-gateway.json` 每次启动重apply。

官方 dev 方式：仓库根 `.env`（0600）含 `ENCRYPTION_KEY` 和 `PORT=3001`，
`npm run dev` 会用 3001 起 server+client 前端。常驻入口不用它：
`bin/run.sh` 显式设 `PORT=31415`，dotenv 不覆盖已有环境变量，
所以 API 入口恒为 31415。3001 只是 dev/管理前端端口。

改代码后重建再重启：

```bash
npm run build -w server && bin/stop.sh && bin/start.sh
```

## 调用

本地 token 在 `data/local-token`（0600），是网关 unified key：

```bash
TOKEN=$(cat data/local-token)
curl http://127.0.0.1:31415/v1/models -H "Authorization: Bearer $TOKEN"
curl http://127.0.0.1:31415/v1/chat/completions \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"你好"}]}'
```

`model:"auto"` 按下面优先级路由，限流/失败自动转移下一家（网关 fallback 机制，
冷却按模型计）。也可指定友好别名或 `<slug>:<上游模型>`。

## 只保留已连接服务方

默认关闭（用户 2026-12-21 指定）：不设 env 显示全部提供方，别的机器
clone 后直接在密钥页加 Key，`.env` 什么都不用加。设
`CONNECTED_PROVIDERS_ONLY=1` 才只列已连接：`/v1/models` 只列已有启用
Key 的模型（上游种子目录的 no_key 模型不出现），面板 Keys 页只显示已
配置服务方（未配置提供方的添加 chips、「添加更多提供方」入口、添加
密钥的平台选择器都隐藏未配置项），模型页只显示已连接模型。云电脑网关
由 `bin/run.sh` 显式设 `=1` 保持只显示已连接。provider 代码不删，
以后加平台改 `config/muse-gateway.json` 即可。
七牛云 Conatus 是本地新增提供方（上游目录没有）：默认模式下密钥页直接选
七牛云 填 Key（Base URL `https://api.qnaigc.com/v1`，
模型 `qiniu/conatus-free`，实名每日 1 亿 Token 免费、活动至 2026-12-31）。
蚂蚁数科 DTMaaS 同为本地新增提供方：密钥页选 蚂蚁数科 填
Token Plan 专属 Key（Base URL `https://maas-api.antdigital.com/v1`，
免费版 100 次 Prompt / 5 小时、每周 1,000 次，按调用次数而非 Token 扣减；
种子模型 `LingDT-2.6-flash`、`Ling-2.6-1T`、`qwen3.6-plus`、
`qwen3.5-plus`、`deepseek-v4-flash`、`kimi-k2.5`、`MiniMax-M2.5`。
注意：通用 `sk-` 按量付费 Key 不能抵扣 Token Plan 额度，且模型清单以
`GET /compatible-mode/v1/models` 当日返回为准）。
天翼 AI（TeleAI，中国电信星辰 MaaS）同为本地新增提供方：密钥页选 天翼AI
填 API Key（Base URL `https://api-maas.teleai.com.cn/v1`，
实名订阅后每模型免费试用约 1 亿 token、约 3 个月、5 QPS。
种子模型 `TeleChat3-438B-A24B`、`Xing4.1-Preview`（1M 上下文）、
`Xing4.0-29B-A4B`、`Xing4.0-29B-Intent`（不支持工具调用）。
注意：模型 ID 区分大小写，填错报 `no available worker`）。
超算互联网（SCNet，国家超算互联网综合服务平台）同为本地新增提供方：
密钥页选 超算互联网 填 API Key（Base URL `https://api.scnet.cn/api/llm/v1`，
控制台 scnet.cn 获取，Bearer 鉴权、标准 OpenAI 兼容格式。
种子模型 `GLM-5.3-Flash`（1M 上下文、支持工具调用）。
注意：与 muse 免密钥路由的 `scnet:` 助手脚本是两套独立通道，
互不影响）。
讯飞星辰 MaaS 同为本地新增提供方：密钥页选 讯飞星辰 填 API Key
（Base URL `https://maas-api.cn-huabei-1.xf-yun.com/v2`，控制台
xingchen.xfyun.cn，与 讯飞星火 的 spark-api-open 是不同平台、Key 不通用。
种子模型 `spark-x2.6`，上下文 262144。
注意：免费额度绑定订单，2026-12-21 起连续 403（无有效订单/配额不足），
恢复前别当兜底。与 muse 免密钥路由的 `xfyun-maas:` 助手脚本是两套独立通道）。
腾讯云 TokenHub（广州站）同为本地新增提供方：密钥页选 腾讯云TokenHub 填
API Key（Base URL `https://tokenhub.tencentmaas.com/v1`，免费额度至
2027-12-18。种子模型 `deepseek-v4.1-flash-1214`、`hy4-flash`，上下文均
262144。与 muse 免密钥路由的 `tencent-tokenhub:` 助手脚本是两套独立通道）。
硅基流动中国站同为本地新增提供方：密钥页选 硅基流动中国站 填 Key
（Base URL `https://api.siliconflow.cn/v1`。已有 硅基流动 平台指向国际站
api.siliconflow.com，两边账号/Key 不通用，实测 .cn 无 Key 返回 401
"Token is invalid"。种子模型 `Qwen/Qwen3-8B`，上下文 131072）。
阿里云百炼同为本地新增提供方：密钥页选 阿里云百炼 填 DashScope API Key
（Base URL 用通用域名
`https://dashscope.aliyuncs.com/compatible-mode/v1`，
OpenAI 兼容格式。注意 Key 与域名必须同地域（cn-beijing），跨地域混用直接失败。
种子模型含免费额度 `qwen4-max`、`glm-5.4`、`kimi-k3.1-pro`、`deepseek-v4.1-flash-1214`、`qwen4-35b-a3b`（各1M，2026-12-25实测）及 `qwen-max`、`qwen-plus`、`qwen-turbo`、`qwen-flash`、`deepseek-v3.2`，
与 dashscope.aliyuncs.com 通用同一套模型 ID；导入 .env 时识别
`DASHSCOPE_API_KEY` / `BAILIAN_API_KEY` 前缀）。
注意：`config/muse-gateway.json` keys 里的 bailian 条目目前是占位 key
（sk-REPLACE_WITH_DASHSCOPE_KEY）。声明式配置每次启动按 (platform,label)
upsert 并覆盖密钥（server/src/services/declarative-config.ts），所以真实
DashScope key 必须写进 config 后重启；只在 Keys 页 UI 里替换，重启会被
占位值回写覆盖。种子模型分两批迁移：20261221_000008（通用目录）与
20261225_000001（免费额度 qwen4-max 等）。

已连接服务方（以 `config/muse-gateway.json` 为准，2026-12-25 起收敛为
10 个 muse 模型，见下「路由顺序」）+ bailian（keys 里目前是占位 key，
未换真实 DashScope key 前其目录模型不可路由）。`/v1/models` = 已连接模型
+ auto/fusion/claude 三个别名，具体条数以运行实例为准。
google-gemini、nvidia、kilo、xkiro、openrouter、cloudflare、amd-radeon、
requesty、voidai、electronhub、mistral 等助手脚本仍在
`server/src/providers/muse-helper.ts` 的 HELPERS 表，随时可在 config 的
models/fallback 里加回。

## 路由顺序（config/muse-gateway.json，2026-12-25 起 10 条）

1. qiniu:qiniu/conatus-free
2. xfyun-maas:spark-x2.6
3. tencent-tokenhub:deepseek-v4.1-flash-1214
4. tencent-tokenhub:hy4-flash
5. scnet:GLM-5.3-Flash
6. zhipu:glm-4.5-flash
7. modelscope:Qwen/Qwen3.8-Flash-Next
8. volcengine-ark:deepseek-v4-flash-ga
9. siliconflow:Qwen/Qwen3-8B
10. antdigital-maas:ling-3.1-flash

只含已验证免费/免费额度模型，10 个全部 `supportsTools: true`。
火山方舟状态未确认，排第 8；蚂蚁数科 ling-3.1-flash 末位兜底
（仅 1000 Credits，2027-01-22 到期）。

## 加平台

1. 确认 helper 存在且接口为 `chat <model> <prompt> [--system] [--max-tokens]`。
2. 在 `server/src/providers/muse-helper.ts` 的 `HELPERS` 表加一行
   （slug、脚本相对路径、是否支持 `--system`）。
3. 在 `config/muse-gateway.json` 的 `models` 和 `fallback` 各加一条，
   `modelId` 为 `<slug>:<上游模型>`，fallback priority 决定顺序。
4. `npm run build -w server && bin/stop.sh && bin/start.sh`。

## 限制

- helper 只收 system + 单 prompt：多轮历史拍平成带角色标签的 transcript，
  图片内容只取文本。
- tool calling（2026-12-21 起支持，模拟实现）：10 个模型在
  `config/muse-gateway.json` 里声明 `supportsTools: true`，否则路由层对
  带 tools 的请求直接 422 `no_tools_model`。helper 无原生 tools 参数，
  `muse-helper.ts` 把 tools 定义注入 system prompt，要求模型需要调用时只
  输出 `{"tool_calls":[{"name":...,"arguments":{...}}]}`，解析后转 OpenAI
  `tool_calls` + `finish_reason=tool_calls`（含 stream delta）；解析兜底走
  `server/src/lib/tool-call-rescue.ts` 的内联方言。assistant 的 tool_calls
  和 `role=tool` 结果拍平时保留为文本，模型能续轮。`tool_choice`
  支持 auto/none/required/指定函数。限制：模拟依赖模型守格式，弱模型
  （如 1.7B/8B 小模型）可能不调工具或参数不合 schema，auto 路由优先
  七牛/讯飞/腾讯等强模型；参数只做工具名白名单校验，不做 schema 校验。
- stream 是整段跑完后一次性吐出，不是真流式。
- max_tokens 默认 4096、下限 1024（推理模型防空 content），空回复自动放大重试一次。
- helper 401/403 映射为 502，避免网关把模型冷却 24 小时；429/402 原样保留冷却。
- `/v1/models`：`CONNECTED_PROVIDERS_ONLY=1`（bin/run.sh 默认）只列已连接
  模型（config 声明的 muse 模型 + 已配 Key 平台的目录模型）与
  auto/fusion/claude 别名；不设该 env 才会列出上游种子目录全部模型，
  其中 `no_key` 模型不可路由。

## 仅本地访问（2026-12-21）

公网访问已取消，唯一入口 `http://127.0.0.1:31415/v1`。
Cloudflare Worker / 域名 / KV、Pinggy 隧道及对应脚本（`bin/tunnel-*`、`fixed-domain/`）已删除。
看门狗 hook myfreeapi-gateway-watch 保留，只管本地网关。

## 代码仓库与维护

- 代码仓库：GitHub 私人仓库 https://github.com/wml1994/MyFreeAPI
  （remote origin；2026-12-25 由 wml1994/MyFreeAPI_CN 改名。上游
  tashfeenahmed/myfreeapi 不再保留 remote，需要时手动添加）。
  直接 git push 推 main（本机直连 github.com 可能不通，需走本地代理）。
  早先的 Muse GitHub 连接器 snapshot push（单次上限 2000 文件 / 16 MiB、
  不支持二进制、不带 Git 历史）已弃用。
- Codeup 仓库 https://codeup.aliyun.com/692e4607f3eec50950f6b6ce/MyFreeAPI.git
  未通：SSH 被云电脑出网代理挡，保险库令牌只能 Bearer 头发出、
  Codeup git 只认 Basic，实测 401。令牌保留在保险库 custom.codeup。
- 以后改动流程：本地改完先验证网关（/v1/models、chat auto），再 commit、
  git push 到 origin main（走本地代理）。不要把任何令牌写进 remote URL 或文件。
- 架构档案：`docs/architecture/`（overview / module-boundaries /
  dependency-map / data-flow / architecture-decisions /
  deprecated-implementations / known-issues / implementation-plan /
  issue-prioritization，2026-12-25 建档）。涉及架构的改动同步更新对应文档。
- 绝不进仓库：.env、data/、data/local-token、ENCRYPTION_KEY、任何平台 Key。
  提交前核对 `git status` 暂存清单。

## 别的机器安装和使用

前提：Node.js >= 20.18。Windows 没装 Node 可用 mamba：`mamba install -c conda-forge nodejs`，装完重开终端，`node -v`、`npm -v` 验证。

```bash
git clone https://github.com/wml1994/MyFreeAPI.git
cd MyFreeAPI
npm install
ENCRYPTION_KEY="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
printf "ENCRYPTION_KEY=%s\nPORT=31415\n" "$ENCRYPTION_KEY" > .env
npm run build
npm run start -w server
```

注意：根目录没有 `start` 脚本，不要 `npm start`；启动命令是 `npm run start -w server`。

使用：
1. 浏览器开 http://127.0.0.1:31415 ，首次进面板按提示设管理员/统一 Key。
2. Keys 页添加各平台 API Key（云电脑那台的 muse 免密钥模型走 Muse 保险库 helper，别的机器没有，必须自己加 Key；只加免费/免费额度模型对应的平台）。
3. 客户端配置：Base URL `http://127.0.0.1:31415/v1`，API Key 填面板统一 Key，Model 填 `auto`（自动路由+失败转移）或面板模型列表里的具体模型名。
4. 测试：面板 Playground 发一句，或 curl：
   `curl http://127.0.0.1:31415/v1/models -H "Authorization: Bearer <统一Key>"`
5. 模型拒绝测试请求时：先看面板里该 Key 的状态和报错原文，常见为 Key 填错平台、模型未开通免费额度、额度耗尽/限流；换一个已加 Key 的模型测，确认是单模型问题还是网关问题。
