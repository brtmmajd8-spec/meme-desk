import type { Candle, MarketSnapshot, OnchainView, SecurityView, SocialView } from "../types.js";
import { asRecord, num, yesNo } from "../util.js";

/** GMGN sometimes sends 0 for an unpopulated top-10 rate. A real 0% top-10 book does not exist. */
export function pickTop10(...values: unknown[]): number | null {
  const parsed = values.map((value) => num(value)).filter((value): value is number => value != null && value > 0 && value <= 1);
  return parsed.length ? parsed[0]! : null;
}

export function normalizeCandle(row: unknown): Candle | null {
  const record = asRecord(row);
  if (!record) return null;
  const open = num(record.open);
  const high = num(record.high);
  const low = num(record.low);
  const close = num(record.close);
  let time = num(record.time);
  if (open == null || high == null || low == null || close == null || time == null) return null;
  if (time > 1e12) time = Math.floor(time / 1000);
  const volume = num(record.volume);
  const amount = num(record.amount);
  let usdVolume = volume;
  let tokenVolume = amount;
  if (volume != null && amount != null && close > 0) {
    const volumeIsUsd = Math.abs(amount * close - volume);
    const amountIsUsd = Math.abs(volume * close - amount);
    if (amountIsUsd < volumeIsUsd) {
      usdVolume = amount;
      tokenVolume = volume;
    }
  }
  return { time, open, high, low, close, usdVolume, tokenVolume };
}

export function normalizeCandles(payload: unknown): Candle[] {
  const record = asRecord(payload);
  const list = record && Array.isArray(record.list) ? record.list : Array.isArray(payload) ? payload : [];
  return list
    .map((row) => normalizeCandle(row))
    .filter((candle): candle is Candle => candle != null)
    .sort((a, b) => a.time - b.time);
}

function honeypotFrom(security: Record<string, unknown>, sells5m: number | null): boolean | null {
  const explicit = yesNo(security.is_honeypot);
  if (explicit === true) return true;
  const code = num(security.honeypot);
  if (code === 1) return true;
  if (num(security.can_not_sell) === 1) return true;
  if (explicit === false || code === 0) return false;
  if (sells5m != null && sells5m > 0) return false;
  return null;
}

export function normalizeSecurity(payload: unknown, sells5m: number | null = null): SecurityView {
  const security = asRecord(payload) ?? {};
  const lock = asRecord(security.lock_summary);
  const details = lock && Array.isArray(lock.lock_detail) ? lock.lock_detail : [];
  const lpBlackhole = details.some((item) => asRecord(item)?.is_blackhole === true);
  const burnStatus = typeof security.burn_status === "string" ? security.burn_status : null;
  return {
    honeypot: honeypotFrom(security, sells5m),
    renouncedMint: typeof security.renounced_mint === "boolean" ? security.renounced_mint : yesNo(security.renounced_mint),
    renouncedFreeze: typeof security.renounced_freeze_account === "boolean"
      ? security.renounced_freeze_account
      : yesNo(security.renounced_freeze_account),
    buyTax: num(security.buy_tax),
    sellTax: num(security.sell_tax),
    top10: pickTop10(security.top_10_holder_rate),
    rugRatio: num(security.rug_ratio),
    burnStatus: burnStatus === "" ? null : burnStatus,
    lpLocked: lock ? lock.is_locked === true : null,
    lpLockPercent: lock ? num(lock.lock_percent) : null,
    lpBlackhole: lock ? lpBlackhole : null,
    washTrading: typeof security.is_wash_trading === "boolean" ? security.is_wash_trading : null,
    riskIndex: null,
  };
}

export function normalizeOnchain(info: Record<string, unknown>, security: SecurityView): OnchainView {
  const stat = asRecord(info.stat) ?? {};
  const dev = asRecord(info.dev) ?? {};
  const tags = asRecord(info.wallet_tags_stat) ?? {};
  const top10 = pickTop10(stat.top_10_holder_rate, dev.top_10_holder_rate, security.top10);
  return {
    top10,
    creatorHoldRate: num(stat.creator_hold_rate),
    devTeamHoldRate: num(stat.dev_team_hold_rate),
    creatorStatus: typeof dev.creator_token_status === "string" ? dev.creator_token_status : null,
    smartWallets: num(tags.smart_wallets),
    whaleWallets: num(tags.whale_wallets),
    sniperWallets: num(tags.sniper_wallets),
    sniperHoldRate: num(stat.top70_sniper_hold_rate),
    bundlerRate: num(stat.top_bundler_trader_percentage),
    ratRate: num(stat.top_rat_trader_percentage),
    freshWalletRate: num(stat.fresh_wallet_rate),
    holderCount: num(stat.holder_count) ?? num(info.holder_count),
    insiderCount: null,
  };
}

export function normalizeSocial(info: Record<string, unknown>): SocialView {
  const link = asRecord(info.link);
  const dev = asRecord(info.dev);
  if (!link && info.visiting_count == null) {
    return {
      available: false,
      twitter: null,
      website: null,
      telegram: null,
      verifyStatus: null,
      visitingCount: null,
      twitterRenames: null,
      dexPaid: null,
    };
  }
  const history = dev && Array.isArray(dev.twitter_name_change_history) ? dev.twitter_name_change_history : [];
  const dexPaid = dev != null && (num(dev.dexscr_ad) === 1 || num(dev.dexscr_boost_fee) === 1);
  return {
    available: true,
    twitter: typeof link?.twitter_username === "string" ? link.twitter_username : null,
    website: typeof link?.website === "string" ? link.website : null,
    telegram: typeof link?.telegram === "string" ? link.telegram : null,
    verifyStatus: link ? num(link.verify_status) : null,
    visitingCount: num(info.visiting_count),
    twitterRenames: dev ? history.length : null,
    dexPaid: dev ? dexPaid : null,
  };
}

export function snapshotFromGmgn(parts: {
  address: string;
  info: unknown;
  security: unknown;
  kline: unknown;
  solPriceUsd: number | null;
  now: number;
  source: MarketSnapshot["source"];
}): MarketSnapshot {
  const info = asRecord(parts.info) ?? {};
  const price = asRecord(info.price);
  const pool = asRecord(info.pool);
  const priceUsd = num(price?.price) ?? num(pool?.price);
  const sells5m = num(price?.sells_5m);
  const security = normalizeSecurity(parts.security, sells5m);
  const created = num(info.creation_timestamp) ?? num(info.open_timestamp);
  const ageSec = created == null ? null : Math.max(0, parts.now / 1000 - created);
  const candles = normalizeCandles(parts.kline);
  const lastClose = candles.length ? candles[candles.length - 1]!.close : null;
  const price1h = num(price?.price_1h);
  const priceChange1h = priceUsd != null && price1h != null && price1h !== 0 ? (priceUsd - price1h) / price1h : null;
  return {
    tokenAddress: typeof info.address === "string" ? info.address : parts.address,
    symbol: typeof info.symbol === "string" && info.symbol.trim() ? info.symbol : "—",
    name: typeof info.name === "string" ? info.name : "",
    decimals: num(info.decimals),
    priceUsd: priceUsd ?? lastClose,
    solPriceUsd: parts.solPriceUsd,
    liquidityUsd: num(pool?.liquidity) ?? num(info.liquidity),
    ageSec,
    priceChange1h,
    volume1hUsd: num(price?.volume_1h),
    volume24hUsd: num(price?.volume_24h),
    candles,
    coverage: {
      market: priceUsd != null || lastClose != null,
      candles: candles.length > 0,
      security: parts.security != null,
      holders: num(info.holder_count) != null || asRecord(info.stat) != null,
      social: asRecord(info.link) != null,
    },
    source: parts.source,
    fetchedAt: parts.now,
    security: { ...security, top10: pickTop10(security.top10, asRecord(info.stat)?.top_10_holder_rate) },
    onchain: normalizeOnchain(info, security),
    social: normalizeSocial(info),
    sells5m,
    notes: [],
  };
}

export function collectCandidateTokens(payload: unknown, limit = 15): Array<{ address: string; symbol: string | null }> {
  const root = asRecord(payload) ?? {};
  const buckets = ["completed", "near_completion", "new_creation", "pump", "rank"];
  const found: Array<{ address: string; symbol: string | null }> = [];
  const seen = new Set<string>();
  const push = (row: unknown) => {
    const record = asRecord(row);
    if (!record) return;
    const address = typeof record.address === "string" ? record.address : typeof record.token_address === "string" ? record.token_address : null;
    if (!address || address.length < 32 || seen.has(address)) return;
    if (typeof record.symbol !== "string" && typeof record.name !== "string") return;
    seen.add(address);
    found.push({ address, symbol: typeof record.symbol === "string" ? record.symbol : null });
  };
  for (const key of buckets) {
    const value = root[key];
    if (Array.isArray(value)) value.forEach(push);
  }
  return found.slice(0, limit);
}

export function sumHoldingsUsd(payload: unknown): number | null {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.list)) return null;
  let sum = 0;
  for (const row of record.list) {
    const value = num(asRecord(row)?.usd_value);
    if (value != null) sum += value;
  }
  return sum;
}
