// Screening-logic tests — run with `npm test`.
// They import the pure functions straight from worker/src/server.ts
// (compiled to JS first by the test script — see tests/run.mjs).
// No network, no database: these prove the rules themselves.
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyBusiness,
  countPillars,
  list2VerdictFor,
  webullRankType,
  inRefreshWindow,
} from "../build-test/server.mjs";

const EMPTY_SOURCES = {
  mxStatus: "unknown",
  mxAt: null,
  musaffaStatus: "unknown",
  musaffaAt: null,
  zoyaStatus: "unknown",
  zoyaAt: null,
};

test("business-only screen: haram businesses are haram, ratios never consulted", () => {
  // Wine trader (the user's own example) — industry says food, business is alcohol.
  assert.equal(classifyBusiness("TWG", "The Wine Group", "Consumer Staples", "Packaged Foods", undefined).status, "haram");
  assert.equal(classifyBusiness("MO", "Altria", "Consumer Staples", "Tobacco", undefined).status, "haram");
  assert.equal(classifyBusiness("DKNG", "DraftKings", "Consumer Discretionary", "Gambling", undefined).status, "haram");
  // A conventional bank is haram by business (riba), even though no ratio is checked.
  assert.equal(classifyBusiness("JPM", "JPMorgan", "Finance", "Major Banks", undefined).status, "haram");
  // Clean-business name that AAOIFI ratio screens reject must be IN here
  // (ratios are ignored by design — this is the user's confirmed rule).
  assert.equal(classifyBusiness("VGAS", "Verona Pharma", "Health Care", "Biotechnology", undefined).status, "clean");
});

test("business-only screen: unknown is NEVER guessed clean", () => {
  // No industry at all -> unknown, never clean.
  assert.equal(classifyBusiness("XXXX", "Some New Listing", "", "", undefined).status, "unknown");
  // Beverage company — can't tell soda from alcohol.
  assert.equal(
    classifyBusiness("FIZZ", "National Beverage", "Consumer Staples", "Beverages (Production/Distribution)", undefined).status,
    "unknown",
  );
  // SPAC — no operating business yet.
  assert.equal(classifyBusiness("SPAC", "Blank Check Co", "Finance", "Blank Checks", undefined).status, "unknown");
  // Ordinary operating company with a real industry -> clean.
  assert.equal(classifyBusiness("AAPL", "Apple Inc", "Technology", "Computer Manufacturing", undefined).status, "clean");
});

test("business-only screen: user override beats the automatic verdict both ways", () => {
  assert.equal(
    classifyBusiness("AAPL", "Apple Inc", "Technology", "Computer Manufacturing", { status: "haram", reason: "marked by user" })
      .status,
    "haram",
  );
  assert.equal(
    classifyBusiness("FIZZ", "National Beverage", "Consumer Staples", "Beverages (Production/Distribution)", {
      status: "clean",
      reason: "checked: soda only",
    }).status,
    "clean",
  );
});

test("5 Pillars: all five must pass; unchecked values fail, never pass", () => {
  const now = Date.now();
  const base = { price: 5, pctChange: 25, rvol: 8, sharesOut: 5_000_000, newsAtMs: now - 60 * 60_000 };
  assert.equal(countPillars(base, 10, now), 5);
  // Each single failure drops it below 5.
  assert.equal(countPillars({ ...base, price: 25 }, 10, now), 4); // price $2-$20
  assert.equal(countPillars({ ...base, pctChange: 5 }, 10, now), 4); // gain 10%+
  assert.equal(countPillars({ ...base, rvol: 4.9 }, 10, now), 4); // RVOL 5x
  assert.equal(countPillars({ ...base, sharesOut: 10_000_000 }, 10, now), 4); // float < 10M
  assert.equal(countPillars({ ...base, newsAtMs: now - 5 * 60 * 60_000 }, 10, now), 4); // headline < 4h
  // Unchecked (null) pillars fail — never passed on a guess.
  assert.equal(countPillars({ ...base, rvol: null, sharesOut: null, newsAtMs: null }, 10, now), 2);
  // Pre-market gain threshold is 2%.
  assert.equal(countPillars({ ...base, pctChange: 3 }, 2, now), 5);
  assert.equal(countPillars({ ...base, pctChange: 1.5 }, 2, now), 4);
});

test("List 2: halal when ANY ONE of MX / Musaffa / Zoya says halal; unchecked is never halal", () => {
  assert.equal(list2VerdictFor({ ...EMPTY_SOURCES, zoyaStatus: "compliant", zoyaAt: new Date() }).verdict, "halal");
  assert.equal(list2VerdictFor({ ...EMPTY_SOURCES, mxStatus: "compliant", mxAt: new Date() }).verdict, "halal");
  assert.equal(list2VerdictFor(EMPTY_SOURCES).verdict, "check");
  assert.equal(list2VerdictFor({ ...EMPTY_SOURCES, mxStatus: "not_compliant", mxAt: new Date() }).verdict, "out");
  assert.equal(list2VerdictFor({ ...EMPTY_SOURCES, musaffaStatus: "doubtful", musaffaAt: new Date() }).verdict, "out");
  // One halal + one not-halal -> halal (any one is enough).
  assert.equal(
    list2VerdictFor({ ...EMPTY_SOURCES, mxStatus: "compliant", mxAt: new Date(), zoyaStatus: "not_compliant", zoyaAt: new Date() })
      .verdict,
    "halal",
  );
});

test("session logic: pre-market / regular / after-hours by ET", () => {
  // 2026-12-03 is a Thursday. 08:00 ET = pre-market, 12:00 ET = 1d, 18:00 ET = after-hours.
  assert.equal(webullRankType(new Date("2026-12-03T13:00:00Z")), "preMarket"); // 08:00 EST
  assert.equal(webullRankType(new Date("2026-12-03T17:00:00Z")), "1d"); // 12:00 EST
  assert.equal(webullRankType(new Date("2026-12-03T23:00:00Z")), "afterMarket"); // 18:00 EST
  assert.equal(inRefreshWindow(new Date("2026-12-03T17:00:00Z")), true);
  assert.equal(inRefreshWindow(new Date("2026-12-05T17:00:00Z")), false); // Saturday
  assert.equal(inRefreshWindow(new Date("2026-12-03T08:00:00Z")), false); // 03:00 ET, before 4 AM
});
