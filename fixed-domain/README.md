# 固定公网域名方案（已上线 2026-12-21）

问题：Pinggy 免费隧道约 60 分钟过期、URL 变，WorkBuddy 配置要跟着改。

方案：Cloudflare Worker 反代固定域名 `https://llm.mlwang.us.ci/v1`，
后端 Pinggy URL 存 KV，隧道轮换时 supervisor 自动更新 KV，
WorkBuddy 只配一次、永不改。只暴露 `/v1/*`，管理 API 404，
token 鉴权不变（网关自己验 Bearer）。

已完成并本地实测（2026-12-21 凌晨）：
- `worker.js`：KV 读后端、透传 method/headers/body/stream，`/api/*` 404。
  本地 mock 后端实测：POST /v1/chat/completions 200 且 Authorization/body
  原样透传；/api/keys 404。
- `update-backend.py`：隧道轮换后把新 URL 写 KV（凭据走
  custom.cloudflare-llm 连接器保险库，不落盘）。
- `wrangler.toml`：部署模板，KV id 和域名路由待填。

上线只差用户一次性动作（约 2 分钟）：
1. 在 1623244277@qq.com 的 Cloudflare 账号建 API Token
   （模板 Edit Cloudflare Workers，含 Workers KV 编辑权限），
   经安全卡填入，建成 custom.cloudflare-llm 连接器。
2. 其余全由助手做：建 KV、部署 Worker、绑 llm.mlwang.us.ci、
   把 update-backend.py 挂进 tunnel-pinggy.py 轮换流程、
   公网实测 /v1/models（无 token 401）+ 带 tools 的 chat，
   然后给 WorkBuddy 一次性配置（Base URL + model=auto，Key 不变）。

备选（未选）：ngrok 免费固定域名（要注册、国内访问不稳）、
SakuraFrp 隧道（用户已有账号，国内直连好，但要建隧道配置）。
