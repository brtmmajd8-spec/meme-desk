import type { MarketSnapshot } from "../types.js";

export interface QuoteMark {
  priceUsd: number | null;
  symbol: string | null;
  solPriceUsd: number | null;
}

export interface DiscoveredToken {
  address: string;
  symbol: string | null;
}

export interface MarketSource {
  readonly kind: "free" | "gmgn" | "replay";
  getSnapshot(address: string): Promise<MarketSnapshot>;
  getPrice(address: string): Promise<QuoteMark>;
  discover(): Promise<DiscoveredToken[]>;
  discoveryStats?(): { seen: number; passed: number };
}
