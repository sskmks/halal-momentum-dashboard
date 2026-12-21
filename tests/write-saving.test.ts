// Write-saving tests — run with `npm test`.
// They prove the Dec 21 D1 write-saving fix in worker/src/server.ts:
//   1. The persisted per-ticker caches (business / quote metrics /
//      halal sources / news) are hash-gated against what is ALREADY
//      in D1: ensureCachesLoaded seeds the persisted-hash map for
//      all four caches, so a cold isolate whose layers match D1
//      writes ZERO cache rows (before the fix the source and news
//      hashes were never seeded, and every cold isolate rewrote
//      those caches on its first scan).
//   2. The core snapshot store skips rows identical to the stored
//      snapshot (scanRowChanged): a re-scan that moves nothing
//      writes only the scan_meta heartbeat, no scan_rows.
//   3. A price-only change IS still written — prices live in
//      scan_rows and getDashboard / preview / Ask MTS read them
//      from D1, so skipping a moved price would serve stale data.
// Same harness style as scan-store.test.ts: the real
// fetchAndStoreScan against a fake D1 (drizzle surface only) and a
// stubbed fetch, with enrichment slowed past the deadline so the
// core store is what is measured.
import test from "node:test";
import assert from "node:assert/strict";
import { getTableName } from "drizzle-orm";
import {
  businessCacheHash,
  fetchAndStoreScan,
  newsCacheHash,
  quoteMetricsHash,
  scanRowChanged,
  setScanEnrichDeadlineMs,
  sourceCacheHash,
} from "../build-test/server.mjs";

// ---------- fake D1 (drizzle surface used by the scan) ----------

type Stmt = { kind: "insert" | "delete"; table: string; values?: unknown };

function makeFakeDb(tables: Record<string, unknown[]> = {}) {
  const batches: Stmt[][] = [];
  const selectFrom = (table: unknown) => {
    const name = getTableName(table as never);
    return Promise.resolve(tables[name] ?? []);
  };
  const insertInto = (table: unknown) => {
    const name = getTableName(table as never);
    return {
      values: (v: unknown) => {
        const stmt: Stmt = { kind: "insert", table: name, values: v };
        return Object.assign(stmt, {
          onConflictDoUpdate: () => stmt,
          onConflictDoNothing: () => stmt,
        });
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
    update: () => ({ set: () => ({ where: async () => [] }) }),
    batch: async (statements: Stmt[]) => {
      batches.push(statements);
      return [];
    },
  };
  return { db, batches };
}

function insertsInto(batches: Stmt[][], table: string) {
  return batches
    .flat()
    .filter((s) => s.kind === "insert" && s.table === table)
    .map((s) => s.values as Record<string, unknown>);
}

// ---------- stubbed fetch ----------

// Different tickers per case: the module-level layers persist
// across tests in one process, so each case gets its own tickers.
const DEFS = [
  { ticker: "MMM", tickerId: 501, price: 5, changeRatio: 0.25 },
  { ticker: "NNN", tickerId: 502, price: 3, changeRatio: 0.15 },
  { ticker: "OOO", tickerId: 503, price: 12, changeRatio: 0.12 },
  { ticker: "PPP", tickerId: 601, price: 5, changeRatio: 0.25 },
  { ticker: "QQQ", tickerId: 602, price: 3, changeRatio: 0.15 },
  { ticker: "RRR", tickerId: 603, price: 12, changeRatio: 0.12 },
  { ticker: "SSS", tickerId: 701, price: 5, changeRatio: 0.25 },
  { ticker: "TTT", tickerId: 702, price: 3, changeRatio: 0.15 },
  { ticker: "UUU", tickerId: 703, price: 12, changeRatio: 0.12 },
] as const;

let activeTickers: readonly (typeof DEFS)[number][] = DEFS.slice(0, 3);
const priceOverrides = new Map<string, number>();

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

// Every upstream is slow (5s) so the 500ms enrichment deadline
// always cuts it off: the core store + cache persists are what
// these tests measure, never the enrichment write-back.
async function stubFetch(url: string | URL | Request): Promise<unknown> {
  const u = String(url);
  if (u.includes("topGainers")) {
    const data = activeTickers.map((t) => ({
      ticker: {
        tickerId: t.tickerId,
        symbol: t.ticker,
        name: `${t.ticker} Corp`,
        volume: "1000000",
        marketValue: "50000000",
        close: "4",
      },
      values: {
        price: String(priceOverrides.get(t.ticker) ?? t.price),
        change: "1",
        changeRatio: String(t.changeRatio),
      },
    }));
    return jsonResponse({ data });
  }
  if (u.includes("api.nasdaq.com")) {
    const rows = DEFS.map((t) => ({ symbol: t.ticker, sector: "Technology", industry: "Software" }));
    return jsonResponse({ data: { rows } });
  }
  if (u.includes("getQuote")) {
    return delayed(5000, jsonResponse({ avgVol3M: "1000000", outstandingShares: "5000000" }));
  }
  if (u.includes("news.google.com")) {
    const ticker = tickerFromUrl(decodeURIComponent(u), /"([A-Za-z]+)"/);
    return delayed(
      5000,
      textResponse(
        `<rss><channel><item><title>${ticker} shares surge</title><link>https://example.com/${ticker.toLowerCase()}</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`,
      ),
    );
  }
  if (u.includes("muslimxchange.com")) {
    const ticker = tickerFromUrl(u, /ticker\/([a-z]+)\//);
    return delayed(
      5000,
      textResponse(
        `<html><head><meta name="description" content="${ticker} Corp (${ticker}) is Shariah compliant."></head></html>`,
      ),
    );
  }
  if (u.includes("musaffa.com")) {
    return delayed(5000, jsonResponse({}, 404));
  }
  if (u.includes("zoya.finance")) {
    const ticker = tickerFromUrl(u, /stocks\/([a-z]+)/);
    return delayed(
      5000,
      textResponse(
        `<html><head><meta name="description" content="No. ${ticker} Corp (${ticker}) is not Shariah-compliant."></head></html>`,
      ),
    );
  }
  throw new Error(`unexpected fetch in write-saving test: ${u}`);
}

async function runScan(db: unknown) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = stubFetch as never;
  setScanEnrichDeadlineMs(500);
  try {
    return await fetchAndStoreScan({ db: db as never });
  } finally {
    globalThis.fetch = realFetch;
    setScanEnrichDeadlineMs(20_000);
  }
}

// ---------- unit tests: hash formulas ----------

test("cache hash formulas produce the exact persisted strings", () => {
  // These strings are the gate between "already in D1" and
  // "write it again" — they must stay byte-identical to what the
  // persist* functions have always computed (a null timestamp
  // interpolates as "undefined", a null number as "null").
  assert.equal(
    sourceCacheHash({
      mxStatus: "compliant",
      mxAt: new Date(1000),
      musaffaStatus: "unknown",
      musaffaAt: null,
      zoyaStatus: "doubtful",
      zoyaAt: new Date(2000),
    }),
    "compliant|1000|unknown|undefined|doubtful|2000",
  );
  assert.equal(newsCacheHash({ at: new Date(3000), title: "Hello" }), "3000|Hello");
  assert.equal(
    businessCacheHash({ sector: "Tech", industry: "Soft", country: null, sic: null }),
    "Tech|Soft||",
  );
  assert.equal(
    quoteMetricsHash({ tickerId: 42, avgVol10D: 10, avgVol3M: null, sharesOut: 5 }),
    "42|10|null|5",
  );
});

// ---------- unit tests: scanRowChanged ----------

const BASE_STORED = {
  id: 7,
  ticker: "ZZZ",
  name: "ZZZ Corp",
  price: 5,
  change: 1,
  pctChange: 0.25,
  volume: 1_000_000,
  marketCap: 50_000_000,
  nasdaqPath: "zzz",
  sector: "Technology",
  industry: "Software",
  businessStatus: "clean",
  businessReason: "",
  avgVol: null,
  rvol: null,
  sharesOut: null,
  newsTitle: null,
  newsUrl: null,
  newsAt: null,
  haramIncomePct: null,
  debtUsd: null,
  cashInvestUsd: null,
  totalAssetsUsd: null,
  ratiosAt: null,
  mxStatus: "unknown",
  mxAt: null,
  musaffaStatus: "unknown",
  musaffaAt: null,
  zoyaStatus: "unknown",
  zoyaAt: null,
};
const BASE_CLEAN = {
  ticker: "ZZZ",
  tickerId: 999,
  name: "ZZZ Corp",
  price: 5,
  change: 1,
  pctChange: 0.25,
  volume: 1_000_000,
  marketCap: 50_000_000,
  nasdaqPath: "zzz",
  sector: "Technology",
  industry: "Software",
  businessStatus: "clean",
  businessReason: "",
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

test("scanRowChanged: identical rows are not a change", () => {
  assert.equal(scanRowChanged(BASE_STORED as never, BASE_CLEAN as never), false);
  // Same instants in different Date objects still compare equal.
  const stored = { ...BASE_STORED, newsAt: new Date(5000), mxAt: new Date(6000) };
  const clean = { ...BASE_CLEAN, newsAt: new Date(5000), mxAt: new Date(6000) };
  assert.equal(scanRowChanged(stored as never, clean as never), false);
});

test("scanRowChanged: price-only, label and timestamp moves are changes", () => {
  // A moved price MUST be written (D1 is the read source for it).
  assert.equal(scanRowChanged(BASE_STORED as never, { ...BASE_CLEAN, price: 5.01 } as never), true);
  assert.equal(
    scanRowChanged(BASE_STORED as never, { ...BASE_CLEAN, pctChange: 0.26 } as never),
    true,
  );
  assert.equal(
    scanRowChanged(BASE_STORED as never, { ...BASE_CLEAN, businessStatus: "haram" } as never),
    true,
  );
  assert.equal(
    scanRowChanged(BASE_STORED as never, { ...BASE_CLEAN, newsAt: new Date(7000) } as never),
    true,
  );
  assert.equal(
    scanRowChanged(
      { ...BASE_STORED, mxAt: new Date(6000) } as never,
      { ...BASE_CLEAN, mxAt: new Date(8000) } as never,
    ),
    true,
  );
});

// ---------- integration: unchanged caches are not rewritten ----------

test("cold isolate with D1-matching caches writes zero cache rows", async () => {
  activeTickers = DEFS.slice(0, 3); // MMM NNN OOO
  const at = new Date("2026-12-20T00:00:00.000Z");
  const seeded = (ticker: string) => ({
    source: {
      ticker,
      mxStatus: "compliant",
      mxAt: at,
      musaffaStatus: "unknown",
      musaffaAt: null,
      zoyaStatus: "not_compliant",
      zoyaAt: at,
      updatedAt: at,
    },
    news: {
      ticker,
      title: `${ticker} seeded headline`,
      url: `https://example.com/${ticker.toLowerCase()}`,
      at,
      updatedAt: at,
    },
    biz: {
      ticker,
      sector: "Technology",
      industry: "Software",
      country: null,
      sic: null,
      source: "nasdaq",
      updatedAt: at,
    },
  });
  const rows = activeTickers.map((t) => seeded(t.ticker));
  const { db, batches } = makeFakeDb({
    ticker_source_cache: rows.map((r) => r.source),
    ticker_news_cache: rows.map((r) => r.news),
    ticker_business_cache: rows.map((r) => r.biz),
  });
  const result = await runScan(db);
  assert.equal(result.stored, 3);
  // The core snapshot still stores…
  assert.equal(insertsInto(batches, "scan_rows").length, 3);
  assert.equal(insertsInto(batches, "scan_meta").length, 1);
  // …but not one cache row is rewritten: the layers loaded from
  // D1 hash identically to what the persist* calls would write.
  assert.equal(insertsInto(batches, "ticker_source_cache").length, 0);
  assert.equal(insertsInto(batches, "ticker_news_cache").length, 0);
  assert.equal(insertsInto(batches, "ticker_business_cache").length, 0);
  assert.equal(insertsInto(batches, "ticker_quote_metrics").length, 0);
});

// ---------- integration: unchanged snapshot rows are not rewritten ----------

function asStored(values: Record<string, unknown>, id: number) {
  return {
    id,
    haramIncomePct: null,
    debtUsd: null,
    cashInvestUsd: null,
    totalAssetsUsd: null,
    ratiosAt: null,
    ...values,
  };
}

test("a re-scan that moves nothing writes only the meta heartbeat", async () => {
  activeTickers = DEFS.slice(3, 6); // PPP QQQ RRR
  const first = makeFakeDb();
  const r1 = await runScan(first.db);
  assert.equal(r1.stored, 3);
  const storedValues = insertsInto(first.batches, "scan_rows");
  assert.equal(storedValues.length, 3);

  const second = makeFakeDb({ scan_rows: storedValues.map((v, i) => asStored(v, i + 1)) });
  const r2 = await runScan(second.db);
  assert.equal(r2.stored, 3);
  // Nothing moved: no scan_rows upserts, no prune deletes — only
  // the scan_meta upsert (the snapshot's freshness heartbeat).
  assert.equal(insertsInto(second.batches, "scan_rows").length, 0);
  assert.equal(second.batches.flat().filter((s) => s.kind === "delete").length, 0);
  assert.equal(insertsInto(second.batches, "scan_meta").length, 1);
});

test("a price-only re-scan still writes the moved rows (freshness)", async () => {
  activeTickers = DEFS.slice(6, 9); // SSS TTT UUU
  const first = makeFakeDb();
  const r1 = await runScan(first.db);
  assert.equal(r1.stored, 3);
  const storedValues = insertsInto(first.batches, "scan_rows");
  assert.equal(storedValues.length, 3);
  assert.equal(storedValues.find((v) => v.ticker === "SSS")!.price, 5);

  priceOverrides.set("SSS", 6.5);
  priceOverrides.set("TTT", 3.25);
  priceOverrides.set("UUU", 11.75);
  try {
    const second = makeFakeDb({ scan_rows: storedValues.map((v, i) => asStored(v, i + 1)) });
    const r2 = await runScan(second.db);
    assert.equal(r2.stored, 3);
    // Prices moved, so the rows ARE rewritten with the new prices:
    // getDashboard / preview / Ask MTS read prices from D1 and
    // must never be served stale ones behind a fresh asOf.
    const rewritten = insertsInto(second.batches, "scan_rows");
    assert.equal(rewritten.length, 3);
    assert.equal(rewritten.find((v) => v.ticker === "SSS")!.price, 6.5);
    assert.equal(rewritten.find((v) => v.ticker === "UUU")!.price, 11.75);
  } finally {
    priceOverrides.clear();
  }
});
