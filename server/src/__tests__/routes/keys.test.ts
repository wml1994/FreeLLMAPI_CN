import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb } from '../../db/index.js';
import { decrypt } from '../../lib/crypto.js';
import { mintDashboardToken, isGatedApiPath } from '../helpers/auth.js';

let dashToken = '';

async function request(app: Express, method: string, path: string, body?: any) {
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', () => resolve()));
  const addr = server.address() as any;
  const url = `http://127.0.0.1:${addr.port}${path}`;

  const res = await fetch(url, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(isGatedApiPath(path) ? { Authorization: `Bearer ${dashToken}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => null);
  server.close();
  return { status: res.status, body: data };
}

async function multipartRequest(
  app: Express,
  path: string,
  field: 'file' | 'files',
  files: Array<{ filename: string; content: string; type?: string }>,
) {
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', () => resolve()));
  const addr = server.address() as any;
  const url = `http://127.0.0.1:${addr.port}${path}`;
  const form = new FormData();
  for (const file of files) {
    form.append(
      field,
      new Blob([file.content], { type: file.type ?? 'text/plain' }),
      file.filename,
    );
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...(isGatedApiPath(path) ? { Authorization: `Bearer ${dashToken}` } : {}),
    },
    body: form,
  });

  const data = await res.json().catch(() => null);
  server.close();
  return { status: res.status, body: data };
}

describe('Keys API', () => {
  let app: Express;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    app = createApp();
    dashToken = mintDashboardToken();
  });

  beforeEach(() => {
    const db = getDb();
    db.prepare('DELETE FROM api_keys').run();
  });

  it('GET /api/keys returns empty array initially', async () => {
    const { status, body } = await request(app, 'GET', '/api/keys');
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });

  it('POST /api/keys creates a new key', async () => {
    const { status, body } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
      label: 'My Groq Key',
    });

    expect(status).toBe(201);
    expect(body.platform).toBe('qiniu');
    expect(body.label).toBe('My Groq Key');
    expect(body.maskedKey).toContain('...');
  });

  it.each(['volcengine', 'modelscope', 'qianfan'])('adds a %s key without adding fresh catalog models', async platform => {
    const beforeM = (getDb().prepare('SELECT COUNT(*) AS n FROM models WHERE platform=?').get(platform) as { n: number }).n;
    const beforeMedia = (getDb().prepare('SELECT COUNT(*) AS n FROM media_models WHERE platform=?').get(platform) as { n: number }).n;
    const { status, body } = await request(app, 'POST', '/api/keys', { platform, key: 'synthetic-voice-key' });
    expect(status).toBe(201); expect(body.platform).toBe(platform);
    // The bundled baseline already seeds these platforms' catalog rows; adding
    // a key must not seed MORE rows.
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM models WHERE platform=?').get(platform)).toEqual({ n: beforeM });
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM media_models WHERE platform=?').get(platform)).toEqual({ n: beforeMedia });
  });

  it('GET /api/keys returns the created key', async () => {
    // First create a key
    await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
    });

    const { status, body } = await request(app, 'GET', '/api/keys');
    expect(status).toBe(200);
    expect(body).toHaveLength(1);
    expect(body[0].platform).toBe('qiniu');
  });

  it('GET /api/keys exposes verificationBasis (#1516, display-only)', async () => {
    // A fresh key has never been verified, so the basis is null; once a real
    // request upgrades it, the same row reads 'inference_verified'.
    await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
    });

    const first = await request(app, 'GET', '/api/keys');
    expect(first.status).toBe(200);
    expect(first.body).toHaveLength(1);
    expect(first.body[0].verificationBasis).toBeNull();

    getDb().prepare("UPDATE api_keys SET verification_basis = 'inference_verified'").run();
    const second = await request(app, 'GET', '/api/keys');
    expect(second.body[0].verificationBasis).toBe('inference_verified');
  });

  it('POST /api/keys warns when the platform has no catalog models yet (#438)', async () => {
    const db = getDb();
    // Simulate the case: a registered platform whose models aren't in this
    // install's catalog tier. Force it by disabling every qianfan row (a
    // fresh migrated DB already has zero qianfan models, but be explicit).
    db.prepare("UPDATE models SET enabled = 0 WHERE platform = 'qianfan'").run();

    const { status, body } = await request(app, 'POST', '/api/keys', {
      platform: 'qianfan',
      key: 'qianfan_test_key_123456',
    });
    expect(status).toBe(201);
    expect(body.modelsAvailable).toBe(0);
    expect(body.notice).toBeTruthy();
    expect(body.notice).toMatch(/no qianfan models/i);
  });

  it('#1327: the no-catalog notice names the provider base URL so the custom-provider workaround is actionable', async () => {
    const db = getDb();
    db.prepare("UPDATE models SET enabled = 0 WHERE platform = 'qianfan'").run();

    const { body } = await request(app, 'POST', '/api/keys', {
      platform: 'qianfan',
      key: 'qianfan_test_key_123456',
    });
    // Qianfan is an OpenAI-compat provider: the notice must quote its actual
    // base URL, which is what the workaround tells the user to paste.
    expect(body.notice).toMatch(/base URL https:\/\/qianfan\.baidubce\.com\/v2/);
  });

  it('#1327: a media-only provider whose TTS models are in the catalog gets no notice', async () => {
    const db = getDb();
    db.prepare("DELETE FROM media_models WHERE platform = 'qianfan'").run();
    db.prepare(`
      INSERT INTO media_models (platform, model_id, display_name, modality, priority, enabled)
      VALUES ('qianfan', 'tts-demo', 'Qianfan TTS Demo', 'audio', 1, 1)
    `).run();
    try {
      const { status, body } = await request(app, 'POST', '/api/keys', {
        platform: 'qianfan',
        key: 'qianfan_test_key_123456',
      });
      expect(status).toBe(201);
      expect(body.modelsAvailable).toBe(1);
      expect(body.notice).toBeUndefined();
    } finally {
      db.prepare("DELETE FROM media_models WHERE platform = 'qianfan'").run();
    }
  });

  it('#1327: a Premium install is not told to add a Premium license key', async () => {
    const db = getDb();
    db.prepare("UPDATE models SET enabled = 0 WHERE platform = 'qianfan'").run();
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('catalog_applied_tier', 'live')").run();
    try {
      const { body } = await request(app, 'POST', '/api/keys', {
        platform: 'qianfan',
        key: 'qianfan_test_key_123456',
      });
      expect(body.notice).toMatch(/Premium catalog does not list any qianfan models/);
      expect(body.notice).not.toMatch(/Add a Premium license key/);
      expect(body.notice).toMatch(/base URL https:\/\/qianfan\.baidubce\.com\/v2/);
    } finally {
      db.prepare("DELETE FROM settings WHERE key = 'catalog_applied_tier'").run();
    }
  });

  it('POST /api/keys does not warn when the platform has catalog models', async () => {
    const { status, body } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
    });
    expect(status).toBe(201);
    expect(body.modelsAvailable).toBeGreaterThan(0);
    expect(body.notice ?? null).toBeNull();
  });

  it('POST /api/keys accepts the modelscope platform (#581)', async () => {
    const { status, body } = await request(app, 'POST', '/api/keys', {
      platform: 'modelscope',
      key: 'ms-test-invalid-not-a-real-token',
      label: 'ModelScope test',
    });
    expect(status).toBe(201);
    expect(body.platform).toBe('modelscope');
    // Catalog rows land only after community testing (#581), so a fresh DB
    // has no modelscope models and the no-catalog-models notice is expected.
    expect(body.modelsAvailable).toBe(0);
  });

  it('POST /api/keys rejects invalid platform', async () => {
    const { status } = await request(app, 'POST', '/api/keys', {
      platform: 'invalid_platform',
      key: 'test',
    });
    expect(status).toBe(400);
  });

  it.each(['volcengine', 'modelscope', 'qianfan', 'xfyun'])('accepts a %s key without adding gated model rows', async platform => {
    const before = (getDb().prepare('SELECT COUNT(*) AS n FROM models WHERE platform = ?').get(platform) as { n: number }).n;
    const { status, body } = await request(app, 'POST', '/api/keys', {
      platform, key: 'not-a-real-test-key-12345', label: 'Gateway test',
    });
    expect(status).toBe(201);
    expect(body.platform).toBe(platform);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM models WHERE platform = ?').get(platform)).toEqual({ n: before });
  });

  it('POST /api/keys rejects missing key', async () => {
    const { status } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
    });
    expect(status).toBe(400);
  });

  it('accepts a key without adding chat or audio rows on top of the baseline', async () => {
    const beforeM = (getDb().prepare("SELECT COUNT(*) AS n FROM models WHERE platform='xfyun'").get() as { n: number }).n;
    const beforeMedia = (getDb().prepare("SELECT COUNT(*) AS n FROM media_models WHERE platform='xfyun'").get() as { n: number }).n;
    const { status, body } = await request(app, 'POST', '/api/keys', {
      platform: 'xfyun', key: 'xf_live_synthetic_key_not_real', label: 'Personal TTS',
    });
    expect(status).toBe(201); expect(body.platform).toBe('xfyun');
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM models WHERE platform='xfyun'").get()).toEqual({ n: beforeM });
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM media_models WHERE platform='xfyun'").get()).toEqual({ n: beforeMedia });
  });

  it('DELETE /api/keys/:id removes a key', async () => {
    const { body: created } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
    });

    const { status } = await request(app, 'DELETE', `/api/keys/${created.id}`);
    expect(status).toBe(200);

    const { body: after } = await request(app, 'GET', '/api/keys');
    expect(after).toHaveLength(0);
  });

  it('DELETE /api/keys/:id returns 404 for nonexistent key', async () => {
    const { status } = await request(app, 'DELETE', '/api/keys/99999');
    expect(status).toBe(404);
  });

  it('DELETE /api/keys/:id sweeps key-bound rows on standard platforms (#1516)', async () => {
    const { body: created } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
    });
    const db = getDb();
    // A key-bound chat row plus its fallback row, embedding row and media row.
    // Shared catalog rows (key_id NULL) must survive the delete.
    const chat = db.prepare(`
      INSERT INTO models (platform, model_id, display_name, intelligence_rank, speed_rank, size_label, key_id, enabled, source)
      VALUES ('qiniu', 'orphan-chat-1516', 'Orphan Chat', 50, 50, 'Large', ?, 1, 'user')
    `).run(created.id);
    db.prepare('INSERT INTO fallback_config (model_db_id, priority, enabled) VALUES (?, 9999, 1)').run(chat.lastInsertRowid);
    db.prepare(`
      INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label, key_id)
      VALUES ('fam-1516', 'qiniu', 'orphan-embed-1516', 'Orphan Embed', 768, 1, 1, 'test', ?)
    `).run(created.id);
    db.prepare(`
      INSERT INTO media_models (platform, model_id, display_name, modality, priority, enabled, quota_label, key_id)
      VALUES ('qiniu', 'orphan-tts-1516', 'Orphan TTS', 'audio', 1, 1, 'test', ?)
    `).run(created.id);
    const sharedBefore = (db.prepare("SELECT COUNT(*) AS n FROM models WHERE platform = 'qiniu' AND key_id IS NULL").get() as { n: number }).n;

    const { status } = await request(app, 'DELETE', `/api/keys/${created.id}`);
    expect(status).toBe(200);

    expect(db.prepare('SELECT COUNT(*) AS n FROM models WHERE key_id = ?').get(created.id)).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM embedding_models WHERE key_id = ?').get(created.id)).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM media_models WHERE key_id = ?').get(created.id)).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM fallback_config WHERE model_db_id = ?').get(chat.lastInsertRowid)).toEqual({ n: 0 });
    // Shared catalog rows are untouched.
    expect(db.prepare("SELECT COUNT(*) AS n FROM models WHERE platform = 'qiniu' AND key_id IS NULL").get()).toEqual({ n: sharedBefore });
  });

  it('PATCH /api/keys/:id updates label', async () => {
    const { body: created } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
    });

    const { status, body } = await request(app, 'PATCH', `/api/keys/${created.id}`, {
      label: 'Production key',
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.label).toBe('Production key');

    const { body: keys } = await request(app, 'GET', '/api/keys');
    expect(keys[0].label).toBe('Production key');
  });

  it('PATCH /api/keys/:id updates both enabled and label', async () => {
    const { body: created } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
    });

    const { status, body } = await request(app, 'PATCH', `/api/keys/${created.id}`, {
      enabled: false,
      label: 'Disabled key',
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.enabled).toBe(false);
    expect(body.label).toBe('Disabled key');

    const { body: keys } = await request(app, 'GET', '/api/keys');
    expect(keys[0].enabled).toBe(false);
    expect(keys[0].label).toBe('Disabled key');
  });

  it('PATCH /api/keys/:id replaces the credential without changing its stable identity', async () => {
    const { body: created } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_old_key_123456',
      label: 'Before',
    });
    getDb().prepare(`
      INSERT INTO rate_limit_cooldowns (platform, model_id, key_id, expires_at_ms)
      VALUES ('qiniu', 'llama-3.3-70b', ?, ?)
    `).run(created.id, Date.now() + 60_000);

    const { status, body } = await request(app, 'PATCH', `/api/keys/${created.id}`, {
      key: 'gsk_new_key_654321',
    });

    expect(status).toBe(200);
    expect(body.maskedKey).toContain('gsk_new_key_654321'.slice(-4));
    const row = getDb().prepare('SELECT * FROM api_keys WHERE id = ?').get(created.id) as any;
    expect(decrypt(row.encrypted_key, row.iv, row.auth_tag)).toBe('gsk_new_key_654321');
    expect(row.platform).toBe('qiniu');
    expect(row.label).toBe('Before');
    expect(row.enabled).toBe(1);
    expect(row.status).toBe('unknown');
    expect(row.last_checked_at).toBeNull();
    expect(row.last_health_error).toBeNull();
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM rate_limit_cooldowns WHERE key_id = ?')
      .get(created.id)).toEqual({ n: 0 });
  });

  // #1331: key-optional providers were removed with the foreign gateways; a
  // plain platform just takes the key.
  const storedKey = (id: number) => {
    const row = getDb().prepare('SELECT encrypted_key, iv, auth_tag FROM api_keys WHERE id = ?').get(id) as any;
    return decrypt(row.encrypted_key, row.iv, row.auth_tag);
  };

  it('PATCH /api/keys/:id stores a real key encrypted', async () => {
    const { status, body } = await request(app, 'POST', '/api/keys', { platform: 'longcat', key: ' longcat-secret-123 ', label: 'mine' });

    expect(status).toBe(201);
    expect(body.maskedKey).not.toContain('longcat-secret-123');
    expect(storedKey(body.id)).toBe('longcat-secret-123');
    const { body: keys } = await request(app, 'GET', '/api/keys');
    expect(keys[0]).toMatchObject({ platform: 'longcat', label: 'mine', keyless: false, keyOptional: false, exportable: true });
  });

  it('POST /api/keys adds a second real key alongside an existing one', async () => {
    const { body: a } = await request(app, 'POST', '/api/keys', { platform: 'antdigital', key: 'antd-a' });
    const { status, body: b } = await request(app, 'POST', '/api/keys', { platform: 'antdigital', key: 'antd-b' });

    expect(status).toBe(201);
    expect(b.id).not.toBe(a.id);
    expect(storedKey(a.id)).toBe('antd-a');
    expect(storedKey(b.id)).toBe('antd-b');
  });

  it('PATCH /api/keys/:id leaves health state alone when the submitted key is unchanged', async () => {
    const { body: created } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_same_key_123456',
    });
    getDb().prepare(`
      UPDATE api_keys
         SET status = 'healthy', last_checked_at = datetime('now'), last_health_error = NULL
       WHERE id = ?
    `).run(created.id);

    const { status } = await request(app, 'PATCH', `/api/keys/${created.id}`, {
      key: 'gsk_same_key_123456',
    });

    expect(status).toBe(200);
    const row = getDb().prepare('SELECT status, last_checked_at FROM api_keys WHERE id = ?').get(created.id) as any;
    expect(row.status).toBe('healthy');
    expect(row.last_checked_at).toBeTruthy();
  });

  it('PATCH /api/keys/:id clears label', async () => {
    const { body: created } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
      label: 'Temporary label',
    });

    const { status, body } = await request(app, 'PATCH', `/api/keys/${created.id}`, {
      label: '',
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.label).toBe('');

    const { body: keys } = await request(app, 'GET', '/api/keys');
    expect(keys[0].label).toBe('');
  });

  it('PATCH /api/keys/:id returns 400 when no fields provided', async () => {
    const { body: created } = await request(app, 'POST', '/api/keys', {
      platform: 'qiniu',
      key: 'gsk_test123456789',
    });

    const { status } = await request(app, 'PATCH', `/api/keys/${created.id}`, {});
    expect(status).toBe(400);
  });

  it('PATCH /api/keys/:id returns 404 for nonexistent key', async () => {
    const { status } = await request(app, 'PATCH', '/api/keys/99999', { label: 'test' });
    expect(status).toBe(404);
  });

  describe('key import', () => {
    it('previews keys from multiple supported files', async () => {
      const { status, body } = await multipartRequest(app, '/api/keys/preview', 'files', [
        { filename: 'keys.env', content: 'ZHIPU_API_KEY=zp_test123\nOPENAI_API_KEY=sk-openai-test' },
        { filename: 'more.jsonc', content: '{ // comment\n "VOLCENGINE_API_KEY": "volc_test456",\n}' },
      ]);

      expect(status).toBe(200);
      expect(body.keys).toEqual([
        { keyName: 'ZHIPU_API_KEY', keyValue: 'zp_test123', detectedPlatform: 'zhipu', prefix: 'ZHIPU_', isDuplicate: false },
        { keyName: 'OPENAI_API_KEY', keyValue: 'sk-openai-test', detectedPlatform: null, prefix: 'OPENAI_', isDuplicate: false },
        { keyName: 'VOLCENGINE_API_KEY', keyValue: 'volc_test456', detectedPlatform: 'volcengine', prefix: 'VOLCENGINE_', isDuplicate: false },
      ]);
      expect(body.total).toBe(3);
      expect(body.duplicates).toBe(0);
    });

    it('imports selected preview rows', async () => {
      const { status, body } = await request(app, 'POST', '/api/keys/import-selected', {
        keys: [
          { keyName: 'ZHIPU_API_KEY', keyValue: 'zp_test123', platform: 'zhipu' },
          { keyName: 'VOLCENGINE_API_KEY', keyValue: 'volc_test456', platform: 'volcengine' },
        ],
      });

      expect(status).toBe(200);
      expect(body).toMatchObject({ imported: 2, skipped: [], errors: [], total: 2 });

      const { body: keys } = await request(app, 'GET', '/api/keys');
      expect(keys.map((key: any) => key.platform).sort()).toEqual(['volcengine', 'zhipu']);
    });

    it('auto-imports recognized keys from one file and skips unknown providers', async () => {
      const { status, body } = await multipartRequest(app, '/api/keys/import', 'file', [
        { filename: 'keys.env', content: 'ZHIPU_API_KEY=zp_test123\nOPENAI_API_KEY=sk-openai-test' },
      ]);

      expect(status).toBe(200);
      expect(body.imported).toBe(1);
      expect(body.skipped).toContain('OPENAI_API_KEY');

      const { body: keys } = await request(app, 'GET', '/api/keys');
      expect(keys).toHaveLength(1);
      expect(keys[0].platform).toBe('zhipu');
    });

    it('rejects unsupported files and malformed JSON uploads', async () => {
      const unsupported = await multipartRequest(app, '/api/keys/preview', 'files', [
        { filename: 'keys.js', content: 'module.exports = {}' },
      ]);
      expect(unsupported.status).toBe(400);
      expect(unsupported.body.error.message).toBe('Unsupported file type');

      const malformed = await multipartRequest(app, '/api/keys/import', 'file', [
        { filename: 'keys.json', content: '{bad json' },
      ]);
      expect(malformed.status).toBe(400);
      expect(malformed.body.error.message).toBe('Invalid JSON format');
    });
  });

  // #705: the dashboard only ever had the platform-wide switch, which for the
  // Custom group meant every endpoint the operator runs. These are the two
  // scopes it now offers, kept honest against each other.
  describe('enable scope', () => {
    async function addKey(platform: string, key: string) {
      const { body } = await request(app, 'POST', '/api/keys', { platform, key });
      return body.id as number;
    }
    const enabledById = async () => {
      const { body } = await request(app, 'GET', '/api/keys');
      return Object.fromEntries((body as any[]).map(k => [k.id, k.enabled]));
    };

    it('PATCH /api/keys/:id disables one key and leaves its siblings alone', async () => {
      const first = await addKey('qiniu', 'gsk_first_key_123');
      const second = await addKey('qiniu', 'gsk_second_key_456');

      const { status } = await request(app, 'PATCH', `/api/keys/${first}`, { enabled: false });

      expect(status).toBe(200);
      expect(await enabledById()).toEqual({ [first]: false, [second]: true });
    });

    it('PATCH /api/keys/platform/:platform still writes every key of that platform', async () => {
      const first = await addKey('qiniu', 'gsk_first_key_123');
      const second = await addKey('qiniu', 'gsk_second_key_456');
      const other = await addKey('siliconflowcn', 'csk_other_key_789');

      const { body } = await request(app, 'PATCH', '/api/keys/platform/qiniu', { enabled: false });

      expect(body.updatedKeys).toBe(2);
      expect(await enabledById()).toEqual({ [first]: false, [second]: false, [other]: true });
    });

    it('re-enables a single key of a platform that was switched off wholesale', async () => {
      const first = await addKey('qiniu', 'gsk_first_key_123');
      const second = await addKey('qiniu', 'gsk_second_key_456');
      await request(app, 'PATCH', '/api/keys/platform/qiniu', { enabled: false });

      await request(app, 'PATCH', `/api/keys/${second}`, { enabled: true });

      expect(await enabledById()).toEqual({ [first]: false, [second]: true });
    });

    it('404s a key that does not exist', async () => {
      const { status } = await request(app, 'PATCH', '/api/keys/99999', { enabled: false });
      expect(status).toBe(404);
    });
  });
});
