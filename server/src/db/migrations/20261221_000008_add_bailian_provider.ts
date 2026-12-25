// Migration: seed Aliyun Bailian model rows (provider added locally; the
// upstream catalog has no bailian platform, so no catalog row will arrive)
// Created: 2026-12-25
//
// DOWN: reversible (deletes the seeded rows)
//
// Aliyun Bailian (阿里云百炼 / Model Studio), OpenAI-compatible via the
// workspace-scoped dedicated host
// https://llm-j7ebdo864v7unjm3.cn-beijing.maas.aliyuncs.com/compatible-mode/v1.
// Auth is the standard DashScope API key (sk-...); the key only serves hosts
// in its own region (cn-beijing here). Model ids are the standard Bailian
// roster (the same ids also work against dashscope.aliyuncs.com);
// context windows follow the Bailian model docs. source='user' prevents
// catalog sync pruning; without a key the rows are unavailable and
// CONNECTED_PROVIDERS_ONLY hides them; adding a Bailian key in the dashboard
// makes them routable.

import type { Db } from '../types.js';

const SEED_MODELS = [
  { id: 'qwen-max', name: 'Qwen Max', rank: 90, speed: 55, context: 131072 },
  { id: 'qwen-plus', name: 'Qwen Plus', rank: 80, speed: 70, context: 131072 },
  { id: 'qwen-turbo', name: 'Qwen Turbo', rank: 65, speed: 85, context: 131072 },
  { id: 'qwen-flash', name: 'Qwen Flash', rank: 70, speed: 90, context: 1000000 },
  { id: 'deepseek-v3.2', name: 'DeepSeek V3.2', rank: 85, speed: 60, context: 131072 },
] as const;

export function up(db: Db): void {
  const insert = db.prepare(`
    INSERT INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank,
      size_label, context_window, enabled, supports_tools, source
    ) VALUES ('bailian', ?, ?, ?, ?, 'Large', ?, 1, 1, 'user')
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
     WHERE m.platform = 'bailian' AND m.source = 'user'
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `).run();
}

export function down(db: Db): void {
  db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models WHERE platform = 'bailian' AND source = 'user'
    )
  `).run();
  db.prepare(
    "DELETE FROM models WHERE platform = 'bailian' AND source = 'user'",
  ).run();
}
