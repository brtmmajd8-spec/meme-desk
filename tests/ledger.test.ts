import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { Desk } from "../src/engine/desk.js";
import { buildReplaySnapshot } from "../src/engine/replay.js";
import { JupiterClient, type JupiterFetch } from "../src/jupiter/client.js";
import { LeakyBucket } from "../src/gmgn/limiter.js";
import { parseMintAccount, top10Share } from "../src/market/chain.js";
import { securityAnalyst } from "../src/analysts/team.js";
import type { MarketSource } from "../src/market/source.js";
import { buildApp } from "../src/server/app.js";
import { Store } from "../src/store/db.js";
import type { MarketSnapshot } from "../src/types.js";

const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

function sourceFor(snapshot: MarketSnapshot): MarketSource {
  return {
    kind: "replay",
    getSnapshot: () => Promise.resolve(snapshot),
    getPrice: () => Promise.resolve({ priceUsd: snapshot.priceUsd, symbol: snapshot.symbol, solPriceUsd: snapshot.solPriceUsd }),
    discover: () => Promise.resolve([]),
  };
}

function slowQuote(): JupiterClient {
  const fetchImpl: JupiterFetch = async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
    return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ outAmount: "1000000", inAmount: "100000000", transaction: null, requestId: "q" }) };
  };
  return new JupiterClient({
    fetchImpl,
    orderBucket: new LeakyBucket({ rate: 100, capacity: 10, now: () => 0, sleep: async () => undefined }),
  });
}

describe("paper ledger", () => {
  it("serializes overlapping buys so cash matches the ledger", async () => {
    const config = loadConfig({ TRADING_MODE: "paper" });
    config.limits.maxOpenPositions = 5;
    config.limits.cooldownSec = 0;
    const snapshot = buildReplaySnapshot(0, 1_700_000_000_000);
    snapshot.tokenAddress = MINT;
    const store = new Store(":memory:");
    const desk = new Desk(store, sourceFor(snapshot), config, null, () => 1_700_000_000_000, slowQuote());
    const [first, second] = await Promise.all([
      desk.openPaper(MINT, 0.1),
      desk.openPaper(MINT, 0.1),
    ]);
    expect(first.ok && second.ok).toBe(true);
    const state = desk.state();
    const spent = state.positions.reduce((sum, row) => sum + (row.usdtSpent ?? 0), 0);
    expect(state.paper?.balanceUsdt).toBeCloseTo(config.paperStartingUsdt - spent, 6);
    expect(state.positions).toHaveLength(2);
    store.close();
  });

  it("rebuilds cash from open cost and realized pnl", () => {
    const store = new Store(":memory:");
    const now = 1_700_000_000_000;
    store.ensurePaper(2, now);
    store.savePaper({ balanceUsdt: 2.0986, dayKey: "2023-11-14", dayPnlUsdt: 0 });
    store.upsertPosition({
      id: "open-1", mode: "paper", token: MINT, symbol: "BONK", qty: 1, decimals: 5,
      entryPriceUsd: 0.00002, usdtSpent: 0.1014, openedAt: now, stopLossPct: 25, takeProfitPct: 50,
      status: "open", lastPriceUsd: 0.00002, closedAt: null, exitPriceUsd: null, realizedPnlUsdt: null,
      orderId: null, txHash: null, peakPriceUsd: 0.00002, trailPct: 15, trailArmPct: 20, maxHoldSec: 3600,
    });
    const drift = store.reconcilePaper(2, now);
    expect(drift.after).toBeCloseTo(2 - 0.1014, 6);
    expect(Math.abs(drift.drift)).toBeGreaterThan(0);
    expect(store.ensurePaper(2, now).balanceUsdt).toBeCloseTo(drift.after, 6);
    store.close();
  });

  it("rejects a manual open past the position cap and during cooldown", async () => {
    const config = loadConfig({ TRADING_MODE: "paper" });
    config.limits.maxOpenPositions = 1;
    config.limits.cooldownSec = 120;
    const snapshot = buildReplaySnapshot(0, 1_700_000_000_000);
    snapshot.tokenAddress = MINT;
    const store = new Store(":memory:");
    const desk = new Desk(store, sourceFor(snapshot), config, null, () => 1_700_000_000_000);
    const app = await buildApp(desk);
    const first = await app.inject({ method: "POST", url: "/api/paper/open", payload: { mint: MINT, sizeUsdt: 0.05 } });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({ method: "POST", url: "/api/paper/open", payload: { mint: MINT, sizeUsdt: 0.05 } });
    expect([409, 429]).toContain(second.statusCode);
    expect(second.json().positions).toHaveLength(1);
    await app.close();
    store.close();
  });
});

describe("fallback security", () => {
  it("reads renounced authorities and top-10 share from RPC payloads", () => {
    const mint = parseMintAccount({ result: { value: { data: { parsed: { info: { decimals: 5, supply: "1000", mintAuthority: null, freezeAuthority: null } } } } } });
    expect(mint.renouncedMint).toBe(true);
    expect(mint.renouncedFreeze).toBe(true);
    expect(mint.decimals).toBe(5);
    const share = top10Share(
      [{ amount: 400n, uiAmount: 400 }, { amount: 50n, uiAmount: 50 }, { amount: 10n, uiAmount: 10 }],
      "1000",
      400,
    );
    expect(share).toBeCloseTo(0.06, 5);
  });

  it("does not block a buy when mint and freeze are known even if honeypot was not measured", () => {
    const snapshot = buildReplaySnapshot(0, 1_700_000_000_000);
    snapshot.security.honeypot = null;
    snapshot.security.buyTax = null;
    snapshot.security.sellTax = null;
    snapshot.security.renouncedMint = true;
    snapshot.security.renouncedFreeze = true;
    snapshot.coverage.security = true;
    const verdict = securityAnalyst(snapshot, 300);
    expect(verdict.blocksBuy).toBe(false);
    expect(verdict.veto).toBe(false);
  });
});
