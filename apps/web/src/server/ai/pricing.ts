/**
 * Anthropic list prices (USD per million tokens) for cost estimates and the per-import cost cap.
 * Source: claude-api skill model table, cached 2026-11-03. Check the pricing page before changing.
 * Unknown models are priced at the most expensive listed rate so the cap stays conservative.
 */
export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
}

export const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-fable-5-2": { inputPerMTok: 8, outputPerMTok: 40 },
  "claude-fable-5-1": { inputPerMTok: 10, outputPerMTok: 50 },
  "claude-fable-5": { inputPerMTok: 10, outputPerMTok: 50 },
  "claude-opus-5-5": { inputPerMTok: 4, outputPerMTok: 20 },
  "claude-opus-5": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-opus-4-8": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-opus-4-7": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-opus-4-6": { inputPerMTok: 5, outputPerMTok: 25 },
  "claude-sonnet-5-5": { inputPerMTok: 2, outputPerMTok: 10 },
  "claude-sonnet-5": { inputPerMTok: 2, outputPerMTok: 10 },
  "claude-sonnet-4-6": { inputPerMTok: 3, outputPerMTok: 15 },
  "claude-haiku-5-5": { inputPerMTok: 0.1, outputPerMTok: 0.5 },
  "claude-haiku-4-5": { inputPerMTok: 1, outputPerMTok: 5 },
};

const MOST_EXPENSIVE: ModelPrice = { inputPerMTok: 10, outputPerMTok: 50 };

export function priceFor(model: string): ModelPrice {
  return MODEL_PRICES[model] ?? MOST_EXPENSIVE;
}

export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = priceFor(model);
  return (inputTokens * p.inputPerMTok + outputTokens * p.outputPerMTok) / 1_000_000;
}

/**
 * Largest max_tokens that keeps the worst case under the cap. The worst case is: every input
 * token billed once per model that may run (primary, plus a refusal fallback if enabled), and
 * every output token up to max_tokens billed on each of those models.
 */
export function maxOutputTokensWithinCap(models: string[], inputTokens: number, capUsd: number): number {
  const inRate = models.reduce((s, m) => s + priceFor(m).inputPerMTok, 0) / 1_000_000;
  const outRate = models.reduce((s, m) => s + priceFor(m).outputPerMTok, 0) / 1_000_000;
  const left = capUsd - inputTokens * inRate;
  if (left <= 0) return 0;
  return Math.floor(left / outRate);
}

export function worstCaseCostUsd(models: string[], inputTokens: number, maxOutputTokens: number): number {
  return models.reduce((s, m) => s + costUsd(m, inputTokens, maxOutputTokens), 0);
}
