// Owner-only lock tests (Dec 21, 2026) — worker/src/billing.ts
// OWNER_ONLY_LOCK + the gates in worker/src/index.ts.
// Proven here, against a fake D1 speaking billing.ts's raw
// prepare/bind API:
//   - non-owner register → 403 + the closed message, NO user row
//     created, NO session cookie issued;
//   - non-owner login (account pre-seeded) → 403 + closed message,
//     NO session created;
//   - owner register + login paths are exactly as before;
//   - /api/auth/me reports siteClosed:true while locked, a signed-in
//     non-owner is entitled:false, the owner stays entitled:true;
//   - a signed-in non-owner AND a signed-out caller both get 403 +
//     the closed message on the dashboard data route (via the real
//     Worker fetch handler), on /api/askMts, and the sign-in
//     preview returns zero rows while locked.
// Allowlist expansion (Dec 21, 2026 — Shahid's order): the one
// LOCK_ALLOWED_EMAILS account (harrismehmood1@outlook.com) is
// treated exactly like the owner for access while the lock is on —
// login succeeds, /api/auth/me reports siteClosed:false +
// entitled:true for his session, and he passes the data-route
// gate — while every other registered user stays locked out.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error bundled by tests/run.mjs
import { handleBilling, hashPassword, LOCK_ALLOWED_EMAILS, lockAllowed, OWNER_ONLY_LOCK, sha256Hex, SITE_CLOSED_MESSAGE } from "../build-test/billing.mjs";
// @ts-expect-error bundled by tests/run.mjs
import worker from "../build-test/worker.mjs";

// ---------- fake D1 (raw prepare/bind surface used by billing.ts) ----------

interface UserRec {
  id: string;
  email: string;
  password_hash: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  subscription_status: string | null;
  current_period_end: number | null;
  is_owner: number;
  created_at: number;
}
interface SessionRec {
  token_hash: string;
  user_id: string;
  expires_at: number;
  created_at: number;
}

class FakeStmt {
  private db: FakeD1;
  private sql: string;
  private args: unknown[];
  constructor(db: FakeD1, sql: string, args: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }
  bind(...args: unknown[]): FakeStmt {
    return new FakeStmt(this.db, this.sql, args);
  }
  async first<T>(): Promise<T | null> {
    return this.db.first(this.sql, this.args) as Promise<T | null>;
  }
  async run(): Promise<{ success: boolean }> {
    return this.db.run(this.sql, this.args);
  }
  async all(): Promise<{ results: unknown[] }> {
    return { results: [] };
  }
}

class FakeD1 {
  users = new Map<string, UserRec>();
  sessions = new Map<string, SessionRec>();
  prepare(sql: string): FakeStmt {
    return new FakeStmt(this, sql);
  }
  async batch(_stmts: unknown[]): Promise<unknown[]> {
    return []; // CREATE TABLE IF NOT EXISTS — no-op in the fake
  }
  first(sql: string, args: unknown[]): UserRec | null {
    if (sql.includes("FROM sessions")) {
      const [hash, now] = args as [string, number];
      const s = this.sessions.get(hash);
      if (!s || s.expires_at <= now) return null;
      return this.users.get(s.user_id) ?? null;
    }
    if (sql.includes("WHERE email = ?")) {
      return [...this.users.values()].find((u) => u.email === args[0]) ?? null;
    }
    if (sql.includes("WHERE id = ?")) {
      return this.users.get(args[0] as string) ?? null;
    }
    return null;
  }
  run(sql: string, args: unknown[]): { success: boolean } {
    if (sql.startsWith("INSERT INTO users")) {
      const [id, email, password_hash, is_owner, created_at] = args as [string, string, string, number, number];
      this.users.set(id, {
        id, email, password_hash,
        stripe_customer_id: null, stripe_subscription_id: null,
        subscription_status: null, current_period_end: null,
        is_owner, created_at,
      });
    } else if (sql.startsWith("INSERT INTO sessions")) {
      const [token_hash, user_id, expires_at, created_at] = args as [string, string, number, number];
      this.sessions.set(token_hash, { token_hash, user_id, expires_at, created_at });
    } else if (sql.startsWith("UPDATE users SET is_owner")) {
      const u = this.users.get(args[0] as string);
      if (u) u.is_owner = 1;
    } else if (sql.startsWith("DELETE FROM sessions")) {
      this.sessions.delete(args[0] as string);
    }
    return { success: true };
  }
  userByEmail(email: string): UserRec | undefined {
    return [...this.users.values()].find((u) => u.email === email);
  }
  async seedSession(userId: string, token: string): Promise<void> {
    const hash = await sha256Hex(token);
    const now = Math.floor(Date.now() / 1000);
    this.sessions.set(hash, { token_hash: hash, user_id: userId, expires_at: now + 86400, created_at: now });
  }
}

// ---------- helpers ----------

const OWNER = "owner@example.com";
const billingDb = new FakeD1();
const billingEnv = {
  DB: billingDb as never,
  OWNER_EMAIL: OWNER,
  FREE_WITH_ACCOUNT: "1",
  PAYWALL_ENABLED: "1",
  STRIPE_SECRET_KEY: "sk_test_x",
};

function req(path: string, init: RequestInit = {}): Request {
  return new Request(`https://mts.halalmts.workers.dev${path}`, init);
}
function postJson(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return req(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
async function billing(request: Request): Promise<Response> {
  const res = await handleBilling(request, billingEnv, new URL(request.url));
  assert.ok(res, "handleBilling should handle this path");
  return res;
}

// ---------- the flag itself ----------

test("the lock ships ON (owner's order) with the exact closed message", () => {
  assert.equal(OWNER_ONLY_LOCK, true);
  assert.equal(SITE_CLOSED_MESSAGE, "MTS is temporarily closed while we fix a few things. Please check back soon.");
});

// ---------- register / login ----------

test("non-owner register: 403 + closed message, NO user row, NO cookie", async () => {
  const res = await billing(postJson("/api/auth/register", { email: "visitor@example.com", password: "password123" }));
  assert.equal(res.status, 403);
  const data = (await res.json()) as { error?: string };
  assert.equal(data.error, SITE_CLOSED_MESSAGE);
  assert.equal(billingDb.userByEmail("visitor@example.com"), undefined);
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("non-owner login: 403 + closed message, NO session created", async () => {
  // Pre-seed an existing non-owner account (created before the lock).
  billingDb.users.set("u-visitor", {
    id: "u-visitor", email: "member@example.com", password_hash: await hashPassword("password123"),
    stripe_customer_id: null, stripe_subscription_id: null, subscription_status: null,
    current_period_end: null, is_owner: 0, created_at: 1,
  });
  const sessionsBefore = billingDb.sessions.size;
  const res = await billing(postJson("/api/auth/login", { email: "member@example.com", password: "password123" }));
  assert.equal(res.status, 403);
  const data = (await res.json()) as { error?: string };
  assert.equal(data.error, SITE_CLOSED_MESSAGE);
  assert.equal(billingDb.sessions.size, sessionsBefore);
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("owner register + login paths are unaffected by the lock", async () => {
  const reg = await billing(postJson("/api/auth/register", { email: OWNER, password: "password123" }));
  assert.equal(reg.status, 200);
  const regData = (await reg.json()) as { user?: { email: string; isOwner: boolean }; entitled?: boolean };
  assert.equal(regData.user?.email, OWNER);
  assert.equal(regData.user?.isOwner, true);
  assert.equal(regData.entitled, true);
  assert.ok(reg.headers.get("Set-Cookie")?.includes("mts_session="));
  assert.equal(billingDb.userByEmail(OWNER)?.is_owner, 1);

  const login = await billing(postJson("/api/auth/login", { email: OWNER, password: "password123" }));
  assert.equal(login.status, 200);
  assert.ok(login.headers.get("Set-Cookie")?.includes("mts_session="));
});

// ---------- /api/auth/me ----------

test("/api/auth/me: signed-out reports siteClosed:true while locked", async () => {
  const res = await billing(req("/api/auth/me"));
  assert.equal(res.status, 200);
  const data = (await res.json()) as { siteClosed?: boolean; user: unknown; entitled: boolean };
  assert.equal(data.siteClosed, true);
  assert.equal(data.user, null);
  assert.equal(data.entitled, false);
});

test("/api/auth/me: signed-in NON-owner is siteClosed + NOT entitled", async () => {
  await billingDb.seedSession("u-visitor", "nonowner-token-1");
  const res = await billing(req("/api/auth/me", { headers: { Cookie: "mts_session=nonowner-token-1" } }));
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    siteClosed?: boolean;
    entitled: boolean;
    user: { email: string; entitled: boolean; isOwner: boolean } | null;
  };
  assert.equal(data.siteClosed, true);
  assert.equal(data.entitled, false);
  assert.equal(data.user?.email, "member@example.com");
  assert.equal(data.user?.entitled, false);
  assert.equal(data.user?.isOwner, false);
});

test("/api/auth/me: the OWNER stays entitled while locked", async () => {
  const owner = billingDb.userByEmail(OWNER);
  assert.ok(owner);
  await billingDb.seedSession(owner.id, "owner-token-1");
  const res = await billing(req("/api/auth/me", { headers: { Cookie: "mts_session=owner-token-1" } }));
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    siteClosed?: boolean;
    entitled: boolean;
    user: { email: string; entitled: boolean; isOwner: boolean } | null;
  };
  assert.equal(data.siteClosed, true);
  assert.equal(data.entitled, true);
  assert.equal(data.user?.entitled, true);
  assert.equal(data.user?.isOwner, true);
});

// ---------- Worker-level gates (index.ts) ----------

const workerDb = new FakeD1();
const workerEnv = {
  DB: workerDb as never,
  OWNER_EMAIL: OWNER,
  FREE_WITH_ACCOUNT: "1",
  PAYWALL_ENABLED: "1",
  STRIPE_SECRET_KEY: "sk_test_x",
};
const workerCtx = { waitUntil: () => {}, passThroughOnException: () => {} };

async function seedWorkerNonOwner(): Promise<string> {
  workerDb.users.set("u-w", {
    id: "u-w", email: "worker-member@example.com", password_hash: "x",
    stripe_customer_id: null, stripe_subscription_id: null, subscription_status: null,
    current_period_end: null, is_owner: 0, created_at: 1,
  });
  await workerDb.seedSession("u-w", "worker-nonowner-token");
  return "worker-nonowner-token";
}

test("dashboard data route: signed-in NON-owner gets 403 + closed message", async () => {
  const token = await seedWorkerNonOwner();
  const res = await worker.fetch(
    postJson("/api/getDashboard", {}, { Cookie: `mts_session=${token}` }),
    workerEnv,
    workerCtx,
  );
  assert.equal(res.status, 403);
  const data = (await res.json()) as { error?: string };
  assert.equal(data.error, SITE_CLOSED_MESSAGE);
});

test("dashboard data route: signed-out caller gets 403 + closed message", async () => {
  const res = await worker.fetch(postJson("/api/getDashboard", {}), workerEnv, workerCtx);
  assert.equal(res.status, 403);
  const data = (await res.json()) as { error?: string };
  assert.equal(data.error, SITE_CLOSED_MESSAGE);
});

test("Ask MTS: signed-out caller gets 403 + closed message while locked", async () => {
  const res = await worker.fetch(
    postJson("/api/askMts", { question: "What is MTS?" }),
    workerEnv,
    workerCtx,
  );
  assert.equal(res.status, 403);
  const data = (await res.json()) as { error?: string };
  assert.equal(data.error, SITE_CLOSED_MESSAGE);
});

test("sign-in preview: zero rows while locked (no data leaks)", async () => {
  const res = await worker.fetch(postJson("/api/preview", {}), workerEnv, workerCtx);
  assert.equal(res.status, 200);
  const data = (await res.json()) as { rows: unknown[] };
  assert.deepEqual(data.rows, []);
});

// ---------- lock allowlist (Dec 21, 2026 — Shahid's order) ----------

const HARRIS = "harrismehmood1@outlook.com";
const OTHER_USER = "erayzocktfortnite@gmail.com";

test("the lock allowlist is exactly harrismehmood1@outlook.com (case-insensitive)", () => {
  assert.deepEqual([...LOCK_ALLOWED_EMAILS], ["harrismehmood1@outlook.com"]);
  assert.equal(lockAllowed(billingEnv, HARRIS), true);
  assert.equal(lockAllowed(billingEnv, "HarrisMehmood1@Outlook.com"), true);
  assert.equal(lockAllowed(billingEnv, OWNER), true);
  assert.equal(lockAllowed(billingEnv, OTHER_USER), false);
  assert.equal(lockAllowed(billingEnv, null), false);
});

async function seedBillingUser(id: string, email: string): Promise<void> {
  billingDb.users.set(id, {
    id, email, password_hash: await hashPassword("password123"),
    stripe_customer_id: null, stripe_subscription_id: null, subscription_status: null,
    current_period_end: null, is_owner: 0, created_at: 1,
  });
}

test("allowlisted user login succeeds under the lock (+ session cookie)", async () => {
  await seedBillingUser("u-harris", HARRIS);
  const res = await billing(postJson("/api/auth/login", { email: HARRIS, password: "password123" }));
  assert.equal(res.status, 200);
  const data = (await res.json()) as { user?: { email: string; isOwner: boolean }; entitled?: boolean };
  assert.equal(data.user?.email, HARRIS);
  assert.equal(data.user?.isOwner, false);
  assert.equal(data.entitled, true);
  assert.ok(res.headers.get("Set-Cookie")?.includes("mts_session="));
});

test("allowlisted user login is case-insensitive on the email", async () => {
  const res = await billing(postJson("/api/auth/login", { email: "HarrisMehmood1@Outlook.com", password: "password123" }));
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("Set-Cookie")?.includes("mts_session="));
});

test("allowlisted user register attempt passes the lock gate (409 exists, not 403)", async () => {
  const res = await billing(postJson("/api/auth/register", { email: HARRIS, password: "password123" }));
  assert.equal(res.status, 409);
  const data = (await res.json()) as { error?: string };
  assert.equal(data.error, "Account already exists. Log in.");
});

test("/api/auth/me: allowlisted user is NOT closed + entitled while locked", async () => {
  await billingDb.seedSession("u-harris", "harris-token-1");
  const res = await billing(req("/api/auth/me", { headers: { Cookie: "mts_session=harris-token-1" } }));
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    siteClosed?: boolean;
    entitled: boolean;
    user: { email: string; entitled: boolean; isOwner: boolean } | null;
  };
  assert.equal(data.siteClosed, false);
  assert.equal(data.entitled, true);
  assert.equal(data.user?.email, HARRIS);
  assert.equal(data.user?.entitled, true);
  assert.equal(data.user?.isOwner, false);
});

test("a DIFFERENT registered user still gets 403 + closed under the lock", async () => {
  await seedBillingUser("u-other", OTHER_USER);
  const sessionsBefore = billingDb.sessions.size;
  const login = await billing(postJson("/api/auth/login", { email: OTHER_USER, password: "password123" }));
  assert.equal(login.status, 403);
  const loginData = (await login.json()) as { error?: string };
  assert.equal(loginData.error, SITE_CLOSED_MESSAGE);
  assert.equal(billingDb.sessions.size, sessionsBefore);
  assert.equal(login.headers.get("Set-Cookie"), null);

  await billingDb.seedSession("u-other", "other-token-1");
  const me = await billing(req("/api/auth/me", { headers: { Cookie: "mts_session=other-token-1" } }));
  assert.equal(me.status, 200);
  const meData = (await me.json()) as { siteClosed?: boolean; entitled: boolean };
  assert.equal(meData.siteClosed, true);
  assert.equal(meData.entitled, false);
});

test("dashboard data route: allowlisted user passes the lock gate", async () => {
  workerDb.users.set("u-harris-w", {
    id: "u-harris-w", email: HARRIS, password_hash: "x",
    stripe_customer_id: null, stripe_subscription_id: null, subscription_status: null,
    current_period_end: null, is_owner: 0, created_at: 1,
  });
  await workerDb.seedSession("u-harris-w", "worker-harris-token");
  const res = await worker.fetch(
    postJson("/api/getDashboard", {}, { Cookie: "mts_session=worker-harris-token" }),
    workerEnv,
    workerCtx,
  );
  // Past the lock gate (and the free-with-account gate): anything
  // but the 403 closed response. The fake D1 cannot serve a real
  // dashboard, so the action itself may 200-empty or 500 — the
  // gate decision is what is proven here.
  assert.notEqual(res.status, 403);
  const data = (await res.json()) as { error?: string };
  assert.notEqual(data.error, SITE_CLOSED_MESSAGE);
});

test("dashboard data route: a DIFFERENT registered user still gets 403 + closed", async () => {
  workerDb.users.set("u-other-w", {
    id: "u-other-w", email: OTHER_USER, password_hash: "x",
    stripe_customer_id: null, stripe_subscription_id: null, subscription_status: null,
    current_period_end: null, is_owner: 0, created_at: 1,
  });
  await workerDb.seedSession("u-other-w", "worker-other-token");
  const res = await worker.fetch(
    postJson("/api/getDashboard", {}, { Cookie: "mts_session=worker-other-token" }),
    workerEnv,
    workerCtx,
  );
  assert.equal(res.status, 403);
  const data = (await res.json()) as { error?: string };
  assert.equal(data.error, SITE_CLOSED_MESSAGE);
});
