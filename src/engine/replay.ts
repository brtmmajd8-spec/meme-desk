import type { Candle, MarketSnapshot } from "../types.js";

export const REPLAY_MINT = "Replay111111111111111111111111111111111111";

/** Synthetic tape. Index 0 is the first decision. Earlier indexes are the uptrend; later indexes crash. */
export function replayPrice(index: number): number {
  if (index <= 0) return 0.002 * Math.pow(1.004, index);
  return 0.002 * Math.pow(0.8, index);
}

export function buildReplaySnapshot(frame: number, now: number): MarketSnapshot {
  const candles: Candle[] = [];
  const start = frame - 47;
  for (let index = start; index <= frame; index += 1) {
    const close = replayPrice(index);
    const prev = replayPrice(index - 1);
    const open = prev;
    const high = Math.max(open, close) * 1.004;
    const low = Math.min(open, close) * 0.996;
    candles.push({
      time: Math.floor(now / 1000) - (frame - index) * 60,
      open,
      high,
      low,
      close,
      usdVolume: 18000 + (index + 40) * 400,
      tokenVolume: null,
    });
  }
  const price = replayPrice(frame);
  return {
    tokenAddress: REPLAY_MINT,
    symbol: "REPLAY",
    name: "Replay fixture",
    decimals: 6,
    priceUsd: price,
    solPriceUsd: 150,
    liquidityUsd: 180_000,
    ageSec: 3 * 24 * 3600,
    priceChange1h: 0.08,
    volume1hUsd: 40_000,
    volume24hUsd: 220_000,
    candles,
    coverage: { market: true, candles: true, security: true, holders: true, social: true },
    source: "replay",
    fetchedAt: now,
    sells5m: 40,
    security: {
      honeypot: false,
      renouncedMint: true,
      renouncedFreeze: true,
      buyTax: 0,
      sellTax: 0,
      top10: 0.18,
      rugRatio: 0.02,
      burnStatus: "burn",
      lpLocked: true,
      lpLockPercent: 0.95,
      lpBlackhole: true,
      washTrading: false,
      riskIndex: 0.1,
    },
    onchain: {
      top10: 0.18,
      creatorHoldRate: 0.01,
      devTeamHoldRate: 0.01,
      creatorStatus: "creator_close",
      smartWallets: 8,
      whaleWallets: 3,
      sniperWallets: 2,
      sniperHoldRate: 0.03,
      bundlerRate: 0.04,
      ratRate: 0.02,
      freshWalletRate: 0.12,
      holderCount: 2400,
      insiderCount: 1,
    },
    social: {
      available: true,
      twitter: "example",
      website: "https://example.com",
      telegram: "https://t.me/example",
      verifyStatus: 1,
      visitingCount: 220,
      twitterRenames: 0,
      dexPaid: false,
    },
    notes: [],
  };
}

export class ReplaySource {
  frame = 0;
  readonly kind = "replay" as const;
  constructor(private readonly now: () => number = Date.now) {}
  setFrame(frame: number): void {
    this.frame = frame;
  }
  async getSnapshot(address: string): Promise<MarketSnapshot> {
    const snapshot = buildReplaySnapshot(this.frame, this.now());
    if (address && address !== REPLAY_MINT) snapshot.tokenAddress = address;
    return snapshot;
  }
  async getPrice(address: string): Promise<{ priceUsd: number | null; symbol: string | null; solPriceUsd: number | null }> {
    const snapshot = await this.getSnapshot(address);
    return { priceUsd: snapshot.priceUsd, symbol: snapshot.symbol, solPriceUsd: snapshot.solPriceUsd };
  }
  async discover(): Promise<Array<{ address: string; symbol: string | null }>> {
    return [{ address: REPLAY_MINT, symbol: "REPLAY" }];
  }
}
