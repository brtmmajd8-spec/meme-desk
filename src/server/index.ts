import "dotenv/config";

for (const key of ["SOLANA_PRIVATE_KEY", "GMGN_PRIVATE_KEY", "GMGN_PRIVATE_KEY_FILE", "GMGN_API_KEY", "JUPITER_API_KEY", "LLM_API_KEY"]) {
  delete process.env[key];
}

import { planBucket, loadConfig } from "../config.js";
import { Desk } from "../engine/desk.js";
import { ReplaySource } from "../engine/replay.js";
import { GmgnClient } from "../gmgn/client.js";
import { LeakyBucket } from "../gmgn/limiter.js";
import { JupiterClient } from "../jupiter/client.js";
import { FreeMarket } from "../market/free.js";
import { GmgnSource } from "../market/gmgn-source.js";
import type { MarketSource } from "../market/source.js";
import { buildApp } from "./app.js";
import { Store } from "../store/db.js";
import path from "node:path";

const config = loadConfig(process.env);
const dbFile = path.join(config.dataDir, "desk.sqlite");
const store = new Store(dbFile);

let gmgn: GmgnClient | null = null;
let source: MarketSource;
config.mode = "paper";
config.paperOnly = true;
config.allowLive = false;
const jupiter = config.dataSource === "replay"
  ? null
  : new JupiterClient({
      apiKey: null,
      host: config.jupiterHost,
      rpcUrl: config.solanaRpc,
      wallet: null,
    });
if (config.dataSource === "replay") source = new ReplaySource();
else if (config.dataSource === "gmgn" && config.apiKey) {
  const bucket = planBucket(config.plan);
  gmgn = new GmgnClient({
    apiKey: config.apiKey,
    privateKeyPem: config.privateKeyPem,
    host: config.gmgnHost,
    limiter: new LeakyBucket(bucket),
  });
  source = new GmgnSource(gmgn);
} else source = new FreeMarket();

const desk = new Desk(store, source, config, gmgn, Date.now, jupiter);
const app = await buildApp(desk);
await app.listen({ port: config.port, host: config.host });
console.log(`meme-desk ${config.mode} source=${source.kind} http://${config.host}:${config.port}`);

const timer = setInterval(() => {
  void desk.tick();
}, config.scanIntervalSec * 1000);
void desk.tick();

function shutdown() {
  clearInterval(timer);
  void app.close().finally(() => {
    store.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
