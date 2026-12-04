// Cloudflare Worker entrypoint: HTTP API + Cron Triggers.
// Replaces the Muse server-actions runtime. Every action in
// ./server.ts becomes a POST /api/<actionName> endpoint with the same
// request/response JSON shapes, so the React client is unchanged apart
// from its transport (see client/src/api.ts).
//
//   GET  /api/health            -> { ok: true, time }
//   POST /api/getDashboard      -> dashboard snapshot (see server.ts)
//   POST /api/liveTick          -> fresh Webull tick + dashboard
//   POST /api/refreshScan       -> { source: "manual" | "scheduled" }
//   POST /api/runHalalSweep     -> full MX/Musaffa/Zoya coverage pass
//   POST /api/setBusinessOverride, /api/importHalalList,
//        /api/addHalalTicker, /api/removeHalalTicker,
//        /api/clearHalalList, /api/toggleStar, /api/getTickerDetail
//   Webull OpenAPI trading (worker/src/webull.ts):
//   GET  /api/webull/status, POST /api/webull/account,
//   /api/webull/positions, /api/webull/order/preview,
//   /api/webull/order/place (confirm only). Protected by API_TOKEN
//   when that secret is set — see runWebull below.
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

import { Actions, ctxFor, getDb, setHalalMaxPerScan, type Env } from "./server";
import {
  OrderInput,
  WebullError,
  webullAccountSummary,
  webullPlaceOrder,
  webullPositions,
  webullPreviewOrder,
  webullResolveAccountId,
  webullStatus,
} from "./webull";

const MUTATIONS = new Set([
  "setBusinessOverride",
  "importHalalList",
  "addHalalTicker",
  "removeHalalTicker",
  "clearHalalList",
  "toggleStar",
]);

// ---- Webull OpenAPI trading (worker/src/webull.ts) ----
// GET  /api/webull/status        -> configured / environment / token state (booleans only)
// POST /api/webull/account       -> accounts (masked ids) + balance of the selected account
// POST /api/webull/positions     -> current positions of the selected account
// POST /api/webull/order/preview -> estimate an order (never places one)
// POST /api/webull/order/place   -> place an order, ONLY with { confirm: true }
// The App Key / App Secret live ONLY as Worker secrets (Env). They are
// never returned, logged, or sent to the client. When the dashboard's
// API_TOKEN secret is set, every /api/webull/* route requires the
// x-api-token header too — otherwise anyone with the dashboard URL
// could place orders on the connected account. If API_TOKEN is not
// set, the URL must stay private (see README).
async function runWebull(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const m = /^\/api\/webull\/(status|account|positions|order\/preview|order\/place)$/.exec(url.pathname);
  if (!m) return json({ error: "not found" }, 404);
  const route = m[1];
  if (env.API_TOKEN) {
    const token = request.headers.get("x-api-token") ?? request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
    if (token !== env.API_TOKEN) return json({ error: "unauthorized" }, 401);
  }
  let body: unknown = {};
  if (request.method === "POST") {
    try {
      body = await request.json();
    } catch {
      body = {};
    }
  }
  try {
    switch (route) {
      case "status": {
        if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
        return json(await webullStatus(env));
      }
      case "account": {
        const s = await webullAccountSummary(env);
        return json({ ok: true, ...s });
      }
      case "positions": {
        const acct = await webullResolveAccountId(env);
        return json({ ok: true, positions: await webullPositions(env, acct.accountId) });
      }
      case "order/preview": {
        const parsed = OrderInput.safeParse((body as Record<string, unknown>) ?? {});
        if (!parsed.success) return json({ error: "invalid order", details: parsed.error.flatten() }, 400);
        const out = await webullPreviewOrder(env, parsed.data);
        return json({ ok: true, ...out });
      }
      case "order/place": {
        const parsed = OrderInput.safeParse((body as Record<string, unknown>) ?? {});
        if (!parsed.success) return json({ error: "invalid order", details: parsed.error.flatten() }, 400);
        if (parsed.data.confirm !== true) {
          return json({ error: "Place requires an explicit confirm flag from the trade panel." }, 400);
        }
        const out = await webullPlaceOrder(env, parsed.data);
        return json({ ok: true, ...out });
      }
      default:
        return json({ error: "not found" }, 404);
    }
  } catch (e) {
    if (e instanceof WebullError) {
      console.error(`[webull] ${route} failed: ${e.code}`);
      return json({ ok: false, error: e.message, code: e.code, needsVerification: e.needsVerification }, e.status);
    }
    console.error(`[webull] ${route} failed`, e);
    return json({ ok: false, error: "Webull request failed." }, 500);
  }
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-api-token, Authorization",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

function applyEnv(env: Env): void {
  if (env.HALAL_MAX_PER_SCAN) {
    const n = Number(env.HALAL_MAX_PER_SCAN);
    if (Number.isFinite(n)) setHalalMaxPerScan(n);
  }
}

async function runAction(env: Env, name: keyof typeof Actions, body: unknown): Promise<Response> {
  const action = Actions[name];
  if (!action) return json({ error: `unknown action: ${name}` }, 404);
  const parsed = action.request.safeParse(body ?? {});
  if (!parsed.success) {
    return json({ error: "invalid request", details: parsed.error.flatten() }, 400);
  }
  try {
    const ctx = ctxFor(getDb(env));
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
  async fetch(request: Request, env: Env): Promise<Response> {
    applyEnv(env);
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ ok: true, time: new Date().toISOString() });
    }
    if (url.pathname.startsWith("/api/webull/")) {
      return runWebull(env, request);
    }
    const m = /^\/api\/([A-Za-z]+)$/.exec(url.pathname);
    if (m && request.method === "POST") {
      const name = m[1] as keyof typeof Actions;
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
      return runAction(env, name, body);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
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
