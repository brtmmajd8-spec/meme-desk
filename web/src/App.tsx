import { useEffect, useMemo, useState } from "react";
import { EquityCurve, PriceChart } from "./Chart";
import { ACTION_LABEL, ANALYST_LABEL, CHIP_LABEL, t, type Lang } from "./i18n";

interface Chip { id: string; score: number; confidence: number; available: boolean }
interface Verdict { id: string; available: boolean; score: number; confidence: number; reasons: Array<{ en: string; ar: string }> }
interface FeedRow { ts: number; symbol: string; token: string; action: string; score: number; priceUsd: number | null }
interface PositionRow {
  id: string;
  symbol: string;
  token: string;
  pnlUsdt: number | null;
  pnlPct: number | null;
  usdtSpent: number | null;
  entryPriceUsd: number | null;
  lastPriceUsd: number | null;
  status: string;
  stopLossPct?: number;
  takeProfitPct?: number;
}
interface State {
  generatedAt?: number;
  nextTickAt?: number;
  quote?: string;
  mode: "paper" | "approve" | "live";
  paper: { balanceUsdt: number; equityUsdt: number | null; equityComplete: boolean; dayPnlUsdt: number; startingUsdt: number } | null;
  decision: { action: string; score: number | null; token: string | null; symbol: string | null; priceUsd: number | null; rationaleEn: string; rationaleAr: string } | null;
  verdicts: Verdict[];
  chips: Chip[];
  candles: Array<{ time: number; open: number; high: number; low: number; close: number }>;
  positions: PositionRow[];
  picks?: Array<{ symbol: string; name: string; mint: string }>;
  autoTrade?: boolean;
  universe?: number;
  scannedPerMinute?: number;
  passedFilters?: number;
  feed?: FeedRow[];
  history?: Array<{ id: string; symbol: string; realizedPnlUsdt: number | null; closedAt: number | null; usdtSpent: number | null }>;
  stats?: { winRate: number | null; avgWin: number | null; avgLoss: number | null; totalPnl: number; closed: number; curve: Array<{ t: number; equity: number }> };
  logs: Array<{ id: number; ts: number; level: string; en: string; ar: string }>;
  discovered?: Array<{ address: string; symbol: string | null }>;
  dropped: string[];
  limits: Record<string, number>;
  lastError: { en: string; ar: string } | null;
}

interface LiveQuote { priceUsd: number | null; symbol: string | null; pair: string | null; at: number }

const ORDER = ["whales", "momentum", "volume", "dev", "snipers", "socials", "security", "trend"];
const COUNCIL = ["quant", "technical", "onchain", "security", "social"];
const BASE = import.meta.env.BASE_URL;

function money(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("ar-EG", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function when(ts: number | undefined, lang: Lang): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(lang === "ar" ? "ar-EG" : "en", { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });
}

function remain(ms: number, lang: Lang): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const text = `${minutes}:${seconds.toString().padStart(2, "0")}`;
  return lang === "ar" ? text.replace(/\d/g, (digit) => "٠١٢٣٤٥٦٧٨٩"[Number(digit)] ?? digit) : text;
}

async function fetchQuotes(mints: string[]): Promise<Record<string, LiveQuote>> {
  const unique = [...new Set(mints.filter((mint) => mint.length >= 32))];
  if (!unique.length) return {};
  const response = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${unique.join(",")}`);
  if (!response.ok) throw new Error(String(response.status));
  const body = await response.json() as unknown;
  const rows = Array.isArray(body) ? body : [];
  const best = new Map<string, { priceUsd: number | null; symbol: string | null; pair: string | null; liq: number }>();
  for (const row of rows) {
    const record = row as { baseToken?: { address?: string; symbol?: string }; priceUsd?: string; pairAddress?: string; liquidity?: { usd?: number } };
    const address = record.baseToken?.address;
    if (!address) continue;
    const liq = Number(record.liquidity?.usd ?? 0);
    const previous = best.get(address);
    if (previous && previous.liq > liq) continue;
    const price = Number(record.priceUsd);
    best.set(address, {
      priceUsd: Number.isFinite(price) ? price : null,
      symbol: record.baseToken?.symbol ?? null,
      pair: record.pairAddress ?? null,
      liq,
    });
  }
  const at = Date.now();
  const out: Record<string, LiveQuote> = {};
  for (const [address, quote] of best) out[address] = { priceUsd: quote.priceUsd, symbol: quote.symbol, pair: quote.pair, at };
  return out;
}

async function fetchCandles(pair: string): Promise<Array<{ time: number; open: number; high: number; low: number; close: number }>> {
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pair}/ohlcv/minute?aggregate=1&limit=60&currency=usd&token=base`;
  const response = await fetch(url, { headers: { Accept: "application/json;version=20230203" } });
  if (!response.ok) throw new Error(String(response.status));
  const body = await response.json() as { data?: { attributes?: { ohlcv_list?: unknown[] } } };
  const list = body.data?.attributes?.ohlcv_list ?? [];
  const candles = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [time, open, high, low, close] = row.map(Number);
    if ([time, open, high, low, close].some((value) => !Number.isFinite(value))) continue;
    candles.push({ time: time > 1e12 ? Math.floor(time / 1000) : time, open, high, low, close });
  }
  return candles.sort((a, b) => a.time - b.time);
}

export function App() {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem("meme-desk-lang") as Lang) || "ar");
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState<"score" | "time">("time");
  const [selected, setSelected] = useState<string | null>(null);
  const [quotes, setQuotes] = useState<Record<string, LiveQuote>>({});
  const [liveCandles, setLiveCandles] = useState<Array<{ time: number; open: number; high: number; low: number; close: number }>>([]);
  const [clock, setClock] = useState(Date.now());

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.title = lang === "ar" ? "مكتب الميم" : "Meme Desk";
    localStorage.setItem("meme-desk-lang", lang);
  }, [lang]);

  useEffect(() => {
    const id = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let stop = false;
    const pull = async () => {
      try {
        const response = await fetch(`${BASE}data/snapshot.json?t=${Date.now()}`);
        if (!response.ok) throw new Error(String(response.status));
        const body = (await response.json()) as State;
        if (!stop) {
          setState(body);
          setError(null);
        }
      } catch {
        if (!stop) setError(t(lang, "refreshFail"));
      }
    };
    void pull();
    const id = window.setInterval(() => void pull(), 30_000);
    return () => { stop = true; window.clearInterval(id); };
  }, [lang]);

  useEffect(() => {
    if (selected || !state) return;
    const mint = state.positions[0]?.token || state.decision?.token;
    if (mint) setSelected(mint);
  }, [state, selected]);

  const mintKey = useMemo(() => {
    const list = (state?.positions ?? []).map((position) => position.token);
    if (selected) list.push(selected);
    return [...new Set(list)].join(",");
  }, [state, selected]);

  useEffect(() => {
    if (!mintKey) return;
    let stop = false;
    const pull = async () => {
      try {
        const next = await fetchQuotes(mintKey.split(","));
        if (!stop) setQuotes(next);
      } catch { /* keep the last live prices */ }
    };
    void pull();
    const id = window.setInterval(() => void pull(), 15_000);
    return () => { stop = true; window.clearInterval(id); };
  }, [mintKey]);

  const pair = selected ? quotes[selected]?.pair ?? null : null;
  useEffect(() => {
    if (!pair) return;
    let stop = false;
    const pull = async () => {
      try {
        const rows = await fetchCandles(pair);
        if (!stop && rows.length) setLiveCandles(rows);
      } catch { /* snapshot candles stay on screen */ }
    };
    void pull();
    const id = window.setInterval(() => void pull(), 20_000);
    return () => { stop = true; window.clearInterval(id); };
  }, [pair]);

  const chips = useMemo(() => {
    const map = new Map((state?.chips ?? []).map((chip) => [chip.id, chip]));
    return ORDER.map((id) => map.get(id) ?? { id, score: 0, confidence: 0, available: false });
  }, [state]);

  const feed = useMemo(() => {
    const rows = (state?.feed ?? []).filter((row) => filter === "all" || row.action === filter);
    return [...rows].sort((a, b) => sort === "score" ? b.score - a.score : b.ts - a.ts);
  }, [state, filter, sort]);

  const equity = state?.paper?.equityComplete ? state.paper.equityUsdt : state?.paper?.balanceUsdt ?? null;
  const day = state?.paper?.dayPnlUsdt ?? null;
  const action = state?.decision?.action ?? "HOLD";
  const riskBlocked = !!state?.decision && (state.decision.rationaleAr.includes("مدير المخاطر") || state.decision.rationaleEn.includes("Risk manager"));
  const color = action === "BUY" ? "var(--buy)" : action === "SELL" ? "var(--sell)" : action === "BLOCK" ? "var(--block)" : action === "STOP" ? "var(--stop)" : "var(--hold)";
  const verdicts = COUNCIL.map((id) => state?.verdicts?.find((row) => row.id === id) ?? { id, available: false, score: 0, confidence: 0, reasons: [] });
  const selectedSymbol = (selected && quotes[selected]?.symbol) || state?.positions.find((row) => row.token === selected)?.symbol || state?.decision?.symbol || "—";
  const selectedPrice = (selected && quotes[selected]?.priceUsd) || (selected === state?.decision?.token ? state?.decision?.priceUsd : null);
  const chartCandles = liveCandles.length > 1 ? liveCandles : (selected && selected === state?.decision?.token ? state?.candles ?? [] : []);
  const nextIn = (state?.nextTickAt ?? 0) - clock;

  function choose(token: string) {
    setSelected(token);
    setLiveCandles([]);
    document.querySelector(".chart-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <main className="desk">
      <header className="top">
        <div className="brand">
          <p className="kicker">SOLANA · USDT · PAPER</p>
          <h1>{t(lang, "title")}</h1>
          <div className="row">
            <button className="ghost" type="button" onClick={() => setLang(lang === "ar" ? "en" : "ar")}>{t(lang, "lang")}</button>
            <span className="badge">{state?.autoTrade === false ? t(lang, "autoOff") : t(lang, "autoOn")}</span>
          </div>
        </div>
        <div className="metrics">
          <article className="metric"><span>{t(lang, "paper")}</span><b>{money(equity)}</b><small>USDT</small></article>
          <article className="metric"><span>{t(lang, "dayPnl")}</span><b className={day != null && day < 0 ? "down" : "up"}>{day == null ? "—" : `${day >= 0 ? "+" : ""}${money(day)}`}</b><small>USDT</small></article>
          <article className="metric"><span>{t(lang, "winRate")}</span><b>{state?.stats?.winRate == null ? "—" : `${Math.round(state.stats.winRate * 100)}%`}</b></article>
          <article className="metric"><span>{t(lang, "openCount")}</span><b>{state?.positions?.length ?? 0}</b></article>
          <article className="metric scan">
            <span><i className={state ? "pulse" : "pulse dim"} />{t(lang, "scanner")}</span>
            <b>{state?.universe ?? 0}</b>
            <small>{state?.scannedPerMinute ?? 0} {t(lang, "perMin")} · {state?.passedFilters ?? 0} {t(lang, "passed")}</small>
          </article>
        </div>
      </header>
      <section className="panel tickbar">
        <span>{t(lang, "lastTick")} <b>{when(state?.generatedAt, lang)}</b></span>
        <span>{t(lang, "nextTick")} <b>{when(state?.nextTickAt, lang)}</b> · {remain(nextIn, lang)}</span>
        <span className="badge">{t(lang, "livePrice")}</span>
      </section>
      {error ? <p className="banner">{error}</p> : null}
      {state?.lastError ? <p className="banner">{lang === "ar" ? state.lastError.ar : state.lastError.en}</p> : null}
      <section className="stage">
        <section className="panel chart-panel">
          <div className="chart-head">
            <div>
              <p className="muted">{t(lang, "chart")}</p>
              <h2>{selectedSymbol}</h2>
              <p className="muted">{selectedPrice == null ? "" : `$${selectedPrice}`}</p>
            </div>
            <p className="decision" style={{ color }}>{ACTION_LABEL[action]?.[lang] ?? action}</p>
          </div>
          {chartCandles.length > 1 ? <PriceChart candles={chartCandles} /> : <p className="muted chart-empty">{t(lang, "noCandles")}</p>}
          <div className="chips">
            {chips.map((chip) => (
              <span key={chip.id} className={chip.available ? (chip.score > 15 ? "chip up" : chip.score < -15 ? "chip down" : "chip") : "chip off"}>
                {CHIP_LABEL[chip.id]?.[lang] ?? chip.id} {chip.available ? chip.score.toFixed(0) : "–"}
              </span>
            ))}
          </div>
          <div className="row buy">
            {(state?.picks ?? []).map((pick) => (
              <button type="button" key={pick.mint} className={selected === pick.mint ? "solid" : "ghost"} onClick={() => choose(pick.mint)}>{pick.symbol}</button>
            ))}
            <button className="solid" type="button" disabled>{t(lang, "paperBuy")}</button>
          </div>
          <p className="note">{t(lang, "autoNote")}</p>
        </section>
        <aside className="panel council">
          <h2>{t(lang, "council")}</h2>
          {verdicts.map((verdict) => (
            <div className="analyst" key={verdict.id}>
              <div className="pos">
                <span>{ANALYST_LABEL[verdict.id]?.[lang] ?? verdict.id}</span>
                <b>{verdict.available ? verdict.score.toFixed(0) : t(lang, "unavailable")}</b>
              </div>
              <ScoreBar score={verdict.available ? verdict.score : 0} />
              <p className="muted">{t(lang, "confidence")} {verdict.available ? `${Math.round(verdict.confidence * 100)}%` : "—"} · {(lang === "ar" ? verdict.reasons[0]?.ar : verdict.reasons[0]?.en) ?? ""}</p>
            </div>
          ))}
          <div className="analyst">
            <div className="pos">
              <span>{ANALYST_LABEL.risk?.[lang]}</span>
              <b style={{ color }}>{!state?.decision ? "—" : riskBlocked ? (lang === "ar" ? "حظر" : "BLOCK") : (lang === "ar" ? "سماح" : "Clear")}</b>
            </div>
            <p>{state?.decision ? (lang === "ar" ? state.decision.rationaleAr : state.decision.rationaleEn) : t(lang, "noDecision")}</p>
          </div>
          {state?.dropped?.length ? <p className="muted">{t(lang, "dropped")} {state.dropped.join(" · ")}</p> : null}
        </aside>
      </section>
      <section className="panel">
        <div className="row spread">
          <h2>{t(lang, "feed")}</h2>
          <div className="row">
            <select aria-label={t(lang, "filterAll")} value={filter} onChange={(event) => setFilter(event.target.value)}>
              <option value="all">{t(lang, "filterAll")}</option>
              {["BUY", "SELL", "HOLD", "BLOCK"].map((item) => <option key={item} value={item}>{ACTION_LABEL[item]?.[lang] ?? item}</option>)}
            </select>
            <select aria-label={t(lang, "sortTime")} value={sort} onChange={(event) => setSort(event.target.value as "score" | "time")}>
              <option value="time">{t(lang, "sortTime")}</option>
              <option value="score">{t(lang, "sortScore")}</option>
            </select>
          </div>
        </div>
        <div className="feed">
          {feed.map((row) => (
            <button type="button" key={`${row.ts}-${row.token}`} className="feed-row" onClick={() => choose(row.token)}>
              <b>{row.symbol}</b>
              <span>{ACTION_LABEL[row.action]?.[lang] ?? row.action}</span>
              <span className={row.score < 0 ? "down" : "up"}>{row.score.toFixed(0)}</span>
            </button>
          ))}
          {feed.length === 0 ? <p className="muted">{state ? t(lang, "noDecision") : t(lang, "waiting")}</p> : null}
        </div>
        <p className="muted">{t(lang, "queue")} ({state?.discovered?.length ?? 0}) {(state?.discovered ?? []).slice(0, 16).map((row) => row.symbol ?? row.address.slice(0, 4)).join(" · ")}</p>
      </section>
      <section className="split">
        <section className="panel">
          <h2>{t(lang, "positions")}</h2>
          <p className="note">{t(lang, "autoNote")}</p>
          {state?.positions?.length ? state.positions.map((position) => {
            const live = quotes[position.token]?.priceUsd ?? position.lastPriceUsd;
            const entry = position.entryPriceUsd;
            const pnlPct = entry && live ? ((live - entry) / entry) * 100 : position.pnlPct ?? 0;
            const pnlUsdt = position.usdtSpent != null && entry && live && entry > 0 ? position.usdtSpent * (live / entry - 1) : position.pnlUsdt;
            const sl = position.stopLossPct || 25;
            const tp = position.takeProfitPct || 50;
            const stopFill = pnlPct < 0 ? Math.max(0, Math.min(100, (-pnlPct / sl) * 100)) : 0;
            const targetFill = pnlPct > 0 ? Math.max(0, Math.min(100, (pnlPct / tp) * 100)) : 0;
            return (
              <div className="position" key={position.id}>
                <div className="pos">
                  <div><b>{position.symbol}</b><span className="muted"> {position.usdtSpent == null ? "" : `${money(position.usdtSpent)} USDT`}</span></div>
                  <b className={pnlUsdt != null && pnlUsdt < 0 ? "down" : "up"}>{pnlUsdt == null ? "—" : `${money(pnlUsdt)} USDT`} · {Number.isFinite(pnlPct) ? `${pnlPct.toFixed(1)}%` : ""}</b>
                </div>
                <label className="meter"><span>{t(lang, "stop")} {sl}%</span><span className="track sl"><i style={{ width: `${stopFill}%` }} /></span></label>
                <label className="meter"><span>{t(lang, "target")} {tp}%</span><span className="track tp"><i style={{ width: `${targetFill}%` }} /></span></label>
                <button className="ghost" type="button" disabled>{t(lang, "closePaper")}</button>
              </div>
            );
          }) : <p className="muted">{t(lang, "emptyPos")}</p>}
        </section>
        <section className="panel">
          <h2>{t(lang, "history")}</h2>
          <div className="stats">
            <span>{t(lang, "totalPnl")} <b className={(state?.stats?.totalPnl ?? 0) < 0 ? "down" : "up"}>{state?.stats?.totalPnl == null ? "—" : `${money(state.stats.totalPnl)} USDT`}</b></span>
            <span>{t(lang, "avgWin")} <b>{state?.stats?.avgWin == null ? "—" : money(state.stats.avgWin)}</b></span>
            <span>{t(lang, "avgLoss")} <b>{state?.stats?.avgLoss == null ? "—" : money(state.stats.avgLoss)}</b></span>
          </div>
          <p className="muted">{t(lang, "equityCurve")}</p>
          <EquityCurve points={state?.stats?.curve ?? []} empty={t(lang, "noHistory")} />
          {(state?.history ?? []).map((row) => (
            <div className="pos" key={row.id}>
              <span>{row.symbol}</span>
              <b className={(row.realizedPnlUsdt ?? 0) < 0 ? "down" : "up"}>{row.realizedPnlUsdt == null ? "—" : `${money(row.realizedPnlUsdt)} USDT`}</b>
            </div>
          ))}
        </section>
      </section>
      <details className="panel">
        <summary>{t(lang, "log")}</summary>
        <section className="log">
          {(state?.logs ?? []).slice(0, 12).map((row) => <p key={row.id}><span className="muted">{new Date(row.ts).toLocaleTimeString(lang === "ar" ? "ar" : "en")}</span> {lang === "ar" ? row.ar : row.en}</p>)}
        </section>
        <p className="muted">{t(lang, "limits")} · {state?.limits?.maxPerTradeUsdt ?? "—"} USDT · {t(lang, "stop")} {state?.limits?.stopLossPct ?? 25}% · {t(lang, "target")} {state?.limits?.takeProfitPct ?? 50}%</p>
      </details>
      <footer>{t(lang, "disclaimer")} {t(lang, "attribution")}</footer>
    </main>
  );
}

function ScoreBar({ score }: { score: number }) {
  const clamped = Math.max(-100, Math.min(100, score));
  const width = `${Math.abs(clamped) / 2}%`;
  return (
    <span className="scorebar" aria-hidden="true">
      <i className={clamped >= 0 ? "pos" : "neg"} style={{ width }} />
    </span>
  );
}
