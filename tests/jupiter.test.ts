import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { Desk } from "../src/engine/desk.js";
import { buildReplaySnapshot, REPLAY_MINT } from "../src/engine/replay.js";
import { LeakyBucket } from "../src/gmgn/limiter.js";
import { fromSmallest, slippageBps } from "../src/jupiter/amounts.js";
import { JupiterClient, type JupiterFetch } from "../src/jupiter/client.js";
import { SolanaWallet } from "../src/jupiter/wallet.js";
import type { MarketSource } from "../src/market/source.js";
import { Store } from "../src/store/db.js";
import { SOL_MINT } from "../src/util.js";

describe("jupiter amounts and wallet", () => {
  it("converts smallest units without treating them as a price", () => {
    expect(fromSmallest("5000000", 6)).toBe(5);
    expect(slippageBps(15)).toBe(1500);
  });

  it("signs a versioned transaction locally and does not echo the secret", () => {
    const keypair = Keypair.generate();
    const secret = bs58.encode(keypair.secretKey);
    const wallet = SolanaWallet.fromBase58(secret);
    expect(wallet.publicKey).toBe(keypair.publicKey.toBase58());
    const message = new TransactionMessage({
      payerKey: keypair.publicKey,
      recentBlockhash: "11111111111111111111111111111111",
      instructions: [SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: keypair.publicKey, lamports: 1 })],
    }).compileToV0Message();
    const unsigned = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
    const signed = wallet.sign(unsigned);
    expect(signed).not.toBe(unsigned);
    expect(signed.includes(secret)).toBe(false);
    expect(JSON.stringify(wallet).includes(secret)).toBe(false);
  });
});

describe("jupiter client", () => {
  it("quotes on api.jup.ag without a taker and refuses the retired host", async () => {
    const calls: string[] = [];
    const fetchImpl: JupiterFetch = async (url) => {
      calls.push(url);
      return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ inAmount: "100000000", outAmount: "11680143", transaction: null, requestId: "quote-1", router: "metis", feeBps: 2 }) };
    };
    const client = new JupiterClient({
      fetchImpl,
      orderBucket: new LeakyBucket({ rate: 10, capacity: 5, now: () => 0, sleep: async () => undefined }),
    });
    const order = await client.quote({ inputMint: SOL_MINT, outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: "100000000", slippageBps: 1500 });
    expect(order?.outAmount).toBe("11680143");
    expect(calls[0]).toContain("https://api.jup.ag/swap/v2/order");
    expect(calls[0]).toContain("slippageBps=1500");
    expect(calls[0]).not.toContain("taker=");
    expect(calls[0]).not.toContain("lite-api.jup.ag");
    expect(() => new JupiterClient({ host: "https://lite-api.jup.ag/swap/v2" })).toThrow(/shut down/);
  });

  it("executes a signed order and keeps the secret out of the request", async () => {
    const keypair = Keypair.generate();
    const secret = bs58.encode(keypair.secretKey);
    const wallet = SolanaWallet.fromBase58(secret);
    const message = new TransactionMessage({
      payerKey: keypair.publicKey,
      recentBlockhash: "11111111111111111111111111111111",
      instructions: [SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: keypair.publicKey, lamports: 1 })],
    }).compileToV0Message();
    const unsigned = Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
    let executeBody = "";
    const fetchImpl: JupiterFetch = async (url, init) => {
      if (init.method === "POST" && url.endsWith("/execute")) {
        executeBody = init.body ?? "";
        return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ status: "Success", signature: "sig123", code: 0, inputAmountResult: "100000000", outputAmountResult: "5000000" }) };
      }
      expect(url).toContain(`taker=${wallet.publicKey}`);
      return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ transaction: unsigned, requestId: "req-9", inAmount: "100000000", outAmount: "5000000" }) };
    };
    const client = new JupiterClient({
      wallet,
      fetchImpl,
      confirm: async () => "confirmed",
      orderBucket: new LeakyBucket({ rate: 10, capacity: 5, now: () => 0, sleep: async () => undefined }),
      executeBucket: new LeakyBucket({ rate: 10, capacity: 5, now: () => 0, sleep: async () => undefined }),
    });
    const result = await client.executeSwap({ inputMint: SOL_MINT, outputMint: "Mint", amount: "100000000", slippageBps: 1500 });
    const body = JSON.parse(executeBody) as { signedTransaction: string; requestId: string };
    expect(body.requestId).toBe("req-9");
    expect(body.signedTransaction).not.toBe(unsigned);
    expect(executeBody.includes(secret)).toBe(false);
    expect(result.status).toBe("Success");
    expect(result.confirmation).toBe("confirmed");
    expect(result.signature).toBe("sig123");
  });
});

describe("paper fills from a jupiter quote", () => {
  it("uses outAmount and does not send a taker", async () => {
    const calls: string[] = [];
    const fetchImpl: JupiterFetch = async (url) => {
      calls.push(url);
      return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ inAmount: "52993000", outAmount: "5000000", transaction: null, requestId: "paper" }) };
    };
    const jupiter = new JupiterClient({
      fetchImpl,
      orderBucket: new LeakyBucket({ rate: 10, capacity: 5, now: () => 0, sleep: async () => undefined }),
    });
    const config = loadConfig({ TRADING_MODE: "live", ALLOW_LIVE_TRADING: "false" });
    expect(config.mode).toBe("paper");
    expect(config.executor).toBe("jupiter");
    const store = new Store(":memory:");
    const snapshot = buildReplaySnapshot(0, 1_700_000_000_000);
    const source: MarketSource = {
      kind: "replay",
      getSnapshot: () => Promise.resolve(snapshot),
      getPrice: () => Promise.resolve({ priceUsd: snapshot.priceUsd, symbol: snapshot.symbol, solPriceUsd: snapshot.solPriceUsd }),
      discover: () => Promise.resolve([]),
    };
    const desk = new Desk(store, source, config, null, () => 1_700_000_000_000, jupiter);
    await desk.scan(REPLAY_MINT);
    const state = desk.state();
    expect(state.decision?.action).toBe("BUY");
    expect(state.positions[0]?.qty).toBe(5);
    expect(state.logs.some((row) => row.en.includes("jupiter-quote"))).toBe(true);
    expect(calls[0]).toContain("Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB");
    expect(calls[0]).not.toContain("taker=");
    expect(calls.some((url) => url.includes("So11111111111111111111111111111111111111112"))).toBe(false);
    store.close();
  });
});
