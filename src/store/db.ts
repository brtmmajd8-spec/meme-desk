import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Mode, PaperAccount, Position } from "../types.js";
import { utcDayKey } from "../util.js";

export interface LogRow {
  id: number;
  ts: number;
  level: string;
  en: string;
  ar: string;
}

export interface PendingRow {
  id: string;
  ts: number;
  token: string;
  symbol: string;
  side: string;
  usdtAmount: number | null;
  rationaleEn: string;
  rationaleAr: string;
  payload: string;
  status: string;
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS paper (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        balance_usdt REAL NOT NULL,
        day_key TEXT NOT NULL,
        day_pnl_usdt REAL NOT NULL
      );
      CREATE TABLE IF NOT EXISTS watchlist (
        address TEXT PRIMARY KEY,
        symbol TEXT,
        added_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS positions (
        id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        token TEXT NOT NULL,
        symbol TEXT NOT NULL,
        qty REAL,
        decimals INTEGER,
        entry_price_usd REAL,
        usdt_spent REAL,
        opened_at INTEGER NOT NULL,
        stop_loss_pct REAL NOT NULL,
        take_profit_pct REAL NOT NULL,
        status TEXT NOT NULL,
        last_price_usd REAL,
        closed_at INTEGER,
        exit_price_usd REAL,
        realized_pnl_usdt REAL,
        order_id TEXT,
        tx_hash TEXT
      );
      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        token TEXT NOT NULL,
        symbol TEXT NOT NULL,
        action TEXT NOT NULL,
        score REAL,
        convergence REAL,
        rationale_en TEXT NOT NULL,
        rationale_ar TEXT NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        level TEXT NOT NULL,
        en TEXT NOT NULL,
        ar TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending (
        id TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        token TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        usdt_amount REAL,
        rationale_en TEXT NOT NULL,
        rationale_ar TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cooldowns (
        token TEXT PRIMARY KEY,
        until_ts INTEGER NOT NULL
      );
    `);
    for (const sql of [
      "ALTER TABLE positions ADD COLUMN peak_price_usd REAL",
      "ALTER TABLE positions ADD COLUMN trail_pct REAL",
      "ALTER TABLE positions ADD COLUMN trail_arm_pct REAL",
      "ALTER TABLE positions ADD COLUMN max_hold_sec INTEGER",
    ]) {
      try { this.db.exec(sql); } catch { /* column already exists */ }
    }
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* already closed */ }
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? String(row.value) : null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  ensurePaper(startingUsdt: number, now: number): PaperAccount {
    const existing = this.db.prepare("SELECT balance_usdt, day_key, day_pnl_usdt FROM paper WHERE id = 1").get();
    const today = utcDayKey(now);
    if (!existing) {
      this.db.prepare("INSERT INTO paper(id, balance_usdt, day_key, day_pnl_usdt) VALUES(1, ?, ?, 0)").run(startingUsdt, today);
      return { balanceUsdt: startingUsdt, dayKey: today, dayPnlUsdt: 0 };
    }
    let dayPnl = Number(existing.day_pnl_usdt);
    let dayKey = String(existing.day_key);
    if (dayKey !== today) {
      dayKey = today;
      dayPnl = 0;
      this.db.prepare("UPDATE paper SET day_key = ?, day_pnl_usdt = 0 WHERE id = 1").run(today);
    }
    return { balanceUsdt: Number(existing.balance_usdt), dayKey, dayPnlUsdt: dayPnl };
  }

  savePaper(account: PaperAccount): void {
    this.db.prepare("UPDATE paper SET balance_usdt = ?, day_key = ?, day_pnl_usdt = ? WHERE id = 1").run(account.balanceUsdt, account.dayKey, account.dayPnlUsdt);
  }

  /** starting cash − open cost + realized PnL. Fixes a balance that lost a concurrent debit. */
  reconcilePaper(startingUsdt: number, now: number): { before: number; after: number; drift: number } {
    const before = this.ensurePaper(startingUsdt, now).balanceUsdt;
    const positions = this.listPositions().filter((row) => row.mode === "paper");
    const openSpent = positions.filter((row) => row.status === "open").reduce((sum, row) => sum + (row.usdtSpent ?? 0), 0);
    const realized = positions.filter((row) => row.status === "closed").reduce((sum, row) => sum + (row.realizedPnlUsdt ?? 0), 0);
    const after = Math.round((startingUsdt - openSpent + realized) * 1e9) / 1e9;
    const drift = Math.round((before - after) * 1e9) / 1e9;
    if (Math.abs(drift) > 1e-6) {
      const current = this.ensurePaper(startingUsdt, now);
      this.savePaper({ ...current, balanceUsdt: after });
    }
    return { before, after, drift };
  }

  listWatch(): Array<{ address: string; symbol: string | null }> {
    return this.db.prepare("SELECT address, symbol FROM watchlist ORDER BY added_at ASC").all().map((row) => ({
      address: String(row.address),
      symbol: row.symbol == null ? null : String(row.symbol),
    }));
  }

  addWatch(address: string, symbol: string | null, now: number): void {
    this.db.prepare("INSERT INTO watchlist(address, symbol, added_at) VALUES(?, ?, ?) ON CONFLICT(address) DO UPDATE SET symbol = COALESCE(excluded.symbol, watchlist.symbol)").run(address, symbol, now);
  }

  removeWatch(address: string): void {
    this.db.prepare("DELETE FROM watchlist WHERE address = ?").run(address);
  }

  upsertPosition(position: Position): void {
    this.db.prepare(`INSERT INTO positions(
      id, mode, token, symbol, qty, decimals, entry_price_usd, usdt_spent, opened_at, stop_loss_pct, take_profit_pct,
      status, last_price_usd, closed_at, exit_price_usd, realized_pnl_usdt, order_id, tx_hash,
      peak_price_usd, trail_pct, trail_arm_pct, max_hold_sec
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      qty = excluded.qty, status = excluded.status, last_price_usd = excluded.last_price_usd,
      closed_at = excluded.closed_at, exit_price_usd = excluded.exit_price_usd,
      realized_pnl_usdt = excluded.realized_pnl_usdt, order_id = excluded.order_id, tx_hash = excluded.tx_hash,
      peak_price_usd = excluded.peak_price_usd, trail_pct = excluded.trail_pct,
      trail_arm_pct = excluded.trail_arm_pct, max_hold_sec = excluded.max_hold_sec
    `).run(
      position.id, position.mode, position.token, position.symbol, position.qty, position.decimals,
      position.entryPriceUsd, position.usdtSpent, position.openedAt, position.stopLossPct, position.takeProfitPct,
      position.status, position.lastPriceUsd, position.closedAt, position.exitPriceUsd, position.realizedPnlUsdt,
      position.orderId, position.txHash, position.peakPriceUsd, position.trailPct, position.trailArmPct, position.maxHoldSec,
    );
  }

  listPositions(status?: Position["status"]): Position[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM positions WHERE status = ? ORDER BY opened_at DESC").all(status)
      : this.db.prepare("SELECT * FROM positions ORDER BY opened_at DESC").all();
    return rows.map(mapPosition);
  }

  openPositions(mode: Mode): Position[] {
    return this.db.prepare("SELECT * FROM positions WHERE status = 'open' AND mode = ? ORDER BY opened_at ASC").all(mode).map(mapPosition);
  }

  addDecision(row: {
    id: string; ts: number; token: string; symbol: string; action: string; score: number | null;
    convergence: number | null; rationaleEn: string; rationaleAr: string; payload: string;
  }): void {
    this.db.prepare("INSERT INTO decisions(id, ts, token, symbol, action, score, convergence, rationale_en, rationale_ar, payload) VALUES(?,?,?,?,?,?,?,?,?,?)").run(
      row.id, row.ts, row.token, row.symbol, row.action, row.score, row.convergence, row.rationaleEn, row.rationaleAr, row.payload,
    );
  }

  recentDecisions(limit = 30): Array<Record<string, unknown>> {
    return this.db.prepare("SELECT * FROM decisions ORDER BY ts DESC LIMIT ?").all(limit);
  }

  pruneDecisions(keep = 500): void {
    this.db.prepare("DELETE FROM decisions WHERE id NOT IN (SELECT id FROM decisions ORDER BY ts DESC LIMIT ?)").run(keep);
  }

  log(level: string, en: string, ar: string, ts: number): void {
    this.db.prepare("INSERT INTO logs(ts, level, en, ar) VALUES(?,?,?,?)").run(ts, level, en, ar);
    this.db.prepare("DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY id DESC LIMIT 400)").run();
  }

  recentLogs(limit = 80): LogRow[] {
    return this.db.prepare("SELECT id, ts, level, en, ar FROM logs ORDER BY id DESC LIMIT ?").all(limit).map((row) => ({
      id: Number(row.id),
      ts: Number(row.ts),
      level: String(row.level),
      en: String(row.en),
      ar: String(row.ar),
    }));
  }

  addPending(row: PendingRow): void {
    this.db.prepare("INSERT INTO pending(id, ts, token, symbol, side, usdt_amount, rationale_en, rationale_ar, payload, status) VALUES(?,?,?,?,?,?,?,?,?,?)").run(
      row.id, row.ts, row.token, row.symbol, row.side, row.usdtAmount, row.rationaleEn, row.rationaleAr, row.payload, row.status,
    );
  }

  listPending(): PendingRow[] {
    return this.db.prepare("SELECT * FROM pending WHERE status = 'pending' ORDER BY ts DESC").all().map(mapPending);
  }

  getPending(id: string): PendingRow | null {
    const row = this.db.prepare("SELECT * FROM pending WHERE id = ?").get(id);
    return row ? mapPending(row) : null;
  }

  setPendingStatus(id: string, status: string): void {
    this.db.prepare("UPDATE pending SET status = ? WHERE id = ?").run(status, id);
  }

  getCooldown(token: string): number | null {
    const row = this.db.prepare("SELECT until_ts FROM cooldowns WHERE token = ?").get(token);
    return row ? Number(row.until_ts) : null;
  }

  setCooldown(token: string, until: number): void {
    this.db.prepare("INSERT INTO cooldowns(token, until_ts) VALUES(?, ?) ON CONFLICT(token) DO UPDATE SET until_ts = excluded.until_ts").run(token, until);
  }
}

function mapPosition(row: Record<string, unknown>): Position {
  return {
    id: String(row.id),
    mode: row.mode as Mode,
    token: String(row.token),
    symbol: String(row.symbol),
    qty: row.qty == null ? null : Number(row.qty),
    decimals: row.decimals == null ? null : Number(row.decimals),
    entryPriceUsd: row.entry_price_usd == null ? null : Number(row.entry_price_usd),
    usdtSpent: row.usdt_spent == null ? null : Number(row.usdt_spent),
    openedAt: Number(row.opened_at),
    stopLossPct: Number(row.stop_loss_pct),
    takeProfitPct: Number(row.take_profit_pct),
    status: row.status as Position["status"],
    lastPriceUsd: row.last_price_usd == null ? null : Number(row.last_price_usd),
    closedAt: row.closed_at == null ? null : Number(row.closed_at),
    exitPriceUsd: row.exit_price_usd == null ? null : Number(row.exit_price_usd),
    realizedPnlUsdt: row.realized_pnl_usdt == null ? null : Number(row.realized_pnl_usdt),
    orderId: row.order_id == null ? null : String(row.order_id),
    txHash: row.tx_hash == null ? null : String(row.tx_hash),
    peakPriceUsd: row.peak_price_usd == null ? null : Number(row.peak_price_usd),
    trailPct: row.trail_pct == null ? null : Number(row.trail_pct),
    trailArmPct: row.trail_arm_pct == null ? null : Number(row.trail_arm_pct),
    maxHoldSec: row.max_hold_sec == null ? null : Number(row.max_hold_sec),
  };
}

function mapPending(row: Record<string, unknown>): PendingRow {
  return {
    id: String(row.id),
    ts: Number(row.ts),
    token: String(row.token),
    symbol: String(row.symbol),
    side: String(row.side),
    usdtAmount: row.usdt_amount == null ? null : Number(row.usdt_amount),
    rationaleEn: String(row.rationale_en),
    rationaleAr: String(row.rationale_ar),
    payload: String(row.payload),
    status: String(row.status),
  };
}
