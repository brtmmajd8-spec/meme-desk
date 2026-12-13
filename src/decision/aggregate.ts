import type { AnalystId, AnalystVerdict, RiskLimits, Weights } from "../types.js";
import { clamp } from "../util.js";

export interface AggregateResult {
  score: number;
  convergence: number;
  agreement: number;
  tightness: number;
  rawAction: "BUY" | "SELL" | "HOLD";
  dropped: AnalystId[];
}

const IDS: AnalystId[] = ["quant", "technical", "onchain", "security", "social", "llm"];

export function aggregate(
  verdicts: AnalystVerdict[],
  weights: Weights,
  limits: Pick<RiskLimits, "buyThreshold" | "sellThreshold" | "minConvergence">,
): AggregateResult {
  const dropped = verdicts.filter((verdict) => verdict.available === false).map((verdict) => verdict.id);
  const rows = verdicts.filter((verdict) => {
    const weight = weights[verdict.id];
    return verdict.available !== false && IDS.includes(verdict.id) && weight > 0 && verdict.confidence > 0 && Number.isFinite(verdict.score);
  });
  let numerator = 0;
  let denominator = 0;
  for (const verdict of rows) {
    const weight = weights[verdict.id] * verdict.confidence;
    numerator += weight * verdict.score;
    denominator += weight;
  }
  const score = denominator === 0 ? 0 : numerator / denominator;
  const opinionated = rows.filter((verdict) => verdict.confidence >= 0.35 && Math.abs(verdict.score) >= 15);
  let agreement = 0;
  if (opinionated.length >= 2 && Math.abs(score) >= 1) {
    const sign = Math.sign(score);
    agreement = opinionated.filter((verdict) => Math.sign(verdict.score) === sign).length / opinionated.length;
  }
  const mean = rows.length ? rows.reduce((sum, verdict) => sum + verdict.score, 0) / rows.length : 0;
  const variance = rows.length ? rows.reduce((sum, verdict) => sum + (verdict.score - mean) ** 2, 0) / rows.length : 0;
  const tightness = clamp(1 - Math.sqrt(variance) / 80, 0, 1);
  const convergence = opinionated.length >= 2 ? 0.65 * agreement + 0.35 * tightness : 0;
  let rawAction: AggregateResult["rawAction"] = "HOLD";
  if (score >= limits.buyThreshold && convergence >= limits.minConvergence) rawAction = "BUY";
  else if (score <= limits.sellThreshold && convergence >= limits.minConvergence) rawAction = "SELL";
  return { score, convergence, agreement, tightness, rawAction, dropped };
}
