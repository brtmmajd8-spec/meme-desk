import { Agent, fetch as undiciFetch } from "undici";
import { buildAuthQuery, buildMessage, sign } from "./signer.js";
import { LeakyBucket, PlanLimitError } from "./limiter.js";
import { asRecord, num, SOL_MINT } from "../util.js";
import type { QuoteResult, SwapResult } from "../types.js";

export const ROUTE_WEIGHTS = {
  tokenInfo: 1,
  tokenSecurity: 1,
  kline: 2,
  trenches: 2,
  userInfo: 2,
  holdings: 2,
  quote: 10,
  swap: 10,
  queryOrder: 5,
} as const;

export class GmgnError extends Error {
  constructor(
    message: string,
    readonly apiError: string | null,
    readonly status: number,
    readonly sourceIp: string | null,
    readonly resetAt: number | null,
  ) {
    super(message);
    this.name = "GmgnError";
  }
}

export interface FetchResponseLike {
  status: number;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<FetchResponseLike>;

function unwrapData(payload: unknown): unknown {
  const record = asRecord(payload);
  if (!record) return payload;
  const inner = asRecord(record.data);
  if (record.code === 0 && inner && "code" in inner && "data" in inner && inner.code === 0) return inner.data;
  return record.data ?? payload;
}

export class GmgnClient {
  private readonly ipv4 = new Agent({ connect: { family: 4 } });
  private solPrice: { at: number; usd: number | null } | null = null;

  constructor(
    private readonly opts: {
      apiKey: string;
      privateKeyPem?: string | null;
      host: string;
      limiter: LeakyBucket;
      fetchImpl?: FetchLike;
    },
  ) {}

  get limiter(): LeakyBucket {
    return this.opts.limiter;
  }

  async getTokenInfo(chain: string, address: string): Promise<unknown> {
    return this.request("GET", "/v1/token/info", { chain, address }, null, ROUTE_WEIGHTS.tokenInfo, false);
  }

  async getTokenSecurity(chain: string, address: string): Promise<unknown> {
    return this.request("GET", "/v1/token/security", { chain, address }, null, ROUTE_WEIGHTS.tokenSecurity, false);
  }

  async getKline(chain: string, address: string, resolution: string, fromMs?: number, toMs?: number): Promise<unknown> {
    const query: Record<string, string | number> = { chain, address, resolution };
    if (fromMs != null) query.from = fromMs;
    if (toMs != null) query.to = toMs;
    return this.request("GET", "/v1/market/token_kline", query, null, ROUTE_WEIGHTS.kline, false);
  }

  async getTrenches(chain = "sol", limit = 20): Promise<unknown> {
    const section = {
      filters: ["offchain", "onchain"],
      launchpad_platform_v2: true,
      limit,
      quote_address_type: [4, 5, 3, 1, 13, 0],
    };
    const body = {
      version: "v2",
      new_creation: section,
      near_completion: section,
      completed: section,
    };
    return this.request("POST", "/v1/trenches", { chain }, body, ROUTE_WEIGHTS.trenches, false);
  }

  async getUserInfo(): Promise<unknown> {
    return this.request("GET", "/v1/user/info", {}, null, ROUTE_WEIGHTS.userInfo, false);
  }

  async getHoldings(chain: string, wallet: string): Promise<unknown> {
    return this.request("GET", "/v1/user/wallet_holdings", { chain, wallet_address: wallet }, null, ROUTE_WEIGHTS.holdings, true);
  }

  async quote(params: {
    chain: string;
    from: string;
    inputToken: string;
    outputToken: string;
    amount: string;
    slippage: number;
  }): Promise<QuoteResult> {
    const data = await this.request("GET", "/v1/trade/quote", {
      chain: params.chain,
      from_address: params.from,
      input_token: params.inputToken,
      output_token: params.outputToken,
      input_amount: params.amount,
      slippage: params.slippage,
    }, null, ROUTE_WEIGHTS.quote, false);
    const record = asRecord(data) ?? {};
    return {
      outputAmount: typeof record.output_amount === "string" ? record.output_amount : record.output_amount != null ? String(record.output_amount) : null,
      minOutputAmount: typeof record.min_output_amount === "string" ? record.min_output_amount : null,
      outputDecimals: num(record.output_decimals) ?? num(record.output_token_decimals),
      priceUsd: num(record.price_usd),
      raw: data,
    };
  }

  async swap(body: Record<string, unknown>): Promise<SwapResult> {
    const data = await this.request("POST", "/v1/trade/swap", {}, body, ROUTE_WEIGHTS.swap, true);
    return parseSwap(data);
  }

  async queryOrder(orderId: string, chain: string): Promise<SwapResult> {
    const data = await this.request("GET", "/v1/trade/query_order", { order_id: orderId, chain }, null, ROUTE_WEIGHTS.queryOrder, true);
    return parseSwap(data);
  }

  async getSolPriceUsd(now = Date.now()): Promise<number | null> {
    if (this.solPrice && now - this.solPrice.at < 60_000) return this.solPrice.usd;
    try {
      const info = asRecord(await this.getTokenInfo("sol", SOL_MINT));
      const price = num(asRecord(info?.price)?.price);
      this.solPrice = { at: now, usd: price };
      return price;
    } catch {
      this.solPrice = { at: now, usd: null };
      return null;
    }
  }

  private async request(
    method: string,
    subPath: string,
    queryExtra: Record<string, string | number | string[]>,
    body: unknown,
    weight: number,
    signed: boolean,
  ): Promise<unknown> {
    await this.opts.limiter.acquire(weight);
    const send = async (): Promise<unknown> => {
      const { timestamp, client_id } = buildAuthQuery();
      const query = { ...queryExtra, timestamp, client_id };
      const bodyStr = body == null ? "" : JSON.stringify(body);
      const headers: Record<string, string> = {
        "X-APIKEY": this.opts.apiKey,
        "Content-Type": "application/json",
        "User-Agent": "meme-desk/1.0",
      };
      if (signed) {
        if (!this.opts.privateKeyPem) throw new GmgnError("GMGN_PRIVATE_KEY is required for this route", "MISSING_KEY", 0, null, null);
        headers["X-Signature"] = sign(buildMessage(subPath, query, bodyStr, timestamp), this.opts.privateKeyPem);
      }
      const url = buildUrl(`${this.opts.host}${subPath}`, query);
      const response = await this.fetch(method, url, headers, body == null ? undefined : bodyStr);
      return this.parse(method, subPath, response);
    };
    try {
      return await send();
    } catch (error) {
      if (!(error instanceof GmgnError) || signed || method === "POST") throw error;
      if (error.apiError !== "RATE_LIMIT_EXCEEDED" && error.apiError !== "RATE_LIMIT_BANNED") throw error;
      if (error.resetAt == null) throw error;
      const waitMs = error.resetAt * 1000 - Date.now();
      if (waitMs < 0 || waitMs > 5000) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitMs + 200));
      return send();
    }
  }

  private async fetch(method: string, url: string, headers: Record<string, string>, body?: string): Promise<FetchResponseLike> {
    if (this.opts.fetchImpl) return this.opts.fetchImpl(url, { method, headers, body });
    const response = await undiciFetch(url, { method, headers, body, dispatcher: this.ipv4 });
    return response as unknown as FetchResponseLike;
  }

  private async parse(method: string, path: string, response: FetchResponseLike): Promise<unknown> {
    const resetAt = num(response.headers.get("x-ratelimit-reset"));
    const text = await response.text();
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new GmgnError(`${method} ${path} returned non-JSON (HTTP ${response.status})`, null, response.status, null, resetAt);
    }
    if (json.code !== 0) {
      const sourceIp = typeof json.source_ip === "string" ? json.source_ip : null;
      const apiError = typeof json.error === "string" ? json.error : null;
      const message = typeof json.message === "string" ? json.message : "GMGN error";
      const ip = sourceIp ? ` source_ip=${sourceIp}` : "";
      throw new GmgnError(`${method} ${path} ${apiError ?? "error"}: ${message}${ip}`, apiError, response.status, sourceIp, resetAt ?? num(json.reset_at));
    }
    return unwrapData(json);
  }
}

function parseSwap(data: unknown): SwapResult {
  const record = asRecord(data) ?? {};
  const report = asRecord(record.report);
  return {
    orderId: typeof record.order_id === "string" ? record.order_id : null,
    hash: typeof record.hash === "string" ? record.hash : null,
    status: typeof record.status === "string" ? record.status : null,
    outputAmount: report && report.output_amount != null ? String(report.output_amount) : null,
    outputDecimals: report ? num(report.output_token_decimals) : null,
    inputAmount: report && report.input_amount != null ? String(report.input_amount) : null,
    inputDecimals: report ? num(report.input_token_decimals) : null,
    priceUsd: report ? num(report.price_usd) : null,
    raw: data,
  };
}

function buildUrl(base: string, query: Record<string, string | number | string[]>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, item);
    } else params.set(key, String(value));
  }
  return `${base}?${params.toString()}`;
}

export { PlanLimitError };
