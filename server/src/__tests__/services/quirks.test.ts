import { describe, it, expect, beforeAll } from 'vitest';
import { initDb, getDb } from '../../db/index.js';
import { resolveQuirksByModel, quirkKey, listQuirkDefinitions } from '../../services/quirks.js';

// The quirks layer is the catalog product's data integrity: one quirk is
// applied to many models by selector parameters (migrateQuirksV1). These lock
// the platform / glob / global selectors and the resolver that the catalog
// export depends on. All foreign-provider quirk seeds were removed with the
// foreign providers; the bundled baseline carries domestic quirks only.
describe('quirks resolution (migrateQuirksV1)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  function slugsFor(platform: string, modelId: string): string[] {
    return (resolveQuirksByModel().get(quirkKey(platform, modelId)) ?? []).map((q) => q.slug);
  }

  it('applies a glob quirk only to matching model ids', () => {
    // zhipu-shared-key targets zhipu '*glm-4.6v*'
    const matching = getDb()
      .prepare("SELECT model_id FROM models WHERE platform = 'zhipu' AND model_id GLOB '*glm-4.6v*'")
      .all() as { model_id: string }[];
    expect(matching.length).toBeGreaterThan(0);
    for (const m of matching) {
      expect(slugsFor('zhipu', m.model_id)).toContain('zhipu-shared-key');
    }

    // A non-matching zhipu model must NOT pick it up.
    const other = getDb()
      .prepare("SELECT model_id FROM models WHERE platform = 'zhipu' AND model_id NOT GLOB '*glm-4.6v*'")
      .get() as { model_id: string } | undefined;
    if (other) expect(slugsFor('zhipu', other.model_id)).not.toContain('zhipu-shared-key');
  });

  it('does not leak a platform quirk onto other platforms', () => {
    const stranger = getDb()
      .prepare("SELECT platform, model_id FROM models WHERE platform != 'zhipu' LIMIT 1")
      .get() as { platform: string; model_id: string } | undefined;
    if (stranger) expect(slugsFor(stranger.platform, stranger.model_id)).not.toContain('zhipu-shared-key');
  });

  it('lists quirk definitions with their selector parameters', () => {
    const defs = listQuirkDefinitions();
    // Every foreign provider was removed with its quirk; zhipu-shared-key is
    // the only curated seed left.
    expect(defs.map((d) => d.slug)).toEqual(['zhipu-shared-key']);
    expect(defs[0]!.targets).toEqual([{ platform: 'zhipu', modelGlob: '*glm-4.6v*' }]);
  });

  it('resolves stably and dedups overlapping selectors', () => {
    // A model matched by two of a quirk's selectors must list it once (DISTINCT).
    const a = resolveQuirksByModel();
    const b = resolveQuirksByModel();
    expect(a.size).toBe(b.size);
    for (const [key, quirks] of a) {
      const slugs = quirks.map((q) => q.slug);
      expect(new Set(slugs).size).toBe(slugs.length); // no duplicates
      expect(b.get(key)!.map((q) => q.slug)).toEqual(slugs); // stable
    }
  });
});
