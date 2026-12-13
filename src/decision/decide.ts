import { runDeterministicAnalysts } from "../analysts/team.js";
import { text } from "../i18n/text.js";
import type { Action, AnalystVerdict, MarketSnapshot, Mode, Position, Reason, RiskLimits, SignalChip, Weights } from "../types.js";
import { round } from "../util.js";
import { aggregate, type AggregateResult } from "./aggregate.js";
import { reviewBuy, reviewSell, type RiskResult } from "./risk.js";

export interface Decision {
  action: Action;
  suppressed: Action | null;
  score: number;
  convergence: number;
  verdicts: AnalystVerdict[];
  chips: SignalChip[];
  aggregate: AggregateResult;
  risk: RiskResult | null;
  sizeUsdt: number;
  reasons: Reason[];
  rationaleEn: string;
  rationaleAr: string;
}

export function decide(args: {
  snapshot: MarketSnapshot;
  weights: Weights;
  limits: RiskLimits;
  mode: Mode;
  killSwitch: boolean;
  balanceUsdt: number | null;
  openPositions: Position[];
  dayPnlUsdt: number | null;
  cooldownUntil: number | null;
  now: number;
  extraVerdicts?: AnalystVerdict[];
}): Decision {
  const verdicts = [...runDeterministicAnalysts(args.snapshot, args.limits.minTokenAgeSec), ...(args.extraVerdicts ?? [])];
  const chips = verdicts.flatMap((verdict) => verdict.chips);
  const agg = aggregate(verdicts, args.weights, args.limits);
  const held = args.openPositions.some((position) => position.token === args.snapshot.tokenAddress && position.status === "open");
  const veto = verdicts.find((verdict) => verdict.veto);
  const blocksBuy = verdicts.some((verdict) => verdict.blocksBuy);

  if (args.snapshot.priceUsd == null) {
    return pack(args, verdicts, chips, agg, null, "SKIP", null, 0, [text("no_price")]);
  }
  if (args.killSwitch && (agg.rawAction === "BUY" || agg.rawAction === "SELL")) {
    return pack(args, verdicts, chips, agg, null, "STOP", agg.rawAction, 0, [text("kill_switch")]);
  }
  if (args.killSwitch) {
    return pack(args, verdicts, chips, agg, null, "STOP", agg.rawAction === "HOLD" ? null : agg.rawAction, 0, [text("kill_switch")]);
  }
  if (veto) {
    const vetoCodes = new Set(["honeypot_yes", "mint_open", "freeze_open", "top10_extreme", "token_too_new", "tax", "rug"]);
    const vetoReason = [...veto.reasons].reverse().find((reason) => vetoCodes.has(reason.code)) ?? veto.reasons.at(-1);
    return pack(args, verdicts, chips, agg, null, "BLOCK", agg.rawAction, 0, [{
      code: "blocked_veto",
      params: {},
      en: `Security veto: ${vetoReason?.en ?? veto.id}`,
      ar: `فيتو الأمان: ${vetoReason?.ar ?? veto.id}`,
    }]);
  }
  if (agg.rawAction === "BUY" && blocksBuy) {
    return pack(args, verdicts, chips, agg, null, "SKIP", "BUY", 0, [text("blocked_incomplete")]);
  }
  if (agg.rawAction === "BUY") {
    const risk = reviewBuy({
      limits: args.limits,
      score: agg.score,
      balanceUsdt: args.balanceUsdt,
      openPositions: args.openPositions.filter((position) => position.status === "open").length,
      dayPnlUsdt: args.dayPnlUsdt,
      cooldownUntil: args.cooldownUntil,
      now: args.now,
      mode: args.mode,
    });
    if (risk.veto) {
      const riskReason = risk.reasons[0];
      return pack(args, verdicts, chips, agg, risk, "BLOCK", "BUY", 0, [{
        code: "blocked_risk",
        params: {},
        en: `Risk manager veto: ${riskReason?.en ?? risk.code ?? ""}`,
        ar: `فيتو مدير المخاطر: ${riskReason?.ar ?? risk.code ?? ""}`,
      }, ...risk.reasons]);
    }
    return pack(args, verdicts, chips, agg, risk, "BUY", null, risk.sizeUsdt, [
      text("buy_ready", { score: round(agg.score, 1), conv: round(agg.convergence, 2), size: risk.sizeUsdt }),
      ...risk.reasons,
    ]);
  }
  if (agg.rawAction === "SELL") {
    const risk = reviewSell({ limits: args.limits, hasPosition: held });
    if (!held) return pack(args, verdicts, chips, agg, risk, "HOLD", "SELL", 0, risk.reasons);
    if (risk.veto) return pack(args, verdicts, chips, agg, risk, "BLOCK", "SELL", 0, risk.reasons);
    return pack(args, verdicts, chips, agg, risk, "SELL", null, 0, [
      text("sell_ready", { score: round(agg.score, 1), conv: round(agg.convergence, 2) }),
    ]);
  }
  return pack(args, verdicts, chips, agg, null, "HOLD", null, 0, [
    text("hold_below", { score: round(agg.score, 1), conv: round(agg.convergence, 2) }),
  ]);
}

function pack(
  args: { snapshot: MarketSnapshot },
  verdicts: AnalystVerdict[],
  chips: SignalChip[],
  agg: AggregateResult,
  risk: RiskResult | null,
  action: Action,
  suppressed: Action | null,
  sizeUsdt: number,
  reasons: Reason[],
): Decision {
  const lines = verdicts.map((verdict) => `${verdict.id} ${round(verdict.score, 1)} (${round(verdict.confidence, 2)})`);
  const arabicName: Record<string, string> = { quant: "كمّي", technical: "فني", onchain: "على السلسلة", security: "الأمان", social: "اجتماعي", llm: "نموذج" };
  const arabicAction: Record<string, string> = { BUY: "شراء", SELL: "بيع", HOLD: "انتظار", BLOCK: "حظر", SKIP: "تخطي", STOP: "إيقاف" };
  const linesAr = verdicts.map((verdict) => `${arabicName[verdict.id] ?? verdict.id} ${round(verdict.score, 1)} (${round(verdict.confidence, 2)})`);
  const headEn = `${args.snapshot.symbol} ${action}${suppressed ? ` (suppressed ${suppressed})` : ""} · score ${round(agg.score, 1)} · convergence ${round(agg.convergence, 2)}`;
  const headAr = `${args.snapshot.symbol} ${arabicAction[action] ?? action}${suppressed ? ` (أُلغي ${arabicAction[suppressed] ?? suppressed})` : ""} · الدرجة ${round(agg.score, 1)} · التقارب ${round(agg.convergence, 2)}`;
  const bodyEn = [...reasons.map((reason) => reason.en), lines.join(" · ")].join(" ");
  const bodyAr = [...reasons.map((reason) => reason.ar), linesAr.join(" · ")].join(" ");
  return {
    action,
    suppressed,
    score: agg.score,
    convergence: agg.convergence,
    verdicts,
    chips,
    aggregate: agg,
    risk,
    sizeUsdt,
    reasons,
    rationaleEn: `${headEn}. ${bodyEn}`,
    rationaleAr: `${headAr}. ${bodyAr}`,
  };
}

export function protectiveExit(position: Position, price: number | null, now = Date.now()): { kind: "stop" | "take_profit" | "trail" | "max_hold"; pct: number } | null {
  if (position.status !== "open" || position.entryPriceUsd == null || position.entryPriceUsd <= 0 || price == null || price <= 0) return null;
  const change = (price - position.entryPriceUsd) / position.entryPriceUsd;
  if (change <= -position.stopLossPct / 100) return { kind: "stop", pct: change * 100 };
  if (change >= position.takeProfitPct / 100) return { kind: "take_profit", pct: change * 100 };
  const peak = Math.max(position.peakPriceUsd ?? position.entryPriceUsd, price);
  if (position.trailPct != null && position.trailArmPct != null) {
    const armed = (peak - position.entryPriceUsd) / position.entryPriceUsd >= position.trailArmPct / 100;
    if (armed && price <= peak * (1 - position.trailPct / 100)) return { kind: "trail", pct: change * 100 };
  }
  if (position.maxHoldSec != null && now - position.openedAt >= position.maxHoldSec * 1000) return { kind: "max_hold", pct: change * 100 };
  return null;
}
