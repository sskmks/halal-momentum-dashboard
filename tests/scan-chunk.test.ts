// Scan-chunk tests — run with `npm test`.
//
// They prove the Dec 7 chunking fix: a full 200-row scan stores
// even when `db.batch` refuses any batch whose total bound variables
// exceed ~100 (the live failure was "D1_ERROR: too many SQL variables"
// from one ~202-statement upsert batch, and again from a 25-row chunk).
// One row upsert carries 47 bound variables (24 INSERT values + 23
// ON CONFLICT SET values), so at most 2 fit per batch (2 x 47 = 94).
// The fake D1 throws that exact error for oversized batches, and the
// scan must still store all 200 rows and record diagnostic step "ok".
// The prune-delete is covered too: a single DELETE with a 200-value
// NOT IN list is 200 variables in one statement, so stale tickers
// are deleted at most 10 per statement.
import test from "node:test";
import assert from "node:assert/strict";
import { getTableName } from "drizzle-orm";
import { fetchAndStoreScan } from "../build-test/server.mjs";

// ---------- fake D1 with a per-batch SQL-variable limit ----------

type Stmt = {
  kind: "insert" | "delete";
  table: string;
  values?: unknown;
  condition?: unknown;
};

const MAX_BATCH_VARIABLES = 100;

/** The values of an IN/NOT IN list in a Drizzle WHERE condition:
 * the condition's queryChunks hold one Array chunk whose elements
 * are Param objects (`.value`) — one per bound variable. */
function inListValues(cond: unknown): unknown[] {
  const chunks = (cond as { queryChunks?: unknown[] })?.queryChunks;
  if (!Array.isArray(chunks)) return [];
  const out: unknown[] = [];
  for (const chunk of chunks) {
    if (Array.isArray(chunk)) {
      for (const el of chunk) {
        out.push(
          el && typeof el === "object" && "value" in el ? (el as { value: unknown }).value : el,
        );
      }
    }
  }
  return out;
}

/** Bound variables in one Drizzle statement, as D1 counts them:
 * an upsert carries its INSERT values plus its ON CONFLICT SET
 * values (all but the conflict target), a DELETE carries its
 * IN-list values. */
function stmtVars(s: Stmt): number {
  if (s.kind === "insert") {
    const keys = s.values ? Object.keys(s.values as object).length : 0;
    return keys * 2 - 1;
  }
  return inListValues(s.condition).length;
}

function makeFakeDb(prevRows: unknown[]) {
  const batches: Stmt[][] = [];
  const diag: Record<string, unknown>[] = [];
  const selectFrom = (table: unknown) => {
    const name = getTableName(table as never);
    if (name === "business_overrides") return Promise.resolve([]);
    if (name === "scan_rows") return Promise.resolve(prevRows);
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
    return Object.assign(stmt, {
      where: (cond: unknown) => {
        stmt.condition = cond;
        return stmt;
      },
    });
  };
  const db = {
    select: () => ({ from: selectFrom }),
    insert: insertInto,
    delete: deleteFrom,
    batch: async (statements: Stmt[]) => {
      const total = statements.reduce((sum, s) => sum + stmtVars(s), 0);
      if (total > MAX_BATCH_VARIABLES) {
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

// Previous snapshot rows: 5 tickers still in the new ranking (kept)
// and 12 that left it (stale — the prune must delete exactly these,
// in statements of at most 10 tickers each: 10 + 2).
const STALE_TICKERS = Array.from({ length: 12 }, (_, i) => `ZZ${String.fromCharCode(65 + i)}`);
const PREV_ROWS: Record<string, unknown>[] = [...TICKERS.slice(0, 5), ...STALE_TICKERS].map(
  (ticker) => ({
    ticker,
    mxStatus: null,
    mxAt: null,
    musaffaStatus: null,
    musaffaAt: null,
    zoyaStatus: null,
    zoyaAt: null,
    newsTitle: null,
    newsUrl: null,
    newsAt: null,
  }),
);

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

// ---------- the tests ----------

test("200-row scan stores when db.batch refuses batches over 100 variables", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches, diag } = makeFakeDb(PREV_ROWS);
    const result = await fetchAndStoreScan({ db: db as never });
    assert.equal(result.stored, 200);
    assert.equal(result.totalInRange, 200);
    // No batch ever carried more than 100 bound variables — the
    // fake D1 would have thrown "too many SQL variables" otherwise,
    // and the scan would have failed at the core store like it did
    // live. (A single row upsert is 47 variables, so a batch holds
    // at most 2 of them: 2 x 47 = 94.)
    for (const b of batches) {
      const total = b.reduce((sum, s) => sum + stmtVars(s), 0);
      assert.ok(total <= MAX_BATCH_VARIABLES, `batch of ${total} variables`);
      // scan_rows upserts are 47 variables each, so at most 2 per
      // batch; the Dec 18 per-ticker cache upserts are smaller
      // rows, batched by the same variable budget instead.
      if (b.some((st) => st.table === "scan_rows")) {
        assert.ok(b.length <= 2, `scan_rows batch of ${b.length} statements`);
      }
    }
    // The core store runs first, in order: [meta], then the row
    // upserts in chunks of 2, then the prune deletes. The enrichment
    // update batches come after.
    const metaBatch = batches[0]!;
    assert.equal(metaBatch.filter((s) => s.kind === "insert" && s.table === "scan_meta").length, 1);
    assert.equal(metaBatch.length, 1);
    // All 200 tickers were upserted in the core store (2 per batch).
    const coreRows = batches.slice(1, 101).flatMap((chunk) => rowInserts(chunk));
    assert.equal(coreRows.length, 200);
    assert.deepEqual(
      coreRows.map((r) => r.ticker).sort(),
      [...TICKERS].sort(),
    );
    for (const r of coreRows) assert.equal(r.businessStatus, "clean");
    // The scan recorded success, not a core_store failure.
    assert.equal(diag.length, 1);
    assert.equal(diag[0]!.step, "ok");
    assert.match(String(diag[0]!.error), /stored 200 rows/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("prune-delete never issues a statement with more than 10 variables", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches } = makeFakeDb(PREV_ROWS);
    await fetchAndStoreScan({ db: db as never });
    const deletes = batches.flat().filter((s) => s.kind === "delete");
    // 12 stale tickers, 10 per statement: exactly 2 delete
    // statements (10 + 2), each at most 10 variables.
    assert.equal(deletes.length, 2);
    for (const d of deletes) {
      const vars = inListValues(d.condition).length;
      assert.ok(vars <= 10, `delete with ${vars} variables`);
      assert.ok(vars > 0, "delete with no values");
    }
    // Exactly the stale tickers were deleted — nothing that is
    // still in the ranking, and no stale ticker left behind.
    const deleted = deletes.flatMap((d) => inListValues(d.condition));
    assert.deepEqual([...deleted].sort(), [...STALE_TICKERS].sort());
    for (const t of TICKERS) assert.ok(!deleted.includes(t), `${t} wrongly pruned`);
  } finally {
    globalThis.fetch = realFetch;
  }
});
