import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { Desk } from "../src/engine/desk.js";
import { buildReplaySnapshot } from "../src/engine/replay.js";
import { passesDiscoveryFilter } from "../src/market/picks.js";
import { solanaAddressesFromDexList, solanaAddressesFromGeckoPools } from "../src/market/free.js";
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

async function appFor(mode: "paper" | "approve" | "live", snapshot = buildReplaySnapshot(0, 1_700_000_000_000)) {
  const config = loadConfig({ TRADING_MODE: "paper", DATA_SOURCE: "replay" });
  config.mode = mode;
  const store = new Store(":memory:");
  const desk = new Desk(store, sourceFor(snapshot), config, null, () => 1_700_000_000_000);
  const app = await buildApp(desk);
  return { app, store, desk };
}

describe("manual paper open", () => {
  it("rejects the route outside paper mode", async () => {
    for (const mode of ["live", "approve"] as const) {
      const { app, store } = await appFor(mode);
      const response = await app.inject({ method: "POST", url: "/api/paper/open", payload: { mint: MINT, sizeUsdt: 0.1 } });
      expect(response.statusCode).toBe(403);
      expect(response.json().ar).toContain("الورقي");
      expect(response.json().positions).toEqual([]);
      await app.close();
      store.close();
    }
  });

  it("opens a capped paper position even when the desk would block it", async () => {
    const snapshot = buildReplaySnapshot(0, 1_700_000_000_000);
    snapshot.tokenAddress = MINT;
    snapshot.security.honeypot = true;
    snapshot.security.renouncedMint = false;
    const { app, store } = await appFor("paper", snapshot);
    const response = await app.inject({ method: "POST", url: "/api/paper/open", payload: { mint: MINT, sizeUsdt: 100 } });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.decision.action).toBe("BLOCK");
    expect(body.warning.ar).toContain("BLOCK");
    expect(body.positions).toHaveLength(1);
    expect(body.positions[0].usdtSpent).toBeLessThanOrEqual(body.limits.maxPerTradeUsdt);
    expect(body.positions[0].usdtSpent).toBeGreaterThan(0);
    expect(body.positions[0].mode).toBe("paper");
    expect(body.paper.balanceUsdt).toBeLessThan(body.paper.startingUsdt);
    const closed = await app.inject({ method: "POST", url: "/api/paper/close", payload: { id: body.positions[0].id } });
    expect(closed.statusCode).toBe(200);
    expect(closed.json().positions.find((row: { id: string }) => row.id === body.positions[0].id)).toBeUndefined();
    await app.close();
    store.close();
  });
});

describe("discovery prefilter", () => {
  const base = { address: "x", symbol: "A", liquidityUsd: 20_000, volume24hUsd: 12_000, volume1hUsd: 1_000, txns1h: 40, ageSec: 86_400 };
  it("drops thin, quiet, and brand-new pools", () => {
    expect(passesDiscoveryFilter(base)).toBe(true);
    expect(passesDiscoveryFilter({ ...base, liquidityUsd: 1000 })).toBe(false);
    expect(passesDiscoveryFilter({ ...base, volume24hUsd: 100, volume1hUsd: 10 })).toBe(false);
    expect(passesDiscoveryFilter({ ...base, ageSec: 30 })).toBe(false);
    expect(passesDiscoveryFilter({ ...base, txns1h: 2 })).toBe(false);
    expect(passesDiscoveryFilter({ ...base, txns1h: null })).toBe(true);
  });

  it("reads solana addresses from dex lists, search pairs, and gecko pools", () => {
    expect(solanaAddressesFromDexList([{ chainId: "solana", tokenAddress: MINT }, { chainId: "bsc", tokenAddress: "0xabc" }])).toEqual([MINT]);
    expect(solanaAddressesFromDexList({ pairs: [{ chainId: "solana", pairAddress: "pair", baseToken: { address: MINT } }, { chainId: "ethereum", baseToken: { address: "0xabc" } }] })).toEqual([MINT]);
    expect(solanaAddressesFromGeckoPools({ data: [{ relationships: { base_token: { data: { id: `solana_${MINT}` } } } }] })).toEqual([MINT]);
  });
});
