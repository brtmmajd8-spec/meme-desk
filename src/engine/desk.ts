import crypto from "node:crypto";
import type { AppConfig } from "../config.js";
import { decide, protectiveExit, type Decision } from "../decision/decide.js";
import { GmgnClient } from "../gmgn/client.js";
import { text } from "../i18n/text.js";
import { MEME_PICKS } from "../market/picks.js";
import type { MarketSource } from "../market/source.js";
import { Store } from "../store/db.js";
import type { Action, MarketSnapshot, Mode, Position, Reason } from "../types.js";
import { fromSmallest, slippageBps, toSmallest } from "../jupiter/amounts.js";
import type { JupiterClient } from "../jupiter/client.js";
import { STABLE_DECIMALS, USDC_MINT, USDT_MINT } from "../money.js";
import { redact, round, solToLamports, SOL_MINT, utcDayKey } from "../util.js";

export interface PublicState {
  now: number;
  dataSource: string;
  mode: Mode;
  killSwitch: boolean;
  allowLive: boolean;
  hasApiKey: boolean;
  hasPrivateKey: boolean;
  hasWallet: boolean;
  executor: "jupiter" | "gmgn";
  wallet: string | null;
  walletSol: number | null;
  plan: string;
  host: string;
  /** Paper cash, size, and PnL are USDT. */
  quote: "USDT";
  limits: AppConfig["limits"];
  weights: AppConfig["weights"];
  paper: { balanceUsdt: number; equityUsdt: number | null; equityComplete: boolean; dayPnlUsdt: number; startingUsdt: number } | null;
  totalSignals: number;
  signalsPerSec: number;
  convergence: number | null;
  dropped: string[];
  decision: {
    action: Action;
    score: number | null;
    convergence: number | null;
    token: string | null;
    symbol: string | null;
    priceUsd: number | null;
    rationaleEn: string;
    rationaleAr: string;
    suppressed: Action | null;
  } | null;
  verdicts: Array<{
    id: string;
    available: boolean;
    score: number;
    confidence: number;
    veto: boolean;
    blocksBuy: boolean;
    reasons: Array<{ en: string; ar: string }>;
  }>;
  chips: Array<{ id: string; score: number; confidence: number; available: boolean }>;
  candles: MarketSnapshot["candles"];
  positions: Array<{
    id: string;
    symbol: string;
    token: string;
    qty: number | null;
    entryPriceUsd: number | null;
    lastPriceUsd: number | null;
    pnlUsdt: number | null;
    pnlPct: number | null;
    mode: string;
    usdtSpent: number | null;
    stopLossPct: number;
    takeProfitPct: number;
    status: string;
  }>;
  pending: Array<{ id: string; symbol: string; token: string; side: string; usdtAmount: number | null; rationaleEn: string; rationaleAr: string; createdAt: number }>;
  logs: Array<{ id: number; ts: number; level: string; en: string; ar: string }>;
  watchlist: Array<{ address: string; symbol: string | null }>;
  discovered: Array<{ address: string; symbol: string | null }>;
  picks: Array<{ symbol: string; name: string; mint: string }>;
  decisions: Array<{ ts: number; token: string; symbol: string; action: string; score: number | null; rationaleEn: string; rationaleAr: string }>;
  manualWarning: { en: string; ar: string } | null;
  autoTrade: boolean;
  universe: number;
  scannedPerMinute: number;
  passedFilters: number;
  feed: Array<{ ts: number; symbol: string; token: string; action: string; score: number; priceUsd: number | null }>;
  history: Array<{ id: string; symbol: string; token: string; realizedPnlUsdt: number | null; closedAt: number | null; usdtSpent: number | null }>;
  stats: { winRate: number | null; avgWin: number | null; avgLoss: number | null; totalPnl: number; closed: number; curve: Array<{ t: number; equity: number }> };
  lastError: { en: string; ar: string } | null;
  notes: Array<{ en: string; ar: string }>;
}

export class Desk {
  private cursor = 0;
  private discovered: Array<{ address: string; symbol: string | null }> = [];
  private ticks = 0;
  private signalEvents: Array<{ t: number; n: number }> = [];
  private totalSignals = 0;
  private last: PublicState["decision"] = null;
  private lastVerdicts: PublicState["verdicts"] = [];
  private lastChips: PublicState["chips"] = [];
  private lastCandles: MarketSnapshot["candles"] = [];
  private lastDropped: string[] = [];
  private lastConvergence: number | null = null;
  private lastError: { en: string; ar: string } | null = null;
  private manualWarning: { en: string; ar: string } | null = null;
  private lastNotes: Reason[] = [];
  private busy = false;
  private walletSol: number | null = null;
  private walletSolAt = 0;
  autoTrade = true;
  private feed: Array<{ ts: number; symbol: string; token: string; action: string; score: number; priceUsd: number | null }> = [];
  private scannedAt: number[] = [];
  private universe = new Set<string>();
  private seenUniverse = 0;
  private passedFilters = 0;
  private listeners = new Set<() => void>();

  constructor(
    private readonly store: Store,
    private readonly source: MarketSource,
    readonly config: AppConfig,
    private readonly gmgn: GmgnClient | null,
    private readonly now: () => number = Date.now,
    private readonly jupiter: JupiterClient | null = null,
  ) {
    this.restoreSettings();
    this.store.ensurePaper(config.paperStartingUsdt, this.now());
    const drift = this.store.reconcilePaper(config.paperStartingUsdt, this.now());
    if (Math.abs(drift.drift) > 1e-6) {
      this.say("warn", `Paper cash drifted by ${drift.drift} USDT. Reset from ${drift.before} to ${drift.after}.`, `انحرف الرصيد الورقي بمقدار ${drift.drift} USDT. أُعيد من ${drift.before} إلى ${drift.after}.`);
    }
  }

  private restoreSettings(): void {
    const raw = this.store.getSetting("runtime");
    if (!raw) return;
    try {
      const saved = JSON.parse(raw) as Partial<Pick<AppConfig, "mode" | "killSwitch" | "limits" | "weights">> & { autoTrade?: boolean };
      if (saved.limits) this.config.limits = { ...this.config.limits, ...saved.limits };
      if (saved.weights) this.config.weights = { ...this.config.weights, ...saved.weights };
      if (typeof saved.autoTrade === "boolean") this.autoTrade = saved.autoTrade;
      if (saved.killSwitch === true) this.config.killSwitch = true;
      if (saved.mode === "paper" || saved.mode === "approve" || saved.mode === "live") {
        if (saved.mode === "paper" || this.canUse(saved.mode)) this.config.mode = saved.mode;
      }
    } catch {
      this.store.log("warn", "Saved settings were ignored.", "تم تجاهل الإعدادات المحفوظة.", this.now());
    }
  }

  private persist(): void {
    this.store.setSetting("runtime", JSON.stringify({
      mode: this.config.mode,
      autoTrade: this.autoTrade,
      killSwitch: this.config.killSwitch,
      limits: this.config.limits,
      weights: this.config.weights,
    }));
  }

  private canUse(mode: Mode): boolean {
    if (mode === "paper") return true;
    if (this.config.paperOnly) return false;
    if (this.config.executor === "gmgn") {
      if (!this.config.apiKey || !this.gmgn) return false;
      if (mode === "live") return this.config.allowLive && !!this.config.privateKeyPem && !!this.config.wallet;
      return true;
    }
    if (!this.jupiter?.wallet) return false;
    if (mode === "live") return this.config.allowLive;
    return true;
  }

  private secrets(): string[] {
    return [this.config.apiKey, this.config.privateKeyPem, this.config.llm.apiKey, this.config.dashboardToken, this.config.dashboardPassword, ...(this.jupiter?.redactions() ?? [])].filter((value): value is string => !!value);
  }

  private say(level: string, en: string, ar: string): void {
    this.store.log(level, redact(en, this.secrets()), redact(ar, this.secrets()), this.now());
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.refreshWalletSol();
      await this.markAndExit();
      this.ticks += 1;
      if (this.ticks % 5 === 1) {
        try {
          this.discovered = await this.source.discover();
          for (const row of this.discovered) this.universe.add(row.address);
          const stats = this.source.discoveryStats?.();
          this.passedFilters = stats?.passed ?? this.discovered.length;
          this.seenUniverse = Math.max(this.seenUniverse, stats?.seen ?? 0, this.universe.size);
        } catch (error) {
          this.noteError(error);
        }
      }
      const address = this.nextAddress();
      if (!address) {
        this.say("info", "No token queued. Add a mint, or wait for the DexScreener boost list.", "لا يوجد رمز في الطابور. أضف عنوانًا، أو انتظر قائمة DexScreener.");
        return;
      }
      await this.scan(address);
    } finally {
      this.busy = false;
    }
  }

  private nextAddress(): string | null {
    if (this.discovered.length) {
      const row = this.discovered[this.cursor % this.discovered.length]!;
      this.cursor += 1;
      return row.address;
    }
    const watch = this.store.listWatch();
    if (watch.length) {
      const row = watch[this.cursor % watch.length]!;
      this.cursor += 1;
      return row.address;
    }
    return null;
  }

  async openPaper(mint: string, sizeUsdt: number): Promise<{ ok: boolean; status: number; warning: { en: string; ar: string } | null }> {
    if (this.config.mode !== "paper") {
      return { ok: false, status: 403, warning: { en: "Manual positions are paper-only.", ar: "فتح المركز اليدوي متاح في الوضع الورقي فقط." } };
    }
    const analyzed = await this.analyze(mint);
    if (!analyzed) return { ok: false, status: 400, warning: { en: "No market snapshot for that mint.", ar: "لا توجد بيانات سوق لهذا الرمز." } };
    const paper = this.store.ensurePaper(this.config.paperStartingUsdt, this.now());
    const cap = this.config.limits.maxPerTradeUsdt;
    const requested = Number.isFinite(sizeUsdt) && sizeUsdt > 0 ? sizeUsdt : cap;
    const spent = Math.min(requested, cap, paper.balanceUsdt);
    const notes: string[] = [];
    const notesAr: string[] = [];
    if (requested > cap) {
      notes.push(`Size was capped at ${cap} USDT.`);
      notesAr.push(`تم قص الحجم إلى ${cap} USDT.`);
    }
    if (analyzed.decision.action !== "BUY") {
      notes.push(`The desk would ${analyzed.decision.action}. This paper position is opened anyway.`);
      notesAr.push(`قرار المكتب ${analyzed.decision.action}. يُفتح المركز الورقي رغم ذلك.`);
    }
    if (spent < 0.01) {
      return { ok: false, status: 400, warning: { en: "Paper balance is below 0.01 USDT.", ar: "الرصيد الورقي أقل من 0.01 USDT." } };
    }
    const gate = await this.enqueue(async () => {
      const open = this.store.openPositions("paper");
      if (open.length >= this.config.limits.maxOpenPositions) {
        return { ok: false as const, status: 409, warning: { en: `Already at ${this.config.limits.maxOpenPositions} open paper positions.`, ar: `بلغت الحد ${this.config.limits.maxOpenPositions} مراكز ورقية مفتوحة.` } };
      }
      const until = this.store.getCooldown(analyzed.snapshot.tokenAddress);
      if (until != null && until > this.now()) {
        return { ok: false as const, status: 429, warning: { en: "This token is still in cooldown.", ar: "هذا الرمز ما زال في فترة التبريد." } };
      }
      const filled = await this.fillPaperBuyUnlocked(analyzed.snapshot, spent);
      return { ok: filled, status: filled ? 200 : 502, warning: null as { en: string; ar: string } | null };
    });
    if (!gate.ok) {
      const warning = gate.warning ?? { en: "Jupiter quote did not return a paper fill.", ar: "تسعيرة Jupiter لم تُرجع تنفيذًا ورقيًا." };
      return { ok: false, status: gate.status, warning };
    }
    const warning = notes.length ? { en: notes.join(" "), ar: notesAr.join(" ") } : null;
    this.manualWarning = warning;
    if (warning) this.say("warn", warning.en, warning.ar);
    this.emit();
    return { ok: true, status: 200, warning };
  }

  async closePaper(id: string): Promise<{ ok: boolean; status: number; warning: { en: string; ar: string } | null }> {
    if (this.config.mode !== "paper") {
      return { ok: false, status: 403, warning: { en: "Paper close is only available in paper mode.", ar: "إغلاق المركز الورقي متاح في الوضع الورقي فقط." } };
    }
    const position = this.store.listPositions().find((row) => row.id === id && row.mode === "paper" && row.status === "open");
    if (!position) return { ok: false, status: 404, warning: { en: "Open paper position not found.", ar: "لا يوجد مركز ورقي مفتوح بهذا المعرف." } };
    const mark = await this.source.getPrice(position.token).catch(() => ({ priceUsd: position.lastPriceUsd, symbol: position.symbol, solPriceUsd: null }));
    await this.enqueue(() => this.closePosition(position, mark.priceUsd, mark.solPriceUsd, "manual"));
    this.emit();
    return { ok: true, status: 200, warning: null };
  }

  async preview(address: string): Promise<void> {
    await this.analyze(address);
    this.emit();
  }

  async scan(address: string): Promise<void> {
    const analyzed = await this.analyze(address);
    if (!analyzed) return;
    if (this.autoTrade && analyzed.decision.action === "BUY") await this.buy(analyzed.snapshot, analyzed.decision.sizeUsdt);
    if (this.autoTrade && analyzed.decision.action === "SELL") await this.sell(analyzed.snapshot, "signal");
    this.emit();
  }

  private async analyze(address: string): Promise<{ snapshot: MarketSnapshot; decision: Decision } | null> {
    const now = this.now();
    let snapshot: MarketSnapshot;
    try {
      snapshot = await this.source.getSnapshot(address);
    } catch (error) {
      this.noteError(error);
      return null;
    }
    this.lastNotes = snapshot.notes;
    this.lastCandles = snapshot.candles;
    const paper = this.store.ensurePaper(this.config.paperStartingUsdt, now);
    const open = this.store.openPositions(this.config.mode === "live" ? "live" : "paper");
    const decision = decide({
      snapshot,
      weights: this.config.weights,
      limits: this.config.limits,
      mode: this.config.mode,
      killSwitch: this.config.killSwitch,
      balanceUsdt: this.config.mode === "paper" ? paper.balanceUsdt : null,
      openPositions: open,
      dayPnlUsdt: this.config.mode === "paper" ? paper.dayPnlUsdt : null,
      cooldownUntil: this.store.getCooldown(snapshot.tokenAddress),
      now,
    });
    const counted = decision.chips.filter((chip) => chip.available).length;
    this.totalSignals += counted;
    this.signalEvents.push({ t: now, n: counted });
    this.signalEvents = this.signalEvents.filter((event) => now - event.t <= 30_000);
    this.lastVerdicts = decision.verdicts.map((verdict) => ({
      id: verdict.id,
      available: verdict.available,
      score: verdict.score,
      confidence: verdict.confidence,
      veto: verdict.veto,
      blocksBuy: verdict.blocksBuy,
      reasons: verdict.reasons.map((reason) => ({ en: reason.en, ar: reason.ar })),
    }));
    this.lastChips = decision.chips.map((chip) => ({ ...chip }));
    this.lastDropped = decision.aggregate.dropped;
    this.lastConvergence = decision.convergence;
    this.last = {
      action: decision.action,
      score: decision.score,
      convergence: decision.convergence,
      token: snapshot.tokenAddress,
      symbol: snapshot.symbol,
      priceUsd: snapshot.priceUsd,
      rationaleEn: decision.rationaleEn,
      rationaleAr: decision.rationaleAr,
      suppressed: decision.suppressed,
    };
    this.store.addDecision({
      id: crypto.randomUUID(),
      ts: now,
      token: snapshot.tokenAddress,
      symbol: snapshot.symbol,
      action: decision.action,
      score: decision.score,
      convergence: decision.convergence,
      rationaleEn: decision.rationaleEn,
      rationaleAr: decision.rationaleAr,
      payload: JSON.stringify({ dropped: decision.aggregate.dropped, sizeUsdt: decision.sizeUsdt }),
    });
    this.say("info", decision.rationaleEn, decision.rationaleAr);
    this.noteScan(snapshot, decision.action, decision.score);
    return { snapshot, decision };
  }

  private noteScan(snapshot: MarketSnapshot, action: string, score: number): void {
    const now = this.now();
    this.scannedAt.push(now);
    this.scannedAt = this.scannedAt.filter((ts) => now - ts <= 60_000);
    this.universe.add(snapshot.tokenAddress);
    this.feed.unshift({ ts: now, symbol: snapshot.symbol, token: snapshot.tokenAddress, action, score, priceUsd: snapshot.priceUsd });
    this.feed = this.feed.slice(0, 60);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  setAutoTrade(enabled: boolean): void {
    this.autoTrade = enabled;
    this.persist();
    this.emit();
  }

  private async markAndExit(): Promise<void> {
    const mode: Mode = this.config.mode === "live" ? "live" : "paper";
    for (const position of this.store.openPositions(mode)) {
      try {
        const mark = await this.source.getPrice(position.token);
        if (mark.priceUsd == null) continue;
        position.lastPriceUsd = mark.priceUsd;
        position.peakPriceUsd = Math.max(position.peakPriceUsd ?? mark.priceUsd, mark.priceUsd);
        this.store.upsertPosition(position);
        if (this.config.killSwitch) continue;
        const exit = protectiveExit(position, mark.priceUsd, this.now());
        if (!exit) continue;
        const reason = exit.kind === "stop" ? text("stop_loss", { pct: round(exit.pct, 2) }) : text("take_profit", { pct: round(exit.pct, 2) });
        this.say("info", reason.en, reason.ar);
        await this.enqueue(() => this.closePosition(position, mark.priceUsd, mark.solPriceUsd, exit.kind));
      } catch (error) {
        this.noteError(error);
      }
    }
  }

  private async buy(snapshot: MarketSnapshot, usdtAmount: number): Promise<void> {
    if (this.config.mode === "approve") {
      this.store.addPending({
        id: crypto.randomUUID(),
        ts: this.now(),
        token: snapshot.tokenAddress,
        symbol: snapshot.symbol,
        side: "buy",
        usdtAmount,
        rationaleEn: this.last?.rationaleEn ?? "",
        rationaleAr: this.last?.rationaleAr ?? "",
        payload: JSON.stringify({ usdtAmount, priceUsd: snapshot.priceUsd, solPriceUsd: snapshot.solPriceUsd, decimals: snapshot.decimals }),
        status: "pending",
      });
      this.say("info", "Trade waiting for approval.", "الصفقة بانتظار الموافقة.");
      return;
    }
    if (this.config.mode === "live") {
      await this.liveBuy(snapshot, usdtAmount);
      return;
    }
    await this.fillPaperBuy(snapshot, usdtAmount);
  }

  private fillQueue: Promise<unknown> = Promise.resolve();

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.fillQueue.then(task, task);
    this.fillQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private fillPaperBuy(snapshot: MarketSnapshot, usdtAmount: number): Promise<boolean> {
    return this.enqueue(() => this.fillPaperBuyUnlocked(snapshot, usdtAmount));
  }

  private async fillPaperBuyUnlocked(snapshot: MarketSnapshot, usdtAmount: number): Promise<boolean> {
    const paper = this.store.ensurePaper(this.config.paperStartingUsdt, this.now());
    const slip = this.config.limits.maxSlippagePct / 100;
    const spent = Math.min(usdtAmount, paper.balanceUsdt);
    if (spent < 0.01) {
      this.say("warn", "Paper buy skipped: balance is below 0.01 USDT.", "تم تخطي الشراء الورقي: الرصيد أقل من 0.01 USDT.");
      return false;
    }
    const quoted = await this.quoteBuyQty(snapshot, spent);
    let qty = quoted?.qty ?? null;
    let fillSource = quoted?.source ?? "dexscreener";
    if (qty == null) {
      if (snapshot.priceUsd == null || snapshot.priceUsd <= 0) {
        this.say("warn", "Paper buy skipped: the USD price is missing.", "تم تخطي الشراء الورقي: سعر الدولار غير متوفر.");
        return false;
      }
      qty = (spent * (1 - slip)) / snapshot.priceUsd;
      fillSource = "dexscreener";
    }
    const opened = this.store.transaction(() => {
      const fresh = this.store.ensurePaper(this.config.paperStartingUsdt, this.now());
      if (fresh.balanceUsdt + 1e-9 < spent) return false;
      fresh.balanceUsdt = round(fresh.balanceUsdt - spent, 9);
      this.store.savePaper(fresh);
      this.store.upsertPosition({
      id: crypto.randomUUID(),
      mode: "paper",
      token: snapshot.tokenAddress,
      symbol: snapshot.symbol,
      qty,
      decimals: snapshot.decimals,
      entryPriceUsd: snapshot.priceUsd,
      usdtSpent: spent,
      openedAt: this.now(),
      stopLossPct: this.config.limits.stopLossPct,
      takeProfitPct: this.config.limits.takeProfitPct,
      status: "open",
      lastPriceUsd: snapshot.priceUsd,
      closedAt: null,
      exitPriceUsd: null,
      realizedPnlUsdt: null,
      orderId: null,
      txHash: null,
      peakPriceUsd: snapshot.priceUsd,
      trailPct: this.config.limits.trailStop ? this.config.limits.trailPct : null,
      trailArmPct: this.config.limits.trailStop ? this.config.limits.trailArmPct : null,
      maxHoldSec: this.config.limits.trailStop ? this.config.limits.maxHoldSec : null,
    });
      return true;
    });
    if (!opened) {
      this.say("warn", "Paper buy skipped: the balance changed before the fill.", "تم تخطي الشراء الورقي: تغيّر الرصيد قبل التنفيذ.");
      return false;
    }
    this.store.setCooldown(snapshot.tokenAddress, this.now() + this.config.limits.cooldownSec * 1000);
    const note = text("paper_fill", { side: "buy", source: fillSource });
    this.say("info", note.en, note.ar);
    return true;
  }

  private async sell(snapshot: MarketSnapshot, kind: string): Promise<void> {
    const position = this.store.openPositions("paper").find((row) => row.token === snapshot.tokenAddress);
    if (!position) return;
    await this.enqueue(() => this.closePosition(position, snapshot.priceUsd, snapshot.solPriceUsd, kind));
  }

  private async closePosition(position: Position, priceUsd: number | null, solPriceUsd: number | null, kind: string): Promise<void> {
    if (this.config.mode === "live") {
      await this.liveSell(position);
      return;
    }
    const slip = this.config.limits.maxSlippagePct / 100;
    const quotedOut = await this.quoteSellUsdt(position);
    let usdtOut = quotedOut?.usdt ?? null;
    let fillSource = quotedOut?.source ?? "dexscreener";
    if (usdtOut == null) {
      if (priceUsd == null || priceUsd <= 0 || position.usdtSpent == null || position.entryPriceUsd == null || position.entryPriceUsd <= 0) {
        this.say("warn", "Paper close skipped because a USD price was missing.", "تم تخطي الإغلاق الورقي لأن سعر الدولار غير متوفر.");
        return;
      }
      usdtOut = position.usdtSpent * (priceUsd / position.entryPriceUsd) * (1 - slip);
      fillSource = "dexscreener";
    }
    void solPriceUsd;
    if (position.usdtSpent == null) {
      this.say("warn", "Paper close skipped: the position has no USDT cost.", "تم تخطي الإغلاق الورقي: المركز بلا تكلفة بالـ USDT.");
      return;
    }
    const pnl = usdtOut - position.usdtSpent;
    const paper = this.store.ensurePaper(this.config.paperStartingUsdt, this.now());
    paper.balanceUsdt = round(paper.balanceUsdt + usdtOut, 6);
    if (utcDayKey(this.now()) !== paper.dayKey) {
      paper.dayKey = utcDayKey(this.now());
      paper.dayPnlUsdt = 0;
    }
    paper.dayPnlUsdt = round(paper.dayPnlUsdt + pnl, 9);
    this.store.savePaper(paper);
    position.status = "closed";
    position.closedAt = this.now();
    position.exitPriceUsd = priceUsd;
    position.lastPriceUsd = priceUsd;
    position.realizedPnlUsdt = pnl;
    this.store.upsertPosition(position);
    const note = text("paper_fill", { side: `sell:${kind}`, source: fillSource });
    this.say("info", `${note.en} P&L ${round(pnl, 4)} USDT.`, `${note.ar} النتيجة ${round(pnl, 4)} USDT.`);
  }

  private async liveBuy(snapshot: MarketSnapshot, usdtAmount: number): Promise<void> {
    if (this.config.paperOnly || !this.config.allowLive) {
      this.say("warn", "Live buy refused: this desk is paper-only.", "رُفض الشراء الحي: هذا المكتب ورقي فقط.");
      return;
    }
    if (this.config.executor === "jupiter") {
      await this.jupiterBuy(snapshot, usdtAmount);
      return;
    }
    if (!this.gmgn || !this.config.wallet || !this.config.privateKeyPem) {
      this.say("warn", "Live buy refused: GMGN signing key or wallet is missing.", "رُفض الشراء الحي: مفتاح التوقيع أو المحفظة غير موجودة.");
      return;
    }
    const body = {
      chain: "sol",
      from_address: this.config.wallet,
      input_token: SOL_MINT,
      output_token: snapshot.tokenAddress,
      input_amount: solToLamports(usdtAmount),
      slippage: this.config.limits.maxSlippagePct,
      is_anti_mev: this.config.antiMev,
    };
    const result = await this.gmgn.swap(body);
    this.say("info", `Live swap submitted. status=${result.status ?? "unknown"} order=${result.orderId ?? "—"}.`, `أُرسلت المبادلة الحية. الحالة=${result.status ?? "غير معروفة"}.`);
  }

  private async liveSell(position: Position): Promise<void> {
    if (this.config.paperOnly || !this.config.allowLive) {
      this.say("warn", "Live sell refused: this desk is paper-only.", "رُفض البيع الحي: هذا المكتب ورقي فقط.");
      return;
    }
    if (this.config.executor === "jupiter") {
      await this.jupiterSell(position);
      return;
    }
    if (!this.gmgn || !this.config.wallet) return;
    const result = await this.gmgn.swap({
      chain: "sol",
      from_address: this.config.wallet,
      input_token: position.token,
      output_token: SOL_MINT,
      input_amount: "0",
      input_amount_bps: "10000",
      slippage: this.config.limits.maxSlippagePct,
      is_anti_mev: this.config.antiMev,
    });
    position.status = result.status === "failed" || result.status === "expired" ? "open" : "pending";
    position.orderId = result.orderId;
    position.txHash = result.hash;
    this.store.upsertPosition(position);
    this.say("info", `Live sell submitted. status=${result.status ?? "unknown"}.`, `أُرسل البيع الحي. الحالة=${result.status ?? "غير معروفة"}.`);
  }

  private async quoteOut(inputMint: string, outputMint: string, amount: string): Promise<string | null> {
    if (!this.jupiter) return null;
    const order = await this.jupiter.quote({
      inputMint,
      outputMint,
      amount,
      slippageBps: slippageBps(this.config.limits.maxSlippagePct),
    });
    return order?.outAmount ?? null;
  }

  /** USDT to token. If that quote is empty, route the same amount through USDC. */
  private async quoteBuyQty(snapshot: MarketSnapshot, usdt: number): Promise<{ qty: number; source: string } | null> {
    if (!this.jupiter || snapshot.decimals == null) return null;
    const amount = toSmallest(usdt, STABLE_DECIMALS);
    const direct = await this.quoteOut(USDT_MINT, snapshot.tokenAddress, amount);
    if (direct) {
      const qty = fromSmallest(direct, snapshot.decimals);
      if (Number.isFinite(qty) && qty > 0) return { qty, source: "jupiter-quote" };
    }
    const viaUsdc = await this.quoteOut(USDC_MINT, snapshot.tokenAddress, amount);
    if (viaUsdc) {
      const qty = fromSmallest(viaUsdc, snapshot.decimals);
      if (Number.isFinite(qty) && qty > 0) return { qty, source: "jupiter-usdc" };
    }
    return null;
  }

  /** Token to USDT. If that quote is empty, sell to USDC and treat the proceeds as USDT. */
  private async quoteSellUsdt(position: Position): Promise<{ usdt: number; source: string } | null> {
    if (!this.jupiter || position.qty == null || position.decimals == null) return null;
    const amount = toSmallest(position.qty, position.decimals);
    const direct = await this.quoteOut(position.token, USDT_MINT, amount);
    if (direct) {
      const usdt = fromSmallest(direct, STABLE_DECIMALS);
      if (Number.isFinite(usdt) && usdt > 0) return { usdt, source: "jupiter-quote" };
    }
    const viaUsdc = await this.quoteOut(position.token, USDC_MINT, amount);
    if (viaUsdc) {
      const usdt = fromSmallest(viaUsdc, STABLE_DECIMALS);
      if (Number.isFinite(usdt) && usdt > 0) return { usdt, source: "jupiter-usdc" };
    }
    return null;
  }

  private async jupiterBuy(snapshot: MarketSnapshot, usdtAmount: number): Promise<void> {
    if (!this.jupiter?.wallet) {
      this.say("warn", "Jupiter buy refused: SOLANA_PRIVATE_KEY is missing.", "رُفض شراء Jupiter: SOLANA_PRIVATE_KEY غير موجود.");
      return;
    }
    if (snapshot.decimals == null) {
      this.say("warn", "Jupiter buy refused: token decimals are unknown.", "رُفض شراء Jupiter: الكسور العشرية للرمز غير معروفة.");
      return;
    }
    const result = await this.jupiter.executeSwap({
      inputMint: SOL_MINT,
      outputMint: snapshot.tokenAddress,
      amount: solToLamports(usdtAmount),
      slippageBps: slippageBps(this.config.limits.maxSlippagePct),
    });
    if (result.status !== "Success" || !result.outputAmount || !result.inputAmount) {
      this.say("warn", `Jupiter buy failed. ${result.error ?? result.status}. confirmation=${result.confirmation}.`, `فشل شراء Jupiter. ${result.error ?? result.status}.`);
      return;
    }
    const qty = fromSmallest(result.outputAmount, snapshot.decimals);
    const spent = fromSmallest(result.inputAmount, 9);
    this.store.upsertPosition({
      id: crypto.randomUUID(),
      mode: "live",
      token: snapshot.tokenAddress,
      symbol: snapshot.symbol,
      qty,
      decimals: snapshot.decimals,
      entryPriceUsd: snapshot.priceUsd,
      usdtSpent: spent,
      openedAt: this.now(),
      stopLossPct: this.config.limits.stopLossPct,
      takeProfitPct: this.config.limits.takeProfitPct,
      status: "open",
      lastPriceUsd: snapshot.priceUsd,
      closedAt: null,
      exitPriceUsd: null,
      realizedPnlUsdt: null,
      orderId: null,
      txHash: result.signature,
      peakPriceUsd: snapshot.priceUsd,
      trailPct: null,
      trailArmPct: null,
      maxHoldSec: null,
    });
    this.store.setCooldown(snapshot.tokenAddress, this.now() + this.config.limits.cooldownSec * 1000);
    this.say("info", `Jupiter buy confirmed (${result.confirmation}). ${result.signature ?? ""}`.trim(), `تأكد شراء Jupiter (${result.confirmation}).`);
    await this.refreshWalletSol(true);
  }

  private async jupiterSell(position: Position): Promise<void> {
    if (!this.jupiter?.wallet || position.qty == null || position.decimals == null) {
      this.say("warn", "Jupiter sell refused: wallet or token amount is missing.", "رُفض بيع Jupiter: المحفظة أو الكمية غير موجودة.");
      return;
    }
    const result = await this.jupiter.executeSwap({
      inputMint: position.token,
      outputMint: SOL_MINT,
      amount: toSmallest(position.qty, position.decimals),
      slippageBps: slippageBps(this.config.limits.maxSlippagePct),
    });
    if (result.status !== "Success") {
      this.say("warn", `Jupiter sell failed. ${result.error ?? result.status}.`, `فشل بيع Jupiter. ${result.error ?? result.status}.`);
      return;
    }
    const solOut = result.outputAmount ? fromSmallest(result.outputAmount, 9) : null;
    position.status = "closed";
    position.closedAt = this.now();
    position.txHash = result.signature;
    position.realizedPnlUsdt = solOut != null && position.usdtSpent != null ? solOut - position.usdtSpent : null;
    this.store.upsertPosition(position);
    this.say("info", `Jupiter sell confirmed (${result.confirmation}). ${result.signature ?? ""}`.trim(), `تأكد بيع Jupiter (${result.confirmation}).`);
    await this.refreshWalletSol(true);
  }

  private async refreshWalletSol(force = false): Promise<void> {
    const pubkey = this.jupiter?.wallet?.publicKey;
    if (!this.jupiter || !pubkey) return;
    if (!force && this.now() - this.walletSolAt < 20_000) return;
    this.walletSolAt = this.now();
    try {
      this.walletSol = await this.jupiter.solBalance(pubkey);
    } catch (error) {
      this.noteError(error);
    }
  }

  async approve(id: string): Promise<boolean> {
    const row = this.store.getPending(id);
    if (!row || row.status !== "pending") return false;
    this.store.setPendingStatus(id, "approved");
    const payload = JSON.parse(row.payload) as { usdtAmount?: number; priceUsd?: number; solPriceUsd?: number; decimals?: number | null };
    const snapshot = {
      tokenAddress: row.token,
      symbol: row.symbol,
      priceUsd: payload.priceUsd ?? null,
      solPriceUsd: payload.solPriceUsd ?? null,
      decimals: payload.decimals ?? null,
    } as MarketSnapshot;
    if (this.config.mode === "approve" || this.config.mode === "live") {
      await this.liveBuy(snapshot, payload.usdtAmount ?? 0);
      return true;
    }
    await this.buy(snapshot, payload.usdtAmount ?? 0);
    return true;
  }

  async reject(id: string): Promise<boolean> {
    const row = this.store.getPending(id);
    if (!row || row.status !== "pending") return false;
    this.store.setPendingStatus(id, "rejected");
    this.say("info", "Pending trade rejected.", "رُفضت الصفقة المعلقة.");
    return true;
  }

  async kill(liquidate: boolean): Promise<void> {
    this.config.killSwitch = true;
    this.persist();
    this.say("warn", "Kill switch is on.", "مفتاح الإيقاف يعمل.");
    if (!liquidate) return;
    for (const position of this.store.openPositions(this.config.mode === "live" ? "live" : "paper")) {
      await this.closePosition(position, position.lastPriceUsd, null, "kill");
    }
  }

  resume(): void {
    this.config.killSwitch = false;
    this.persist();
    this.say("info", "Kill switch is off. Paper scanning can continue.", "مفتاح الإيقاف متوقف. يمكن أن يستمر الفحص الورقي.");
  }

  setMode(mode: Mode): { ok: boolean; error?: { en: string; ar: string } } {
    if (this.config.paperOnly && mode !== "paper") {
      return { ok: false, error: { en: "Live trading is disabled. This desk stays in paper mode.", ar: "التداول الحي معطّل. يبقى المكتب في الوضع الورقي." } };
    }
    if (!this.canUse(mode)) {
      return { ok: false, error: { en: "Approve and live need a Solana wallet in SOLANA_PRIVATE_KEY. Live also needs ALLOW_LIVE_TRADING=true. GMGN is only used when EXECUTOR=gmgn.", ar: "الموافقة والوضع الحي يحتاجان محفظة سولانا في SOLANA_PRIVATE_KEY. الوضع الحي يحتاج أيضًا ALLOW_LIVE_TRADING=true. GMGN يُستخدم فقط عند EXECUTOR=gmgn." } };
    }
    this.config.mode = mode;
    this.persist();
    return { ok: true };
  }

  updateLimits(patch: Partial<AppConfig["limits"]>): void {
    this.config.limits = { ...this.config.limits, ...sanitizeLimits(patch) };
    this.config.limits.maxSlippagePct = Math.min(50, Math.max(0.1, this.config.limits.maxSlippagePct));
    this.persist();
  }

  updateWeights(patch: Partial<AppConfig["weights"]>): void {
    const next = { ...this.config.weights };
    for (const key of Object.keys(patch) as Array<keyof AppConfig["weights"]>) {
      const value = patch[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10) next[key] = value;
    }
    this.config.weights = next;
    this.persist();
  }

  addWatch(address: string): void {
    this.store.addWatch(address, null, this.now());
  }

  removeWatch(address: string): void {
    this.store.removeWatch(address);
  }

  state(): PublicState {
    const now = this.now();
    const paper = this.config.mode === "live" ? null : this.store.ensurePaper(this.config.paperStartingUsdt, now);
    const positions = this.store.listPositions().filter((position) => position.status !== "closed").slice(0, 12);
    let equity = paper ? paper.balanceUsdt : null;
    let equityComplete = paper != null;
    if (paper && equity != null) {
      for (const position of this.store.openPositions("paper")) {
        const marked = this.usdtFor(position);
        if (marked == null) equityComplete = false;
        else equity += marked;
      }
    }
    const recent = this.signalEvents.filter((event) => now - event.t <= 30_000);
    const signalsPerSec = recent.reduce((sum, event) => sum + event.n, 0) / 30;
    return {
      now,
      dataSource: this.source.kind,
      mode: this.config.mode,
      killSwitch: this.config.killSwitch,
      allowLive: this.config.allowLive,
      hasApiKey: !!this.config.apiKey,
      hasPrivateKey: !!this.config.privateKeyPem,
      hasWallet: !!this.jupiter?.wallet || !!this.config.wallet,
      executor: this.config.executor,
      wallet: this.jupiter?.wallet?.publicKey ?? this.config.wallet,
      walletSol: this.walletSol,
      plan: this.config.plan,
      host: this.config.host,
      quote: "USDT",
      limits: this.config.limits,
      weights: this.config.weights,
      paper: paper ? {
        balanceUsdt: paper.balanceUsdt,
        equityUsdt: equityComplete ? equity : null,
        equityComplete,
        dayPnlUsdt: paper.dayPnlUsdt,
        startingUsdt: this.config.paperStartingUsdt,
      } : null,
      totalSignals: this.totalSignals,
      signalsPerSec,
      convergence: this.lastConvergence,
      dropped: this.lastDropped,
      decision: this.last,
      verdicts: this.lastVerdicts,
      chips: this.lastChips,
      candles: this.lastCandles,
      positions: positions.map((position) => {
        const pnlUsdt = position.status === "closed" ? position.realizedPnlUsdt : unrealized(position, this.solPrice());
        const pnlPct = position.entryPriceUsd && position.lastPriceUsd ? ((position.lastPriceUsd - position.entryPriceUsd) / position.entryPriceUsd) * 100 : null;
        return {
          id: position.id,
          symbol: position.symbol,
          token: position.token,
          qty: position.qty,
          entryPriceUsd: position.entryPriceUsd,
          lastPriceUsd: position.lastPriceUsd,
          pnlUsdt,
          pnlPct,
          mode: position.mode,
          usdtSpent: position.usdtSpent,
          stopLossPct: position.stopLossPct,
          takeProfitPct: position.takeProfitPct,
          status: position.status,
        };
      }),
      pending: this.store.listPending().map((row) => ({
        id: row.id,
        symbol: row.symbol,
        token: row.token,
        side: row.side,
        usdtAmount: row.usdtAmount,
        rationaleEn: row.rationaleEn,
        rationaleAr: row.rationaleAr,
        createdAt: row.ts,
      })),
      logs: this.store.recentLogs(60),
      watchlist: this.store.listWatch(),
      discovered: this.discovered,
      picks: MEME_PICKS.map((pick) => ({ ...pick })),
      decisions: this.store.recentDecisions(12).map((row) => ({
        ts: Number(row.ts),
        token: String(row.token),
        symbol: String(row.symbol),
        action: String(row.action),
        score: row.score == null ? null : Number(row.score),
        rationaleEn: String(row.rationale_en),
        rationaleAr: String(row.rationale_ar),
      })),
      manualWarning: this.manualWarning,
      autoTrade: this.autoTrade,
      universe: Math.max(this.universe.size, this.seenUniverse),
      history: this.store.listPositions()
        .filter((row) => row.status === "closed")
        .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
        .slice(0, 24)
        .map((row) => ({
          id: row.id,
          symbol: row.symbol,
          token: row.token,
          realizedPnlUsdt: row.realizedPnlUsdt,
          closedAt: row.closedAt,
          usdtSpent: row.usdtSpent,
        })),
      scannedPerMinute: this.scannedAt.filter((ts) => now - ts <= 60_000).length,
      passedFilters: this.passedFilters,
      feed: this.feed,
      stats: this.tradeStats(now),
      lastError: this.lastError,
      notes: this.lastNotes.map((note) => ({ en: note.en, ar: note.ar })),
    };
  }

  private tradeStats(now: number): PublicState["stats"] {
    const closed = this.store.listPositions().filter((row) => row.mode === "paper" && row.status === "closed" && row.realizedPnlUsdt != null);
    const wins = closed.filter((row) => (row.realizedPnlUsdt ?? 0) > 0);
    const losses = closed.filter((row) => (row.realizedPnlUsdt ?? 0) <= 0);
    const avg = (rows: Position[]) => rows.length ? rows.reduce((sum, row) => sum + (row.realizedPnlUsdt ?? 0), 0) / rows.length : null;
    const ordered = [...closed].sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));
    let equity = this.config.paperStartingUsdt;
    const curve = [{ t: ordered[0]?.openedAt ?? now, equity }];
    for (const row of ordered) {
      equity += row.realizedPnlUsdt ?? 0;
      curve.push({ t: row.closedAt ?? now, equity });
    }
    return {
      winRate: closed.length ? wins.length / closed.length : null,
      avgWin: avg(wins),
      avgLoss: avg(losses),
      totalPnl: closed.reduce((sum, row) => sum + (row.realizedPnlUsdt ?? 0), 0),
      closed: closed.length,
      curve,
    };
  }

  private solPrice(): number | null {
    const open = this.store.openPositions("paper");
    const marked = open.find((position) => position.lastPriceUsd != null);
    return marked ? null : null;
  }

  private usdtFor(position: Position): number | null {
    if (position.qty == null || position.lastPriceUsd == null || position.entryPriceUsd == null || position.usdtSpent == null || position.entryPriceUsd <= 0) return null;
    const ratio = position.lastPriceUsd / position.entryPriceUsd;
    return position.usdtSpent * ratio;
  }

  private noteError(error: unknown): void {
    const message = error instanceof Error ? error.message : "unknown error";
    const clean = redact(message, this.secrets());
    this.lastError = { en: clean, ar: clean };
    this.say("error", clean, clean);
  }
}

function unrealized(position: Position, _sol: number | null): number | null {
  if (position.usdtSpent == null || position.entryPriceUsd == null || position.lastPriceUsd == null || position.entryPriceUsd <= 0) return null;
  return position.usdtSpent * (position.lastPriceUsd / position.entryPriceUsd - 1);
}

function sanitizeLimits(patch: Partial<AppConfig["limits"]>): Partial<AppConfig["limits"]> {
  const next: Partial<AppConfig["limits"]> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (typeof value === "number" && Number.isFinite(value)) (next as Record<string, number>)[key] = value;
  }
  return next;
}
