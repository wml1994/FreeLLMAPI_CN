// Migration: seed 天翼 AI (TeleAI) model rows (provider added locally;
// upstream catalog has no teleai platform, so no catalog row will arrive)
// Created: 2026-12-21
//
// DOWN: reversible (deletes the seeded rows)
//
// 天翼 AI 开放平台 (中国电信星辰 MaaS, https://api-maas.teleai.com.cn/v1):
// each subscribed model carries a no-threshold trial grant of ~100M tokens
// (~3 months, 5 QPS). Model IDs are the documented ones and are case-
// sensitive ("no available worker" errors mean a mistyped id or an
// unsubscribed model). Xing4.0-29B-Intent is a vertical extraction model
// without function calling (supports_tools=0). source='user' prevents
// catalog sync pruning; without a key the rows are unavailable and
// CONNECTED_PROVIDERS_ONLY hides them.

import type { Db } from '../types.js';

const SEED_MODELS = [
  { id: 'TeleChat3-438B-A24B', name: 'TeleChat3 438B A24B', rank: 75, speed: 50, context: 262144, tools: 1 },
  { id: 'Xing4.1-Preview', name: 'Xing 4.1 Preview', rank: 80, speed: 50, context: 1000000, tools: 1 },
  { id: 'Xing4.0-29B-A4B', name: 'Xing 4.0 29B A4B', rank: 70, speed: 70, context: 262144, tools: 1 },
  { id: 'Xing4.0-29B-Intent', name: 'Xing 4.0 29B Intent', rank: 55, speed: 70, context: 262144, tools: 0 },
] as const;

export function up(db: Db): void {
  const insert = db.prepare(`
    INSERT INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank,
      size_label, context_window, enabled, supports_tools, source
    ) VALUES ('teleai', ?, ?, ?, ?, 'Free', ?, 1, ?, 'user')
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
     WHERE m.platform = 'teleai' AND m.source = 'user'
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `).run();
}

export function down(db: Db): void {
  db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = 'teleai' AND source = 'user'
    )
  `).run();
  db.prepare(
    "DELETE FROM models WHERE platform = 'teleai' AND source = 'user'",
  ).run();
}
