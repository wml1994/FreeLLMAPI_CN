import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import {
  canMakeRequest,
  canUseTokens,
  canUseProvider,
  canUseProviderMinute,
  acquireLease,
  releaseLease,
  resetLeases,
  recordRequest,
} from '../../services/ratelimit.js';

/**
 * The check-then-act race: routeRequest is synchronous, but usage is only written
 * after the awaited provider call. Without provisional accounting, N concurrent
 * requests all read the same pre-check, all pass, and collectively overshoot the
 * limit — which is exactly how a free tier gets 429ed by its own client.
 */
describe('in-flight leases count against the quota gates', () => {
  let keyId: number;

  beforeEach(() => {
    initDb(':memory:');
    resetLeases();
    keyId = Math.floor(Math.random() * 1_000_000);
  });

  afterEach(() => {
    resetLeases();
    delete process.env.PROVIDER_MINUTE_REQUEST_CAP_NVIDIA;
  });

  const limits = (rpm: number | null) => ({ rpm, rpd: null, tpm: null, tpd: null });

  it('a single in-flight request consumes an rpm of 1', () => {
    expect(canMakeRequest('qiniu', 'm1', keyId, limits(1))).toBe(true);

    // Selection happened; nothing recorded yet because the call is still in flight.
    acquireLease('qiniu', 'm1', keyId, 100);

    // Before this change the second caller saw an unspent budget and dispatched.
    expect(canMakeRequest('qiniu', 'm1', keyId, limits(1))).toBe(false);
  });

  it('frees the budget again once the lease is released', () => {
    const id = acquireLease('qiniu', 'm1', keyId, 100);
    expect(canMakeRequest('qiniu', 'm1', keyId, limits(1))).toBe(false);
    releaseLease(id);
    expect(canMakeRequest('qiniu', 'm1', keyId, limits(1))).toBe(true);
  });

  it('stacks provisional on top of recorded usage', () => {
    recordRequest('qiniu', 'm1', keyId);          // 1 recorded
    acquireLease('qiniu', 'm1', keyId, 100);      // 1 in flight
    expect(canMakeRequest('qiniu', 'm1', keyId, limits(3))).toBe(true);  // 2 of 3
    acquireLease('qiniu', 'm1', keyId, 100);      // 2 in flight → 3 of 3
    expect(canMakeRequest('qiniu', 'm1', keyId, limits(3))).toBe(false);
  });

  it('scopes provisional requests to the same model and key', () => {
    acquireLease('qiniu', 'other-model', keyId, 100);
    acquireLease('qiniu', 'm1', keyId + 1, 100);
    // Neither lease belongs to (m1, keyId), so its own budget is untouched.
    expect(canMakeRequest('qiniu', 'm1', keyId, limits(1))).toBe(true);
  });

  it('counts promised tokens against tpm', () => {
    const tokenLimits = { tpm: 1000, tpd: null };
    expect(canUseTokens('qiniu', 'm1', keyId, 600, tokenLimits)).toBe(true);

    acquireLease('qiniu', 'm1', keyId, 600);   // 600 already promised
    // 600 in flight + 600 requested exceeds 1000.
    expect(canUseTokens('qiniu', 'm1', keyId, 600, tokenLimits)).toBe(false);
    // A smaller request still fits.
    expect(canUseTokens('qiniu', 'm1', keyId, 300, tokenLimits)).toBe(true);
  });

  it('counts in-flight requests against the provider-wide minute cap', () => {
    process.env.PROVIDER_MINUTE_REQUEST_CAP_NVIDIA = '2';
    // Different models, one shared account budget — the whole point of that gate.
    acquireLease('modelscope', 'glm-4.7', keyId, 100);
    acquireLease('modelscope', 'minimax-m3', keyId, 100);
    expect(canUseProviderMinute('modelscope', keyId)).toBe(false);
  });

  it('counts in-flight requests against the provider-wide daily cap', () => {
    const now = Date.now();
    const ins = getDb().prepare(`
      INSERT INTO rate_limit_usage (platform, model_id, key_id, kind, tokens, created_at_ms)
      VALUES ('siliconflow', 'm1', ?, 'request', 0, ?)
    `);
    // OpenRouter ships a 1000/day default; sit one short of it.
    for (let i = 0; i < 999; i++) ins.run(keyId, now - 1000);

    expect(canUseProvider('siliconflow', keyId, now)).toBe(true);
    acquireLease('siliconflow', 'm1', keyId, 100, now);
    expect(canUseProvider('siliconflow', keyId, now)).toBe(false);
  });

  it('ignores an aged-out lease so a leak cannot block the gate forever', () => {
    const now = Date.now();
    // Older than the backstop age (30 min floor for a 120s platform timeout).
    acquireLease('qiniu', 'm1', keyId, 100, now - 31 * 60 * 1000);
    expect(canMakeRequest('qiniu', 'm1', keyId, limits(1))).toBe(true);
  });
});
