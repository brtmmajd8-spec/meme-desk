import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { Desk } from "./engine/desk.js";
import { ReplaySource } from "./engine/replay.js";
import { JupiterClient } from "./jupiter/client.js";
import { FreeMarket } from "./market/free.js";
import type { MarketSource } from "./market/source.js";
import { writeSiteSnapshot } from "./site/snapshot.js";
import { Store } from "./store/db.js";

const SECRET_KEYS = [
  "SOLANA_PRIVATE_KEY",
  "GMGN_PRIVATE_KEY",
  "GMGN_PRIVATE_KEY_FILE",
  "GMGN_API_KEY",
  "JUPITER_API_KEY",
  "LLM_API_KEY",
  "DASHBOARD_PASSWORD",
  "DASHBOARD_TOKEN",
];

export interface TickOptions {
  env?: NodeJS.ProcessEnv;
  durationMs?: number;
  markEveryMs?: number;
  dbFile?: string;
  siteDir?: string;
  source?: MarketSource;
  jupiter?: JupiterClient | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface TickReport {
  startedAt: number;
  finishedAt: number;
  cycles: number;
  balanceUsdt: number;
  equityUsdt: number | null;
  openPositions: number;
  symbols: string[];
  scanned: number;
  universe: number;
  passedFilters: number;
  dbFile: string;
  siteDir: string;
  mode: "paper";
  quote: "USDT";
}

function positive(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runTick(options: TickOptions = {}): Promise<TickReport> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...options.env };
  for (const key of SECRET_KEYS) delete env[key];
  env.TRADING_MODE = "paper";
  env.PAPER_ONLY = "true";
  env.ALLOW_LIVE_TRADING = "false";
  if (options.source) env.DATA_SOURCE = "replay";
  const config = loadConfig(env);
  config.mode = "paper";
  config.paperOnly = true;
  config.allowLive = false;
  config.hasSolanaKey = false;
  config.privateKeyPem = null;
  config.apiKey = null;
  config.wallet = null;
  const durationMs = options.durationMs ?? positive(env.TICK_MS, 270_000);
  const markEveryMs = options.markEveryMs ?? positive(env.MARK_EVERY_MS, 15_000);
  const dbFile = options.dbFile ?? path.join(config.dataDir, "desk.sqlite");
  const siteDir = options.siteDir ?? path.resolve("web/public/data");
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? sleepDefault;
  const log = options.log ?? ((line: string) => console.log(line));
  const source = options.source ?? (config.dataSource === "replay" ? new ReplaySource() : new FreeMarket());
  const jupiter = options.jupiter !== undefined
    ? options.jupiter
    : options.source || config.dataSource === "replay"
      ? null
      : new JupiterClient({ host: config.jupiterHost, rpcUrl: config.solanaRpc, wallet: null, apiKey: null });
  const store = new Store(dbFile);
  const desk = new Desk(store, source, config, null, now, jupiter);
  desk.resume();
  desk.setAutoTrade(true);
  const startedAt = now();
  const deadline = startedAt + durationMs;
  let cycles = 0;
  try {
    while (now() < deadline) {
      const cycleStart = now();
      await desk.tick();
      cycles += 1;
      store.pruneDecisions(500);
      const mid = desk.state();
      log(`[tick] cycle ${cycles} balance=${mid.paper?.balanceUsdt ?? "—"} USDT positions=${mid.positions.length} universe=${mid.universe} scanned=${mid.feed.length} action=${mid.decision?.action ?? "—"} ${mid.decision?.symbol ?? ""}`);
      const remain = deadline - now();
      if (remain <= 0) break;
      const pause = Math.min(Math.max(0, markEveryMs - (now() - cycleStart)), remain);
      if (pause > 0) await sleep(pause);
    }
    const finishedAt = now();
    const state = desk.state();
    writeSiteSnapshot(state, siteDir, { startedAt, finishedAt, cycles, durationMs });
    const report: TickReport = {
      startedAt,
      finishedAt,
      cycles,
      balanceUsdt: state.paper?.balanceUsdt ?? config.paperStartingUsdt,
      equityUsdt: state.paper?.equityUsdt ?? null,
      openPositions: state.positions.length,
      symbols: state.positions.map((position) => position.symbol),
      scanned: state.feed.length,
      universe: state.universe,
      passedFilters: state.passedFilters,
      dbFile,
      siteDir,
      mode: "paper",
      quote: "USDT",
    };
    log(`[tick] done cycles=${cycles} balance=${report.balanceUsdt} USDT open=${report.openPositions} scanned=${report.scanned} universe=${report.universe}`);
    return report;
  } finally {
    store.close();
  }
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (entry === import.meta.url) {
  runTick().then((report) => {
    console.log(JSON.stringify(report, null, 2));
  }).catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
