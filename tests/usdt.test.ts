import { describe, expect, it } from "vitest";
import { loadConfig, defaultLimits } from "../src/config.js";
import { Desk } from "../src/engine/desk.js";
import { buildReplaySnapshot, REPLAY_MINT } from "../src/engine/replay.js";
import { LeakyBucket } from "../src/gmgn/limiter.js";
import { JupiterClient, type JupiterFetch } from "../src/jupiter/client.js";
import { DAILY_LOSS_LIMIT_USDT, MAX_PER_TRADE_USDT, MIGRATION_SOL_EQUITY, MIGRATION_SOL_USD, PAPER_STARTING_USDT, USDC_MINT, USDT_MINT } from "../src/money.js";
import type { MarketSource } from "../src/market/source.js";
import { Store } from "../src/store/db.js";

function sourceFor(snapshot = buildReplaySnapshot(0, 1_700_000_000_000)): MarketSource {
  return {
    kind: "replay",
    getSnapshot: () => Promise.resolve(snapshot),
    getPrice: () => Promise.resolve({ priceUsd: snapshot.priceUsd, symbol: snapshot.symbol, solPriceUsd: snapshot.solPriceUsd }),
    discover: () => Promise.resolve([{ address: snapshot.tokenAddress, symbol: snapshot.symbol }]),
  };
}

function client(fetchImpl: JupiterFetch): JupiterClient {
  return new JupiterClient({
    fetchImpl,
    orderBucket: new LeakyBucket({ rate: 10, capacity: 5, now: () => 0, sleep: async () => undefined }),
  });
}

describe("USDT migration", () => {
  it("rounds 1.99 SOL and the SOL caps at the migration rate", () => {
    expect(MIGRATION_SOL_USD).toBe(57.74);
    expect(Math.round(MIGRATION_SOL_EQUITY * MIGRATION_SOL_USD)).toBe(115);
    expect(Math.round(0.1 * MIGRATION_SOL_USD)).toBe(6);
    expect(Math.round(0.3 * MIGRATION_SOL_USD)).toBe(17);
    expect(PAPER_STARTING_USDT).toBe(115);
    expect(MAX_PER_TRADE_USDT).toBe(6);
    expect(DAILY_LOSS_LIMIT_USDT).toBe(17);
    const config = loadConfig({});
    expect(config.paperStartingUsdt).toBe(115);
    expect(config.limits.maxPerTradeUsdt).toBe(6);
    expect(config.limits.dailyLossLimitUsdt).toBe(17);
    expect(config.limits.stopLossPct).toBe(25);
    expect(config.limits.takeProfitPct).toBe(50);
    expect(config.limits.trailPct).toBe(15);
    expect(config.limits.trailArmPct).toBe(20);
    expect(defaultLimits().buyThreshold).toBe(22);
  });

  it("ignores a live wallet and keeps the book in USDT", () => {
    const config = loadConfig({
      TRADING_MODE: "live",
      ALLOW_LIVE_TRADING: "true",
      SOLANA_PRIVATE_KEY: "secret-key-value",
      DATA_SOURCE: "gmgn",
      GMGN_API_KEY: "gmgn-secret",
    });
    expect(config.mode).toBe("paper");
    expect(config.paperOnly).toBe(true);
    expect(config.allowLive).toBe(false);
    expect(config.hasSolanaKey).toBe(false);
    expect(config.privateKeyPem).toBeNull();
    expect(JSON.stringify(config)).not.toContain("secret-key-value");
    const store = new Store(":memory:");
    const desk = new Desk(store, sourceFor(), config, null, () => 1_700_000_000_000);
    expect(desk.setMode("live").ok).toBe(false);
    expect(desk.state().quote).toBe("USDT");
    expect(desk.state().paper?.startingUsdt).toBe(115);
    store.close();
  });
});

describe("USDT quotes", () => {
  it("falls back to a USDC route when the USDT quote is empty", async () => {
    const calls: string[] = [];
    const fetchImpl: JupiterFetch = async (url) => {
      calls.push(url);
      const usdt = url.includes(`inputMint=${USDT_MINT}`);
      const body = usdt
        ? { outAmount: null, requestId: "no-usdt" }
        : { outAmount: "5000000", inAmount: "1000000", requestId: "usdc" };
      return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
    };
    const config = loadConfig({ DATA_SOURCE: "replay" });
    const store = new Store(":memory:");
    const desk = new Desk(store, sourceFor(), config, null, () => 1_700_000_000_000, client(fetchImpl));
    await desk.scan(REPLAY_MINT);
    const state = desk.state();
    expect(state.positions[0]?.qty).toBe(5);
    expect(state.logs.some((row) => row.en.includes("jupiter-usdc"))).toBe(true);
    expect(calls.some((url) => url.includes(USDT_MINT))).toBe(true);
    expect(calls.some((url) => url.includes(USDC_MINT))).toBe(true);
    expect(calls.every((url) => !url.includes("taker="))).toBe(true);
    store.close();
  });

  it("falls back to the USD price when both stablecoin quotes are empty", async () => {
    const fetchImpl: JupiterFetch = async () => ({
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({ outAmount: null, requestId: "empty" }),
    });
    const config = loadConfig({ DATA_SOURCE: "replay" });
    const store = new Store(":memory:");
    const desk = new Desk(store, sourceFor(), config, null, () => 1_700_000_000_000, client(fetchImpl));
    await desk.scan(REPLAY_MINT);
    const state = desk.state();
    expect(state.decision?.action).toBe("BUY");
    expect(state.positions).toHaveLength(1);
    expect(state.positions[0]?.usdtSpent).toBeGreaterThan(0);
    expect(state.positions[0]?.usdtSpent).toBeLessThanOrEqual(6);
    expect(state.logs.some((row) => row.en.includes("dexscreener"))).toBe(true);
    expect(state.paper?.balanceUsdt).toBeLessThan(115);
    store.close();
  });
});
