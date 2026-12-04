// Typed HTTP client for the Cloudflare Worker API.
// Replaces the Muse `createActionClient` RPC: same method names and
// same JSON shapes, now plain POSTs to `${VITE_API_URL}/api/<action>`.
//
// Configure the Worker URL with the Vite env var VITE_API_URL
// (see .env.example). In local dev (`npm run dev`) it defaults to
// http://localhost:8787, which Vite proxies to the Worker — see
// vite.config.ts. In production (Cloudflare Pages) set VITE_API_URL
// to your deployed Worker URL, e.g.
// https://halal-dashboard-api.<your-subdomain>.workers.dev
//
// ApiResponse<T, K> keeps the original call sites working:
//   type Dash = ApiResponse<typeof api, "getDashboard">;

import type {
  DashboardResponse,
  RefreshResponse,
  SweepResponse,
  TickerDetail,
} from "./types";

const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "";
const API_TOKEN = import.meta.env.VITE_API_TOKEN as string | undefined;

async function call<T>(action: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${API_URL}/api/${action}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(API_TOKEN ? { "x-api-token": API_TOKEN } : {}),
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    let msg = `API ${action} failed (${res.status})`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {
      // keep the status message
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const api = {
  getDashboard: (args: Record<string, never> = {}) => call<DashboardResponse>("getDashboard", args),
  liveTick: (args: Record<string, never> = {}) => call<DashboardResponse>("liveTick", args),
  refreshScan: (args: { source?: "manual" | "scheduled" } = {}) =>
    call<RefreshResponse>("refreshScan", { source: "manual", ...args }),
  runHalalSweep: (args: Record<string, never> = {}) => call<SweepResponse>("runHalalSweep", args),
  setBusinessOverride: (args: { ticker: string; status: "clean" | "haram" | "auto" }) =>
    call<{ ok: true }>("setBusinessOverride", args),
  importHalalList: (args: { text: string }) => call<{ added: number; total: number }>("importHalalList", args),
  addHalalTicker: (args: { ticker: string }) => call<{ ok: true }>("addHalalTicker", args),
  removeHalalTicker: (args: { ticker: string }) => call<{ ok: true }>("removeHalalTicker", args),
  clearHalalList: (args: Record<string, never> = {}) => call<{ ok: true }>("clearHalalList", args),
  toggleStar: (args: { ticker: string }) => call<{ starred: boolean }>("toggleStar", args),
  getTickerDetail: (args: { ticker: string }) => call<TickerDetail>("getTickerDetail", args),
};

// ---- Webull OpenAPI trading (Worker routes /api/webull/*, see
// worker/src/webull.ts). The App Key / Secret never reach the client:
// status carries booleans only, account ids are masked server-side.
export type WebullEnvironment = "sandbox" | "production";
export type WebullTokenState = "none" | "configured" | "valid" | "needs_verification" | "expired";

export interface WebullStatus {
  configured: boolean;
  environment: WebullEnvironment;
  protected: boolean;
  token: WebullTokenState;
  needsVerification: boolean;
  accountConfigured: boolean;
  message: string;
}

export interface WebullBalance {
  netLiquidation: number | null;
  buyingPower: number | null;
  cash: number | null;
  marketValue: number | null;
}

export interface WebullAccount {
  accounts: { accountIdMasked: string; accountType: string }[];
  selectedAccountType: string | null;
  balance: WebullBalance | null;
}

export interface WebullPosition {
  symbol: string;
  quantity: number | null;
  marketValue: number | null;
  cost: number | null;
  unrealizedPnl: number | null;
}

export interface WebullOrderInput {
  symbol: string;
  side: "BUY" | "SELL";
  orderType: "MARKET" | "LIMIT";
  limitPrice?: number;
  quantity: number;
  timeInForce: "DAY" | "GTC";
  price?: number;
  confirm?: boolean;
}

export interface WebullOrderPreview {
  preview: unknown;
  estimatedCost: number | null;
  clientOrderId: string;
}

export interface WebullOrderPlaced {
  orderId: string | null;
  clientOrderId: string;
  raw: unknown;
}

async function callWebull<T>(path: string, method: "GET" | "POST", body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}/api/webull/${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(API_TOKEN ? { "x-api-token": API_TOKEN } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let j: { error?: string; code?: string; needsVerification?: boolean } & Record<string, unknown> = {};
  try {
    j = (await res.json()) as typeof j;
  } catch {
    // keep the status message
  }
  if (!res.ok) {
    const err = new Error(j.error ?? `Webull ${path} failed (${res.status})`) as Error & {
      code?: string;
      needsVerification?: boolean;
    };
    err.code = j.code;
    err.needsVerification = j.needsVerification;
    throw err;
  }
  return j as T;
}

export const webullApi = {
  status: () => callWebull<WebullStatus>("status", "GET"),
  account: () => callWebull<WebullAccount>("account", "POST", {}),
  positions: () => callWebull<{ positions: WebullPosition[] }>("positions", "POST", {}),
  orderPreview: (args: WebullOrderInput) => callWebull<WebullOrderPreview>("order/preview", "POST", args),
  orderPlace: (args: WebullOrderInput & { confirm: true }) =>
    callWebull<WebullOrderPlaced>("order/place", "POST", args),
};

// Same helper shape the original api.ts exported, so App.tsx's
// `ApiResponse<typeof api, "getDashboard">` keeps working.
export type ApiResponse<T, K extends keyof T> = T[K] extends (...args: never[]) => Promise<infer R> ? R : never;
