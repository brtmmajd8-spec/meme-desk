export function fromSmallest(amount: string, decimals: number): number {
  const raw = BigInt(amount);
  if (raw < 0n) throw new Error("amount is negative");
  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const fraction = raw % scale;
  return Number(whole) + Number(fraction) / Number(scale);
}

export function toSmallest(amount: number, decimals: number): string {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("amount must be positive");
  const scaled = Math.round(amount * 10 ** decimals);
  if (!Number.isSafeInteger(scaled) || scaled <= 0) throw new Error("amount is out of range");
  return String(scaled);
}

export function slippageBps(percent: number): number {
  const bps = Math.round(percent * 100);
  return Math.min(10_000, Math.max(1, bps));
}
