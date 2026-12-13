import { GmgnClient } from "../gmgn/client.js";
import { collectCandidateTokens, snapshotFromGmgn } from "../gmgn/normalize.js";
import type { MarketSnapshot } from "../types.js";
import { asRecord, num, SOL_MINT } from "../util.js";
import type { DiscoveredToken, MarketSource, QuoteMark } from "./source.js";

/** Optional richer source. Constructed only when GMGN_API_KEY is set and DATA_SOURCE=gmgn. */
export class GmgnSource implements MarketSource {
  readonly kind = "gmgn" as const;

  constructor(private readonly client: GmgnClient) {}

  async getSnapshot(address: string): Promise<MarketSnapshot> {
    const now = Date.now();
    const info = await this.client.getTokenInfo("sol", address);
    const security = await this.client.getTokenSecurity("sol", address);
    const kline = await this.client.getKline("sol", address, "1m", now - 2 * 60 * 60 * 1000, now);
    const solPriceUsd = await this.client.getSolPriceUsd(now);
    return snapshotFromGmgn({ address, info, security, kline, solPriceUsd, now, source: "gmgn" });
  }

  async getPrice(address: string): Promise<QuoteMark> {
    const info = asRecord(await this.client.getTokenInfo("sol", address));
    const price = asRecord(info?.price);
    const solPriceUsd = address === SOL_MINT ? num(price?.price) : await this.client.getSolPriceUsd();
    return {
      priceUsd: num(price?.price),
      symbol: typeof info?.symbol === "string" ? info.symbol : null,
      solPriceUsd,
    };
  }

  async discover(): Promise<DiscoveredToken[]> {
    const data = await this.client.getTrenches("sol", 15);
    return collectCandidateTokens(data, 8).map((row) => ({ address: row.address, symbol: row.symbol }));
  }
}
