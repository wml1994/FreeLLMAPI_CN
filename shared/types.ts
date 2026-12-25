// ---- Platform & Model Types ----

/** How the global outbound proxy URL is interpreted. Per-key proxies always
 * use the traditional forward-proxy transport. */
export type ProxyMode = 'forward' | 'fetch-relay';

/** A model declared beside a custom endpoint in an import file (#382). A
 *  capability flag is present only when the paste declared it via a trailing
 *  -TOOLS / -VISION suffix. */
export interface ImportModelEntry {
  id: string;
  supportsTools?: boolean;
  supportsVision?: boolean;
}

export interface PreviewKey {
  keyName: string;
  keyValue: string;
  detectedPlatform: string | null;
  prefix: string;
  /** Custom endpoints only: the upstream URL the export file carried (#687). */
  baseUrl?: string;
  /** Custom endpoints only: models to register alongside the key (#382). */
  models?: ImportModelEntry[];
  isDuplicate?: boolean;
}

export interface ImportKey {
  keyName: string;
  keyValue: string;
  platform: string;
  baseUrl?: string;
  models?: ImportModelEntry[];
}

export interface PreviewResponse {
  keys: PreviewKey[];
  total: number;
  skipped: string[];
  duplicates: number;
}

export interface ImportSelectedResponse {
  imported: number;
  skipped: string[];
  errors: Array<{ key: string; error: string }>;
  total: number;
  /** Models registered for imported custom endpoints (#382). */
  modelsRegistered: number;
}

// Active platforms — must match server/src/providers/index.ts and
// server/src/routes/keys.ts PLATFORMS allowlist.
// Moonshot and MiniMax direct integrations were dropped in migrateModelsV4
// (see server/src/db/index.ts). HuggingFace was dropped in V4 and re-added
// in V13 via the router.huggingface.co Inference Providers meta-router.
// SambaNova was dropped in V23 (free tier permanently retired — 402
// "payment method required" once the one-time $5 trial credit lapses).
export type Platform =
  // Zhipu (Z.ai / bigmodel.cn, 智谱) — OpenAI-compatible. ZhipuProvider adds
  // console autodetect: the domestic open.bigmodel.cn host is the default, and
  // a key it rejects is re-probed against the global api.z.ai host.
  | 'zhipu'
  // ModelScope (魔搭社区, Alibaba) — OpenAI-compatible inference API
  // (api-inference.modelscope.cn/v1). Calls only work after the ModelScope
  // account is bound to an Alibaba Cloud CHINA-site (cn) account with Chinese
  // real-name verification. See providers/modelscope.ts and #581.
  | 'modelscope'
  // SiliconFlow (硅基流动) — OpenAI-compatible (api.siliconflow.com/v1).
  // Chinese company, international host; registered for its FREE
  // generative-media models routed via services/media.ts; chat supported too.
  | 'siliconflow'
  // SiliconFlow China site (硅基流动中国站) — OpenAI-compatible
  // (https://api.siliconflow.cn/v1). Separate account/key namespace from the
  // international 'siliconflow' platform above.
  | 'siliconflowcn'
  // ── Chinese domestic providers (#922/#923/#924) ────────────────────────────
  // All of these need Chinese real-name verification (实名认证) on the cloud
  // account before a key will serve traffic. LongCat is the exception worth
  // knowing: its platform accepts an email signup from outside mainland China.
  //
  // Baidu Qianfan (百度千帆) — OpenAI-compatible (https://qianfan.baidubce.com/v2).
  // The ERNIE-Speed / ERNIE-Lite / ERNIE-Tiny series are free indefinitely via
  // pay-as-you-go billing rather than a token pool.
  | 'qianfan'
  // Volcengine Ark (火山方舟, ByteDance) — OpenAI-compatible
  // (https://ark.cn-beijing.volces.com/api/v3). Individual developers get a
  // RECURRING daily per-model free reward quota (2M tokens/day/model).
  | 'volcengine'
  // LongCat (Meituan / 美团) — OpenAI-compatible
  // (https://api.longcat.chat/openai/v1). Free tier is daily.
  | 'longcat'
  // iFlytek Spark (讯飞星火) — OpenAI-compatible
  // (https://spark-api-open.xf-yun.com/v1), Bearer auth using the console
  // APIPassword. The Lite model is documented as free to call.
  | 'xfyun'
  // Qiniu Conatus (七牛云) — OpenAI-compatible (https://api.qnaigc.com/v1).
  // Real-name accounts get 100M free tokens/day on qiniu/conatus-free.
  | 'qiniu'
  // Ant Digital DTMaaS (蚂蚁数科大模型服务平台) — OpenAI-compatible
  // (https://maas-api.antdigital.com/v1), Bearer sk-... API key. The free
  // Token Plan tier allows 100 prompts / 5 hours (1,000/week).
  | 'antdigital'
  // 天翼 AI 开放平台 (TeleAI, 中国电信星辰 MaaS) — OpenAI-compatible
  // (https://api-maas.teleai.com.cn/v1), Bearer API key. Each subscribed model
  // carries a no-threshold trial grant of ~100M tokens (~3 months, 5 QPS).
  | 'teleai'
  // 超算互联网 (SCNet, 国家超算互联网综合服务平台) — OpenAI-compatible
  // (https://api.scnet.cn/api/llm/v1), Bearer API key from the SCNet console.
  // Model ids are the console catalog ids (e.g. GLM-5.3-Flash); the muse
  // helper route reuses the "scnet" slug for keyless vault helpers, which
  // never collides with this platform id.
  | 'scnet'
  // iFlytek Xingchen MaaS (讯飞星辰 MaaS) — OpenAI-compatible
  // (https://maas-api.cn-huabei-1.xf-yun.com/v2). A separate platform from
  // 'xfyun' (different console and key namespace).
  | 'xfmaas'
  // Tencent Cloud TokenHub (腾讯云 TokenHub, 广州站) — OpenAI-compatible
  // (https://tokenhub.tencentmaas.com/v1). Free quota through 2027-12-18.
  | 'tokenhub'
  // Aliyun Bailian (阿里云百炼, Model Studio) — OpenAI-compatible via the
  // workspace-scoped dedicated host
  // (https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1).
  // Standard DashScope API keys (sk-...); a key only works against a host in
  // its own region. Model ids are the standard Bailian roster (qwen-plus,
  // deepseek-v3.2, ...).
  | 'bailian'
  // Ollama Cloud — OpenAI-compatible subscription cloud endpoint
  // (https://ollama.com/v1). Free plan: 1 concurrent model, 5h session caps,
  // GPU-time-based quota; catalog rows are filtered to confirmed-Free entries.
  | 'ollama'
  // User-configured OpenAI-compatible endpoint (llama.cpp, LM Studio, vLLM,
  // Ollama, any base_url). The endpoint URL lives on the api_keys row; see #117.
  // Muse local helper route: keyless shell over ~/workspace/custom-connectors helpers.
  | 'muse'
  | 'custom';

/** Platforms whose keys serve web search (POST /v1/search and the agents'
 *  web_search tools), never chat. Search engine rows arrive through the
 *  catalog's `searchEngines` registry. The server keeps its own runtime copy in
 *  server/src/lib/search-platforms.ts (shared is type-only on the server). */
export const SEARCH_PLATFORMS = [] as const;
export type SearchPlatform = (typeof SEARCH_PLATFORMS)[number];

export function isSearchPlatform(platform: string): platform is SearchPlatform {
  return (SEARCH_PLATFORMS as readonly string[]).includes(platform);
}

export interface Model {
  id: number;
  platform: Platform;
  modelId: string;
  displayName: string;
  intelligenceRank: number;
  speedRank: number;
  sizeLabel: string;
  rpmLimit: number | null;
  rpdLimit: number | null;
  tpmLimit: number | null;
  tpdLimit: number | null;
  monthlyTokenBudget: string;
  contextWindow: number | null;
  enabled: boolean;
  supportsVision: boolean;
  supportsTools: boolean;
  /** 'discovered': fetched from a built-in provider's own /models because the
   *  catalog carries no models for it (#1348). */
  source?: 'catalog' | 'custom' | 'discovered';
  keyId?: number | null;
  endpointScope?: string | null;
}

// ---- Quirks ----
// Structured, reusable notes about catalog models. One quirk is applied to many
// models via selector parameters (see quirk_targets / services/quirks.ts).
export type QuirkSeverity = 'info' | 'warning' | 'blocker';

export interface Quirk {
  slug: string;
  title: string;
  body: string;
  severity: QuirkSeverity;
}

export interface QuirkTarget {
  platform: Platform | null;
  modelGlob: string | null;
}

export interface ModelListRow {
  platform: string;
  model_id: string;
  display_name: string;
  context_window: number | null;
  // 1 when the catalog row is enabled. 1 when an enabled key can serve it
  // (enabled AND a matching enabled api_key exists). SQLite returns 0/1.
  enabled: number;
  available: number;
}

export type KeyStatus = 'healthy' | 'rate_limited' | 'invalid' | 'error' | 'unknown';

export interface ApiKeyModel {
  id: number;
  kind: 'chat' | 'embedding' | 'image' | 'audio' | 'transcription' | 'search' | 'decision';
  modelId: string;
  displayName: string;
  family?: string | null;
}

/** An active rate-limit cooldown on one model for a key. A key can be healthy
 *  and enabled yet still skipped by the router because of these. */
export interface ApiKeyCooldown {
  modelId: string;
  /** Why this route is benched; 'checkin' means APINex daily website visit required. */
  source?: 'heuristic' | 'authoritative' | 'credit' | 'tier' | 'checkin';
  expiresAtMs: number;
  remainingMs: number;
}

/** What a key's healthy verdict rests on (#1516, display-only). See
 *  `ApiKey.verificationBasis`. */
export type KeyVerificationBasis = 'models_only' | 'inference_verified';

export interface ApiKey {
  id: number;
  platform: Platform;
  label: string;
  maskedKey: string;
  baseUrl: string | null;
  /** Upstream API request base URL for this key's provider or custom endpoint (#2020).
   *  Null when the provider has no single static endpoint URL (or embeds part of
   *  the credential in its path). */
  apiUrl?: string | null;
  /** Optional custom-endpoint group label (#1176); null = legacy single
   *  "Custom" group. Only set on platform='custom' rows. */
  groupLabel?: string | null;
  status: KeyStatus;
  enabled: boolean;
  /** This row is the anonymous sentinel of a key-optional platform: there is
   *  no credential to copy, scope or reveal. */
  keyless: boolean;
  /** The platform works with or without a key (Kilo, OVH, AI Horde), so a key
   *  can be added to or left off this row (#1331). */
  keyOptional?: boolean;
  /** Whether an export file would actually contain this row. The server decides
   *  it so the dialog's "will export N keys" cannot drift from the export. */
  exportable: boolean;
  createdAt: string;
  lastCheckedAt: string | null;
  /** Last time the key was proven to work — a valid probe verdict or a served
   *  live request (#1493). Unlike lastCheckedAt, a transport error does not
   *  refresh it, so "checked recently but never worked" is visible. */
  lastHealthyAt?: string | null;
  /** What the key's healthy verdict actually rests on (#1516, display-only):
   *  'models_only' when it comes from the /models catalog probe — a 200 there
   *  says nothing about real inference — 'inference_verified' once the key
   *  served a live request. Null = never verified, or cleared by an invalid
   *  verdict. Changes no routing. */
  verificationBasis?: KeyVerificationBasis | null;
  lastHealthError: string | null;
  /** Model ids this key is limited to; null = serves every model of its
   *  platform (#657). */
  modelScope?: string[] | null;
  /** Per-key monthly request cap (0 = unlimited, #1158). */
  monthlyRequestCap?: number;
  /** Per-key monthly token cap (0 = unlimited, #1158). */
  monthlyTokenCap?: number;
  /** Current UTC month's successful usage against the caps above, with the
   *  ISO time of the next monthly reset. */
  monthlyUsage?: { requests: number; tokens: number; resetsAt: string };
  /** The per-key proxy override with its password masked (#590); '' = none. */
  maskedProxyUrl?: string;
  models?: ApiKeyModel[];
  cooldowns?: ApiKeyCooldown[];
  /** True for a built-in provider key whose platform the catalog carries no
   *  models for, so the dashboard offers Fetch models on it (#1348). */
  modelDiscovery?: boolean;
  /** False for a provider that forbids automated key checks (LLMTR, #1459):
   *  its keys turn healthy on their first served request, not on a probe. */
  autoHealthCheck?: boolean;
  /** Only sent when autoHealthCheck is false: how many of the provider's
   *  models this install can route to (0 = nothing to serve yet). */
  modelsAvailable?: number;
  /** Only sent when autoHealthCheck is false: why the key is never probed
   *  (#1545). 'forbidden' = the provider disallows automated checks (LLMTR,
   *  SerpSearch); 'quota' = no check exists that spends nothing (Free.ai). */
  keyCheckUnavailable?: KeyCheckUnavailableReason;
}

/** Why a provider's keys are never probed by the health checker (#1545). */
export type KeyCheckUnavailableReason = 'forbidden' | 'quota';

// ---- Fallback Config ----

export interface FallbackEntry {
  modelId: number;
  platform: Platform;
  displayName: string;
  intelligenceRank: number;
  speedRank: number;
  priority: number;
  enabled: boolean;
  // Present when model unification is enabled — identifies the logical model
  // this provider row belongs to so the dashboard can render grouped rows.
  groupKey?: string;
  canonicalId?: string;
  groupLabel?: string;
}

// ---- Model Grouping (unify the same model across providers) ----
// One logical model can be served by several providers (rows in the `models`
// table). When unification is enabled, those rows collapse into a single group
// keyed by a normalized display name; see server/src/services/model-groups.ts.
export interface UnifyOverrides {
  // Coalesce several normalized display-names (or exact "platform:model_id"
  // members) into one group keyed by `into`.
  merges: { into: string; keys: string[] }[];
  // Force a specific "platform:model_id" row out of its computed group.
  splits: { member: string; groupKey?: string }[];
}

// ---- OpenAI-Compatible Types ----

export interface ChatToolCallFunction {
  name: string;
  arguments: string;
}

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: ChatToolCallFunction;
  thought_signature?: string;
}

export interface ChatToolFunctionDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  strict?: boolean;
}

export interface ChatToolDefinition {
  type: 'function';
  function: ChatToolFunctionDefinition;
}

export type ChatToolChoice =
  | 'none'
  | 'auto'
  | 'required'
  | {
    type: 'function';
    function: {
      name: string;
    };
  };

// OpenAI's multimodal envelope: clients like opencode / continue.dev send
// content as an array of typed blocks even for text-only messages, and
// Gemini-lineage agents (Qwen Code, AionUI) send part-style `{ text }` blocks
// with no `type` — plus bare strings inside arrays. We accept all of it on
// the wire and flatten to string for providers that don't support arrays
// (Cohere, Cloudflare). See server/src/lib/content.ts. (#200)
export type ChatContentBlock = string | { type?: string; text?: string; [key: string]: unknown };
export type ChatContent = string | null | ChatContentBlock[];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: ChatContent;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ChatToolCall[];
  // The model's thinking trace on an assistant turn. Some thinking models
  // (DeepSeek on OpenCode Zen) require it to be replayed verbatim on the next
  // turn or they 400; the proxy preserves and forwards it. See issue #255.
  reasoning_content?: string;
  // Moonshot's "partial" prefill flag on an assistant turn: when true, the
  // model continues the given text instead of starting a fresh turn. Only
  // forwarded to models that understand it (Moonshot/Kimi); stripped for all
  // other providers. See issue #1038.
  partial?: boolean;
}

export interface ChatCompletionRequest {
  model?: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  stream_options?: {
    include_usage?: boolean;
  };
  top_p?: number;
  stop?: string | string[];
  tools?: ChatToolDefinition[];
  tool_choice?: ChatToolChoice;
  parallel_tool_calls?: boolean;
}

export interface ChatCompletionChoice {
  index: number;
  message: ChatMessage;
  finish_reason: string | null;
  // Present when the client requested logprobs and the provider returned
  // them; passed through verbatim (provider shapes vary slightly).
  logprobs?: unknown;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  // OpenAI-standard breakdown some providers advertise alongside the totals.
  // Optional because many free-tier endpoints omit it; the proxy falls back
  // to its chars/4 estimate when absent. (#764)
  completion_tokens_details?: { reasoning_tokens?: number };
  prompt_tokens_details?: { cached_tokens?: number };
  // Gateway-synthesized block (upstream never sent usage): flagged so a
  // cost-accounting client can tell it apart from the upstream's real
  // counts. (#1084)
  estimated?: boolean;
}

export interface ChatCompletionResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage: TokenUsage;
  _routed_via?: {
    platform: Platform;
    model: string;
  };
  // Anthropic auto-mode classifier results, when the upstream supplied them
  // (#1589). Never synthesized here; absent when the upstream sends none.
  safeguard_results?: unknown;
}

export interface ChatCompletionChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: {
    index: number;
    delta: {
      role?: 'assistant';
      content?: string;
      reasoning_content?: string;
      tool_calls?: ChatToolCall[];
    };
    finish_reason: string | null;
  }[];
  usage?: TokenUsage;
  // Anthropic auto-mode classifier results carried on a stream chunk, when
  // the upstream supplied them (#1589). Same rule as the non-streaming
  // response: passed through verbatim, never synthesized.
  safeguard_results?: unknown;
}

// ---- Provider Quota Observability ----

export type QuotaMetric = 'requests' | 'tokens' | 'credits' | 'neurons';
export type QuotaResetStrategy = 'fixed_calendar' | 'rolling_window' | 'token_bucket' | 'provider_reported' | 'unknown';
export type QuotaObservationSource = 'header' | 'quota_api' | 'error_body' | 'local_usage' | 'documentation' | 'probe';

export interface ProviderQuotaState {
  platform: Platform;
  keyId: number;
  /** The key's operator-facing label, when the row still names a live key. */
  keyLabel?: string | null;
  quotaPoolKey: string;
  metric: QuotaMetric;
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  resetStrategy: QuotaResetStrategy;
  source: QuotaObservationSource;
  confidence: number;
  notes: string | null;
  observedAt: string;
  updatedAt: string;
}

export interface ProviderQuotaObservation extends ProviderQuotaState {
  id: string;
  statusCode: number | null;
  retryAfterMs: number | null;
  providerAccountId: string | null;
  modelId: string | null;
  endpoint: string | null;
  rawJson: string | null;
  createdAt: string;
}

export interface QuotaOutlookPool {
  platform: Platform;
  pool: string;
  limit: number | null;
  remaining: number | null;
  remainingPct: number | null;
  observedAt: string | null;
  resetAt: string | null;
  /** Successful requests through this instance during the observation window. */
  recentRequestCount: number;
  ratePerMin: number;
  unavailableReason: 'quota_not_reported' | 'stale_observation' | 'reset_not_reported' | 'low_confidence' | null;
  estimatedExhaustionAt: string | null;
  status: 'unknown' | 'stale' | 'unavailable' | 'insufficient_data' | 'resets_first' | 'forecast' | 'exhausted';
  warning: 'low_balance' | 'exhausting_soon' | null;
}

export interface QuotaOutlookResponse {
  generatedAt: string;
  observationWindowMinutes: number;
  minimumRequests: number;
  pools: QuotaOutlookPool[];
}

// ---- Provider Dashboard Types ----

export interface ModelTestResult {
  success: boolean;
  modelId: string;
  latencyMs: number;
  error?: string;
}
