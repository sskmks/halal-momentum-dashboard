// Dec 18 MTS-parity pure-logic tests: displayRvol source rules,
// Nasdaq/SEC business parsing, anti-blanking layer, news naming.
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyBusiness,
  computeDisplayRvol,
  headlineNamesTicker,
  mergeBiz,
  normalizeCountry,
  parseNasdaqScreenerRows,
  parseRssItems,
  parseRvolRankData,
  parseSecSubmissions,
} from "../build-test/server.mjs";

test("displayRvol: Webull published rvol10d wins, estimate only where none", () => {
  assert.deepEqual(
    computeDisplayRvol({ published: 5.79, volume: 105_000_000, avgVol10D: 5_700_000, avgVol3M: 688_000 }),
    { value: 5.79, estimated: false },
  );
  const est = computeDisplayRvol({ published: null, volume: 10_000_000, avgVol10D: 2_000_000, avgVol3M: 500_000 });
  assert.equal(est.value, 5);
  assert.equal(est.estimated, true);
  assert.deepEqual(computeDisplayRvol({ published: null, volume: 10, avgVol10D: null, avgVol3M: null }), {
    value: null,
    estimated: false,
  });
});

test("parseRvolRankData reads topActive rvol10d rankValue", () => {
  const out = parseRvolRankData({
    data: [
      { ticker: { symbol: "JUNS" }, values: { rankValue: "5.79", isRatio: false } },
      { ticker: { symbol: "BDRX" }, values: { rankValue: "6.34" } },
      { ticker: { symbol: "BAD" }, values: { rankValue: "" } },
    ],
  });
  assert.deepEqual(out, [
    { symbol: "JUNS", rvol: 5.79 },
    { symbol: "BDRX", rvol: 6.34 },
  ]);
});

test("Nasdaq screener rows carry sector/industry/country; blanks skipped", () => {
  const map = parseNasdaqScreenerRows([
    { symbol: "JUNS", sector: "Health Care", industry: "Biotechnology", country: "United States" },
    { symbol: "BDRX", sector: "Health Care", industry: "Biotechnology", country: "United Kingdom" },
    { symbol: "BLANK", sector: "", industry: "", country: "" },
  ]);
  assert.equal(map.get("JUNS")?.country, "USA");
  assert.equal(map.get("BDRX")?.country, "UK");
  assert.equal(map.has("BLANK"), false);
  assert.equal(normalizeCountry(""), null);
  assert.equal(normalizeCountry(undefined), null);
});

test("business layer never blanks a known value", () => {
  assert.equal(mergeBiz("ZZTEST", { sector: "Technology", industry: "Software", country: "USA" }), true);
  // A later blank Nasdaq row must not erase it.
  assert.equal(mergeBiz("ZZTEST", { sector: "", industry: "", country: null }), false);
  assert.equal(mergeBiz("ZZTEST", { country: "Israel" }), true);
});

test("SEC SIC fallback: industry + country, US state means USA", () => {
  assert.deepEqual(
    parseSecSubmissions({
      sic: "2834",
      sicDescription: "Pharmaceutical Preparations",
      addresses: { business: { country: "United Kingdom", stateOrCountry: "" } },
    }),
    { industry: "Pharmaceutical Preparations", sic: "2834", country: "UK" },
  );
  assert.equal(
    parseSecSubmissions({
      sicDescription: "Pharmaceutical Preparations",
      addresses: { business: { country: null, stateOrCountry: "FL" } },
    }).country,
    "USA",
  );
});

test("SIC industries screen with the same haram rules", () => {
  assert.equal(classifyBusiness("XXXX", "Some Bank", "", "National Commercial Banks", undefined).status, "haram");
  assert.equal(classifyBusiness("XXXX", "Some Insurer", "", "Life Insurance", undefined).status, "haram");
  assert.equal(classifyBusiness("XXXX", "Some Brewer", "", "Malt Beverages", undefined).status, "haram");
  assert.equal(classifyBusiness("XXXX", "Some Pharma", "", "Pharmaceutical Preparations", undefined).status, "clean");
  assert.equal(classifyBusiness("XXXX", "Some Meat", "", "Meat Packing Plants", undefined).status, "unknown");
  assert.equal(classifyBusiness("XXXX", "Some SPAC", "", "Blank Checks", undefined).status, "unknown");
});

test("headlines must name the ticker or company", () => {
  assert.equal(headlineNamesTicker("Why Is Jupiter Neurosciences Stock Skyrocketing?", "JUNS", "JUPITER NEUROSCIENCES, INC."), true);
  assert.equal(headlineNamesTicker("JUNS shares surge on volume", "JUNS"), true);
  assert.equal(headlineNamesTicker("Sector Update: Healthcare Stocks Mixed", "JUNS", "Jupiter Neurosciences Inc"), false);
});

test("RSS parsing keeps title/link/date", () => {
  const items = parseRssItems(
    `<rss><channel><item><title>AAA shares surge</title><link>https://example.com/a</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`,
  );
  assert.equal(items.length, 1);
  assert.equal(items[0]?.title, "AAA shares surge");
});
