import fs from "node:fs";
import { DAILY_LOSS_LIMIT_USDT, MAX_PER_TRADE_USDT, PAPER_STARTING_USDT } from "./money.js";
import type { Mode, Plan, RiskLimits, Weights } from "./types.js";

export interface LlmConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string | null;
  model: string;
  asAnalyst: boolean;
}

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  dataSource: "free" | "gmgn" | "replay";
  gmgnHost: string;
  executor: "jupiter" | "gmgn";
  hasSolanaKey: boolean;
  jupiterHost: string;
  solanaRpc: string;
  apiKey: string | null;
  privateKeyPem: string | null;
  wallet: string | null;
  plan: Plan;
  /** When true, live and approve modes cannot arm and no wallet secret is loaded. */
  paperOnly: boolean;
  allowLive: boolean;
  dashboardToken: string | null;
  dashboardPassword: string | null;
  fetchHolders: boolean;
  llm: LlmConfig;
  antiMev: boolean;
  scanIntervalSec: number;
  paperStartingUsdt: number;
  mode: Mode;
  killSwitch: boolean;
  limits: RiskLimits;
  weights: Weights;
}

function str(env: NodeJS.ProcessEnv, key: string): string | null {
  const value = env[key];
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function bool(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const value = str(env, key);
  if (value == null) return fallback;
  return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

function numEnv(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const value = str(env, key);
  if (value == null) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function normalizePem(raw: string): string {
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return value.replace(/\\n/g, "\n");
}

function readPrivateKey(env: NodeJS.ProcessEnv): string | null {
  const inline = str(env, "GMGN_PRIVATE_KEY");
  if (inline) return normalizePem(inline);
  const file = str(env, "GMGN_PRIVATE_KEY_FILE");
  if (!file) return null;
  return normalizePem(fs.readFileSync(file, "utf8"));
}

export function defaultWeights(): Weights {
  return { quant: 1.1, technical: 1, onchain: 1.15, security: 1.25, social: 0.55, llm: 0 };
}

export function defaultLimits(env: NodeJS.ProcessEnv = {}): RiskLimits {
  return {
    maxPerTradeUsdt: numEnv(env, "MAX_PER_TRADE_USDT", MAX_PER_TRADE_USDT),
    maxOpenPositions: Math.max(1, Math.round(numEnv(env, "MAX_OPEN_POSITIONS", 3))),
    dailyLossLimitUsdt: numEnv(env, "DAILY_LOSS_LIMIT_USDT", DAILY_LOSS_LIMIT_USDT),
    stopLossPct: numEnv(env, "STOP_LOSS_PCT", 25),
    takeProfitPct: numEnv(env, "TAKE_PROFIT_PCT", 50),
    maxSlippagePct: Math.min(50, Math.max(0.1, numEnv(env, "MAX_SLIPPAGE_PCT", 15))),
    cooldownSec: Math.max(0, numEnv(env, "COOLDOWN_SEC", 120)),
    minTokenAgeSec: Math.max(0, numEnv(env, "MIN_TOKEN_AGE_SEC", 300)),
    buyThreshold: numEnv(env, "BUY_THRESHOLD", 22),
    sellThreshold: numEnv(env, "SELL_THRESHOLD", -22),
    minConvergence: Math.min(1, Math.max(0, numEnv(env, "MIN_CONVERGENCE", 0.45))),
    trailStop: bool(env, "TRAIL_STOP", true),
    trailArmPct: numEnv(env, "TRAIL_ARM_PCT", 20),
    trailPct: numEnv(env, "TRAIL_PCT", 15),
    maxHoldSec: Math.max(60, numEnv(env, "MAX_HOLD_SEC", 6 * 3600)),
  };
}

export function planOf(value: string | null): Plan {
  if (value === "plus" || value === "pro") return value;
  return "free";
}

export function planBucket(plan: Plan): { rate: number; capacity: number } {
  if (plan === "pro") return { rate: 50, capacity: 50 };
  if (plan === "plus") return { rate: 20, capacity: 20 };
  return { rate: 5, capacity: 5 };
}

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const paperOnly = bool(env, "PAPER_ONLY", true);
  const apiKey = paperOnly ? null : str(env, "GMGN_API_KEY");
  const executor = str(env, "EXECUTOR") === "gmgn" ? "gmgn" : "jupiter";
  const hasSolanaKey = paperOnly ? false : !!str(env, "SOLANA_PRIVATE_KEY");
  const requested = (str(env, "DATA_SOURCE") ?? "free").toLowerCase();
  let dataSource: AppConfig["dataSource"] = "free";
  if (requested === "replay") dataSource = "replay";
  else if (!paperOnly && requested === "gmgn" && apiKey) dataSource = "gmgn";
  else dataSource = "free";

  const modeRaw = (str(env, "TRADING_MODE") ?? "paper").toLowerCase();
  let mode: Mode = modeRaw === "approve" || modeRaw === "live" ? modeRaw : "paper";
  const canArm = executor === "gmgn" ? !!apiKey : hasSolanaKey;
  if (paperOnly || ((mode === "live" || mode === "approve") && !canArm)) mode = "paper";
  if (mode === "live" && !bool(env, "ALLOW_LIVE_TRADING", false)) mode = "paper";

  return {
    port: Math.round(numEnv(env, "PORT", 8787)),
    host: str(env, "HOST") ?? "127.0.0.1",
    dataDir: str(env, "DATA_DIR") ?? "./data",
    dataSource,
    gmgnHost: (str(env, "GMGN_HOST") ?? "https://openapi.gmgn.ai").replace(/\/$/, ""),
    executor,
    hasSolanaKey,
    jupiterHost: (str(env, "JUPITER_HOST") ?? "https://api.jup.ag/swap/v2").replace(/\/$/, ""),
    solanaRpc: str(env, "SOLANA_RPC_URL") ?? "https://api.mainnet-beta.solana.com",
    apiKey,
    privateKeyPem: paperOnly ? null : readPrivateKey(env),
    wallet: paperOnly ? null : str(env, "WALLET_ADDRESS"),
    plan: planOf(str(env, "GMGN_PLAN")?.toLowerCase() ?? null),
    paperOnly,
    allowLive: paperOnly ? false : bool(env, "ALLOW_LIVE_TRADING", false),
    dashboardToken: str(env, "DASHBOARD_TOKEN"),
    dashboardPassword: str(env, "DASHBOARD_PASSWORD"),
    fetchHolders: bool(env, "GMGN_FETCH_HOLDERS", false),
    llm: {
      enabled: bool(env, "LLM_ENABLED", false),
      baseUrl: (str(env, "LLM_BASE_URL") ?? "https://api.openai.com/v1").replace(/\/$/, ""),
      apiKey: paperOnly ? null : str(env, "LLM_API_KEY"),
      model: str(env, "LLM_MODEL") ?? "gpt-4o-mini",
      asAnalyst: bool(env, "LLM_AS_ANALYST", false),
    },
    antiMev: bool(env, "ANTI_MEV", true),
    scanIntervalSec: Math.max(8, numEnv(env, "SCAN_INTERVAL_SEC", 12)),
    paperStartingUsdt: Math.max(0, numEnv(env, "PAPER_STARTING_USDT", PAPER_STARTING_USDT)),
    mode,
    killSwitch: false,
    limits: defaultLimits(env),
    weights: defaultWeights(),
  };
}
