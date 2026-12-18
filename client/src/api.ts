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
  ChartResponse,
  ChartTimeframe,
  DashboardResponse,
  OptionsResponse,
  RefreshResponse,
  SessionKind,
  SweepResponse,
  TickerDetail,
  TickerNewsResponse,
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
  getDashboard: (args: { session?: SessionKind } = {}) => call<DashboardResponse>("getDashboard", args),
  liveTick: (args: { session?: SessionKind } = {}) => call<DashboardResponse>("liveTick", args),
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
  getOptions: (args: Record<string, never> = {}) => call<OptionsResponse>("getOptions", args),
  // May 404 on an older backend — degrade to "not started".
  refreshOptions: async (args: Record<string, never> = {}): Promise<{ ok: boolean; started: boolean }> => {
    try {
      return await call<{ ok: boolean; started: boolean }>("refreshOptions", args);
    } catch {
      return { ok: false, started: false };
    }
  },
  getTickerNews: (args: { ticker: string }) => call<TickerNewsResponse>("getTickerNews", args),
  getChart: (args: { ticker: string; timeframe: ChartTimeframe }) => call<ChartResponse>("getChart", args),
};

// Same helper shape the original api.ts exported, so App.tsx's
// `ApiResponse<typeof api, "getDashboard">` keeps working.
export type ApiResponse<T, K extends keyof T> = T[K] extends (...args: never[]) => Promise<infer R> ? R : never;
