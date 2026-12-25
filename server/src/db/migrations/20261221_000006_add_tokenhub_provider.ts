// Migration: seed Tencent Cloud TokenHub model rows (provider added locally;
// upstream catalog has no tokenhub platform, so no catalog row will arrive)
// Created: 2026-12-21
//
// DOWN: reversible (deletes the seeded rows)
//
// Tencent Cloud TokenHub (腾讯云 TokenHub 广州站, https://tokenhub.tencentmaas.com/v1):
// free quota through 2027-12-18 (contributor-verified 2026-12-21). Model ids
// are the contributor sheet's documented free roster; context_window (262144)
// is copied from the same models' entries in the local muse-gateway helper
// config. source='user' prevents catalog sync pruning; without a key the rows
// are unavailable and CONNECTED_PROVIDERS_ONLY hides them; adding a TokenHub
// key in the dashboard makes them routable.

import type { Db } from '../types.js';

const SEED_MODELS = [
  { id: 'deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214', rank: 75, speed: 70, context: 262144 },
  { id: 'hy4-flash', name: 'Hunyuan 4 Flash', rank: 60, speed: 75, context: 262144 },
] as const;

export function up(db: Db): void {
  const insert = db.prepare(`
    INSERT INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank,
      size_label, context_window, enabled, supports_tools, source
    ) VALUES ('tokenhub', ?, ?, ?, ?, 'Free', ?, 1, 1, 'user')
    ON CONFLICT(platform, model_id, endpoint_scope) DO NOTHING
  `);
  for (const m of SEED_MODELS) {
    insert.run(m.id, m.name, m.rank, m.speed, m.context);
  }

  // Every seeded model needs exactly one fallback_config row (the migration
  // idempotency contract): a chain entry at a fixed tail priority (deterministic across re-runs).
  db.prepare(`
    INSERT INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id, 5000, 1
      FROM models m
     WHERE m.platform = 'tokenhub' AND m.source = 'user'
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `).run();
}

export function down(db: Db): void {
  db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = 'tokenhub' AND source = 'user'
    )
  `).run();
  db.prepare(
    "DELETE FROM models WHERE platform = 'tokenhub' AND source = 'user'",
  ).run();
}
