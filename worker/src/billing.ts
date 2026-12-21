// Accounts + Stripe subscription paywall for MTS website.
//
// Pricing (Shahid, Dec 18, revised): $5.99/month. Free trial code
// MTSFREE: $0 charged today, 3-day free trial, then $5.99/month
// unless cancelled. The old $0.99 trial code MTS99 is retired and
// now aliases to the same free trial, so anyone holding it still
// gets the free 3 days. Stripe mechanism: Checkout Session
// (mode=subscription) with the $5.99/mo recurring price; with a
// trial code we set only subscription_data[trial_period_days]=3
// (no one-time line item, $0 due today), which delays the first
// $5.99 charge by 3 days. Card is collected up front
// (payment_method_collection=always) and terms are shown on the
// paywall and in Checkout custom text.
//
// Safety: the paywall only locks data when PAYWALL_ENABLED=1 AND
// Stripe is configured. Until Shahid connects Stripe and the
// secrets are set, the site stays open exactly as before — he can
// never be locked out of his own site by an unfinished payment
// setup. Owner email (OWNER_EMAIL secret/var) is free forever.
//
// Secrets (wrangler secret put / dashboard, never in code):
//   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
// Vars: PAYWALL_ENABLED ("1" to enforce), FREE_WITH_ACCOUNT ("1" =
//   sign-in required but free: any registered account is entitled,
//   no subscription — Dec 19, 2026, until Shahid says stop),
//   OWNER_EMAIL, TRIAL_CODE (default "MTS99"), FREE_TRIAL_CODE
//   (default "MTSFREE"), SITE_URL (default request origin).

export interface BillingEnv {
  DB: D1Database;
  PAYWALL_ENABLED?: string;
  FREE_WITH_ACCOUNT?: string;
  OWNER_EMAIL?: string;
  TRIAL_CODE?: string;
  FREE_TRIAL_CODE?: string;
  SITE_URL?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
}

export const PRICE_CENTS = 599;
export const TRIAL_DAYS = 3;
export const DEFAULT_TRIAL_CODE = "MTS99";
export const DEFAULT_FREE_TRIAL_CODE = "MTSFREE";

/**
 * OWNER-ONLY LOCK (Dec 21, 2026 — Shahid's order): while true, the
 * site is closed to everyone except the owner account (OWNER_EMAIL)
 * and the LOCK_ALLOWED_EMAILS accounts below, while he fixes some
 * problems. Everyone else cannot log in or register (403 + the
 * closed message, before any user row or session is created), a
 * signed-in non-allowed user is reported not-entitled with
 * siteClosed:true on /api/auth/me, and every data route (dashboard
 * actions, Ask MTS, sign-in preview, billing) 403s for them.
 * NOTHING is deleted — accounts, sessions and data are untouched.
 * To reopen the site, set this to false. That is the only change
 * needed; it is one line.
 */
export const OWNER_ONLY_LOCK = true;
export const SITE_CLOSED_MESSAGE =
  "MTS is temporarily closed while we fix a few things. Please check back soon.";

/**
 * Extra accounts allowed through the owner-only lock (Dec 21, 2026 —
 * Shahid's order): while OWNER_ONLY_LOCK is on, these emails are
 * treated exactly like the owner for ACCESS — they can sign in, use
 * every data route and Ask MTS, and /api/auth/me does not report
 * the site closed to them. The owner (OWNER_EMAIL) is always
 * allowed on top of this list. Matching is case-insensitive.
 * To remove someone later, delete their line here.
 */
export const LOCK_ALLOWED_EMAILS: readonly string[] = [
  "harrismehmood1@outlook.com",
];

/** True when this email is the owner account (OWNER_EMAIL). */
export function isOwnerEmail(env: BillingEnv, email: string | null | undefined): boolean {
  if (!email || !env.OWNER_EMAIL) return false;
  return normalizeEmail(env.OWNER_EMAIL) === normalizeEmail(email);
}
/** True when this email is on the lock allowlist (NOT counting the owner). */
export function isLockAllowedEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const n = normalizeEmail(email);
  return LOCK_ALLOWED_EMAILS.some((e) => normalizeEmail(e) === n);
}
/** True when this email may use the site while the lock is on: the owner or an allowlisted account. */
export function lockAllowed(env: BillingEnv, email: string | null | undefined): boolean {
  return isOwnerEmail(env, email) || isLockAllowedEmail(email);
}
/** True when the owner-only lock blocks this email (lock on + neither owner nor allowlisted). */
export function lockedOut(env: BillingEnv, email: string | null | undefined): boolean {
  return OWNER_ONLY_LOCK && !lockAllowed(env, email);
}

export function paywallEnabled(env: BillingEnv): boolean {
  return env.PAYWALL_ENABLED === "1" || env.PAYWALL_ENABLED === "true";
}
export function stripeConfigured(env: BillingEnv): boolean {
  return Boolean(env.STRIPE_SECRET_KEY);
}
/** Enforce only when switched on AND payments can actually work. */
export function paywallEnforced(env: BillingEnv): boolean {
  return paywallEnabled(env) && stripeConfigured(env);
}

/**
 * Free-with-account mode (Dec 19, 2026): when FREE_WITH_ACCOUNT is
 * "1"/"true", the site still requires sign-in, but ANY registered
 * account is entitled — no card, no trial, no subscription. When the
 * var is off/absent, every function below reduces to the exact paid
 * paywall behavior from before this mode existed.
 */
export function freeWithAccount(env: BillingEnv): boolean {
  return env.FREE_WITH_ACCOUNT === "1" || env.FREE_WITH_ACCOUNT === "true";
}
/** True when data actions require an account at all (paid OR free mode). */
export function gateActive(env: BillingEnv): boolean {
  return paywallEnforced(env) || freeWithAccount(env);
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  subscription_status: string | null;
  current_period_end: number | null;
  is_owner: number;
}

export function isEntitled(user: UserRow | null, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!user) return false;
  if (user.is_owner) return true;
  const s = user.subscription_status;
  if (s !== "active" && s !== "trialing" && s !== "past_due") return false;
  // past_due keeps access only until period end (Stripe retries).
  if (user.current_period_end && user.current_period_end < nowSec && s !== "active" && s !== "trialing") return false;
  return true;
}

/**
 * Entitlement under the CURRENT mode. Free-with-account mode: any
 * signed-in user. Gate fully off: everyone (matches the historical
 * /api/auth/me `entitled` reporting). Paid mode: isEntitled, exactly
 * as before.
 */
export function entitledNow(env: BillingEnv, user: UserRow | null, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (freeWithAccount(env)) return user !== null;
  if (!paywallEnforced(env)) return true;
  return isEntitled(user, nowSec);
}

/**
 * Entitlement as REPORTED on /api/auth/me: while the owner-only
 * lock is on, only the owner and allowlisted accounts report
 * entitled — a signed-in non-allowed user reports entitled:false
 * (and siteClosed:true) so the client shows the closed screen.
 * entitledNow above deliberately keeps its per-mode contract; the
 * lock override lives here and in the route gates (index.ts +
 * handleBilling), which 403 non-allowed users before entitledNow
 * is ever consulted for them.
 */
export function reportedEntitled(env: BillingEnv, user: UserRow | null): boolean {
  if (!OWNER_ONLY_LOCK) return entitledNow(env, user);
  return user !== null && (user.is_owner === 1 || lockAllowed(env, user.email));
}

/**
 * siteClosed as reported on /api/auth/me FOR THIS VIEWER. While the
 * lock is on, an allowlisted account is told the site is open — for
 * them it is — so the client never shows them the black page.
 * Everyone else keeps the global value: signed-out visitors and
 * non-allowlisted users see the site as closed, and the owner is
 * unchanged (his client already exempts him via isOwner).
 */
export function siteClosedFor(user: UserRow | null): boolean {
  if (!OWNER_ONLY_LOCK) return false;
  if (user && isLockAllowedEmail(user.email)) return false;
  return true;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
export function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}
export type TrialKind = "free";
/**
 * Which trial a code unlocks. Both codes give the same free trial:
 * MTSFREE is the current code; MTS99 (the retired $0.99 code) is
 * kept as an alias so anyone holding it still gets the free 3 days.
 */
export function trialKindForCode(env: BillingEnv, code: string | undefined): TrialKind | null {
  if (!code) return null;
  const given = code.trim().toUpperCase();
  if (!given) return null;
  const legacy = (env.TRIAL_CODE || DEFAULT_TRIAL_CODE).trim().toUpperCase();
  const free = (env.FREE_TRIAL_CODE || DEFAULT_FREE_TRIAL_CODE).trim().toUpperCase();
  if (given === free) return "free";
  if (given === legacy) return "free";
  return null;
}
export function trialCodeMatches(env: BillingEnv, code: string | undefined): boolean {
  return trialKindForCode(env, code) !== null;
}

// ---- crypto helpers (WebCrypto; works in Workers and Node 19+) ----
const enc = new TextEncoder();
function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 },
    key,
    256,
  );
  return `pbkdf2$100000$${b64url(salt)}$${b64url(new Uint8Array(bits))}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  const salt = fromB64url(parts[2] ?? "");
  const expected = fromB64url(parts[3] ?? "");
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, expected.length * 8),
  );
  if (bits.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < bits.length; i++) diff |= (bits[i] ?? 0) ^ (expected[i] ?? 0);
  return diff === 0;
}
export function newSessionToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

// ---- Stripe webhook signature (t=...,v1=...) ----
export async function verifyStripeSignature(
  payload: string,
  header: string | null,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!header || !secret) return false;
  let t = "";
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t") t = v ?? "";
    if (k === "v1" && v) sigs.push(v);
  }
  if (!t || sigs.length === 0) return false;
  if (Math.abs(nowSec - Number(t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => {
    if (s.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < s.length; i++) diff |= s.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  });
}

// ---- Checkout session params (pure; unit-tested) ----
export function checkoutParams(opts: {
  userId: string;
  email: string;
  origin: string;
  freeTrial?: boolean;
  customerId?: string | null;
}): Record<string, string> {
  const p: Record<string, string> = {
    mode: "subscription",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(PRICE_CENTS),
    "line_items[0][price_data][recurring][interval]": "month",
    "line_items[0][price_data][product_data][name]": "MTS — Halal Momentum",
    "line_items[0][price_data][product_data][description]":
      "Live halal momentum dashboard. Screening tool — not financial advice, not a fatwa.",
    client_reference_id: opts.userId,
    "metadata[user_id]": opts.userId,
    "subscription_data[metadata][user_id]": opts.userId,
    success_url: `${opts.origin}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${opts.origin}/?checkout=cancelled`,
    payment_method_collection: "always",
    "custom_text[submit][message]": opts.freeTrial
      ? "Free for 3 days, then $5.99/month. Cancel anytime before the 3 days end and you will not be charged."
      : "$5.99/month. Cancel anytime.",
  };
  if (opts.customerId) p.customer = opts.customerId;
  else p.customer_email = opts.email;
  if (opts.freeTrial) {
    // Free trial: trial period only — NO one-time line item, $0 due today.
    p["subscription_data[trial_period_days]"] = String(TRIAL_DAYS);
    p["metadata[trial]"] = "free";
  }
  return p;
}

// ---- DB ----
async function ensureTables(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
        stripe_customer_id TEXT, stripe_subscription_id TEXT,
        subscription_status TEXT, current_period_end INTEGER,
        is_owner INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
    ),
  ]);
}
let tablesReady: Promise<void> | null = null;
function tables(db: D1Database): Promise<void> {
  tablesReady ??= ensureTables(db).catch((e) => {
    tablesReady = null;
    throw e;
  });
  return tablesReady;
}

const SESSION_DAYS = 30;
const COOKIE = "mts_session";
function sessionCookie(token: string, maxAgeSec: number): string {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}
function cookieToken(request: Request): string | null {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === COOKIE) return rest.join("=") || null;
  }
  return null;
}

// Entitlement cache per isolate so the 1s tick never waits on D1.
const entitlementCache = new Map<string, { user: UserRow | null; at: number }>();
const CACHE_MS = 60_000;

export async function currentUser(env: BillingEnv, request: Request): Promise<UserRow | null> {
  const token = cookieToken(request);
  if (!token) return null;
  const hash = await sha256Hex(token);
  const hit = entitlementCache.get(hash);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.user;
  await tables(env.DB);
  const row = await env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(hash, Math.floor(Date.now() / 1000))
    .first<UserRow>();
  entitlementCache.set(hash, { user: row ?? null, at: Date.now() });
  if (entitlementCache.size > 5000) entitlementCache.clear();
  return row ?? null;
}

async function startSession(env: BillingEnv, userId: string): Promise<string> {
  const token = newSessionToken();
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), userId, now + SESSION_DAYS * 86400, now)
    .run();
  return token;
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extraHeaders },
  });
}

async function stripePost(env: BillingEnv, path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(params).toString(),
  });
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    const err = data.error as { message?: string } | undefined;
    throw new Error(err?.message ?? `Stripe error ${res.status}`);
  }
  return data;
}
async function stripeGet(env: BillingEnv, path: string): Promise<Record<string, unknown>> {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
  });
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new Error(`Stripe error ${res.status}`);
  return data;
}

async function applySubscription(
  env: BillingEnv,
  userId: string | null,
  customerId: string | null,
  sub: { id?: string; status?: string; current_period_end?: number },
): Promise<void> {
  await tables(env.DB);
  const set = "stripe_customer_id = COALESCE(?, stripe_customer_id), stripe_subscription_id = ?, subscription_status = ?, current_period_end = ?";
  const vals = [customerId, sub.id ?? null, sub.status ?? null, sub.current_period_end ?? null];
  if (userId) {
    await env.DB.prepare(`UPDATE users SET ${set} WHERE id = ?`).bind(...vals, userId).run();
  } else if (customerId) {
    await env.DB.prepare(`UPDATE users SET ${set} WHERE stripe_customer_id = ?`).bind(...vals, customerId).run();
  }
  entitlementCache.clear();
}

function publicUser(user: UserRow | null, entitled: boolean = user ? isEntitled(user) : false): Record<string, unknown> | null {
  if (!user) return null;
  return {
    email: user.email,
    entitled,
    isOwner: Boolean(user.is_owner),
    subscriptionStatus: user.subscription_status,
    currentPeriodEnd: user.current_period_end,
  };
}

/** Handles /api/auth/*, /api/billing/*, /api/stripe/webhook. Null = not ours. */
export async function handleBilling(request: Request, env: BillingEnv, url: URL): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/auth/") && !path.startsWith("/api/billing/") && path !== "/api/stripe/webhook") {
    return null;
  }
  const origin = env.SITE_URL?.replace(/\/$/, "") || url.origin;

  if (path === "/api/stripe/webhook" && request.method === "POST") {
    const payload = await request.text();
    const ok = await verifyStripeSignature(payload, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET ?? "");
    if (!ok) return json({ error: "bad signature" }, 400);
    const event = JSON.parse(payload) as { type: string; data: { object: Record<string, unknown> } };
    const obj = event.data.object;
    const meta = (obj.metadata ?? {}) as Record<string, string>;
    if (event.type === "checkout.session.completed") {
      const userId = (obj.client_reference_id as string) || meta.user_id || null;
      const customerId = (obj.customer as string) || null;
      const subId = (obj.subscription as string) || null;
      if (subId && stripeConfigured(env)) {
        const sub = await stripeGet(env, `subscriptions/${subId}`);
        await applySubscription(env, userId, customerId, {
          id: subId,
          status: sub.status as string,
          current_period_end: sub.current_period_end as number,
        });
      } else if (userId && customerId) {
        await tables(env.DB);
        await env.DB.prepare("UPDATE users SET stripe_customer_id = ? WHERE id = ?").bind(customerId, userId).run();
      }
    } else if (
      event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      await applySubscription(env, meta.user_id ?? null, (obj.customer as string) ?? null, {
        id: obj.id as string,
        status: event.type.endsWith("deleted") ? "canceled" : (obj.status as string),
        current_period_end: obj.current_period_end as number,
      });
    }
    return json({ received: true });
  }

  if (path === "/api/auth/me" && request.method === "GET") {
    // Fast path: gate fully off + no cookie = no DB hit at all.
    if (!gateActive(env) && !cookieToken(request)) {
      return json({
        paywallEnabled: false,
        freeWithAccount: freeWithAccount(env),
        stripeConfigured: stripeConfigured(env),
        siteClosed: siteClosedFor(null),
        user: null,
        entitled: reportedEntitled(env, null),
      });
    }
    const user = await currentUser(env, request);
    return json({
      paywallEnabled: gateActive(env),
      freeWithAccount: freeWithAccount(env),
      stripeConfigured: stripeConfigured(env),
      siteClosed: siteClosedFor(user),
      user: publicUser(user, reportedEntitled(env, user)),
      entitled: reportedEntitled(env, user),
    });
  }

  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  if (path === "/api/auth/register" || path === "/api/auth/login") {
    const email = normalizeEmail(String(body.email ?? ""));
    const password = String(body.password ?? "");
    if (!validEmail(email)) return json({ error: "Enter a valid email." }, 400);
    if (password.length < 8) return json({ error: "Password must be at least 8 characters." }, 400);
    // Owner-only lock: reject BEFORE any user row is created or any
    // session is issued. The owner's and allowlisted accounts'
    // login/register are unchanged.
    if (lockedOut(env, email)) return json({ error: SITE_CLOSED_MESSAGE }, 403);
    await tables(env.DB);
    let user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<UserRow>();
    if (path === "/api/auth/register") {
      if (user) return json({ error: "Account already exists. Log in." }, 409);
      const id = crypto.randomUUID();
      const isOwner = env.OWNER_EMAIL && normalizeEmail(env.OWNER_EMAIL) === email ? 1 : 0;
      await env.DB.prepare(
        "INSERT INTO users (id, email, password_hash, is_owner, created_at) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(id, email, await hashPassword(password), isOwner, Math.floor(Date.now() / 1000))
        .run();
      user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();
    } else {
      if (!user || !(await verifyPassword(password, user.password_hash))) {
        return json({ error: "Wrong email or password." }, 401);
      }
      // Owner flag follows OWNER_EMAIL even if set after registration.
      if (env.OWNER_EMAIL && normalizeEmail(env.OWNER_EMAIL) === email && !user.is_owner) {
        await env.DB.prepare("UPDATE users SET is_owner = 1 WHERE id = ?").bind(user.id).run();
        user = { ...user, is_owner: 1 };
      }
    }
    if (!user) return json({ error: "Could not create account." }, 500);
    const token = await startSession(env, user.id);
    return json(
      { user: publicUser(user, entitledNow(env, user)), entitled: entitledNow(env, user) },
      200,
      { "Set-Cookie": sessionCookie(token, SESSION_DAYS * 86400) },
    );
  }

  if (path === "/api/auth/logout") {
    const token = cookieToken(request);
    if (token) {
      const hash = await sha256Hex(token);
      entitlementCache.delete(hash);
      await tables(env.DB);
      await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
    }
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
  }

  // Everything below needs a logged-in user.
  const user = await currentUser(env, request);
  if (!user) return json({ error: "Log in first." }, 401);
  // Owner-only lock: billing actions are owner/allowlist-only while it is on.
  if (lockedOut(env, user.email)) return json({ error: SITE_CLOSED_MESSAGE }, 403);

  if (path === "/api/billing/checkout") {
    if (!stripeConfigured(env)) return json({ error: "Payments are not set up yet." }, 503);
    // Free-with-account mode: every signed-in user already has access.
    if (isEntitled(user) || freeWithAccount(env)) return json({ error: "You already have access." }, 409);
    const code = typeof body.code === "string" ? body.code : undefined;
    const kind = trialKindForCode(env, code);
    if (code && !kind) return json({ error: "That code is not valid." }, 400);
    const session = await stripePost(
      env,
      "checkout/sessions",
      checkoutParams({
        userId: user.id,
        email: user.email,
        origin,
        freeTrial: kind === "free",
        customerId: user.stripe_customer_id,
      }),
    );
    return json({ url: session.url });
  }

  if (path === "/api/billing/confirm") {
    // After Checkout success, confirm directly with Stripe so access
    // does not wait on the webhook.
    if (!stripeConfigured(env)) return json({ error: "Payments are not set up yet." }, 503);
    const sessionId = String(body.session_id ?? "");
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return json({ error: "bad session" }, 400);
    const session = await stripeGet(env, `checkout/sessions/${sessionId}`);
    if (session.client_reference_id !== user.id) return json({ error: "session mismatch" }, 403);
    if (session.status === "complete" && session.subscription) {
      const sub = await stripeGet(env, `subscriptions/${session.subscription as string}`);
      await applySubscription(env, user.id, (session.customer as string) ?? null, {
        id: session.subscription as string,
        status: sub.status as string,
        current_period_end: sub.current_period_end as number,
      });
    }
    const fresh = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first<UserRow>();
    return json({ user: publicUser(fresh), entitled: isEntitled(fresh) });
  }

  if (path === "/api/billing/portal") {
    if (!stripeConfigured(env)) return json({ error: "Payments are not set up yet." }, 503);
    if (!user.stripe_customer_id) return json({ error: "No subscription yet." }, 409);
    const session = await stripePost(env, "billing_portal/sessions", {
      customer: user.stripe_customer_id,
      return_url: `${origin}/`,
    });
    return json({ url: session.url });
  }

  return json({ error: "not found" }, 404);
}
