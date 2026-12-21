// High Momentum tests — run with `npm test`.
// They import the pure rule functions from client/src/momentum.ts
// (compiled to JS first by the test script — see tests/run.mjs).
// No network, no DOM: these prove the five-rule gate itself.
import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error bundled by tests/run.mjs
import { highMomentumRows, isHighMomentumRow, momentumSideRows } from "../build-test/momentum.mjs";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const fresh = new Date(NOW - 60 * 60_000).toISOString(); // 1h old

// A row that passes all five rules; override one field at a time.
const pass = (over: Record<string, unknown> = {}) => ({
  price: 10,
  pctChange: 25,
  displayRvol: 8,
  displaySharesOut: 5_000_000,
  sharesOut: 5_000_000,
  newsAt: fresh,
  businessStatus: "clean",
  list2Verdict: "halal",
  ...over,
});

test("a row passing all five rules qualifies", () => {
  assert.equal(isHighMomentumRow(pass(), NOW), true);
});

test("rule 1 — price must be $1–$25 inclusive", () => {
  assert.equal(isHighMomentumRow(pass({ price: 1 }), NOW), true);
  assert.equal(isHighMomentumRow(pass({ price: 25 }), NOW), true);
  assert.equal(isHighMomentumRow(pass({ price: 0.99 }), NOW), false);
  assert.equal(isHighMomentumRow(pass({ price: 25.01 }), NOW), false);
});

test("rule 2 — gain at least 10%, no lower cut", () => {
  assert.equal(isHighMomentumRow(pass({ pctChange: 10 }), NOW), true);
  assert.equal(isHighMomentumRow(pass({ pctChange: 9.99 }), NOW), false);
  assert.equal(isHighMomentumRow(pass({ pctChange: -3 }), NOW), false);
});

test("rule 3 — real-time RVOL (displayRvol) at least 5x; null fails", () => {
  assert.equal(isHighMomentumRow(pass({ displayRvol: 5 }), NOW), true);
  assert.equal(isHighMomentumRow(pass({ displayRvol: 4.99 }), NOW), false);
  assert.equal(isHighMomentumRow(pass({ displayRvol: null }), NOW), false);
  // The plain rvol fallback the row can display does NOT pass the
  // gate on its own — the rule is Webull's live RVOL (displayRvol),
  // exactly as the Muse MTS scanner applies it.
  assert.equal(isHighMomentumRow(pass({ displayRvol: null, rvol: 40 }), NOW), false);
});

test("rule 4 — float under 20M shares outstanding; null fails", () => {
  assert.equal(isHighMomentumRow(pass({ displaySharesOut: 19_999_999 }), NOW), true);
  assert.equal(isHighMomentumRow(pass({ displaySharesOut: 20_000_000 }), NOW), false);
  assert.equal(isHighMomentumRow(pass({ displaySharesOut: null, sharesOut: null }), NOW), false);
  // Falls back to sharesOut when no display float is published.
  assert.equal(isHighMomentumRow(pass({ displaySharesOut: null, sharesOut: 3_000_000 }), NOW), true);
  assert.equal(isHighMomentumRow(pass({ displaySharesOut: null, sharesOut: 30_000_000 }), NOW), false);
});

test("rule 5 — headline within 4 hours (5-minute future tolerance)", () => {
  assert.equal(isHighMomentumRow(pass({ newsAt: new Date(NOW - 4 * 60 * 60_000).toISOString() }), NOW), true);
  assert.equal(isHighMomentumRow(pass({ newsAt: new Date(NOW - 4 * 60 * 60_000 - 1).toISOString() }), NOW), false);
  assert.equal(isHighMomentumRow(pass({ newsAt: new Date(NOW + 5 * 60_000).toISOString() }), NOW), true);
  assert.equal(isHighMomentumRow(pass({ newsAt: new Date(NOW + 5 * 60_000 + 1).toISOString() }), NOW), false);
  assert.equal(isHighMomentumRow(pass({ newsAt: null }), NOW), false);
  assert.equal(isHighMomentumRow(pass({ newsAt: "not a date" }), NOW), false);
});

test("sides: clean needs businessStatus clean, halal needs list2Verdict halal", () => {
  const rows = [
    { ticker: "BOTH", ...pass() },
    { ticker: "CLEANONLY", ...pass({ list2Verdict: "check" }) },
    { ticker: "HALALONLY", ...pass({ businessStatus: "unknown" }) },
    { ticker: "NEITHER", ...pass({ businessStatus: "haram", list2Verdict: "out" }) },
    { ticker: "FAILGAIN", ...pass({ pctChange: 4 }) },
  ];
  const tickers = (rs: { ticker: string }[]) => rs.map((r) => r.ticker);
  assert.deepEqual(tickers(momentumSideRows(rows, "clean", NOW)), ["BOTH", "CLEANONLY"]);
  assert.deepEqual(tickers(momentumSideRows(rows, "halal", NOW)), ["BOTH", "HALALONLY"]);
  assert.deepEqual(tickers(highMomentumRows(rows, NOW)), ["BOTH", "CLEANONLY", "HALALONLY", "NEITHER"]);
});
