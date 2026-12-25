import type { ChatMessage } from '@myfreeapi/shared/types.js';
import { getSetting, setSetting } from '../db/index.js';
import type { PresetStrategy } from './scoring.js';

// Decision routing (#1354) stub. The feature let a decision model pick which
// routing preset (Smartest / Fastest / Balanced / Most reliable) a request
// routes with. Every decision platform was foreign and was removed with the
// foreign provider roster, so there is nothing to ask anymore: the settings
// and stats API surface is kept for the dashboard, but applyDecisionRouting
// always declines and every request routes with its normal strategy.

export const DECISION_PRESETS: readonly PresetStrategy[] = ['smartest', 'fastest', 'balanced', 'reliable'];

const DECISION_MODEL_KEY = 'routing_decision_model';
const MIN_PROBABILITY_KEY = 'routing_decision_min_probability';
export const DEFAULT_MIN_PROBABILITY = 0.5;
export const DECISION_TIMEOUT_MS = 1500;
/** Logged as the decision's client so Models → Decision showed routing usage. */
export const ROUTER_CLIENT = 'myfreeapi-router';

export interface DecisionRoutingSettings {
  /** A decision model id, or 'auto'. */
  model: string;
  /** 0..1: below this top probability the request routes as Balanced. */
  minProbability: number;
}

export function getDecisionRoutingSettings(): DecisionRoutingSettings {
  const model = getSetting(DECISION_MODEL_KEY)?.trim() || 'auto';
  const raw = getSetting(MIN_PROBABILITY_KEY);
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return { model, minProbability: Number.isFinite(n) && n >= 0 && n <= 1 ? n : DEFAULT_MIN_PROBABILITY };
}

export function setDecisionRoutingSettings(patch: Partial<DecisionRoutingSettings>): void {
  if (patch.model !== undefined) {
    const model = patch.model.trim();
    if (!model) throw new Error('decision model must be a model id or "auto"');
    setSetting(DECISION_MODEL_KEY, model);
  }
  if (patch.minProbability !== undefined) {
    if (!Number.isFinite(patch.minProbability) || patch.minProbability < 0 || patch.minProbability > 1) {
      throw new Error('minProbability must be between 0 and 1');
    }
    setSetting(MIN_PROBABILITY_KEY, String(patch.minProbability));
  }
}

export type DecisionPickSource = 'decision' | 'cache' | 'low_confidence' | 'timeout' | 'unavailable' | 'error';

export interface DecisionPick {
  strategy: PresetStrategy;
  source: DecisionPickSource;
  /** The top probability the decision model gave (absent on fallback). */
  probability?: number;
  /** The decision model that answered. */
  model?: string;
}

// ── Stats for the dashboard (in-memory, since boot) ─────────────────────────
const stats: {
  counts: Record<PresetStrategy, number>;
  fallbacks: Partial<Record<DecisionPickSource, number>>;
  recent: Array<DecisionPick & { at: number }>;
} = { counts: { smartest: 0, fastest: 0, balanced: 0, reliable: 0 }, fallbacks: {}, recent: [] };

export function resetDecisionRoutingCache(): void {
  stats.counts = { smartest: 0, fastest: 0, balanced: 0, reliable: 0 };
  stats.fallbacks = {};
  stats.recent = [];
}

export function getDecisionRoutingStats() {
  return { counts: { ...stats.counts }, fallbacks: { ...stats.fallbacks }, recent: stats.recent.slice() };
}

/** No decision model can answer anymore (the platforms were removed), so this
 *  is permanently empty; kept for the dashboard's shape. */
export function decisionStateFor(_messages: readonly ChatMessage[]): string {
  return '';
}

/** Always declines: there is no decision model to ask. Callers treat any
 *  outcome as "route as the request's normal strategy". */
export async function chooseRoutingPreset(_messages: readonly ChatMessage[], _signal?: AbortSignal): Promise<DecisionPick> {
  return { strategy: 'balanced', source: 'unavailable' };
}

/**
 * Called by the chat surfaces before routing. Always returns null: the
 * decision strategy has no models to consult, so the request routes with its
 * normal strategy and no X-MyFree-Routing-Strategy header is set.
 */
export async function applyDecisionRouting(
  _messages: readonly ChatMessage[],
  _opts: { pinned?: boolean; preset?: PresetStrategy; signal?: AbortSignal } = {},
): Promise<DecisionPick | null> {
  return null;
}

/** Header value: the preset, plus why when it is a fallback. */
export function routingStrategyHeader(pick: DecisionPick): string {
  return pick.source === 'decision' || pick.source === 'cache' ? pick.strategy : `${pick.strategy}; fallback=${pick.source}`;
}

/** Settings + since-boot stats for the dashboard. Permanently not ready: the
 *  decision platforms were removed with the foreign provider roster. */
export function getDecisionRoutingStatus() {
  return {
    ...getDecisionRoutingSettings(),
    ready: false,
    hasModels: false,
    keyPlatforms: [] as string[],
    ...getDecisionRoutingStats(),
  };
}
