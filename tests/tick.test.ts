import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildReplaySnapshot, REPLAY_MINT } from "../src/engine/replay.js";
import type { MarketSource } from "../src/market/source.js";
import { Store } from "../src/store/db.js";
import { runTick } from "../src/tick.js";

function source(): MarketSource {
  const snapshot = buildReplaySnapshot(0, 1_700_000_000_000);
  return {
    kind: "replay",
    getSnapshot: () => Promise.resolve(snapshot),
    getPrice: () => Promise.resolve({ priceUsd: snapshot.priceUsd, symbol: snapshot.symbol, solPriceUsd: snapshot.solPriceUsd }),
    discover: () => Promise.resolve([{ address: REPLAY_MINT, symbol: snapshot.symbol }]),
  };
}

describe("headless tick", () => {
  it("persists the USDT book across runs and writes the site JSON", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meme-desk-"));
    const dbFile = path.join(dir, "desk.sqlite");
    const siteDir = path.join(dir, "site");
    const env = {
      DATA_SOURCE: "replay",
      TRADING_MODE: "live",
      ALLOW_LIVE_TRADING: "true",
      SOLANA_PRIVATE_KEY: "super-secret-key",
    };
    const first = await runTick({
      env,
      durationMs: 250,
      markEveryMs: 40,
      dbFile,
      siteDir,
      source: source(),
      log: () => undefined,
    });
    expect(first.mode).toBe("paper");
    expect(first.quote).toBe("USDT");
    expect(first.cycles).toBeGreaterThan(1);
    expect(first.balanceUsdt).toBeLessThan(115);
    expect(first.openPositions).toBeGreaterThan(0);
    expect(first.scanned).toBeGreaterThan(0);
    const summary = JSON.parse(fs.readFileSync(path.join(siteDir, "summary.json"), "utf8")) as {
      mode: string;
      quote: string;
      balanceUsdt: number;
      nextTickAt: number;
      generatedAt: number;
    };
    expect(summary.mode).toBe("paper");
    expect(summary.quote).toBe("USDT");
    expect(summary.balanceUsdt).toBeCloseTo(first.balanceUsdt, 6);
    expect(summary.nextTickAt - summary.generatedAt).toBe(5 * 60 * 1000);
    for (const name of ["snapshot.json", "positions.json", "history.json", "equity.json", "council.json", "feed.json", "logs.json"]) {
      expect(fs.existsSync(path.join(siteDir, name))).toBe(true);
    }
    const snapshot = JSON.parse(fs.readFileSync(path.join(siteDir, "snapshot.json"), "utf8")) as {
      paperOnly: boolean;
      verdicts: unknown[];
      feed: unknown[];
      quote: string;
    };
    expect(snapshot.paperOnly).toBe(true);
    expect(snapshot.quote).toBe("USDT");
    expect(snapshot.verdicts.length).toBeGreaterThan(0);
    expect(snapshot.feed.length).toBeGreaterThan(0);
    expect(JSON.stringify(snapshot)).not.toContain("super-secret-key");

    const second = await runTick({
      env,
      durationMs: 80,
      markEveryMs: 20,
      dbFile,
      siteDir,
      source: source(),
      log: () => undefined,
    });
    expect(second.balanceUsdt).toBeCloseTo(first.balanceUsdt, 6);
    expect(second.openPositions).toBe(first.openPositions);
    const reopened = new Store(dbFile);
    expect(reopened.ensurePaper(115, Date.now()).balanceUsdt).toBeCloseTo(first.balanceUsdt, 6);
    expect(reopened.openPositions("paper")).toHaveLength(first.openPositions);
    reopened.close();
  });
});
