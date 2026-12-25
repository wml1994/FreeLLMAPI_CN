import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  canUseProviderMinute,
  providerMinuteRequestCount,
  getProviderMinuteRequestCap,
} from '../../services/ratelimit.js';

/**
 * Account-wide per-minute caps. The per-model rpm_limit cannot express these:
 * NVIDIA NIM meters ~40 req/min across the whole account, so every model on it
 * draws from one bucket, and a model row with rpm_limit NULL isn't pre-throttled
 * at all. Without this gate the router keeps dispatching and eats real 429s.
 */
function seedRequests(platform: string, modelId: string, keyId: number, count: number, atMs: number) {
  const ins = getDb().prepare(`
    INSERT INTO rate_limit_usage (platform, model_id, key_id, kind, tokens, created_at_ms)
    VALUES (?, ?, ?, 'request', 0, ?)
  `);
  for (let i = 0; i < count; i++) ins.run(platform, modelId, keyId, atMs);
}

describe('provider-wide per-minute request cap', () => {
  let keyId: number;

  beforeEach(() => {
    initDb(':memory:');
    keyId = Math.floor(Math.random() * 1_000_000);
  });

  afterEach(() => {
    delete process.env.PROVIDER_MINUTE_REQUEST_CAP_MODELSCOPE;
    delete process.env.PROVIDER_MINUTE_REQUEST_CAP_GROQ;
    delete process.env.PROVIDER_MINUTE_REQUEST_CAP_APINEX;
    delete process.env.PROVIDER_MINUTE_REQUEST_CAP_ZHIPU;
  });

  it('no platform ships a default cap anymore; caps come from the env', () => {
    expect(getProviderMinuteRequestCap('modelscope')).toBeNull();
    expect(getProviderMinuteRequestCap('qiniu')).toBeNull();
  });

  it('applies an env-configured 5 RPM cap across different free models, per key', () => {
    const now = Date.now();
    process.env.PROVIDER_MINUTE_REQUEST_CAP_ZHIPU = '5';
    expect(getProviderMinuteRequestCap('zhipu')).toBe(5);
    seedRequests('zhipu', 'free/deepseek-v4.1-flash', keyId, 3, now - 20_000);
    seedRequests('zhipu', 'free/gpt-6-luna', keyId, 2, now - 10_000);
    expect(providerMinuteRequestCount('zhipu', keyId, now)).toBe(5);
    expect(canUseProviderMinute('zhipu', keyId, now)).toBe(false);
    expect(canUseProviderMinute('zhipu', keyId + 1, now)).toBe(true);
    expect(canUseProviderMinute('zhipu', keyId, now + 61_000)).toBe(true);
  });

  it('honours an env override and treats 0 as disabled', () => {
    process.env.PROVIDER_MINUTE_REQUEST_CAP_MODELSCOPE = '5';
    expect(getProviderMinuteRequestCap('modelscope')).toBe(5);
    process.env.PROVIDER_MINUTE_REQUEST_CAP_MODELSCOPE = '0';
    expect(getProviderMinuteRequestCap('modelscope')).toBeNull();
  });

  it('sums usage across every model on the same account+key', () => {
    const now = Date.now();
    // The whole point: three different models, one shared budget.
    seedRequests('modelscope', 'glm-4.7', keyId, 10, now - 5_000);
    seedRequests('modelscope', 'minimax-m3', keyId, 10, now - 4_000);
    seedRequests('modelscope', 'deepseek-v4', keyId, 10, now - 3_000);

    expect(providerMinuteRequestCount('modelscope', keyId, now)).toBe(30);
  });

  it('blocks once the shared budget is spent, even for an untouched model', () => {
    process.env.PROVIDER_MINUTE_REQUEST_CAP_MODELSCOPE = '40';
    const now = Date.now();
    seedRequests('modelscope', 'glm-4.7', keyId, 40, now - 10_000);

    // deepseek-v4 has made zero requests of its own and may well have a NULL
    // rpm_limit, but the account budget is gone.
    expect(canUseProviderMinute('modelscope', keyId, now)).toBe(false);
  });

  it('allows again once the minute window rolls past', () => {
    process.env.PROVIDER_MINUTE_REQUEST_CAP_MODELSCOPE = '40';
    const now = Date.now();
    seedRequests('modelscope', 'glm-4.7', keyId, 40, now - 61_000);

    expect(providerMinuteRequestCount('modelscope', keyId, now)).toBe(0);
    expect(canUseProviderMinute('modelscope', keyId, now)).toBe(true);
  });

  it('does not gate a provider with no configured cap', () => {
    const now = Date.now();
    seedRequests('qiniu', 'llama-3.3-70b', keyId, 500, now - 1_000);
    expect(canUseProviderMinute('qiniu', keyId, now)).toBe(true);
  });

  it('keeps separate budgets per key on the same platform', () => {
    process.env.PROVIDER_MINUTE_REQUEST_CAP_MODELSCOPE = '40';
    const now = Date.now();
    const other = keyId + 1;
    seedRequests('modelscope', 'glm-4.7', keyId, 40, now - 5_000);

    expect(canUseProviderMinute('modelscope', keyId, now)).toBe(false);
    expect(canUseProviderMinute('modelscope', other, now)).toBe(true);
  });
});
