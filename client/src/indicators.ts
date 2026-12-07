// Pure indicator math for the detail-sheet chart — no imports, so it
// is unit-testable from tests/indicators.test.ts and reusable from
// the ChartPanel component.
//
// EMA: seeded with the SMA of the first N closes, then the standard
// EMA formula (k = 2 / (N + 1)). Entries before the seed are null.
// VWAP: cumulative sum(typicalPrice x volume) / cumulative
// sum(volume), typicalPrice = (high + low + close) / 3, accumulating
// from the first candle of the fetched session (intraday only —
// never carried across days). For the derived 10s/30s candles the
// merged volume is used, so VWAP still works. Candles with no volume
// contribute nothing; if a series has no volume at all, VWAP is null
// throughout rather than invented.

export function emaSeries(closes: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (period < 1 || closes.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += closes[i] as number;
  let prev = sum / period; // seed: SMA of the first N closes
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < closes.length; i++) {
    prev = (closes[i] as number) * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function vwapSeries(
  candles: { high: number; low: number; close: number; volume: number }[],
): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let cumPV = 0;
  let cumV = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i] as { high: number; low: number; close: number; volume: number };
    const typical = (c.high + c.low + c.close) / 3;
    cumPV += typical * c.volume;
    cumV += c.volume;
    out[i] = cumV > 0 ? cumPV / cumV : null;
  }
  return out;
}

// ---- Live candle buffer helpers (ChartPanel) ----
// The chart is built live from the dashboard's ~1s price ticks while
// the sheet is open: each tick lands in the current timeframe bucket.
// These are pure so the merge/bucket rules are unit-tested.

export interface LiveCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Start of the timeframe bucket a unix-seconds timestamp falls in. */
export function bucketFor(tsSeconds: number, tfSeconds: number): number {
  return Math.floor(tsSeconds / tfSeconds) * tfSeconds;
}

/**
 * Fold one live tick into a candle buffer: update the forming candle
 * when the tick is in its bucket, otherwise start a new bucket.
 * bucketVolume is the volume traded inside this bucket so far (day
 * cumulative volume minus the volume at bucket start); null keeps
 * the existing volume (volume unknown for this tick).
 */
export function applyTickToCandles(
  candles: LiveCandle[],
  bucketTime: number,
  price: number,
  bucketVolume: number | null,
): LiveCandle[] {
  const last = candles[candles.length - 1];
  // Dec 4 (FIX 4): a tick for a bucket EARLIER than the buffer's
  // last candle is stale (clock skew between the chart seed's
  // exchange timestamps and this device, or a late tick after a
  // timeframe switch). Appending it would make the buffer
  // out-of-order — and lightweight-charts THROWS on setData /
  // update with a time earlier than the last bar, which in React 19
  // unmounts the whole page (the black screen). Drop it; the seed
  // owns past buckets.
  if (last && bucketTime < last.time) return candles;
  if (last && last.time === bucketTime) {
    return [
      ...candles.slice(0, -1),
      {
        ...last,
        close: price,
        high: Math.max(last.high, price),
        low: Math.min(last.low, price),
        volume: bucketVolume ?? last.volume,
      },
    ];
  }
  return [
    ...candles,
    { time: bucketTime, open: price, high: price, low: price, close: price, volume: bucketVolume ?? 0 },
  ];
}

/**
 * Merge freshly fetched seed candles into the live buffer. Seed
 * candles win for CLOSED buckets (their OHLCV is authoritative);
 * the forming bucket (same time as the buffer's last candle) stays
 * tick-driven, because the ticks are fresher than the seed fetch;
 * seed candles newer than the buffer are appended.
 */
export function mergeSeedCandles(buffer: LiveCandle[], seed: LiveCandle[]): LiveCandle[] {
  if (buffer.length === 0) return [...seed];
  const lastTime = (buffer[buffer.length - 1] as LiveCandle).time;
  const byTime = new Map<number, LiveCandle>();
  for (const c of buffer) byTime.set(c.time, c);
  for (const s of seed) {
    if (s.time === lastTime) continue;
    byTime.set(s.time, s);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/**
 * Sort candles strictly ascending by time and drop duplicate times
 * (last one wins) — the shape lightweight-charts demands. Call on
 * every candle list right before setData (Dec 4, FIX 4): a seed or
 * a merged buffer with an out-of-order or duplicate time makes
 * setData THROW, and in React 19 an uncaught throw in an effect
 * unmounts the whole page — the iPhone black screen. This makes a
 * bad seed structurally unable to throw.
 */
export function sortDedupeCandles(candles: LiveCandle[]): LiveCandle[] {
  const byTime = new Map<number, LiveCandle>();
  for (const c of candles) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

// ---- Pre-market high / low (Dec 7) ----
// The MTS chart draws the pre-market session's high and low as
// dashed price lines, so a breakout above the pre-market high (or
// a drop below the pre-market low) is visible at a glance.
// Pre-market = candles before 9:30 AM Eastern on the same day as
// the LATEST candle (the fetched session is intraday-only: Yahoo
// 1m with includePrePost, or Webull's last-10-minutes paging).
// Returns null when there are no pre-market candles yet.
const ET_TIME_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "numeric",
  minute: "numeric",
  hour12: false,
});

function etMinutesOfDay(timeSeconds: number): number {
  const parts = ET_TIME_FMT.formatToParts(new Date(timeSeconds * 1000));
  let h = 0;
  let m = 0;
  for (const p of parts) {
    if (p.type === "hour") h = Number(p.value) % 24;
    if (p.type === "minute") m = Number(p.value);
  }
  return h * 60 + m;
}

export function preMarketHighLow(candles: LiveCandle[]): { high: number; low: number } | null {
  if (candles.length === 0) return null;
  const last = candles[candles.length - 1] as LiveCandle;
  const lastDay = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", dateStyle: "short" }).format(
    new Date(last.time * 1000),
  );
  const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", dateStyle: "short" });
  let high: number | null = null;
  let low: number | null = null;
  for (const c of candles) {
    if (dayFmt.format(new Date(c.time * 1000)) !== lastDay) continue;
    if (etMinutesOfDay(c.time) >= 9 * 60 + 30) continue;
    high = high == null ? c.high : Math.max(high, c.high);
    low = low == null ? c.low : Math.min(low, c.low);
  }
  if (high == null || low == null) return null;
  return { high, low };
}
