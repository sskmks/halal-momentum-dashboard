// Scan-chunk tests — run with `npm test`.
//
// They prove the Dec 7 chunking fix: a full 200-row scan stores
// even when `db.batch` refuses any batch bigger than ~30 statements
// (the live failure was "D1_ERROR: too many SQL variables" from one
// ~202-statement upsert batch). The fake D1 throws that exact error
// for oversized batches, and the scan must still store all 200 rows
// and record diagnostic step "ok".
import test from "node:test";
import assert from "node:assert/strict";
import { getTableName } from "drizzle-orm";
import { fetchAndStoreScan } from "../build-test/server.mjs";

// ---------- fake D1 with a per-batch statement limit ----------

type Stmt = { kind: "insert" | "delete"; table: string; values?: unknown };

const MAX_BATCH_STATEMENTS = 30;

function makeFakeDb() {
  const batches: Stmt[][] = [];
  const diag: Record<string, unknown>[] = [];
  const selectFrom = (table: unknown) => {
    const name = getTableName(table as never);
    if (name === "business_overrides") return Promise.resolve([]);
    if (name === "scan_rows") return Promise.resolve([]);
    return Promise.resolve([]);
  };
  const insertInto = (table: unknown) => {
    const name = getTableName(table as never);
    return {
      values: (v: unknown) => {
        if (name === "scan_diag") diag.push(v as Record<string, unknown>);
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
      if (statements.length > MAX_BATCH_STATEMENTS) {
        throw new Error("D1_ERROR: too many SQL variables at offset 359: SQLITE_ERROR");
      }
      batches.push(statements);
      return [];
    },
  };
  return { db, batches, diag };
}

function rowInserts(batch: Stmt[]) {
  return batch
    .filter((s) => s.kind === "insert" && s.table === "scan_rows")
    .map((s) => s.values as Record<string, unknown>);
}

// ---------- 200 distinct two-letter tickers ----------

const TICKERS: string[] = Array.from({ length: 200 }, (_, i) => {
  const first = String.fromCharCode(65 + Math.floor(i / 26));
  const second = String.fromCharCode(65 + (i % 26));
  return `${first}${second}`;
});

// ---------- stubbed fetch ----------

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
    const data = TICKERS.map((ticker, i) => ({
      ticker: {
        tickerId: 1000 + i,
        symbol: ticker,
        name: `${ticker} Corp`,
        volume: "1000000",
        marketValue: "50000000",
        close: "4",
      },
      values: { price: "5", change: "1", changeRatio: "0.25" },
    }));
    return jsonResponse({ data });
  }
  if (u.includes("api.nasdaq.com")) {
    const rows = TICKERS.map((symbol) => ({ symbol, sector: "Technology", industry: "Software" }));
    return jsonResponse({ data: { rows } });
  }
  if (u.includes("getQuote")) {
    return jsonResponse({ avgVol3M: "1000000", avgVol10D: "900000", outstandingShares: "5000000" });
  }
  if (u.includes("news.google.com")) {
    const ticker = tickerFromUrl(decodeURIComponent(u), /"([A-Za-z]+)"/);
    return textResponse(
      `<rss><channel><item><title>${ticker} shares surge after strong earnings</title><link>https://example.com/${ticker.toLowerCase()}</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`,
    );
  }
  if (u.includes("muslimxchange.com")) {
    const ticker = tickerFromUrl(u, /ticker\/([a-z]+)\//);
    return textResponse(
      `<html><head><meta name="description" content="${ticker} Corp (${ticker}) is Shariah compliant."></head></html>`,
    );
  }
  if (u.includes("musaffa.com")) {
    // Musaffa has no page for these tickers: checked, no verdict.
    return jsonResponse({}, 404);
  }
  if (u.includes("zoya.finance")) {
    const ticker = tickerFromUrl(u, /stocks\/([a-z]+)/);
    return textResponse(
      `<html><head><meta name="description" content="No. ${ticker} Corp (${ticker}) is not Shariah-compliant."></head></html>`,
    );
  }
  throw new Error(`unexpected fetch in scan-chunk test: ${u}`);
}

// ---------- the test ----------

test("200-row scan stores when db.batch refuses batches over 30 statements", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches, diag } = makeFakeDb();
    const result = await fetchAndStoreScan({ db: db as never });
    assert.equal(result.stored, 200);
    assert.equal(result.totalInRange, 200);
    // No batch ever carried more than 30 statements — the fake D1
    // would have thrown "too many SQL variables" otherwise, and the
    // scan would have failed at the core store like it did live.
    for (const b of batches) {
      assert.ok(b.length <= MAX_BATCH_STATEMENTS, `batch of ${b.length} statements`);
    }
    // The core store runs first, in order: [meta], 8 row chunks of
    // 25, [prune delete] — the enrichment update batches come after.
    // (The update rows also carry avgVol null for non-pillar rows,
    // so the core rows are identified by batch position, not by
    // field values.)
    assert.ok(batches.length >= 10, `expected >= 10 batches, got ${batches.length}`);
    const metaBatch = batches[0]!;
    assert.equal(metaBatch.filter((s) => s.kind === "insert" && s.table === "scan_meta").length, 1);
    const rowChunks = batches.slice(1, 9);
    assert.equal(rowChunks.length, 8);
    for (const chunk of rowChunks) assert.equal(rowInserts(chunk).length, 25);
    const coreRows = rowChunks.flatMap((chunk) => rowInserts(chunk));
    assert.equal(coreRows.length, 200);
    assert.deepEqual(
      coreRows.map((r) => r.ticker).sort(),
      [...TICKERS].sort(),
    );
    for (const r of coreRows) assert.equal(r.businessStatus, "clean");
    const deleteBatch = batches[9]!;
    assert.equal(deleteBatch.filter((s) => s.kind === "delete").length, 1);
    // The scan recorded success, not a core_store failure.
    assert.equal(diag.length, 1);
    assert.equal(diag[0]!.step, "ok");
    assert.match(String(diag[0]!.error), /stored 200 rows/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
