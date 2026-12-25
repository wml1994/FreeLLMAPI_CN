import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { runImageGeneration, runVideoGeneration, runSpeech, runTranscription } from '../../services/media.js';
import { registerCustomMediaModel } from '../../services/custom-media-register.js';
import { clearCooldownsForKey, clearAllCooldowns, invalidateWindowUsage, resetLeases, isOnCooldown, setCooldown } from '../../services/ratelimit.js';
import { stubPublicDns } from '../helpers/dns.js';

// Fake relay hosts must resolve for the URL guard (#1875).
beforeEach(() => stubPublicDns());

const realFetch = globalThis.fetch;

function addKey(platform: string, raw = `${platform}-test-key`) {
  const { encrypted, iv, authTag } = encrypt(raw);
  getDb().prepare(`
    INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status, enabled)
    VALUES (?, 'test', ?, ?, ?, 'healthy', 1)
  `).run(platform, encrypted, iv, authTag);
}

function addCustomKey(baseUrl: string, raw = 'custom-media-key'): number {
  const { encrypted, iv, authTag } = encrypt(raw);
  const row = getDb().prepare(`
    INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
    VALUES ('custom', 'test', ?, ?, ?, 'healthy', 1, ?)
  `).run(encrypted, iv, authTag, baseUrl);
  return Number(row.lastInsertRowid);
}

function addMedia(
  platform: string,
  modelId: string,
  modality: 'image' | 'video' | 'audio',
  priority = 1,
  keyId: number | null = null,
  metaJson: string | null = null,
) {
  getDb().prepare(`
    INSERT INTO media_models (platform, model_id, display_name, modality, priority, enabled, quota_label, key_id, meta_json)
    VALUES (?, ?, ?, ?, ?, 1, '', ?, ?)
  `).run(platform, modelId, modelId, modality, priority, keyId, metaJson);
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('media service', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
    // Key ids repeat across tests (fresh :memory: DB), but the ratelimit module
    // keeps cooldowns, benches and window caches in module memory — clear them
    // so one test's 429 bench cannot leak into the next chain.
    clearAllCooldowns();
    resetLeases();
    invalidateWindowUsage();
  });

  it('migration creates the media_models table', () => {
    const cols = (getDb().prepare('PRAGMA table_info(media_models)').all() as { name: string }[]).map(c => c.name);
    expect(cols).toContain('modality');
    expect(cols).toContain('quota_label');
    expect(cols).toContain('key_id');
  });

  it('skips capped provider keys and keeps a reservation until image generation completes', async () => {
    addMedia('siliconflow', 'black-forest-labs/FLUX.1-schnell', 'image');
    addKey('siliconflow', 'spent-key');
    addKey('siliconflow', 'available-key');
    const db = getDb();
    const keys = db.prepare('SELECT id FROM api_keys ORDER BY id').all() as { id: number }[];
    db.prepare('UPDATE api_keys SET monthly_request_cap = 1').run();
    db.prepare(`INSERT INTO requests (platform, model_id, key_id, status, latency_ms)
      VALUES ('siliconflow', 'chat-model', ?, 'success', 1)`).run(keys[0].id);
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const first = runImageGeneration('auto', { prompt: 'a cat' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const request = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0][1];
    expect(new Headers(request.headers).get('Authorization')).toBe('Bearer available-key');
    await expect(runImageGeneration('auto', { prompt: 'a cat' })).rejects.toMatchObject({ status: 429, code: 'quota_exceeded' });
    finish(jsonResponse({ images: [{ url: 'https://x/1.png' }] }));
    await expect(first).resolves.toMatchObject({ platform: 'siliconflow' });
    expect(db.prepare('SELECT requests FROM key_monthly_usage WHERE key_id = ?').get(keys[1].id)).toEqual({ requests: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A failed attempt does not consume another request, and cannot leak its reservation.
    db.prepare('UPDATE api_keys SET monthly_request_cap = 2 WHERE id = ?').run(keys[1].id);
    fetchMock.mockResolvedValue(new Response('unavailable', { status: 503 }));
    await expect(runImageGeneration('auto', { prompt: 'a cat' })).rejects.toMatchObject({ status: 502 });
    fetchMock.mockResolvedValue(jsonResponse({ images: [{ url: 'https://x/2.png' }] }));
    await expect(runImageGeneration('auto', { prompt: 'a cat' })).resolves.toMatchObject({ platform: 'siliconflow' });
  });

  describe('image generation', () => {
    it('returns the soonest cooldown when every eligible custom image key is cooling down', async () => {
      const first = addCustomKey('https://media.example/v1', 'first-key');
      const second = addCustomKey('https://media.example/v1', 'second-key');
      const excluded = addCustomKey('https://media.example/v1', 'scoped-key');
      addMedia('custom', 'cooling-image', 'image', 1, first);
      getDb().prepare('UPDATE api_keys SET model_scope_json = ? WHERE id = ?').run('["other-model"]', excluded);
      setCooldown('custom', 'cooling-image', first, 120_000);
      setCooldown('custom', 'cooling-image', second, 180_000);
      setCooldown('custom', 'cooling-image', excluded, 1_000);
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as any;
      try {
        const err = await runImageGeneration('cooling-image', { prompt: 'a cat' }).catch(e => e);
        expect(err.status).toBe(429);
        expect(err.retryAfterMs).toBeGreaterThan(119_000);
        expect(err.retryAfterMs).toBeLessThanOrEqual(120_000);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        for (const id of [first, second, excluded]) clearCooldownsForKey(id);
      }
    });

    it('keeps an authentication failure when a sibling is cooling down', async () => {
      const active = addCustomKey('https://media.example/v1', 'active-key');
      const cooling = addCustomKey('https://media.example/v1', 'cooling-key');
      addMedia('custom', 'mixed-image', 'image', 1, active);
      setCooldown('custom', 'mixed-image', cooling, 120_000);
      const fetchMock = vi.fn(async () => new Response('invalid key', { status: 401 }));
      globalThis.fetch = fetchMock as any;
      try {
        const err = await runImageGeneration('mixed-image', { prompt: 'a cat' }).catch(e => e);
        expect(err.status).toBe(502);
        expect(err.retryAfterMs).toBeUndefined();
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        clearCooldownsForKey(cooling);
      }
    });

    it('uses the cooldown delay when another custom key has exhausted its monthly budget', async () => {
      const spent = addCustomKey('https://media.example/v1', 'spent-key');
      const cooling = addCustomKey('https://media.example/v1', 'cooling-key');
      addMedia('custom', 'budget-cooling-image', 'image', 1, spent);
      getDb().prepare('UPDATE api_keys SET monthly_request_cap = 1 WHERE id = ?').run(spent);
      getDb().prepare(`INSERT INTO requests (platform, model_id, key_id, status, latency_ms)
        VALUES ('custom', 'budget-cooling-image', ?, 'success', 1)`).run(spent);
      setCooldown('custom', 'budget-cooling-image', cooling, 120_000);
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as any;
      try {
        const err = await runImageGeneration('budget-cooling-image', { prompt: 'a cat' }).catch(e => e);
        expect(err.status).toBe(429);
        expect(err.retryAfterMs).toBeGreaterThan(119_000);
        expect(err.retryAfterMs).toBeLessThanOrEqual(120_000);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        clearCooldownsForKey(cooling);
      }
    });

    it('preserves the upstream transcription delay in its custom key cooldown', async () => {
      const keyId = addCustomKey('https://stt.example/v1', 'stt-key');
      getDb().prepare(`INSERT INTO media_models (platform, model_id, display_name, modality, priority, enabled, quota_label, key_id)
        VALUES ('custom', 'cooling-stt', 'STT', 'transcription', 1, 1, '', ?)`).run(keyId);
      const fetchMock = vi.fn(async () => new Response('slow down', { status: 429, headers: { 'retry-after': '300' } }));
      globalThis.fetch = fetchMock as any;
      const params = { file: Buffer.from('audio'), filename: 'clip.wav', responseFormat: 'json' };
      try {
        await expect(runTranscription('cooling-stt', params)).rejects.toMatchObject({ status: 429, retryAfterMs: 300_000 });
        const cooldown = getDb().prepare(`SELECT expires_at_ms FROM rate_limit_cooldowns
          WHERE platform = 'custom' AND model_id = 'cooling-stt' AND key_id = ?`).get(keyId) as { expires_at_ms: number };
        expect(cooldown.expires_at_ms - Date.now()).toBeGreaterThan(299_000);
        const err = await runTranscription('cooling-stt', params).catch(e => e);
        expect(err.status).toBe(429);
        expect(err.retryAfterMs).toBeGreaterThan(299_000);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        clearCooldownsForKey(keyId);
      }
    });

    function twoImageProviders() {
      addMedia('siliconflow', 'black-forest-labs/FLUX.1-schnell', 'image', 1);
      const keyId = addCustomKey('https://media.example/v1');
      addMedia('custom', 'flux-custom', 'image', 2, keyId);
      addKey('siliconflow');
    }
    const limited = (ra?: string) => new Response('slow down', { status: 429, headers: ra ? { 'retry-after': ra } : {} });
    const byHost = (siliconflow: () => Response, custom: () => Response) =>
      vi.fn(async (url: string) => (String(url).includes('media.example') ? custom() : siliconflow())) as any;

    it('relays the SOONEST Retry-After when every provider is rate-limited', async () => {
      twoImageProviders();
      globalThis.fetch = byHost(() => limited('5'), () => limited('60'));
      await expect(runImageGeneration('auto', { prompt: 'a cat' })).rejects.toMatchObject({ status: 429, retryAfterMs: 5_000 });
    });

    it('drops the hint when a rate-limited provider stated no delay', async () => {
      twoImageProviders();
      globalThis.fetch = byHost(() => limited('17'), () => limited());
      const err = await runImageGeneration('auto', { prompt: 'a cat' }).catch(e => e);
      expect(err.status).toBe(429);
      expect(err.retryAfterMs).toBeUndefined();
    });

    it('drops the hint when the chain ends in a non-rate-limit failure', async () => {
      twoImageProviders();
      globalThis.fetch = byHost(() => limited('17'), () => new Response('boom', { status: 500 }));
      const err = await runImageGeneration('auto', { prompt: 'a cat' }).catch(e => e);
      expect(err.status).toBe(502);
      expect(err.retryAfterMs).toBeUndefined();
    });

    it('fails over past a rate-limited provider', async () => {
      twoImageProviders();
      globalThis.fetch = byHost(() => limited('17'), () => jsonResponse({ data: [{ url: 'https://x/y.png' }] }));
      await expect(runImageGeneration('auto', { prompt: 'a cat' })).resolves.toMatchObject({ platform: 'custom' });
    });

    it('SiliconFlow: images[].url → url', async () => {
      addMedia('siliconflow', 'black-forest-labs/FLUX.1-schnell', 'image');
      addKey('siliconflow');
      globalThis.fetch = vi.fn(async () => jsonResponse({ images: [{ url: 'https://x/y.png' }] })) as any;
      const r = await runImageGeneration('black-forest-labs/FLUX.1-schnell', { prompt: 'x' });
      expect(r.images[0].url).toBe('https://x/y.png');
    });

    it('unknown model id → 400', async () => {
      addMedia('siliconflow', 'real-model', 'image');
      addKey('siliconflow');
      await expect(runImageGeneration('does-not-exist', { prompt: 'x' })).rejects.toMatchObject({ status: 400 });
    });

    it('no providers configured → 503', async () => {
      await expect(runImageGeneration('auto', { prompt: 'x' })).rejects.toMatchObject({ status: 503 });
    });

    it('fails over to the next provider on error (auto)', async () => {
      const keyId = addCustomKey('https://media.example/v1');
      addMedia('custom', 'flux-custom', 'image', 1, keyId);
      addMedia('siliconflow', 'flux-s', 'image', 2);
      addKey('siliconflow');
      globalThis.fetch = vi.fn(async (url: any) => {
        if (String(url).includes('media.example')) return new Response('upstream boom', { status: 500 });
        return jsonResponse({ images: [{ url: 'ok' }] });
      }) as any;
      const r = await runImageGeneration('auto', { prompt: 'x' });
      expect(r.platform).toBe('siliconflow');
      expect(r.images[0].url).toBe('ok');
    });

    it('skips a provider with no key, uses the one that has it (auto)', async () => {
      addMedia('siliconflow', 'flux-s', 'image', 1);   // no key added
      const keyId = addCustomKey('https://media.example/v1');
      addMedia('custom', 'flux-custom', 'image', 2, keyId);
      globalThis.fetch = vi.fn(async () => jsonResponse({ data: [{ url: 'ok' }] })) as any;
      const r = await runImageGeneration('auto', { prompt: 'x' });
      expect(r.platform).toBe('custom');
    });

    it('custom image models call the bound OpenAI-compatible endpoint', async () => {
      const keyId = addCustomKey('http://127.0.0.1:8282/v1', 'custom-image-key');
      addMedia('custom', 'local-image', 'image', 1, keyId);
      const fetchMock = vi.fn(async () => jsonResponse({ data: [{ url: 'https://example.test/image.png' }] }));
      globalThis.fetch = fetchMock as any;

      const r = await runImageGeneration('local-image', { prompt: 'a cat', n: 2, size: '512x512' });

      expect(r.platform).toBe('custom');
      expect(r.images[0].url).toBe('https://example.test/image.png');
      expect(String(fetchMock.mock.calls[0][0])).toBe('http://127.0.0.1:8282/v1/images/generations');
      const init = fetchMock.mock.calls[0][1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer custom-image-key');
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({ model: 'local-image', prompt: 'a cat', n: 2, size: '512x512' });
      const log = getDb().prepare("SELECT key_id FROM requests WHERE request_type = 'image' ORDER BY id DESC LIMIT 1").get() as { key_id: number };
      expect(log.key_id).toBe(keyId);
    });

    it('fails over between endpoints sharing an image model id with their own keys', async () => {
      const first = addCustomKey('http://127.0.0.1:8282/v1', 'first-key');
      const second = addCustomKey('http://127.0.0.1:8383/v1', 'second-key');
      for (const key of [first, second]) {
        registerCustomMediaModel(getDb(), key, { modelId: 'shared-image', displayName: null, modality: 'image' });
      }
      const fetchMock = vi.fn(async (url: string) => String(url).includes(':8282/')
        ? new Response('unavailable', { status: 503 })
        : jsonResponse({ data: [{ url: 'https://example.test/image.png' }] }));
      globalThis.fetch = fetchMock as any;
      await expect(runImageGeneration('shared-image', { prompt: 'a cat' })).resolves.toMatchObject({
        images: [{ url: 'https://example.test/image.png' }],
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
      expect(String(calls[0][0])).toContain(':8282/');
      expect(new Headers(calls[0][1].headers).get('Authorization')).toBe('Bearer first-key');
      expect(String(calls[1][0])).toContain(':8383/');
      expect(new Headers(calls[1][1].headers).get('Authorization')).toBe('Bearer second-key');
    });

    it('uses an enabled sibling key when the bound custom media key is disabled', async () => {
      const keyId = addCustomKey('http://127.0.0.1:8282/v1', 'disabled-key');
      addCustomKey('http://127.0.0.1:8282/v1', 'sibling-key');
      addCustomKey('http://127.0.0.1:8383/v1', 'other-endpoint-key');
      addMedia('custom', 'local-image', 'image', 1, keyId);
      getDb().prepare('UPDATE api_keys SET enabled = 0 WHERE id = ?').run(keyId);
      const fetchMock = vi.fn(async () => jsonResponse({ data: [{ url: 'https://example.test/image.png' }] }));
      globalThis.fetch = fetchMock as any;
      await expect(runImageGeneration('local-image', { prompt: 'a cat' })).resolves.toMatchObject({ platform: 'custom' });
      const call = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0];
      expect(String(call[0])).toBe('http://127.0.0.1:8282/v1/images/generations');
      expect(new Headers(call[1].headers).get('Authorization')).toBe('Bearer sibling-key');
    });

    it('tries another key on the same custom endpoint after a key failure', async () => {
      const keyId = addCustomKey('http://127.0.0.1:8282/v1', 'first-key');
      addCustomKey('http://127.0.0.1:8282/v1', 'second-key');
      addCustomKey('http://127.0.0.1:8383/v1', 'other-endpoint-key');
      addMedia('custom', 'local-image', 'image', 1, keyId);
      const fetchMock = vi.fn().mockResolvedValueOnce(new Response('invalid key', { status: 401 }))
        .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'https://example.test/image.png' }] }));
      globalThis.fetch = fetchMock as any;
      await expect(runImageGeneration('local-image', { prompt: 'a cat' })).resolves.toMatchObject({ platform: 'custom' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
      expect(calls.map(c => String(c[0]))).toEqual([
        'http://127.0.0.1:8282/v1/images/generations', 'http://127.0.0.1:8282/v1/images/generations',
      ]);
      expect(new Set(calls.map(c => new Headers(c[1].headers).get('Authorization'))))
        .toEqual(new Set(['Bearer first-key', 'Bearer second-key']));
    });

    it('does not use a sibling key scoped to a different model', async () => {
      const bound = addCustomKey('http://127.0.0.1:8282/v1', 'disabled-key');
      const sibling = addCustomKey('http://127.0.0.1:8282/v1', 'scoped-key');
      addMedia('custom', 'local-image', 'image', 1, bound);
      getDb().prepare('UPDATE api_keys SET enabled = 0 WHERE id = ?').run(bound);
      getDb().prepare('UPDATE api_keys SET model_scope_json = ? WHERE id = ?').run('["other-model"]', sibling);
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as any;
      await expect(runImageGeneration('local-image', { prompt: 'a cat' })).rejects.toMatchObject({ status: 502 });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('skips a sibling that has exhausted its monthly budget', async () => {
      const bound = addCustomKey('http://127.0.0.1:8282/v1', 'spent-key');
      addCustomKey('http://127.0.0.1:8282/v1', 'available-key');
      addMedia('custom', 'local-image', 'image', 1, bound);
      const db = getDb();
      db.prepare('UPDATE api_keys SET monthly_request_cap = 1 WHERE id = ?').run(bound);
      db.prepare(`INSERT INTO requests (platform, model_id, key_id, status, latency_ms)
        VALUES ('custom', 'local-image', ?, 'success', 1)`).run(bound);
      const fetchMock = vi.fn(async () => jsonResponse({ data: [{ url: 'https://example.test/image.png' }] }));
      globalThis.fetch = fetchMock as any;
      await runImageGeneration('local-image', { prompt: 'a cat' });
      const call = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0];
      expect(new Headers(call[1].headers).get('Authorization')).toBe('Bearer available-key');
    });

    it('cools a rate-limited custom image key before using its sibling', async () => {
      const first = addCustomKey('http://127.0.0.1:8282/v1', 'first-key');
      const second = addCustomKey('http://127.0.0.1:8282/v1', 'second-key');
      clearCooldownsForKey(first);
      clearCooldownsForKey(second);
      addMedia('custom', 'local-image', 'image', 1, first);
      const fetchMock = vi.fn().mockResolvedValueOnce(new Response('rate limit', { status: 429 }))
        .mockResolvedValueOnce(jsonResponse({ data: [{ url: 'https://example.test/image.png' }] }));
      globalThis.fetch = fetchMock as any;
      await runImageGeneration('local-image', { prompt: 'a cat' });
      const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
      const failed = new Headers(calls[0][1].headers).get('Authorization') === 'Bearer first-key' ? first : second;
      expect(isOnCooldown('custom', 'local-image', failed)).toBe(true);
      clearCooldownsForKey(first);
      clearCooldownsForKey(second);
    });

    it('does not repeat an ambiguous image failure with a sibling key', async () => {
      const keyId = addCustomKey('http://127.0.0.1:8282/v1', 'first-key');
      addCustomKey('http://127.0.0.1:8282/v1', 'second-key');
      addMedia('custom', 'local-image', 'image', 1, keyId);
      const fetchMock = vi.fn(async () => new Response('unavailable', { status: 503 }));
      globalThis.fetch = fetchMock as any;
      await expect(runImageGeneration('local-image', { prompt: 'a cat' })).rejects.toMatchObject({ status: 502 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('video generation', () => {
    it('answers 503: no video provider remains in the domestic-only build', async () => {
      await expect(runVideoGeneration('any-video', { prompt: 'x' })).rejects.toMatchObject({ status: 503 });
    });
  });

  describe('text-to-speech', () => {
    it('returns the remaining cooldown when every custom speech key is cooling down', async () => {
      const keyId = addCustomKey('https://speech.example/v1');
      addMedia('custom', 'cooling-speech', 'audio', 1, keyId);
      setCooldown('custom', 'cooling-speech', keyId, 120_000);
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as any;
      try {
        const err = await runSpeech('cooling-speech', { input: 'hello' }).catch(e => e);
        expect(err.status).toBe(429);
        expect(err.retryAfterMs).toBeGreaterThan(119_000);
        expect(err.retryAfterMs).toBeLessThanOrEqual(120_000);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        clearCooldownsForKey(keyId);
      }
    });

    it('SiliconFlow CosyVoice: maps OpenAI voices, accepts native names, and defaults unknown names', async () => {
      addMedia('siliconflow', 'FunAudioLLM/CosyVoice2-0.5B', 'audio');
      addKey('siliconflow');
      const fetchMock = vi.fn(async () =>
        new Response(Buffer.from('COSY'), { status: 200, headers: { 'content-type': 'audio/mpeg' } }));
      globalThis.fetch = fetchMock as any;
      const r = await runSpeech('FunAudioLLM/CosyVoice2-0.5B', { input: 'hi', voice: 'nova' });
      await runSpeech('FunAudioLLM/CosyVoice2-0.5B', { input: 'hi', voice: 'diana' });
      await runSpeech('FunAudioLLM/CosyVoice2-0.5B', { input: 'hi', voice: 'not-a-voice' });
      expect(r.contentType).toBe('audio/mpeg');
      expect(r.audio.toString()).toBe('COSY');
      const voices = fetchMock.mock.calls.map(call =>
        JSON.parse(String((call[1] as RequestInit).body)).voice,
      );
      expect(voices).toEqual([
        'FunAudioLLM/CosyVoice2-0.5B:anna',
        'FunAudioLLM/CosyVoice2-0.5B:diana',
        'FunAudioLLM/CosyVoice2-0.5B:alex',
      ]);
    });

    it('tries a sibling key after a custom speech key fails', async () => {
      const keyId = addCustomKey('http://127.0.0.1:8383/v1', 'first-key');
      addCustomKey('http://127.0.0.1:8383/v1', 'second-key');
      addMedia('custom', 'local-tts', 'audio', 1, keyId);
      const fetchMock = vi.fn().mockResolvedValueOnce(new Response('invalid key', { status: 401 }))
        .mockResolvedValueOnce(new Response(Buffer.from('MP3'), { status: 200, headers: { 'content-type': 'audio/mpeg' } }));
      globalThis.fetch = fetchMock as any;
      await expect(runSpeech('local-tts', { input: 'hello' })).resolves.toMatchObject({ platform: 'custom' });
      const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
      expect(calls).toHaveLength(2);
      expect(new Set(calls.map(c => new Headers(c[1].headers).get('Authorization'))))
        .toEqual(new Set(['Bearer first-key', 'Bearer second-key']));
    });

    it('custom audio models call the bound OpenAI-compatible endpoint', async () => {
      const keyId = addCustomKey('http://127.0.0.1:8383/v1', 'custom-audio-key');
      addMedia('custom', 'local-tts', 'audio', 1, keyId);
      const fetchMock = vi.fn(async () =>
        new Response(Buffer.from('MP3'), { status: 200, headers: { 'content-type': 'audio/mpeg' } })) as any;
      globalThis.fetch = fetchMock as any;

      const r = await runSpeech('local-tts', { input: 'hi', voice: 'alloy', format: 'mp3' });

      expect(r.platform).toBe('custom');
      expect(r.audio.toString()).toBe('MP3');
      expect(String(fetchMock.mock.calls[0][0])).toBe('http://127.0.0.1:8383/v1/audio/speech');
      const init = fetchMock.mock.calls[0][1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer custom-audio-key');
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({ model: 'local-tts', input: 'hi', voice: 'alloy', response_format: 'mp3' });
      const log = getDb().prepare("SELECT key_id FROM requests WHERE request_type = 'audio' ORDER BY id DESC LIMIT 1").get() as { key_id: number };
      expect(log.key_id).toBe(keyId);
    });
  });
});
