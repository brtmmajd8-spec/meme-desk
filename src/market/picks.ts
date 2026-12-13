/** Verified 2026-12-13 against Jupiter token search and DexScreener 24h volume, not copied from memory. */
export const MEME_PICKS = [
  { symbol: "BONK", name: "Bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "WIF", name: "dogwifhat", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { symbol: "POPCAT", name: "Popcat", mint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr" },
] as const;

export const DISCOVERY_MIN_LIQUIDITY_USD = 8_000;
export const DISCOVERY_MIN_VOLUME_24H_USD = 5_000;
export const DISCOVERY_MIN_VOLUME_1H_USD = 800;
export const DISCOVERY_MIN_AGE_SEC = 10 * 60;

export interface DiscoveryCandidate {
  address: string;
  symbol: string | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  volume1hUsd: number | null;
  txns1h: number | null;
  ageSec: number | null;
}

export function passesDiscoveryFilter(candidate: DiscoveryCandidate, now = Date.now()): boolean {
  void now;
  if ((candidate.liquidityUsd ?? 0) < DISCOVERY_MIN_LIQUIDITY_USD) return false;
  const volume24 = candidate.volume24hUsd ?? 0;
  const volume1h = candidate.volume1hUsd ?? 0;
  if (volume24 < DISCOVERY_MIN_VOLUME_24H_USD && volume1h < DISCOVERY_MIN_VOLUME_1H_USD) return false;
  if (candidate.txns1h != null && candidate.txns1h < 10) return false;
  if (candidate.ageSec != null && candidate.ageSec < DISCOVERY_MIN_AGE_SEC) return false;
  return true;
}
