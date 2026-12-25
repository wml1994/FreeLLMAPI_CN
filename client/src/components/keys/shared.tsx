import type { ApiKeyModel, Platform, ProviderQuotaState } from '../../../../shared/types'
import { ExternalLink } from 'lucide-react'
import { useI18n } from '@/i18n'

// Small "Get API key" external link shown next to a provider (#137).
export function GetKeyLink({ url }: { url: string }) {
  const { t } = useI18n()
  if (!url) return null
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
    >
      {t('keys.getApiKey')}
      <ExternalLink className="size-3" />
    </a>
  )
}

export function SpecialistKeyHelp({ platform }: { platform: string }) {
  void platform
  return null
}

// `url` points to each provider's key-management / signup page so the Keys page
// can show a "Get API key" shortcut (#137). The gateway ships with domestic
// (CN) providers only; OpenAI-compatible custom endpoints are configured
// through their own form rather than this dropdown.
// `keyless: true` providers need no API key but accept one (#1331): the key
// field is optional, a blank submit stores a sentinel so routing treats the
// platform as configured and calls go out anonymously.
// `hidden: true` providers are not offered to new users (add/import/add-model
// pickers, setup checklist), but an existing key still shows with its label so
// it can be edited or removed.
export const PLATFORMS: { value: Platform; label: string; url: string; keyless?: boolean; hidden?: boolean }[] = [
  // Chinese domestic providers. Most gate API access behind real-name
  // verification on the cloud account, so the label says so up front rather
  // than letting a user mint a key that 401s on every call (the ModelScope
  // lesson, #581). LongCat is the one that takes an overseas email signup.
  { value: 'zhipu', label: '智谱 (Z.ai)', url: 'https://z.ai/manage-apikey/apikey-list' },
  { value: 'modelscope', label: '魔搭社区 (free key, needs Aliyun cn binding)', url: 'https://modelscope.cn/my/myaccesstoken' },
  { value: 'siliconflow', label: '硅基流动国际站 (chat/image/TTS/embeddings/rerank)', url: 'https://siliconflow.com' },
  { value: 'siliconflowcn', label: '硅基流动中国站 (Qwen 免费档，与国际站 Key 不通用)', url: 'https://cloud.siliconflow.cn' },
  { value: 'qianfan', label: '百度千帆 (free ERNIE, needs cn real-name)', url: 'https://console.bce.baidu.com/qianfan/overview' },
  { value: 'volcengine', label: '火山方舟 (free daily, needs cn real-name)', url: 'https://console.volcengine.com/ark' },
  { value: 'longcat', label: '龙猫 (free daily, email signup ok)', url: 'https://longcat.chat/platform' },
  { value: 'xfyun', label: '讯飞星火 (free Lite, needs cn real-name)', url: 'https://console.xfyun.cn' },
  { value: 'qiniu', label: '七牛云 (free 100M tokens/day, needs cn real-name)', url: 'https://portal.qiniu.com' },
  { value: 'antdigital', label: '蚂蚁数科 (free Token Plan: 100 prompts/5h)', url: 'https://maas.antdigital.com' },
  { value: 'teleai', label: '天翼AI (每模型免费试用约 1 亿 token)', url: 'https://www.teleai.com.cn' },
  { value: 'scnet', label: '超算互联网 SCNet (免费额度，控制台获取 API Key)', url: 'https://www.scnet.cn' },
  { value: 'xfmaas', label: '讯飞星辰 MaaS (free spark-x2.6，当前 403 恢复前勿作兜底)', url: 'https://xingchen.xfyun.cn' },
  { value: 'tokenhub', label: '腾讯云 TokenHub (免费额度至 2027-12-18)', url: 'https://tokenhub.tencentmaas.com' },
  { value: 'bailian', label: '阿里云百炼 (OpenAI 兼容，Key 与地域绑定 cn-beijing)', url: 'https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key' },
  { value: 'ollama', label: 'Ollama Cloud', url: 'https://ollama.com/settings/keys' },
]

/** Providers a new user can pick (`hidden` ones only stay for existing keys). */
export const LISTED_PLATFORMS = PLATFORMS.filter(p => !p.hidden)

// 'custom' is configured through its own form (base URL + model), not the
// generic key dropdown — but it still appears in the grouped provider list.
export const CUSTOM_GROUP: { value: Platform; label: string; url: string } = {
  value: 'custom',
  label: 'Custom (OpenAI-compatible)',
  url: '',
}

export const CUSTOM_MODEL_KIND_LABEL: Record<ApiKeyModel['kind'], string> = {
  chat: 'keys.customTypeChat',
  embedding: 'keys.customTypeEmbedding',
  image: 'keys.customTypeImage',
  audio: 'keys.customTypeAudio',
  transcription: 'keys.customTypeTranscription',
  search: 'keys.customTypeSearch',
  decision: 'keys.customTypeDecision',
}

export function customModelDeleteKey(model: ApiKeyModel): string {
  return `${model.kind}:${model.id}`
}

export function customModelDeletePath(model: ApiKeyModel): string {
  if (model.kind === 'chat') return `/api/models/custom/${model.id}`
  if (model.kind === 'embedding') return `/api/embeddings/custom/${model.id}`
  return `/api/media/custom/${model.id}`
}

export const statusDot: Record<string, string> = {
  healthy: 'bg-emerald-500',
  rate_limited: 'bg-amber-500',
  invalid: 'bg-rose-500',
  error: 'bg-rose-500',
  unknown: 'bg-muted-foreground/40',
}

export const statusLabelKey: Record<string, string> = {
  healthy: 'status.healthy',
  rate_limited: 'status.rateLimited',
  invalid: 'status.invalid',
  error: 'status.error',
  unknown: 'status.unchecked',
}

export interface HealthPlatform {
  platform: string
  totalKeys: number
  healthyKeys: number
  rateLimitedKeys: number
  invalidKeys: number
  errorKeys: number
  unknownKeys: number
}

export interface HealthData {
  platforms: HealthPlatform[]
  keys: { id: number; platform: string; status: string; lastCheckedAt: string | null; lastHealthyAt?: string | null; lastHealthError: string | null }[]
  quotaStates: ProviderQuotaState[]
}
