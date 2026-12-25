// Migration: seed iFlytek Xingchen MaaS model row (provider added locally;
// upstream catalog has no xfmaas platform, so no catalog row will arrive)
// Created: 2026-12-21
//
// DOWN: reversible (deletes the seeded row)
//
// iFlytek Xingchen MaaS (讯飞星辰 MaaS, https://maas-api.cn-huabei-1.xf-yun.com/v2):
// free quota is order-bound, and contributor notes from 2026-12-21 report
// sustained 403 ("no valid order"/quota exhausted), so this platform is NOT a
// fallback candidate until the platform recovers. context_window (262144) is
// copied from the same model's entry in the local muse-gateway helper config.
// source='user' prevents catalog sync pruning; without a key the row is
// unavailable and CONNECTED_PROVIDERS_ONLY hides it; adding a Xingchen MaaS
// key in the dashboard makes it routable.

import type { Db } from '../types.js';

export function up(db: Db): void {
  db.prepare(`
    INSERT INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank,
      size_label, context_window, enabled, supports_tools, source
    ) VALUES ('xfmaas', 'spark-x2.6', 'Spark X2.6', 65, 65,
              'Free', 262144, 1, 1, 'user')
    ON CONFLICT(platform, model_id, endpoint_scope) DO NOTHING
  `).run();

  // Every seeded model needs exactly one fallback_config row (the migration
  // idempotency contract): a chain entry at a fixed tail priority (deterministic across re-runs).
  db.prepare(`
    INSERT INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id, 5000, 1
      FROM models m
     WHERE m.platform = 'xfmaas' AND m.source = 'user'
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `).run();
}

export function down(db: Db): void {
  db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = 'xfmaas' AND source = 'user'
    )
  `).run();
  db.prepare(
    "DELETE FROM models WHERE platform = 'xfmaas' AND model_id = 'spark-x2.6' AND source = 'user'",
  ).run();
}
