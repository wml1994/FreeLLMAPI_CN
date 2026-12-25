// Modality tags for media_models rows kept for schema compatibility. The
// foreign search-engine and decision-model registries were removed with the
// foreign providers; the strings stay stable so legacy rows can still be
// identified and pruned.
export const SEARCH_MODALITY = 'search';
export const DECISION_MODALITY = 'decision';

// Empty: all search-engine and decision platforms were foreign and are gone.
// The prune paths in catalog-sync treat these as always-unknown, so legacy
// catalog rows in these modalities are revoked rather than refreshed.
export const SEARCH_ENGINE_PLATFORMS = new Set<string>([]);
export const CATALOG_DECISION_PLATFORMS = new Set<string>([]);
