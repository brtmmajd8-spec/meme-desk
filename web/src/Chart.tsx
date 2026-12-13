import { useEffect, useRef } from "react";
import { ColorType, createChart, type IChartApi, type ISeriesApi, type CandlestickData, type UTCTimestamp } from "lightweight-charts";

export function PriceChart({ candles }: { candles: Array<{ time: number; open: number; high: number; low: number; close: number }> }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);

  useEffect(() => {
    if (!host.current) return;
    const next = createChart(host.current, {
      autoSize: true,
      height: 260,
      layout: { background: { type: ColorType.Solid, color: "#10141b" }, textColor: "#c9c3b6", fontFamily: "Tahoma, sans-serif" },
      grid: { vertLines: { color: "#1c2330" }, horzLines: { color: "#1c2330" } },
      rightPriceScale: { borderColor: "#2a3142" },
      timeScale: { borderColor: "#2a3142", timeVisible: true, secondsVisible: false },
    });
    series.current = next.addCandlestickSeries({
      upColor: "#3dd68c",
      downColor: "#ff5d73",
      borderVisible: false,
      wickUpColor: "#3dd68c",
      wickDownColor: "#ff5d73",
    });
    chart.current = next;
    return () => next.remove();
  }, []);

  useEffect(() => {
    const rows: CandlestickData[] = candles
      .filter((candle) => candle.time > 0)
      .map((candle) => ({ time: (candle.time > 1e12 ? Math.floor(candle.time / 1000) : candle.time) as UTCTimestamp, open: candle.open, high: candle.high, low: candle.low, close: candle.close }));
    const last = rows[rows.length - 1]?.close ?? 1;
    const precision = last >= 1 ? 2 : last >= 0.01 ? 4 : last >= 0.0001 ? 6 : 8;
    series.current?.applyOptions({ priceFormat: { type: "price", precision, minMove: 10 ** -precision } });
    series.current?.setData(rows);
    chart.current?.timeScale().fitContent();
  }, [candles]);

  return <div ref={host} className="chart-box" />;
}

export function EquityCurve({ points, empty }: { points: Array<{ t: number; equity: number }>; empty: string }) {
  if (points.length < 2) return <p className="muted">{empty}</p>;
  const values = points.map((point) => point.equity);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const width = 320;
  const height = 90;
  const step = width / (points.length - 1);
  const d = points.map((point, index) => `${index === 0 ? "M" : "L"} ${index * step} ${height - ((point.equity - min) / span) * (height - 8) - 4}`).join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="curve" role="img">
      <path d={d} fill="none" stroke="#e8a15a" strokeWidth="2" />
    </svg>
  );
}
