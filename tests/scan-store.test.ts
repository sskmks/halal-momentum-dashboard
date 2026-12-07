// Scan-store tests — run with `npm test`.
// They run the real fetchAndStoreScan from worker/src/server.ts
// (compiled to JS first by the test script — see tests/run.mjs)
// against a fake D1 (drizzle surface only) and a stubbed fetch.
// No network, no real database: these prove the Dec 7 store-first
// restructure — the core snapshot (ranking + business screen)
// stores even when the slow enrichment is slow or failing, and
// enrichment writes back only the rows it actually changed.
import test from "node:test";
import assert from "node:assert/strict";
import { getTableName } from "drizzle-orm";
import {
  enrichmentChanged,
  fetchAndStoreScan,
  setScanEnrichDeadlineMs,
} from "../build-test/server.mjs";

// ---------- fake D1 (drizzle surface used by the scan) ----------

type Stmt = { kind: "insert" | "delete"; table: string; values?: unknown };

function makeFakeDb(prevRows: unknown[] = [], overrides: unknown[] = []) {
  const batches: Stmt[][] = [];
  const selectFrom = (table: unknown) => {
    const name = getTableName(table as never);
    if (name === "business_overrides") return Promise.resolve(overrides);
    if (name === "scan_rows") return Promise.resolve(prevRows);
    return Promise.resolve([]);
  };
  const insertInto = (table: unknown) => {
    const name = getTableName(table as never);
    return {
      values: (v: unknown) => {
        const stmt: Stmt = { kind: "insert", table: name, values: v };
        return Object.assign(stmt, { onConflictDoUpdate: () => stmt });
      },
    };
  };
  const deleteFrom = (table: unknown) => {
    const name = getTableName(table as never);
    const stmt: Stmt = { kind: "delete", table: name };
    return Object.assign(stmt, { where: () => stmt });
  };
  const db = {
    select: () => ({ from: selectFrom }),
    insert: insertInto,
    delete: deleteFrom,
    batch: async (statements: Stmt[]) => {
      batches.push(statements);
      return [];
    },
  };
  return { db, batches };
}

function rowInserts(batch: Stmt[]) {
  return batch
    .filter((s) => s.kind === "insert" && s.table === "scan_rows")
    .map((s) => s.values as Record<string, unknown>);
}

// ---------- stubbed fetch ----------

// Different tickers per case: the module-level quote/news/source
// caches persist across tests in one process, so each case gets
// its own tickers (and tickerIds) to stay independent.
const CASE_TICKERS = {
  slow: [
    { ticker: "AAA", tickerId: 101, price: 5, changeRatio: 0.25 },
    { ticker: "BBB", tickerId: 102, price: 3, changeRatio: 0.15 },
    { ticker: "CCC", tickerId: 103, price: 12, changeRatio: 0.12 },
  ],
  failing: [
    { ticker: "DDD", tickerId: 201, price: 5, changeRatio: 0.25 },
    { ticker: "EEE", tickerId: 202, price: 3, changeRatio: 0.15 },
    { ticker: "FFF", tickerId: 203, price: 12, changeRatio: 0.12 },
  ],
  ok: [
    { ticker: "GGG", tickerId: 301, price: 5, changeRatio: 0.25 },
    { ticker: "HHH", tickerId: 302, price: 3, changeRatio: 0.15 },
    { ticker: "III", tickerId: 303, price: 12, changeRatio: 0.12 },
  ],
} as const;
const ALL_TICKERS = [...CASE_TICKERS.slow, ...CASE_TICKERS.failing, ...CASE_TICKERS.ok];

let activeTickers: readonly { ticker: string; tickerId: number; price: number; changeRatio: number }[] =
  CASE_TICKERS.slow;
let enrichMode: "slow" | "failing" | "ok" = "ok";

function delayed<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(value), ms);
    (t as unknown as { unref?: () => void }).unref?.();
  });
}

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    json: async () => data,
    text: async () => (typeof data === "string" ? data : JSON.stringify(data)),
  };
}

function textResponse(text: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    json: async () => JSON.parse(text),
    text: async () => text,
  };
}

function tickerFromUrl(u: string, re: RegExp): string {
  return (re.exec(u)?.[1] ?? "XXX").toUpperCase();
}

async function stubFetch(url: string | URL | Request): Promise<unknown> {
  const u = String(url);
  if (u.includes("topGainers")) {
    // Both pages return the same rows; fetchWebullRanking dedups.
    const data = activeTickers.map((t) => ({
      ticker: {
        tickerId: t.tickerId,
        symbol: t.ticker,
        name: `${t.ticker} Corp`,
        volume: "1000000",
        marketValue: "50000000",
        close: "4",
      },
      values: { price: String(t.price), change: "1", changeRatio: String(t.changeRatio) },
    }));
    return jsonResponse({ data });
  }
  if (u.includes("api.nasdaq.com")) {
    // The screener is cached 15 minutes in the module, so this
    // answer must cover every case's tickers, not just the active one.
    const rows = ALL_TICKERS.map((t) => ({ symbol: t.ticker, sector: "Technology", industry: "Software" }));
    return jsonResponse({ data: { rows } });
  }
  if (u.includes("getQuote")) {
    if (enrichMode === "slow")
      return delayed(5000, jsonResponse({ avgVol3M: "1000000", outstandingShares: "5000000" }));
    if (enrichMode === "failing") throw new Error("quote fetch failed");
    return jsonResponse({ avgVol3M: "1000000", avgVol10D: "900000", outstandingShares: "5000000" });
  }
  if (u.includes("news.google.com")) {
    const ticker = tickerFromUrl(decodeURIComponent(u), /"([A-Za-z]+)"/);
    if (enrichMode === "slow")
      return delayed(
        5000,
        textResponse(
          `<rss><channel><item><title>${ticker} shares surge after strong earnings</title><link>https://example.com/${ticker.toLowerCase()}</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`,
        ),
      );
    if (enrichMode === "failing") throw new Error("news fetch failed");
    return textResponse(
      `<rss><channel><item><title>${ticker} shares surge after strong earnings</title><link>https://example.com/${ticker.toLowerCase()}</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`,
    );
  }
  if (u.includes("muslimxchange.com")) {
    const ticker = tickerFromUrl(u, /ticker\/([a-z]+)\//);
    if (enrichMode === "slow")
      return delayed(
        5000,
        textResponse(
          `<html><head><meta name="description" content="${ticker} Corp (${ticker}) is Shariah compliant."></head></html>`,
        ),
      );
    if (enrichMode === "failing") throw new Error("MX fetch failed");
    return textResponse(
      `<html><head><meta name="description" content="${ticker} Corp (${ticker}) is Shariah compliant."></head></html>`,
    );
  }
  if (u.includes("musaffa.com")) {
    if (enrichMode === "slow") return delayed(5000, jsonResponse({}, 404));
    if (enrichMode === "failing") throw new Error("Musaffa fetch failed");
    // Musaffa has no page for these tickers: checked, no verdict.
    return jsonResponse({}, 404);
  }
  if (u.includes("zoya.finance")) {
    const ticker = tickerFromUrl(u, /stocks\/([a-z]+)/);
    if (enrichMode === "slow")
      return delayed(
        5000,
        textResponse(
          `<html><head><meta name="description" content="No. ${ticker} Corp (${ticker}) is not Shariah-compliant."></head></html>`,
        ),
      );
    if (enrichMode === "failing") throw new Error("Zoya fetch failed");
    return textResponse(
      `<html><head><meta name="description" content="No. ${ticker} Corp (${ticker}) is not Shariah-compliant."></head></html>`,
    );
  }
  throw new Error(`unexpected fetch in scan-store test: ${u}`);
}

// ---------- the tests ----------

test("scan stores the core snapshot even when enrichment is slow", async () => {
  const realFetch = globalThis.fetch;
  activeTickers = CASE_TICKERS.slow;
  enrichMode = "slow";
  setScanEnrichDeadlineMs(500);
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches } = makeFakeDb();
    const started = Date.now();
    const result = await fetchAndStoreScan({ db: db as never });
    const elapsed = Date.now() - started;
    assert.equal(result.stored, 3);
    assert.equal(result.totalInRange, 3);
    // The 5-second enrichment fetches were cut off at the 500ms
    // deadline — the scan must NOT have waited for them.
    assert.ok(elapsed < 4000, `scan took ${elapsed}ms, enrichment was not cut off`);
    // Exactly three D1 batches: the core store, chunked (Dec 7) —
    // [meta], [2 row upserts], [1 row upsert]. No prune delete —
    // nothing is stale (no previous rows) — and no enrichment
    // update batch — nothing finished in time. No batch carries
    // more than STORE_BATCH_SIZE (2) statements.
    assert.equal(batches.length, 3);
    for (const b of batches) assert.ok(b.length <= 2, `batch of ${b.length} statements`);
    const all = batches.flat();
    assert.equal(all.filter((s) => s.kind === "insert" && s.table === "scan_meta").length, 1);
    assert.equal(all.filter((s) => s.kind === "delete").length, 0);
    const rows = rowInserts(all);
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((r) => r.ticker).sort(),
      ["AAA", "BBB", "CCC"],
    );
    // Core rows carry the business screen (clean) and empty pillars.
    for (const r of rows) {
      assert.equal(r.businessStatus, "clean");
      assert.equal(r.avgVol, null);
      assert.equal(r.mxStatus, "unknown");
    }
    const meta = all.find((s) => s.table === "scan_meta")!.values as Record<string, unknown>;
    assert.equal(meta.gainersCount, 3);
    assert.ok(meta.asOf instanceof Date);
  } finally {
    globalThis.fetch = realFetch;
    setScanEnrichDeadlineMs(20_000);
  }
});

test("scan stores the core snapshot even when enrichment fails outright", async () => {
  const realFetch = globalThis.fetch;
  activeTickers = CASE_TICKERS.failing;
  enrichMode = "failing";
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches } = makeFakeDb();
    const result = await fetchAndStoreScan({ db: db as never });
    assert.equal(result.stored, 3);
    // Three chunked core-store batches: [meta], [2 rows], [1 row].
    // No prune delete — nothing is stale (no previous rows).
    assert.equal(batches.length, 3);
    for (const b of batches) assert.ok(b.length <= 2, `batch of ${b.length} statements`);
    const rows = rowInserts(batches.flat());
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((r) => r.ticker).sort(),
      ["DDD", "EEE", "FFF"],
    );
    for (const r of rows) {
      assert.equal(r.businessStatus, "clean");
      assert.equal(r.avgVol, null);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("scan writes back only the rows enrichment changed (positive control)", async () => {
  const realFetch = globalThis.fetch;
  activeTickers = CASE_TICKERS.ok;
  enrichMode = "ok";
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches } = makeFakeDb();
    const result = await fetchAndStoreScan({ db: db as never });
    assert.equal(result.stored, 3);
    // Five batches: the three chunked core-store batches ([meta],
    // [2 rows], [1 row] — no prune delete, nothing is stale), then
    // the enrichment update in two chunks ([2 rows], [1 row]).
    // No batch carries more than 2 statements.
    assert.equal(batches.length, 5);
    for (const b of batches) assert.ok(b.length <= 2, `batch of ${b.length} statements`);
    const allRows = rowInserts(batches.flat());
    assert.equal(allRows.length, 6);
    const coreRows = allRows.filter((r) => r.avgVol === null);
    assert.equal(coreRows.length, 3);
    for (const r of coreRows) assert.equal(r.avgVol, null);
    const updatedRows = allRows.filter((r) => r.avgVol !== null);
    assert.equal(updatedRows.length, 3);
    for (const r of updatedRows) {
      assert.equal(r.avgVol, 1_000_000);
      assert.equal(r.sharesOut, 5_000_000);
      assert.equal(r.rvol, 1);
      assert.match(String(r.newsTitle), /surge after strong earnings/);
      assert.equal(r.mxStatus, "compliant");
      assert.equal(r.zoyaStatus, "not_compliant");
      assert.equal(r.musaffaStatus, "unknown");
      assert.ok(r.mxAt instanceof Date);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("enrichmentChanged: only enrichment fields matter", () => {
  const base = {
    avgVol: null,
    rvol: null,
    sharesOut: null,
    newsTitle: null,
    newsUrl: null,
    newsAt: null,
    mxStatus: "unknown",
    mxAt: null,
    musaffaStatus: "unknown",
    musaffaAt: null,
    zoyaStatus: "unknown",
    zoyaAt: null,
  };
  // Identical rows: no write.
  assert.equal(enrichmentChanged(base as never, { ...base } as never), false);
  // A pillar value landed: write.
  assert.equal(enrichmentChanged(base as never, { ...base, avgVol: 100 } as never), true);
  // A fresh headline landed: write.
  assert.equal(
    enrichmentChanged(base as never, { ...base, newsTitle: "X", newsAt: new Date() } as never),
    true,
  );
  // A source verdict landed (status and time both count): write.
  assert.equal(
    enrichmentChanged(base as never, { ...base, mxStatus: "compliant", mxAt: new Date() } as never),
    true,
  );
  // A re-check that only refreshes the check time: still a write
  // (the new due-date is real data).
  const checked = { ...base, mxStatus: "unknown", mxAt: new Date("2026-12-01T00:00:00Z") };
  const rechecked = { ...checked, mxAt: new Date("2026-12-07T00:00:00Z") };
  assert.equal(enrichmentChanged(checked as never, rechecked as never), true);
});
