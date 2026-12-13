import { text } from "../i18n/text.js";
import type { Mode, Reason, RiskLimits } from "../types.js";
import { clamp, round } from "../util.js";

export interface RiskResult {
  veto: boolean;
  code: string | null;
  sizeUsdt: number;
  reasons: Reason[];
}

export function managerSize(score: number, limits: Pick<RiskLimits, "maxPerTradeUsdt" | "buyThreshold">): number {
  if (!Number.isFinite(score) || score < limits.buyThreshold) return 0;
  const span = clamp((score - limits.buyThreshold) / 50, 0, 1);
  return limits.maxPerTradeUsdt * (0.4 + 0.6 * span);
}

export function reviewBuy(args: {
  limits: RiskLimits;
  score: number;
  balanceUsdt: number | null;
  openPositions: number;
  dayPnlUsdt: number | null;
  cooldownUntil: number | null;
  now: number;
  mode: Mode;
}): RiskResult {
  const reasons: Reason[] = [];
  const { limits } = args;
  if (limits.maxSlippagePct < 0.1 || limits.maxSlippagePct > 50) {
    return { veto: true, code: "risk_slippage", sizeUsdt: 0, reasons: [text("risk_slippage", { slip: limits.maxSlippagePct })] };
  }
  if (args.cooldownUntil != null && args.cooldownUntil > args.now) {
    return {
      veto: true,
      code: "risk_cooldown",
      sizeUsdt: 0,
      reasons: [text("risk_cooldown", { sec: Math.max(1, Math.ceil((args.cooldownUntil - args.now) / 1000)) })],
    };
  }
  if (args.openPositions >= limits.maxOpenPositions) {
    return {
      veto: true,
      code: "risk_positions",
      sizeUsdt: 0,
      reasons: [text("risk_positions", { open: args.openPositions, max: limits.maxOpenPositions })],
    };
  }
  if (args.dayPnlUsdt != null && args.dayPnlUsdt <= -limits.dailyLossLimitUsdt) {
    return {
      veto: true,
      code: "risk_daily",
      sizeUsdt: 0,
      reasons: [text("risk_daily", { pnl: round(args.dayPnlUsdt, 4), limit: limits.dailyLossLimitUsdt })],
    };
  }
  if (args.dayPnlUsdt == null && args.mode === "live") {
    return { veto: true, code: "risk_pnl_unknown", sizeUsdt: 0, reasons: [text("risk_pnl_unknown")] };
  }
  let size = managerSize(args.score, limits);
  if (size > limits.maxPerTradeUsdt) {
    size = limits.maxPerTradeUsdt;
    reasons.push(text("size_capped", { size: round(size, 4) }));
  }
  if (args.balanceUsdt == null && args.mode !== "paper") {
    return { veto: true, code: "risk_balance_unknown", sizeUsdt: 0, reasons: [text("risk_balance_unknown")] };
  }
  if (args.balanceUsdt != null) size = Math.min(size, args.balanceUsdt);
  size = round(Math.max(0, size), 4);
  if (size < 0.01) {
    return { veto: true, code: "risk_balance", sizeUsdt: size, reasons: [text("risk_balance", { size })] };
  }
  return { veto: false, code: null, sizeUsdt: size, reasons };
}

export function reviewSell(args: { limits: RiskLimits; hasPosition: boolean }): RiskResult {
  if (args.limits.maxSlippagePct < 0.1 || args.limits.maxSlippagePct > 50) {
    return { veto: true, code: "risk_slippage", sizeUsdt: 0, reasons: [text("risk_slippage", { slip: args.limits.maxSlippagePct })] };
  }
  if (!args.hasPosition) {
    return { veto: true, code: "sell_no_position", sizeUsdt: 0, reasons: [text("sell_no_position")] };
  }
  return { veto: false, code: null, sizeUsdt: 0, reasons: [] };
}
