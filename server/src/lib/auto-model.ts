// Virtual "auto" model id shared by the /v1 inference surfaces. Clients like
// Hermes require a non-empty `model` field, so requesting `auto` (or `auto:*`)
// means "let the router decide" — identical to omitting `model` entirely.

export const AUTO_MODEL_ID = 'auto';

export function isAutoModel(modelId: string | undefined): boolean {
  if (!modelId) return true;
  const lower = modelId.toLowerCase();
  return lower === AUTO_MODEL_ID || lower.startsWith(`${AUTO_MODEL_ID}:`);
}
