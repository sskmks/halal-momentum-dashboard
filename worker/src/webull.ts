// Webull OpenAPI trading client (server-side only — runs in the Worker).
//
// Docs used (all developer.webull.com, read Dec 4 2026):
// - Signature:    https://developer.webull.com/apis/docs/authentication/signature/
// - Token:        https://developer.webull.com/apis/docs/authentication/token/
// - Accounts:     https://developer.webull.com/apis/docs/trade-api/account/
// - Stock orders: https://developer.webull.com/apis/docs/trade-api/stock/
// - Place order:  https://developer.webull.com/apis/docs/reference/common-order-place/
// - Preview:      https://developer.webull.com/apis/docs/reference/common-order-preview/
// - Check token:  https://developer.webull.com/apis/docs/reference/check-token/
// - Auth overview:https://developer.webull.com/apis/docs/authentication/overview/
//
// Auth model (official docs):
// - Every request is signed HMAC-SHA256 (new integrations; HMAC-SHA1 is
//   still accepted for old ones). Headers: x-app-key, x-timestamp (UTC
//   ISO-8601, second precision), x-signature, x-signature-algorithm,
//   x-signature-version ("1.0"), x-signature-nonce (fresh UUID per
//   request), x-version ("v3", required but NOT signed). The App Secret
//   is NEVER sent as a header — it only signs the request.
// - Signature string: str1 = sorted query params + signing headers
//   (x-app-key, x-signature-algorithm, x-signature-version,
//   x-signature-nonce, x-timestamp, host) joined k=v with "&";
//   str2 = UPPERCASE hex SHA256 of the compact JSON body (only when a
//   body exists); str3 = path + "&" + str1 (+ "&" + str2);
//   encoded = percent-encode str3 (only A-Za-z0-9-._~ left unescaped);
//   signature = base64(HMAC-SHA256(appSecret + "&", encoded)).
//   Verified against the docs' worked example: the inputs on the
//   Signature page must produce WmKFpDtQMSUhCYjmgA66EX5dQo+pS4qOwu3Kl0tb6KU=
//   (see tests/webull.test.ts).
// - Token (2FA): only needed when 2FA is enabled on the application.
//   POST /auth/tokens/create returns a token with status PENDING; the
//   user verifies it in the Webull App (Menu -> Messages -> OpenAPI
//   Notifications -> Check Now -> Authorize) within 5 minutes, after
//   which POST /auth/tokens/check reports NORMAL. Sandbox tokens are
//   valid by default (no verification needed). A token is valid for
//   15 days without API calls. The token is kept ONLY in Worker memory
//   (never in D1, never logged); WEBULL_ACCESS_TOKEN may also be set
//   as a Worker secret to pre-provision one.
// - Hosts: sandbox (paper) https://api.sandbox.webull.com,
//   production https://api.webull.com. Default is sandbox/paper so
//   nothing real can be traded until WEBULL_ENV=production is set.
// - Orders: POST /trading/orders/place and /trading/orders/preview,
//   body { account_id, new_orders: [{ client_order_id (<=32 chars,
//   unique), combo_type: "NORMAL", symbol, instrument_type: "EQUITY",
//   market: "US", order_type: "MARKET"|"LIMIT", limit_price (LIMIT
//   only, string "180.00"), quantity (string "10"), side: "BUY"|"SELL",
//   time_in_force: "DAY"|"GTC", support_trading_session: "ALL"
//   (extended hours — this user trades pre-market movers),
//   entrust_type: "QTY" }] }.
// - Accounts: GET /trading/accounts/list; balance
//   GET /trading/assets/balances/get?account_id=...; positions
//   GET /trading/assets/positions/list?account_id=...
//
// SAFETY: nothing here ever places an order on its own. Place requires
// an explicit confirm flag from the UI (two taps: Preview, then Confirm).
// No credential (key, secret, token, account id) is ever returned to
// the client, logged, or stored in D1 — status responses carry booleans
// and masked ids only.

import { z } from "zod";
import type { Env } from "./server";

export type WebullEnv = "sandbox" | "production";

export function webullEnv(env: Env): WebullEnv {
  return env.WEBULL_ENV?.trim().toLowerCase() === "production" ? "production" : "sandbox";
}

export function webullHost(env: Env): string {
  return webullEnv(env) === "production" ? "api.webull.com" : "api.sandbox.webull.com";
}

export function webullConfigured(env: Env): boolean {
  return Boolean(env.WEBULL_APP_KEY?.trim() && env.WEBULL_APP_SECRET?.trim());
}

// ---------- errors ----------

/** An error safe to show to the user: no credential ever appears in it. */
export class WebullError extends Error {
  code: string;
  status: number;
  needsVerification: boolean;
  constructor(code: string, message: string, status = 500, needsVerification = false) {
    super(message);
    this.code = code;
    this.status = status;
    this.needsVerification = needsVerification;
  }
}

// ---------- signing ----------

const te = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Percent-encode exactly like Python urllib.parse.quote(s, safe=""):
 * only A-Za-z0-9-._~ are left unescaped. encodeURIComponent alone
 * leaves !'()* unescaped, which would break the signature. */
export function strictPercentEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export interface SignInputs {
  path: string;
  query: Record<string, string>;
  bodyString: string | null;
  appKey: string;
  appSecret: string;
  host: string;
  timestamp: string;
  nonce: string;
}

/** Build the canonical string and HMAC-SHA256 signature for one request.
 * Exported so tests can check it against the docs' worked example. */
export async function webullSign(i: SignInputs): Promise<{ signature: string; encoded: string }> {
  const signing: Record<string, string> = {
    ...i.query,
    host: i.host,
    "x-app-key": i.appKey,
    "x-signature-algorithm": "HMAC-SHA256",
    "x-signature-nonce": i.nonce,
    "x-signature-version": "1.0",
    "x-timestamp": i.timestamp,
  };
  const str1 = Object.keys(signing)
    .sort()
    .map((k) => `${k}=${signing[k]}`)
    .join("&");
  let str3 = `${i.path}&${str1}`;
  if (i.bodyString) {
    const digest = await crypto.subtle.digest("SHA-256", te.encode(i.bodyString));
    str3 += `&${toHex(new Uint8Array(digest)).toUpperCase()}`;
  }
  const encoded = strictPercentEncode(str3);
  const key = await crypto.subtle.importKey(
    "raw",
    te.encode(`${i.appSecret}&`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, te.encode(encoded));
  return { signature: toBase64(new Uint8Array(sig)), encoded };
}

export function webullTimestamp(date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function webullNonce(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

// ---------- token (in-memory only, never persisted or logged) ----------

interface CachedToken {
  token: string;
  status: "NORMAL" | "PENDING";
  expiresAtMs: number;
}

let cachedToken: CachedToken | null = null;

/** Test-only: drop the in-memory token cache between test cases.
 * Production code never calls this. */
export function __resetWebullTokenForTests(): void {
  cachedToken = null;
}

function tokenFromEnv(env: Env): string | null {
  const t = env.WEBULL_ACCESS_TOKEN?.trim();
  return t ? t : null;
}

// ---------- low-level signed call ----------

export interface WebullCallResult {
  status: number;
  json: unknown;
}

function webullErrorMessage(json: unknown, fallback: string): string {
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    const msg = o.msg ?? o.message ?? o.error;
    if (typeof msg === "string" && msg.trim()) return msg.trim().slice(0, 300);
    const code = o.code;
    if (typeof code === "string" && code.trim()) return `Webull error ${code}`.slice(0, 300);
  }
  return fallback;
}

/** One signed Webull OpenAPI call. `body` is serialised once as compact
 * JSON and that exact string is both hashed for the signature and sent.
 * `token` is included as x-access-token when present. Throws WebullError
 * (message from Webull, never containing a credential). */
export async function webullCall(
  env: Env,
  method: "GET" | "POST",
  path: string,
  opts: { query?: Record<string, string>; body?: unknown; token?: string | null } = {},
): Promise<WebullCallResult> {
  const appKey = env.WEBULL_APP_KEY?.trim() ?? "";
  const appSecret = env.WEBULL_APP_SECRET?.trim() ?? "";
  if (!appKey || !appSecret) {
    throw new WebullError("not_configured", "Webull API keys are not set on the Worker.", 503);
  }
  const host = webullHost(env);
  const bodyString = opts.body !== undefined ? JSON.stringify(opts.body) : null;
  const timestamp = webullTimestamp();
  const nonce = webullNonce();
  const { signature } = await webullSign({
    path,
    query: opts.query ?? {},
    bodyString,
    appKey,
    appSecret,
    host,
    timestamp,
    nonce,
  });
  const headers: Record<string, string> = {
    "x-app-key": appKey,
    "x-timestamp": timestamp,
    "x-signature": signature,
    "x-signature-algorithm": "HMAC-SHA256",
    "x-signature-version": "1.0",
    "x-signature-nonce": nonce,
    "x-version": "v3",
  };
  if (opts.token) headers["x-access-token"] = opts.token;
  if (bodyString !== null) headers["Content-Type"] = "application/json";
  const qs = opts.query && Object.keys(opts.query).length > 0
    ? `?${Object.entries(opts.query).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`
    : "";
  let res: Response;
  try {
    res = await fetch(`https://${host}${path}${qs}`, {
      method,
      headers,
      body: bodyString,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new WebullError("network", `Could not reach Webull (${e instanceof Error ? e.message : "network error"}).`, 502);
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new WebullError("webull", webullErrorMessage(json, `Webull returned ${res.status}.`), res.status);
  }
  return { status: res.status, json };
}

// ---------- token lifecycle ----------

interface TokenInfo {
  token: string;
  status: "NORMAL" | "PENDING" | "INVALID" | "EXPIRED";
  expiresAtMs: number;
}

function parseTokenInfo(json: unknown): TokenInfo | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  const token = typeof o.token === "string" ? o.token : null;
  const status = typeof o.status === "string" ? o.status.toUpperCase() : "";
  if (!token) return null;
  const expiresAt = typeof o.expires_at === "number" ? o.expires_at : Date.now() + 15 * 24 * 60 * 60_000;
  if (status !== "NORMAL" && status !== "PENDING" && status !== "INVALID" && status !== "EXPIRED") return null;
  return { token, status: status as TokenInfo["status"], expiresAtMs: expiresAt };
}

async function checkToken(env: Env, token: string): Promise<TokenInfo | null> {
  try {
    const r = await webullCall(env, "POST", "/auth/tokens/check", { body: { token } });
    return parseTokenInfo(r.json);
  } catch {
    return null;
  }
}

async function createToken(env: Env): Promise<TokenInfo | null> {
  try {
    const r = await webullCall(env, "POST", "/auth/tokens/create", { body: {} });
    return parseTokenInfo(r.json);
  } catch {
    return null;
  }
}

/**
 * Resolve a usable access token, or report that one needs verifying.
 * Returns { token, needsVerification }. Rules (per the Token doc):
 * - 2FA off: no token is required; calls work signed-only, so a failed
 *   token create is NOT an error — we proceed without a token and let
 *   Webull say so if one is actually required.
 * - 2FA on, production: a PENDING token must be verified in the Webull
 *   App (Menu -> Messages -> OpenAPI Notifications) within 5 minutes.
 * - Sandbox: tokens are valid by default, no verification needed.
 */
export async function ensureWebullToken(env: Env): Promise<{ token: string | null; needsVerification: boolean }> {
  const envToken = tokenFromEnv(env);
  if (envToken) {
    const info = await checkToken(env, envToken);
    if (info?.status === "NORMAL") return { token: envToken, needsVerification: false };
    if (info?.status === "PENDING") {
      cachedToken = { token: envToken, status: "PENDING", expiresAtMs: info.expiresAtMs };
      return { token: null, needsVerification: true };
    }
    // INVALID / EXPIRED / check failed: fall through and create a fresh one.
  }
  if (cachedToken && cachedToken.expiresAtMs > Date.now() + 60_000) {
    if (cachedToken.status === "NORMAL") return { token: cachedToken.token, needsVerification: false };
    const info = await checkToken(env, cachedToken.token);
    if (info?.status === "NORMAL") {
      cachedToken = { token: cachedToken.token, status: "NORMAL", expiresAtMs: info.expiresAtMs };
      return { token: cachedToken.token, needsVerification: false };
    }
    if (info?.status === "PENDING") return { token: null, needsVerification: true };
    cachedToken = null;
  }
  const created = await createToken(env);
  if (!created) {
    // No token could be created (e.g. 2FA is off for this application):
    // proceed signed-only. If Webull actually requires a token, the
    // call itself fails with Webull's exact error.
    return { token: null, needsVerification: false };
  }
  if (created.status === "NORMAL") {
    cachedToken = { token: created.token, status: "NORMAL", expiresAtMs: created.expiresAtMs };
    return { token: created.token, needsVerification: false };
  }
  cachedToken = { token: created.token, status: "PENDING", expiresAtMs: created.expiresAtMs };
  if (webullEnv(env) === "sandbox") {
    // Sandbox tokens are valid by default (Token doc) — use it.
    return { token: created.token, needsVerification: false };
  }
  return { token: null, needsVerification: true };
}

/** Call Webull with a token when one is available; surface the
 * needs-verification state instead of failing silently. Retries once
 * after dropping a stale cached token. */
async function webullAuthedCall(
  env: Env,
  method: "GET" | "POST",
  path: string,
  opts: { query?: Record<string, string>; body?: unknown } = {},
): Promise<WebullCallResult> {
  const ensured = await ensureWebullToken(env);
  if (ensured.needsVerification) {
    throw new WebullError(
      "needs_verification",
      "A Webull token is waiting for verification. Open the Webull App -> Menu -> Messages -> OpenAPI Notifications, tap the latest message, then Check Now -> Authorize (within 5 minutes), then try again.",
      403,
      true,
    );
  }
  try {
    return await webullCall(env, method, path, { ...opts, token: ensured.token });
  } catch (e) {
    if (e instanceof WebullError && e.status === 401 && cachedToken) {
      cachedToken = null;
      const retry = await ensureWebullToken(env);
      if (retry.needsVerification) {
        throw new WebullError("needs_verification", e.message, 403, true);
      }
      return await webullCall(env, method, path, { ...opts, token: retry.token });
    }
    throw e;
  }
}

// ---------- accounts ----------

export interface WebullAccountSummary {
  accountIdMasked: string;
  accountType: string;
}

function maskAccountId(id: string): string {
  return id.length > 4 ? `…${id.slice(-4)}` : "…";
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

export async function webullListAccounts(env: Env): Promise<{ accountId: string; accountType: string }[]> {
  const r = await webullAuthedCall(env, "GET", "/trading/accounts/list");
  const arr = Array.isArray(r.json) ? r.json : [];
  return arr
    .map((a) => {
      const o = asRecord(a);
      const id = o ? str(o.account_id) : null;
      if (!id) return null;
      return { accountId: id, accountType: str(o?.account_type) ?? "UNKNOWN" };
    })
    .filter((a): a is { accountId: string; accountType: string } => a !== null);
}

export async function webullResolveAccountId(env: Env): Promise<{ accountId: string; accountType: string }> {
  const preferred = env.WEBULL_ACCOUNT_ID?.trim();
  const accounts = await webullListAccounts(env);
  if (accounts.length === 0) {
    throw new WebullError("no_account", "Webull returned no accounts for these API keys.", 502);
  }
  if (preferred) {
    const hit = accounts.find((a) => a.accountId === preferred);
    if (hit) return hit;
    throw new WebullError("no_account", "WEBULL_ACCOUNT_ID does not match any account Webull returned.", 400);
  }
  // Prefer a securities (stock) account when several are listed.
  const stock = accounts.find((a) => /SECURIT|STOCK|CASH|MARGIN/i.test(a.accountType));
  const picked = stock ?? accounts[0];
  if (!picked) throw new WebullError("no_account", "Webull returned no accounts.", 502);
  return picked;
}

export interface WebullBalance {
  netLiquidation: number | null;
  buyingPower: number | null;
  cash: number | null;
  marketValue: number | null;
}

export async function webullAccountBalance(env: Env, accountId: string): Promise<WebullBalance | null> {
  try {
    const r = await webullAuthedCall(env, "GET", "/trading/assets/balances/get", { query: { account_id: accountId } });
    const o = asRecord(r.json);
    if (!o) return null;
    return {
      netLiquidation: num(o.net_liquidation ?? o.netLiquidation),
      buyingPower: num(o.buying_power ?? o.buyingPower),
      cash: num(o.cash ?? o.cash_balance ?? o.cashBalance),
      marketValue: num(o.market_value ?? o.marketValue),
    };
  } catch {
    return null;
  }
}

export interface WebullPosition {
  symbol: string;
  quantity: number | null;
  marketValue: number | null;
  cost: number | null;
  unrealizedPnl: number | null;
}

export async function webullPositions(env: Env, accountId: string): Promise<WebullPosition[]> {
  const r = await webullAuthedCall(env, "GET", "/trading/assets/positions/list", { query: { account_id: accountId } });
  const arr = Array.isArray(r.json) ? r.json : [];
  return arr
    .map((p) => {
      const o = asRecord(p);
      if (!o) return null;
      const symbol = str(o.symbol);
      if (!symbol) return null;
      return {
        symbol: symbol.toUpperCase(),
        quantity: num(o.quantity ?? o.qty),
        marketValue: num(o.market_value ?? o.marketValue),
        cost: num(o.cost ?? o.cost_price ?? o.costPrice),
        unrealizedPnl: num(o.unrealized_pnl ?? o.unrealizedPnl ?? o.profit),
      };
    })
    .filter((p): p is WebullPosition => p !== null);
}

// ---------- orders ----------

export const OrderInput = z
  .object({
    symbol: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9.]{1,6}$/, "Symbol must be 1-6 letters/digits."),
    side: z.enum(["BUY", "SELL"]),
    orderType: z.enum(["MARKET", "LIMIT"]),
    limitPrice: z.number().positive().max(1_000_000).optional(),
    quantity: z.number().positive().max(100_000),
    timeInForce: z.enum(["DAY", "GTC"]),
    /** Current dashboard price — estimation only, never sent to Webull. */
    price: z.number().positive().optional(),
    /** The UI sets this only on the second, explicit Confirm tap. */
    confirm: z.boolean().optional(),
  })
  .refine((d) => d.orderType !== "LIMIT" || d.limitPrice != null, {
    message: "Limit price is required for a Limit order.",
  });

export type OrderInputType = z.infer<typeof OrderInput>;

export function webullClientOrderId(): string {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
  return `hl${Date.now().toString(36)}${rand}`.slice(0, 32);
}

/** Build the exact POST /trading/orders/place (and /preview) body.
 * Key order is fixed: the JSON string built here is hashed for the
 * signature, so it must not be re-serialised differently later. */
export function buildOrderBody(accountId: string, input: OrderInputType, clientOrderId: string): Record<string, unknown> {
  const order: Record<string, unknown> = {
    client_order_id: clientOrderId,
    combo_type: "NORMAL",
    symbol: input.symbol,
    instrument_type: "EQUITY",
    market: "US",
    order_type: input.orderType,
  };
  if (input.orderType === "LIMIT") {
    order.limit_price = input.limitPrice!.toFixed(2);
  }
  order.quantity = String(input.quantity);
  order.side = input.side;
  order.time_in_force = input.timeInForce;
  // Extended hours: this user trades pre-market movers, so orders
  // must be able to run outside 9:30 AM–4:00 PM ET.
  order.support_trading_session = "ALL";
  order.entrust_type = "QTY";
  return { account_id: accountId, new_orders: [order] };
}

export function estimateOrderCost(input: OrderInputType): number | null {
  const p = input.orderType === "LIMIT" ? input.limitPrice : input.price;
  if (p == null) return null;
  return p * input.quantity;
}

function orderIdFrom(json: unknown): string | null {
  const o = asRecord(json);
  if (!o) return null;
  const arr = Array.isArray(o.new_orders) ? o.new_orders : Array.isArray(o.orders) ? o.orders : null;
  const first = arr && arr.length > 0 ? asRecord(arr[0]) : null;
  for (const cand of [first?.order_id, first?.client_order_id, o.order_id, o.client_order_id, o.id]) {
    if (typeof cand === "string" && cand) return cand;
  }
  return null;
}

export async function webullPreviewOrder(
  env: Env,
  input: OrderInputType,
): Promise<{ preview: unknown; estimatedCost: number | null; clientOrderId: string }> {
  const parsed = OrderInput.parse(input);
  const acct = await webullResolveAccountId(env);
  const clientOrderId = webullClientOrderId();
  const body = buildOrderBody(acct.accountId, parsed, clientOrderId);
  const r = await webullAuthedCall(env, "POST", "/trading/orders/preview", { body });
  return { preview: r.json, estimatedCost: estimateOrderCost(parsed), clientOrderId };
}

export async function webullPlaceOrder(
  env: Env,
  input: OrderInputType,
): Promise<{ orderId: string | null; clientOrderId: string; raw: unknown }> {
  const parsed = OrderInput.parse(input);
  if (parsed.confirm !== true) {
    throw new WebullError("confirm_required", "Place requires an explicit confirm flag from the trade panel.", 400);
  }
  const acct = await webullResolveAccountId(env);
  const clientOrderId = webullClientOrderId();
  const body = buildOrderBody(acct.accountId, parsed, clientOrderId);
  const r = await webullAuthedCall(env, "POST", "/trading/orders/place", { body });
  return { orderId: orderIdFrom(r.json), clientOrderId, raw: r.json };
}

// ---------- status (booleans only — no credential values, ever) ----------

export type WebullTokenState = "none" | "configured" | "valid" | "needs_verification" | "expired";

export interface WebullStatus {
  configured: boolean;
  environment: WebullEnv;
  /** True when the dashboard's API_TOKEN secret is set, so the
   * /api/webull/* endpoints require the x-api-token header. */
  protected: boolean;
  token: WebullTokenState;
  needsVerification: boolean;
  accountConfigured: boolean;
  message: string;
}

export async function webullStatus(env: Env): Promise<WebullStatus> {
  const configured = webullConfigured(env);
  const environment = webullEnv(env);
  const base: Omit<WebullStatus, "token" | "needsVerification" | "message"> = {
    configured,
    environment,
    protected: Boolean(env.API_TOKEN?.trim()),
    accountConfigured: Boolean(env.WEBULL_ACCOUNT_ID?.trim()),
  };
  if (!configured) {
    return {
      ...base,
      token: "none",
      needsVerification: false,
      message: "Webull trading isn't connected yet. Set WEBULL_APP_KEY and WEBULL_APP_SECRET as Worker secrets, then redeploy.",
    };
  }
  try {
    const ensured = await ensureWebullToken(env);
    if (ensured.needsVerification) {
      return {
        ...base,
        token: "needs_verification",
        needsVerification: true,
        message:
          "A Webull token is waiting for verification. Open the Webull App -> Menu -> Messages -> OpenAPI Notifications, tap the latest message, then Check Now -> Authorize (within 5 minutes).",
      };
    }
    return {
      ...base,
      token: ensured.token ? "valid" : "configured",
      needsVerification: false,
      message:
        environment === "production"
          ? "Connected to Webull (LIVE). Orders placed from the trade panel are real orders."
          : "Connected to Webull paper trading (sandbox). Orders placed from the trade panel are simulated — no real money moves.",
    };
  } catch (e) {
    if (e instanceof WebullError) {
      return { ...base, token: "none", needsVerification: e.needsVerification, message: e.message };
    }
    return { ...base, token: "none", needsVerification: false, message: "Could not reach Webull. Check the Worker secrets and try again." };
  }
}

/** Summaries for the /api/webull/status, /account and /positions routes.
 * Account ids are masked; balances/positions carry only the fields the
 * trade panel shows. */
export async function webullAccountSummary(env: Env): Promise<{
  accounts: WebullAccountSummary[];
  selectedAccountType: string | null;
  balance: WebullBalance | null;
}> {
  const accounts = await webullListAccounts(env);
  const selected = await webullResolveAccountId(env);
  const balance = await webullAccountBalance(env, selected.accountId);
  return {
    accounts: accounts.map((a) => ({ accountIdMasked: maskAccountId(a.accountId), accountType: a.accountType })),
    selectedAccountType: selected.accountType,
    balance,
  };
}
