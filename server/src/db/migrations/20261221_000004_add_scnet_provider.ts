// Migration: seed 超算互联网 (SCNet) model rows (provider added locally;
// upstream catalog has no scnet platform, so no catalog row will arrive)
// Created: 2026-12-21
//
// DOWN: reversible (deletes the seeded rows)
//
// 超算互联网 (国家超算互联网综合服务平台, https://api.scnet.cn/api/llm/v1):
// OpenAI-compatible Bearer endpoint. Model IDs are the console's catalog ids
// and are case-sensitive; GLM-5.3-Flash is the row evidenced by this repo's
// local muse-gateway config (1M context, tool calling works). Bad or
// unsubscribed ids fail at request time — the same "no available worker"
// gotcha TeleAI has. source='user' prevents catalog sync pruning; without a
// key the rows are unavailable and CONNECTED_PROVIDERS_ONLY hides them.

import type { Db } from '../types.js';

const SEED_MODELS = [
  { id: 'GLM-5.3-Flash', name: 'GLM 5.3 Flash', rank: 80, speed: 70, context: 1048576, tools: 1 },
] as const;

export function up(db: Db): void {
  const insert = db.prepare(`
    INSERT INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank,
      size_label, context_window, enabled, supports_tools, source
    ) VALUES ('scnet', ?, ?, ?, ?, 'Free', ?, 1, ?, 'user')
    ON CONFLICT(platform, model_id, endpoint_scope) DO NOTHING
  `);
  for (const m of SEED_MODELS) {
    insert.run(m.id, m.name, m.rank, m.speed, m.context, m.tools);
  }

  // Every seeded model needs exactly one fallback_config row (the migration
  // idempotency contract): a chain entry at a fixed tail priority (deterministic across re-runs).
  db.prepare(`
    INSERT INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id, 5000, 1
      FROM models m
     WHERE m.platform = 'scnet' AND m.source = 'user'
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `).run();
}

export function down(db: Db): void {
  db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = 'scnet' AND source = 'user'
    )
  `).run();
  db.prepare(
    "DELETE FROM models WHERE platform = 'scnet' AND source = 'user'",
  ).run();
}
