// Screening-logic tests — run with `npm test`.
// They import the pure functions straight from worker/src/server.ts
// (compiled to JS first by the test script — see tests/run.mjs).
// No network, no database: these prove the rules themselves.
import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateCandles,
  buildDashboardFromSnapshot,
  classifyBusiness,
  historyBaseStamps,
  list2VerdictFor,
  mergeBaseCandlesInto,
  mergeCandleLists,
  mergeCandlePairs,
  parseOptionRankData,
  parseWebullChartData,
  parseYahooChartData,
  rateNews,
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

test("business-only screen: meat rule — JBS is haram, a generic meat business is unverified, never clean", () => {
  // JBS (pork processor) is haram by seed — the Dec 7 catch.
  assert.equal(classifyBusiness("JBS", "JBS S.A.", "Consumer Staples", "Meat/Poultry/Fish", undefined).status, "haram");
  assert.equal(
    classifyBusiness("JBS", "JBS S.A.", "Consumer Staples", "Meat/Poultry/Fish", undefined).reason,
    "Pork processing — JBS",
  );
  // A generic meat business can't be verified pork-free: unknown, never clean.
  assert.equal(
    classifyBusiness("XXXX", "Some Meat Co", "Consumer Staples", "Meat/Poultry/Fish", undefined).status,
    "unknown",
  );
  // Tyson / Hormel stay haram by seed.
  assert.equal(classifyBusiness("TSN", "Tyson Foods", "Consumer Staples", "Meat/Poultry/Fish", undefined).status, "haram");
  // A manual override still wins over the meat rule either way.
  assert.equal(
    classifyBusiness("XXXX", "Some Meat Co", "Consumer Staples", "Meat/Poultry/Fish", { status: "clean", reason: "checked: beef only" })
      .status,
    "clean",
  );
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

test("list membership (Dec 19): NO 5 Pillars gating — clean = business screen only, halal = any one source", () => {
  // Every row below FAILS the old pillars on price / gain / RVOL /
  // float / news — under the removed filter none of them could show.
  // Under the current rule they are members on their halal rule alone.
  const row = (over) => ({
    ticker: "XXXX", name: "Some Co", price: 55, change: 0.8, pctChange: 1.5,
    volume: 10_000, marketCap: 900_000_000, nasdaqPath: "/market-activity/stocks/xxxx",
    sector: "", industry: "", businessStatus: "unknown", businessReason: "",
    avgVol: null, rvol: 0.5, sharesOut: 500_000_000,
    newsTitle: null, newsUrl: null, newsAt: null,
    mxStatus: "unknown", mxAt: null, musaffaStatus: "unknown", musaffaAt: null,
    zoyaStatus: "unknown", zoyaAt: null,
    ...over,
  });
  const snap = {
    asOf: new Date(), scanAsOf: new Date(), totalInRange: 0, gainersCount: 3,
    source: "1d", halalTickers: [], starredTickers: [], overrides: [],
    rows: [
      // Business-clean, but $55, +1.5%, RVOL 0.5x, 500M float, no news.
      row({ ticker: "CLNA", name: "Clean Tech Co", sector: "Technology", industry: "Computer Manufacturing", businessStatus: "clean" }),
      // Haram business (bank) BUT Zoya-halal, $0.50, +0.5%, no news:
      // List 2 membership ignores the business screen and the pillars.
      row({ ticker: "HLAL", name: "Some Bank", sector: "Finance", industry: "Major Banks", businessStatus: "haram", price: 0.5, pctChange: 0.5, zoyaStatus: "compliant", zoyaAt: new Date() }),
      // Haram business and no halal verdict anywhere: in NEITHER list.
      row({ ticker: "HRMB", name: "Other Bank", sector: "Finance", industry: "Major Banks", businessStatus: "haram" }),
    ],
  };
  const dash = buildDashboardFromSnapshot(snap);
  const cleanTickers = dash.cleanMovers.map((r) => r.ticker);
  const halalTickers = dash.list2Gainers.map((r) => r.ticker);
  assert.ok(cleanTickers.includes("CLNA"), "clean list includes a name failing every old pillar");
  assert.ok(!cleanTickers.includes("HLAL") && !cleanTickers.includes("HRMB"));
  assert.ok(halalTickers.includes("HLAL"), "halal list includes a name failing every old pillar");
  assert.ok(!halalTickers.includes("CLNA") && !halalTickers.includes("HRMB"));
  assert.equal(dash.cleanCount, 1);
  assert.equal(dash.list2PassCount, 1);
  // The pillars payload is gone entirely — no counts, no lists, no per-row count.
  assert.ok(!("pillarCount" in dash) && !("pillarMovers" in dash));
  assert.ok(!("list2PillarCount" in dash) && !("list2PillarMovers" in dash));
  assert.ok(dash.rows.every((r) => !("pillarsPassed" in r)));
  // Display data still rides on the rows, ungated.
  const clna = dash.rows.find((r) => r.ticker === "CLNA");
  assert.equal(clna?.price, 55);
  assert.equal(clna?.pctChange, 1.5);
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

test("chart: Webull .data strings parse to ascending candles, field order time,open,close,high,low", () => {
  // Real shape from the live endpoint (ISPC, Dec 4): one 1m candle.
  // "1796400060,2.490,2.540,2.540,2.490,2.470,5487,2.482" must read
  // open 2.490 / close 2.540 / high 2.540 / low 2.490 — the other
  // order would put low (2.540) above open (2.490), impossible.
  const parsed = parseWebullChartData([
    {
      tickerId: 950179685,
      data: [
        "1796400060,2.490,2.540,2.540,2.490,2.470,5487,2.482",
        "1796400000,2.470,2.490,2.500,2.460,2.470,3100,2.480",
      ],
    },
  ]);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.time, 1796400000);
  assert.deepEqual(
    { open: parsed[0]?.open, close: parsed[0]?.close, high: parsed[0]?.high, low: parsed[0]?.low, volume: parsed[0]?.volume },
    { open: 2.47, close: 2.49, high: 2.5, low: 2.46, volume: 3100 },
  );
  assert.equal(parsed[1]?.close, 2.54);
  // Malformed rows are dropped, never crash the sheet.
  assert.deepEqual(parseWebullChartData([{ data: ["bad", "1,2", "", "1796400000,0,0,0,0,0,0,0"] }]), []);
  assert.deepEqual(parseWebullChartData(null), []);
  assert.deepEqual(parseWebullChartData({}), []);
});

test("chart: mergeCandlePairs builds 10s from s5 / 30s from s15", () => {
  const base = [
    { time: 100, open: 10, high: 11, low: 9, close: 10.5, volume: 100 },
    { time: 105, open: 10.5, high: 12, low: 10, close: 11, volume: 200 },
    { time: 110, open: 11, high: 11.5, low: 10.5, close: 11.2, volume: 50 },
  ];
  const merged = mergeCandlePairs(base);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0], { time: 100, open: 10, high: 12, low: 9, close: 11, volume: 300 });
  assert.deepEqual(merged[1], { time: 110, open: 11, high: 11.5, low: 10.5, close: 11.2, volume: 50 });
  assert.deepEqual(mergeCandlePairs([]), []);
});

test("chart: Yahoo v8 1m JSON parses to ascending candles, null minutes skipped", () => {
  const parsed = parseYahooChartData({
    chart: {
      result: [
        {
          timestamp: [1796394600, 1796394660, 1796394720],
          indicators: {
            quote: [
              {
                open: [347.0, 347.5, null],
                high: [347.2, 347.8, null],
                low: [346.9, 347.4, null],
                close: [347.5, 347.6, null],
                volume: [1000, 2000, null],
              },
            ],
          },
        },
      ],
    },
  });
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], { time: 1796394600, open: 347, high: 347.2, low: 346.9, close: 347.5, volume: 1000 });
  assert.equal(parsed[1]?.close, 347.6);
  assert.deepEqual(parseYahooChartData({}), []);
  assert.deepEqual(parseYahooChartData(null), []);
});

test("chart: aggregateCandles builds 5m buckets from 1m candles", () => {
  // 09:30, 09:31, 09:32 (same 5m bucket) + 09:35 (next bucket).
  const m1 = [
    { time: 1796394600, open: 10, high: 11, low: 9, close: 10.5, volume: 100 },
    { time: 1796394660, open: 10.5, high: 12, low: 10, close: 11, volume: 200 },
    { time: 1796394720, open: 11, high: 11.5, low: 10.5, close: 11.2, volume: 50 },
    { time: 1796394900, open: 11.2, high: 12, low: 11, close: 11.8, volume: 300 },
  ];
  const out = aggregateCandles(m1, 300);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { time: 1796394600, open: 10, high: 12, low: 9, close: 11.2, volume: 350 });
  assert.deepEqual(out[1], { time: 1796394900, open: 11.2, high: 12, low: 11, close: 11.8, volume: 300 });
  assert.deepEqual(aggregateCandles([], 300), []);
});

test("history stamps: 10s targets are 10s-aligned, two s5 stamps each, no future stamps", () => {
  const nowSec = 1796402407; // 11:40:07 — current 10s bucket starts 1796402400
  const stamps = historyBaseStamps(nowSec, 10, 5);
  assert.equal(stamps.length, 120);
  assert.equal(stamps[0], 1796402400 - 590);
  // nowSec is 7s into the forming bucket, so its second s5 stamp
  // (…405) has already started and is fetchable.
  assert.equal(stamps[stamps.length - 1], 1796402405);
  // 2s into the forming bucket the T+5 stamp is still in the future
  // and must be dropped.
  assert.equal(historyBaseStamps(1796402402, 10, 5).length, 119);
  assert.equal(historyBaseStamps(1796402402, 10, 5)[119 - 1], 1796402400);
  for (let i = 0; i < stamps.length; i += 2) {
    assert.equal(stamps[i] % 10, 0, `stamp ${stamps[i]} is a 10s bucket start`);
    assert.equal(stamps[i + 1], stamps[i] + 5);
  }
});

test("history stamps: 15s is one stamp per bucket, 30s is two s15 stamps per bucket", () => {
  const nowSec = 1796402415;
  assert.equal(historyBaseStamps(nowSec, 15, 15).length, 40);
  const thirty = historyBaseStamps(nowSec, 30, 15);
  assert.equal(thirty.length, 40);
  for (let i = 0; i < thirty.length; i += 2) {
    assert.equal(thirty[i] % 30, 0, `stamp ${thirty[i]} is a 30s bucket start`);
    assert.equal(thirty[i + 1], thirty[i] + 15);
  }
});

test("merge candle lists: dedupes by time, incoming wins, sorted", () => {
  const a = { time: 100, open: 1, high: 1, low: 1, close: 1, volume: 10 };
  const b = { time: 110, open: 2, high: 2, low: 2, close: 2, volume: 20 };
  const bNew = { time: 110, open: 3, high: 3, low: 3, close: 3, volume: 30 };
  const c = { time: 120, open: 4, high: 4, low: 4, close: 4, volume: 40 };
  const out = mergeCandleLists([b, a], [c, bNew]);
  assert.deepEqual(out.map((x) => x.time), [100, 110, 120]);
  assert.equal(out[1].close, 3);
});

test("merge base candles into 10s: aligned buckets, open=first, close=last, high/low/volume merged, gaps skipped", () => {
  const base = [
    { time: 100, open: 10, high: 11, low: 9, close: 10.5, volume: 100 },
    { time: 105, open: 10.5, high: 12, low: 10, close: 11, volume: 200 },
    { time: 115, open: 11, high: 11.5, low: 10.5, close: 11.2, volume: 50 }, // lone second half of the 110 bucket
  ];
  const out = mergeBaseCandlesInto(base, 10);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { time: 100, open: 10, high: 12, low: 9, close: 11, volume: 300 });
  assert.deepEqual(out[1], { time: 110, open: 11, high: 11.5, low: 10.5, close: 11.2, volume: 50 });
});

test("news rating: UP / DOWN / NEUTRAL from the headline words only", () => {
  assert.equal(rateNews("Nvidia shares surge after earnings beat"), "up");
  assert.equal(rateNews("FDA approves breakthrough drug, stock jumps 12%"), "up");
  assert.equal(rateNews("Company wins $2B contract, raises guidance"), "up");
  assert.equal(rateNews("Stock plunges after earnings miss, guidance cut"), "down");
  assert.equal(rateNews("Shares fall as SEC opens investigation"), "down");
  assert.equal(rateNews("Analyst downgrades stock on weak demand"), "down");
  assert.equal(rateNews("Company reports quarterly results"), "neutral");
  assert.equal(rateNews("CEO to speak at industry conference Tuesday"), "neutral");
  // Both directions in one headline -> neutral, never a guess.
  assert.equal(rateNews("Shares surge then fall in volatile session"), "neutral");
  assert.equal(rateNews(null), "neutral");
  assert.equal(rateNews(""), "neutral");
});

test("options rank: Webull option/rank/list parses to entries, screenshot values exact", () => {
  // Live shape, OI tab (rankType=totalPosition), Dec 7 2026 07:00 EST snapshot.
  const { entries, latestUpdateTime } = parseOptionRankData({
    rankType: "totalPosition",
    direction: -1,
    hasMore: true,
    latestUpdateTime: 1796644800000,
    hasOpraPermission: false,
    data: [
      {
        ticker: { tickerId: 913257561, symbol: "NVDA", name: "Nvidia Corporation", close: "138.81", change: "-11.76", changeRatio: "-0.0781" },
        values: { tickerId: 913257561, volume: "7095599", position: "20276906", volumeCallPutRatio: "0.58", positionCallPutRatio: "0.83", price: "138.81", changeRatio: "-0.0781", change: "-11.76" },
      },
      {
        ticker: { tickerId: 913243251, symbol: "SPY", name: "State Street® SPDR® S&P 500® ETF Trust", close: "728.08", change: "-11.10", changeRatio: "-0.0150" },
        values: { tickerId: 913243251, volume: "14347224", position: "14291423", volumeCallPutRatio: "1.13", positionCallPutRatio: "1.64", price: "728.08", changeRatio: "-0.0150", change: "-11.10" },
      },
      {
        ticker: { tickerId: 913243249, symbol: "QQQ", name: "Invesco QQQ Trust", close: "654.41", change: "-17.75", changeRatio: "-0.0264" },
        values: { tickerId: 913243249, volume: "9596771", position: "13130443", volumeCallPutRatio: "1.02", positionCallPutRatio: "1.29", price: "654.41", changeRatio: "-0.0264", change: "-17.75" },
      },
    ],
  });
  assert.equal(latestUpdateTime, 1796644800000);
  assert.equal(entries.length, 3);
  // NVDA: $138.81 −7.81% OI 20.28M P/C 0.83 — the Dec 6 screenshot row, exact.
  const nvda = entries[0];
  assert.equal(nvda?.tickerId, 913257561);
  assert.equal(nvda?.symbol, "NVDA");
  assert.equal(nvda?.name, "Nvidia Corporation");
  assert.equal(nvda?.price, 138.81);
  assert.equal(nvda?.change, -11.76);
  assert.ok(nvda != null && Math.abs(nvda.pctChange - -7.81) < 1e-9, `pctChange ${nvda?.pctChange}`);
  assert.equal(nvda?.volume, 7095599);
  assert.equal(nvda?.openInterest, 20276906);
  assert.equal(nvda?.pcRatio, 0.83);
  assert.equal(entries[1]?.symbol, "SPY");
  assert.equal(entries[1]?.openInterest, 14291423);
  assert.ok(entries[2] != null && Math.abs(entries[2].pctChange - -2.64) < 1e-9);
  // Rows without a symbol or a price are dropped, never crash the list.
  assert.deepEqual(parseOptionRankData({ data: [{ ticker: {}, values: {} }, { ticker: { symbol: "ZZZ" }, values: {} }] }).entries, []);
  assert.deepEqual(parseOptionRankData(null).entries, []);
  assert.deepEqual(parseOptionRankData({}).entries, []);
});
