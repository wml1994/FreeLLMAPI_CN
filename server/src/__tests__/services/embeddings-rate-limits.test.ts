import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MockedFunction } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import {
  runEmbeddings,
  embeddingRateLimitModelId,
} from '../../services/embeddings.js';
import { recordRequest, invalidateWindowUsage, clearAllCooldowns, resetLeases } from '../../services/ratelimit.js';
import { stubPublicDns } from '../helpers/dns.js';

// Fake relay hosts must resolve for the URL guard (#1875).
beforeEach(() => stubPublicDns());

const realFetch = globalThis.fetch;

function addKey(platform: string, raw = `${platform}-test-key`): number {
  const { encrypted, iv, authTag } = encrypt(raw);
  const row = getDb().prepare(`
    INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status, enabled)
    VALUES (?, 'test', ?, ?, ?, 'healthy', 1)
  `).run(platform, encrypted, iv, authTag);
  return Number(row.lastInsertRowid);
}

function addCustomKey(baseUrl: string, raw = 'custom-test-key'): number {
  const { encrypted, iv, authTag } = encrypt(raw);
  const row = getDb().prepare(`
    INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, status, enabled, base_url)
    VALUES ('custom', 'test', ?, ?, ?, 'healthy', 1, ?)
  `).run(encrypted, iv, authTag, baseUrl);
  return Number(row.lastInsertRowid);
}

interface EmbedRow {
  family: string;
  platform: string;
  modelId: string;
  dims: number;
  priority: number;
  keyId?: number | null;
  rpm?: number | null;
  rpd?: number | null;
  tpm?: number | null;
  tpd?: number | null;
}

function addEmbeddingRow(r: EmbedRow) {
  getDb().prepare(`
    INSERT INTO embedding_models
      (family, platform, model_id, display_name, dimensions, priority, enabled, quota_label, key_id,
       rpm_limit, rpd_limit, tpm_limit, tpd_limit)
    VALUES (?, ?, ?, ?, ?, ?, 1, '', ?, ?, ?, ?, ?)
  `).run(
    r.family, r.platform, r.modelId, r.modelId, r.dims, r.priority,
    r.keyId ?? null,
    r.rpm ?? null, r.rpd ?? null, r.tpm ?? null, r.tpd ?? null,
  );
}

function okEmbeddingResponse(dims: number, count = 1) {
  return new Response(JSON.stringify({
    data: Array.from({ length: count }, (_, i) => ({ index: i, embedding: Array(dims).fill(0.1) })),
    usage: { prompt_tokens: 3 },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function mockFetch(impl: typeof fetch): MockedFunction<typeof fetch> {
  const m = vi.fn(impl) as MockedFunction<typeof fetch>;
  globalThis.fetch = m as unknown as typeof fetch;
  return m;
}

/** Spend N requests in this model's own window, exactly as a real request would. */
function spend(platform: string, modelId: string, keyId: number, n: number) {
  for (let i = 0; i < n; i += 1) recordRequest(platform, modelId, keyId);
  // The in-memory window cache is authoritative when the DB is present; drop it
  // so the next read re-counts the rows we just wrote.
  invalidateWindowUsage();
}

function usageRows(platform: string, modelId: string) {
  return getDb().prepare(`
    SELECT kind, tokens FROM rate_limit_usage
     WHERE platform = ? AND model_id = ? ORDER BY id
  `).all(platform, modelId) as { kind: string; tokens: number }[];
}

describe('embeddings rate limits', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
    invalidateWindowUsage();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
    delete process.env.PROVIDER_MINUTE_REQUEST_CAP_SILICONFLOW;
    clearAllCooldowns();
    resetLeases();
    invalidateWindowUsage();
  });

  it('skips a provider whose rpm window is spent and fails over to its sibling', async () => {
    const sfKey = addKey('siliconflow');
    const customKeyId = addCustomKey('https://embeddings.example/v1');
    // Same family, two providers. Only siliconflow's single request is already
    // spent — so the family must move on rather than 429.
    addEmbeddingRow({ family: 'mrl-embed', platform: 'siliconflow', modelId: 'BAAI/bge-large-zh-v1.5', dims: 1024, priority: 1, rpm: 1 });
    addEmbeddingRow({ family: 'mrl-embed', platform: 'custom', modelId: 'mrl-embed-local', dims: 1024, priority: 2, keyId: customKeyId });

    spend('siliconflow', embeddingRateLimitModelId('BAAI/bge-large-zh-v1.5'), sfKey, 1);

    const fetchMock = mockFetch(async () => okEmbeddingResponse(1024));
    const result = await runEmbeddings('mrl-embed', ['hello']);

    expect(result.platform).toBe('custom');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('embeddings.example');
  });

  it('never calls upstream when every provider in the family is window-blocked', async () => {
    const sfKey = addKey('siliconflow');
    const customKeyId = addCustomKey('https://embeddings.example/v1');
    addEmbeddingRow({ family: 'dry-embed', platform: 'siliconflow', modelId: 'BAAI/bge-large-zh-v1.5', dims: 8, priority: 1, rpm: 1 });
    addEmbeddingRow({ family: 'dry-embed', platform: 'custom', modelId: 'dry-embed-local', dims: 8, priority: 2, keyId: customKeyId, rpm: 1 });

    spend('siliconflow', embeddingRateLimitModelId('BAAI/bge-large-zh-v1.5'), sfKey, 1);
    spend('custom', embeddingRateLimitModelId('dry-embed-local'), customKeyId, 1);

    const fetchMock = mockFetch(async () => okEmbeddingResponse(8));
    const err = await runEmbeddings('dry-embed', ['hello']).catch(e => e);

    // 429 with our own reason, NOT a 502: the pool recovers by waiting.
    expect(err.status).toBe(429);
    expect(err.code).toBe('rate_limit_exceeded');
    expect(err.message).toContain('rate-limited');
    // The provider is never billed for a request it would have rejected.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('records the request and its tokens so the window actually advances', async () => {
    addKey('siliconflow');
    addEmbeddingRow({ family: 'ledger-embed', platform: 'siliconflow', modelId: 'BAAI/bge-large-zh-v1.5', dims: 4, priority: 1 });

    mockFetch(async () => okEmbeddingResponse(4));
    await runEmbeddings('ledger-embed', ['hello']);

    const rows = usageRows('siliconflow', embeddingRateLimitModelId('BAAI/bge-large-zh-v1.5'));
    expect(rows.map(r => r.kind)).toEqual(['request', 'tokens']);
    // Before this change the embeddings path wrote nothing here at all, which is
    // why the provider-account minute cap could not see embedding traffic.
    expect(rows[1].tokens).toBeGreaterThan(0);
  });

  it('namespaces the per-model ledger key so a chat model of the same id cannot collide', async () => {
    // A chat model and an embedding model sharing one upstream id would compare
    // one counter against two different limit sets if they shared a window.
    const keyId = addKey('siliconflow');
    addEmbeddingRow({ family: 'collide-embed', platform: 'siliconflow', modelId: 'BAAI/same-id', dims: 4, priority: 1 });

    mockFetch(async () => okEmbeddingResponse(4));
    await runEmbeddings('collide-embed', ['hello']);

    expect(usageRows('siliconflow', embeddingRateLimitModelId('BAAI/same-id'))).toHaveLength(2);
    // The bare id (what a chat model would use) stays untouched.
    expect(usageRows('siliconflow', 'BAAI/same-id')).toHaveLength(0);
    expect(keyId).toBeGreaterThan(0);
  });

  it('counts embedding traffic against the provider-account minute cap', async () => {
    const sfKey = addKey('siliconflow');
    const customKeyId = addCustomKey('https://embeddings.example/v1');
    // Neither row sets its own limits: the ACCOUNT cap (set to 2/min below) is
    // what has to stop the request, proving embeddings reserve from the same
    // bucket the chat router uses.
    addEmbeddingRow({ family: 'acct-embed', platform: 'siliconflow', modelId: 'BAAI/bge-large-zh-v1.5', dims: 8, priority: 1 });
    addEmbeddingRow({ family: 'acct-embed', platform: 'custom', modelId: 'acct-embed-local', dims: 8, priority: 2, keyId: customKeyId });

    process.env.PROVIDER_MINUTE_REQUEST_CAP_SILICONFLOW = '2';
    // Spend the whole siliconflow minute on unrelated chat-shaped traffic.
    spend('siliconflow', 'some/chat-model', sfKey, 2);

    const fetchMock = mockFetch(async () => okEmbeddingResponse(8));
    const result = await runEmbeddings('acct-embed', ['hello']);

    expect(result.platform).toBe('custom');
    expect(String(fetchMock.mock.calls[0][0])).toContain('embeddings.example');
  });

  it('leaves rows with no configured limits behaving exactly as before', async () => {
    addKey('siliconflow');
    addEmbeddingRow({ family: 'free-embed', platform: 'siliconflow', modelId: 'BAAI/bge-large-zh-v1.5', dims: 4, priority: 1 });

    // Far more traffic than any sane rpm, all with NULL limits: still serves.
    const keyId = 1;
    spend('siliconflow', embeddingRateLimitModelId('BAAI/bge-large-zh-v1.5'), keyId, 5);

    const fetchMock = mockFetch(async () => okEmbeddingResponse(4));
    const result = await runEmbeddings('free-embed', ['hello']);

    expect(result.platform).toBe('siliconflow');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('honours tpm by skipping a provider whose token window is spent', async () => {
    const sfKey = addKey('siliconflow');
    const customKeyId = addCustomKey('https://embeddings.example/v1');
    addEmbeddingRow({ family: 'tok-embed', platform: 'siliconflow', modelId: 'BAAI/bge-large-zh-v1.5', dims: 8, priority: 1, tpm: 1 });
    addEmbeddingRow({ family: 'tok-embed', platform: 'custom', modelId: 'acct-embed-local', dims: 8, priority: 2, keyId: customKeyId });

    // One recorded request with a large token count exhausts a tpm of 1.
    getDb().prepare(`
      INSERT INTO rate_limit_usage (platform, model_id, key_id, kind, tokens, created_at_ms)
      VALUES ('siliconflow', ?, ?, 'tokens', 1000000, ?)
    `).run(embeddingRateLimitModelId('BAAI/bge-large-zh-v1.5'), sfKey, Date.now());
    invalidateWindowUsage();

    const fetchMock = mockFetch(async () => okEmbeddingResponse(8));
    const result = await runEmbeddings('tok-embed', ['hello']);

    expect(result.platform).toBe('custom');
    expect(String(fetchMock.mock.calls[0][0])).toContain('embeddings.example');
  });

  it('tries a sibling key on the same native platform when the first key exhausts its per-model rpm window', async () => {
    const firstKey = addKey('siliconflow', 'sf-key-1');
    addKey('siliconflow', 'sf-key-2');
    addEmbeddingRow({ family: 'multi-key-embed', platform: 'siliconflow', modelId: 'BAAI/bge-large-zh-v1.5', dims: 8, priority: 1, rpm: 1 });

    // Exhaust key 1's per-model RPM window; key 2 is untouched.
    spend('siliconflow', embeddingRateLimitModelId('BAAI/bge-large-zh-v1.5'), firstKey, 1);

    const seenAuthHeaders: string[] = [];
    mockFetch(async (_url, init) => {
      const headers = init?.headers as Record<string, string> | undefined;
      seenAuthHeaders.push(headers?.Authorization ?? headers?.authorization ?? '');
      return okEmbeddingResponse(8);
    });

    const result = await runEmbeddings('multi-key-embed', ['hello']);
    expect(result.platform).toBe('siliconflow');
    expect(seenAuthHeaders).toEqual(['Bearer sf-key-2']);
  });
});
