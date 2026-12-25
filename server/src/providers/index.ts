import type { Platform } from '@myfreeapi/shared/types.js';
import type { BaseProvider } from './base.js';
import { OpenAICompatProvider } from './openai-compat.js';
import { ModelScopeProvider } from './modelscope.js';
import { ZhipuProvider } from './zhipu.js';
import { MuseHelperProvider } from './muse-helper.js';

const providers = new Map<Platform, BaseProvider>();

function register(provider: BaseProvider) {
  providers.set(provider.platform, provider);
}

// Muse local helper route — keyless shell over ~/workspace/custom-connectors
// helpers.
register(new MuseHelperProvider());

// Zhipu (Z.ai / bigmodel.cn) - OpenAI-compatible. ZhipuProvider is stock
// openai-compat chat routing plus console autodetect: the domestic
// open.bigmodel.cn host stays the default, and a key it rejects is re-probed
// against the global api.z.ai host during validation instead of being written
// off as invalid (the two consoles don't share a key namespace).
//
// glm-4.7-flash is a hidden-reasoning model: it burns through a long
// reasoning_content before the first answer byte (live-probed 41s TTFB on a
// one-word completion, 2026-07-11), and Zhipu buffers that phase even when
// streaming — so the default 15s timeout aborted every attempt. 60s covers
// the observed worst case with headroom.
register(new ZhipuProvider({ timeoutMs: 60_000 }));

// ModelScope (魔搭社区, Alibaba) — OpenAI-compatible inference API
// (api-inference.modelscope.cn/v1, Bearer auth). Token from
// modelscope.cn/my/myaccesstoken, BUT calls only work after binding the
// ModelScope account to an Alibaba Cloud CHINA-site (cn) account with Chinese
// real-name verification — unbound tokens 401 on every call. Dedicated
// ModelScopeProvider (not plain OpenAICompatProvider) because GET /v1/models
// answers 200 even for garbage tokens, so key validation needs a 1-token chat
// probe instead — see providers/modelscope.ts.
//
// RETIRED-model gotcha (#581): ModelScope answers requests for retired models
// with `429 insufficient balance (1008)`. isPaymentRequiredError
// (lib/error-classify.ts) reads "insufficient balance" as out-of-credits and
// benches the key ~24h — intentionally NOT special-cased in the shared
// classifier (the string is a genuine payment marker everywhere else). Keep
// retired ids out of the catalog instead; the quota-header path in
// provider-quota.ts keys on response headers, never on that message text.
register(new ModelScopeProvider());

// SiliconFlow (硅基流动) — OpenAI-compatible (api.siliconflow.com/v1).
// Chinese company, international host. Registered mainly for its FREE
// generative-media models (FLUX.1-schnell image, CosyVoice2 TTS), which route
// via services/media.ts; OpenAI-compatible chat is supported too. Key from
// siliconflow.com, no card; validateKey uses GET /v1/models (200 with a valid
// key).
register(new OpenAICompatProvider({
  platform: 'siliconflow',
  name: '硅基流动',
  baseUrl: 'https://api.siliconflow.com/v1',
  // #1403: SiliconFlow reports the account's credit balance on
  // GET /v1/user/info (data.balance = gift credit, data.totalBalance = gift +
  // charge; values arrive as numeric strings in CNY). There is no limit field,
  // so the probe records remaining only — a real number beats parseBudget's 0
  // for this pool.
  quotaProbe: {
    url: 'https://api.siliconflow.com/v1/user/info',
    metric: 'credits',
    limitFields: [],
    remainingFields: ['totalBalance', 'balance'],
    notes: 'siliconflow user-info: CNY credit balance (totalBalance)',
  },
}));

// SiliconFlow China site (硅基流动中国站) — OpenAI-compatible at
// https://api.siliconflow.cn/v1. The 'siliconflow' platform above serves the
// INTERNATIONAL host (api.siliconflow.com); the two sites run separate
// account/key namespaces, so a China-console key 401s on .com and vice versa
// — hence its own platform rather than a base-URL tweak. GET /v1/models
// answers 401 code 30014 "Token is invalid" without a valid key
// (live-verified 2026-12-21), so the default key-validation probe is
// meaningful. Model row seeded by migration 20261221_000007.
register(new OpenAICompatProvider({
  platform: 'siliconflowcn',
  name: '硅基流动中国站',
  baseUrl: 'https://api.siliconflow.cn/v1',
}));

// ── Chinese domestic providers (#922/#923/#924) ─────────────────────────────
// Plain OpenAI-compatible Bearer endpoints, so no dedicated provider class is
// needed. Every one of these requires Chinese real-name verification on the
// cloud account before a key serves traffic (LongCat aside — it takes an email
// signup from outside mainland China). Catalog rows live in the hosted
// catalog, never in a migration, so a free user cannot pick them up from a
// binary upgrade ahead of the premium window.

// Baidu Qianfan (百度千帆). ERNIE-Speed / ERNIE-Lite / ERNIE-Tiny are free via
// pay-as-you-go billing, bounded by rate limits rather than a token balance.
register(new OpenAICompatProvider({
  platform: 'qianfan',
  name: '百度千帆',
  baseUrl: 'https://qianfan.baidubce.com/v2',
}));

// Volcengine Ark (火山方舟, ByteDance). Doubao models on a recurring daily
// per-model free reward quota (2M tokens/day/model for individual developers).
register(new OpenAICompatProvider({
  platform: 'volcengine',
  name: '火山方舟',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
}));

// LongCat (Meituan / 美团). Daily free quota; the platform also speaks the
// Anthropic wire format at /anthropic, which we do not use here.
register(new OpenAICompatProvider({
  platform: 'longcat',
  name: '龙猫',
  baseUrl: 'https://api.longcat.chat/openai/v1',
}));

// iFlytek Spark (讯飞星火). Auth is the console APIPassword as a Bearer token;
// the Lite model is the free one.
register(new OpenAICompatProvider({
  platform: 'xfyun',
  name: '讯飞星火',
  baseUrl: 'https://spark-api-open.xf-yun.com/v1',
}));

// Qiniu Conatus (七牛云) — OpenAI-compatible (https://api.qnaigc.com/v1).
// Real-name accounts get 100M free tokens/day on qiniu/conatus-free
// (activity through 2026-12-31); anonymous fusion route, so no private
// content. Model row seeded by migration 20261221_000001 (no catalog row).
register(new OpenAICompatProvider({
  platform: 'qiniu',
  name: '七牛云',
  baseUrl: 'https://api.qnaigc.com/v1',
}));

// Ant Digital DTMaaS (蚂蚁数科大模型服务平台) — OpenAI-compatible at
// https://maas-api.antdigital.com/v1 with Bearer sk-... keys. The free Token
// Plan grants 100 prompts / 5 hours (1,000/week) on a documented subset of
// models; the dedicated Token Plan credential (not a generic pay-as-you-go
// key) is required to draw from that quota. Model rows seeded by migration
// 20261221_000002 (no upstream catalog row for this local platform).
register(new OpenAICompatProvider({
  platform: 'antdigital',
  name: '蚂蚁数科',
  baseUrl: 'https://maas-api.antdigital.com/v1',
}));

// 天翼 AI 开放平台 (TeleAI, 中国电信星辰 MaaS) — OpenAI-compatible at
// https://api-maas.teleai.com.cn/v1 with Bearer API keys (x-api-key also
// accepted). Each subscribed model carries a no-threshold trial grant of
// ~100M tokens (~3 months, 5 QPS). Model IDs are case-sensitive; the wire
// format is OpenAI chat completions with max_tokens deprecated in favor of
// max_completion_tokens (we do not send either by default). Model rows
// seeded by migration 20261221_000003 (no upstream catalog row).
register(new OpenAICompatProvider({
  platform: 'teleai',
  name: '天翼AI',
  baseUrl: 'https://api-maas.teleai.com.cn/v1',
}));

// 超算互联网 (SCNet, 国家超算互联网综合服务平台) — OpenAI-compatible at
// https://api.scnet.cn/api/llm/v1 with Bearer API keys minted in the SCNet
// console (scnet.cn). Standard chat/completions surface (a missing
// Authorization header answers 400 "Authorization格式错误", so the default
// /v1/models key validation applies). Model rows seeded by migration
// 20261221_000004 (no upstream catalog row for this local platform); the muse
// helper route reuses the "scnet" slug for its keyless vault helpers, which is
// a separate namespace (muse ids are `<slug>:<model>`).
register(new OpenAICompatProvider({
  platform: 'scnet',
  name: '超算互联网',
  baseUrl: 'https://api.scnet.cn/api/llm/v1',
}));

// iFlytek Xingchen MaaS (讯飞星辰 MaaS) — OpenAI-compatible at
// https://maas-api.cn-huabei-1.xf-yun.com/v2. A separate platform from
// 'xfyun' (讯飞星火 spark-api-open): different console (xingchen.xfyun.cn)
// and key namespace. Free quota is order-bound; contributor notes from
// 2026-12-21 report sustained 403 ("no valid order"/quota exhausted) on that
// date, so treat it as offline until the platform recovers — not a fallback
// candidate. GET /v2/models answers 401 without a key (live-verified
// 2026-12-21), so the default key-validation probe is meaningful. Model row
// seeded by migration 20261221_000005 (no upstream catalog row).
register(new OpenAICompatProvider({
  platform: 'xfmaas',
  name: '讯飞星辰',
  baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
}));

// Tencent Cloud TokenHub (腾讯云 TokenHub, 广州站) — OpenAI-compatible at
// https://tokenhub.tencentmaas.com/v1. Free quota through 2027-12-18
// (contributor-verified 2026-12-21). GET /v1/models answers 401 code 401001
// without a key (live-verified 2026-12-21), so the default key-validation
// probe is meaningful. Model rows seeded by migration 20261221_000006
// (no upstream catalog row for this local platform).
register(new OpenAICompatProvider({
  platform: 'tokenhub',
  name: '腾讯云TokenHub',
  baseUrl: 'https://tokenhub.tencentmaas.com/v1',
}));

// Aliyun Bailian (阿里云百炼, Model Studio) — OpenAI-compatible via the
// generic DashScope host https://dashscope.aliyuncs.com/compatible-mode/v1
// (workspace-scoped maas.aliyuncs.com hosts are per-account; generic is the
// panel default). Free-quota models (qwen4-max etc., 1M tokens each,
// live-verified 2026-12-25) seeded by migration 20261225_000001.
// Auth is the standard DashScope API key (sk-...) as a Bearer token; a key
// only serves hosts in its own region (cn-beijing here). Model ids are the
// standard Bailian roster (qwen-max/plus/turbo/flash, deepseek-v3.2, ...);
// rows seeded by migration 20261221_000008. No /models probe quirk: the
// compatible-mode host answers 401 without a key, so default key validation
// applies.
register(new OpenAICompatProvider({
  platform: 'bailian',
  name: '阿里云百炼',
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
}));

// Ollama Cloud — OpenAI-compatible. Free plan: 1 concurrent model, 5h session
// caps, GPU-time-based quota (not per-token). Many catalog models on the
// /v1/models list are subscription-only — Free returns 403 with an explicit
// "this model requires a subscription" message. Catalog rows are filtered to
// confirmed-Free entries.
//
// Frontier reasoning models (glm-4.7, kimi-k2-thinking, cogito-2.1:671b)
// regularly take 30-90s on Ollama Cloud Free, so the timeout is bumped from
// the default 15s. Ollama returns reasoning in `message.reasoning` (not
// `reasoning_content`) — handled by normalizeChoices.
register(new OpenAICompatProvider({
  platform: 'ollama',
  name: 'Ollama Cloud',
  baseUrl: 'https://ollama.com/v1',
  timeoutMs: 120000,
}));

// Placeholder so getProvider('custom')/hasProvider('custom')/getAllProviders()
// behave — but the real instance is built per-key by resolveProvider(), since
// a custom provider's base URL is user-supplied and lives on the api_keys row.
register(new OpenAICompatProvider({
  platform: 'custom',
  name: 'Custom (OpenAI-compatible)',
  baseUrl: '',
}));

// Locally-hosted inference (llama.cpp / vLLM / Ollama on CPU) can be slow, so
// custom providers get the same extended timeout as Ollama Cloud.
const CUSTOM_PROVIDER_TIMEOUT_MS = 120000;

export function getProvider(platform: Platform): BaseProvider | undefined {
  return providers.get(platform);
}

/**
 * Resolve the provider for a route. Built-in platforms return their registered
 * singleton; the 'custom' platform builds a fresh OpenAICompatProvider bound to
 * the caller-supplied base URL (stored per api_keys row). Returns undefined for
 * a custom provider with no base URL configured.
 */
export function resolveProvider(platform: Platform, baseUrl?: string | null): BaseProvider | undefined {
  if (platform === 'custom') {
    const trimmed = baseUrl?.trim();
    if (!trimmed) return undefined;
    return new OpenAICompatProvider({
      platform: 'custom',
      name: 'Custom (OpenAI-compatible)',
      baseUrl: trimmed,
      timeoutMs: CUSTOM_PROVIDER_TIMEOUT_MS,
    });
  }
  return providers.get(platform);
}

export function getAllProviders(): BaseProvider[] {
  return Array.from(providers.values());
}

export function hasProvider(platform: Platform): boolean {
  return providers.has(platform);
}
