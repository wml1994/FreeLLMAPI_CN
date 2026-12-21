// Connected-providers-only (default OFF; CONNECTED_PROVIDERS_ONLY=1 opts in):
// list only providers/models that already have an enabled key. Used by the
// Muse local gateway (bin/run.sh sets =1), where the connected set is
// declared in config/muse-gateway.json and the upstream catalog seed
// (100+ providers, mostly no_key) is just noise. Provider adapters stay
// registered, so adding a platform later is a config change.
// Off by default so a fresh clone shows the full provider checklist and
// keys can be added without env tweaks (user decision 2026-12-21).
export function isConnectedProvidersOnly(): boolean {
  return process.env.CONNECTED_PROVIDERS_ONLY === '1';
}
