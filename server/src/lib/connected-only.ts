// Connected-providers-only (default ON; CONNECTED_PROVIDERS_ONLY=0 opts out):
// list only providers/models that already have
// an enabled key. Used by the Muse local gateway (bin/run.sh), where the
// connected set is declared in config/muse-gateway.json and the upstream
// catalog seed (100+ providers, mostly no_key) is just noise. Provider
// adapters stay registered, so adding a platform later is a config change.
// On by default so a fresh clone shows only the connected set, not the
// 113-provider checklist. Set CONNECTED_PROVIDERS_ONLY=0 to see the full
// checklist again (e.g. to add a first key on a new machine).
export function isConnectedProvidersOnly(): boolean {
  return process.env.CONNECTED_PROVIDERS_ONLY !== '0';
}
