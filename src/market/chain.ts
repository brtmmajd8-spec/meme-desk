import { asRecord, num } from "../util.js";

export interface ChainMint {
  decimals: number | null;
  supplyRaw: string | null;
  renouncedMint: boolean | null;
  renouncedFreeze: boolean | null;
  top10: number | null;
}

export function parseTokenSupply(payload: unknown): { decimals: number | null; supplyRaw: string | null } {
  const value = asRecord(asRecord(asRecord(payload)?.result)?.value);
  const decimals = num(value?.decimals);
  const amount = value?.amount;
  return {
    decimals: decimals == null ? null : Math.round(decimals),
    supplyRaw: typeof amount === "string" ? amount : amount == null ? null : String(amount),
  };
}

export function parseMintAccount(payload: unknown): Pick<ChainMint, "decimals" | "supplyRaw" | "renouncedMint" | "renouncedFreeze"> {
  const value = asRecord(asRecord(asRecord(payload)?.result)?.value);
  const info = asRecord(asRecord(asRecord(value?.data)?.parsed)?.info);
  if (!info) return { decimals: null, supplyRaw: null, renouncedMint: null, renouncedFreeze: null };
  const decimals = num(info.decimals);
  const supply = info.supply;
  return {
    decimals: decimals == null ? null : Math.round(decimals),
    supplyRaw: typeof supply === "string" ? supply : supply == null ? null : String(supply),
    renouncedMint: "mintAuthority" in info ? info.mintAuthority == null : null,
    renouncedFreeze: "freezeAuthority" in info ? info.freezeAuthority == null : null,
  };
}

export function parseLargestAccounts(payload: unknown): Array<{ address: string; amount: bigint; uiAmount: number | null }> {
  const value = asRecord(asRecord(payload)?.result)?.value;
  if (!Array.isArray(value)) return [];
  const rows = [];
  for (const row of value) {
    const record = asRecord(row);
    const address = typeof record?.address === "string" ? record.address : null;
    const amount = typeof record?.amount === "string" ? record.amount : null;
    if (!address || amount == null) continue;
    try {
      rows.push({ address, amount: BigInt(amount), uiAmount: num(record?.uiAmount) });
    } catch {
      continue;
    }
  }
  return rows;
}

/** Top-10 share of supply, skipping the pool vault when its size matches the DEX reserve. */
export function top10Share(accounts: Array<{ uiAmount: number | null; amount: bigint }>, supplyRaw: string | null, poolBaseUi: number | null): number | null {
  if (!supplyRaw) return null;
  let supply: bigint;
  try { supply = BigInt(supplyRaw); } catch { return null; }
  if (supply <= 0n) return null;
  const ranked = [...accounts].sort((a, b) => (a.amount > b.amount ? -1 : 1));
  const filtered = ranked.filter((row) => {
    if (poolBaseUi == null || poolBaseUi <= 0 || row.uiAmount == null) return true;
    const gap = Math.abs(row.uiAmount - poolBaseUi) / poolBaseUi;
    return gap > 0.02;
  });
  const top = filtered.slice(0, 10);
  if (!top.length) return null;
  const held = top.reduce((sum, row) => sum + row.amount, 0n);
  return Number(held) / Number(supply);
}
