import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { rsi, sma } from "../src/analysts/indicators.js";
import { loadConfig } from "../src/config.js";
import { aggregate } from "../src/decision/aggregate.js";
import { reviewBuy } from "../src/decision/risk.js";
import { defaultLimits } from "../src/config.js";
import { Desk } from "../src/engine/desk.js";
import { buildReplaySnapshot, REPLAY_MINT } from "../src/engine/replay.js";
import { buildAuthQuery, buildMessage, sign, verifyEd25519 } from "../src/gmgn/signer.js";
import { LeakyBucket, PlanLimitError } from "../src/gmgn/limiter.js";
import { candlesFromGecko, composeFreeSnapshot, pickDexPair } from "../src/market/free.js";
import type { MarketSource } from "../src/market/source.js";
import { buildApp } from "../src/server/app.js";
import { Store } from "../src/store/db.js";
import type { AnalystVerdict, MarketSnapshot } from "../src/types.js";
import { SOL_MINT } from "../src/util.js";

function verdict(partial: Partial<AnalystVerdict> & Pick<AnalystVerdict, "id" | "score">): AnalystVerdict {
  return {
    available: true,
    confidence: 1,
    reasons: [],
    chips: [],
    veto: false,
    blocksBuy: false,
    metrics: {},
    ...partial,
  };
}

describe("indicators", () => {
  it("computes a trailing simple moving average", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toBe(4);
  });

  it("matches a hand-worked Wilder RSI", () => {
    const value = rsi([10, 11, 12, 11, 12, 13], 3);
    expect(value).toBeCloseTo(85.185, 2);
  });
});

describe("aggregation", () => {
  const limits = { buyThreshold: 30, sellThreshold: -30, minConvergence: 0.55 };

  it("redistributes weight away from unavailable analysts", () => {
    const weights = { quant: 1, technical: 1, onchain: 5, security: 1, social: 1, llm: 0 };
    const result = aggregate([
      verdict({ id: "quant", score: 80 }),
      verdict({ id: "technical", score: 40 }),
      verdict({ id: "onchain", score: -100, available: false }),
      verdict({ id: "security", score: 0, confidence: 0, available: false }),
      verdict({ id: "social", score: 0, confidence: 0, available: false }),
    ], weights, limits);
    expect(result.score).toBeCloseTo(60, 5);
    expect(result.dropped).toEqual(["onchain", "security", "social"]);
  });

  it("does not buy on a single opinionated analyst", () => {
    const weights = { quant: 1, technical: 1, onchain: 1, security: 1, social: 1, llm: 0 };
    const result = aggregate([
      verdict({ id: "security", score: 90 }),
      verdict({ id: "quant", score: 0, confidence: 0.2 }),
    ], weights, limits);
    expect(result.convergence).toBe(0);
    expect(result.rawAction).toBe("HOLD");
  });
});

describe("risk", () => {
  const limits = defaultLimits();

  it("blocks a new buy at the position cap and after the daily loss", () => {
    const capped = reviewBuy({
      limits, score: 80, balanceUsdt: 2, openPositions: 3, dayPnlUsdt: 0, cooldownUntil: null, now: 1_000, mode: "paper",
    });
    expect(capped.veto).toBe(true);
    expect(capped.code).toBe("risk_positions");
    const lost = reviewBuy({
      limits, score: 80, balanceUsdt: 115, openPositions: 0, dayPnlUsdt: -limits.dailyLossLimitUsdt, cooldownUntil: null, now: 1_000, mode: "paper",
    });
    expect(lost.code).toBe("risk_daily");
  });

  it("caps size at the per-trade maximum", () => {
    const result = reviewBuy({
      limits: { ...limits, maxPerTradeUsdt: 0.1 },
      score: 100,
      balanceUsdt: 5,
      openPositions: 0,
      dayPnlUsdt: 0,
      cooldownUntil: null,
      now: 1_000,
      mode: "paper",
    });
    expect(result.veto).toBe(false);
    expect(result.sizeUsdt).toBeLessThanOrEqual(0.1);
    expect(result.sizeUsdt).toBeGreaterThan(0);
  });
});

describe("gmgn signer and limiter", () => {
  it("signs the official message layout with Ed25519", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const message = buildMessage("/v1/trade/swap", { chain: "sol", timestamp: 10, client_id: "abc" }, "{\"a\":1}", 10);
    expect(message).toBe("/v1/trade/swap:chain=sol&client_id=abc&timestamp=10:{\"a\":1}:10");
    const signature = sign(message, privateKey);
    expect(verifyEd25519(message, signature, publicKey)).toBe(true);
    expect(buildAuthQuery().client_id).toMatch(/[0-9a-f-]{36}/);
  });

  it("refuses a swap-weight call on the free 5/5 bucket", async () => {
    const bucket = new LeakyBucket({ rate: 5, capacity: 5, now: () => 0, sleep: async () => undefined });
    await expect(bucket.acquire(10)).rejects.toBeInstanceOf(PlanLimitError);
  });
});

describe("free market composer", () => {
  it("keeps sniper and smart-money signals unavailable and reads real fields only", () => {
    const address = "6HaMimoCPDwZgpd3uq9jiwP5BzfTBPD8oM8hh1Kzpump";
    const pair = {
      baseToken: { address, symbol: "juan", name: "juan" },
      quoteToken: { address: SOL_MINT, symbol: "SOL" },
      priceUsd: "0.00001",
      priceNative: "0.0000001",
      liquidity: { usd: 5000 },
      volume: { h1: 800, h24: 4000 },
      priceChange: { h1: 18.5 },
      txns: { m5: { buys: 12, sells: 9 } },
      pairCreatedAt: Date.now() - 3 * 86400 * 1000,
      pairAddress: "POOL",
      info: { socials: [{ type: "twitter", url: "https://x.com/a" }], websites: [{ url: "https://example.com" }] },
    };
    const holders = [{ address: "CREATOR", pct: 4 }, ...Array.from({ length: 9 }, (_, index) => ({ address: `H${index}`, pct: 2 }))];
    const rug = {
      rugged: false,
      score_normalised: 20,
      creator: "CREATOR",
      detectedAt: new Date(Date.now() - 3 * 86400 * 1000).toISOString(),
      token: { mintAuthority: null, freezeAuthority: null, decimals: 6 },
      transferFee: { pct: 0 },
      topHolders: holders,
      graphInsidersDetected: 3,
      totalHolders: 200,
      price: 0.00001,
      risks: [],
      markets: [],
    };
    const candles = candlesFromGecko({ data: { attributes: { ohlcv_list: [[1_700_000_000, 1, 1.1, 0.9, 1, 10]] } } });
    const snapshot = composeFreeSnapshot({
      address,
      now: Date.now(),
      pair,
      candles,
      rug,
      solPriceUsd: null,
      notes: [],
    });
    expect(pickDexPair([pair], address)?.pairAddress).toBe("POOL");
    expect(snapshot.priceChange1h).toBeCloseTo(0.185, 5);
    expect(snapshot.solPriceUsd).toBeCloseTo(100, 5);
    expect(snapshot.security.renouncedMint).toBe(true);
    expect(snapshot.security.renouncedFreeze).toBe(true);
    expect(snapshot.security.honeypot).toBe(false);
    expect(snapshot.onchain.top10).toBeCloseTo(0.22, 5);
    expect(snapshot.onchain.sniperWallets).toBeNull();
    expect(snapshot.onchain.smartWallets).toBeNull();
    expect(snapshot.social.twitter).toContain("x.com");
    expect(candles[0]?.usdVolume).toBe(10);
  });
});

describe("paper desk", () => {
  it("starts without a GMGN key and paper-buys the replay tape", async () => {
    const config = loadConfig({ TRADING_MODE: "paper", DATA_SOURCE: "replay", PAPER_STARTING_USDT: "2" });
    expect(config.mode).toBe("paper");
    expect(config.dataSource).toBe("replay");
    expect(config.apiKey).toBeNull();
    const store = new Store(":memory:");
    const source = new ReplaySourceFixed(buildReplaySnapshot(0, 1_700_000_000_000));
    const desk = new Desk(store, source, config, null, () => 1_700_000_000_000);
    await desk.scan(REPLAY_MINT);
    const state = desk.state();
    expect(state.decision?.action).toBe("BUY");
    expect(state.paper?.balanceUsdt).toBeLessThan(2);
    expect(state.positions.every((position) => position.status !== "live")).toBe(true);
    store.close();
  });

  it("blocks a honeypot instead of inventing a buy", async () => {
    const config = loadConfig({ PAPER_STARTING_USDT: "2" });
    const snapshot = buildReplaySnapshot(0, 1_700_000_000_000);
    snapshot.security.honeypot = true;
    snapshot.security.renouncedMint = false;
    const store = new Store(":memory:");
    const desk = new Desk(store, new ReplaySourceFixed(snapshot), config, null, () => 1_700_000_000_000);
    await desk.scan(snapshot.tokenAddress);
    expect(desk.state().decision?.action).toBe("BLOCK");
    expect(desk.state().paper?.balanceUsdt).toBe(2);
    store.close();
  });

  it("serves health and a scan over HTTP", async () => {
    const config = loadConfig({ PAPER_STARTING_USDT: "2" });
    const store = new Store(":memory:");
    const desk = new Desk(store, new ReplaySourceFixed(buildReplaySnapshot(0, 1_700_000_000_000)), config, null, () => 1_700_000_000_000);
    const app = await buildApp(desk);
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json().mode).toBe("paper");
    const scan = await app.inject({ method: "POST", url: "/api/scan", payload: { address: REPLAY_MINT } });
    expect(scan.statusCode).toBe(200);
    expect(scan.json().dataSource).toBe("replay");
    expect(scan.json().decision.action).toBeTruthy();
    await app.close();
    store.close();
  });
});

class ReplaySourceFixed implements MarketSource {
  readonly kind = "replay" as const;
  constructor(private readonly snapshot: MarketSnapshot) {}
  getSnapshot(): Promise<MarketSnapshot> { return Promise.resolve(this.snapshot); }
  getPrice() { return Promise.resolve({ priceUsd: this.snapshot.priceUsd, symbol: this.snapshot.symbol, solPriceUsd: this.snapshot.solPriceUsd }); }
  discover() { return Promise.resolve([]); }
}
