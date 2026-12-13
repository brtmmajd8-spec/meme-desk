/** Solana USDT (SPL). Paper buys spend this mint and paper sells return to it. */
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** Solana USDC. Used only when a direct USDT Jupiter quote is missing. */
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const STABLE_DECIMALS = 6;

/**
 * Migration from the SOL paper book on 2026-12-13.
 * Equity carried over was 1.99 SOL. The SOL/USD rate is the DexScreener
 * SOL/USDC priceUsd at that time (57.74). Caps that were 0.1 SOL and 0.3 SOL
 * use the same rate. All three are rounded to a whole USDT.
 */
export const MIGRATION_SOL_EQUITY = 1.99;
export const MIGRATION_SOL_USD = 57.74;
export const PAPER_STARTING_USDT = Math.round(MIGRATION_SOL_EQUITY * MIGRATION_SOL_USD);
export const MAX_PER_TRADE_USDT = Math.round(0.1 * MIGRATION_SOL_USD);
export const DAILY_LOSS_LIMIT_USDT = Math.round(0.3 * MIGRATION_SOL_USD);
