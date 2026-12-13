import { text } from "../i18n/text.js";
import type { AnalystVerdict, MarketSnapshot, SignalChip } from "../types.js";
import { clamp, round } from "../util.js";
import { logReturnVol, pctChange, rsi, sma } from "./indicators.js";

function verdict(
  partial: Omit<AnalystVerdict, "score" | "confidence" | "available"> & {
    score: number;
    confidence: number;
    available?: boolean;
  },
): AnalystVerdict {
  const available = partial.available ?? true;
  return {
    ...partial,
    available,
    score: available ? round(clamp(partial.score, -100, 100), 4) : 0,
    confidence: available ? round(clamp(partial.confidence, 0, 1), 4) : 0,
  };
}

function chip(id: SignalChip["id"], score: number, confidence: number, available = true): SignalChip {
  return {
    id,
    score: available ? round(clamp(score, -100, 100), 4) : 0,
    confidence: available ? round(clamp(confidence, 0, 1), 4) : 0,
    available,
  };
}

export function quantAnalyst(snapshot: MarketSnapshot): AnalystVerdict {
  const closes = snapshot.candles.map((candle) => candle.close);
  const reasons = [];
  const bars = Math.min(12, Math.max(0, closes.length - 1));
  let ret = closes.length >= 8 ? pctChange(closes[closes.length - 1 - bars]!, closes[closes.length - 1]!) : null;
  let momentum = 0;
  if (ret != null) {
    momentum = clamp((ret * 100) / 15 * 100, -100, 100);
    reasons.push(text("momentum_return", { bars, pct: round(ret * 100, 2) }));
  } else if (snapshot.priceChange1h != null) {
    ret = snapshot.priceChange1h;
    momentum = clamp((ret * 100) / 15 * 100, -100, 100);
    reasons.push(text("momentum_window", { pct: round(ret * 100, 2), window: "1h" }));
  } else {
    reasons.push(text("candles_short", { n: closes.length }));
  }

  const usd = snapshot.candles.map((candle) => candle.usdVolume).filter((value): value is number => value != null && value >= 0);
  let volumeScore = 0;
  let volumeConf = 0.15;
  if (usd.length >= 8) {
    const recent = usd.slice(-4).reduce((sum, value) => sum + value, 0) / 4;
    const prior = usd.slice(-12, -4);
    const base = prior.length ? prior.reduce((sum, value) => sum + value, 0) / prior.length : 0;
    if (base > 0) {
      const ratio = recent / base;
      volumeScore = clamp((ratio - 1) * 50, -80, 80);
      volumeConf = 0.7;
      reasons.push(text("volume_ratio", { ratio: round(ratio, 2) }));
    }
  } else if (snapshot.volume1hUsd != null && snapshot.volume24hUsd != null && snapshot.volume24hUsd > 0) {
    const ratio = snapshot.volume1hUsd / (snapshot.volume24hUsd / 24);
    volumeScore = clamp((ratio - 1) * 50, -80, 80);
    volumeConf = 0.6;
    reasons.push(text("volume_ratio", { ratio: round(ratio, 2) }));
  } else {
    reasons.push(text("volume_unknown"));
  }

  let liquidityAdj = -10;
  if (snapshot.liquidityUsd == null) reasons.push(text("liquidity_unknown"));
  else {
    const liq = snapshot.liquidityUsd;
    reasons.push(text("liquidity", { usd: Math.round(liq).toLocaleString("en-US") }));
    if (liq < 5_000) liquidityAdj = -45;
    else if (liq < 20_000) liquidityAdj = -18;
    else if (liq > 100_000) liquidityAdj = 12;
    else liquidityAdj = 0;
  }

  const vol = logReturnVol(closes);
  let volAdj = 0;
  if (vol != null) {
    reasons.push(text("volatility", { vol: round(vol, 4) }));
    if (vol > 0.12) volAdj = -22;
    else if (vol > 0.06) volAdj = -10;
  }

  let confidence = 0.2;
  if (closes.length >= 20) confidence += 0.4;
  else if (closes.length >= 8) confidence += 0.15;
  if (snapshot.liquidityUsd != null) confidence += 0.15;
  if (snapshot.priceUsd != null) confidence += 0.1;

  const score = 0.62 * momentum + 0.28 * volumeScore + liquidityAdj + volAdj;
  const available = ret != null || snapshot.liquidityUsd != null || volumeConf > 0.2;
  return verdict({
    id: "quant",
    available,
    score,
    confidence,
    reasons,
    chips: [chip("momentum", momentum, confidence, ret != null), chip("volume", volumeScore, volumeConf, volumeConf > 0.2)],
    veto: false,
    blocksBuy: false,
    metrics: {
      returnPct: ret == null ? null : round(ret * 100, 4),
      volumeScore: round(volumeScore, 4),
      liquidityUsd: snapshot.liquidityUsd,
      vol: vol == null ? null : round(vol, 6),
    },
  });
}

export function technicalAnalyst(snapshot: MarketSnapshot): AnalystVerdict {
  const closes = snapshot.candles.map((candle) => candle.close);
  const reasons = [];
  if (closes.length < 22) {
    return verdict({
      id: "technical",
      available: false,
      score: 0,
      confidence: 0,
      reasons: [text("candles_short", { n: closes.length })],
      chips: [chip("trend", 0, 0, false)],
      veto: false,
      blocksBuy: false,
      metrics: { rsi: null, maSpread: null },
    });
  }
  const fast = sma(closes, 8);
  const slow = sma(closes, 21);
  let score = 0;
  if (fast != null && slow != null && slow !== 0) {
    const spread = (fast - slow) / slow;
    score += clamp((spread / 0.02) * 40, -40, 40);
    reasons.push(text("ma_spread", { pct: round(spread * 100, 2) }));
  }
  const rsiValue = rsi(closes, 14);
  if (rsiValue != null) {
    reasons.push(text("rsi_value", { rsi: round(rsiValue, 1) }));
    if (rsiValue >= 80) score -= 30;
    else if (rsiValue >= 70) score -= 8;
    else if (rsiValue >= 55) score += 24;
    else if (rsiValue <= 25) score += 12;
    else if (rsiValue < 45) score -= 16;
  }
  const prior = snapshot.candles.slice(-21, -1);
  const last = snapshot.candles[snapshot.candles.length - 1]!;
  const priorHigh = Math.max(...prior.map((candle) => candle.high));
  const priorLow = Math.min(...prior.map((candle) => candle.low));
  if (last.close > priorHigh) {
    score += 28;
    reasons.push(text("breakout_up", { bars: prior.length }));
  } else if (last.close < priorLow) {
    score -= 28;
    reasons.push(text("breakout_down", { bars: prior.length }));
  } else {
    reasons.push(text("trend_flat"));
  }
  return verdict({
    id: "technical",
    score,
    confidence: 0.78,
    reasons,
    chips: [chip("trend", score, 0.78)],
    veto: false,
    blocksBuy: false,
    metrics: { rsi: rsiValue == null ? null : round(rsiValue, 2), maFast: fast, maSlow: slow },
  });
}

function devSold(status: string | null): boolean {
  if (!status) return false;
  const value = status.toLowerCase();
  return value.includes("sell") || value.includes("close");
}

function devHolding(status: string | null): boolean {
  if (!status) return false;
  return status.toLowerCase().includes("hold");
}

export function onchainAnalyst(snapshot: MarketSnapshot): AnalystVerdict {
  const view = snapshot.onchain;
  const reasons = [];
  let known = 0;
  let whale = 0;
  let dev = 0;
  let sniper = 0;

  if (view.top10 != null) {
    known += 1;
    reasons.push(text("top10", { pct: round(view.top10 * 100, 2) }));
    if (view.top10 > 0.6) whale -= 40;
    else if (view.top10 > 0.4) whale -= 15;
    else if (view.top10 < 0.25) whale += 18;
  }
  if (view.smartWallets != null) {
    known += 1;
    reasons.push(text("smart_wallets", { n: view.smartWallets }));
    if (view.smartWallets >= 5) whale += 22;
    else if (view.smartWallets >= 2) whale += 10;
    else whale -= 6;
  }
  if (view.whaleWallets != null) {
    known += 1;
    reasons.push(text("whale_wallets", { n: view.whaleWallets }));
    if (view.whaleWallets >= 2 && (view.top10 == null || view.top10 < 0.45)) whale += 12;
    else if (view.whaleWallets >= 10) whale -= 8;
  }
  if (view.creatorHoldRate != null || view.creatorStatus) {
    known += 1;
    reasons.push(text("dev_hold", {
      status: view.creatorStatus ?? "unknown",
      pct: view.creatorHoldRate == null ? "n/a" : round(view.creatorHoldRate * 100, 2),
    }));
    if (view.creatorHoldRate != null) {
      if (view.creatorHoldRate > 0.1) dev -= 34;
      else if (view.creatorHoldRate > 0.04) dev -= 12;
      else dev += 10;
    }
    if (devSold(view.creatorStatus)) dev += 8;
    if (devHolding(view.creatorStatus) && (view.creatorHoldRate ?? 0) > 0.02) dev -= 8;
  }
  if (view.sniperHoldRate != null || view.sniperWallets != null) {
    known += 1;
    reasons.push(text("snipers", {
      pct: view.sniperHoldRate == null ? "n/a" : round(view.sniperHoldRate * 100, 2),
      n: view.sniperWallets ?? "n/a",
    }));
    if (view.sniperHoldRate != null) {
      if (view.sniperHoldRate > 0.15) sniper -= 32;
      else if (view.sniperHoldRate > 0.05) sniper -= 12;
      else sniper += 8;
    } else if (view.sniperWallets != null) {
      if (view.sniperWallets > 20) sniper -= 24;
      else if (view.sniperWallets > 8) sniper -= 10;
      else sniper += 4;
    }
  }
  if (view.bundlerRate != null) {
    known += 1;
    reasons.push(text("bundlers", { pct: round(view.bundlerRate * 100, 2) }));
    if (view.bundlerRate > 0.3) sniper -= 28;
    else if (view.bundlerRate > 0.15) sniper -= 12;
  }
  if (view.ratRate != null) {
    known += 1;
    reasons.push(text("rats", { pct: round(view.ratRate * 100, 2) }));
    if (view.ratRate > 0.2) sniper -= 22;
    else if (view.ratRate > 0.1) sniper -= 8;
  }
  if (view.freshWalletRate != null) {
    known += 1;
    reasons.push(text("fresh_wallets", { pct: round(view.freshWalletRate * 100, 2) }));
    if (view.freshWalletRate > 0.5) whale -= 12;
  }
  if (view.insiderCount != null && view.insiderCount > 0) {
    known += 1;
    reasons.push(text("insiders", { n: view.insiderCount }));
    if (view.insiderCount >= 15) whale -= 16;
    else if (view.insiderCount >= 5) whale -= 8;
  }
  if (known === 0) reasons.push(text("onchain_sparse"));
  const confidence = known === 0 ? 0 : clamp(0.2 + known * 0.08, 0, 0.86);
  const score = whale + dev + sniper;
  const whalesKnown = view.top10 != null || view.whaleWallets != null || view.smartWallets != null;
  const devKnown = view.creatorHoldRate != null || view.creatorStatus != null;
  const snipersKnown = view.sniperHoldRate != null || view.sniperWallets != null || view.bundlerRate != null;
  return verdict({
    id: "onchain",
    available: known > 0,
    score,
    confidence,
    reasons,
    chips: [
      chip("whales", whale, confidence, whalesKnown),
      chip("dev", dev, confidence, devKnown),
      chip("snipers", sniper, confidence, snipersKnown),
    ],
    veto: false,
    blocksBuy: false,
    metrics: {
      top10: view.top10,
      smartWallets: view.smartWallets,
      sniperHoldRate: view.sniperHoldRate,
      bundlerRate: view.bundlerRate,
      known,
    },
  });
}

export function securityAnalyst(snapshot: MarketSnapshot, minTokenAgeSec: number): AnalystVerdict {
  const security = snapshot.security;
  const measured = snapshot.coverage?.security === true || security.honeypot != null || security.renouncedMint != null || security.renouncedFreeze != null || security.rugRatio != null || security.riskIndex != null;
  if (!measured) {
    return verdict({
      id: "security",
      available: false,
      score: 0,
      confidence: 0,
      reasons: [text("security_unavailable")],
      chips: [chip("security", 0, 0, false)],
      veto: false,
      blocksBuy: true,
      metrics: { honeypot: null, renouncedMint: null, renouncedFreeze: null, top10: null, ageSec: snapshot.ageSec },
    });
  }
  const reasons = [];
  let score = 35;
  let veto = false;
  let blocksBuy = false;
  let known = 0;

  const authoritiesKnown = security.renouncedMint != null && security.renouncedFreeze != null;
  if (security.honeypot === true) {
    veto = true;
    score -= 120;
    reasons.push(text("honeypot_yes"));
    known += 1;
  } else if (security.honeypot === false) {
    reasons.push(text("honeypot_no"));
    known += 1;
  } else if (!authoritiesKnown) {
    blocksBuy = true;
    score -= 25;
    reasons.push(text("honeypot_unknown"));
  } else {
    score -= 8;
    reasons.push(text("honeypot_unknown"));
  }

  if (security.renouncedMint === false) {
    veto = true;
    score -= 80;
    reasons.push(text("mint_open"));
    known += 1;
  } else if (security.renouncedMint === true) {
    reasons.push(text("mint_renounced"));
    known += 1;
  } else if (security.renouncedFreeze == null) {
    blocksBuy = true;
    score -= 20;
    reasons.push(text("mint_unknown"));
  } else {
    score -= 6;
    reasons.push(text("mint_unknown"));
  }

  if (security.renouncedFreeze === false) {
    veto = true;
    score -= 80;
    reasons.push(text("freeze_open"));
    known += 1;
  } else if (security.renouncedFreeze === true) {
    reasons.push(text("freeze_renounced"));
    known += 1;
  } else if (security.renouncedMint == null) {
    blocksBuy = true;
    score -= 20;
    reasons.push(text("freeze_unknown"));
  } else {
    score -= 6;
    reasons.push(text("freeze_unknown"));
  }

  const buyTax = security.buyTax;
  const sellTax = security.sellTax;
  if (buyTax != null || sellTax != null) {
    known += 1;
    reasons.push(text("tax", {
      buy: buyTax == null ? "n/a" : round(buyTax * 100, 2),
      sell: sellTax == null ? "n/a" : round(sellTax * 100, 2),
    }));
    const worst = Math.max(buyTax ?? 0, sellTax ?? 0);
    if (worst > 0.1) {
      veto = true;
      score -= 70;
    } else if (worst > 0.03) score -= 25;
  } else {
    score -= 6;
  }

  if (security.rugRatio != null) {
    known += 1;
    reasons.push(text("rug", { pct: round(security.rugRatio * 100, 1) }));
    if (security.rugRatio >= 0.5) {
      veto = true;
      score -= 80;
    } else if (security.rugRatio >= 0.25) score -= 30;
  }

  const top10 = security.top10 ?? snapshot.onchain.top10;
  if (top10 != null) {
    known += 1;
    if (top10 >= 0.8) {
      veto = true;
      score -= 70;
      reasons.push(text("top10_extreme", { pct: round(top10 * 100, 1) }));
    } else if (top10 >= 0.5) score -= 28;
  }

  const burned = security.burnStatus === "burn" || security.lpBlackhole === true;
  const locked = security.lpLocked === true && (security.lpLockPercent ?? 0) >= 0.5;
  if (burned) {
    known += 1;
    reasons.push(text("lp_burned"));
  } else if (locked) {
    known += 1;
    reasons.push(text("lp_locked", { pct: round((security.lpLockPercent ?? 0) * 100, 1) }));
  } else if (security.burnStatus === "none" || security.lpLocked === false) {
    known += 1;
    score -= 30;
    reasons.push(text("lp_unlocked"));
    blocksBuy = true;
  } else {
    score -= 8;
    reasons.push(text("lp_unknown"));
  }

  if (security.riskIndex != null) {
    known += 1;
    if (security.riskIndex >= 0.85) {
      blocksBuy = true;
      score -= 40;
    } else if (security.riskIndex >= 0.5) score -= 16;
  }

  if (security.washTrading === true) {
    score -= 25;
    reasons.push(text("wash_trading"));
  }

  if (snapshot.ageSec == null) {
    score -= 10;
    reasons.push(text("token_age_unknown"));
  } else if (snapshot.ageSec < 60) {
    veto = true;
    score -= 60;
    reasons.push(text("token_too_new", { sec: Math.round(snapshot.ageSec) }));
  } else if (snapshot.ageSec < minTokenAgeSec) {
    blocksBuy = true;
    score -= 35;
    reasons.push(text("token_young", { min: round(snapshot.ageSec / 60, 1) }));
  }

  if (!veto && !blocksBuy) reasons.push(text("security_ok"));
  const confidence = known === 0 ? 0.15 : clamp(0.35 + known * 0.08, 0, 0.92);
  return verdict({
    id: "security",
    score: veto ? -100 : score,
    confidence,
    reasons,
    chips: [chip("security", veto ? -100 : score, confidence)],
    veto,
    blocksBuy: veto || blocksBuy,
    metrics: {
      honeypot: security.honeypot,
      renouncedMint: security.renouncedMint,
      renouncedFreeze: security.renouncedFreeze,
      top10,
      ageSec: snapshot.ageSec,
    },
  });
}

export function socialAnalyst(snapshot: MarketSnapshot): AnalystVerdict {
  const social = snapshot.social;
  if (!social.available) {
    return verdict({
      id: "social",
      available: false,
      score: 0,
      confidence: 0,
      reasons: [text("social_missing")],
      chips: [chip("socials", 0, 0, false)],
      veto: false,
      blocksBuy: false,
      metrics: { links: null },
    });
  }
  const links = [social.twitter, social.website, social.telegram].filter((value) => value && value.trim() !== "").length;
  let score = links === 0 ? -12 : links === 1 ? 14 : links === 2 ? 28 : 36;
  const reasons = [links === 0 ? text("social_none") : text("social_links", { n: links })];
  if (social.visitingCount != null) {
    reasons.push(text("social_heat", { n: social.visitingCount }));
    if (social.visitingCount >= 500) score += 16;
    else if (social.visitingCount >= 50) score += 8;
  }
  if (social.dexPaid) score += 6;
  if (social.twitterRenames != null && social.twitterRenames >= 3) {
    score -= 10;
    reasons.push(text("social_renames", { n: social.twitterRenames }));
  }
  return verdict({
    id: "social",
    score,
    confidence: 0.55,
    reasons,
    chips: [chip("socials", score, 0.55)],
    veto: false,
    blocksBuy: false,
    metrics: { links, visitingCount: social.visitingCount },
  });
}

export function runDeterministicAnalysts(snapshot: MarketSnapshot, minTokenAgeSec: number): AnalystVerdict[] {
  return [
    quantAnalyst(snapshot),
    technicalAnalyst(snapshot),
    onchainAnalyst(snapshot),
    securityAnalyst(snapshot, minTokenAgeSec),
    socialAnalyst(snapshot),
  ];
}
