import fs from "node:fs";
import path from "node:path";
import type { PublicState } from "../engine/desk.js";

export interface TickMeta {
  startedAt: number;
  finishedAt: number;
  cycles: number;
  durationMs: number;
}

const TICK_EVERY_MS = 5 * 60 * 1000;

export function writeSiteSnapshot(state: PublicState, outDir: string, meta: TickMeta): void {
  fs.mkdirSync(outDir, { recursive: true });
  const nextTickAt = meta.finishedAt + TICK_EVERY_MS;
  const snapshot = {
    ...state,
    generatedAt: meta.finishedAt,
    nextTickAt,
    tick: {
      startedAt: meta.startedAt,
      finishedAt: meta.finishedAt,
      cycles: meta.cycles,
      durationMs: meta.durationMs,
      intervalMs: TICK_EVERY_MS,
    },
    paperOnly: true,
  };
  const summary = {
    generatedAt: meta.finishedAt,
    nextTickAt,
    mode: "paper" as const,
    quote: "USDT" as const,
    balanceUsdt: state.paper?.balanceUsdt ?? null,
    equityUsdt: state.paper?.equityUsdt ?? null,
    equityComplete: state.paper?.equityComplete ?? false,
    dayPnlUsdt: state.paper?.dayPnlUsdt ?? null,
    startingUsdt: state.paper?.startingUsdt ?? null,
    openPositions: state.positions.length,
    universe: state.universe,
    scanned: state.feed.length,
    scannedPerMinute: state.scannedPerMinute,
    passedFilters: state.passedFilters,
    totalPnlUsdt: state.stats.totalPnl,
    winRate: state.stats.winRate,
    cycles: meta.cycles,
  };
  write(outDir, "snapshot.json", snapshot);
  write(outDir, "summary.json", summary);
  write(outDir, "positions.json", state.positions);
  write(outDir, "history.json", state.history);
  write(outDir, "equity.json", state.stats.curve);
  write(outDir, "council.json", {
    generatedAt: meta.finishedAt,
    decision: state.decision,
    verdicts: state.verdicts,
    chips: state.chips,
    dropped: state.dropped,
    convergence: state.convergence,
  });
  write(outDir, "feed.json", state.feed);
  write(outDir, "logs.json", state.logs);
}

function write(dir: string, name: string, value: unknown): void {
  fs.writeFileSync(path.join(dir, name), `${JSON.stringify(value)}\n`);
}
