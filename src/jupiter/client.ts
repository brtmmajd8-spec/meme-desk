import { LeakyBucket } from "../gmgn/limiter.js";
import type { SolanaWallet } from "./wallet.js";

const DEFAULT_HOST = "https://api.jup.ag/swap/v2";

export interface JupiterOrder {
  requestId: string | null;
  inAmount: string | null;
  outAmount: string | null;
  transaction: string | null;
  errorCode: number | null;
  errorMessage: string | null;
  router: string | null;
  feeBps: number | null;
}

export interface JupiterExecution {
  status: "Success" | "Failed";
  signature: string | null;
  code: number | null;
  error: string | null;
  inputAmount: string | null;
  outputAmount: string | null;
  confirmation: "confirmed" | "finalized" | "failed" | "timeout" | "not-polled";
}

interface FetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type JupiterFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<FetchResponse>;

/**
 * Keyless Jupiter Swap API v2. /order is on the main 0.5 RPS bucket.
 * /execute has its own bucket and is never retried into a second order.
 * lite-api.jup.ag is rejected; it was shut down on 30 Oct 2026.
 */
export class JupiterClient {
  readonly host: string;
  readonly wallet: SolanaWallet | null;
  private readonly orderBucket: LeakyBucket;
  private readonly executeBucket: LeakyBucket;

  constructor(
    private readonly opts: {
      apiKey?: string | null;
      host?: string;
      rpcUrl?: string;
      wallet?: SolanaWallet | null;
      orderBucket?: LeakyBucket;
      executeBucket?: LeakyBucket;
      fetchImpl?: JupiterFetch;
      confirm?: (signature: string) => Promise<JupiterExecution["confirmation"]>;
    } = {},
  ) {
    const host = (opts.host ?? DEFAULT_HOST).replace(/\/$/, "");
    if (host.includes("lite-api.jup.ag")) {
      throw new Error("lite-api.jup.ag was shut down. Use https://api.jup.ag/swap/v2");
    }
    this.host = host;
    this.wallet = opts.wallet ?? null;
    const keyed = !!opts.apiKey;
    this.orderBucket = opts.orderBucket ?? new LeakyBucket({ rate: keyed ? 1 : 0.5, capacity: 1 });
    this.executeBucket = opts.executeBucket ?? new LeakyBucket({ rate: keyed ? 50 : 20, capacity: 1 });
  }

  redactions(): string[] {
    return [...(this.wallet?.redactions() ?? []), ...(this.opts.apiKey ? [this.opts.apiKey] : [])];
  }

  /** Quote only. No taker, so Jupiter returns no transaction and nothing is signed. */
  async quote(params: { inputMint: string; outputMint: string; amount: string; slippageBps: number }): Promise<JupiterOrder | null> {
    return this.order(params, false);
  }

  async executeSwap(params: { inputMint: string; outputMint: string; amount: string; slippageBps: number }): Promise<JupiterExecution> {
    if (!this.wallet) {
      return { status: "Failed", signature: null, code: null, error: "SOLANA_PRIVATE_KEY is not set", inputAmount: null, outputAmount: null, confirmation: "not-polled" };
    }
    const order = await this.order(params, true);
    if (!order?.transaction) {
      return {
        status: "Failed",
        signature: null,
        code: order?.errorCode ?? null,
        error: order?.errorMessage ?? "Jupiter returned no transaction",
        inputAmount: order?.inAmount ?? null,
        outputAmount: order?.outAmount ?? null,
        confirmation: "not-polled",
      };
    }
    const signedTransaction = this.wallet.sign(order.transaction);
    await this.executeBucket.acquire(1);
    const response = await this.call(`${this.host}/execute`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ signedTransaction, requestId: order.requestId }),
    });
    const payload = parseJson(await response.text());
    const signature = stringField(payload, "signature");
    const status = stringField(payload, "status") === "Success" ? "Success" : "Failed";
    let confirmation: JupiterExecution["confirmation"] = "not-polled";
    if (signature && status === "Success") confirmation = await this.confirm(signature);
    return {
      status,
      signature,
      code: numberField(payload, "code"),
      error: stringField(payload, "error") ?? (response.status >= 400 ? `HTTP ${response.status}` : null),
      inputAmount: stringField(payload, "inputAmountResult") ?? stringField(payload, "totalInputAmount") ?? order.inAmount,
      outputAmount: stringField(payload, "outputAmountResult") ?? stringField(payload, "totalOutputAmount") ?? order.outAmount,
      confirmation,
    };
  }

  async solBalance(publicKey: string): Promise<number | null> {
    const payload = await this.rpc("getBalance", [publicKey]);
    const lamports = numberField(asRecord(asRecord(payload)?.result), "value");
    return lamports == null ? null : lamports / 1_000_000_000;
  }

  private async order(params: { inputMint: string; outputMint: string; amount: string; slippageBps: number }, withTaker: boolean): Promise<JupiterOrder | null> {
    const query = new URLSearchParams({
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      amount: params.amount,
      slippageBps: String(params.slippageBps),
    });
    if (withTaker) {
      if (!this.wallet) return null;
      query.set("taker", this.wallet.publicKey);
    }
    await this.orderBucket.acquire(1);
    const response = await this.call(`${this.host}/order?${query.toString()}`, { method: "GET", headers: this.headers() });
    if (response.status === 429 || response.status >= 400) return null;
    const payload = asRecord(parseJson(await response.text()));
    if (!payload) return null;
    const transaction = payload.transaction;
    return {
      requestId: stringField(payload, "requestId"),
      inAmount: stringField(payload, "inAmount"),
      outAmount: stringField(payload, "outAmount"),
      transaction: transaction == null ? null : String(transaction),
      errorCode: numberField(payload, "errorCode"),
      errorMessage: stringField(payload, "errorMessage"),
      router: stringField(payload, "router"),
      feeBps: numberField(payload, "feeBps"),
    };
  }

  private async confirm(signature: string): Promise<JupiterExecution["confirmation"]> {
    if (this.opts.confirm) return this.opts.confirm(signature);
    const rpc = this.opts.rpcUrl ?? "https://api.mainnet-beta.solana.com";
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const payload = await this.rpcCall(rpc, "getSignatureStatuses", [[signature], { searchTransactionHistory: true }]);
      const row = asRecord(Array.isArray(asRecord(asRecord(payload)?.result)?.value) ? (asRecord(asRecord(payload)?.result)?.value as unknown[])[0] : null);
      if (row?.err) return "failed";
      if (row?.confirmationStatus === "finalized" || row?.confirmationStatus === "confirmed") return row.confirmationStatus;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return "timeout";
  }

  private async rpc(method: string, params: unknown[]): Promise<unknown> {
    return this.rpcCall(this.opts.rpcUrl ?? "https://api.mainnet-beta.solana.com", method, params);
  }

  private async rpcCall(rpc: string, method: string, params: unknown[]): Promise<unknown> {
    const response = await this.call(rpc, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return parseJson(await response.text());
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { Accept: "application/json", ...extra };
    if (this.opts.apiKey) headers["x-api-key"] = this.opts.apiKey;
    return headers;
  }

  private call(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<FetchResponse> {
    if (url.includes("lite-api.jup.ag")) throw new Error("lite-api.jup.ag was shut down");
    if (this.opts.fetchImpl) return this.opts.fetchImpl(url, init);
    return fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }) as Promise<FetchResponse>;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function stringField(value: unknown, key: string): string | null {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === "string" && field !== "" ? field : null;
}

function numberField(value: unknown, key: string): number | null {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === "number" && Number.isFinite(field) ? field : null;
}
