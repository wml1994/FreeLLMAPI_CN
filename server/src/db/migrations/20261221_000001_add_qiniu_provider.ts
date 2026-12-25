// Migration: seed Qiniu Conatus model row (provider added locally; upstream
// catalog has no qiniu platform, so no catalog row will ever arrive)
// Created: 2026-12-21
//
// DOWN: reversible (deletes the seeded row)
//
// Qiniu Conatus (七牛云, https://api.qnaigc.com/v1): real-name accounts get
// 100M free tokens/day on qiniu/conatus-free (activity through 2026-12-31).
// source='user' so catalog sync never prunes it. Without a key the row is
// unavailable and CONNECTED_PROVIDERS_ONLY hides it; adding a Qiniu key in
// the dashboard makes it routable.

import type { Db } from '../types.js';

export function up(db: Db): void {
  db.prepare(`
    INSERT INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank,
      size_label, context_window, enabled, supports_tools, source
    ) VALUES ('qiniu', 'qiniu/conatus-free', 'Qiniu Conatus Free', 50, 50,
              'Free', 1000000, 1, 1, 'user')
    ON CONFLICT(platform, model_id, endpoint_scope) DO NOTHING
  `).run();

  // Every seeded model needs exactly one fallback_config row (the migration
  // idempotency contract): a chain entry at a fixed tail priority (deterministic across re-runs).
  db.prepare(`
    INSERT INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id, 5000, 1
      FROM models m
     WHERE m.platform = 'qiniu' AND m.source = 'user'
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `).run();
}

export function down(db: Db): void {
  db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = 'qiniu' AND source = 'user'
    )
  `).run();
  db.prepare(
    "DELETE FROM models WHERE platform = 'qiniu' AND model_id = 'qiniu/conatus-free' AND source = 'user'",
  ).run();
}
