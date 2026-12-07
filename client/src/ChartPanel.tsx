// Live candlestick chart for the detail sheet (user, Dec 4): shown
// when a ticker is tapped, with timeframe buttons [10s] [15s] [30s]
// [1m] [5m], default 1m. Data is FREE, no key, no paid service.
//
// HOW THE CANDLES ARE BUILT (verified live Dec 4): Webull's intraday
// chart endpoint returns only the latest forming candle per request
// UNLESS a timestamp is given — with ?timestamp=<unix-seconds> it
// returns exactly the candle at that timestamp, so the server pages
// the last 10 minutes of real history (see server.ts fetchWebullChart).
//   • 1m / 5m are seeded with today's full 1m history from Yahoo
//     Finance's free public chart API (5m aggregated from it), then
//     keep growing live.
//   • 10s / 15s / 30s are seeded with that real Webull history
//     (10s = merged pairs of 5s candles, 30s = merged pairs of 15s)
//     and then keep growing live; if the history fetch fails, they
//     fall back to being built live from Webull's latest forming
//     candle, exactly as before.
//   • While the sheet is open, every ~1s live price tick (and the
//     day-volume delta for the bucket) folds into the forming candle,
//     so all five timeframes move second by second. A chart refetch
//     every 5s re-seeds closed buckets from the server; the forming
//     bucket always stays tick-driven.
//   • FIX 4 (Dec 4): the ticks arrive through a REF (tickRef), not
//     through props — App stops re-rendering the whole page on
//     every ~1s liveTick while the sheet is open (that full-page
//     repaint storm, landing ~1s after the tap, is what blacked the
//     ENTIRE iPhone screen out and left it black: in React 19 an
//     uncaught throw in an effect unmounts the whole root, and the
//     page background is black). The chart reads the ref on its own
//     1s interval instead. Canvas updates are throttled to at most
//     every 2s (the DOM countdown / OHLCV / legend still tick every
//     second), series.update() is never called before the first
//     setData, and every candle list is sorted + deduped before
//     setData so a bad seed can never throw.
// Look: BLACK background (#000000, at the user's direction — not the
// dashboard charcoal), green up / red down candles. Overlaid lines,
// all recomputed on every data update:
//   EMA 5  — green  (#12d69a, the dashboard gain color)
//   EMA 9  — orange (#f7a832)
//   EMA 20 — red    (#ff6363, the dashboard loss color)
//   VWAP   — white  (#ffffff)
// EMAs are seeded with the SMA of their first N closes (standard
// formula — see indicators.ts). VWAP accumulates from the first
// candle of the fetched session (intraday only). An EMA with fewer
// than N candles simply doesn't draw — never a crash. A small
// legend over the chart shows each line Robinhood-style
// ("EMA (9) 452.05") with live values. A countdown next to the Live
// indicator shows the seconds left in the current candle (M:SS),
// and an OHLCV row above the chart shows the forming candle's
// O / H / L / C / V live with every tick.

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CandlestickSeries,
  ColorType,
  LineSeries,
  LineStyle,
  createChart,
  type CandlestickData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type LineData,
  type UTCTimestamp,
} from "lightweight-charts";
import { api } from "./api";
import {
  applyTickToCandles,
  bucketFor,
  emaSeries,
  mergeSeedCandles,
  preMarketHighLow,
  sortDedupeCandles,
  vwapSeries,
  type LiveCandle,
} from "./indicators";
import type { ChartTimeframe, SheetTick } from "./types";

const TIMEFRAMES: ChartTimeframe[] = ["10s", "15s", "30s", "1m", "5m"];
const TF_SECONDS: Record<ChartTimeframe, number> = {
  "10s": 10,
  "15s": 15,
  "30s": 30,
  "1m": 60,
  "5m": 300,
};
const CHART_HEIGHT = 260;

// Hoisted style objects (Dec 4): passing a fresh inline style on
// every render makes React re-apply it to the chart container on
// every ~1s live-tick re-render — part of the repaint churn that
// blacked the screen out on iOS. Module-level constants are
// applied once.
// The chart wrapper gets its own compositing layer (translateZ(0)
// + will-change + isolation) so the lightweight-charts <canvas> is
// isolated from the page's ~1s repaint churn; on iOS Safari that
// churn could composite the canvas black. Same isolation on the
// detail sheet panel in App.tsx.
const CHART_WRAPPER_STYLE: React.CSSProperties = {
  background: "#000000",
  transform: "translateZ(0)",
  willChange: "transform",
  isolation: "isolate",
};
const CHART_CONTAINER_STYLE: React.CSSProperties = {
  height: CHART_HEIGHT,
  width: "100%",
  background: "#000000",
};

// Countdown to the current candle's close (M:SS — "0:08" on 10s,
// "4:17" on 5m), aligned to the active timeframe's bucket via
// wall-clock time, so it follows timeframe switches instantly.
// Its own component with its own 1s interval (Dec 4): the interval
// used to live on ChartPanel and re-render the WHOLE panel — chart
// container, legend, OHLCV — every second on top of the ~1s
// live-tick updates. Now only this span re-renders.
function CountdownPill({ timeframe }: { timeframe: ChartTimeframe }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const tfSeconds = TF_SECONDS[timeframe];
  const remain = tfSeconds - (Math.floor(nowMs / 1000) % tfSeconds);
  const countdown = `${Math.floor(remain / 60)}:${String(remain % 60).padStart(2, "0")}`;
  return (
    <span
      className="num rounded-md px-1.5 py-0.5 normal-case tracking-normal"
      style={{ background: "rgba(18,214,154,0.15)", color: "#12d69a" }}
      aria-label={`Candle closes in ${countdown}`}
    >
      {countdown}
    </span>
  );
}

const LINES = [
  { key: "ema5", label: "EMA (5)", color: "#12d69a", period: 5 },
  { key: "ema9", label: "EMA (9)", color: "#f7a832", period: 9 },
  { key: "ema20", label: "EMA (20)", color: "#ff6363", period: 20 },
  { key: "vwap", label: "VWAP", color: "#ffffff", period: 0 },
] as const;

type LineKey = (typeof LINES)[number]["key"];

function fmtLine(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v >= 100 ? v.toFixed(2) : v >= 10 ? v.toFixed(3) : v.toFixed(4);
}

function emptyBuffers(): Record<ChartTimeframe, LiveCandle[]> {
  return { "10s": [], "15s": [], "30s": [], "1m": [], "5m": [] };
}

export function ChartPanel({
  ticker,
  tickRef,
}: {
  ticker: string;
  // Latest live price/volume for this ticker, held in a ref App
  // writes on every ~1s liveTick (FIX 4): a prop would re-render
  // this panel on every tick, and App's own re-render is what the
  // sheet-open gate is avoiding. The panel polls the ref itself.
  tickRef: { current: SheetTick | null };
}) {
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("1m");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const lineSeriesRef = useRef<Record<LineKey, ISeriesApi<"Line"> | null>>({
    ema5: null,
    ema9: null,
    ema20: null,
    vwap: null,
  });
  // One live candle buffer per timeframe, kept while the sheet is open.
  const buffersRef = useRef<Record<ChartTimeframe, LiveCandle[]>>(emptyBuffers());
  // Day-cumulative volume at the start of each timeframe's forming bucket.
  const bucketStartVolumeRef = useRef<Record<ChartTimeframe, number | null>>({
    "10s": null,
    "15s": null,
    "30s": null,
    "1m": null,
    "5m": null,
  });
  const timeframeRef = useRef<ChartTimeframe>("1m");
  timeframeRef.current = timeframe;
  // FIX 4 guards (Dec 4) — the black screen is the whole page
  // unmounting in React 19 after a chart throw, so the canvas
  // must never be fed a bad update:
  // - hasSeed: only true after the first successful setData. The
  //   tick path must NEVER call series.update() before that —
  //   updating an empty series (or one whose seed is still in
  //   flight) is the throw that blanks the page ~1s after the tap.
  // - lastPaintedTime: the newest candle time ever painted on the
  //   canvas. update() with an earlier time throws — a tick whose
  //   bucket is behind the painted time is skipped, never fed.
  // - lastCanvasPaint: wall clock of the last canvas repaint.
  //   Canvas repaints are throttled to at most every 2s; the DOM
  //   (OHLCV row, legend, countdown) still ticks every second.
  const hasSeedRef = useRef(false);
  const lastCanvasPaintRef = useRef(0);
  const lastPaintedTimeRef = useRef(0);
  // Pre-market high/low price lines (Dec 7): recreated on every
  // repaint from the painted candles, removed before redrawing.
  const pmLinesRef = useRef<IPriceLine[]>([]);
  const [legend, setLegend] = useState<Record<LineKey, number | null>>({
    ema5: null,
    ema9: null,
    ema20: null,
    vwap: null,
  });
  const [candleCount, setCandleCount] = useState(0);
  // OHLCV of the current forming candle (last candle of the active
  // timeframe's buffer), for the readout row above the chart. Null
  // until the first candle exists — the row shows dashes then.
  const [ohlcv, setOhlcv] = useState<{
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  } | null>(null);
  // (The countdown lives in its own CountdownPill component so its
  // 1s tick doesn't re-render this whole panel — see above.)

  const chartQuery = useQuery({
    queryKey: ["chart", ticker, timeframe],
    queryFn: () => api.getChart({ ticker, timeframe }),
    // Live: a fresh seed every 5s while the sheet is open. The
    // Worker caches each (ticker, timeframe) history for 60s and
    // only re-fetches the newest buckets after that, so this never
    // hammers Yahoo or Webull.
    refetchInterval: 5_000,
  });

  // Create the chart once (black background, dashboard gain/loss candles).
  // Width guard (Dec 4): if the sheet is still laying out, the
  // container is 0 wide — creating a 0-width chart makes
  // lightweight-charts misbehave and has been linked to the iOS
  // blackout. In that case wait for the ResizeObserver to fire
  // with a real width, then create it and repaint from the buffer.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let chart: IChartApi | null = null;
    const create = () => {
      if (chart || container.clientWidth === 0) return;
      chart = createChart(container, {
        width: container.clientWidth,
        height: CHART_HEIGHT,
        // No TradingView branding anywhere (user, Dec 4): the chart
        // library's attribution logo is switched off; the data is
        // Webull + Yahoo, never TradingView.
        layout: { background: { type: ColorType.Solid, color: "#000000" }, textColor: "#93a1af", attributionLogo: false },
        grid: { vertLines: { color: "rgba(255,255,255,0.06)" }, horzLines: { color: "rgba(255,255,255,0.06)" } },
        crosshair: { vertLine: { color: "#647383" }, horzLine: { color: "#647383" } },
        rightPriceScale: { borderColor: "#232d38" },
        timeScale: { borderColor: "#232d38", timeVisible: true, secondsVisible: true },
      });
      const candleSeries = chart.addSeries(CandlestickSeries, {
        upColor: "#12d69a",
        downColor: "#ff6363",
        wickUpColor: "#12d69a",
        wickDownColor: "#ff6363",
        borderVisible: false,
      });
      chartRef.current = chart;
      candleSeriesRef.current = candleSeries;
      for (const line of LINES) {
        lineSeriesRef.current[line.key] = chart.addSeries(LineSeries, {
          color: line.color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
      }
      // The chart may have been created after candles already
      // arrived — repaint from the active timeframe's buffer.
      applyCandles(buffersRef.current[timeframeRef.current]);
    };
    create();
    const ro = new ResizeObserver(() => {
      create();
      if (chart) chart.applyOptions({ width: container.clientWidth });
    });
    ro.observe(container);
    return () => {
      ro.disconnect();
      chart?.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      lineSeriesRef.current = { ema5: null, ema9: null, ema20: null, vwap: null };
      pmLinesRef.current = [];
      hasSeedRef.current = false;
      lastPaintedTimeRef.current = 0;
      lastCanvasPaintRef.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push a full candle set (plus all four indicator lines) into the chart.
  // FIX 4 (Dec 4): the list is sorted + deduped first — setData
  // THROWS on an out-of-order or duplicate time, and in React 19
  // an uncaught throw in this effect unmounts the whole page (the
  // iPhone black screen). The setData calls are also wrapped so a
  // chart failure can never propagate out of the effect: the worst
  // case is a stale chart, never a black page. hasSeed flips only
  // after a successful paint with real bars, which is what unlocks
  // the tick path's series.update() calls.
  const applyCandles = (list: LiveCandle[]) => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries) return;
    const clean = sortDedupeCandles(list);
    const bars: CandlestickData[] = clean.map((c) => ({
      time: c.time as UTCTimestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    }));
    const closes = clean.map((c) => c.close);
    const values: Record<LineKey, (number | null)[]> = {
      ema5: emaSeries(closes, 5),
      ema9: emaSeries(closes, 9),
      ema20: emaSeries(closes, 20),
      vwap: vwapSeries(clean),
    };
    const latest: Record<LineKey, number | null> = { ema5: null, ema9: null, ema20: null, vwap: null };
    try {
      candleSeries.setData(bars);
      for (const line of LINES) {
        const series = lineSeriesRef.current[line.key];
        if (!series) continue;
        const points: LineData[] = [];
        values[line.key].forEach((v, i) => {
          const c = clean[i];
          if (v != null && c) points.push({ time: c.time as UTCTimestamp, value: v });
        });
        series.setData(points);
        latest[line.key] = values[line.key][values[line.key].length - 1] ?? null;
      }
      if (bars.length > 0) {
        hasSeedRef.current = true;
        lastPaintedTimeRef.current = clean[clean.length - 1]?.time ?? 0;
        lastCanvasPaintRef.current = Date.now();
        chartRef.current?.timeScale().scrollToRealTime();
      }
      // Pre-market high/low (Dec 7): dashed lines at today's
      // pre-market high/low from the painted candles, redrawn on
      // every repaint so they track the forming session. Nothing
      // draws before the open when there are no pre-market candles.
      for (const line of pmLinesRef.current) {
        try {
          candleSeries.removePriceLine(line);
        } catch {
          // Already gone with a recreated series — nothing to remove.
        }
      }
      pmLinesRef.current = [];
      const pm = preMarketHighLow(clean);
      if (pm && pm.high > pm.low) {
        try {
          pmLinesRef.current = [
            candleSeries.createPriceLine({
              price: pm.high,
              color: "#f7b955",
              lineWidth: 1,
              lineStyle: LineStyle.Dashed,
              axisLabelVisible: true,
              title: "PM High",
            }),
            candleSeries.createPriceLine({
              price: pm.low,
              color: "#7aa2f7",
              lineWidth: 1,
              lineStyle: LineStyle.Dashed,
              axisLabelVisible: true,
              title: "PM Low",
            }),
          ];
        } catch (err) {
          console.error("PM lines failed", err);
        }
      }
    } catch (err) {
      // A chart failure must never take the page down: log it and
      // leave the last good paint on screen. The 5s refetch retries.
      console.error("Chart paint failed", err);
    }
    setLegend(latest);
    setCandleCount(clean.length);
    const lastCandle = clean[clean.length - 1];
    setOhlcv(
      lastCandle
        ? {
            open: lastCandle.open,
            high: lastCandle.high,
            low: lastCandle.low,
            close: lastCandle.close,
            volume: lastCandle.volume,
          }
        : null,
    );
  };

  // Merge a fresh seed into the live buffer (5s refetch or timeframe
  // switch), then repaint the whole chart from the merged buffer.
  useEffect(() => {
    if (!chartQuery.data) return;
    const tf = chartQuery.data.timeframe;
    const merged = mergeSeedCandles(buffersRef.current[tf], chartQuery.data.candles);
    buffersRef.current[tf] = merged;
    if (tf === timeframeRef.current) applyCandles(merged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartQuery.data]);

  // Repaint when switching timeframes (the buffer for it is kept).
  useEffect(() => {
    applyCandles(buffersRef.current[timeframe]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeframe]);

  // Reset the live buffers when the sheet opens a different
  // ticker (the panel does not remount on a ticker change): the
  // old ticker's candles must never merge into the new ticker's
  // chart. Runs on mount too, where the buffers are already empty.
  useEffect(() => {
    buffersRef.current = emptyBuffers();
    bucketStartVolumeRef.current = { "10s": null, "15s": null, "30s": null, "1m": null, "5m": null };
    hasSeedRef.current = false;
    lastPaintedTimeRef.current = 0;
    lastCanvasPaintRef.current = 0;
    setCandleCount(0);
    setOhlcv(null);
    setLegend({ ema5: null, ema9: null, ema20: null, vwap: null });
  }, [ticker]);

  // Fold every live ~1s price tick into the forming candle of the
  // current timeframe (and recompute all four lines on it), so the
  // chart moves every second instead of only every 5s.
  // FIX 4 (Dec 4): the tick comes from tickRef (App writes it on
  // every liveTick) and this panel polls it on its OWN 1s interval
  // — no props, so no App re-render reaches the chart, and the
  // chart keeps moving while the background list stays frozen.
  // The DOM (OHLCV row, legend) updates on every tick; the CANVAS
  // repaints at most every 2s, and never before the first seed
  // (series.update() on an unseeded series) and never for a time
  // earlier than the last painted bar (update() throws on those,
  // and a throw here unmounts the whole page in React 19).
  useEffect(() => {
    const applyLiveTick = () => {
      const tick = tickRef.current;
      if (!tick || !Number.isFinite(tick.price)) return;
      const livePrice = tick.price;
      const liveVolume = tick.volume;
      const tf = timeframeRef.current;
      const sec = TF_SECONDS[tf];
      const bucket = bucketFor(Math.floor(Date.now() / 1000), sec);
      const buf = buffersRef.current[tf];
      const last = buf[buf.length - 1];
      if (!last || last.time !== bucket) {
        // New bucket: remember the day volume at its start so the
        // bucket's volume is the delta since then.
        bucketStartVolumeRef.current[tf] = liveVolume;
      }
      const startVol = bucketStartVolumeRef.current[tf];
      const bucketVolume =
        liveVolume != null && startVol != null ? Math.max(0, liveVolume - startVol) : null;
      const next = applyTickToCandles(buf, bucket, livePrice, bucketVolume);
      buffersRef.current[tf] = next;
      const updated = next[next.length - 1];
      if (!updated) return;
      // DOM first: cheap text updates, every tick, even pre-seed.
      setOhlcv({
        open: updated.open,
        high: updated.high,
        low: updated.low,
        close: updated.close,
        volume: updated.volume,
      });
      const closes = next.map((c) => c.close);
      const values: Record<LineKey, (number | null)[]> = {
        ema5: emaSeries(closes, 5),
        ema9: emaSeries(closes, 9),
        ema20: emaSeries(closes, 20),
        vwap: vwapSeries(next),
      };
      const latest: Record<LineKey, number | null> = { ema5: null, ema9: null, ema20: null, vwap: null };
      for (const line of LINES) {
        latest[line.key] = values[line.key][values[line.key].length - 1] ?? null;
      }
      setLegend(latest);
      setCandleCount(next.length);
      // Canvas: gated, throttled, and never allowed to throw.
      if (!hasSeedRef.current) return;
      if (updated.time < lastPaintedTimeRef.current) return;
      const now = Date.now();
      if (now - lastCanvasPaintRef.current < 2000) return;
      const candleSeries = candleSeriesRef.current;
      if (!candleSeries) return;
      try {
        candleSeries.update({
          time: updated.time as UTCTimestamp,
          open: updated.open,
          high: updated.high,
          low: updated.low,
          close: updated.close,
        });
        for (const line of LINES) {
          const series = lineSeriesRef.current[line.key];
          const v = latest[line.key];
          if (series && v != null) series.update({ time: updated.time as UTCTimestamp, value: v });
        }
        lastPaintedTimeRef.current = updated.time;
        lastCanvasPaintRef.current = now;
      } catch (err) {
        console.error("Chart tick update failed", err);
      }
    };
    const id = window.setInterval(applyLiveTick, 1000);
    applyLiveTick();
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasData = candleCount > 0;

  return (
    <section aria-label={`${ticker} chart`} className="mt-5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Chart timeframe">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => setTimeframe(tf)}
              aria-pressed={timeframe === tf}
              className="rounded-full border px-2.5 py-1 text-xs font-bold"
              style={
                timeframe === tf
                  ? { background: "var(--accent)", borderColor: "var(--accent)", color: "var(--accent-text)" }
                  : { borderColor: "var(--accent)", color: "var(--accent)", background: "transparent", opacity: 0.85 }
              }
            >
              {tf}
            </button>
          ))}
        </div>
        <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
          <span
            className="inline-block h-2 w-2 rounded-full"
            style={{ background: chartQuery.isFetching ? "#f7b955" : "#12d69a" }}
            aria-hidden
          />
          {chartQuery.isFetching ? "Updating" : "Live"}
          {/* Countdown to the current candle's close (M:SS), ticking
              every second — Robinhood shows "0:08" next to the price.
              Own component: its 1s tick re-renders only this pill. */}
          <CountdownPill timeframe={timeframe} />
        </span>
      </div>
      {/* OHLCV of the forming candle, Robinhood style: "O 452.04
          H 452.04 L 451.72 C 451.88 V 2,074" — live with every tick,
          dashes until the first candle exists. */}
      <div className="mb-2 flex flex-wrap gap-x-3 gap-y-0.5 text-[13px]" aria-label="Current candle OHLCV">
        {(
          [
            ["O", ohlcv?.open],
            ["H", ohlcv?.high],
            ["L", ohlcv?.low],
            ["C", ohlcv?.close],
          ] as const
        ).map(([label, v]) => (
          <span key={label} className="flex items-baseline gap-1">
            <span className="font-semibold text-[var(--dim)]">{label}</span>
            <span className="num font-bold text-[var(--text)]">
              {v != null && Number.isFinite(v) ? v.toFixed(2) : "—"}
            </span>
          </span>
        ))}
        <span className="flex items-baseline gap-1">
          <span className="font-semibold text-[var(--dim)]">V</span>
          <span className="num font-bold text-[var(--text)]">
            {ohlcv != null
              ? ohlcv.volume.toLocaleString("en-US", { maximumFractionDigits: 0 })
              : "—"}
          </span>
        </span>
      </div>
      <div className="relative overflow-hidden rounded-2xl ring-1 ring-inset ring-white/10" style={CHART_WRAPPER_STYLE}>
        <div ref={containerRef} style={CHART_CONTAINER_STYLE} />
        {hasData && (
          <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-x-3 gap-y-0.5 rounded-lg bg-black/60 px-2 py-1 text-[11px] font-semibold">
            {LINES.map((line) => (
              <span key={line.key} className="flex items-center gap-1">
                <span className="text-white/85">{line.label}</span>
                <span className="num" style={{ color: line.color }}>
                  {fmtLine(legend[line.key])}
                </span>
              </span>
            ))}
          </div>
        )}
        {!hasData && !chartQuery.isPending && (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-[var(--dim)]">
            {chartQuery.isError ? "Chart unavailable right now." : "No chart data yet."}
          </p>
        )}
        {chartQuery.isPending && (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-[var(--dim)]">Loading chart…</p>
        )}
      </div>
    </section>
  );
}
