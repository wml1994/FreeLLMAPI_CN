import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { MAX_TRANSCRIPTION_BYTES } from '../../services/media.js';
import { clearCooldownsForKey } from '../../services/ratelimit.js';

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
 *  would land it via catalog-sync. */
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

interface MultipartOpts {
  file?: { bytes: Buffer; name: string; type?: string } | null;
  fields?: Record<string, string>;
  auth?: string | null;
}

/** POST multipart/form-data to /v1/audio/transcriptions on a live listener,
 *  using the saved real fetch so a mocked globalThis.fetch only intercepts
 *  upstream provider calls. */
async function postTranscription(app: Express, opts: MultipartOpts) {
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', () => resolve()));
  const addr = server.address() as any;
  const form = new FormData();
  if (opts.file) {
    form.append('file', new Blob([opts.file.bytes], { type: opts.file.type ?? 'audio/wav' }), opts.file.name);
  }
  for (const [k, v] of Object.entries(opts.fields ?? {})) form.append(k, v);
  const headers: Record<string, string> = {};
  if (opts.auth !== null) headers.Authorization = `Bearer ${opts.auth ?? getUnifiedApiKey()}`;
  const res = await realFetch(`http://127.0.0.1:${addr.port}/v1/audio/transcriptions`, {
    method: 'POST',
    headers,
    body: form,
  });
  const raw = await res.text();
  server.close();
  let json: any = null;
  try { json = JSON.parse(raw); } catch {}
  return { status: res.status, body: json, raw, headers: res.headers };
}

const AUDIO = Buffer.from('RIFFfakewavbytes');

describe('POST /v1/audio/transcriptions', () => {
  let app: Express;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    for (let id = 1; id <= 10; id++) clearCooldownsForKey(id);
    seedTranscriptionModels();
    app = createApp();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  it('401 without an API key', async () => {
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1' },
      auth: null,
    });
    expect(status).toBe(401);
    expect(body.error.type).toBe('authentication_error');
  });

  it('401 with a wrong key', async () => {
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1' },
      auth: 'myfreeapi-wrong-key',
    });
    expect(status).toBe(401);
    expect(body.error.type).toBe('authentication_error');
  });

  it('400 when the file part is missing', async () => {
    const { status, body } = await postTranscription(app, {
      file: null,
      fields: { model: 'whisper-1' },
    });
    expect(status).toBe(400);
    expect(body.error.type).toBe('invalid_request_error');
    expect(body.error.message).toContain('file');
  });

  it('400 when model is missing', async () => {
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
    });
    expect(status).toBe(400);
    expect(body.error.type).toBe('invalid_request_error');
    expect(body.error.message).toContain('model');
  });

  it('413 OpenAI-shaped error when the upload exceeds the size limit', async () => {
    const big = Buffer.alloc(MAX_TRANSCRIPTION_BYTES + 1);
    const { status, body } = await postTranscription(app, {
      file: { bytes: big, name: 'big.wav' },
      fields: { model: 'whisper-1' },
    });
    expect(status).toBe(413);
    expect(body.error.type).toBe('invalid_request_error');
    expect(body.error.code).toBe('file_too_large');
  });

  it("400 unsupported_format for response_format 'srt'", async () => {
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1', response_format: 'srt' },
    });
    expect(status).toBe(400);
    expect(body.error.code).toBe('unsupported_format');
  });

  it('400 for an unrecognized response_format', async () => {
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1', response_format: 'yaml' },
    });
    expect(status).toBe(400);
    expect(body.error.type).toBe('invalid_request_error');
  });

  it('400 for an out-of-range temperature', async () => {
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1', temperature: '3' },
    });
    expect(status).toBe(400);
    expect(body.error.message).toContain('temperature');
  });

  it('default json format returns {"text": ...} and provider headers', async () => {
    addKey('siliconflow');
    globalThis.fetch = vi.fn(async () => jsonResponse({ text: 'hello from siliconflow' })) as any;
    const { status, body, headers } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1' },
    });
    expect(status).toBe(200);
    expect(body).toEqual({ text: 'hello from siliconflow' });
    expect(headers.get('x-provider')).toBe('siliconflow');
  });

  it("response_format 'text' returns the plain string", async () => {
    addKey('siliconflow');
    globalThis.fetch = vi.fn(async () => jsonResponse({ text: 'plain words' })) as any;
    const { status, raw, headers } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1', response_format: 'text' },
    });
    expect(status).toBe(200);
    expect(raw).toBe('plain words');
    expect(headers.get('content-type')).toContain('text/plain');
  });

  it("response_format 'verbose_json' returns the OpenAI verbose shape when segments exist", async () => {
    addKey('siliconflow');
    const segments = [{ id: 0, start: 0, end: 1, text: 'hi' }];
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ text: 'hi', language: 'en', duration: 1, segments })) as any;
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1', response_format: 'verbose_json' },
    });
    expect(status).toBe(200);
    expect(body.task).toBe('transcribe');
    expect(body.language).toBe('en');
    expect(body.duration).toBe(1);
    expect(body.segments).toEqual(segments);
  });

  it("'verbose_json' falls back to the plain json shape when the provider has no segments", async () => {
    addKey('siliconflow');
    globalThis.fetch = vi.fn(async () => jsonResponse({ text: 'no segments here' })) as any;
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1', response_format: 'verbose_json' },
    });
    expect(status).toBe(200);
    expect(body).toEqual({ text: 'no segments here' });
  });

  it('falls over to a custom endpoint when siliconflow is rate-limited (429)', async () => {
    addKey('siliconflow');
    const { encrypted, iv, authTag } = encrypt('stt-secret');
    const keyRow = getDb().prepare(`
      INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
      VALUES ('custom', 'Local STT', ?, ?, ?, 'unknown', 1, 'http://127.0.0.1:9911/v1')
    `).run(encrypted, iv, authTag);
    getDb().prepare(`
      INSERT INTO media_models (platform, model_id, display_name, modality, priority, enabled, quota_label, key_id)
      VALUES ('custom', 'local-whisper', 'Local Whisper', 'transcription', 99, 1, 'custom endpoint', ?)
    `).run(Number(keyRow.lastInsertRowid));
    globalThis.fetch = vi.fn(async (url: any) => {
      if (String(url).includes('siliconflow.com')) return jsonResponse({ error: { message: 'slow down' } }, 429);
      return jsonResponse({ text: 'custom text' });
    }) as any;
    const { status, body, headers } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1' },
    });
    expect(status).toBe(200);
    expect(body).toEqual({ text: 'custom text' });
    expect(headers.get('x-provider')).toBe('custom');
  });

  it('429 rate_limit_error when every provider is rate-limited', async () => {
    addKey('siliconflow');
    globalThis.fetch = vi.fn(async () => jsonResponse({ error: { message: 'slow down' } }, 429)) as any;
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1' },
    });
    expect(status).toBe(429);
    expect(body.error.type).toBe('rate_limit_error');
  });

  it("503 with code 'no_transcription_models' when the registry has never been synced", async () => {
    getDb().prepare("DELETE FROM media_models WHERE modality = 'transcription'").run();
    addKey('siliconflow');
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1' },
    });
    expect(status).toBe(503);
    expect(body.error.type).toBe('server_error');
    expect(body.error.code).toBe('no_transcription_models');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("response_format 'vtt' → 400 (no hosted STT row declares native subtitles)", async () => {
    addKey('siliconflow');
    const { status, body } = await postTranscription(app, {
      file: { bytes: AUDIO, name: 'a.wav' },
      fields: { model: 'whisper-1', response_format: 'vtt' },
    });
    expect(status).toBe(400);
    expect(body.error.type).toBe('invalid_request_error');
  });
});
