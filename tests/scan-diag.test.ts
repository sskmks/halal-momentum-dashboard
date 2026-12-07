// Scan-diagnostic tests — run with `npm test`.
// They run the real fetchAndStoreScan from worker/src/server.ts
// (compiled to JS first by the test script — see tests/run.mjs)
// against a fake D1 (drizzle surface only) and a stubbed fetch.
// No network, no real database: these prove the Dec 7 diagnostic —
// a failing scan records WHERE it failed (step + error) in the
// single-row scan_diag table, and a successful scan records "ok".
// The diagnostic write is a single-statement upsert (not the
// 200-row batch), so it still lands when the batch itself fails.
import test from "node:test";
import assert from "node:assert/strict";
import { getTableName } from "drizzle-orm";
import {
  Actions,
  fetchAndStoreScan,
  setScanEnrichDeadlineMs,
} from "../build-test/server.mjs";

// ---------- fake D1 (drizzle surface used by the scan + getScanDiag) ----------

type Stmt = { kind: "insert" | "delete"; table: string; values?: unknown };

function makeFakeDb(opts: {
  prevRows?: unknown[];
  overrides?: unknown[];
  diagRows?: unknown[];
  metaRows?: unknown[];
  batchError?: string;
} = {}) {
  const { prevRows = [], overrides = [], diagRows = [], metaRows = [], batchError } = opts;
  const batches: Stmt[][] = [];
  // Direct (non-batch) inserts, by table — the diagnostic write is a
  // single-statement upsert, so it lands here even when batch() throws.
  const diagInserts: { table: string; values: Record<string, unknown> }[] = [];
  const selectFrom = (table: unknown) => {
    const name = getTableName(table as never);
    if (name === "business_overrides") return Promise.resolve(overrides);
    if (name === "scan_rows") return Promise.resolve(prevRows);
    if (name === "scan_diag") return Promise.resolve(diagRows);
    if (name === "scan_meta") return Promise.resolve(metaRows);
    return Promise.resolve([]);
  };
  // from() returns a thenable with .limit(), like Drizzle's builder:
  // awaitable on its own (the scan's reads) and .limit()-able
  // (getScanDiag's reads).
  const fromResult = (table: unknown) => {
    const p = selectFrom(table);
    return {
      limit: (_n: number) => p,
      then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
        p.then(resolve, reject),
    };
  };
  const insertInto = (table: unknown) => {
    const name = getTableName(table as never);
    return {
      values: (v: unknown) => {
        if (name === "scan_diag")
          diagInserts.push({ table: name, values: v as Record<string, unknown> });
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
    select: () => ({ from: fromResult }),
    insert: insertInto,
    delete: deleteFrom,
    batch: async (statements: Stmt[]) => {
      if (batchError) throw new Error(batchError);
      batches.push(statements);
      return [];
    },
  };
  return { db, batches, diagInserts };
}

// ---------- stubbed fetch ----------

// One ticker set for every case in this file: the Nasdaq screener
// is cached 15 minutes in the module, so the stub must cover all
// of this file's tickers on the first successful fetch.
const TICKERS = [
  { ticker: "JJJ", tickerId: 401, price: 5, changeRatio: 0.25 },
  { ticker: "KKK", tickerId: 402, price: 3, changeRatio: 0.15 },
  { ticker: "LLL", tickerId: 403, price: 12, changeRatio: 0.12 },
] as const;

let webullMode: "ok" | "empty" = "ok";
let nasdaqMode: "ok" | "throw" = "ok";

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    json: async () => data,
    text: async () => (typeof data === "string" ? data : JSON.stringify(data)),
  };
}

async function stubFetch(url: string | URL | Request): Promise<unknown> {
  const u = String(url);
  if (u.includes("topGainers")) {
    const data =
      webullMode === "empty"
        ? []
        : TICKERS.map((t) => ({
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
    if (nasdaqMode === "throw") throw new Error("Nasdaq screener unreachable");
    const rows = TICKERS.map((t) => ({ symbol: t.ticker, sector: "Technology", industry: "Software" }));
    return jsonResponse({ data: { rows } });
  }
  throw new Error(`unexpected fetch in scan-diag test: ${u}`);
}

// A 1ms enrichment deadline skips every enrichment fetch (pillars,
// news, halal sources) so these tests only exercise the fetch ->
// screen -> store path and the diagnostic writes. Always reset it
// afterwards — the deadline is module-level.
function setTinyDeadline() {
  setScanEnrichDeadlineMs(1);
}
function resetDeadline() {
  setScanEnrichDeadlineMs(20_000);
}

// ---------- the tests ----------

// Runs FIRST in this file: the Nasdaq screener is cached in the
// module, so the throw must happen while the cache is still cold.
test("business map failure is recorded but the scan still stores", async () => {
  const realFetch = globalThis.fetch;
  webullMode = "ok";
  nasdaqMode = "throw";
  setTinyDeadline();
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches, diagInserts } = makeFakeDb();
    const result = await fetchAndStoreScan({ db: db as never });
    assert.equal(result.stored, 3);
    // The core snapshot landed (three chunked batches: [meta],
    // [3 rows], [delete]).
    assert.equal(batches.length, 3);
    // Two diagnostic writes, in order: the screener failure, then
    // the scan's success (the single row is overwritten by "ok").
    assert.equal(diagInserts.length, 2);
    assert.equal(diagInserts[0]!.values.step, "business_map");
    assert.match(String(diagInserts[0]!.values.error), /Nasdaq screener unreachable/);
    assert.equal(diagInserts[1]!.values.step, "ok");
    assert.equal(diagInserts[1]!.values.error, "stored 3 rows");
  } finally {
    globalThis.fetch = realFetch;
    webullMode = "ok";
    nasdaqMode = "ok";
    resetDeadline();
  }
});

test("failing core store records the diagnostic", async () => {
  const realFetch = globalThis.fetch;
  webullMode = "ok";
  nasdaqMode = "ok";
  setTinyDeadline();
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches, diagInserts } = makeFakeDb({ batchError: "D1_ERROR: database is locked" });
    await assert.rejects(fetchAndStoreScan({ db: db as never }), /D1_ERROR: database is locked/);
    // The batch threw, so nothing was stored — but the diagnostic
    // is a single-statement upsert, not the batch, so it landed.
    assert.equal(batches.length, 0);
    assert.equal(diagInserts.length, 1);
    assert.equal(diagInserts[0]!.values.step, "core_store");
    assert.match(String(diagInserts[0]!.values.error), /D1_ERROR: database is locked/);
    assert.equal(diagInserts[0]!.values.id, 1);
    assert.ok(diagInserts[0]!.values.at instanceof Date);
  } finally {
    globalThis.fetch = realFetch;
    resetDeadline();
  }
});

test("Webull returning no rows records webull_ranking", async () => {
  const realFetch = globalThis.fetch;
  webullMode = "empty";
  nasdaqMode = "ok";
  setTinyDeadline();
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches, diagInserts } = makeFakeDb();
    await assert.rejects(fetchAndStoreScan({ db: db as never }), /Webull Top Gainers returned no rows/);
    assert.equal(batches.length, 0);
    assert.equal(diagInserts.length, 1);
    assert.equal(diagInserts[0]!.values.step, "webull_ranking");
    assert.match(String(diagInserts[0]!.values.error), /Webull Top Gainers returned no rows/);
  } finally {
    globalThis.fetch = realFetch;
    webullMode = "ok";
    resetDeadline();
  }
});

test("successful scan records ok", async () => {
  const realFetch = globalThis.fetch;
  webullMode = "ok";
  nasdaqMode = "ok";
  setTinyDeadline();
  globalThis.fetch = stubFetch as never;
  try {
    const { db, batches, diagInserts } = makeFakeDb();
    const result = await fetchAndStoreScan({ db: db as never });
    assert.equal(result.stored, 3);
    // Three chunked core-store batches: [meta], [3 rows], [delete].
    assert.equal(batches.length, 3);
    // Exactly one diagnostic write: the success record.
    assert.equal(diagInserts.length, 1);
    assert.equal(diagInserts[0]!.values.step, "ok");
    assert.equal(diagInserts[0]!.values.error, "stored 3 rows");
  } finally {
    globalThis.fetch = realFetch;
    resetDeadline();
  }
});

test("getScanDiag returns the last diagnostic and the snapshot asOf", async () => {
  const { db } = makeFakeDb({
    diagRows: [
      {
        id: 1,
        step: "core_store",
        error: "D1_ERROR: database is locked",
        at: new Date("2026-12-07T09:00:00.000Z"),
      },
    ],
    metaRows: [
      {
        id: 1,
        asOf: new Date(1796438766776),
        totalInRange: 125,
        gainersCount: 200,
        source: "1d",
      },
    ],
  });
  const out = (await Actions.getScanDiag.handler({ db: db as never }, {})) as {
    step: string | null;
    error: string | null;
    at: string | null;
    scanAsOf: string | null;
  };
  assert.equal(out.step, "core_store");
  assert.equal(out.error, "D1_ERROR: database is locked");
  assert.equal(out.at, "2026-12-07T09:00:00.000Z");
  assert.equal(out.scanAsOf, "2026-12-05T02:46:06.776Z");
});

test("getScanDiag with no diagnostic row returns nulls but still reports scanAsOf", async () => {
  const { db } = makeFakeDb({
    diagRows: [],
    metaRows: [
      {
        id: 1,
        asOf: new Date(1796438766776),
        totalInRange: 125,
        gainersCount: 200,
        source: "1d",
      },
    ],
  });
  const out = (await Actions.getScanDiag.handler({ db: db as never }, {})) as {
    step: string | null;
    error: string | null;
    at: string | null;
    scanAsOf: string | null;
  };
  assert.equal(out.step, null);
  assert.equal(out.error, null);
  assert.equal(out.at, null);
  assert.equal(out.scanAsOf, "2026-12-05T02:46:06.776Z");
});
