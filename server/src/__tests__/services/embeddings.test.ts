import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MockedFunction } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { resolveFamily, getDefaultFamily, runEmbeddings } from '../../services/embeddings.js';
import { clearCooldownsForKey, clearAllCooldowns, invalidateWindowUsage, resetLeases, setCooldown } from '../../services/ratelimit.js';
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

function addCustomKey(baseUrl: string, raw = 'custom-test-key'): number {
  const { encrypted, iv, authTag } = encrypt(raw);
  const row = getDb().prepare(`
    INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
    VALUES ('custom', 'test', ?, ?, ?, 'healthy', 1, ?)
  `).run(encrypted, iv, authTag, baseUrl);
  return Number(row.lastInsertRowid);
}

function okEmbeddingResponse(dims: number, count = 1) {
  return new Response(JSON.stringify({
    data: Array.from({ length: count }, (_, i) => ({ index: i, embedding: Array(dims).fill(0.1) })),
    usage: { prompt_tokens: 3 },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

// Typed fetch mock so .mock.calls is properly indexed without `as any` on
// every call site. The cast on assignment to globalThis.fetch is unavoidable
// because globalThis.fetch in lib.dom is typed loosely; this is the same
// pattern the test suite uses for globalThis.fetch overrides throughout.
function mockFetch(impl: typeof fetch): MockedFunction<typeof fetch> {
  const m = vi.fn(impl) as MockedFunction<typeof fetch>;
  globalThis.fetch = m as unknown as typeof fetch;
  return m;
}

/** Seed a two-provider family: SiliconFlow first, a custom endpoint second —
 *  the domestic-only replacement for the retired nvidia/openrouter pairs.
 *  Each call gets its OWN family/model ids: the ratelimit module keeps
 *  cooldowns in module memory keyed by platform+model+key, and key ids repeat
 *  across tests (fresh DB), so shared ids would leak 429 benches into the
 *  next test's chain. */
let familySeq = 0;
function addFamilyPair(_family: string, customKeyId: number, dims = 8) {
  const family = `pair-${++familySeq}`;
  getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label)
    VALUES (?, 'siliconflow', 'BAAI/bge-large-zh-v1.5', 'BGE-large-zh', ?, 1, 1, '')`).run(family, dims);
  getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label, key_id)
    VALUES (?, 'custom', ?, 'Local', ?, 2, 1, '', ?)`).run(family, `${family}-local`, dims, customKeyId);
  return family;
}

describe('embeddings service', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
    clearAllCooldowns();
    resetLeases();
    invalidateWindowUsage();
  });

  it('returns the remaining cooldown when every custom embedding key is cooling down', async () => {
    const keyId = addCustomKey('https://embeddings.example/v1');
    getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label, key_id)
      VALUES ('cooling-embed', 'custom', 'cooling-embed', 'Local', 2, 1, 1, '', ?)`).run(keyId);
    setCooldown('custom', 'cooling-embed', keyId, 120_000);
    const fetchMock = mockFetch(vi.fn());
    try {
      const err = await runEmbeddings('cooling-embed', ['hello']).catch(e => e);
      expect(err.status).toBe(429);
      expect(err.retryAfterMs).toBeGreaterThan(119_000);
      expect(err.retryAfterMs).toBeLessThanOrEqual(120_000);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      clearCooldownsForKey(keyId);
    }
  });

  it('routes catalog-managed siliconflow embeddings with bearer auth, sorted vectors and usage', async () => {
    addKey('siliconflow');
    getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label)
      VALUES ('sf-test-embed', 'siliconflow', 'BAAI/bge-large-zh-v1.5', 'BGE-large-zh', 2, 1, 1, '免费档')`).run();
    const fetch = mockFetch(async () => new Response(JSON.stringify({
      data: [{ index: 1, embedding: [0.3, 0.4] }, { index: 0, embedding: [0.1, 0.2] }], usage: { prompt_tokens: 7 },
    })));
    const result = await runEmbeddings('sf-test-embed', ['first', 'second']);
    expect(fetch.mock.calls[0][0]).toBe('https://api.siliconflow.com/v1/embeddings');
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get('authorization')).toBe('Bearer siliconflow-test-key');
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ model: 'BAAI/bge-large-zh-v1.5', input: ['first', 'second'] });
    expect(result).toMatchObject({ platform: 'siliconflow', modelId: 'BAAI/bge-large-zh-v1.5', dimensions: 2,
      inputTokens: 7, vectors: [[0.1, 0.2], [0.3, 0.4]] });
  });

  it('retains siliconflow embedding rate-limit backoff', async () => {
    addKey('siliconflow');
    getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label)
      VALUES ('sf-test-embed', 'siliconflow', 'BAAI/bge-large-zh-v1.5', 'BGE-large-zh', 2, 1, 1, '免费档')`).run();
    mockFetch(async () => new Response('rate limited', { status: 429, headers: { 'Retry-After': '20' } }));
    await expect(runEmbeddings('sf-test-embed', ['hello'])).rejects.toMatchObject({ status: 429, retryAfterMs: 20_000 });
  });

  it('reserves the shared monthly budget across concurrent embeddings and releases failures', async () => {
    // Fetch is mocked, but the custom-provider SSRF guard runs before it.
    // Use a TEST-NET literal so public DNS latency cannot race waitFor's 1s
    // deadline. Keep the real URL guard and budget reservation path intact.
    const keyId = addCustomKey('https://203.0.113.10/v1');
    const db = getDb();
    db.prepare('UPDATE api_keys SET monthly_request_cap = 1 WHERE id = ?').run(keyId);
    db.prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label, key_id)
      VALUES ('budget-embed', 'custom', 'budget-embed', 'Budget embedding', 2, 1, 1, '', ?)`).run(keyId);
    let finish!: (response: Response) => void;
    const fetchMock = mockFetch(() => new Promise<Response>(resolve => { finish = resolve; }));
    const first = runEmbeddings('budget-embed', ['hello']);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await expect(runEmbeddings('budget-embed', ['hello'])).rejects.toMatchObject({ status: 429, code: 'quota_exceeded' });
    finish(new Response('unavailable', { status: 503 }));
    await expect(first).rejects.toMatchObject({ status: 502 });
    fetchMock.mockResolvedValue(okEmbeddingResponse(2));
    await expect(runEmbeddings('budget-embed', ['hello'])).resolves.toMatchObject({ inputTokens: 3 });
    db.prepare('DELETE FROM requests').run();
    await expect(runEmbeddings('budget-embed', ['hello'])).rejects.toMatchObject({ status: 429, code: 'quota_exceeded' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('tries sibling endpoint keys after an embedding authentication failure', async () => {
    const keyId = addCustomKey('https://embeddings.example/v1', 'first-key');
    addCustomKey('https://embeddings.example/v1', 'second-key');
    addCustomKey('https://other.example/v1', 'other-key');
    getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label, key_id)
      VALUES ('local-embed', 'custom', 'local-embed', 'Local', 2, 1, 1, '', ?)`).run(keyId);
    let count = 0;
    const fetchMock = mockFetch(async () => ++count === 1 ? new Response('invalid key', { status: 401 }) : okEmbeddingResponse(2));
    await expect(runEmbeddings('local-embed', ['hello'])).resolves.toMatchObject({ dimensions: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Set(fetchMock.mock.calls.map(c => new Headers(c[1]?.headers).get('Authorization'))))
      .toEqual(new Set(['Bearer first-key', 'Bearer second-key']));
    expect(fetchMock.mock.calls.map(c => String(c[0]))).toEqual([
      'https://embeddings.example/v1/embeddings', 'https://embeddings.example/v1/embeddings',
    ]);
  });

  describe('migration seed', () => {
    it('seeds the embedding catalog with families and a default', () => {
      const rows = getDb().prepare('SELECT DISTINCT family FROM embedding_models').all() as { family: string }[];
      const families = rows.map(r => r.family);
      expect(families).toContain('BAAI/bge-m3');
      expect(families).toContain('Qwen/Qwen3-Embedding-0.6B');
      expect(getDefaultFamily()).toBe('BAAI/bge-m3');
    });

    it('siliconflow is the only seeded provider and is enabled', () => {
      const platforms = getDb().prepare('SELECT DISTINCT platform, enabled FROM embedding_models').all() as { platform: string; enabled: number }[];
      expect(platforms).toEqual([{ platform: 'siliconflow', enabled: 1 }]);
    });

    it('adds key_id for custom embedding endpoint binding', () => {
      const cols = (getDb().prepare('PRAGMA table_info(embedding_models)').all() as { name: string }[]).map(c => c.name);
      expect(cols).toContain('key_id');
    });
  });

  describe('resolveFamily', () => {
    it("maps 'auto', empty and undefined to the default family", () => {
      expect(resolveFamily('auto')).toBe('BAAI/bge-m3');
      expect(resolveFamily('')).toBe('BAAI/bge-m3');
      expect(resolveFamily(undefined)).toBe('BAAI/bge-m3');
    });

    it('accepts a family name directly', () => {
      expect(resolveFamily('BAAI/bge-m3')).toBe('BAAI/bge-m3');
    });

    it('maps a provider-specific model id to its family', () => {
      expect(resolveFamily('Qwen/Qwen3-Embedding-0.6B')).toBe('Qwen/Qwen3-Embedding-0.6B');
    });

    it('returns null for unknown models', () => {
      expect(resolveFamily('text-embedding-ada-002')).toBeNull();
    });
  });

  describe('runEmbeddings', () => {
    it('rejects unknown models with a 400', async () => {
      await expect(runEmbeddings('no-such-model', ['hi'])).rejects.toMatchObject({ status: 400 });
    });

    it('embeds via the first provider in the family chain', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      const fetchMock = mockFetch(async () => okEmbeddingResponse(8));

      const result = await runEmbeddings(family, ['hello']);
      expect(result.platform).toBe('siliconflow');
      expect(result.dimensions).toBe(8);
      expect(result.vectors).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toContain('api.siliconflow.com');
    });

    it('fails over WITHIN the family when the first provider errors', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      const fetchMock = mockFetch(async () => new Response('rate limited', { status: 429 }));
      fetchMock.mockResolvedValueOnce(new Response('rate limited', { status: 429 }));
      fetchMock.mockResolvedValueOnce(okEmbeddingResponse(8));

      const result = await runEmbeddings(family, ['hello']);
      expect(result.platform).toBe('custom');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1][0])).toContain('embeddings.example');
    });

    it('skips providers without a usable key instead of failing', async () => {
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId); // no siliconflow key
      const fetchMock = mockFetch(async () => okEmbeddingResponse(8));

      const result = await runEmbeddings(family, ['hello']);
      expect(result.platform).toBe('custom');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('throws 429 when every provider is rate-limited', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      mockFetch(async () => new Response('slow down', { status: 429 }));

      await expect(runEmbeddings(family, ['hello'])).rejects.toMatchObject({ status: 429 });
    });

    it('surfaces the upstream Retry-After on a fully-exhausted chain', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      mockFetch(async () => new Response('slow down', {
        status: 429, headers: { 'Retry-After': '17' },
      }));

      await expect(runEmbeddings(family, ['hello']))
        .rejects.toMatchObject({ status: 429, retryAfterMs: 17_000 });
    });

    it('surfaces the SOONEST back-off, not the last one, when every provider rate-limits', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      const fetchMock = mockFetch(async () => new Response('slow down', {
        status: 429, headers: { 'Retry-After': '60' },
      }));
      fetchMock.mockResolvedValueOnce(new Response('slow down', {
        status: 429, headers: { 'Retry-After': '5' },
      }));
      // siliconflow comes back in 5s, custom in 60s: the client may retry in 5s.
      await expect(runEmbeddings(family, ['hello']))
        .rejects.toMatchObject({ status: 429, retryAfterMs: 5_000 });
    });

    it('parses an HTTP-date Retry-After', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      const when = new Date(Date.now() + 42_000).toUTCString();
      mockFetch(async () => new Response('slow down', { status: 429, headers: { 'Retry-After': when } }));
      const err = await runEmbeddings(family, ['hello']).catch(e => e);
      expect(err.status).toBe(429);
      expect(err.retryAfterMs).toBeGreaterThan(35_000);
      expect(err.retryAfterMs).toBeLessThanOrEqual(42_000);
    });

    it('clamps an absurd Retry-After to a day', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      mockFetch(async () => new Response('slow down', { status: 429, headers: { 'Retry-After': '99999999999' } }));
      await expect(runEmbeddings(family, ['hello']))
        .rejects.toMatchObject({ status: 429, retryAfterMs: 24 * 60 * 60 * 1000 });
    });

    it('drops the hint when a sibling failed for a non-rate-limit reason', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      const fetchMock = mockFetch(async () => new Response('boom', { status: 500 }));
      fetchMock.mockResolvedValueOnce(new Response('slow down', {
        status: 429, headers: { 'Retry-After': '30' },
      }));
      // siliconflow 429s with a hint, custom 500s: waiting 30s is no promise.
      const err = await runEmbeddings(family, ['hello']).catch(e => e);
      expect(err.status).toBe(502);
      expect(err.retryAfterMs).toBeUndefined();
    });

    it('drops the hint when another rate-limited provider stated no delay', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      const fetchMock = mockFetch(async () => new Response('slow down', { status: 429 }));
      fetchMock.mockResolvedValueOnce(new Response('slow down', {
        status: 429, headers: { 'Retry-After': '30' },
      }));
      const err = await runEmbeddings(family, ['hello']).catch(e => e);
      expect(err.status).toBe(429);
      expect(err.retryAfterMs).toBeUndefined();
    });

    it('does not surface a 429 hint when a later provider succeeds', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      const fetchMock = mockFetch(async () => okEmbeddingResponse(8));
      fetchMock.mockResolvedValueOnce(new Response('slow down', {
        status: 429, headers: { 'Retry-After': '30' },
      }));
      const out = await runEmbeddings(family, ['hello']);
      expect(out.platform).toBe('custom');
    });

    it('rejects malformed upstream payloads and fails over', async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      const fetchMock = mockFetch(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 })); // wrong count
      fetchMock.mockResolvedValueOnce(okEmbeddingResponse(8));

      const result = await runEmbeddings(family, ['hello']);
      expect(result.platform).toBe('custom');
    });

    it('throws 503 when the family has no enabled providers', async () => {
      getDb().prepare("UPDATE embedding_models SET enabled = 0 WHERE family = 'BAAI/bge-m3'").run();
      await expect(runEmbeddings('BAAI/bge-m3', ['hello'])).rejects.toMatchObject({ status: 503 });
    });

    it("logs requests tagged request_type='embedding' so chat budgets ignore them", async () => {
      addKey('siliconflow');
      const customKeyId = addCustomKey('https://embeddings.example/v1');
      const family = addFamilyPair('chain-embed', customKeyId);
      const fetchMock = mockFetch(async () => new Response('boom', { status: 500 }));
      fetchMock.mockResolvedValueOnce(new Response('boom', { status: 500 }));
      fetchMock.mockResolvedValueOnce(okEmbeddingResponse(8));

      await runEmbeddings(family, ['hello']);
      const rows = getDb().prepare(
        "SELECT platform, status, request_type FROM requests ORDER BY id",
      ).all() as { platform: string; status: string; request_type: string }[];
      expect(rows).toEqual([
        { platform: 'siliconflow', status: 'error', request_type: 'embedding' },
        { platform: 'custom', status: 'success', request_type: 'embedding' },
      ]);

      // and the chat-scoped monthly usage query sees none of it
      const chatUsed = getDb().prepare(`
        SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS used
        FROM requests
        WHERE created_at >= datetime('now', 'start of month') AND request_type = 'chat'
      `).get() as { used: number };
      expect(chatUsed.used).toBe(0);
    });

    it('routes custom embeddings through the model-bound endpoint key', async () => {
      const keyId = addCustomKey('http://127.0.0.1:8181/v1', 'custom-embed-key');
      getDb().prepare(`
        INSERT INTO embedding_models
          (family, platform, model_id, display_name, dimensions, max_input_tokens, priority, enabled, quota_label, key_id)
        VALUES ('local-embed', 'custom', 'local-embed-v1', 'Local Embed', 3, NULL, 1, 1, '', ?)
      `).run(keyId);
      const fetchMock = mockFetch(async () => okEmbeddingResponse(3));

      const result = await runEmbeddings('local-embed', ['hello']);

      expect(result.platform).toBe('custom');
      expect(String(fetchMock.mock.calls[0][0])).toBe('http://127.0.0.1:8181/v1/embeddings');
      const init = fetchMock.mock.calls[0][1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer custom-embed-key');
      const body = JSON.parse(String(init.body));
      expect(body.model).toBe('local-embed-v1');
      const log = getDb().prepare("SELECT key_id FROM requests WHERE request_type = 'embedding' ORDER BY id DESC LIMIT 1").get() as { key_id: number };
      expect(log.key_id).toBe(keyId);
    });

    it('sends no Authorization header to a custom endpoint holding the no-key sentinel (#1331)', async () => {
      const keyId = addCustomKey('http://127.0.0.1:8182/v1', 'no-key');
      getDb().prepare(`
        INSERT INTO embedding_models
          (family, platform, model_id, display_name, dimensions, max_input_tokens, priority, enabled, quota_label, key_id)
        VALUES ('anon-embed', 'custom', 'anon-embed-v1', 'Anon Embed', 3, NULL, 1, 1, '', ?)
      `).run(keyId);
      const fetchMock = mockFetch(async () => okEmbeddingResponse(3));

      await runEmbeddings('anon-embed', ['hello']);

      const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
      expect(headers['Content-Type']).toBe('application/json');
    });

    describe('dimensions parameter (MRL truncation)', () => {
      it('forwards dimensions to the upstream body when requested', async () => {
        addKey('siliconflow');
        getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label)
          VALUES ('mrl-embed', 'siliconflow', 'BAAI/bge-large-zh-v1.5', 'BGE-large-zh', 1024, 1, 1, '')`).run();
        const fetchMock = mockFetch(async () => okEmbeddingResponse(512));

        await runEmbeddings('mrl-embed', ['hello'], 512);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
        expect(body.dimensions).toBe(512);
        expect(body.model).toBe('BAAI/bge-large-zh-v1.5');
        expect(body).not.toHaveProperty('input_type');
      });

      it('omits dimensions from the upstream body when not requested', async () => {
        addKey('siliconflow');
        getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label)
          VALUES ('mrl-embed', 'siliconflow', 'BAAI/bge-large-zh-v1.5', 'BGE-large-zh', 1024, 1, 1, '')`).run();
        const fetchMock = mockFetch(async () => okEmbeddingResponse(1024));

        await runEmbeddings('mrl-embed', ['hello']);

        const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
        expect(body).not.toHaveProperty('dimensions');
      });

      it('returns the truncated dimension reported by the upstream response', async () => {
        addKey('siliconflow');
        getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label)
          VALUES ('mrl-embed', 'siliconflow', 'BAAI/bge-large-zh-v1.5', 'BGE-large-zh', 1024, 1, 1, '')`).run();
        // Mock responds with 512-dim vector even though the model is native 1024.
        mockFetch(async () => okEmbeddingResponse(512));

        const result = await runEmbeddings('mrl-embed', ['hello'], 512);
        expect(result.dimensions).toBe(512);
        expect(result.vectors[0]).toHaveLength(512);
      });

      it('preserves byte-identical upstream bodies when dimensions is undefined', async () => {
        // Snapshot the request body that runEmbeddings sends today, then verify
        // that adding the dimensions parameter does not change ANY other field.
        addKey('siliconflow');
        getDb().prepare(`INSERT INTO embedding_models (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label)
          VALUES ('mrl-embed', 'siliconflow', 'BAAI/bge-large-zh-v1.5', 'BGE-large-zh', 1024, 1, 1, '')`).run();
        const beforeMock = mockFetch(async () => okEmbeddingResponse(1024));
        await runEmbeddings('mrl-embed', ['hello']);
        const beforeBody = JSON.parse(String((beforeMock.mock.calls[0][1] as RequestInit).body));

        const afterMock = mockFetch(async () => okEmbeddingResponse(1024));
        await runEmbeddings('mrl-embed', ['hello'], undefined);
        const afterBody = JSON.parse(String((afterMock.mock.calls[0][1] as RequestInit).body));

        expect(afterBody).toEqual(beforeBody);
      });

      it('passes dimensions through the family failover chain', async () => {
        // siliconflow is the primary; if it 429s, the custom endpoint takes
        // over. Both should see the dimensions parameter.
        addKey('siliconflow');
        const customKeyId = addCustomKey('https://embeddings.example/v1');
        const family = addFamilyPair('mrl-embed', customKeyId, 1024);
        const fetchMock = mockFetch(async () => new Response('rate limited', { status: 429 }));
        fetchMock.mockResolvedValueOnce(new Response('rate limited', { status: 429 }));
        fetchMock.mockResolvedValueOnce(okEmbeddingResponse(1024));

        const result = await runEmbeddings(family, ['hello'], 1024);
        expect(result.platform).toBe('custom');
        expect(result.dimensions).toBe(1024);
        expect(fetchMock).toHaveBeenCalledTimes(2);

        // Both attempts forwarded dimensions
        const body1 = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
        const body2 = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
        expect(body1.dimensions).toBe(1024);
        expect(body2.dimensions).toBe(1024);
      });
    });
  });
});
