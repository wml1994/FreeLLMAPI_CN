// Migration: seed Ant Digital DTMaaS model rows (provider added locally;
// upstream catalog has no antdigital platform, so no catalog row will arrive)
// Created: 2026-12-21
//
// DOWN: reversible (deletes the seeded rows)
//
// Ant Digital DTMaaS (蚂蚁数科大模型服务平台, https://maas-api.antdigital.com/v1)
// free Token Plan: 100 prompts / 5 hours, 1,000/week, counted by model calls
// rather than tokens. Model IDs are the documented free-tier subset; the live
// console's GET /compatible-mode/v1/models is authoritative since DTMaaS
// retires models periodically. source='user' prevents catalog sync pruning;
// without a key the rows are unavailable and CONNECTED_PROVIDERS_ONLY hides
// them; adding a DTMaaS Token Plan key in the dashboard makes them routable.

import type { Db } from '../types.js';

const SEED_MODELS = [
  { id: 'LingDT-2.6-flash', name: 'Ant LingDT 2.6 Flash', rank: 70, speed: 75, context: 262144 },
  { id: 'Ling-2.6-1T', name: 'Ant Ling 2.6 1T', rank: 80, speed: 60, context: 262144 },
  { id: 'qwen3.6-plus', name: 'Qwen 3.6 Plus', rank: 80, speed: 60, context: 1000000 },
  { id: 'qwen3.5-plus', name: 'Qwen 3.5 Plus', rank: 75, speed: 60, context: 1000000 },
  { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', rank: 75, speed: 65, context: 1000000 },
  { id: 'kimi-k2.5', name: 'Kimi K2.5', rank: 75, speed: 55, context: 262144 },
  { id: 'MiniMax-M2.5', name: 'MiniMax M2.5', rank: 75, speed: 55, context: 196608 },
] as const;

export function up(db: Db): void {
  const insert = db.prepare(`
    INSERT INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank,
      size_label, context_window, enabled, supports_tools, source
    ) VALUES ('antdigital', ?, ?, ?, ?, 'Free', ?, 1, 1, 'user')
    ON CONFLICT(platform, model_id, endpoint_scope) DO NOTHING
  `);
  for (const m of SEED_MODELS) {
    insert.run(m.id, m.name, m.rank, m.speed, m.context);
  }
}

export function down(db: Db): void {
  db.prepare(
    "DELETE FROM models WHERE platform = 'antdigital' AND source = 'user'",
  ).run();
}
