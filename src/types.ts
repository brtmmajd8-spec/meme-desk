export type Mode = "paper" | "approve" | "live";
export type Action = "BUY" | "SELL" | "HOLD" | "SKIP" | "BLOCK" | "STOP";
export type AnalystId = "quant" | "technical" | "onchain" | "security" | "social" | "llm";
export type ChipId = "whales" | "momentum" | "volume" | "dev" | "snipers" | "socials" | "security" | "trend";
export type DataKind = "free" | "gmgn" | "replay";
export type Plan = "free" | "plus" | "pro";

export interface Reason {
  code: string;
  params: Record<string, string | number>;
  en: string;
  ar: string;
}

export interface SignalChip {
  id: ChipId;
  score: number;
  confidence: number;
  /** False when this signal cannot be computed. A zero score is then not a real neutral reading. */
  available: boolean;
}

export interface AnalystVerdict {
  id: AnalystId;
  /** False drops this analyst and redistributes its weight across the ones that ran. */
  available: boolean;
  score: number;
  confidence: number;
  reasons: Reason[];
  chips: SignalChip[];
  veto: boolean;
  blocksBuy: boolean;
  metrics: Record<string, number | string | boolean | null>;
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  usdVolume: number | null;
  tokenVolume: number | null;
}

export interface SecurityView {
  honeypot: boolean | null;
  renouncedMint: boolean | null;
  renouncedFreeze: boolean | null;
  buyTax: number | null;
  sellTax: number | null;
  top10: number | null;
  rugRatio: number | null;
  burnStatus: string | null;
  lpLocked: boolean | null;
  lpLockPercent: number | null;
  lpBlackhole: boolean | null;
  washTrading: boolean | null;
  /** 0–1 risk index when a provider publishes one. Higher means riskier. Not a rug ratio. */
  riskIndex: number | null;
}

export interface OnchainView {
  top10: number | null;
  creatorHoldRate: number | null;
  devTeamHoldRate: number | null;
  creatorStatus: string | null;
  smartWallets: number | null;
  whaleWallets: number | null;
  sniperWallets: number | null;
  sniperHoldRate: number | null;
  bundlerRate: number | null;
  ratRate: number | null;
  freshWalletRate: number | null;
  holderCount: number | null;
  insiderCount: number | null;
}

export interface SocialView {
  available: boolean;
  twitter: string | null;
  website: string | null;
  telegram: string | null;
  verifyStatus: number | null;
  visitingCount: number | null;
  twitterRenames: number | null;
  dexPaid: boolean | null;
}

export interface Coverage {
  market: boolean;
  candles: boolean;
  security: boolean;
  holders: boolean;
  social: boolean;
}

export interface MarketSnapshot {
  tokenAddress: string;
  symbol: string;
  name: string;
  decimals: number | null;
  priceUsd: number | null;
  solPriceUsd: number | null;
  liquidityUsd: number | null;
  ageSec: number | null;
  /** Fraction, e.g. 0.12 = +12% over 1h. Null when the provider did not send it. */
  priceChange1h: number | null;
  volume1hUsd: number | null;
  volume24hUsd: number | null;
  candles: Candle[];
  source: DataKind | "fixture";
  fetchedAt: number;
  coverage: Coverage;
  security: SecurityView;
  onchain: OnchainView;
  social: SocialView;
  sells5m: number | null;
  notes: Reason[];
}

export interface Weights {
  quant: number;
  technical: number;
  onchain: number;
  security: number;
  social: number;
  llm: number;
}

export interface RiskLimits {
  maxPerTradeUsdt: number;
  maxOpenPositions: number;
  dailyLossLimitUsdt: number;
  stopLossPct: number;
  takeProfitPct: number;
  maxSlippagePct: number;
  cooldownSec: number;
  minTokenAgeSec: number;
  buyThreshold: number;
  sellThreshold: number;
  minConvergence: number;
  trailStop: boolean;
  trailArmPct: number;
  trailPct: number;
  maxHoldSec: number;
}

export interface Position {
  id: string;
  mode: Mode;
  token: string;
  symbol: string;
  qty: number | null;
  decimals: number | null;
  entryPriceUsd: number | null;
  usdtSpent: number | null;
  openedAt: number;
  stopLossPct: number;
  takeProfitPct: number;
  status: "open" | "closed" | "pending";
  lastPriceUsd: number | null;
  closedAt: number | null;
  exitPriceUsd: number | null;
  realizedPnlUsdt: number | null;
  orderId: string | null;
  txHash: string | null;
  peakPriceUsd: number | null;
  trailPct: number | null;
  trailArmPct: number | null;
  maxHoldSec: number | null;
}

export interface PaperAccount {
  balanceUsdt: number;
  dayKey: string;
  dayPnlUsdt: number;
}

export interface QuoteResult {
  outputAmount: string | null;
  minOutputAmount: string | null;
  outputDecimals: number | null;
  priceUsd: number | null;
  raw: unknown;
}

export interface SwapResult {
  orderId: string | null;
  hash: string | null;
  status: string | null;
  outputAmount: string | null;
  outputDecimals: number | null;
  inputAmount: string | null;
  inputDecimals: number | null;
  priceUsd: number | null;
  raw: unknown;
}
