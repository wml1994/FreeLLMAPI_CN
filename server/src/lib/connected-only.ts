// CONNECTED_PROVIDERS_ONLY=1: list only providers/models that already have
// an enabled key. Used by the Muse local gateway (bin/run.sh), where the
// connected set is declared in config/muse-gateway.json and the upstream
// catalog seed (100+ providers, mostly no_key) is just noise. Provider
// adapters stay registered, so adding a platform later is a config change.
// Off by default: a fresh install must still see the full checklist to add
// its first key.
export function isConnectedProvidersOnly(): boolean {
  return process.env.CONNECTED_PROVIDERS_ONLY === '1';
}
