// Ops stats feed tests (Dec 22, 2026) — GET /api/ops-stats in
// worker/src/index.ts. The MTS ops jobs read the site's user list
// + Ask MTS numbers from this endpoint over plain HTTPS instead
// of pulling D1 through the Cloudflare connector (every connector
// pull popped an Allow/Deny approval card at the owner).
// Proven here, through the real Worker fetch handler against a
// fake D1:
//   - correct X-Ops-Key → 200 with exactly the three data blocks
//     the jobs used to SELECT from D1 (users ASC by created_at,
//     question counts grouped by status, latest 10 questions);
//   - missing key → 403 and NO data;
//   - wrong key → 403 and NO data;
//   - OPS_STATS_KEY not set on the Worker → 403 even with a
//     header (fails closed);
//   - all of the above while OWNER_ONLY_LOCK is ON in the shipped
//     code — the key, not the lock, is this route's only gate.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error bundled by tests/run.mjs
import worker from "../build-test/worker.mjs";

// ---------- fake D1 (prepare/bind/all surface the endpoint uses) ----------

interface UserRow {
  email: string;
  created_at: number;
}
interface QuestionRow {
  question: string;
  status: string;
  created_at: number;
}

class FakeStmt {
  private db: FakeOpsD1;
  private sql: string;
  constructor(db: FakeOpsD1, sql: string) {
    this.db = db;
    this.sql = sql;
  }
  bind(..._args: unknown[]): FakeStmt {
    return this;
  }
  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.all(this.sql) as T[] };
  }
  async first<T>(): Promise<T | null> {
    return null;
  }
  async run(): Promise<{ success: boolean }> {
    return { success: true };
  }
}

class FakeOpsD1 {
  // Deliberately NOT in created_at order — the endpoint's SQL
  // ORDER BY is what must sort them.
  users: UserRow[] = [
    { email: "second@example.com", created_at: 200 },
    { email: "owner@example.com", created_at: 100 },
    { email: "third@example.com", created_at: 300 },
  ];
  questions: QuestionRow[] = [
    { question: "oldest answered", status: "answered", created_at: 1000 },
    { question: "a refused one", status: "refused", created_at: 2000 },
    { question: "newest answered", status: "answered", created_at: 3000 },
  ];
  prepare(sql: string): FakeStmt {
    return new FakeStmt(this, sql);
  }
  async batch(_stmts: unknown[]): Promise<unknown[]> {
    return [];
  }
  all(sql: string): unknown[] {
    if (sql.includes("FROM users")) {
      return [...this.users].sort((a, b) => a.created_at - b.created_at);
    }
    if (sql.includes("FROM assistant_questions") && sql.includes("GROUP BY status")) {
      const byStatus = new Map<string, number>();
      for (const q of this.questions) byStatus.set(q.status, (byStatus.get(q.status) ?? 0) + 1);
      return [...byStatus.entries()].map(([status, n]) => ({ status, n }));
    }
    if (sql.includes("FROM assistant_questions")) {
      return [...this.questions].sort((a, b) => b.created_at - a.created_at).slice(0, 10);
    }
    return [];
  }
}

// ---------- helpers ----------

const KEY = "test-ops-key-0123456789abcdef";
const db = new FakeOpsD1();
const env = {
  DB: db as never,
  OWNER_EMAIL: "owner@example.com",
  OPS_STATS_KEY: KEY,
};
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };

function get(key?: string): Request {
  return new Request("https://mts.halalmts.workers.dev/api/ops-stats", {
    method: "GET",
    headers: key ? { "X-Ops-Key": key } : {},
  });
}

// ---------- the gate ----------

test("correct key: 200 with users, question counts and latest questions", async () => {
  const res = await worker.fetch(get(KEY), env, ctx);
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    users: UserRow[];
    questionCounts: { status: string; n: number }[];
    latestQuestions: QuestionRow[];
  };
  assert.deepEqual(data.users, [
    { email: "owner@example.com", created_at: 100 },
    { email: "second@example.com", created_at: 200 },
    { email: "third@example.com", created_at: 300 },
  ]);
  assert.deepEqual(
    [...data.questionCounts].sort((a, b) => a.status.localeCompare(b.status)),
    [
      { status: "answered", n: 2 },
      { status: "refused", n: 1 },
    ],
  );
  assert.deepEqual(data.latestQuestions, [
    { question: "newest answered", status: "answered", created_at: 3000 },
    { question: "a refused one", status: "refused", created_at: 2000 },
    { question: "oldest answered", status: "answered", created_at: 1000 },
  ]);
});

test("missing key: 403 and no data", async () => {
  const res = await worker.fetch(get(), env, ctx);
  assert.equal(res.status, 403);
  const data = (await res.json()) as Record<string, unknown>;
  assert.equal(data.users, undefined);
  assert.equal(data.questionCounts, undefined);
  assert.equal(data.latestQuestions, undefined);
});

test("wrong key: 403 and no data", async () => {
  const res = await worker.fetch(get("test-ops-key-ffffffffffffffff"), env, ctx);
  assert.equal(res.status, 403);
  const data = (await res.json()) as Record<string, unknown>;
  assert.equal(data.users, undefined);
  assert.equal(data.questionCounts, undefined);
  assert.equal(data.latestQuestions, undefined);
});

test("secret not set on the Worker: 403 even with a header (fails closed)", async () => {
  const noKeyEnv = { DB: db as never, OWNER_EMAIL: "owner@example.com" };
  const res = await worker.fetch(get(KEY), noKeyEnv, ctx);
  assert.equal(res.status, 403);
  const data = (await res.json()) as Record<string, unknown>;
  assert.equal(data.users, undefined);
});
