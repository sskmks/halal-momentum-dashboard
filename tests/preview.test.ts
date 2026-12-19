// Sign-in preview trimming (worker/src/server.ts): POST /api/preview
// must return ONLY the top 5 rows of the halal view, reduced to the
// five display fields, with the status label computed by the same
// priority as the client's statusLabelKind.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error bundled by tests/run.mjs
import { previewRowsFromDashboard } from "../build-test/server.mjs";

type Dash = Parameters<typeof previewRowsFromDashboard>[0];

function row(over: Record<string, unknown>) {
  return {
    ticker: "AAA",
    displayCountry: "USA",
    list2Verdict: "halal",
    businessStatus: "clean",
    price: 1.23,
    pctChange: 4.56,
    ...over,
  };
}

function dashWith(list2Gainers: unknown[]): Dash {
  return {
    list2Gainers,
    marketOpen: false,
    live: false,
    asOf: "2026-12-18T21:00:00.000Z",
  } as unknown as Dash;
}

test("preview returns only the top 5 halal rows, in order, minimal fields", () => {
  const gainers = ["A", "B", "C", "D", "E", "F", "G"].map((t) => row({ ticker: t }));
  const out = previewRowsFromDashboard(dashWith(gainers));
  assert.equal(out.rows.length, 5);
  assert.deepEqual(out.rows.map((r: { ticker: string }) => r.ticker), ["A", "B", "C", "D", "E"]);
  assert.deepEqual(out.rows[0], { ticker: "A", country: "USA", label: "halal", price: 1.23, pctChange: 4.56 });
  assert.deepEqual(Object.keys(out.rows[0]).sort(), ["country", "label", "pctChange", "price", "ticker"]);
});

test("preview label priority matches statusLabelKind (halal > clean > haram > unknown)", () => {
  const out = previewRowsFromDashboard(dashWith([
    row({ ticker: "H", list2Verdict: "halal", businessStatus: "haram" }),
    row({ ticker: "C", list2Verdict: "check", businessStatus: "clean" }),
    row({ ticker: "X", list2Verdict: "out", businessStatus: "haram" }),
    row({ ticker: "U", list2Verdict: "check", businessStatus: "unknown" }),
  ]));
  assert.deepEqual(out.rows.map((r: { label: string }) => r.label), ["halal", "clean", "haram", "unknown"]);
});

test("preview passes market state + asOf through and tolerates an empty list", () => {
  const out = previewRowsFromDashboard(dashWith([]));
  assert.deepEqual(out.rows, []);
  assert.equal(out.marketOpen, false);
  assert.equal(out.live, false);
  assert.equal(out.asOf, "2026-12-18T21:00:00.000Z");
  const noCountry = previewRowsFromDashboard(dashWith([row({ ticker: "N", displayCountry: undefined })]));
  assert.equal(noCountry.rows[0].country, null);
});
