// Migration: seed Aliyun Bailian free-quota model rows
// Created: 2026-12-25
//
// DOWN: reversible (deletes the seeded rows)
//
// Bailian free-quota roster verified live 2026-12-25 against
// https://dashscope.aliyuncs.com/compatible-mode/v1 (GET /models lists all
// five ids; qwen4-max chat verified). Each carries ~1M free tokens on the
// cn-beijing free-quota page (expiry 2027-01..2027-03, account-specific);
// "free quota stop when exhausted" is a console toggle, not enforced here.
// source='user' prevents catalog sync pruning; without a key the rows are
// unavailable and CONNECTED_PROVIDERS_ONLY hides them.

import type { Db } from '../types.js';

const SEED_MODELS = [
  { id: 'qwen4-max', name: 'Qwen4 Max（百炼免费额度）', rank: 95, speed: 55, context: 131072 },
  { id: 'glm-5.4', name: 'GLM-5.4（百炼免费额度）', rank: 90, speed: 60, context: 131072 },
  { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro（百炼免费额度）', rank: 88, speed: 60, context: 131072 },
  { id: 'deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214（百炼免费额度）', rank: 85, speed: 75, context: 131072 },
  { id: 'qwen4-35b-a3b', name: 'Qwen4 35B A3B（百炼免费额度）', rank: 80, speed: 80, context: 131072 },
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

  db.prepare(`
    INSERT INTO fallback_config (model_db_id, priority, enabled)
    SELECT m.id, 5000, 1
      FROM models m
     WHERE m.platform = 'bailian' AND m.source = 'user'
       AND NOT EXISTS (SELECT 1 FROM fallback_config f WHERE f.model_db_id = m.id)
  `).run();
}

export function down(db: Db): void {
  const ids = SEED_MODELS.map((m) => `'${m.id}'`).join(', ');
  db.prepare(`
    DELETE FROM fallback_config WHERE model_db_id IN (
      SELECT id FROM models
       WHERE platform = 'bailian' AND source = 'user' AND model_id IN (${ids})
    )
  `).run();
  db.prepare(
    `DELETE FROM models WHERE platform = 'bailian' AND source = 'user' AND model_id IN (${ids})`,
  ).run();
}
