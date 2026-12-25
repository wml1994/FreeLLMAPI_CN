import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { runTranscription, MediaError, listMediaModels, MAX_TRANSCRIPTION_BYTES } from '../../services/media.js';
import { isOnCooldown, clearCooldownsForKey } from '../../services/ratelimit.js';

const realFetch = globalThis.fetch;

function addKey(platform: string, raw = `${platform}-test-key`): number {
  const { encrypted, iv, authTag } = encrypt(raw);
  const row = getDb().prepare(`
    INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status, enabled)
    VALUES (?, 'test', ?, ?, ?, 'healthy', 1)
  `).run(platform, encrypted, iv, authTag);
  return Number(row.lastInsertRowid);
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Seed the catalog-delivered STT registry (media_models, modality
 *  'transcription') exactly as the published `transcriptionModels` fragment
 *  would land it via catalog-sync. After the foreign-platform removal the
 *  hosted STT path is SiliconFlow; a local OpenAI-compatible STT box arrives
 *  as a 'custom' row seeded per-test. */
function seedTranscriptionModels(): void {
  const insert = getDb().prepare(`
    INSERT INTO media_models (platform, model_id, display_name, modality, priority, enabled, quota_label, meta_json)
    VALUES (?, ?, ?, 'transcription', ?, 1, '', ?)
  `);
  insert.run('siliconflow', 'whisper-large-v3-turbo', 'Whisper Large v3 Turbo (SiliconFlow)', 0,
    JSON.stringify({ maxBytes: 25 * 1024 * 1024 }));
  insert.run('siliconflow', 'whisper-large-v3', 'Whisper Large v3 (SiliconFlow)', 1,
    JSON.stringify({ maxBytes: 25 * 1024 * 1024 }));
}

const AUDIO = Buffer.from('RIFFfakewavbytes');

function params(overrides: Record<string, unknown> = {}) {
  return {
    file: AUDIO,
    filename: 'clip.wav',
    mimeType: 'audio/wav',
    responseFormat: 'json',
    ...overrides,
  } as any;
}

describe('transcription service', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    // Cooldowns live in a module-level map that outlives the per-test :memory:
    // DB; key ids restart at 1 in every test, so stale entries must be purged.
    for (let id = 1; id <= 10; id++) clearCooldownsForKey(id);
    seedTranscriptionModels();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  it('registry: enabled DB rows ordered by priority', () => {
    const rows = listMediaModels('transcription');
    expect(rows.map(m => m.platform)).toEqual(['siliconflow', 'siliconflow']);
    expect(rows.map(m => m.model_id)).toContain('whisper-large-v3-turbo');
    expect(rows.map(m => m.model_id)).toContain('whisper-large-v3');
  });

  it('empty registry (never-synced install) → 503 no_transcription_models, no fetch', async () => {
    getDb().prepare("DELETE FROM media_models WHERE modality = 'transcription'").run();
    addKey('siliconflow');
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;
    await expect(runTranscription('auto', params()))
      .rejects.toMatchObject({ status: 503, code: 'no_transcription_models' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a locally disabled row leaves the chain (pinning it → 400 unknown model)', async () => {
    getDb()
      .prepare("UPDATE media_models SET enabled = 0 WHERE model_id = 'whisper-large-v3'")
      .run();
    addKey('siliconflow');
    globalThis.fetch = vi.fn(async () => jsonResponse({ text: 'ok' })) as any;
    await expect(runTranscription('whisper-large-v3', params()))
      .rejects.toMatchObject({ status: 400 });
    // auto still routes via the remaining rows.
    const r = await runTranscription('auto', params());
    expect(r.modelId).toBe('whisper-large-v3-turbo');
  });

  it('siliconflow: sends multipart form to the OpenAI-compatible audio endpoint', async () => {
    addKey('siliconflow');
    const fetchMock = vi.fn(async () => jsonResponse({ text: 'hello world' }));
    globalThis.fetch = fetchMock as any;

    const r = await runTranscription('whisper-large-v3-turbo', params({ language: 'en', prompt: 'ctx', temperature: 0.2 }));

    expect(r.platform).toBe('siliconflow');
    expect(r.modelId).toBe('whisper-large-v3-turbo');
    expect(r.text).toBe('hello world');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.siliconflow.com/v1/audio/transcriptions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer siliconflow-test-key');
    // Content-Type must NOT be set by hand — FormData supplies the boundary.
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined();
    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe('whisper-large-v3-turbo');
    expect(form.get('language')).toBe('en');
    expect(form.get('prompt')).toBe('ctx');
    expect(form.get('temperature')).toBe('0.2');
    expect(form.get('response_format')).toBe('json');
    const file = form.get('file') as File;
    expect(file.name).toBe('clip.wav');
    expect(Buffer.from(await file.arrayBuffer()).equals(AUDIO)).toBe(true);
  });

  it('uploads only the selected bytes of a shared buffer in the multipart request', async () => {
    addKey('siliconflow');
    const file = Buffer.from(new SharedArrayBuffer(AUDIO.length + 2), 1, AUDIO.length);
    file.set(AUDIO);
    const fetchMock = vi.fn(async () => jsonResponse({ text: 'ok' }));
    globalThis.fetch = fetchMock as any;

    await runTranscription('whisper-large-v3-turbo', params({ file }));
    file.fill(0);

    const form = fetchMock.mock.calls[0][1]?.body as FormData;
    const uploaded = form.get('file') as File;
    expect(uploaded.type).toBe('audio/wav');
    expect(Buffer.from(await uploaded.arrayBuffer())).toEqual(AUDIO);
  });

  it('siliconflow: requests verbose_json upstream and passes segments through', async () => {
    addKey('siliconflow');
    const segments = [{ id: 0, start: 0, end: 1.5, text: 'hello' }];
    const fetchMock = vi.fn(async () =>
      jsonResponse({ text: 'hello', language: 'en', duration: 1.5, segments }));
    globalThis.fetch = fetchMock as any;

    const r = await runTranscription('whisper-large-v3', params({ responseFormat: 'verbose_json' }));
    const form = (fetchMock.mock.calls[0][1] as RequestInit).body as FormData;
    expect(form.get('response_format')).toBe('verbose_json');
    expect(r.segments).toEqual(segments);
    expect(r.language).toBe('en');
    expect(r.duration).toBe(1.5);
  });

  it('falls back to a custom endpoint when siliconflow returns 429, and benches the siliconflow key', async () => {
    const siliconflowKeyId = addKey('siliconflow');
    addCustomStt();
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('siliconflow.com')) {
        return jsonResponse({ error: { message: 'rate limited' } }, 429);
      }
      return jsonResponse({ text: 'custom fallback' });
    });
    globalThis.fetch = fetchMock as any;

    const r = await runTranscription('auto', params());
    expect(r.platform).toBe('custom');
    expect(r.text).toBe('custom fallback');
    // Both siliconflow models were attempted and benched via the standard cooldown machinery.
    expect(isOnCooldown('siliconflow', 'whisper-large-v3-turbo', siliconflowKeyId)).toBe(true);
    expect(isOnCooldown('siliconflow', 'whisper-large-v3', siliconflowKeyId)).toBe(true);

    // A second request skips the benched siliconflow key entirely.
    fetchMock.mockClear();
    await runTranscription('auto', params());
    const urls = fetchMock.mock.calls.map(c => String(c[0]));
    expect(urls.some(u => u.includes('siliconflow.com'))).toBe(false);
    expect(urls.some(u => u.includes('127.0.0.1:9911'))).toBe(true);
  });

  it("'whisper-1' routes like auto (stock OpenAI clients send it by default)", async () => {
    addKey('siliconflow');
    globalThis.fetch = vi.fn(async () => jsonResponse({ text: 'ok' })) as any;
    const r = await runTranscription('whisper-1', params());
    expect(r.platform).toBe('siliconflow');
  });

  it('unknown model → 400 MediaError', async () => {
    addKey('siliconflow');
    await expect(runTranscription('not-a-model', params()))
      .rejects.toMatchObject({ status: 400 });
  });

  it('vtt is refused — no hosted STT row declares native subtitles', async () => {
    addKey('siliconflow');
    await expect(runTranscription('auto', params({ responseFormat: 'vtt' })))
      .rejects.toMatchObject({ status: 400 });
  });

  it('vtt pinned to a siliconflow model → 400 (not produced natively)', async () => {
    addKey('siliconflow');
    await expect(runTranscription('whisper-large-v3', params({ responseFormat: 'vtt' })))
      .rejects.toMatchObject({ status: 400 });
  });

  it('oversized file → 413 before any provider is called', async () => {
    addKey('siliconflow');
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;
    const big = Buffer.alloc(MAX_TRANSCRIPTION_BYTES + 1);
    await expect(runTranscription('auto', params({ file: big })))
      .rejects.toMatchObject({ status: 413 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no usable keys → 503-family MediaError, no fetch', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;
    await expect(runTranscription('auto', params())).rejects.toBeInstanceOf(MediaError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // A user-registered OpenAI-compatible STT box (platform 'custom'). Its row
  // is bound to one api_keys row that carries the base_url —
  // getProviderCredential refuses to guess a key for 'custom', so the
  // candidate MUST carry key_id or the row is silently skipped.
  function addCustomStt(model = 'local-whisper', secret = 'stt-secret', baseUrl = 'http://127.0.0.1:9911/v1'): number {
    const { encrypted, iv, authTag } = encrypt(secret);
    const key = getDb().prepare(`
      INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
      VALUES ('custom', 'Local STT', ?, ?, ?, 'unknown', 1, ?)
    `).run(encrypted, iv, authTag, baseUrl);
    const keyId = Number(key.lastInsertRowid);
    getDb().prepare(`
      INSERT INTO media_models (platform, model_id, display_name, modality, priority, enabled, quota_label, key_id)
      VALUES ('custom', ?, 'Local Whisper', 'transcription', 99, 1, 'custom endpoint', ?)
    `).run(model, keyId);
    return keyId;
  }

  it('custom: multipart POST to the endpoint\'s own /audio/transcriptions with its key', async () => {
    addCustomStt();
    const fetchMock = vi.fn(async () => jsonResponse({ text: 'local text', language: 'en', duration: 3 }));
    globalThis.fetch = fetchMock as any;

    const r = await runTranscription('local-whisper', params({ language: 'en', prompt: 'ctx', temperature: 0.3 }));
    expect(r.platform).toBe('custom');
    expect(r.text).toBe('local text');
    expect(r.language).toBe('en');
    expect(r.duration).toBe(3);
    const model = getDb().prepare("SELECT id FROM media_models WHERE model_id = 'local-whisper'").get() as { id: number };
    expect(getDb().prepare("SELECT media_model_db_id FROM requests WHERE request_type = 'transcription'").get())
      .toEqual({ media_model_db_id: model.id });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:9911/v1/audio/transcriptions');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer stt-secret');
    // Content-Type must NOT be set by hand — FormData supplies the boundary.
    expect(headers['Content-Type']).toBeUndefined();
    const form = init.body as FormData;
    expect(form.get('model')).toBe('local-whisper');
    expect(form.get('language')).toBe('en');
    expect(form.get('prompt')).toBe('ctx');
    expect(form.get('temperature')).toBe('0.3');
    expect(form.get('response_format')).toBe('json');
    const file = form.get('file') as File;
    expect(file.name).toBe('clip.wav');
    expect(Buffer.from(await file.arrayBuffer()).equals(AUDIO)).toBe(true);
  });

  it('custom: the row is NOT skipped for want of a key (key_id must reach getProviderCredential)', async () => {
    // No catalog rows at all: if the custom candidate dropped its key_id the
    // chain would come up empty and this would throw instead of transcribing.
    getDb().prepare("DELETE FROM media_models WHERE platform = 'siliconflow'").run();
    addCustomStt();
    const fetchMock = vi.fn(async () => jsonResponse({ text: 'reached' }));
    globalThis.fetch = fetchMock as any;

    const r = await runTranscription('auto', params());
    expect(r.platform).toBe('custom');
    expect(r.text).toBe('reached');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('custom: verbose_json is asked for upstream and segments pass through', async () => {
    addCustomStt();
    const segments = [{ id: 0, start: 0, end: 1, text: 'local text' }];
    const fetchMock = vi.fn(async () => jsonResponse({ text: 'local text', segments }));
    globalThis.fetch = fetchMock as any;

    const r = await runTranscription('local-whisper', params({ responseFormat: 'verbose_json' }));
    const form = (fetchMock.mock.calls[0][1] as RequestInit).body as FormData;
    expect(form.get('response_format')).toBe('verbose_json');
    expect(r.segments).toEqual(segments);
  });

  it('custom: an endpoint whose key row lost its base_url fails loudly, not silently', async () => {
    const keyId = addCustomStt();
    getDb().prepare('UPDATE api_keys SET base_url = NULL WHERE id = ?').run(keyId);
    globalThis.fetch = vi.fn() as any;
    await expect(runTranscription('local-whisper', params()))
      .rejects.toMatchObject({ status: 502 }); // chainError wraps the 500 adapter error
  });

  it("custom: vtt is refused — no custom row declares native subtitles", async () => {
    addCustomStt();
    await expect(runTranscription('local-whisper', params({ responseFormat: 'vtt' })))
      .rejects.toMatchObject({ status: 400 });
  });

  it('logs transcription requests with request_type=transcription', async () => {
    addKey('siliconflow');
    globalThis.fetch = vi.fn(async () => jsonResponse({ text: 'logged' })) as any;
    await runTranscription('auto', params());
    const row = getDb()
      .prepare("SELECT platform, model_id, status, request_type FROM requests ORDER BY id DESC LIMIT 1")
      .get() as any;
    expect(row.platform).toBe('siliconflow');
    expect(row.request_type).toBe('transcription');
    expect(row.status).toBe('success');
  });
});
