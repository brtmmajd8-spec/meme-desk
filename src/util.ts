export function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo <= 0 && hi >= 0 ? 0 : lo;
  return Math.min(hi, Math.max(lo, value));
}

export function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function redact(text: string, secrets: Array<string | null | undefined>): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 6) continue;
    out = out.split(secret).join("[redacted]");
  }
  return out;
}

export function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function yesNo(value: unknown): boolean | null {
  if (value === true || value === "yes" || value === "true" || value === "YES") return true;
  if (value === false || value === "no" || value === "false" || value === "NO") return false;
  return null;
}

/** SOL mint used by GMGN. The last character is 2, not 1. */
export const SOL_MINT = "So11111111111111111111111111111111111111112";

export function solToLamports(sol: number): string {
  if (!Number.isFinite(sol) || sol <= 0) throw new Error("SOL amount must be positive");
  const lamports = Math.round(sol * 1_000_000_000);
  if (!Number.isSafeInteger(lamports) || lamports <= 0) throw new Error("SOL amount is out of range");
  return String(lamports);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
