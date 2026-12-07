// Indicator-math tests — run with `npm test`.
// They import the pure functions straight from client/src/indicators.ts
// (compiled to JS first by the test script — see tests/run.mjs).
// No network, no DOM: these prove the EMA/VWAP math themselves.
import test from "node:test";
import assert from "node:assert/strict";
import { applyTickToCandles, bucketFor, emaSeries, mergeSeedCandles, preMarketHighLow, sortDedupeCandles, vwapSeries } from "../build-test/indicators.mjs";

const approx = (a: number | null, b: number, eps = 1e-9) => {
  assert.ok(a !== null && Math.abs(a - b) < eps, `expected ${b}, got ${a}`);
};

test("EMA: seeded with the SMA of the first N closes, then standard formula", () => {
  // Closes 10, 12, 14, 16, 18 — EMA5 seed = SMA(10..18) = 14.
  const out = emaSeries([10, 12, 14, 16, 18, 20], 5);
  assert.deepEqual(out.slice(0, 4), [null, null, null, null]);
  approx(out[4], 14);
  // k = 2/6 = 1/3; next = 20*(1/3) + 14*(2/3) = 16.
  approx(out[5], 16);
  // Fewer closes than the period -> all null, never a crash.
  assert.deepEqual(emaSeries([10, 12], 5), [null, null]);
  assert.deepEqual(emaSeries([], 5), []);
});

test("EMA 20 needs 20 candles", () => {
  const closes = Array.from({ length: 25 }, (_, i) => 100 + i);
  const out = emaSeries(closes, 20);
  assert.equal(out.slice(0, 19).every((v) => v === null), true);
  assert.ok(out[19] !== null);
  assert.ok(out[24] !== null);
  assert.deepEqual(emaSeries(closes.slice(0, 10), 20), new Array(10).fill(null));
});

test("VWAP: cumulative typical-price x volume over cumulative volume", () => {
  // Candle 1: typical (10+12+11)/3 = 11, vol 100 -> VWAP 11.
  // Candle 2: typical (12+14+13)/3 = 13, vol 100 -> (1100+1300)/200 = 12.
  const out = vwapSeries([
    { high: 12, low: 10, close: 11, volume: 100 },
    { high: 14, low: 12, close: 13, volume: 100 },
    { high: 15, low: 13, close: 14, volume: 0 },
  ]);
  approx(out[0], 11);
  approx(out[1], 12);
  // Zero-volume candle adds nothing — VWAP stays 12.
  approx(out[2], 12);
  // No volume at all -> null throughout, never invented.
  assert.deepEqual(
    vwapSeries([
      { high: 12, low: 10, close: 11, volume: 0 },
      { high: 14, low: 12, close: 13, volume: 0 },
    ]),
    [null, null],
  );
  assert.deepEqual(vwapSeries([]), []);
});

test("live buffer: ticks fold into the forming candle, new bucket starts fresh", () => {
  // 10:00:05 falls in the 10:00:00 15s bucket.
  assert.equal(bucketFor(1796396405, 15), 1796396400);
  assert.equal(bucketFor(1796396405, 60), 1796396400);
  assert.equal(bucketFor(1796396405, 300), 1796396400);
  let buf = applyTickToCandles([], 1796396400, 100, 0);
  assert.deepEqual(buf, [{ time: 1796396400, open: 100, high: 100, low: 100, close: 100, volume: 0 }]);
  buf = applyTickToCandles(buf, 1796396400, 102, 500);
  assert.deepEqual(buf, [{ time: 1796396400, open: 100, high: 102, low: 100, close: 102, volume: 500 }]);
  buf = applyTickToCandles(buf, 1796396400, 99, 700);
  assert.deepEqual(buf, [{ time: 1796396400, open: 100, high: 102, low: 99, close: 99, volume: 700 }]);
  // Next bucket starts a fresh candle; null volume keeps 0, never overwrites.
  buf = applyTickToCandles(buf, 1796396415, 99.5, null);
  assert.equal(buf.length, 2);
  assert.deepEqual(buf[1], { time: 1796396415, open: 99.5, high: 99.5, low: 99.5, close: 99.5, volume: 0 });
  buf = applyTickToCandles(buf, 1796396415, 100, null);
  assert.equal(buf[1]?.volume, 0);
});

test("live buffer: seed merge keeps the forming bucket tick-driven, seed wins closed buckets", () => {
  const live = [
    { time: 100, open: 10, high: 11, low: 9, close: 10.5, volume: 100 },
    { time: 110, open: 10.5, high: 10.8, low: 10.2, close: 10.6, volume: 50 },
  ];
  // Seed has an updated closed bucket (time 100) and the same forming
  // bucket (time 110) with staler values, plus a newer bucket (120).
  const seed = [
    { time: 100, open: 10, high: 11.5, low: 9, close: 11, volume: 130 },
    { time: 110, open: 10.5, high: 10.6, low: 10.4, close: 10.5, volume: 20 },
    { time: 120, open: 10.5, high: 10.9, low: 10.5, close: 10.8, volume: 80 },
  ];
  const merged = mergeSeedCandles(live, seed);
  assert.equal(merged.length, 3);
  assert.deepEqual(merged[0], { time: 100, open: 10, high: 11.5, low: 9, close: 11, volume: 130 });
  assert.deepEqual(merged[1], { time: 110, open: 10.5, high: 10.8, low: 10.2, close: 10.6, volume: 50 });
  assert.deepEqual(merged[2], { time: 120, open: 10.5, high: 10.9, low: 10.5, close: 10.8, volume: 80 });
  assert.deepEqual(mergeSeedCandles([], seed), seed);
});

test("FIX 4: stale ticks (earlier bucket) are dropped, never appended out of order", () => {
  // Buffer ends at bucket 110; a tick for bucket 100 is stale
  // (clock skew / late tick) — appending it would make the buffer
  // out-of-order and lightweight-charts would throw on update.
  let buf = applyTickToCandles([], 110, 100, 0);
  const dropped = applyTickToCandles(buf, 100, 99, 500);
  assert.equal(dropped, buf); // same array, unchanged
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0]?.time, 110);
  // Same bucket still folds in; a later bucket still appends.
  buf = applyTickToCandles(buf, 110, 101, 10);
  assert.equal(buf.length, 1);
  buf = applyTickToCandles(buf, 120, 102, 20);
  assert.equal(buf.length, 2);
});

test("FIX 4: sortDedupeCandles gives strictly ascending, unique times for setData", () => {
  const inList = [
    { time: 120, open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: 100, open: 2, high: 2, low: 2, close: 2, volume: 2 },
    { time: 110, open: 3, high: 3, low: 3, close: 3, volume: 3 },
    { time: 100, open: 4, high: 4, low: 4, close: 4, volume: 4 }, // duplicate: last wins
  ];
  const out = sortDedupeCandles(inList);
  assert.deepEqual(
    out.map((c) => c.time),
    [100, 110, 120],
  );
  assert.equal(out[0]?.open, 4); // last duplicate wins
  assert.deepEqual(sortDedupeCandles([]), []);
  // Already-sorted input passes through unchanged.
  const sorted = [
    { time: 100, open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: 110, open: 2, high: 2, low: 2, close: 2, volume: 2 },
  ];
  assert.deepEqual(sortDedupeCandles(sorted), sorted);
});

test("pre-market high/low: only candles before 9:30 AM ET on the latest candle's day", () => {
  // Monday 2026-12-07, EST (UTC-5): 08:00 ET = 1796648400,
  // 08:30 = 1796650200, 09:29 = 1796653740, 09:30 = 1796653800,
  // 10:00 = 1796655600.
  const pm = preMarketHighLow([
    { time: 1796648400, open: 100, high: 102, low: 99, close: 101, volume: 100 },
    { time: 1796650200, open: 101, high: 105, low: 100, close: 104, volume: 200 },
    { time: 1796653740, open: 104, high: 104, low: 98, close: 99, volume: 300 },
    { time: 1796653800, open: 99, high: 110, low: 95, close: 108, volume: 400 }, // 09:30 — regular session, excluded
    { time: 1796655600, open: 108, high: 109, low: 90, close: 107, volume: 500 }, // 10:00 — excluded
  ]);
  assert.deepEqual(pm, { high: 105, low: 98 });
  // No pre-market candles yet (sheet opened after the open) -> null.
  assert.equal(
    preMarketHighLow([
      { time: 1796653800, open: 99, high: 110, low: 95, close: 108, volume: 400 },
      { time: 1796655600, open: 108, high: 109, low: 90, close: 107, volume: 500 },
    ]),
    null,
  );
  assert.equal(preMarketHighLow([]), null);
});
