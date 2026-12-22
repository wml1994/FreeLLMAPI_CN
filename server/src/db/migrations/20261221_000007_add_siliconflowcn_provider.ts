// Migration: seed SiliconFlow China-site model row (provider added locally;
// upstream catalog has no siliconflowcn platform, so no catalog row will
// arrive) Created: 2026-12-21
//
// DOWN: reversible (deletes the seeded row)
//
// SiliconFlow China site (硅基流动中国站, https://api.siliconflow.cn/v1). The
// 'siliconflow' platform serves the international host; the two sites run
// separate account/key namespaces, so China-console keys need this platform.
// Qwen/Qwen3-8B is the contributor sheet's documented free model; 131072 is
// the Qwen3 family's documented context length. source='user' prevents
// catalog sync pruning; without a key the row is unavailable and
// CONNECTED_PROVIDERS_ONLY hides it; adding a China-site key in the dashboard
// makes it routable.

import type { Db } from '../types.js';

export function up(db: Db): void {
  db.prepare(`
    INSERT INTO models (
      platform, model_id, display_name, intelligence_rank, speed_rank,
      size_label, context_window, enabled, supports_tools, source
    ) VALUES ('siliconflowcn', 'Qwen/Qwen3-8B', 'Qwen 3.8B (CN site)', 55, 70,
              'Free', 131072, 1, 1, 'user')
    ON CONFLICT(platform, model_id, endpoint_scope) DO NOTHING
  `).run();
}

export function down(db: Db): void {
  db.prepare(
    "DELETE FROM models WHERE platform = 'siliconflowcn' AND model_id = 'Qwen/Qwen3-8B' AND source = 'user'",
  ).run();
}
