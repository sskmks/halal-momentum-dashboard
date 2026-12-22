// Cloudflare Worker entrypoint: HTTP API + Cron Triggers.
// Replaces the Muse server-actions runtime. Every action in
// ./server.ts becomes a POST /api/<actionName> endpoint with the same
// request/response JSON shapes, so the React client is unchanged apart
// from its transport (see client/src/api.ts).
//
//   GET  /api/health            -> { ok: true, time }
//   GET  /api/ops-stats         -> ops jobs' user/Ask MTS numbers;
//                                  X-Ops-Key secret header required
//                                  (see handleOpsStats below)
//   POST /api/getDashboard      -> dashboard snapshot (see server.ts)
//   POST /api/liveTick          -> fresh Webull tick + dashboard
//   POST /api/refreshScan       -> { source: "manual" | "scheduled" }
//   POST /api/runHalalSweep     -> full MX/Musaffa/Zoya coverage pass
//   POST /api/getOptions        -> Webull Options Opportunities rankings
//   POST /api/refreshOptions    -> non-blocking options refresh
//   POST /api/getTickerNews     -> last-24h headlines for one ticker
// getDashboard/liveTick accept optional {session} (preMarket|1d|
// afterMarket); omitted = auto-pick by ET. Many-visitor sharing:
// server.ts single-flights upstream fetches per session/ticker
// and serves shared in-memory caches (per isolate) backed by the
// D1 snapshot + per-ticker cache tables, so visitors do not
// multiply Webull/Nasdaq/news/halal fetches.
//   POST /api/setBusinessOverride, /api/importHalalList,
//        /api/addHalalTicker, /api/removeHalalTicker,
//        /api/clearHalalList, /api/toggleStar, /api/getTickerDetail
//
// Auth: reads are public (the data is public market data). Mutations
// (stars, overrides, halal list) are protected ONLY if you set the
// API_TOKEN secret in Cloudflare (see README / .env.example). If it is
// set, mutations require header `x-api-token: <token>`; if it is not
// set, the API is open — fine for a personal deployment behind an
// unlisted URL, but set the token if you share the link.
//
// Cron: wrangler.toml fires every 5 minutes, Mon–Fri. The handler itself
// gates on the ET window (4:00 AM–8:00 PM ET, weekdays) via
// inRefreshWindow() in server.ts, so out-of-window ticks are cheap
// no-ops. Cloudflare cron is UTC — see README for the UTC conversion
// and why the in-code ET gate (not the cron expression) is the
// authority on the window.

import { Actions, ctxFor, getDb, getSigninPreview, setHalalMaxPerScan, setScanEnrichDeadlineMs, type Env } from "./server";
import { currentUser, entitledNow, freeWithAccount, handleBilling, lockAllowed, OWNER_ONLY_LOCK, paywallEnforced, SITE_CLOSED_MESSAGE } from "./billing";
import { answerQuestion, MAX_QUESTION_CHARS } from "./assistant";

const MUTATIONS = new Set([
  "setBusinessOverride",
  "importHalalList",
  "addHalalTicker",
  "removeHalalTicker",
  "clearHalalList",
  "toggleStar",
]);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-api-token, Authorization, X-Ops-Key",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

// Static-assets uploads can lose MIME metadata and arrive as
// application/octet-stream, which makes iPhone Safari download the
// page as a "data" file instead of opening it (Dec 18). The Worker
// runs first (run_worker_first in wrangler.toml) and stamps the
// correct Content-Type by extension on every asset response.
const ASSET_CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  wasm: "application/wasm",
  pdf: "application/pdf",
};

export function assetContentType(pathname: string): string | null {
  if (pathname === "/" || pathname.endsWith("/")) return ASSET_CONTENT_TYPES.html ?? null;
  const ext = /\.([A-Za-z0-9]+)$/.exec(pathname)?.[1]?.toLowerCase();
  if (!ext) return ASSET_CONTENT_TYPES.html ?? null; // SPA fallback serves index.html
  return ASSET_CONTENT_TYPES[ext] ?? null;
}

function applyEnv(env: Env): void {
  if (env.HALAL_MAX_PER_SCAN) {
    const n = Number(env.HALAL_MAX_PER_SCAN);
    if (Number.isFinite(n)) setHalalMaxPerScan(n);
  }
  if (env.SCAN_ENRICH_DEADLINE_MS) {
    const n = Number(env.SCAN_ENRICH_DEADLINE_MS);
    if (Number.isFinite(n)) setScanEnrichDeadlineMs(n);
  }
}

// Constant-time string comparison (via SHA-256 digests, so the
// loop length never depends on the secret itself).
async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= (va[i] ?? 0) ^ (vb[i] ?? 0);
  return diff === 0;
}

// Ops stats feed (Dec 22, 2026): the MTS ops jobs (the 5-minute
// Mission Control refresh and the 8-hour report) read the site's
// user list + Ask MTS numbers from here over plain HTTPS instead
// of pulling D1 through the Cloudflare connector — every connector
// pull popped an Allow/Deny approval card at the owner. Read-only.
// Gated SOLELY by the OPS_STATS_KEY secret, sent as the X-Ops-Key
// header: a missing or wrong key (or the secret not being set at
// all) is a flat 403 with no data. The route is wired BEFORE
// billing and before every owner-lock / paywall gate in fetch()
// because it is owner infrastructure, not a user route — the
// owner-only lock never applies to it, and the key check is the
// only gate. Returns exactly the three SELECTs the jobs used to
// run against D1 directly.
async function handleOpsStats(request: Request, env: Env): Promise<Response> {
  const expected = env.OPS_STATS_KEY;
  const provided = request.headers.get("X-Ops-Key");
  if (!expected || !provided || !(await timingSafeEqual(provided, expected))) {
    return json({ error: "forbidden" }, 403);
  }
  try {
    const users = await env.DB.prepare(
      "SELECT email, created_at FROM users ORDER BY created_at ASC",
    ).all<{ email: string; created_at: number }>();
    const counts = await env.DB.prepare(
      "SELECT status, COUNT(*) AS n FROM assistant_questions GROUP BY status",
    ).all<{ status: string; n: number }>();
    const latest = await env.DB.prepare(
      "SELECT question, status, created_at FROM assistant_questions ORDER BY created_at DESC LIMIT 10",
    ).all<{ question: string; status: string; created_at: number }>();
    return json({
      users: users.results,
      questionCounts: counts.results,
      latestQuestions: latest.results,
    });
  } catch (e) {
    console.error("[api] ops-stats failed", e);
    return json({ error: e instanceof Error ? e.message : "ops stats failed" }, 500);
  }
}

async function runAction(
  env: Env,
  name: keyof typeof Actions,
  body: unknown,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const action = Actions[name];
  if (!action) return json({ error: `unknown action: ${name}` }, 404);
  const parsed = action.request.safeParse(body ?? {});
  if (!parsed.success) {
    return json({ error: "invalid request", details: parsed.error.flatten() }, 400);
  }
  try {
    const ctx = ctxFor(getDb(env), waitUntil);
    const out = await (action.handler as (ctx: unknown, args: unknown) => Promise<unknown>)(ctx, parsed.data);
    const checked = action.response.safeParse(out);
    if (!checked.success) {
      console.error(`[api] ${name}: response failed validation`, checked.error.flatten());
      return json({ error: "server returned an unexpected response" }, 500);
    }
    return json(checked.data);
  } catch (e) {
    console.error(`[api] ${name} failed`, e);
    return json({ error: e instanceof Error ? e.message : "action failed" }, 500);
  }
}

export default {
  // ExecutionContext (3rd arg) gives waitUntil: a manual Refresh
  // hands its slow full scan to it and answers in ~1s instead of
  // blocking the response (Dec 4). Cron keeps the awaited path.
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    applyEnv(env);
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ ok: true, time: new Date().toISOString() });
    }
    // Ops stats feed: BEFORE billing and every lock/paywall gate —
    // see handleOpsStats above. Key check is the only gate.
    if (url.pathname === "/api/ops-stats" && request.method === "GET") {
      return handleOpsStats(request, env);
    }
    const billing = await handleBilling(request, env, url);
    if (billing) return billing;
    // "Ask MTS" helper chat: deliberately BEFORE the paywall gate —
    // Shahid wants it available to visitors AND subscribers. It
    // answers MTS basics from a fixed info sheet, stock questions
    // from the site's own live scan, and general questions
    // (assistant.ts), and logs every exchange to D1. Not part of
    // the Actions map, so the paywall/token rules for data actions
    // never apply to it.
    if (url.pathname === "/api/askMts" && request.method === "POST") {
      // Owner-only lock (Dec 21): while it is on, Ask MTS is
      // owner-only too — its live-data answers read the same scan
      // the lock protects. The owner and allowlisted accounts pass
      // exactly as before.
      if (OWNER_ONLY_LOCK) {
        const askUser = await currentUser(env, request);
        if (!lockAllowed(env, askUser?.email)) {
          return json({ error: SITE_CLOSED_MESSAGE }, 403);
        }
      }
      let body: { question?: unknown; history?: unknown } = {};
      try {
        body = (await request.json()) as typeof body;
      } catch {
        body = {};
      }
      const question = typeof body.question === "string" ? body.question.trim() : "";
      if (!question) return json({ error: "question is required" }, 400);
      if (question.length > MAX_QUESTION_CHARS) {
        return json({ error: `question is too long (max ${MAX_QUESTION_CHARS} characters)` }, 400);
      }
      const history = Array.isArray(body.history)
        ? (body.history as { role: string; content: string }[])
        : [];
      const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const reply = await answerQuestion(env, question, history, ip);
      return json(reply);
    }
    // Sign-in screen preview: also BEFORE the paywall gate, on
    // purpose — a signed-out visitor sees the top 5 rows of the
    // halal view from the stored snapshot (getSigninPreview trims
    // to 5 minimal rows server-side; the full list stays behind
    // sign-in). On any failure it answers with zero rows so the
    // client simply hides the preview and the form still works.
    if (url.pathname === "/api/preview" && request.method === "POST") {
      // Owner-only lock (Dec 21): the preview is dashboard data —
      // while locked, non-allowed users get the empty shape (the
      // client simply hides the preview; the sign-in form still
      // works). The owner and allowlisted accounts get the preview.
      if (OWNER_ONLY_LOCK) {
        const previewUser = await currentUser(env, request);
        if (!lockAllowed(env, previewUser?.email)) {
          return json({ rows: [], marketOpen: false, live: false, asOf: null });
        }
      }
      try {
        return json(await getSigninPreview(getDb(env)));
      } catch (e) {
        console.error("[api] preview failed", e);
        return json({ rows: [], marketOpen: false, live: false, asOf: null });
      }
    }
    const m = /^\/api\/([A-Za-z]+)$/.exec(url.pathname);
    if (m && request.method === "POST") {
      const name = m[1] as keyof typeof Actions;
      // Owner-only lock (Dec 21): while it is on, EVERY data action
      // is owner/allowlist-only, regardless of the paywall mode
      // below — a signed-in non-allowed user (or a signed-out
      // caller) gets the 403 closed message and no data. The owner
      // and allowlisted accounts pass exactly as today. Set
      // OWNER_ONLY_LOCK=false in billing.ts to reopen.
      if (OWNER_ONLY_LOCK) {
        const lockUser = await currentUser(env, request);
        if (!lockAllowed(env, lockUser?.email)) {
          return json({ error: SITE_CLOSED_MESSAGE }, 403);
        }
      }
      // Subscription paywall: when enforced, every data action needs
      // an entitled account (owner free forever). Entitlement is
      // cached per isolate for 60s, so the 1s tick stays fast.
      // Free-with-account mode (FREE_WITH_ACCOUNT=1): an account is
      // still required, but any signed-in user is entitled.
      if (paywallEnforced(env) || freeWithAccount(env)) {
        const user = await currentUser(env, request);
        if (!entitledNow(env, user)) {
          return json({ error: freeWithAccount(env) ? "login_required" : "subscription_required" }, 402);
        }
      }
      if (MUTATIONS.has(name) && env.API_TOKEN) {
        const token = request.headers.get("x-api-token") ?? request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
        if (token !== env.API_TOKEN) return json({ error: "unauthorized" }, 401);
      }
      let body: unknown = {};
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      return runAction(env, name, body, (p) => ctx.waitUntil(p));
    }
    if (env.ASSETS) {
      // /index.html canonicalizes to / in the assets layer (307);
      // serve the shell directly so it is 200 text/html.
      const assetRequest =
        url.pathname === "/index.html"
          ? new Request(new URL("/", url), request)
          : request;
      const res = await env.ASSETS.fetch(assetRequest);
      // Hashed assets cache forever; index.html always revalidates so
      // a phone never holds a stale shell pointing at dead assets
      // (blank page). API responses never pass through here.
      const headers = new Headers(res.headers);
      const contentType = assetContentType(url.pathname);
      if (contentType) headers.set("Content-Type", contentType);
      if (url.pathname.startsWith("/assets/")) {
        headers.set("Cache-Control", "public, max-age=31536000, immutable");
      } else {
        headers.set("Cache-Control", "no-cache");
      }
      return new Response(res.body, { status: res.status, headers });
    }
    return json({ error: "not found" }, 404);
  },

  // Cloudflare Cron Trigger (wrangler.toml: every 5 minutes, Mon–Fri).
  // Same job the Muse `halal-dashboard-intraday` / `premarket` crons
  // did: a full scan, gated on the ET window inside refreshScan.
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    applyEnv(env);
    try {
      const ctx = ctxFor(getDb(env));
      const refreshScan = Actions.refreshScan;
      if (!refreshScan) return;
      await (refreshScan.handler as (ctx: unknown, args: unknown) => Promise<unknown>)(ctx, {
        source: "scheduled",
      });
    } catch (e) {
      console.error("[cron] refreshScan failed", e);
    }
  },
};
