import { LeakyBucket } from "../gmgn/limiter.js";
import { text } from "../i18n/text.js";
import type { Candle, Coverage, MarketSnapshot, OnchainView, Reason, SecurityView, SocialView } from "../types.js";
import { asRecord, num, SOL_MINT } from "../util.js";
import { parseLargestAccounts, parseMintAccount, parseTokenSupply, top10Share } from "./chain.js";
import { passesDiscoveryFilter, type DiscoveryCandidate } from "./picks.js";
import type { DiscoveredToken, MarketSource, QuoteMark } from "./source.js";

const SYSTEM = "11111111111111111111111111111111";
const DEX = "https://api.dexscreener.com";
const GECKO = "https://api.geckoterminal.com/api/v2";
const RUG = "https://api.rugcheck.xyz";

export interface HttpResponse {
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

export type HttpGet = (url: string, headers: Record<string, string>, body?: string) => Promise<HttpResponse>;

function emptySecurity(): SecurityView {
  return {
    honeypot: null,
    renouncedMint: null,
    renouncedFreeze: null,
    buyTax: null,
    sellTax: null,
    top10: null,
    rugRatio: null,
    burnStatus: null,
    lpLocked: null,
    lpLockPercent: null,
    lpBlackhole: null,
    washTrading: null,
    riskIndex: null,
  };
}

function emptyOnchain(): OnchainView {
  return {
    top10: null,
    creatorHoldRate: null,
    devTeamHoldRate: null,
    creatorStatus: null,
    smartWallets: null,
    whaleWallets: null,
    sniperWallets: null,
    sniperHoldRate: null,
    bundlerRate: null,
    ratRate: null,
    freshWalletRate: null,
    holderCount: null,
    insiderCount: null,
  };
}

function renounced(record: Record<string, unknown> | null, key: string): boolean | null {
  if (!record || !(key in record)) return null;
  const value = record[key];
  if (value == null) return true;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === SYSTEM) return true;
  return false;
}

function asPercentFraction(value: number | null): number | null {
  if (value == null) return null;
  return value > 1 ? value / 100 : value;
}

export function pickDexPair(payload: unknown, tokenAddress: string): Record<string, unknown> | null {
  const list = Array.isArray(payload) ? payload : asRecord(payload)?.pairs;
  if (!Array.isArray(list)) return null;
  const rows = list.map((row) => asRecord(row)).filter((row): row is Record<string, unknown> => row != null);
  const matched = rows.filter((row) => {
    const base = asRecord(row.baseToken);
    return base?.address === tokenAddress;
  });
  const pool = matched.length ? matched : rows;
  pool.sort((a, b) => (num(asRecord(b.liquidity)?.usd) ?? 0) - (num(asRecord(a.liquidity)?.usd) ?? 0));
  return pool[0] ?? null;
}

export function candlesFromGecko(payload: unknown): Candle[] {
  const list = asRecord(asRecord(asRecord(payload)?.data)?.attributes)?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  const candles: Candle[] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const time = num(row[0]);
    const open = num(row[1]);
    const high = num(row[2]);
    const low = num(row[3]);
    const close = num(row[4]);
    const usdVolume = num(row[5]);
    if (time == null || open == null || high == null || low == null || close == null) continue;
    candles.push({
      time: time > 1e12 ? Math.floor(time / 1000) : time,
      open,
      high,
      low,
      close,
      usdVolume,
      tokenVolume: null,
    });
  }
  return candles.sort((a, b) => a.time - b.time);
}

export function applyRugCheck(report: unknown, security: SecurityView, onchain: OnchainView): { ageSec: number | null; priceUsd: number | null; liquidityUsd: number | null } {
  const record = asRecord(report);
  if (!record) return { ageSec: null, priceUsd: null, liquidityUsd: null };
  const token = asRecord(record.token);
  security.renouncedMint = renounced(token, "mintAuthority") ?? renounced(record, "mintAuthority");
  security.renouncedFreeze = renounced(token, "freezeAuthority") ?? renounced(record, "freezeAuthority");
  security.honeypot = typeof record.rugged === "boolean" ? record.rugged : null;
  const fee = asRecord(record.transferFee);
  const tax = fee ? asPercentFraction(num(fee.pct)) : null;
  if (tax != null) {
    security.buyTax = tax;
    security.sellTax = tax;
  }
  const normalised = num(record.score_normalised);
  security.riskIndex = normalised == null ? null : Math.min(1, Math.max(0, normalised / 100));
  const holders = Array.isArray(record.topHolders) ? record.topHolders : [];
  const pcts = holders
    .map((row) => num(asRecord(row)?.pct))
    .filter((value): value is number => value != null);
  const percentPoints = pcts.some((value) => value > 1);
  if (holders.length >= 10) {
    const top = pcts.slice(0, 10).reduce((sum, value) => sum + value, 0);
    const rate = percentPoints ? top / 100 : top;
    security.top10 = rate;
    onchain.top10 = rate;
  }
  const creator = typeof record.creator === "string" ? record.creator : null;
  if (creator) {
    const held = holders
      .map((row) => asRecord(row))
      .find((row) => row?.address === creator || row?.owner === creator);
    const pct = num(held?.pct);
    if (pct != null) {
      onchain.creatorHoldRate = percentPoints ? pct / 100 : pct;
      onchain.creatorStatus = onchain.creatorHoldRate > 0.005 ? "creator_hold" : null;
    }
  }
  onchain.holderCount = num(record.totalHolders);
  onchain.insiderCount = num(record.graphInsidersDetected);
  const risks = Array.isArray(record.risks) ? record.risks : [];
  for (const risk of risks) {
    const row = asRecord(risk);
    if (!row) continue;
    const name = String(row.name ?? "").toLowerCase();
    const level = String(row.level ?? "").toLowerCase();
    if (level === "danger" && /mint/.test(name)) security.renouncedMint = false;
    if (level === "danger" && /freeze/.test(name)) security.renouncedFreeze = false;
    if (level === "danger" && /honeypot|rug/.test(name)) security.honeypot = true;
    if (/unlock/.test(name) && /lp|liquidity/.test(name)) security.lpLocked = false;
  }
  const markets = Array.isArray(record.markets) ? record.markets : [];
  for (const market of markets) {
    const lp = asRecord(asRecord(market)?.lp);
    const locked = num(lp?.lpLockedPct);
    if (locked == null) continue;
    security.lpLockPercent = locked > 1 ? locked / 100 : locked;
    security.lpLocked = security.lpLockPercent >= 0.5;
  }
  const detected = typeof record.detectedAt === "string" ? Date.parse(record.detectedAt) : Number.NaN;
  return {
    ageSec: Number.isFinite(detected) ? null : null,
    priceUsd: num(record.price),
    liquidityUsd: num(record.totalMarketLiquidity),
  };
}

export function composeFreeSnapshot(args: {
  address: string;
  now: number;
  pair: Record<string, unknown> | null;
  candles: Candle[];
  rug: unknown | null;
  solPriceUsd: number | null;
  notes: Reason[];
}): MarketSnapshot {
  const pair = args.pair;
  const base = asRecord(pair?.baseToken);
  const quote = asRecord(pair?.quoteToken);
  const info = asRecord(pair?.info);
  const priceUsd = num(pair?.priceUsd);
  const priceNative = num(pair?.priceNative);
  const quoteIsSol = quote?.address === SOL_MINT || quote?.symbol === "SOL";
  const solFromPair = quoteIsSol && priceUsd != null && priceNative != null && priceNative > 0 ? priceUsd / priceNative : null;
  const liquidityUsd = num(asRecord(pair?.liquidity)?.usd);
  const volume = asRecord(pair?.volume);
  const change = asRecord(pair?.priceChange);
  const txns = asRecord(asRecord(pair?.txns)?.m5);
  const created = num(pair?.pairCreatedAt);
  const security = emptySecurity();
  const onchain = emptyOnchain();
  const rugBits = applyRugCheck(args.rug, security, onchain);
  let ageSec: number | null = null;
  if (args.rug && asRecord(args.rug)?.detectedAt) {
    const detected = Date.parse(String(asRecord(args.rug)?.detectedAt));
    if (Number.isFinite(detected)) ageSec = Math.max(0, (args.now - detected) / 1000);
  } else if (created != null) {
    const ms = created > 1e12 ? created : created * 1000;
    ageSec = Math.max(0, (args.now - ms) / 1000);
  }
  const socials = Array.isArray(info?.socials) ? info.socials : [];
  const websites = Array.isArray(info?.websites) ? info.websites : [];
  const findSocial = (kind: string) => {
    const row = socials.map((item) => asRecord(item)).find((item) => String(item?.type ?? "").toLowerCase().includes(kind));
    return typeof row?.url === "string" ? row.url : null;
  };
  const social: SocialView = {
    available: info != null,
    twitter: findSocial("twitter"),
    website: typeof asRecord(websites[0])?.url === "string" ? String(asRecord(websites[0])?.url) : null,
    telegram: findSocial("telegram"),
    verifyStatus: null,
    visitingCount: null,
    twitterRenames: null,
    dexPaid: num(asRecord(pair?.boosts)?.active) != null && (num(asRecord(pair?.boosts)?.active) ?? 0) > 0,
  };
  const coverage: Coverage = {
    market: pair != null && (priceUsd != null || liquidityUsd != null),
    candles: args.candles.length > 0,
    security: args.rug != null,
    holders: onchain.top10 != null || onchain.holderCount != null,
    social: info != null,
  };
  const h1 = num(change?.h1);
  return {
    tokenAddress: args.address,
    symbol: typeof base?.symbol === "string" ? base.symbol : "—",
    name: typeof base?.name === "string" ? base.name : "",
    decimals: num(asRecord(args.rug)?.token && asRecord(asRecord(args.rug)?.token)?.decimals),
    priceUsd: priceUsd ?? rugBits.priceUsd,
    solPriceUsd: solFromPair ?? args.solPriceUsd,
    liquidityUsd: liquidityUsd ?? rugBits.liquidityUsd,
    ageSec,
    priceChange1h: h1 == null ? null : h1 / 100,
    volume1hUsd: num(volume?.h1),
    volume24hUsd: num(volume?.h24),
    candles: args.candles,
    source: "free",
    fetchedAt: args.now,
    coverage,
    security,
    onchain,
    social,
    sells5m: num(txns?.sells),
    notes: args.notes,
  };
}

export class FreeMarket implements MarketSource {
  readonly kind = "free" as const;
  private readonly dexTokens = new LeakyBucket({ rate: 4, capacity: 8 });
  private readonly dexLists = new LeakyBucket({ rate: 0.8, capacity: 4 });
  private readonly gecko = new LeakyBucket({ rate: 0.1, capacity: 2 });
  private readonly rug = new LeakyBucket({ rate: 0.4, capacity: 1 });
  private readonly jupLists = new LeakyBucket({ rate: 0.15, capacity: 1 });
  private readonly rpcUrl = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
  private readonly decimalsCache = new Map<string, number>();
  private solCache: { at: number; usd: number | null } | null = null;
  private discoverCache: { at: number; tokens: DiscoveredToken[] } | null = null;
  private seenCount = 0;
  private passedCount = 0;

  constructor(
    private readonly http: HttpGet = defaultHttp,
    private readonly now: () => number = Date.now,
  ) {}

  async getSnapshot(address: string): Promise<MarketSnapshot> {
    const notes: Reason[] = [];
    const pairPayload = await this.getJson(`${DEX}/tokens/v1/solana/${address}`, this.dexTokens, notes, "DexScreener");
    const pair = pickDexPair(pairPayload, address);
    const pool = typeof pair?.pairAddress === "string" ? pair.pairAddress : null;
    let candles: Candle[] = [];
    if (pool) {
      const ohlcv = await this.getJson(
        `${GECKO}/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=60&currency=usd&token=base`,
        this.gecko,
        notes,
        "GeckoTerminal",
        { Accept: "application/json;version=20230203" },
      );
      candles = candlesFromGecko(ohlcv);
      if (ohlcv == null) notes.push(text("candles_short", { n: 0 }));
    }
    const rug = await this.getJsonRetry(`${RUG}/v1/tokens/${address}/report`, this.rug, notes, "RugCheck", {}, 3);
    const solPriceUsd = await this.solPrice(pair);
    const snapshot = composeFreeSnapshot({ address, now: this.now(), pair, candles, rug, solPriceUsd, notes });
    if (snapshot.decimals == null || snapshot.security.renouncedMint == null || snapshot.security.renouncedFreeze == null || snapshot.security.top10 == null) {
      const chain = await this.readChainMint(address, num(asRecord(pair?.liquidity)?.base));
      if (snapshot.decimals == null && chain.decimals != null) snapshot.decimals = chain.decimals;
      if (snapshot.security.renouncedMint == null && chain.renouncedMint != null) snapshot.security.renouncedMint = chain.renouncedMint;
      if (snapshot.security.renouncedFreeze == null && chain.renouncedFreeze != null) snapshot.security.renouncedFreeze = chain.renouncedFreeze;
      if (snapshot.security.top10 == null && chain.top10 != null) {
        snapshot.security.top10 = chain.top10;
        snapshot.onchain.top10 = snapshot.onchain.top10 ?? chain.top10;
      }
      if (chain.renouncedMint != null || chain.renouncedFreeze != null) snapshot.coverage.security = true;
    }
    return snapshot;
  }

  private async readChainMint(address: string, poolBaseUi: number | null): Promise<{ decimals: number | null; renouncedMint: boolean | null; renouncedFreeze: boolean | null; top10: number | null }> {
    const cached = this.decimalsCache.get(address) ?? null;
    const account = parseMintAccount(await this.rpc("getAccountInfo", [address, { encoding: "jsonParsed" }]));
    const supply = parseTokenSupply(await this.rpc("getTokenSupply", [address]));
    const decimals = account.decimals ?? supply.decimals ?? cached;
    if (decimals != null) this.decimalsCache.set(address, decimals);
    const largest = parseLargestAccounts(await this.rpc("getTokenLargestAccounts", [address]));
    const top10 = top10Share(largest, account.supplyRaw ?? supply.supplyRaw, poolBaseUi);
    return { decimals, renouncedMint: account.renouncedMint, renouncedFreeze: account.renouncedFreeze, top10 };
  }

  private async rpc(method: string, params: unknown[]): Promise<unknown> {
    try {
      const response = await this.http(this.rpcUrl, { "Content-Type": "application/json", Accept: "application/json" }, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
      if (response.status >= 400) return null;
      return await response.json();
    } catch {
      return null;
    }
  }

  async getPrice(address: string): Promise<QuoteMark> {
    const payload = await this.getJson(`${DEX}/tokens/v1/solana/${address}`, this.dexTokens, [], "DexScreener");
    const pair = pickDexPair(payload, address);
    const quote = asRecord(pair?.quoteToken);
    const priceUsd = num(pair?.priceUsd);
    const priceNative = num(pair?.priceNative);
    const quoteIsSol = quote?.address === SOL_MINT || quote?.symbol === "SOL";
    const solFromPair = quoteIsSol && priceUsd != null && priceNative != null && priceNative > 0 ? priceUsd / priceNative : null;
    return {
      priceUsd,
      symbol: typeof asRecord(pair?.baseToken)?.symbol === "string" ? String(asRecord(pair?.baseToken)?.symbol) : null,
      solPriceUsd: solFromPair ?? (await this.solPrice(null)),
    };
  }

  async discover(): Promise<DiscoveredToken[]> {
    const now = this.now();
    if (this.discoverCache && now - this.discoverCache.at < 45_000) return this.discoverCache.tokens;
    const addresses = new Set<string>();
    const lists = [
      `${DEX}/token-boosts/latest/v1`,
      `${DEX}/token-boosts/top/v1`,
      `${DEX}/token-profiles/latest/v1`,
    ];
    for (const url of lists) {
      const payload = await this.getJson(url, this.dexLists, [], "DexScreener");
      for (const address of solanaAddressesFromDexList(payload)) addresses.add(address);
    }
    for (const url of [
      `${GECKO}/networks/solana/trending_pools?page=1`,
      `${GECKO}/networks/solana/new_pools?page=1`,
      `${GECKO}/networks/solana/pools?page=1`,
      `${GECKO}/networks/solana/pools?page=2`,
      `${GECKO}/networks/solana/pools?page=3`,
    ]) {
      const payload = await this.getJson(url, this.gecko, [], "GeckoTerminal", { Accept: "application/json;version=20230203" });
      for (const address of solanaAddressesFromGeckoPools(payload)) addresses.add(address);
    }
    for (const url of [
      "https://api.jup.ag/tokens/v2/toptraded/24h?limit=50",
      "https://api.jup.ag/tokens/v2/toptrending/24h?limit=50",
      "https://api.jup.ag/tokens/v2/recent?limit=50",
    ]) {
      const payload = await this.getJson(url, this.jupLists, [], "Jupiter");
      for (const address of mintsFromJupiter(payload)) addresses.add(address);
    }
    for (const query of ["pump", "pumpswap", "raydium", "meteora"]) {
      const payload = await this.getJson(`${DEX}/latest/dex/search?q=${query}`, this.dexLists, [], "DexScreener");
      for (const address of solanaAddressesFromDexList(payload)) addresses.add(address);
    }
    this.seenCount = addresses.size;
    const filtered = await this.filterDiscovered([...addresses], now);
    const tokens = (filtered.length ? filtered : [...addresses].slice(0, 40).map((address) => ({ address, symbol: null }))).slice(0, 160);
    this.passedCount = filtered.length;
    this.discoverCache = { at: now, tokens };
    return tokens;
  }

  discoveryStats(): { seen: number; passed: number } {
    return { seen: this.seenCount, passed: this.passedCount };
  }

  private async filterDiscovered(addresses: string[], now: number): Promise<DiscoveredToken[]> {
    const accepted: DiscoveredToken[] = [];
    for (let index = 0; index < addresses.length && accepted.length < 160; index += 30) {
      const slice = addresses.slice(index, index + 30);
      const payload = await this.getJson(`${DEX}/tokens/v1/solana/${slice.join(",")}`, this.dexTokens, [], "DexScreener");
      const best = new Map<string, DiscoveryCandidate>();
      const rows = Array.isArray(payload) ? payload : [];
      for (const row of rows) {
        const pair = asRecord(row);
        const base = asRecord(pair?.baseToken);
        const address = typeof base?.address === "string" ? base.address : null;
        if (!address) continue;
        const created = num(pair?.pairCreatedAt);
        const ageSec = created == null ? null : Math.max(0, (now - (created > 1e12 ? created : created * 1000)) / 1000);
        const hourTx = asRecord(asRecord(pair?.txns)?.h1);
        const buys = num(hourTx?.buys);
        const sells = num(hourTx?.sells);
        const candidate: DiscoveryCandidate = {
          address,
          symbol: typeof base?.symbol === "string" ? base.symbol : null,
          liquidityUsd: num(asRecord(pair?.liquidity)?.usd),
          volume24hUsd: num(asRecord(pair?.volume)?.h24),
          volume1hUsd: num(asRecord(pair?.volume)?.h1),
          txns1h: buys == null && sells == null ? null : (buys ?? 0) + (sells ?? 0),
          ageSec,
        };
        const previous = best.get(address);
        if (!previous || (candidate.liquidityUsd ?? 0) > (previous.liquidityUsd ?? 0)) best.set(address, candidate);
      }
      for (const candidate of best.values()) {
        if (!passesDiscoveryFilter(candidate)) continue;
        accepted.push({ address: candidate.address, symbol: candidate.symbol });
      }
    }
    return accepted;
  }

  private async solPrice(pair: Record<string, unknown> | null): Promise<number | null> {
    const quote = asRecord(pair?.quoteToken);
    const priceUsd = num(pair?.priceUsd);
    const priceNative = num(pair?.priceNative);
    if ((quote?.address === SOL_MINT || quote?.symbol === "SOL") && priceUsd != null && priceNative != null && priceNative > 0) {
      return priceUsd / priceNative;
    }
    const now = this.now();
    if (this.solCache && now - this.solCache.at < 60_000) return this.solCache.usd;
    const payload = await this.getJson(`${DEX}/tokens/v1/solana/${SOL_MINT}`, this.dexTokens, [], "DexScreener");
    const solPair = pickDexPair(payload, SOL_MINT);
    const usd = num(solPair?.priceUsd);
    this.solCache = { at: now, usd };
    return usd;
  }

  private async getJsonRetry(url: string, limiter: LeakyBucket, notes: Reason[], source: string, headers: Record<string, string>, attempts: number): Promise<unknown | null> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const value = await this.getJson(url, limiter, notes, source, headers);
      if (value) return value;
      if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
    }
    return null;
  }

  private async getJson(
    url: string,
    limiter: LeakyBucket,
    notes: Reason[],
    source: string,
    extraHeaders: Record<string, string> = {},
  ): Promise<unknown | null> {
    try {
      await limiter.acquire(1);
      const response = await this.http(url, {
        Accept: "application/json",
        "User-Agent": "meme-desk/1.0",
        ...extraHeaders,
      });
      if (response.status === 429) {
        notes.push({ code: "rate", params: {}, en: `${source} rate limit. This scan skipped that source.`, ar: `حد معدل ${source}. تم تخطي هذا المصدر في الفحص.` });
        return null;
      }
      if (response.status >= 400) {
        notes.push({ code: "http", params: {}, en: `${source} returned HTTP ${response.status}.`, ar: `${source} أعاد HTTP ${response.status}.` });
        return null;
      }
      return await response.json();
    } catch {
      notes.push({ code: "down", params: {}, en: `${source} could not be reached.`, ar: `تعذر الوصول إلى ${source}.` });
      return null;
    }
  }
}

export function solanaAddressesFromDexList(payload: unknown): string[] {
  const root = asRecord(payload);
  const rows = Array.isArray(payload) ? payload : Array.isArray(root?.pairs) ? root.pairs : root ? [payload] : [];
  const found: string[] = [];
  for (const row of rows) {
    const record = asRecord(row);
    if (!record || (record.chainId && record.chainId !== "solana")) continue;
    const base = asRecord(record.baseToken);
    const address = typeof record.tokenAddress === "string"
      ? record.tokenAddress
      : typeof base?.address === "string"
        ? base.address
        : base
          ? null
          : typeof record.address === "string" ? record.address : null;
    if (address && address.length >= 32) found.push(address);
  }
  return found;
}

export function mintsFromJupiter(payload: unknown): string[] {
  if (!Array.isArray(payload)) return [];
  const found: string[] = [];
  for (const row of payload) {
    const id = asRecord(row)?.id;
    if (typeof id === "string" && id.length >= 32 && !id.startsWith("0x")) found.push(id);
  }
  return found;
}

export function solanaAddressesFromGeckoPools(payload: unknown): string[] {
  const data = asRecord(payload)?.data;
  if (!Array.isArray(data)) return [];
  const found: string[] = [];
  for (const row of data) {
    const relationships = asRecord(asRecord(row)?.relationships);
    const base = asRecord(asRecord(relationships?.base_token)?.data);
    const id = typeof base?.id === "string" ? base.id : "";
    const address = id.startsWith("solana_") ? id.slice("solana_".length) : null;
    if (address && address.length >= 32) found.push(address);
  }
  return found;
}

async function defaultHttp(url: string, headers: Record<string, string>, body?: string): Promise<HttpResponse> {
  const response = await fetch(url, { method: body ? "POST" : "GET", headers, body, signal: AbortSignal.timeout(20_000) });
  return {
    status: response.status,
    headers: { get: (name) => response.headers.get(name) },
    json: () => response.json() as Promise<unknown>,
  };
}
