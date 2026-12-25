// Generative-media routing (image, video, and audio/TTS).
//
// Self-contained, exactly like embeddings: media models live in their OWN
// `media_models` table so they can NEVER enter the chat router's candidate pool
// (a chat request can't misroute to an image model) and never pollute the chat
// token budget. Each platform has a small adapter here; routing fails over
// across the providers serving the same modality. The rows are maintained in the
// published catalog and arrive via catalog-sync — never seeded by migrations.
//
// Domestic-only build: the generative adapters cover SiliconFlow (image, TTS)
// plus user-registered OpenAI-compatible custom endpoints (image, speech,
// transcription). Foreign media platforms were removed; video has no adapter
// left and fails over to a clean 503.
import { getDb } from '../db/index.js';
import { parseRetryAfterMs } from '../providers/base.js';
import { RetryHintTracker } from '../lib/retry-hint.js';
import { secondsUntilNextMonth } from './key-budget.js';
import { noteBudgetAlerts } from './budget-alerts.js';
import { getClientContext } from '../lib/client-context.js';
import { reserveProviderCredential } from './provider-credential.js';
import { proxyFetch } from '../lib/proxy.js';
import { bearerAuthHeader } from '../lib/credential.js';
import { boundedResponseBody } from '../lib/bounded-body.js';
import { assessProviderUrl } from '../lib/url-guard.js';
import { isOnCooldown, setCooldown } from './ratelimit.js';
import { markKeyHealthyFromRequest } from './health.js';

/** Platforms with a media adapter below. catalog-sync gates media rows on this
 *  (decoupled from the chat provider registry — e.g. SiliconFlow is media-only). */
export const MEDIA_PLATFORMS = new Set(['siliconflow', 'custom']);

/** Video uses a dedicated optional catalog registry so binaries that predate
 *  this modality ignore the rows instead of accidentally ingesting them as
 *  chat models. No domestic video provider ships an adapter, so the allowlist
 *  is empty and catalog-sync withdraws any legacy video rows. */
export const VIDEO_PLATFORMS = new Set<string>([]);

/** Platforms with a speech-to-text adapter below. catalog-sync gates the
 *  catalog's `transcriptionModels` entries on this, the way MEDIA_PLATFORMS
 *  gates the generative-media rows. */
export const TRANSCRIPTION_PLATFORMS = new Set(['custom']);

// 'transcription' rows live in media_models like the other modalities; they
// arrive via the catalog's dedicated `transcriptionModels` array (see
// catalog-sync), never via migrations. Their per-model adapter metadata
// (native subtitle formats, upload ceiling, request flavor) rides in the
// meta_json column — see TranscriptionMeta below.
export type MediaModality = 'image' | 'video' | 'audio' | 'transcription';

export interface MediaModelRow {
  id: number;
  platform: string;
  model_id: string;
  display_name: string;
  modality: MediaModality;
  priority: number;
  enabled: number;
  quota_label: string;
  key_id: number | null;
  meta_json: string | null;
}

export class MediaError extends Error {
  status: number;
  /** Optional machine-readable error code surfaced in the OpenAI-shaped body. */
  code?: string;
  /** Back-off the upstream provider stated (`Retry-After` header), in
   *  milliseconds — relayed to the client so an SDK sleeps the stated amount
   *  instead of hammering the chain, mirroring the embeddings path. */
  retryAfterMs?: number;
  constructor(message: string, status: number, code?: string, retryAfterMs?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface ImageResult {
  platform: string;
  modelId: string;
  images: Array<{ b64_json?: string; url?: string }>;
}

export interface SpeechResult {
  platform: string;
  modelId: string;
  audio: Buffer;
  contentType: string;
}
export interface VideoResult {
  platform: string;
  modelId: string;
  video: Buffer;
  contentType: string;
}
export interface ImageParams {
  prompt: string;
  n?: number;
  size?: string;
  image?: string[];
}
/** OpenAI's image `response_format` (see applyImageResponseFormat). */
export type ImageResponseFormat = 'url' | 'b64_json';
export interface SpeechParams { input: string; voice?: string; format?: string }
export interface VideoParams {
  prompt: string;
  duration?: number;
  aspectRatio?: '16:9' | '9:16';
  image?: string;
  seed?: number;
  audio?: boolean;
}

// OpenAI clients commonly send one of these voice names even when the user did
// not choose a voice explicitly. Native TTS providers use unrelated voice
// vocabularies, so forwarding the value verbatim makes an otherwise ordinary
// OpenAI request fail. Keep the translation here, at the provider boundary;
// custom OpenAI-compatible endpoints still receive the caller's value as-is.

const SILICONFLOW_NATIVE_VOICES = new Set([
  'alex', 'anna', 'bella', 'benjamin', 'charles', 'claire', 'david', 'diana',
]);

const SILICONFLOW_OPENAI_VOICE_MAP: Record<string, string> = {
  alloy: 'alex',
  ash: 'claire',
  ballad: 'diana',
  coral: 'bella',
  echo: 'benjamin',
  fable: 'charles',
  nova: 'anna',
  onyx: 'david',
  sage: 'benjamin',
  shimmer: 'bella',
  verse: 'charles',
  marin: 'anna',
  cedar: 'david',
};

function normalizedVoice(voice?: string): string | undefined {
  const value = voice?.trim().toLowerCase();
  return value || undefined;
}

function siliconFlowVoice(modelId: string, requested?: string): string {
  const raw = requested?.trim();
  const prefix = `${modelId}:`;
  const qualifiedNative = raw?.startsWith(prefix)
    ? normalizedVoice(raw.slice(prefix.length))
    : undefined;
  const name = qualifiedNative && SILICONFLOW_NATIVE_VOICES.has(qualifiedNative)
    ? qualifiedNative
    : normalizedVoice(raw);
  const native = name && SILICONFLOW_NATIVE_VOICES.has(name) ? name : undefined;
  const mapped = name ? SILICONFLOW_OPENAI_VOICE_MAP[name] : undefined;
  return `${modelId}:${native ?? mapped ?? 'alex'}`;
}

// Media generations are slower than chat — a cold image run can take 30-60s.
const FETCH_TIMEOUT_MS = 60_000;
// Bounded end-to-end ceiling for long-running generation jobs.
const VIDEO_FETCH_TIMEOUT_MS = 5 * 60_000;

/** Bail out of a long-running media job whose API caller has hung up, so a
 *  client that disconnects after two seconds does not cost a full generation —
 *  and a second one, when the chain fails over to the next provider. */
function throwIfClientGone(signal?: AbortSignal): void {
  if (signal?.aborted) throw new MediaError('client closed the request', 499);
}

export function listMediaModels(modality: MediaModality): MediaModelRow[] {
  return getDb()
    .prepare('SELECT * FROM media_models WHERE modality = ? AND enabled = 1 ORDER BY priority, id')
    .all(modality) as MediaModelRow[];
}

/** All media models (every media modality, including disabled) for the
 *  dashboard. Search engines and decision models share the table (modality
 *  'search' / 'decision') but have their own pages and APIs, so they are left
 *  out here. */
export function listAllMediaModels(): MediaModelRow[] {
  return getDb()
    .prepare("SELECT * FROM media_models WHERE modality NOT IN ('search', 'decision', 'translation', 'summarization') ORDER BY modality, priority, id")
    .all() as MediaModelRow[];
}

interface ProviderCredential {
  release?: () => void;
  id: number | null;
  key: string | null;
  baseUrl: string | null;
}

async function mediaFetch(
  url: string,
  platform: string,
  modality: MediaModality,
  init: RequestInit,
  timeoutMs = FETCH_TIMEOUT_MS,
  /** The caller's own cancellation (a disconnected API client), folded in on
   *  top of the per-request timeout so a departed client drops the upstream
   *  request instead of leaving it to run out the clock. */
  clientSignal?: AbortSignal,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = clientSignal ? AbortSignal.any([timeoutSignal, clientSignal]) : timeoutSignal;
  const r = await proxyFetch(
    url,
    { ...init, signal },
    platform,
    modality,
    timeoutMs,
  );
  if (!r.ok) {
    const body = await mediaErrorText(r);
    throw new MediaError(
      `${platform} ${r.status}: ${body.slice(0, 200)}`,
      r.status,
      undefined,
      parseRetryAfterMs(r.headers?.get('retry-after') ?? null),
    );
  }
  return r;
}

const MEDIA_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_MEDIA_DOWNLOAD_REDIRECTS = 3;

/**
 * Download a media file from a URL named by an upstream response (#1880). The
 * address is classified before every hop, and redirects are followed by hand
 * (a few at most) so a public result URL cannot bounce the request to a
 * metadata, link-local or (with FREEAPI_BLOCK_PRIVATE_PROVIDER_URLS) private
 * address. The body is read up to maxBytes and no further. No credentials are
 * sent.
 */
async function downloadCheckedMedia(
  rawUrl: string,
  platform: string,
  modality: MediaModality,
  maxBytes: number,
  remaining: () => number,
  clientSignal?: AbortSignal,
  // A URL the API caller sent (not one a provider returned): loopback and
  // private addresses are refused on every hop whatever the env flag says,
  // and an error body is not read or echoed back.
  callerSupplied = false,
): Promise<{ body: Buffer; contentType: string | null }> {
  let url = rawUrl;
  for (let hop = 0; ; hop++) {
    const verdict = await assessProviderUrl(url, callerSupplied ? { blockPrivate: true } : {});
    if (!verdict.allowed) {
      throw new MediaError(`${platform} returned an unusable ${modality} URL: ${verdict.reason}`, 502);
    }
    const timeoutMs = remaining();
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = clientSignal ? AbortSignal.any([timeoutSignal, clientSignal]) : timeoutSignal;
    const res = await proxyFetch(url, { method: 'GET', redirect: 'manual', signal }, platform, modality, timeoutMs);
    if (MEDIA_REDIRECT_STATUSES.has(res.status)) {
      await res.body?.cancel().catch(() => {});
      const location = res.headers.get('location');
      if (!location || hop >= MAX_MEDIA_DOWNLOAD_REDIRECTS) {
        throw new MediaError(`${platform} ${modality} download redirected too many times or without a location`, 502);
      }
      try {
        url = new URL(location, url).href;
      } catch {
        throw new MediaError(`${platform} ${modality} download redirected to an invalid URL`, 502);
      }
      continue;
    }
    if (!res.ok) {
      if (callerSupplied) {
        await res.body?.cancel().catch(() => {});
        throw new MediaError(`${platform} URL returned HTTP ${res.status}`, 502);
      }
      const text = await mediaErrorText(res);
      throw new MediaError(`${platform} ${res.status}: ${text.slice(0, 200)}`, res.status, undefined,
        parseRetryAfterMs(res.headers?.get('retry-after') ?? null));
    }
    if (!res.body || Number(res.headers.get('content-length')) > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new MediaError(`${platform} ${modality} output is missing or too large`, 502);
    }
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (true) {
        remaining();
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) {
          await reader.cancel();
          throw new MediaError(`${platform} ${modality} output is too large`, 502);
        }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
    return { body: Buffer.concat(chunks), contentType: res.headers.get('content-type') };
  }
}

function parseSize(size?: string): [number, number] {
  if (size && /^\d+x\d+$/.test(size)) {
    const [w, h] = size.split('x').map(Number);
    return [w, h];
  }
  return [1024, 1024];
}

function contentTypeFor(fmt: string): string {
  switch (fmt) {
    case 'wav': return 'audio/wav';
    case 'opus': return 'audio/ogg';
    case 'aac': return 'audio/aac';
    case 'flac': return 'audio/flac';
    case 'pcm': return 'audio/L16';
    case 'mp3':
    default: return 'audio/mpeg';
  }
}

// Upper bounds for upstream bodies read whole (#2270). Each is far above a real
// response, so only a broken or hostile upstream (or custom base URL) meets it.
// Image JSON: up to four (n <= 4) images as base64 (x4/3), plus JSON.
const MAX_IMAGE_JSON_BYTES = 96 * 1024 * 1024;
// Speech: five minutes of 48 kHz stereo 16-bit WAV is about 58 MB.
const MAX_SPEECH_BYTES = 64 * 1024 * 1024;
// Transcription JSON: text plus optional segments for a 25 MB upload.
const MAX_TRANSCRIPTION_JSON_BYTES = 32 * 1024 * 1024;

async function boundedMediaBody(response: Response, maximum: number): Promise<Buffer> {
  return boundedResponseBody(response, maximum, message => new MediaError(message, 502));
}

/** Bound streamed JSON even when Content-Length is absent or dishonest. */
async function boundedMediaJson(response: Response, maximum: number): Promise<unknown> {
  const bytes = await boundedMediaBody(response, maximum);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new MediaError('Media provider returned invalid JSON', 502); }
}

/** The start of an upstream error body, for the error message only. The rest
 *  is never read, so an endless error body cannot fill memory. */
async function mediaErrorText(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader(), chunks: Buffer[] = [];
  let size = 0;
  try {
    while (size < 4096) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.length; chunks.push(Buffer.from(value));
    }
  } catch { /* the status is the error; its text is a hint */ }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8');
}

async function callImageProvider(
  row: MediaModelRow,
  credential: ProviderCredential,
  p: ImageParams,
  clientSignal?: AbortSignal,
): Promise<Array<{ b64_json?: string; url?: string }>> {
  const key = credential.key;
  const [w, h] = parseSize(p.size);
  switch (row.platform) {
    case 'custom': {
      if (!credential.baseUrl) throw new MediaError('custom image provider is missing base_url', 500);
      const body: Record<string, unknown> = { model: row.model_id, prompt: p.prompt };
      if (p.n !== undefined) body.n = p.n;
      if (p.size) body.size = p.size;
      const r = await mediaFetch(`${credential.baseUrl}/images/generations`, 'custom', 'image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearerAuthHeader(key) },
        body: JSON.stringify(body),
      }, FETCH_TIMEOUT_MS, clientSignal);
      const j = (await boundedMediaJson(r, MAX_IMAGE_JSON_BYTES)) as { data?: { b64_json?: string; url?: string }[] };
      return (j.data ?? []).map(i => ({ b64_json: i.b64_json, url: i.url }));
    }
    case 'siliconflow': {
      const r = await mediaFetch('https://api.siliconflow.com/v1/images/generations', 'siliconflow', 'image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: row.model_id, prompt: p.prompt, image_size: `${w}x${h}` }),
      });
      const j = (await boundedMediaJson(r, MAX_IMAGE_JSON_BYTES)) as { images?: { url?: string }[]; data?: { url?: string }[] };
      return (j.images ?? j.data ?? []).map(i => ({ url: i.url }));
    }
    default:
      throw new MediaError(`no image adapter for platform '${row.platform}'`, 500);
  }
}

/** Map the request's `model` to a candidate chain within one modality:
 *  'auto'/empty → every enabled provider for the modality (failover order),
 *  a provider model id → just that row. */
function resolveMediaChain(model: string | undefined, modality: MediaModality): MediaModelRow[] {
  const rows = listMediaModels(modality);
  if (rows.length === 0) {
    throw new MediaError(`No enabled ${modality} providers configured.`, 503);
  }
  if (!model || model === 'auto') return rows;
  const matches = rows.filter(r => r.model_id === model);
  if (matches.length === 0) {
    throw new MediaError(`Unknown ${modality} model '${model}'. Use 'auto' or a provider model id.`, 400);
  }
  return matches;
}

function logMedia(row: Pick<MediaModelRow, 'id' | 'platform' | 'model_id' | 'modality'>, keyId: number | null, status: 'success' | 'error', latencyMs: number, error: string | null): void {
  try {
    const client = getClientContext();
    getDb()
      .prepare(`INSERT INTO requests (platform, model_id, key_id, status, input_tokens, output_tokens, latency_ms, error, request_type, client_ip, client_user_agent, client_agent, media_model_db_id)
                VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row.platform, row.model_id, keyId, status, latencyMs, error, row.modality, client.ip, client.userAgent, client.agent, row.id);
    // A served media request is evidence the key works, the same as a served
    // chat request (#1493): stamp last_healthy_at and lift an 'unknown'/'error'
    // key out of the pool's cold corner.
    if (status === 'success' && keyId != null) markKeyHealthyFromRequest(keyId);
    // Soft budget alert (#1158 follow-on), same hook as the chat path.
    if (status === 'success' && keyId != null) noteBudgetAlerts(keyId);
  } catch (e) {
    console.error('Failed to log media request:', e);
  }
}

function chainError(modality: MediaModality, lastError: MediaError | null, hints: RetryHintTracker): MediaError {
  // Only statuses the CALLER can act on are passed through. 400 (bad prompt,
  // duration the model does not accept) and 413 (upload too large) describe
  // the caller's own request, and 429 is the long-standing rate-limit signal.
  // An upstream 401 is deliberately NOT among them: it means the operator's
  // provider key was rejected, and forwarding it would tell an OpenAI client
  // its own gateway key is bad — which sends SDKs into a credential error
  // instead of the retryable upstream failure this actually is.
  const status = lastError && [400, 413, 429].includes(lastError.status)
    ? lastError.status
    : 502;
  return new MediaError(
    `All ${modality} providers failed${lastError ? ` (last: ${lastError.message.slice(0, 160)})` : ' (no usable keys)'}.`,
    status,
    lastError?.code,
    // A 429 from one provider is failed over, so its Retry-After is only the
    // client's business when EVERY provider was rate limited with a stated
    // delay — then the soonest one (same rule as the chat exhaustion path).
    status === 429 ? hints.retryAfterMs() : undefined,
  );
}

const MAX_IMAGE_DOWNLOAD_BYTES = 16 * 1024 * 1024;

/** MIME type of encoded image bytes from their magic number, or null. */
export function sniffImageMime(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp' && /^avi[fs]$/.test(bytes.toString('ascii', 8, 12))) return 'image/avif';
  return null;
}

/** Base64 image as a `data:` URL; the MIME type comes from the bytes. */
function imageDataUrl(b64: string): string {
  // The first 24 base64 characters decode to 18 bytes: enough for every magic number above.
  const mime = sniffImageMime(Buffer.from(b64.slice(0, 24), 'base64')) ?? 'application/octet-stream';
  return `data:${mime};base64,${b64}`;
}

/** Bytes of a provider image URL as base64. A `data:` URL is decoded in place;
 *  an http(s) URL goes through downloadCheckedMedia (URL guard on every hop,
 *  outbound proxy, size cap, timeout, no credentials). */
async function imageUrlToBase64(rawUrl: string, platform: string, clientSignal?: AbortSignal): Promise<string> {
  const inline = /^data:[^,]*;base64,(.*)$/s.exec(rawUrl);
  let bytes: Buffer;
  if (inline) {
    bytes = Buffer.from(inline[1], 'base64');
    if (bytes.length > MAX_IMAGE_DOWNLOAD_BYTES) throw new MediaError(`${platform} image output is too large`, 502);
  } else {
    const deadline = Date.now() + FETCH_TIMEOUT_MS;
    const remaining = () => {
      const left = deadline - Date.now();
      if (left <= 0) throw new MediaError(`${platform} image download timed out`, 504);
      return left;
    };
    try {
      bytes = (await downloadCheckedMedia(rawUrl, platform, 'image', MAX_IMAGE_DOWNLOAD_BYTES, remaining, clientSignal)).body;
    } catch (err: any) {
      // A failed result download says nothing about the key: report it as an
      // upstream failure so it does not cool the key down or retry on another.
      if (err instanceof MediaError && err.status === 504) throw err;
      throw new MediaError(err instanceof MediaError ? err.message : `${platform} image download failed`, 502);
    }
  }
  if (!sniffImageMime(bytes)) throw new MediaError(`${platform} image URL did not return a recognized image`, 502);
  return bytes.toString('base64');
}

/**
 * Give every image the field the client asked for, without removing what the
 * adapter returned (clients written against earlier releases read those):
 * - `b64_json`: an image that came back only as a URL is downloaded.
 * - `url`: an image that came back only as base64 also gets a `data:` URL.
 * - absent: the adapter's output unchanged. The HTTP route passes `url` when
 *   the client sent no response_format, since that is OpenAI's default.
 */
async function applyImageResponseFormat(
  images: Array<{ b64_json?: string; url?: string }>,
  format: ImageResponseFormat | undefined,
  platform: string,
  clientSignal?: AbortSignal,
): Promise<Array<{ b64_json?: string; url?: string }>> {
  if (!format) return images;
  const shaped: Array<{ b64_json?: string; url?: string }> = [];
  for (const image of images) {
    if (format === 'b64_json') {
      shaped.push(!image.b64_json && image.url
        ? { ...image, b64_json: await imageUrlToBase64(image.url, platform, clientSignal) }
        : image);
    } else {
      shaped.push(image.b64_json && !image.url ? { ...image, url: imageDataUrl(image.b64_json) } : image);
    }
  }
  return shaped;
}

/** Generate image(s), failing over across providers serving the modality.
 *  `responseFormat` is the client's `response_format`; see applyImageResponseFormat. */
export async function runImageGeneration(
  model: string | undefined,
  params: ImageParams,
  clientSignal?: AbortSignal,
  responseFormat?: ImageResponseFormat,
): Promise<ImageResult> {
  // No retained adapter accepts source images for editing; reject the edit
  // form up front instead of failing over through the chain one 400 at a time.
  if (params.image?.length) {
    throw new MediaError('No image provider that can edit a source image is configured.', 400);
  }
  const chain = resolveMediaChain(model, 'image');
  let lastError: MediaError | null = null;
  // Only a chain rate limited end to end earns a Retry-After (the soonest).
  const hints = new RetryHintTracker();
  for (const row of chain) {
    throwIfClientGone(clientSignal);
    const tried = new Set<number>();
    do {
      // Cooled built-in keys are skipped outright; a cooled CUSTOM key must
      // reach reserveProviderCredential so the block is reported as a cooldown
      // (with the remaining delay) rather than "no usable keys" (#1174-era
      // behaviour the custom speech path shares).
      const { credential, budgetBlocked, cooldownBlocked, cooldownRetryAfterMs } = reserveProviderCredential(row, 0,
        keyId => tried.has(keyId) || (row.platform !== 'custom' && isOnCooldown(row.platform, row.model_id, keyId)));
      if (!credential) {
        if (budgetBlocked) {
          lastError = new MediaError('Monthly key budget exhausted', 429, 'quota_exceeded');
          hints.record(429, secondsUntilNextMonth() * 1000);
        }
        if (cooldownBlocked) {
          lastError ??= new MediaError('Provider keys are cooling down', 429);
          hints.record(429, cooldownRetryAfterMs);
        }
        break;
      }
      if (credential.id != null) tried.add(credential.id);
      const started = Date.now();
      try {
        const raw = await callImageProvider(row, credential, params, clientSignal);
        if (!raw.length || raw.every(i => !i.b64_json && !i.url)) {
          throw new MediaError('upstream returned no image', 502);
        }
        // Inside the try: a result that cannot be delivered in the requested
        // format counts as this provider failing, so the chain moves on.
        const images = await applyImageResponseFormat(raw, responseFormat, row.platform, clientSignal);
        logMedia(row, credential.id, 'success', Date.now() - started, null);
        return { platform: row.platform, modelId: row.model_id, images };
      } catch (err: any) {
        throwIfClientGone(clientSignal);
        const e = err instanceof MediaError ? err : new MediaError(String(err?.message ?? err), 502);
        logMedia(row, credential.id, 'error', Date.now() - started, e.message.slice(0, 300));
        if (row.platform === 'custom' && e.status === 429 && credential.id != null) {
          setCooldown(row.platform, row.model_id, credential.id, e.retryAfterMs);
        }
        lastError = e;
        hints.record(e.status, e.retryAfterMs);
        if (![401, 402, 403, 429].includes(e.status)) break;
      } finally {
        credential.release();
      }
    } while (row.platform === 'custom');
  }
  throw chainError('image', lastError, hints);
}

/** Generate a video, failing over across catalogued text-to-video providers.
 *  `clientSignal` is the API caller's connection: when it aborts, the in-flight
 *  upstream request is dropped and no further provider is tried.
 *  No domestic video provider ships an adapter, so the allowlist is empty and
 *  every request fails over to a clean 503 (stale legacy rows are filtered). */
export async function runVideoGeneration(
  model: string | undefined,
  params: VideoParams,
  clientSignal?: AbortSignal,
): Promise<VideoResult> {
  void params;
  void clientSignal;
  const chain = resolveMediaChain(model, 'video').filter(row => VIDEO_PLATFORMS.has(row.platform));
  if (chain.length === 0) {
    throw new MediaError('No enabled video providers configured.', 503);
  }
  throw new MediaError('No video adapter is available for the requested provider.', 503);
}

// ---------------------------------------------------------------------------
// Speech-to-text (/v1/audio/transcriptions)
//
// STT models live in media_models with modality='transcription'. A user can
// register their own OpenAI-compatible STT endpoint (platform 'custom') from
// the Keys page; those rows are keyed to an api_keys row and are never touched
// by catalog-sync. The adapter below is pure transport; everything
// model-specific (native subtitle support, upload ceiling, request flavor)
// rides on the row's meta_json. Key selection, failover, cooldowns, and
// request logging reuse the exact same machinery as the other media
// modalities above.

/** Per-model adapter metadata carried on the catalog entry (meta_json). */
export interface TranscriptionMeta {
  /** Subtitle formats the provider returns natively (e.g. ['vtt']). Formats
   *  not produced natively by the chain are refused with 400 at the route. */
  subtitleFormats?: string[];
  /** Provider upload ceiling in bytes; absent = MAX_TRANSCRIPTION_BYTES. */
  maxBytes?: number | null;
  /** Adapter request flavor where one platform hosts more than one deployment
   *  style. */
  requestStyle?: string | null;
}

/** Global upload ceiling enforced by the route (multer) so it can reject
 *  early with a clean OpenAI-shaped 413 instead of buffering an upload no
 *  provider can accept. Per-model catalog `maxBytes` may only lower this. */
export const MAX_TRANSCRIPTION_BYTES = 25 * 1024 * 1024;

/** A transcription candidate: a media_models row with its meta decoded. */
interface SttCandidate {
  id: number;
  platform: string;
  modelId: string;
  /** The api_keys row this model is bound to, or null to pick any healthy key
   *  for the platform. Custom endpoints ALWAYS carry one: reserveProviderCredential
   *  refuses to guess a key for platform 'custom', so dropping this here would
   *  silently skip every custom STT row. */
  keyId: number | null;
  nativeSubtitles: Set<string>;
  maxBytes: number;
  requestStyle: string | null;
}

function parseTranscriptionMeta(raw: string | null): TranscriptionMeta {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as TranscriptionMeta;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function toSttCandidate(row: MediaModelRow): SttCandidate {
  const meta = parseTranscriptionMeta(row.meta_json);
  const maxBytes =
    typeof meta.maxBytes === 'number' && meta.maxBytes > 0
      ? Math.min(meta.maxBytes, MAX_TRANSCRIPTION_BYTES)
      : MAX_TRANSCRIPTION_BYTES;
  return {
    id: row.id,
    platform: row.platform,
    modelId: row.model_id,
    keyId: row.key_id,
    nativeSubtitles: new Set(Array.isArray(meta.subtitleFormats) ? meta.subtitleFormats : []),
    maxBytes,
    requestStyle: typeof meta.requestStyle === 'string' ? meta.requestStyle : null,
  };
}

/** Model ids that mean "let the router decide". `whisper-1` is what stock
 *  OpenAI clients send by default, so it must route rather than 400. */
const TRANSCRIPTION_AUTO_IDS = new Set(['auto', 'whisper-1']);

export interface TranscriptionParams {
  file: Buffer;
  filename: string;
  mimeType?: string;
  language?: string;
  prompt?: string;
  temperature?: number;
  /** 'json' | 'text' | 'verbose_json' | 'vtt' (srt is rejected at the route). */
  responseFormat: string;
}

// Blob and fetch accept ArrayBuffer-backed views. Reuse the exact byte range
// of ordinary (possibly pooled) Buffers and copy shared memory at this boundary.
function transcriptionBytes(file: Buffer): Uint8Array<ArrayBuffer> {
  const { buffer, byteOffset, byteLength } = file;
  return buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer, byteOffset, byteLength)
    : new Uint8Array(file);
}

function transcriptionBlob(p: TranscriptionParams): Blob {
  return new Blob([transcriptionBytes(p.file)], { type: p.mimeType || 'application/octet-stream' });
}

export interface TranscriptionResult {
  platform: string;
  modelId: string;
  text: string;
  language?: string;
  duration?: number;
  segments?: unknown[];
  vtt?: string;
}

function resolveTranscriptionChain(model: string | undefined, responseFormat: string): SttCandidate[] {
  let chain = listMediaModels('transcription').map(toSttCandidate);
  if (chain.length === 0) {
    // Never-synced install (or the registry is empty): custom endpoints
    // register their own rows from the Keys page, so point the caller there
    // rather than pretending the model id is wrong.
    throw new MediaError(
      'No transcription models are configured yet. ' +
      'Register your own OpenAI-compatible endpoint from the Keys page, then retry.',
      503,
      'no_transcription_models',
    );
  }
  if (model && !TRANSCRIPTION_AUTO_IDS.has(model.toLowerCase())) {
    chain = chain.filter(m => m.modelId === model);
    if (chain.length === 0) {
      throw new MediaError(
        `Unknown transcription model '${model}'. Use 'auto', 'whisper-1', or a provider model id.`,
        400,
      );
    }
  }
  if (responseFormat === 'vtt') {
    chain = chain.filter(m => m.nativeSubtitles.has('vtt'));
    if (chain.length === 0) {
      throw new MediaError(
        "response_format 'vtt' is only served by providers that produce it natively; " +
        'the requested model does not.',
        400,
      );
    }
  }
  return chain;
}

async function callTranscriptionProvider(
  m: SttCandidate,
  credential: ProviderCredential,
  p: TranscriptionParams,
): Promise<Omit<TranscriptionResult, 'platform' | 'modelId'>> {
  const key = credential.key;
  const multipartBody = (): FormData => {
    const form = new FormData();
    form.append('file', transcriptionBlob(p), p.filename);
    form.append('model', m.modelId);
    if (p.language) form.append('language', p.language);
    if (p.prompt) form.append('prompt', p.prompt);
    if (p.temperature !== undefined) form.append('temperature', String(p.temperature));
    // 'text' is derived locally from the json shape so failover output stays
    // uniform; 'vtt' never reaches here (no native subtitle support is
    // declared for these rows, so resolveTranscriptionChain filters them).
    form.append('response_format', p.responseFormat === 'verbose_json' ? 'verbose_json' : 'json');
    // Never set Content-Type by hand — FormData supplies the boundary.
    return form;
  };
  switch (m.platform) {
    case 'siliconflow': {
      // SiliconFlow hosts Whisper ASR behind an OpenAI-compatible multipart
      // endpoint; the wire shape matches the custom case, only the host is fixed.
      const r = await mediaFetch('https://api.siliconflow.com/v1/audio/transcriptions', 'siliconflow', 'transcription', {
        method: 'POST',
        headers: { ...bearerAuthHeader(key) },
        body: multipartBody(),
      });
      const j = (await boundedMediaJson(r, MAX_TRANSCRIPTION_JSON_BYTES)) as { text?: string; language?: string; duration?: number; segments?: unknown[] };
      if (typeof j.text !== 'string') throw new MediaError('siliconflow endpoint returned no transcription text', 502);
      return { text: j.text, language: j.language, duration: j.duration, segments: j.segments };
    }
    case 'custom': {
      // Any OpenAI-compatible STT server (faster-whisper-server, LocalAI,
      // whisper.cpp's server, vLLM…). Multipart shape per the OpenAI API;
      // only the base URL and the optional key differ.
      if (!credential.baseUrl) throw new MediaError('custom transcription provider is missing base_url', 500);
      const r = await mediaFetch(`${credential.baseUrl}/audio/transcriptions`, 'custom', 'transcription', {
        method: 'POST',
        headers: { ...bearerAuthHeader(key) },
        body: multipartBody(),
      });
      const j = (await boundedMediaJson(r, MAX_TRANSCRIPTION_JSON_BYTES)) as { text?: string; language?: string; duration?: number; segments?: unknown[] };
      if (typeof j.text !== 'string') throw new MediaError('custom endpoint returned no transcription text', 502);
      return { text: j.text, language: j.language, duration: j.duration, segments: j.segments };
    }
    default:
      throw new MediaError(`no transcription adapter for platform '${m.platform}'`, 500);
  }
}

/** Transcribe audio, failing over across STT providers. 429s bench the
 *  (platform, model, key) triple through the standard cooldown machinery so a
 *  rate-limited key is skipped on subsequent requests, exactly like chat. */
export async function runTranscription(model: string | undefined, p: TranscriptionParams): Promise<TranscriptionResult> {
  const chain = resolveTranscriptionChain(model, p.responseFormat);
  const usable = chain.filter(m => p.file.length <= m.maxBytes);
  if (usable.length === 0) {
    const maxMb = Math.max(...chain.map(m => m.maxBytes)) / (1024 * 1024);
    throw new MediaError(`Audio file exceeds the ${maxMb} MB provider upload limit.`, 413);
  }
  let lastError: MediaError | null = null;
  // Only a chain rate limited end to end earns a Retry-After (the soonest).
  const hints = new RetryHintTracker();
  for (const m of usable) {
    const tried = new Set<number>();
    do {
      const { credential, budgetBlocked, cooldownBlocked, cooldownRetryAfterMs } = reserveProviderCredential(
        { platform: m.platform, key_id: m.keyId, model_id: m.modelId }, 0,
        keyId => tried.has(keyId) || (m.platform !== 'custom' && isOnCooldown(m.platform, m.modelId, keyId)));
      if (!credential) {
        if (budgetBlocked) {
          lastError = new MediaError('Monthly key budget exhausted', 429, 'quota_exceeded');
          hints.record(429, secondsUntilNextMonth() * 1000);
        }
        if (cooldownBlocked) {
          lastError ??= new MediaError('Provider keys are cooling down', 429);
          hints.record(429, cooldownRetryAfterMs);
        }
        break;
      }
      if (credential.id != null) tried.add(credential.id);
      const logRow = { id: m.id, platform: m.platform, model_id: m.modelId, modality: 'transcription' as const };
      const started = Date.now();
      try {
        const out = await callTranscriptionProvider(m, credential, p);
        if (p.responseFormat === 'vtt' && !out.vtt) {
          throw new MediaError('upstream returned no vtt subtitles', 502);
        }
        logMedia(logRow, credential.id, 'success', Date.now() - started, null);
        return { platform: m.platform, modelId: m.modelId, ...out };
      } catch (err: any) {
        const e = err instanceof MediaError ? err : new MediaError(String(err?.message ?? err), 502);
        logMedia(logRow, credential.id, 'error', Date.now() - started, e.message.slice(0, 300));
        if (e.status === 429 && credential.id != null) {
          setCooldown(m.platform, m.modelId, credential.id, e.retryAfterMs);
        }
        lastError = e;
        hints.record(e.status, e.retryAfterMs);
        if (![401, 402, 403, 429].includes(e.status)) break;
      } finally {
        credential.release();
      }
    } while (m.platform === 'custom');
  }
  throw chainError('transcription', lastError, hints);
}

/** Synthesize speech, failing over across providers serving the modality. */
export async function runSpeech(model: string | undefined, params: SpeechParams, localOwner = false): Promise<SpeechResult> {
  void localOwner;
  const chain = resolveMediaChain(model, 'audio');
  let lastError: MediaError | null = null;
  // Only a chain rate limited end to end earns a Retry-After (the soonest).
  const hints = new RetryHintTracker();
  for (const row of chain) {
    const tried = new Set<number>();
    do {
      const { credential, budgetBlocked, cooldownBlocked, cooldownRetryAfterMs } = reserveProviderCredential(row, 0, keyId => tried.has(keyId));
      if (!credential) {
        if (budgetBlocked) {
          lastError = new MediaError('Monthly key budget exhausted', 429, 'quota_exceeded');
          hints.record(429, secondsUntilNextMonth() * 1000);
        }
        if (cooldownBlocked) {
          lastError ??= new MediaError('Provider keys are cooling down', 429);
          hints.record(429, cooldownRetryAfterMs);
        }
        break;
      }
      if (credential.id != null) tried.add(credential.id);
      const started = Date.now();
      try {
        const out = await callSpeechProvider(row, credential, params);
        if (!out.audio.length) throw new MediaError('upstream returned no audio', 502);
        logMedia(row, credential.id, 'success', Date.now() - started, null);
        return { platform: row.platform, modelId: row.model_id, audio: out.audio, contentType: out.contentType };
      } catch (err: any) {
        const e = err instanceof MediaError ? err : new MediaError(String(err?.message ?? err), 502);
        logMedia(row, credential.id, 'error', Date.now() - started, e.message.slice(0, 300));
        if (row.platform === 'custom' && e.status === 429 && credential.id != null) {
          setCooldown(row.platform, row.model_id, credential.id, e.retryAfterMs);
        }
        lastError = e;
        hints.record(e.status, e.retryAfterMs);
        if (![401, 402, 403, 429].includes(e.status)) break;
      } finally {
        credential.release();
      }
    } while (row.platform === 'custom');
  }
  throw chainError('audio', lastError, hints);
}

async function callSpeechProvider(
  row: MediaModelRow,
  credential: ProviderCredential,
  p: SpeechParams,
): Promise<{ audio: Buffer; contentType: string }> {
  const key = credential.key;
  switch (row.platform) {
    case 'custom': {
      if (!credential.baseUrl) throw new MediaError('custom audio provider is missing base_url', 500);
      const fmt = p.format ?? 'mp3';
      const body: Record<string, unknown> = { model: row.model_id, input: p.input };
      if (p.voice) body.voice = p.voice;
      if (p.format) body.response_format = p.format;
      const r = await mediaFetch(`${credential.baseUrl}/audio/speech`, 'custom', 'audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearerAuthHeader(key) },
        body: JSON.stringify(body),
      });
      return {
        audio: await boundedMediaBody(r, MAX_SPEECH_BYTES),
        contentType: r.headers.get('content-type') ?? contentTypeFor(fmt),
      };
    }
    case 'siliconflow': {
      const fmt = p.format ?? 'mp3';
      const r = await mediaFetch('https://api.siliconflow.com/v1/audio/speech', 'siliconflow', 'audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: row.model_id,
          input: p.input,
          voice: siliconFlowVoice(row.model_id, p.voice),
          response_format: fmt,
        }),
      });
      return { audio: await boundedMediaBody(r, MAX_SPEECH_BYTES), contentType: contentTypeFor(fmt) };
    }
    default:
      throw new MediaError(`no speech adapter for platform '${row.platform}'`, 500);
  }
}
