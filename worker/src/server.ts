// Actions for the Halal $1-$20 Dashboard.
//
// Data contract (see DATA-PLAN.md):
// - Momentum feed: Webull's own Top Gainers ranking (the same list the
//   Webull app shows, in Webull's order), session-aware: preMarket before
//   the open, 1d during the session, afterMarket after the close. The
//   FULL ranking is stored — Webull's order is never re-sorted. List 1
//   applies NO price rule at all (user, Dec 3: "take away the 1-20
//   dollar role make it Webull top ginger first list business clean
//   only and top ginger" — sub-$1 and $20+ names show in List 1);
//   List 2 has NO price rule (removed Dec 3, like List 1's).
// - Halal signal: the user's BUSINESS-ONLY rule (confirmed Dec 2): a stock
//   is IN when its actual business deals in nothing haram — no pork, no
//   alcohol, no gambling, no conventional banks/insurance or other
//   riba-based finance, no tobacco, no cannabis, no adult entertainment,
//   no weapons. Financial ratios are NOT checked at all: debt over 30%,
//   interest income over 5% and cash ratios are ignored on purpose, so a
//   clean-business name that AAOIFI ratio screens reject (VGAS, EZGO)
//   is IN here, while a wine trader (TWG) stays OUT.
//   The screen classifies each gainer from its Nasdaq sector/industry +
//   company name + a small known-haram-business list. Anything it cannot
//   verify is 'unknown' — never guessed clean. The user's own overrides
//   (business_overrides) beat the automatic verdict in both directions.
//   The older imported MX list (AAOIFI, ratio-based) is kept only as a
//   cross-check tag; it no longer decides the badge.
// - List 2 (added Dec 3, user's switchable second list; rules
//   REPLACED Dec 3 with his final, simple rule): the SAME Webull Top
//   Gainers ranking as List 1, at every price — a stock is HALAL in List 2
//   when ANY of Muslim Xchange, Musaffa or Zoya calls it halal on
//   its own public ticker page (any one of the three is enough).
//   Each source's verdict is read from the meta description of its
//   ticker page during the full scan, for every gainer in the
//   ranking, highest gainers first. A stock no source calls halal
//   sits in List 2's filtered-out with the per-source reasons: 'out'
//   when a source says not halal / doubtful, 'check' when no source
//   has a verdict for it yet — never shown as halal on a guess. The
//   business screen and financial ratios play no part in List 2
//   (an earlier same-day build's 4-rule EDGAR screen + MX-only gate
//   was replaced by this rule at the user's direction).
// - Detail enrichment: Webull search + getQuote, one ticker at a time
//   (Cloudflare replacement for the Muse-only finance_ticker tool).

import { z } from "zod";
import { asc, eq, inArray } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

// ---- Cloudflare Worker environment (see wrangler.toml) ----
// Env.DB is the D1 database binding named "DB". No secrets are needed:
// every data source is a free public endpoint (Webull, Nasdaq, Google
// News RSS, MX / Musaffa / Zoya public pages). HALAL_MAX_PER_SCAN is
// optional: how many List-2 source checks one full scan may do
// (default 30, the original value). Lower it (e.g. 10) if a scheduled
// scan ever hits Cloudflare's per-request time limit.
export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  HALAL_MAX_PER_SCAN?: string;
  SCAN_ENRICH_DEADLINE_MS?: string;
  API_TOKEN?: string;
}

export type Db = DrizzleD1Database<typeof schema>;
export function getDb(env: Env): Db {
  return drizzle(env.DB, { schema });
}

// In the Muse original, `ctx` carried the database and a query-
// invalidation hook. Here every function takes the Drizzle D1 database
// directly; there is nothing to invalidate — the client re-fetches
// (liveTick polls every ~1s while open). `waitUntil` is the Worker
// ExecutionContext hook (Dec 4): a manual Refresh hands its slow
// full scan to waitUntil and answers in ~1s instead of blocking the
// response for the whole scan. Absent in cron/tests — those keep the
// old awaited path.
type Ctx = { db: Db; waitUntil?: (promise: Promise<unknown>) => void };
function ctxFor(db: Db, waitUntil?: (promise: Promise<unknown>) => void): Ctx {
  return waitUntil ? { db, waitUntil } : { db };
}
export { ctxFor };
export type { Ctx };

// Webull's public Top Gainers ranking — the same endpoint the Webull app
// uses (regionId 6 = US). rankType: 'preMarket' | '1d' | 'afterMarket'.
const WEBULL_RANKING_URL = "https://quotes-gw.webullfintech.com/api/wlas/ranking/topGainers";
const WEBULL_PAGE_SIZE = 100;
const WEBULL_PAGES = 2; // follow Webull's top 200, like the app's list

// The stored snapshot holds Webull's whole fetched ranking (up to the
// top 200) — since Dec 3 List 1 has no price rule, so nothing is
// trimmed by price before storing; only the 5 Pillars' $2-$20
// pillar is applied at read time (List 2's price rule was removed
// Dec 3, like List 1's before it).
const MAX_STORED_ROWS = 200;

// Nasdaq screener — used ONLY for each ticker's sector/industry (what the
// company actually does), which drives the business-only screen. Every
// Webull top-200 ticker was found in this file when tested (Dec 2).
const NASDAQ_SCREENER_URL =
  "https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&offset=0&download=true";

// ---------- helpers ----------

function parseMoney(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const n = Number(s.replace(/[$,]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function parsePct(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const n = Number(s.replace(/[%+,]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function parseVolume(s: unknown): number {
  if (typeof s !== "string") return 0;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? Math.round(n) : 0;
}

type EtParts = { weekday: string; hour: number; minute: number };

function etNow(now: Date): EtParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    weekday: get("weekday"),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
  };
}

function isWeekday(et: EtParts): boolean {
  return ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(et.weekday);
}

/** Regular session: Mon-Fri 9:30-16:00 ET. */
function marketOpen(now: Date): boolean {
  const et = etNow(now);
  if (!isWeekday(et)) return false;
  const mins = et.hour * 60 + et.minute;
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}

/** Scheduled refresh window: Mon-Fri 4:00 AM-8:00 PM ET — covers Webull's
 * pre-market, regular and after-hours Top Gainers lists. */
export function inRefreshWindow(now: Date): boolean {
  const et = etNow(now);
  if (!isWeekday(et)) return false;
  const mins = et.hour * 60 + et.minute;
  return mins >= 4 * 60 && mins <= 20 * 60;
}

/** Any Webull ranking session is live: Mon-Fri 4:00 AM-8:00 PM ET. */
function inActiveSession(now: Date): boolean {
  return inRefreshWindow(now);
}

type WebullRankType = "preMarket" | "1d" | "afterMarket";

/** Which Webull Top Gainers list the app is showing right now (ET). */
export function webullRankType(now: Date): WebullRankType {
  const et = etNow(now);
  if (!isWeekday(et)) return "1d";
  const mins = et.hour * 60 + et.minute;
  if (mins >= 4 * 60 && mins < 9 * 60 + 30) return "preMarket";
  if (mins >= 16 * 60 && mins < 20 * 60) return "afterMarket";
  return "1d";
}

function sourceLabelFor(rankType: string): string {
  if (rankType === "preMarket") return "Webull Top Gainers · Pre-Market";
  if (rankType === "afterMarket") return "Webull Top Gainers · After-Hours";
  return "Webull Top Gainers · Today";
}

// ---------- business-only halal screen ----------

type BusinessStatus = "clean" | "haram" | "unknown";
type BusinessVerdict = { status: BusinessStatus; reason: string };

// Well-known haram-business tickers whose Nasdaq industry hides the real
// business (e.g. TWG files as "Packaged Foods" but trades wine — the
// user's own example). Household names; mostly above $20, but the screen
// must never wave them through if they dip into range.
const SEED_HARAM_BUSINESS: Record<string, string> = {
  TWG: "Wine trading — alcohol",
  TSN: "Pork processing — Tyson Foods",
  HRL: "Pork products — Hormel Foods",
  TAP: "Beer brewing — alcohol (Molson Coors)",
  STZ: "Wine & spirits — alcohol (Constellation Brands)",
  SAM: "Beer brewing — alcohol (Boston Beer)",
  MO: "Tobacco (Altria)",
  PM: "Tobacco (Philip Morris)",
  BTI: "Tobacco (British American Tobacco)",
  JBS: "Pork processing — JBS",
  PENN: "Casinos — gambling (PENN Entertainment)",
  DKNG: "Sports betting — gambling (DraftKings)",
  FLUT: "Sports betting — gambling (Flutter)",
  PEW: "Firearms retail — weapons (GrabAGun)",
};

const BANK_INDUSTRIES = new Set(["Banks", "Major Banks", "Commercial Banks", "Savings Institutions"]);
const INSURANCE_INDUSTRIES = new Set([
  "Life Insurance",
  "Property-Casualty Insurers",
  "Specialty Insurers",
  "Accident &Health Insurance",
]);

// Haram-business keywords in the company name. Word boundaries keep
// innocent substrings out (e.g. "beer" inside another word).
const NAME_RULES: { re: RegExp; reason: string }[] = [
  { re: /\b(pork|swine|hog|hogs)\b/i, reason: "Pork business" },
  { re: /\b(wine|winery|wineries|vineyard|vineyards)\b/i, reason: "Wine — alcohol" },
  {
    re: /\b(brewery|breweries|brewing|distillery|distilleries|distilling|spirits|liquor|vodka|whiskey|bourbon|alcoholic)\b/i,
    reason: "Alcohol business",
  },
  { re: /\b(casino|casinos|gambling|lottery|lotteries|betting|sportsbook|wagering|bookmaker)\b/i, reason: "Gambling" },
  {
    re: /\bgaming\b/i,
    reason: "Gaming — screened as gambling; if this one is video games, mark it clean and it stays in",
  },
  { re: /\b(tobacco|cigarette|cigarettes|cigars?)\b/i, reason: "Tobacco" },
  { re: /\b(cannabis|marijuana)\b/i, reason: "Cannabis — intoxicant" },
  { re: /\b(ordnance|missiles?|munitions|firearms?|weapons?)\b/i, reason: "Weapons business" },
];

/**
 * Classify one company's BUSINESS only. Ratios (debt, interest income,
 * cash) are never looked at — that is the user's confirmed rule.
 * Precedence: user's override > known-haram list > industry rules >
 * name keywords > unverifiable = unknown (never guessed clean).
 */
export function classifyBusiness(
  ticker: string,
  name: string,
  sector: string,
  industry: string,
  override: { status: "clean" | "haram"; reason: string } | undefined,
): BusinessVerdict {
  if (override) {
    return {
      status: override.status,
      reason: override.reason || (override.status === "clean" ? "Marked business-clean by you" : "Marked haram business by you"),
    };
  }
  const seed = SEED_HARAM_BUSINESS[ticker];
  if (seed) return { status: "haram", reason: seed };

  const ind = industry.trim();
  const sec = sector.trim();

  if (BANK_INDUSTRIES.has(ind)) return { status: "haram", reason: "Bank — interest (riba) lending" };
  if (INSURANCE_INDUSTRIES.has(ind)) return { status: "haram", reason: "Conventional insurance company" };
  if (ind === "Tobacco") return { status: "haram", reason: "Tobacco" };
  if (ind === "Ordnance And Accessories") return { status: "haram", reason: "Weapons — ordnance & accessories" };

  if (sec === "Finance") {
    if (ind === "Blank Checks") {
      return { status: "unknown", reason: "SPAC — no operating business yet; check what it plans to merge with" };
    }
    if (ind === "Real Estate Investment Trusts") {
      if (/\bmortgage\b/i.test(name)) return { status: "haram", reason: "Mortgage lending — riba" };
      return { status: "clean", reason: "Real estate investment trust — property business" };
    }
    // Every other operating Finance company is a conventional riba-based
    // business under the user's rule: lenders, consumer finance,
    // investment banks/brokers, diversified financial services.
    return { status: "haram", reason: `Conventional finance — riba-based business (${ind || "Finance"})` };
  }
  if (ind === "Real Estate Investment Trusts" && /\bmortgage\b/i.test(name)) {
    return { status: "haram", reason: "Mortgage lending — riba" };
  }

  for (const rule of NAME_RULES) {
    if (rule.re.test(name)) return { status: "haram", reason: rule.reason };
  }

  if (ind === "Beverages (Production/Distribution)") {
    return {
      status: "unknown",
      reason: "Beverage company — the screen can't tell soda from alcohol; check it, then mark it clean or haram",
    };
  }
  // Generic meat business: can't tell pork-free from pork, so it is
  // NOT verified clean (user, Dec 7 — this is what caught JBS).
  if (ind === "Meat/Poultry/Fish" || /\bmeat\b/i.test(ind)) {
    return {
      status: "unknown",
      reason: "Meat business — can't verify pork-free; check it, then mark it clean or haram",
    };
  }
  if (!ind) {
    return { status: "unknown", reason: "Business not listed in the screener — verify it yourself before trading" };
  }
  return { status: "clean", reason: ind };
}

// Nasdaq sector/industry map, cached in memory — the screener file is
// ~2.3MB and business types change slowly, so 15 minutes is plenty.
type BizInfo = { sector: string; industry: string };
let bizCache: { at: number; map: Map<string, BizInfo> } | null = null;

async function fetchBusinessMap(): Promise<Map<string, BizInfo>> {
  if (bizCache && Date.now() - bizCache.at < 15 * 60_000) return bizCache.map;
  const res = await fetch(NASDAQ_SCREENER_URL, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Nasdaq screener returned ${res.status}`);
  const json = (await res.json()) as {
    data?: { rows?: { symbol?: string; sector?: string; industry?: string }[] };
  };
  const map = new Map<string, BizInfo>();
  for (const r of json.data?.rows ?? []) {
    const sym = (r.symbol ?? "").trim().toUpperCase();
    if (!sym) continue;
    map.set(sym, { sector: (r.sector ?? "").trim(), industry: (r.industry ?? "").trim() });
  }
  if (map.size > 0) bizCache = { at: Date.now(), map };
  return map;
}

// ---------- scan ----------

type ScanRowOut = {
  ticker: string;
  name: string;
  price: number;
  change: number;
  pctChange: number;
  volume: number;
  marketCap: number;
  nasdaqUrl: string;
  sector: string;
  industry: string;
  businessStatus: BusinessStatus;
  businessReason: string;
  inHalalList: boolean;
  starred: boolean;
  avgVol: number | null;
  rvol: number | null;
  sharesOut: number | null;
  newsTitle: string | null;
  newsUrl: string | null;
  newsAt: string | null;
  newsRating: NewsRating | null;
  pillarsPassed: number;
  // List 2 (user, Dec 3, final rule): the stock is in Webull's Top
  // Gainers ranking (all prices) AND halal in ANY of Muslim Xchange,
  // Musaffa or Zoya — any one of the three is enough. Each source's
  // own public verdict is carried separately (mxStatus /
  // musaffaStatus / zoyaStatus: 'compliant' | 'not_compliant' |
  // 'doubtful' | 'unknown' — unknown = that source has no verdict
  // for the ticker or hasn't been checked yet; the *At fields say
  // when it was last checked). halalSources names every source that
  // calls the stock halal. list2Verdict combines the three:
  // 'halal' (at least one source says halal — in List 2's main
  // list), 'out' (at least one source gives a not-halal / doubtful
  // verdict and none says halal — Filtered Out), 'check' (no source
  // has any verdict yet — Filtered Out, never shown as halal).
  // list2Reason is the combined per-source summary the UI shows.
  mxStatus: "compliant" | "not_compliant" | "doubtful" | "unknown";
  mxAt: string | null;
  musaffaStatus: "compliant" | "not_compliant" | "doubtful" | "unknown";
  musaffaAt: string | null;
  zoyaStatus: "compliant" | "not_compliant" | "doubtful" | "unknown";
  zoyaAt: string | null;
  halalSources: ("MX" | "Musaffa" | "Zoya")[];
  list2Verdict: "halal" | "out" | "check";
  list2Reason: string;
};

const scanRowOut = z.object({
  ticker: z.string(),
  name: z.string(),
  price: z.number(),
  change: z.number(),
  pctChange: z.number(),
  volume: z.number(),
  marketCap: z.number(),
  nasdaqUrl: z.string(),
  sector: z.string(),
  industry: z.string(),
  businessStatus: z.enum(["clean", "haram", "unknown"]),
  businessReason: z.string(),
  inHalalList: z.boolean(),
  starred: z.boolean(),
  avgVol: z.number().nullable(),
  rvol: z.number().nullable(),
  sharesOut: z.number().nullable(),
  newsTitle: z.string().nullable(),
  newsUrl: z.string().nullable(),
  newsAt: z.string().nullable(),
  newsRating: z.enum(["up", "down", "neutral"]).nullable(),
  pillarsPassed: z.number(),
  mxStatus: z.enum(["compliant", "not_compliant", "doubtful", "unknown"]),
  mxAt: z.string().nullable(),
  musaffaStatus: z.enum(["compliant", "not_compliant", "doubtful", "unknown"]),
  musaffaAt: z.string().nullable(),
  zoyaStatus: z.enum(["compliant", "not_compliant", "doubtful", "unknown"]),
  zoyaAt: z.string().nullable(),
  halalSources: z.array(z.enum(["MX", "Musaffa", "Zoya"])),
  list2Verdict: z.enum(["halal", "out", "check"]),
  list2Reason: z.string(),
});

type PillarFields = {
  avgVol: number | null;
  rvol: number | null;
  sharesOut: number | null;
  newsTitle: string | null;
  newsUrl: string | null;
  newsAt: Date | null;
};

type SourceStatus = "compliant" | "not_compliant" | "doubtful" | "unknown";

/** One halal source's verdict for a ticker, as stored on a scan row. */
type StoredSourceFields = {
  mxStatus: SourceStatus;
  mxAt: Date | null;
  musaffaStatus: SourceStatus;
  musaffaAt: Date | null;
  zoyaStatus: SourceStatus;
  zoyaAt: Date | null;
};

type CleanRow = Omit<
  ScanRowOut,
  | "inHalalList"
  | "starred"
  | "nasdaqUrl"
  | "pillarsPassed"
  | "mxStatus"
  | "mxAt"
  | "musaffaStatus"
  | "musaffaAt"
  | "zoyaStatus"
  | "zoyaAt"
  | "halalSources"
  | "list2Verdict"
  | "list2Reason"
  | "avgVol"
  | "rvol"
  | "sharesOut"
  | "newsTitle"
  | "newsUrl"
  | "newsAt"
  | "newsRating"
> &
  PillarFields &
  StoredSourceFields & { nasdaqPath: string };
type RawRow = Omit<
  CleanRow,
  "sector" | "industry" | "businessStatus" | "businessReason" | keyof PillarFields | keyof StoredSourceFields
> & { tickerId: number };

type WebullItem = {
  ticker?: {
    tickerId?: number;
    symbol?: string;
    name?: string;
    volume?: string;
    marketValue?: string;
    close?: string;
  };
  values?: { price?: string; change?: string; changeRatio?: string };
};

async function fetchWebullRanking(rankType: WebullRankType, timeoutMs = 20_000): Promise<RawRow[]> {
  const pages = await Promise.all(
    Array.from({ length: WEBULL_PAGES }, async (_, i) => {
      const url = `${WEBULL_RANKING_URL}?regionId=6&rankType=${rankType}&pageIndex=${i + 1}&pageSize=${WEBULL_PAGE_SIZE}`;
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Webull ranking returned ${res.status}`);
      const json = (await res.json()) as { data?: WebullItem[] };
      return json.data ?? [];
    }),
  );
  const seen = new Set<string>();
  const rows: RawRow[] = [];
  for (const item of pages.flat()) {
    const t = item.ticker;
    const v = item.values;
    const symbol = (t?.symbol ?? "").trim().toUpperCase();
    if (!symbol || seen.has(symbol)) continue;
    // values.price is the current session price (pre/after-hours included);
    // rows without ranked values are unranked new listings — Webull shows
    // no % for them either, so they can't be placed in the gainers list.
    const price = Number(v?.price ?? t?.close);
    const change = Number(v?.change);
    const ratio = Number(v?.changeRatio);
    if (!Number.isFinite(price) || !Number.isFinite(change) || !Number.isFinite(ratio)) continue;
    seen.add(symbol);
    rows.push({
      tickerId: typeof t?.tickerId === "number" ? t.tickerId : 0,
      ticker: symbol,
      name: (t?.name ?? "").trim() || symbol,
      price,
      change,
      pctChange: ratio * 100,
      volume: parseVolume(t?.volume),
      marketCap: Number(t?.marketValue) || 0,
      nasdaqPath: `/market-activity/stocks/${symbol.toLowerCase()}`,
    });
  }
  return rows;
}

// ---------- 5 Pillars enrichment ----------
//
// The user's 5 Pillars (Dec 2; float tightened to under 10M and the
// RVOL basis changed on Dec 3 at his direction — "float under 10M
// and RVOL 5x avg, no 50-day"): price $2.00-$20.00, gain +10% or more
// (+2% pre-market), relative volume at least 5x Webull's OWN average
// volume for the stock (today's volume ÷ that average — no 50-day
// Nasdaq history anywhere), float under 10M shares, fresh headline
// within 4 hours — on top of a halal rule: List 1's business-only
// screen for List 1's 5 Pillars, or halal on MX / Musaffa / Zoya for
// List 2's 5 Pillars (the 5 Pillars lives inside each list since
// Dec 3, following that list's own rules).
// Price/gain/volume come from the Webull ranking itself; the average
// volume, shares outstanding and headline need one fetch per
// candidate, so only $2-$20 names already passing the gain threshold
// AND one of the two halal rules (business-clean, or List 2-halal in
// the previous snapshot) are enriched (cap 30, Webull order), and
// slow-changing values are cached in memory.

const PILLAR_GAIN_REGULAR = 10;
const PILLAR_GAIN_PREMARKET = 2;
const PILLAR_MAX_CANDIDATES = 30;

// ---------- Options Opportunities (Dec 6-7) ----------
//
// Webull's own Options Opportunities screener, equities only — the
// same public quotes-gw host as the ranking. Verified live Dec 7:
//   GET https://quotes-gw.webullfintech.com/api/wlas/option/rank/list
//       ?regionId=6&rankType=totalVolume|totalPosition
//       &cryptoLocal=na_other&pageIndex=1&pageSize=50
// No auth, no key — a plain GET returns 200. rankType totalVolume =
// the Equities (Vol) tab, totalPosition = the Equities (OI) tab.
// Each entry: ticker{ symbol, name, close, change, changeRatio },
// values{ price, change, changeRatio, volume (total option volume),
// position (total open interest), positionCallPutRatio (OI P/C),
// volumeCallPutRatio }. All numbers are strings; changeRatio is a
// fraction. latestUpdateTime (ms epoch) is Webull's data-as-of —
// the free tier is ~15-min delayed (hasOpraPermission: false).
// Screenshot-verified Dec 6: OI tab NVDA $138.81 −7.81% OI 20.28M
// P/C 0.83, INTC 6.9M/0.76, SPCX 5.72M/0.98, AAPL 4.83M/0.89.
const WEBULL_OPTION_RANK_URL = "https://quotes-gw.webullfintech.com/api/wlas/option/rank/list";
export type OptionRankType = "totalVolume" | "totalPosition";

export type OptionRankEntry = {
  tickerId: number;
  symbol: string;
  name: string;
  price: number;
  change: number;
  pctChange: number;
  volume: number;
  openInterest: number;
  pcRatio: number | null;
};

/** Parse one option-rank page into entries + Webull's data-as-of.
 * Pure — unit-tested. Rank order is the array order (descending). */
export function parseOptionRankData(json: unknown): {
  entries: OptionRankEntry[];
  latestUpdateTime: number | null;
} {
  const root = (json ?? {}) as { data?: unknown; latestUpdateTime?: unknown };
  const latestUpdateTime = typeof root.latestUpdateTime === "number" ? root.latestUpdateTime : null;
  const entries: OptionRankEntry[] = [];
  const data = Array.isArray(root.data) ? root.data : [];
  for (const item of data) {
    const it = item as { ticker?: Record<string, unknown>; values?: Record<string, unknown> };
    const t = it?.ticker ?? {};
    const v = it?.values ?? {};
    const symbol = typeof t.symbol === "string" ? t.symbol.trim().toUpperCase() : "";
    if (!symbol) continue;
    const price = Number(v.price ?? t.close);
    const change = Number(v.change ?? t.change);
    const ratio = Number(v.changeRatio ?? t.changeRatio);
    const volume = Number(v.volume);
    const position = Number(v.position);
    if (!Number.isFinite(price) || !Number.isFinite(ratio)) continue;
    const pc = Number(v.positionCallPutRatio);
    entries.push({
      tickerId: typeof t.tickerId === "number" ? t.tickerId : 0,
      symbol,
      name: typeof t.name === "string" ? t.name.trim() : symbol,
      price,
      change: Number.isFinite(change) ? change : 0,
      pctChange: ratio * 100,
      volume: Number.isFinite(volume) && volume > 0 ? volume : 0,
      openInterest: Number.isFinite(position) && position > 0 ? position : 0,
      pcRatio: Number.isFinite(pc) ? pc : null,
    });
  }
  return { entries, latestUpdateTime };
}

async function fetchWebullOptionRank(
  rankType: OptionRankType,
  pageIndex: number,
  timeoutMs = 15_000,
): Promise<{ entries: OptionRankEntry[]; latestUpdateTime: number | null }> {
  const url = `${WEBULL_OPTION_RANK_URL}?regionId=6&rankType=${rankType}&cryptoLocal=na_other&pageIndex=${pageIndex}&pageSize=50`;
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Webull option rank returned ${res.status}`);
  return parseOptionRankData(await res.json());
}

function pillarGainThreshold(rankType: string): number {
  return rankType === "preMarket" ? PILLAR_GAIN_PREMARKET : PILLAR_GAIN_REGULAR;
}

/** How many of the 5 Pillars a row passes. Unchecked values (null) fail
 * their pillar — a pillar is never passed on a guess. News freshness is
 * judged against the moment of reading, so an aging snapshot honestly
 * loses qualifiers as headlines pass the 4-hour mark. */
export function countPillars(
  p: { price: number; pctChange: number; rvol: number | null; sharesOut: number | null; newsAtMs: number | null },
  gainMin: number,
  nowMs: number,
): number {
  let n = 0;
  if (p.price >= 2 && p.price <= 20) n++;
  if (p.pctChange >= gainMin) n++;
  if (p.rvol != null && p.rvol >= 5) n++;
  if (p.sharesOut != null && p.sharesOut < 10_000_000) n++;
  if (p.newsAtMs != null && p.newsAtMs <= nowMs + 5 * 60_000 && nowMs - p.newsAtMs <= 4 * 60 * 60_000) n++;
  return n;
}

const quoteCache = new Map<number, { at: number; avgVol: number | null; shares: number | null }>();
const newsCache = new Map<string, { at: number; news: { title: string; url: string; at: Date } | null }>();

/** Webull's own quote for a ticker — one fetch serves two pillars.
 * avgVol is Webull's OWN average volume for the stock: the quote's
 * avgVol3M (the average-volume figure Webull itself publishes for
 * the ticker), falling back to avgVol10D when 3M is absent. RVOL is
 * today's volume ÷ this average — the 50-day Nasdaq historical
 * average is gone entirely (user, Dec 3). shares is shares
 * outstanding from the same quote: the float can never exceed it,
 * so outstanding < 10M guarantees the float pillar; a name whose
 * float is small but whose outstanding is 10M+ fails — the
 * conservative direction. */
async function fetchWebullQuote(tickerId: number): Promise<{ avgVol: number | null; shares: number | null }> {
  if (!tickerId) return { avgVol: null, shares: null };
  const hit = quoteCache.get(tickerId);
  if (hit && Date.now() - hit.at < 6 * 60 * 60_000) return { avgVol: hit.avgVol, shares: hit.shares };
  let avgVol: number | null = null;
  let shares: number | null = null;
  try {
    const res = await fetch(
      `https://quotes-gw.webullfintech.com/api/stock/tickerRealTime/getQuote?tickerId=${tickerId}`,
      { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(12_000) },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        avgVol3M?: string;
        avgVol10D?: string;
        outstandingShares?: string;
        totalShares?: string;
      };
      const avg3 = Number(json.avgVol3M);
      const avg10 = Number(json.avgVol10D);
      if (Number.isFinite(avg3) && avg3 > 0) avgVol = avg3;
      else if (Number.isFinite(avg10) && avg10 > 0) avgVol = avg10;
      const n = Number(json.outstandingShares ?? json.totalShares);
      if (Number.isFinite(n) && n > 0) shares = n;
    }
  } catch {
    avgVol = null;
    shares = null;
  }
  quoteCache.set(tickerId, { at: Date.now(), avgVol, shares });
  return { avgVol, shares };
}

function xmlUnescape(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .trim();
}

export type NewsRating = "up" | "down" | "neutral";

// Rate a headline UP / DOWN / NEUTRAL: up if it reads good for the
// stock going up, down if negative, neutral if neither. Word-boundary
// keyword match on the headline text only — the rating NEVER changes
// any list rule; it only drives the HOT tag / fire sticker display.
const NEWS_UP_RES: RegExp[] = [
  /\b(surge[sd]?|soar[sed]?|jump[sed]?|rally|rallies|rallied|rocket[sed]?|skyrocket[sed]?|climb[sed]?|gain[sed]?|rise[sed]?|rising|up [0-9])/i,
  /\b(beat[se]?|beats|beating|exceed[sed]?|tops?|topped|outperform[sed]?|strong|record|all-time high)\b/i,
  /\b(approv(al|ed|es)?|clearance|clear[sed]?|green ?light|deal|partnership|contract|wins?|won|award[sed]?)\b/i,
  /\b(breakthrough|launch(es|ed)?|unveil[sed]?|upgrade[sed]?|upgraded|raises? guidance|price target (raised|hiked|lifted)|buy rating|bullish|growth)\b/i,
  /\b(fda approval|earnings beat|revenue beat|profit (jump|surge)|shares (rise|climb|jump|soar))\b/i,
];
const NEWS_DOWN_RES: RegExp[] = [
  /\b(fall[se]?|fell|drop[sed]?|plunge[sd]?|tumble[sd]?|sink[se]?|sank|slump[sed]?|crash(ed|es)?|sell-?off|decline[sd]?|down [0-9])/i,
  /\b(miss(es|ed|ing)?|disappoint(ing|s|ed)?|weak|weaker|cut[se]?|slashed|slash(ed|es)?|warn(ing|s|ed)?|lower(s|ed)? guidance)\b/i,
  /\b(downgrade[sd]?|downgraded|underperform|sell rating|bearish|loss(es)?|losing|bankrupt(cy)?|delist(ing|ed)?)\b/i,
  /\b(investigat(e|ion|ed)|probe|fraud|lawsuit|sued|sues|recall(ed|s)?|delay(ed|s)?|halt(ed|s)?|sec (charge|probe|investigat))\b/i,
];
export function rateNews(title: string | null | undefined): NewsRating {
  if (!title) return "neutral";
  const up = NEWS_UP_RES.some((re) => re.test(title));
  const down = NEWS_DOWN_RES.some((re) => re.test(title));
  if (up && !down) return "up";
  if (down && !up) return "down";
  return "neutral";
}

/** Newest headline for the ticker from Google News RSS (real publisher
 * headlines with real timestamps; the link is Google's RSS redirect to
 * the publisher's article). */
async function fetchLatestNews(ticker: string): Promise<{ title: string; url: string; at: Date } | null> {
  const hit = newsCache.get(ticker);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.news;
  let news: { title: string; url: string; at: Date } | null = null;
  try {
    const q = encodeURIComponent(`"${ticker}" stock`);
    const res = await fetch(`https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(12_000),
    });
    if (res.ok) {
      const xml = await res.text();
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
        const block = m[1] ?? "";
        const title = xmlUnescape(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "");
        const link = xmlUnescape(block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? "");
        const pub = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? "";
        const at = new Date(pub);
        if (!title || !link || Number.isNaN(at.getTime())) continue;
        if (!news || at.getTime() > news.at.getTime()) news = { title, url: link, at };
      }
    }
  } catch {
    news = null;
  }
  newsCache.set(ticker, { at: Date.now(), news });
  return news;
}

async function enrichCandidate(r: RawRow & { volume: number }): Promise<PillarFields> {
  const [quote, news] = await Promise.all([fetchWebullQuote(r.tickerId), fetchLatestNews(r.ticker)]);
  return {
    avgVol: quote.avgVol,
    rvol: quote.avgVol && quote.avgVol > 0 ? r.volume / quote.avgVol : null,
    sharesOut: quote.shares,
    newsTitle: news?.title ?? null,
    newsUrl: news?.url ?? null,
    newsAt: news?.at ?? null,
  };
}

const EMPTY_PILLARS: PillarFields = {
  avgVol: null,
  rvol: null,
  sharesOut: null,
  newsTitle: null,
  newsUrl: null,
  newsAt: null,
};

// ---------- List 2 halal sources: MX / Musaffa / Zoya ----------
//
// List 2 (user, Dec 3, final rule — "do not worry about my 5 rules
// just change that to mx and musaffa or zoya the stock has to be in
// top ginger in Webull simply"): a stock is HALAL in List 2 when it
// is in Webull's Top Gainers ranking (all prices — no limit, the
// same snapshot as List 1) AND halal in ANY of Muslim Xchange,
// Musaffa or Zoya — any
// one of the three is enough. No EDGAR ratio rules, no Top-100 cap.
// The earlier 4-rule EDGAR screen and the MX-only gate are gone.
//
// Each source publishes its own headline verdict in the meta
// description of its public ticker page (verified live Dec 3, 2026):
// - MX:      muslimxchange.com/ticker/<ticker-lowercase>/
//            "<Name> (<TICKER>) is Shariah compliant." /
//            "…is currently not Shariah compliant."
// - Musaffa: musaffa.com/stock/<TICKER>/
//            "…(<TICKER>) is classified as HALAL by Musaffa…" /
//            "NOT HALAL" / "DOUBTFUL"
// - Zoya:    zoya.finance/stocks/<ticker-lowercase>
//            "Yes. … (<TICKER>) is Shariah-compliant…" /
//            "No. … is not Shariah-compliant…"
// A verdict is only trusted when the description names THIS ticker.
// A page with no verdict sentence for the ticker (the source doesn't
// cover it — Zoya answers 404 for those, and is intermittently 404
// even for covered microcaps) is a checked 'unknown': that source
// has no verdict, never a pass and never a fail. Verdicts cache 7
// days (the sources re-screen about quarterly), checked-no-verdict
// 24 hours (coverage grows and Zoya is flaky), fetch failures 1
// hour. MX rate-limits bursts (a rapid curl loop earned a 403 in
// testing), so checks run one ticker at a time — the three sources
// for one ticker fetch in parallel (three different hosts), with a
// pause between tickers — and a 403/429 blocks that source for 10
// minutes instead of poisoning verdicts. Per scan the checks are
// capped (highest gainers first — the ranking is already in %
// order); the runHalalSweep action checks the whole ranking.

const HALAL_SOURCES = [
  { key: "mx", name: "MX" },
  { key: "musaffa", name: "Musaffa" },
  { key: "zoya", name: "Zoya" },
] as const;
type SourceKey = (typeof HALAL_SOURCES)[number]["key"];
type SourceName = (typeof HALAL_SOURCES)[number]["name"];

const SOURCE_VERDICT_TTL_MS = 7 * 24 * 60 * 60_000;
const SOURCE_NO_VERDICT_TTL_MS = 24 * 60 * 60_000;
const SOURCE_FAILURE_TTL_MS = 60 * 60_000;
const SOURCE_BLOCK_MS = 10 * 60_000;
const HALAL_MAX_PER_SCAN_DEFAULT = 30;
let HALAL_MAX_PER_SCAN = HALAL_MAX_PER_SCAN_DEFAULT;
/** Called by the Worker entrypoint so an env var can lower the per-scan cap. */
export function setHalalMaxPerScan(n: number) {
  if (Number.isFinite(n) && n > 0) HALAL_MAX_PER_SCAN = Math.floor(n);
}

// ---------- scan time budget (Dec 7) ----------
//
// Why the snapshot froze at Dec 5: the full scan did ALL of its slow
// enrichment (5 Pillars fetches, the news pass, the MX/Musaffa/Zoya
// checks) BEFORE the D1 write at the end, so when the enrichment ran
// past the Worker's ~30s budget the scan was killed and nothing was
// ever stored — the ranking, the business screen and the write were
// all fine, they just never got reached. The scan is now two phases:
// (1) the core snapshot — ranking + business screen — stores FIRST,
// fast, so a fresh ranking always lands; (2) the slow enrichment
// runs afterwards, time-boxed, and only the rows it actually changed
// are written back. If enrichment is cut short, the fresh ranking is
// already stored and the next scan resumes enrichment.
const SCAN_ENRICH_DEADLINE_MS_DEFAULT = 20_000;
let SCAN_ENRICH_DEADLINE_MS = SCAN_ENRICH_DEADLINE_MS_DEFAULT;
/** Called by the Worker entrypoint so an env var can tune the budget. */
export function setScanEnrichDeadlineMs(n: number) {
  if (Number.isFinite(n) && n > 0) SCAN_ENRICH_DEADLINE_MS = Math.floor(n);
}

/** Race a promise against the scan's enrichment deadline: resolves
 * with the promise's value if it finishes in time, or `undefined`
 * if the deadline hits first (the promise keeps running in the
 * background, its result discarded — enrichment is best-effort,
 * the core snapshot is already stored). */
function raceDeadline<T>(p: Promise<T>, deadlineMs: number): Promise<T | undefined> {
  const left = deadlineMs - Date.now();
  if (left <= 0) return Promise.resolve(undefined);
  return Promise.race([
    p,
    new Promise<undefined>((resolve) => {
      const t = setTimeout(() => resolve(undefined), left);
      // Node test runs: don't let a pending deadline timer hold the
      // process open after the test finished (Workers have no unref).
      (t as unknown as { unref?: () => void }).unref?.();
    }),
  ]);
}

const EMPTY_SOURCES: StoredSourceFields = {
  mxStatus: "unknown",
  mxAt: null,
  musaffaStatus: "unknown",
  musaffaAt: null,
  zoyaStatus: "unknown",
  zoyaAt: null,
};

function toSourceStatus(v: string): SourceStatus {
  return v === "compliant" || v === "not_compliant" || v === "doubtful" ? v : "unknown";
}

/** The meta description of a page, whichever order the attributes
 * come in (MX/Musaffa put name first, Zoya puts content first). */
function metaDescription(html: string): string {
  const tags = html.match(/<meta[^>]*>/gi) ?? [];
  for (const tag of tags) {
    if (!/name\s*=\s*"description"/i.test(tag)) continue;
    const m = /content\s*=\s*"([^"]*)"/i.exec(tag);
    if (m?.[1]) return m[1];
  }
  return "";
}

/** MX's verdict sentence names the ticker in parentheses. */
function parseMxVerdict(desc: string, ticker: string): SourceStatus {
  if (!desc.includes(`(${ticker.toUpperCase()})`)) return "unknown";
  if (/not Shariah compliant/i.test(desc)) return "not_compliant";
  if (/doubtful/i.test(desc)) return "doubtful";
  if (/is Shariah compliant/i.test(desc)) return "compliant";
  return "unknown";
}

/** Musaffa: "(<TICKER>) is classified as HALAL / NOT HALAL /
 * DOUBTFUL by Musaffa". */
function parseMusaffaVerdict(desc: string, ticker: string): SourceStatus {
  if (!desc.includes(`(${ticker.toUpperCase()})`)) return "unknown";
  if (/classified as NOT HALAL/i.test(desc)) return "not_compliant";
  if (/classified as DOUBTFUL/i.test(desc) || /classified as QUESTIONABLE/i.test(desc)) return "doubtful";
  if (/classified as HALAL/i.test(desc)) return "compliant";
  return "unknown";
}

/** Zoya: "Yes. … (<TICKER>) is Shariah-compliant…" /
 * "No. … is not Shariah-compliant…". */
function parseZoyaVerdict(desc: string, ticker: string): SourceStatus {
  if (!desc.includes(`(${ticker.toUpperCase()})`)) return "unknown";
  if (/not Shariah-compliant/i.test(desc)) return "not_compliant";
  if (/is Shariah-compliant/i.test(desc)) return "compliant";
  return "unknown";
}

type SourceFields = { status: SourceStatus; at: Date | null };

const sourceBlockedUntil: Record<SourceKey, number> = { mx: 0, musaffa: 0, zoya: 0 };
const sourceCaches: Record<SourceKey, Map<string, { at: number; ttlMs: number; data: SourceFields }>> = {
  mx: new Map(),
  musaffa: new Map(),
  zoya: new Map(),
};

const SOURCE_FETCHERS: Record<
  SourceKey,
  { url: (ticker: string) => string; parse: (desc: string, ticker: string) => SourceStatus; notFoundIsNoVerdict: boolean }
> = {
  mx: {
    url: (t) => `https://muslimxchange.com/ticker/${encodeURIComponent(t.toLowerCase())}/`,
    parse: parseMxVerdict,
    // MX answers 200 with its generic site description for tickers
    // it doesn't cover; a non-200 is a fetch problem, not a verdict.
    notFoundIsNoVerdict: false,
  },
  musaffa: {
    url: (t) => `https://musaffa.com/stock/${encodeURIComponent(t.toUpperCase())}/`,
    parse: parseMusaffaVerdict,
    notFoundIsNoVerdict: true,
  },
  zoya: {
    url: (t) => `https://zoya.finance/stocks/${encodeURIComponent(t.toLowerCase())}`,
    parse: parseZoyaVerdict,
    notFoundIsNoVerdict: true,
  },
};

/** Fetch a page's status and just its head: the verdict lives in
 * the meta description, and Musaffa's pages run ~400KB — reading
 * only up to </head> (or 120KB) keeps each check fast. Falls back
 * to a full read when streaming isn't available. */
async function fetchPageHead(url: string): Promise<{ status: number; text: string }> {
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      Accept: "text/html",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return { status: res.status, text: "" };
  const body = res.body as ReadableStream<Uint8Array> | null;
  if (!body || typeof body.getReader !== "function") {
    return { status: res.status, text: await res.text() };
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < 120_000) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.includes("</head>")) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Stream already closed — nothing to cancel.
    }
  }
  return { status: res.status, text };
}

/** One source's own verdict for one ticker, from the meta
 * description of its public ticker page. Returns status 'unknown'
 * with at=null when the fetch itself failed (never checked ≠
 * checked-and-clear), and 'unknown' with at set when the source
 * answered but has no verdict for the ticker. */
async function fetchSourceVerdict(key: SourceKey, ticker: string): Promise<SourceFields> {
  const cache = sourceCaches[key];
  const hit = cache.get(ticker);
  if (hit && Date.now() - hit.at < hit.ttlMs) return hit.data;
  if (Date.now() < sourceBlockedUntil[key]) return { status: "unknown", at: null };
  const cfg = SOURCE_FETCHERS[key];
  let data: SourceFields = { status: "unknown", at: null };
  let ttlMs = SOURCE_FAILURE_TTL_MS;
  try {
    const page = await fetchPageHead(cfg.url(ticker));
    if (page.status === 403 || page.status === 429) {
      // Rate-limited: stop asking this source for a while. The
      // verdict stays un-checked (at null), never a fake answer.
      sourceBlockedUntil[key] = Date.now() + SOURCE_BLOCK_MS;
    } else if (page.status >= 200 && page.status < 300) {
      const status = cfg.parse(metaDescription(page.text), ticker);
      data = { status, at: new Date() };
      ttlMs = status === "unknown" ? SOURCE_NO_VERDICT_TTL_MS : SOURCE_VERDICT_TTL_MS;
    } else if (page.status === 404 && cfg.notFoundIsNoVerdict) {
      // The source has no page for this ticker: checked, no verdict.
      data = { status: "unknown", at: new Date() };
      ttlMs = SOURCE_NO_VERDICT_TTL_MS;
    }
  } catch {
    data = { status: "unknown", at: null };
  }
  cache.set(ticker, { at: Date.now(), ttlMs, data });
  return data;
}

/** A stored verdict is due for a re-check when it was never
 * successfully checked, when a no-verdict check is over a day old
 * (coverage grows; Zoya is intermittently 404 even for covered
 * tickers), or when a real verdict is over a week old. */
function sourceNeedsCheck(f: SourceFields): boolean {
  if (!f.at) return true;
  const age = Date.now() - f.at.getTime();
  return f.status === "unknown" ? age > SOURCE_NO_VERDICT_TTL_MS : age > SOURCE_VERDICT_TTL_MS;
}

function storedSource(s: StoredSourceFields, key: SourceKey): SourceFields {
  switch (key) {
    case "mx":
      return { status: s.mxStatus, at: s.mxAt };
    case "musaffa":
      return { status: s.musaffaStatus, at: s.musaffaAt };
    case "zoya":
      return { status: s.zoyaStatus, at: s.zoyaAt };
  }
}

/** Check whichever of the three sources are due for one ticker —
 * the three fetches run in parallel (different hosts); sources that
 * aren't due keep their stored verdict. */
async function checkHalalSources(ticker: string, prev: StoredSourceFields): Promise<StoredSourceFields> {
  const out: StoredSourceFields = { ...prev };
  await Promise.all(
    HALAL_SOURCES.map(async ({ key }) => {
      const cur = storedSource(prev, key);
      if (!sourceNeedsCheck(cur)) return;
      const fresh = await fetchSourceVerdict(key, ticker);
      // A failed fetch (at null) never erases a stored verdict.
      if (!fresh.at) return;
      if (key === "mx") {
        out.mxStatus = fresh.status;
        out.mxAt = fresh.at;
      } else if (key === "musaffa") {
        out.musaffaStatus = fresh.status;
        out.musaffaAt = fresh.at;
      } else {
        out.zoyaStatus = fresh.status;
        out.zoyaAt = fresh.at;
      }
    }),
  );
  return out;
}

/** One source's verdict in plain words, for reasons and panels. */
function sourceVerdictWord(name: SourceName, status: SourceStatus, at: Date | null): string {
  switch (status) {
    case "compliant":
      return name === "Musaffa" ? "HALAL" : "Shariah Compliant";
    case "not_compliant":
      return name === "Musaffa" ? "NOT HALAL" : "NOT Shariah compliant";
    case "doubtful":
      return "Doubtful";
    default:
      return at ? `no verdict for this stock` : "not checked yet";
  }
}

/** List 2's combined verdict for a row: halal when ANY of the three
 * sources says halal; out when at least one source gives a
 * not-halal / doubtful verdict and none says halal; check when no
 * source has any verdict yet. The reason names every source's own
 * verdict, so the UI never has to guess why a stock is in or out. */
export function list2VerdictFor(s: StoredSourceFields): {
  verdict: "halal" | "out" | "check";
  halalSources: SourceName[];
  reason: string;
} {
  const entries = HALAL_SOURCES.map(({ key, name }) => {
    const f = storedSource(s, key);
    return { name, status: f.status, at: f.at };
  });
  const halalSources = entries.filter((e) => e.status === "compliant").map((e) => e.name);
  const parts = entries.map((e) => `${e.name}: ${sourceVerdictWord(e.name, e.status, e.at)}`);
  if (halalSources.length > 0) {
    return {
      verdict: "halal",
      halalSources,
      reason: `Halal on ${halalSources.join(" + ")} — ${parts.join(" · ")}`,
    };
  }
  if (entries.some((e) => e.status === "not_compliant" || e.status === "doubtful")) {
    return { verdict: "out", halalSources, reason: `Not halal — ${parts.join(" · ")}` };
  }
  const anyChecked = entries.some((e) => e.at != null);
  return {
    verdict: "check",
    halalSources,
    reason: anyChecked
      ? `Not checked as halal yet — ${parts.join(" · ")}`
      : "Not checked on MX, Musaffa or Zoya yet",
  };
}


/** Full-row values for one scan row, as stored in D1. */
function scanRowValues(c: CleanRow) {
  return {
    ticker: c.ticker,
    name: c.name,
    price: c.price,
    change: c.change,
    pctChange: c.pctChange,
    volume: c.volume,
    marketCap: c.marketCap,
    nasdaqPath: c.nasdaqPath,
    sector: c.sector,
    industry: c.industry,
    businessStatus: c.businessStatus,
    businessReason: c.businessReason,
    avgVol: c.avgVol,
    rvol: c.rvol,
    sharesOut: c.sharesOut,
    newsTitle: c.newsTitle,
    newsUrl: c.newsUrl,
    newsAt: c.newsAt,
    mxStatus: c.mxStatus,
    mxAt: c.mxAt,
    musaffaStatus: c.musaffaStatus,
    musaffaAt: c.musaffaAt,
    zoyaStatus: c.zoyaStatus,
    zoyaAt: c.zoyaAt,
  };
}

function scanErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Scan diagnostic (Dec 7): the Worker's logs are not reachable
 * (logpush off, no tail consumer), so a failing scan leaves no
 * trace of WHERE it failed. This records the step + error message
 * in the single-row scan_diag table, readable via getScanDiag.
 * Best-effort and never throws: a diagnostic write must never
 * change the scan's outcome, and it is a single-statement upsert
 * (not the 200-row batch), so it still lands when the batch
 * itself is the failing step. A missing table (migration 0012
 * not applied yet) is silently ignored. */
async function recordScanDiag(db: Db, step: string, error: string): Promise<void> {
  try {
    const detail = error.slice(0, 500);
    await db
      .insert(schema.scanDiag)
      .values({ id: 1, step, error: detail, at: new Date() })
      .onConflictDoUpdate({
        target: schema.scanDiag.id,
        set: { step, error: detail, at: new Date() },
      });
  } catch {
    // Diagnostic only — the scan's own outcome is unaffected.
  }
}

/** D1 batch size cap (Dec 7): a single `db.batch()` carrying ~200
 * row upserts exceeds SQLite/D1's per-batch SQL-variable limit
 * ("D1_ERROR: too many SQL variables") and kills the whole scan at
 * the store step — that is why every scan since Dec 5 failed to
 * store and the snapshot stayed frozen. The limit is ~100 bound
 * variables per batch, and one row upsert carries 47 (24 INSERT
 * values + 23 ON CONFLICT SET values), so at most 2 upserts fit
 * per batch (2 x 47 = 94). Keep every batch at 2 statements and
 * run the chunks sequentially. */
const STORE_BATCH_SIZE = 2;

/** Prune-delete chunk size (Dec 7): a DELETE with a 200-value NOT IN
 * list is 200 variables in one statement — over the same ~100
 * limit — so stale tickers are deleted at most 10 per statement. */
const PRUNE_DELETE_SIZE = 10;

/** Run Drizzle statements through `db.batch()` in small chunks so no
 * single batch can hit D1's per-batch SQL-variable limit. */
async function runBatches(db: Db, statements: BatchItem<"sqlite">[], size = STORE_BATCH_SIZE): Promise<void> {
  for (let i = 0; i < statements.length; i += size) {
    const chunk = statements.slice(i, i + size);
    const [first, ...rest] = chunk;
    if (first) await db.batch([first, ...rest]);
  }
}

/** Delete rows that left the ranking. The old single DELETE with a
 * 200-value NOT IN list blew the same ~100 SQL-variable limit as the
 * upsert batch (200 variables in one statement), so the stale
 * tickers — stored rows not in the new ranking, usually a handful —
 * are computed from the rows actually stored and deleted in small
 * chunks of at most PRUNE_DELETE_SIZE tickers per statement. No
 * delete is issued when nothing is stale. */
async function pruneStaleRows(db: Db, keepTickers: string[]): Promise<void> {
  if (keepTickers.length === 0) return;
  const keep = new Set(keepTickers);
  const existing = await db.select({ ticker: schema.scanRows.ticker }).from(schema.scanRows);
  const stale = existing.map((r) => r.ticker).filter((t) => !keep.has(t));
  const deletes: BatchItem<"sqlite">[] = [];
  for (let i = 0; i < stale.length; i += PRUNE_DELETE_SIZE) {
    const chunk = stale.slice(i, i + PRUNE_DELETE_SIZE);
    deletes.push(db.delete(schema.scanRows).where(inArray(schema.scanRows.ticker, chunk)));
  }
  await runBatches(db, deletes);
}

/** Store a whole snapshot. Upserts — one write per row — instead of the
 * old delete-all + insert-all (~400 writes per scan: 200 deletes +
 * 200 inserts + meta). The old pattern burned D1's free daily row
 * write limit (Dec 4: the limit was already exceeded by midday and
 * every scan failed at this write step with D1_ERROR). Upsert needs
 * a unique index on scan_rows.ticker (migration 0011); until that
 * index exists the upsert throws and we fall back to the old
 * replace-all path so scans keep storing. Rows that left the
 * ranking are deleted (usually a handful). The writes run in small
 * batches (STORE_BATCH_SIZE) — one ~200-statement batch exceeds
 * D1's per-batch SQL-variable limit and fails the whole store. */
async function storeSnapshot(
  db: Db,
  rows: CleanRow[],
  meta: { totalInRange: number; gainersCount: number; source: string },
): Promise<void> {
  const metaValues = {
    id: 1,
    asOf: new Date(),
    totalInRange: meta.totalInRange,
    gainersCount: meta.gainersCount,
    source: meta.source,
  };
  const metaUpsert = db
    .insert(schema.scanMeta)
    .values(metaValues)
    .onConflictDoUpdate({ target: schema.scanMeta.id, set: metaValues });
  try {
    const upserts: BatchItem<"sqlite">[] = rows.map((c) => {
      const { ticker, ...rest } = scanRowValues(c);
      return db
        .insert(schema.scanRows)
        .values({ ticker, ...rest })
        .onConflictDoUpdate({ target: schema.scanRows.ticker, set: rest });
    });
    const keepTickers = rows.map((c) => c.ticker);
    // Meta first, then the row upserts in small chunks, then the
    // prune of rows that left the ranking last — so a partial store
    // is never missing the meta and never drops a row that a later
    // chunk is about to upsert.
    await db.batch([metaUpsert]);
    await runBatches(db, upserts);
    await pruneStaleRows(db, keepTickers);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (/ON CONFLICT|UNIQUE constraint/i.test(msg)) {
      // No unique index on scan_rows.ticker yet (migration 0011 not
      // applied): fall back to replace-all so the scan still stores.
      console.error("[scan] upsert store failed, falling back to replace-all", e);
      await db.batch([db.delete(schema.scanRows)]);
      await db.batch([metaUpsert]);
      await runBatches(
        db,
        rows.map((c) => db.insert(schema.scanRows).values(scanRowValues(c))),
      );
    } else {
      throw e;
    }
  }
}

/** Write back only the rows enrichment actually changed (the
 * enrichment phase's update step). Never throws: a failed
 * enrichment write must not fail the scan — the core snapshot is
 * already stored, so enrichment just waits for the next scan.
 * Chunked like the core store — one big batch would hit D1's
 * per-batch SQL-variable limit the same way. */
async function updateSnapshotRows(db: Db, rows: CleanRow[]): Promise<number> {
  if (rows.length === 0) return 0;
  try {
    const upserts: BatchItem<"sqlite">[] = rows.map((c) => {
      const { ticker, ...rest } = scanRowValues(c);
      return db
        .insert(schema.scanRows)
        .values({ ticker, ...rest })
        .onConflictDoUpdate({ target: schema.scanRows.ticker, set: rest });
    });
    await runBatches(db, upserts);
    return rows.length;
  } catch (e) {
    console.error("[scan] enrichment update failed — core snapshot already stored", e);
    return 0;
  }
}

/** Whether enrichment changed any stored field of a row: only these
 * fields are written back after the enrichment phase, so a scan that
 * re-checks a ticker and gets the same verdicts costs no D1 write.
 * `at` fields compare by timestamp (null = never checked). */
export function enrichmentChanged(core: CleanRow, merged: CleanRow): boolean {
  const at = (d: Date | null) => (d ? d.getTime() : null);
  return (
    core.avgVol !== merged.avgVol ||
    core.rvol !== merged.rvol ||
    core.sharesOut !== merged.sharesOut ||
    core.newsTitle !== merged.newsTitle ||
    core.newsUrl !== merged.newsUrl ||
    at(core.newsAt) !== at(merged.newsAt) ||
    core.mxStatus !== merged.mxStatus ||
    at(core.mxAt) !== at(merged.mxAt) ||
    core.musaffaStatus !== merged.musaffaStatus ||
    at(core.musaffaAt) !== at(merged.musaffaAt) ||
    core.zoyaStatus !== merged.zoyaStatus ||
    at(core.zoyaAt) !== at(merged.zoyaAt)
  );
}

export async function fetchAndStoreScan(ctx: Ctx): Promise<{ totalInRange: number; stored: number }> {
  const startedAt = Date.now();
  const db = ctx.db;
  // Enrichment must finish by this time (20s after scan start, so
  // the final update write still fits the Worker's ~30s budget);
  // the core snapshot below is NOT time-boxed — it must land.
  const enrichDeadline = startedAt + SCAN_ENRICH_DEADLINE_MS;
  const picked = webullRankType(new Date());
  const candidates: WebullRankType[] = [picked, "1d", "preMarket", "afterMarket"].filter(
    (v, i, a) => a.indexOf(v) === i,
  ) as WebullRankType[];

  let usedRank: WebullRankType = picked;
  let ranked: RawRow[] = [];
  let lastError: unknown = null;
  for (const rt of candidates) {
    try {
      const rows = await fetchWebullRanking(rt);
      if (rows.length > ranked.length) {
        ranked = rows;
        usedRank = rt;
      }
      // The session's own list is authoritative once it has real depth;
      // fallbacks only rescue a list that hasn't populated yet.
      if (rows.length >= 10) {
        ranked = rows;
        usedRank = rt;
        break;
      }
    } catch (e) {
      lastError = e;
    }
  }
  if (ranked.length === 0) {
    // Diagnostic (Dec 7): the ranking fetch is the first thing a
    // scan does — if Webull answers nothing for every session type,
    // record it before throwing so the failure is readable in D1.
    const err =
      lastError instanceof Error ? lastError : new Error("Webull Top Gainers returned no rows");
    await recordScanDiag(db, "webull_ranking", scanErrorMessage(err));
    throw err;
  }

  // Business data for the screen. If the screener is unreachable the scan
  // still stores — every row just classifies 'unknown' (never clean).
  let bizMap = new Map<string, BizInfo>();
  try {
    bizMap = await fetchBusinessMap();
  } catch (e) {
    // Diagnostic only: the scan continues on an empty map (every row
    // 'unknown'), so this record is overwritten by the scan's final
    // outcome — it only survives if the scan dies right after this.
    await recordScanDiag(db, "business_map", scanErrorMessage(e));
    bizMap = new Map();
  }

  let overrideRows: (typeof schema.businessOverrides.$inferSelect)[];
  try {
    overrideRows = await db.select().from(schema.businessOverrides);
  } catch (e) {
    await recordScanDiag(db, "d1_reads", scanErrorMessage(e));
    throw e;
  }
  const overrideMap = new Map(overrideRows.map((o) => [o.ticker, { status: o.status, reason: o.reason }]));

  // Webull's ranking is stored WHOLE — Webull's order is kept exactly;
  // nothing is re-sorted and nothing is filtered by price (List 1 has
  // no price rule since Dec 3; List 2's went the same day).
  // totalInRange still counts the $1-$20 names, but only as a
  // stored stat — no list filters on it anymore. The business
  // screen runs per row.
  const totalInRange = ranked.filter((r) => r.price >= 1 && r.price <= 20).length;
  const screened = ranked.slice(0, MAX_STORED_ROWS).map((r) => {
    const biz = bizMap.get(r.ticker) ?? { sector: "", industry: "" };
    const verdict = classifyBusiness(r.ticker, r.name, biz.sector, biz.industry, overrideMap.get(r.ticker));
    return { r, sector: biz.sector, industry: biz.industry, businessStatus: verdict.status, businessReason: verdict.reason };
  });

  // The previous snapshot's halal-source verdicts, loaded BEFORE the
  // pillar enrichment below: List 2's 5 Pillars (inside List 2) needs
  // pillar data for List 2-halal names too, and a name's List 2
  // verdict for THIS scan isn't known until the source checks further
  // down — the previous snapshot's verdict is the honest stand-in
  // (verdicts re-screen about quarterly; a name that turns halal in
  // this scan's source checks gets its pillar data on the next scan,
  // a minute later, and is never shown 5/5 before then).
  let prevRows: (typeof schema.scanRows.$inferSelect)[];
  try {
    prevRows = await db.select().from(schema.scanRows);
  } catch (e) {
    await recordScanDiag(db, "d1_reads", scanErrorMessage(e));
    throw e;
  }
  const prevSourceMap = new Map(
    prevRows.map((r) => [
      r.ticker,
      {
        mxStatus: toSourceStatus(r.mxStatus),
        mxAt: r.mxAt,
        musaffaStatus: toSourceStatus(r.musaffaStatus),
        musaffaAt: r.musaffaAt,
        zoyaStatus: toSourceStatus(r.zoyaStatus),
        zoyaAt: r.zoyaAt,
      } as StoredSourceFields,
    ]),
  );
  // Previous snapshot's headlines, for carry-over when a ticker
  // gets no fresh headline on this scan (past the news cap/budget,
  // or Google answered nothing) — same stand-in rule as the
  // source verdicts above.
  const prevNewsMap = new Map(
    prevRows.map((r) => [
      r.ticker,
      { newsTitle: r.newsTitle, newsUrl: r.newsUrl, newsAt: r.newsAt },
    ]),
  );

  // ---- Phase 1: the core snapshot stores FIRST (Dec 7). ----
  // The ranking + business screen + carried-over enrichment from the
  // previous snapshot (headlines and halal-source verdicts stand
  // until this scan's enrichment refreshes them) are stored NOW,
  // before any slow enrichment runs — so a fresh ranking always
  // lands even if enrichment is cut short by the deadline below.
  // The core rows carry EMPTY_PILLARS (unchecked, never passed);
  // the enrichment phase writes back only the rows it changes.
  const coreRows: CleanRow[] = screened.map((s) => ({
    ticker: s.r.ticker,
    name: s.r.name,
    price: s.r.price,
    change: s.r.change,
    pctChange: s.r.pctChange,
    volume: s.r.volume,
    marketCap: s.r.marketCap,
    nasdaqPath: s.r.nasdaqPath,
    sector: s.sector,
    industry: s.industry,
    businessStatus: s.businessStatus,
    businessReason: s.businessReason,
    ...EMPTY_PILLARS,
    ...(prevNewsMap.get(s.r.ticker) ?? { newsTitle: null, newsUrl: null, newsAt: null }),
    ...(prevSourceMap.get(s.r.ticker) ?? EMPTY_SOURCES),
  }));
  try {
    await storeSnapshot(db, coreRows, { totalInRange, gainersCount: ranked.length, source: usedRank });
  } catch (e) {
    // Diagnostic (Dec 7): the core store is the step that must land —
    // if the 200-row upsert batch fails, this is the record that says so.
    await recordScanDiag(db, "core_store", scanErrorMessage(e));
    throw e;
  }

  try {
    // ---- Phase 2: enrichment, time-boxed to enrichDeadline. ----
    // Every phase below checks the deadline before starting a chunk
    // and races each chunk against it, so the scan can never overrun
    // the Worker's budget again. A cut-short phase just leaves that
    // enrichment for the next scan (5 minutes later) — the fresh
    // ranking is already stored.
    //
    // 5 Pillars enrichment: only $2-$20 names already past the session's
    // gain threshold that pass one of the two halal rules can qualify —
    // business-clean (List 1's rule) or halal on MX / Musaffa / Zoya in
    // the previous snapshot (List 2's rule) — so only they pay for the
    // extra per-ticker fetches (top 30, in Webull's order).
    const gainMin = pillarGainThreshold(usedRank);
    const candidateTickers = new Set(
      screened
        .filter(
          (s) =>
            (s.businessStatus === "clean" ||
              list2VerdictFor(prevSourceMap.get(s.r.ticker) ?? EMPTY_SOURCES).verdict === "halal") &&
            s.r.price >= 2 &&
            s.r.price <= 20 &&
            s.r.pctChange >= gainMin,
        )
        .slice(0, PILLAR_MAX_CANDIDATES)
        .map((s) => s.r.ticker),
    );
    const enrichMap = new Map<string, PillarFields>();
    if (Date.now() < enrichDeadline && candidateTickers.size > 0) {
      // One Promise.all for all candidates (parallel, like before),
      // raced against the deadline: a slow batch is cut off and the
      // candidates that already finished still land in enrichMap.
      await raceDeadline(
        Promise.all(
          screened
            .filter((s) => candidateTickers.has(s.r.ticker))
            .map(async (s) => {
              try {
                enrichMap.set(s.r.ticker, await enrichCandidate(s.r));
              } catch {
                // One candidate's quote/news failure never fails the scan;
                // it keeps EMPTY_PILLARS (unchecked, never passed).
              }
            }),
        ),
        enrichDeadline,
      );
    }

    // News for the whole ranking (Dec 7): every gainer's latest
    // headline, up to 140 per scan in Webull's order — the pillar
    // candidates above already have fresh news from enrichCandidate,
    // this pass covers the rest. Time-boxed (15s) and capped so the
    // scan stays inside the Worker's budget; tickers past the cap or
    // the budget keep the previous snapshot's headline (carried over
    // in the store step below) instead of losing it. fetchLatestNews
    // caches 10 minutes, so a 5-minute scan cadence mostly reuses it.
    const NEWS_MAX_PER_SCAN = 140;
    const NEWS_BUDGET_MS = 15_000;
    const NEWS_CONCURRENCY = 8;
    const newsStartedAt = Date.now();
    const newsMap = new Map<string, { title: string; url: string; at: Date } | null>();
    const newsTargets = screened.filter((s) => !enrichMap.has(s.r.ticker)).slice(0, NEWS_MAX_PER_SCAN);
    for (let i = 0; i < newsTargets.length; i += NEWS_CONCURRENCY) {
      if (Date.now() - newsStartedAt > NEWS_BUDGET_MS || Date.now() > enrichDeadline) break;
      const chunk = newsTargets.slice(i, i + NEWS_CONCURRENCY);
      const done = await raceDeadline(
        Promise.all(
          chunk.map(async (s) => {
            try {
              newsMap.set(s.r.ticker, await fetchLatestNews(s.r.ticker));
            } catch {
              // Keep the previous headline (carried over below).
            }
          }),
        ),
        enrichDeadline,
      );
      if (done === undefined) break;
    }

    // List 2 halal-source enrichment (Dec 3, final rule): EVERY gainer
    // in the ranking is checked against MX, Musaffa and Zoya — List 2
    // has no price rule (its $1-$20 limit was removed Dec 3), and List 2
    // membership depends on nothing else, so no name is skipped for its
    // price, business verdict or any ratio. Checks run in Webull's order
    // (highest % gainers first), one ticker at a time with a pause
    // (the sources rate-limit bursts), capped per scan; the every-
    // minute scan cadence plus the 7-day verdict cache means the
    // whole ranking is covered within a few scans and stays covered.
    // Names beyond the cap keep the previous snapshot's verdicts
    // rather than losing them. (prevSourceMap was loaded above, before
    // the pillar enrichment.)
    const sourceCandidates = screened
      .filter((s) => {
        const prev = prevSourceMap.get(s.r.ticker) ?? EMPTY_SOURCES;
        return HALAL_SOURCES.some(({ key }) => sourceNeedsCheck(storedSource(prev, key)));
      })
      .slice(0, HALAL_MAX_PER_SCAN);
    const sourceMap = new Map<string, StoredSourceFields>();
    // 4 tickers in flight (Dec 4): the old one-at-a-time loop with a
    // 350ms pause took ~2s per ticker (Musaffa alone answers in ~1.6s)
    // — 30 tickers ≈ a minute, past the Worker's response limit, which
    // is why the manual Refresh timed out. Four in flight keeps each
    // source at ~2 req/s with a 200ms pause between chunks, and the
    // 10-min 403/429 backoff in fetchSourceVerdict is untouched. One
    // ticker's failure never fails the scan — its previous verdicts
    // stand and the next scan retries it.
    const HALAL_SCAN_CONCURRENCY = 4;
    for (let i = 0; i < sourceCandidates.length; i += HALAL_SCAN_CONCURRENCY) {
      if (Date.now() > enrichDeadline) break;
      const chunk = sourceCandidates.slice(i, i + HALAL_SCAN_CONCURRENCY);
      const done = await raceDeadline(
        Promise.all(
          chunk.map(async (s) => {
            try {
              sourceMap.set(
                s.r.ticker,
                await checkHalalSources(s.r.ticker, prevSourceMap.get(s.r.ticker) ?? EMPTY_SOURCES),
              );
            } catch {
              // Keep the previous verdicts for this ticker.
            }
          }),
        ),
        enrichDeadline,
      );
      if (done === undefined) break;
      if (i + HALAL_SCAN_CONCURRENCY < sourceCandidates.length) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }

    // Merge enrichment over the core rows (same precedence as before)
    // and write back ONLY the rows enrichment actually changed —
    // a re-check that returns the same verdicts costs no D1 write.
    // Headline precedence: pillar enrichment (freshest) > this scan's
    // news pass > the previous snapshot's headline (already carried
    // into the core row). A fresh "no headline found" never erases a
    // stored one.
    const mergedRows: CleanRow[] = coreRows.map((c) => {
      const enriched = enrichMap.get(c.ticker);
      const fetched = newsMap.get(c.ticker);
      const news =
        enriched?.newsTitle != null
          ? { newsTitle: enriched.newsTitle, newsUrl: enriched.newsUrl, newsAt: enriched.newsAt }
          : fetched != null
            ? { newsTitle: fetched.title, newsUrl: fetched.url, newsAt: fetched.at }
            : { newsTitle: c.newsTitle, newsUrl: c.newsUrl, newsAt: c.newsAt };
      const sources = sourceMap.get(c.ticker) ?? {
        mxStatus: c.mxStatus,
        mxAt: c.mxAt,
        musaffaStatus: c.musaffaStatus,
        musaffaAt: c.musaffaAt,
        zoyaStatus: c.zoyaStatus,
        zoyaAt: c.zoyaAt,
      };
      return {
        ...c,
        ...(enriched ?? EMPTY_PILLARS),
        ...news,
        ...sources,
      };
    });
    const changedRows = mergedRows.filter((m, i) => enrichmentChanged(coreRows[i]!, m));
    await updateSnapshotRows(db, changedRows);
  } catch (e) {
    // Diagnostic (Dec 7): the core snapshot is already stored
    // at this point, so an enrichment failure only costs the
    // fresh pillars/news/verdicts — but it is still recorded.
    await recordScanDiag(db, "enrichment", scanErrorMessage(e));
    throw e;
  }
  // The scan stored a fresh snapshot: record success so the
  // diagnostic distinguishes "ran and stored" from "never ran".
  await recordScanDiag(db, "ok", `stored ${coreRows.length} rows`);
  return { totalInRange, stored: coreRows.length };
}

// ---------- live tick ----------
//
// The Webull-like live path (user, Dec 2: "It doesn't scan instantly
// like in Webull — I want it same"). Webull's app streams its Top
// Gainers; the closest honest equivalent here is a fast poll: re-fetch
// ONLY the Webull ranking (two quick requests, short timeout), re-run
// the business-only screen per row, and return a fresh dashboard
// built IN MEMORY from the fresh ranking + the previous snapshot's
// enrichment — with NO D1 write at all.
//
// Dec 4 root cause (why this matters): the old tick rewrote the
// whole snapshot in D1 on every tick — DELETE scanRows + INSERT 200
// rows + upsert scanMeta, ~201 row-writes per second — which burned
// through D1's free daily row-write limit in hours. Once the limit
// was hit every write failed, the snapshot froze at the last good
// scan, and liveTick threw (silently caught) forever until the limit
// reset at midnight UTC. The full scan (scheduled, every 5 minutes)
// is now the ONLY writer of scanRows/scanMeta; a tick only READS
// the previous snapshot from D1 (reads are cheap and unaffected by
// the write limit) and falls back to the in-memory lastGoodSnapshot
// if that read fails — so the feed stays live even on a day the
// write limit is already exceeded.
//
// Sector / industry come from the in-memory Nasdaq map when it is
// warm, else from the previous snapshot's stored values — business
// types don't change tick to tick. 5 Pillars enrichment (Webull's
// own average volume, shares out, newest headline) is carried over
// per ticker from the previous snapshot: those inputs change slowly
// and the full scan refreshes them — but RVOL is recomputed from
// the FRESH volume against the stored Webull average volume, and
// pillar pass/fail is re-judged at read time, so the screen and
// the pillars genuinely re-run on every tick. A brand-new qualifier
// with no enrichment yet shows unchecked pillars until the next full
// scan — never passed on a guess.
//
// Guards: concurrent ticks share one in-flight fetch, and ticks are
// floored apart so multiple open dashboards can never hammer Webull
// faster than that. The floor is 0.4s (user, Dec 2: "make the
// scanning more faster as possible really fast") — the ranking
// endpoint itself answers in ~0.8-1s, so a tick's own fetch time is
// the real pacing and the floor only stops pile-ups between
// dashboards; if Webull ever answers 429 the floor doubles (up to
// 6s) and decays back toward 0.4s on each success, so the poll backs
// off to the fastest interval that stays stable instead of failing.
let liveTickInFlight: Promise<Snapshot | null> | null = null;
let lastLiveTickAt = 0;
let liveTickMinGapMs = 400;
const LIVE_TICK_MIN_GAP_MS = 400;
const LIVE_TICK_MAX_GAP_MS = 6_000;

/** Build a fresh dashboard snapshot from the live Webull ranking.
 * NEVER writes to D1: it reads the previous snapshot (D1 read, or
 * the in-memory lastGoodSnapshot when D1 can't be read), carries
 * over its enrichment, and returns the new snapshot in memory.
 * Returns null when a tick was skipped by the gap floor and there
 * is no in-memory snapshot to serve — the caller then falls back
 * to reading the stored snapshot from D1. */
async function fetchLiveTick(ctx: Ctx): Promise<Snapshot | null> {
  if (liveTickInFlight) return liveTickInFlight;
  if (Date.now() - lastLiveTickAt < liveTickMinGapMs) return lastGoodSnapshot;
  liveTickInFlight = (async (): Promise<Snapshot | null> => {
    try {
      // First successful rank type only: the session's own list.
      // (The full scan keeps its fallback across rank types; a tick
      // that finds its session list empty just serves the stored
      // snapshot instead of trying every list.)
      const picked = webullRankType(new Date());
      let ranked: RawRow[];
      try {
        ranked = await fetchWebullRanking(picked, 8_000);
      } catch (e) {
        // Rate-limited: widen the floor so the next ticks slow down
        // instead of hammering a throttled endpoint.
        if (e instanceof Error && /returned 429/.test(e.message)) {
          liveTickMinGapMs = Math.min(LIVE_TICK_MAX_GAP_MS, liveTickMinGapMs * 2);
        }
        throw e;
      }
      if (ranked.length === 0) {
        throw new Error("Webull Top Gainers returned no rows");
      }
      const usedRank = picked;
      // Healthy tick: ease the floor back toward the fast 0.4s.
      if (liveTickMinGapMs > LIVE_TICK_MIN_GAP_MS) {
        liveTickMinGapMs = Math.max(LIVE_TICK_MIN_GAP_MS, liveTickMinGapMs / 2);
      }

      const db = ctx.db;
      // Previous snapshot: a D1 READ (cheap; unaffected by the
      // row-write limit). If D1 can't be read, use the in-memory
      // copy held in this isolate — the tick still serves fresh
      // prices either way.
      let prev: Snapshot | null = null;
      try {
        prev = await loadSnapshotFromDb(db);
      } catch {
        prev = lastGoodSnapshot;
      }
      const prevByTicker = new Map((prev?.rows ?? []).map((r) => [r.ticker, r]));
      const overrideMap = new Map(
        (prev?.overrides ?? []).map((o) => [o.ticker, { status: o.status, reason: o.reason }]),
      );
      const bizMap =
        bizCache && Date.now() - bizCache.at < 15 * 60_000 ? bizCache.map : new Map<string, BizInfo>();

      // The whole ranking is kept, unfiltered by price (neither
      // list has a price rule); totalInRange keeps counting the
      // $1-$20 names as a stored stat only — nothing filters on it.
      const totalInRange = ranked.filter((r) => r.price >= 1 && r.price <= 20).length;
      const top: CleanRow[] = ranked.slice(0, MAX_STORED_ROWS).map((r) => {
        const prevRow = prevByTicker.get(r.ticker);
        const biz =
          bizMap.get(r.ticker) ??
          (prevRow ? { sector: prevRow.sector, industry: prevRow.industry } : { sector: "", industry: "" });
        const verdict = classifyBusiness(r.ticker, r.name, biz.sector, biz.industry, overrideMap.get(r.ticker));
        const avgVol = prevRow?.avgVol ?? null;
        return {
          ticker: r.ticker,
          name: r.name,
          price: r.price,
          change: r.change,
          pctChange: r.pctChange,
          volume: r.volume,
          marketCap: r.marketCap,
          nasdaqPath: r.nasdaqPath,
          sector: biz.sector,
          industry: biz.industry,
          businessStatus: verdict.status,
          businessReason: verdict.reason,
          avgVol,
          rvol: avgVol && avgVol > 0 ? r.volume / avgVol : (prevRow?.rvol ?? null),
          sharesOut: prevRow?.sharesOut ?? null,
          newsTitle: prevRow?.newsTitle ?? null,
          newsUrl: prevRow?.newsUrl ?? null,
          newsAt: prevRow?.newsAt ?? null,
          // MX / Musaffa / Zoya verdicts only change when a source
          // re-screens (about quarterly) — ticks carry them over;
          // the full scan refreshes them.
          mxStatus: prevRow ? toSourceStatus(prevRow.mxStatus) : "unknown",
          mxAt: prevRow?.mxAt ?? null,
          musaffaStatus: prevRow ? toSourceStatus(prevRow.musaffaStatus) : "unknown",
          musaffaAt: prevRow?.musaffaAt ?? null,
          zoyaStatus: prevRow ? toSourceStatus(prevRow.zoyaStatus) : "unknown",
          zoyaAt: prevRow?.zoyaAt ?? null,
        };
      });

      const snap: Snapshot = {
        asOf: new Date(),
        // Carry the stored scan's time forward: the client watches
        // this to know a background Refresh landed.
        scanAsOf: prev?.scanAsOf ?? prev?.asOf ?? null,
        totalInRange,
        gainersCount: ranked.length,
        source: usedRank,
        rows: top,
        halalTickers: prev?.halalTickers ?? [],
        starredTickers: prev?.starredTickers ?? [],
        overrides: prev?.overrides ?? [],
      };
      lastGoodSnapshot = snap;
      lastLiveTickAt = Date.now();
      return snap;
    } finally {
      liveTickInFlight = null;
    }
  })();
  return liveTickInFlight;
}

const overrideOut = z.object({
  ticker: z.string(),
  status: z.enum(["clean", "haram"]),
  reason: z.string(),
});

function toBusinessStatus(v: string): BusinessStatus {
  return v === "clean" || v === "haram" ? v : "unknown";
}

// ---------- dashboard snapshot ----------
//
// The snapshot is the unit the UI renders: the stored scan (meta +
// rows) plus the small user tables (halal list, stars, overrides).
// It lives in D1 (written ONLY by the full scan) AND in an in-memory
// copy in this Worker isolate (lastGoodSnapshot), so a live tick can
// still serve fresh prices when D1 is temporarily unreadable — and,
// since Dec 4, when D1's free daily row-write limit is already
// exceeded: a live tick NEVER writes to D1 (see fetchLiveTick), it
// just rebuilds a snapshot in memory from the fresh Webull ranking
// + the previous snapshot's enrichment.
type SnapshotRow = CleanRow;
type Snapshot = {
  asOf: Date | null;
  // When the last FULL scan stored (scanMeta.asOf). Distinct from
  // asOf (the tick's own time): the client watches scanAsOf to know
  // a background Refresh actually landed, since liveTick re-stamps
  // asOf every second.
  scanAsOf: Date | null;
  totalInRange: number;
  gainersCount: number;
  source: string;
  rows: SnapshotRow[];
  halalTickers: string[];
  starredTickers: string[];
  overrides: { ticker: string; status: "clean" | "haram"; reason: string }[];
};

/** Last good snapshot held in this isolate's memory. A live tick
 * refreshes it from the fresh Webull ranking; every dashboard read
 * refreshes it from D1. It is the fallback when D1 can't be read. */
let lastGoodSnapshot: Snapshot | null = null;

/** Read the stored snapshot from D1. Reads only — no writes. */
async function loadSnapshotFromDb(db: Db): Promise<Snapshot> {
  const metaRows = await db.select().from(schema.scanMeta).limit(1);
  const meta = metaRows[0];
  const rows = await db
    .select()
    .from(schema.scanRows)
    .orderBy(asc(schema.scanRows.id))
    .limit(MAX_STORED_ROWS);
  const halal = await db.select().from(schema.halalTickers).orderBy(asc(schema.halalTickers.ticker));
  const stars = await db.select().from(schema.starred);
  const overrides = await db.select().from(schema.businessOverrides).orderBy(asc(schema.businessOverrides.ticker));
  return {
    asOf: meta ? meta.asOf : null,
    scanAsOf: meta ? meta.asOf : null,
    totalInRange: meta?.totalInRange ?? 0,
    gainersCount: meta?.gainersCount ?? 0,
    source: meta?.source ?? "1d",
    rows: rows.map((r) => ({
      ticker: r.ticker,
      name: r.name,
      price: r.price,
      change: r.change,
      pctChange: r.pctChange,
      volume: r.volume,
      marketCap: r.marketCap,
      nasdaqPath: r.nasdaqPath,
      sector: r.sector,
      industry: r.industry,
      businessStatus: toBusinessStatus(r.businessStatus),
      businessReason: r.businessReason,
      avgVol: r.avgVol,
      rvol: r.rvol,
      sharesOut: r.sharesOut,
      newsTitle: r.newsTitle,
      newsUrl: r.newsUrl,
      newsAt: r.newsAt,
      mxStatus: toSourceStatus(r.mxStatus),
      mxAt: r.mxAt,
      musaffaStatus: toSourceStatus(r.musaffaStatus),
      musaffaAt: r.musaffaAt,
      zoyaStatus: toSourceStatus(r.zoyaStatus),
      zoyaAt: r.zoyaAt,
    })),
    halalTickers: halal.map((h) => h.ticker),
    starredTickers: stars.map((st) => st.ticker),
    overrides: overrides.map((o) => ({
      ticker: o.ticker,
      status: o.status as "clean" | "haram",
      reason: o.reason,
    })),
  };
}

/** Render the dashboard JSON from any snapshot — stored (D1) or
 * freshly built in memory by a live tick. Pure computation: no
 * network, no D1 access of any kind. */
function buildDashboardFromSnapshot(snap: Snapshot) {
  lastGoodSnapshot = snap;
  const halalSet = new Set(snap.halalTickers);
  const starSet = new Set(snap.starredTickers);
  const gainThreshold = pillarGainThreshold(snap.source);
  const nowMs = Date.now();
  const overrideMap = new Map(snap.overrides.map((o) => [o.ticker, { status: o.status, reason: o.reason }]));
  const toOut = (r: SnapshotRow): ScanRowOut => {
    const l2 = list2VerdictFor({
      mxStatus: toSourceStatus(r.mxStatus),
      mxAt: r.mxAt,
      musaffaStatus: toSourceStatus(r.musaffaStatus),
      musaffaAt: r.musaffaAt,
      zoyaStatus: toSourceStatus(r.zoyaStatus),
      zoyaAt: r.zoyaAt,
    });
    // READ-TIME RE-SCREEN (user, Dec 7 — the JBS fix): the business
    // verdict is re-run over EVERY stored row on every read from the
    // row's own sector/industry/name + the user's overrides, instead
    // of trusting the verdict stored at scan time. A name whose rule
    // changed after it was stored (JBS: pork processor, stored
    // 'clean' before the meat rule) is filtered out immediately,
    // with no new scan needed. Overrides still win either way.
    const screened = classifyBusiness(r.ticker, r.name, r.sector, r.industry, overrideMap.get(r.ticker));
    const out: ScanRowOut = {
      ticker: r.ticker,
      name: r.name,
      price: r.price,
      change: r.change,
      pctChange: r.pctChange,
      volume: r.volume,
      marketCap: r.marketCap,
      nasdaqUrl: `https://www.nasdaq.com${r.nasdaqPath}`,
      sector: r.sector,
      industry: r.industry,
      businessStatus: screened.status,
      businessReason: screened.reason,
      inHalalList: halalSet.has(r.ticker),
      starred: starSet.has(r.ticker),
      avgVol: r.avgVol,
      rvol: r.rvol,
      sharesOut: r.sharesOut,
      newsTitle: r.newsTitle,
      newsUrl: r.newsUrl,
      newsAt: r.newsAt ? r.newsAt.toISOString() : null,
      newsRating: r.newsTitle ? rateNews(r.newsTitle) : null,
      pillarsPassed: 0,
      mxStatus: toSourceStatus(r.mxStatus),
      mxAt: r.mxAt ? r.mxAt.toISOString() : null,
      musaffaStatus: toSourceStatus(r.musaffaStatus),
      musaffaAt: r.musaffaAt ? r.musaffaAt.toISOString() : null,
      zoyaStatus: toSourceStatus(r.zoyaStatus),
      zoyaAt: r.zoyaAt ? r.zoyaAt.toISOString() : null,
      halalSources: l2.halalSources,
      list2Verdict: l2.verdict,
      list2Reason: l2.reason,
    };
    out.pillarsPassed = countPillars(
      {
        price: out.price,
        pctChange: out.pctChange,
        rvol: out.rvol,
        sharesOut: out.sharesOut,
        newsAtMs: r.newsAt ? r.newsAt.getTime() : null,
      },
      gainThreshold,
      nowMs,
    );
    return out;
  };

  const all = snap.rows.map(toOut);
  const clean = all.filter((r) => r.businessStatus === "clean");
  // The 5 Pillars list: business-clean AND all five pillars passed,
  // still in Webull's ranking order. (The pillar set itself includes
  // the $2-$20 price pillar, so this list is price-bounded by its
  // own rules even though List 1 no longer is.)
  const pillarMovers = clean.filter((r) => r.pillarsPassed === 5);
  // List 2 (Dec 3, final rule): the SAME Webull Top Gainers ranking
  // as List 1, in Webull's order, at EVERY price — List 2's $1-$20
  // rule was removed Dec 3 at the user's direction ("remove the
  // price limit from List 2 only"), so like List 1 it has no price
  // rule at all — a
  // stock is in List 2's main list only when at least one of MX,
  // Musaffa or Zoya calls it halal (list2Verdict 'halal', computed
  // per row from the three sources' own verdicts). Everything else
  // is filtered out of List 2 with its per-source reason: 'out' (a
  // source says not halal / doubtful and none says halal) or
  // 'check' (no source has a verdict for it yet) — an unchecked
  // stock is never shown as halal. The business screen and the old
  // EDGAR ratios play no part in List 2.
  const list2Main = all.filter((r) => r.list2Verdict === "halal");
  const list2Out = all.filter((r) => r.list2Verdict === "out");
  const list2Check = all.filter((r) => r.list2Verdict === "check");
  const list2Filtered = all.filter((r) => r.list2Verdict !== "halal");
  const list2FilteredCount = list2Filtered.length;
  const list2PillarMovers = list2Main.filter((r) => r.pillarsPassed === 5);
  return {
    asOf: snap.asOf ? snap.asOf.toISOString() : null,
    scanAsOf: snap.scanAsOf ? snap.scanAsOf.toISOString() : null,
    sourceLabel: sourceLabelFor(snap.source),
    totalInRange: snap.totalInRange,
    gainersCount: snap.gainersCount,
    cleanCount: clean.length,
    haramCount: all.filter((r) => r.businessStatus === "haram").length,
    unknownCount: all.filter((r) => r.businessStatus === "unknown").length,
    cleanMovers: clean.slice(0, 30),
    gainThreshold,
    pillarCount: pillarMovers.length,
    pillarMovers: pillarMovers.slice(0, 30),
    // Main Webull list: haram-business names are pulled out into their
    // own filtered list below; clean + not-yet-verified stay, badged.
    marketGainers: all.filter((r) => r.businessStatus !== "haram").slice(0, 50),
    haramFiltered: all.filter((r) => r.businessStatus === "haram").slice(0, 50),
    // List 2's view of the same scan (switchable in the UI; List 1
    // above is unchanged).
    list2PassCount: list2Main.length,
    list2CheckCount: list2Check.length,
    list2OutCount: list2Out.length,
    list2FilteredCount,
    list2Gainers: list2Main.slice(0, 50),
    list2Filtered: list2Filtered.slice(0, 50),
    list2PillarCount: list2PillarMovers.length,
    list2PillarMovers: list2PillarMovers.slice(0, 30),
    overrides: snap.overrides,
    halalCount: snap.halalTickers.length,
    halalTickers: snap.halalTickers,
    starredTickers: [...starSet],
    marketOpen: marketOpen(new Date()),
    // True while any Webull ranking session is live (Mon-Fri 4:00 AM-
    // 8:00 PM ET): the client polls liveTick every ~1s in this window
    // and the header shows its LIVE indicator.
    live: inActiveSession(new Date()),
    // True when Webull has rate-limited a recent tick and the server
    // widened its tick floor — the header says updates slowed down
    // instead of claiming the fast cadence.
    liveBackedOff: liveTickMinGapMs > LIVE_TICK_MIN_GAP_MS,
  };
}

async function readDashboard(ctx: Ctx) {
  return buildDashboardFromSnapshot(await loadSnapshotFromDb(ctx.db));
}

const dashboardResponse = z.object({
  asOf: z.string().nullable(),
  scanAsOf: z.string().nullable(),
  sourceLabel: z.string(),
  totalInRange: z.number(),
  gainersCount: z.number(),
  cleanCount: z.number(),
  haramCount: z.number(),
  unknownCount: z.number(),
  cleanMovers: z.array(scanRowOut),
  gainThreshold: z.number(),
  pillarCount: z.number(),
  pillarMovers: z.array(scanRowOut),
  marketGainers: z.array(scanRowOut),
  haramFiltered: z.array(scanRowOut),
  list2PassCount: z.number(),
  list2CheckCount: z.number(),
  list2OutCount: z.number(),
  list2FilteredCount: z.number(),
  list2Gainers: z.array(scanRowOut),
  list2Filtered: z.array(scanRowOut),
  list2PillarCount: z.number(),
  list2PillarMovers: z.array(scanRowOut),
  overrides: z.array(overrideOut),
  halalCount: z.number(),
  halalTickers: z.array(z.string()),
  starredTickers: z.array(z.string()),
  marketOpen: z.boolean(),
  live: z.boolean(),
  liveBackedOff: z.boolean(),
});

const sweepResponse = z.object({
  ok: z.boolean(),
  checkedTickers: z.number(),
  gainersChecked: z.number(),
  list2HalalCount: z.number(),
  list2OutCount: z.number(),
  list2CheckCount: z.number(),
});

// One row of Webull's Options Opportunities equities ranking.
const optionRowOut = z.object({
  ticker: z.string(),
  name: z.string(),
  rank: z.number(),
  price: z.number(),
  change: z.number(),
  pctChange: z.number(),
  volume: z.number(),
  openInterest: z.number(),
  pcRatio: z.number().nullable(),
  businessStatus: z.enum(["clean", "haram", "unknown"]),
  businessReason: z.string(),
  newsTitle: z.string().nullable(),
  newsUrl: z.string().nullable(),
  newsAt: z.string().nullable(),
  newsRating: z.enum(["up", "down", "neutral"]).nullable(),
  halalSources: z.array(z.enum(["MX", "Musaffa", "Zoya"])),
  list2Verdict: z.enum(["halal", "out", "check"]),
  list2Reason: z.string(),
});

const optionsResponse = z.object({
  asOf: z.string().nullable(),
  volAsOf: z.string().nullable(),
  oiAsOf: z.string().nullable(),
  vol: z.array(optionRowOut),
  oi: z.array(optionRowOut),
});


// ---------- Webull detail quote (replaces ctx.tool.finance_ticker) ----------
async function fetchWebullDetail(ticker: string): Promise<{
  name: string | null;
  price: number | null;
  change: number | null;
  changePercent: number | null;
  high: number | null;
  low: number | null;
  week52High: number | null;
  week52Low: number | null;
  marketCap: number | null;
  asOf: string | null;
} | null> {
  try {
    const s = await fetch(
      `https://quotes-gw.webullfintech.com/api/search/pc/tickers?keyword=${encodeURIComponent(ticker)}&pageIndex=1&pageSize=5`,
      { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(10_000) },
    );
    if (!s.ok) return null;
    const sj = (await s.json()) as { data?: { tickerId?: number; symbol?: string; name?: string }[] };
    const hit = (sj.data ?? []).find((d) => (d.symbol ?? "").toUpperCase() === ticker) ?? sj.data?.[0];
    const tickerId = hit?.tickerId;
    if (!tickerId) return null;
    const q = await fetch(
      `https://quotes-gw.webullfintech.com/api/stock/tickerRealTime/getQuote?tickerId=${tickerId}`,
      { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(10_000) },
    );
    if (!q.ok) return null;
    const j = (await q.json()) as Record<string, unknown>;
    const num = (v: unknown): number | null => {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    // Pre-market: Webull's getQuote `close` is the last REGULAR-session
    // price (verified live Dec 4, 2026: EVRL close $0.4592, +4.36%,
    // day range $0.39–$0.47, while the ranking, Nasdaq and the
    // pre-market fields all showed ~$2.01–$2.10, +337–359%). The
    // pre-market price lives in the `p*` fields (pPrice / pChange /
    // pChRatio / pHigh / pLow), so use those while the pre-market
    // session is live (4:00–9:30 AM ET). Regular and after-hours
    // sessions keep the regular `close` fields unchanged.
    const preMarket = webullRankType(new Date()) === "preMarket";
    const pPrice = num(j.pPrice);
    const usePreMarket = preMarket && pPrice != null;
    const price = usePreMarket ? pPrice : num(j.close);
    if (price == null) return null;
    return {
      name: typeof hit?.name === "string" ? hit.name : null,
      price,
      change: usePreMarket ? num(j.pChange) : num(j.change),
      changePercent: usePreMarket
        ? num(j.pChRatio) != null
          ? (num(j.pChRatio) as number) * 100
          : null
        : num(j.changeRatio) != null
          ? (num(j.changeRatio) as number) * 100
          : null,
      high: usePreMarket ? num(j.pHigh) : num(j.high),
      low: usePreMarket ? num(j.pLow) : num(j.low),
      week52High: num(j.fiftyTwoWkHigh),
      week52Low: num(j.fiftyTwoWkLow),
      marketCap: num(j.marketValue),
      asOf: typeof j.tradeTime === "string" ? new Date(j.tradeTime).toISOString() : null,
    };
  } catch {
    return null;
  }
}

// ---------- Webull chart candles (detail-sheet chart, Dec 4) ----------
// Free, no key: Webull's own public chart endpoint — the same free
// quotes-gw source the ranking and quote calls already use.
//   GET https://quotes-gw.webullfintech.com/api/quote/charts/query
//       ?tickerIds=<tickerId>&type=<type>&count=<n>
// NOTE the parameter is `tickerIds` (plural) — `tickerId` singular
// returns 417 "ID cannot be empty". Response is a JSON array; the
// first element's .data is an array of strings, one per candle:
//   "timestamp,open,close,high,low,?,volume,?"   (8 comma fields)
// Field order is time, open, CLOSE, high, low — verified live Dec 4:
// a 1m candle "…,2.490,2.540,2.540,2.490,…" reads open 2.490 /
// close 2.540 / high 2.540 / low 2.490, the only consistent reading
// (the other order would put low above open). Timestamps are unix
// SECONDS. Volume is field index 6.
// Supported base types (verified live Dec 4): m1, m5, s5, s15.
// NOT supported (417 "query type error"): s10, s30, s60 — so 10s
// is built by merging consecutive pairs of s5 candles and 30s by
// merging pairs of s15 candles (open=first.open, close=last.close,
// high=max, low=min, volume=sum).
//
// HISTORY LIMIT — CORRECTION (verified live Dec 4, after the
// first build): without a timestamp the intraday endpoint returns
// only the latest forming candle per request — but WITH
// ?timestamp=<unix-seconds> it returns exactly the candle at that
// timestamp (verified with AMD: different timestamps returned
// different exact candles). So real 10s/15s/30s history IS
// available, one request per bucket — see fetchWebullChart, which
// pages the last 10 minutes (10s: 120 requests of s5, merged in
// pairs; 15s: 40 of s15; 30s: 40 of s15, merged in pairs), cached
// 60s with a cheap tail refresh. Illiquid tickers return the same
// last candle for timestamps after their last trade, so the merge
// dedupes by candle time. If the history fetch fails or returns
// nothing, the client still builds candles live from the
// dashboard's own ~1s price ticks (see ChartPanel), seeded with
// Webull's latest forming candle.
// For 1m/5m the seed history comes from Yahoo Finance's free public
// chart API instead (no key — see fetchYahooMinuteCandles), which
// returns today's full 1m candles; 5m is aggregated from those.
// Pre-market/after-hours: whatever the source returns is passed
// through; no candles are ever invented.

export interface ChartCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const CHART_TIMEFRAMES = ["10s", "15s", "30s", "1m", "5m"] as const;
export type ChartTimeframe = (typeof CHART_TIMEFRAMES)[number];

const CHART_BASE_TYPE: Record<ChartTimeframe, string> = {
  "10s": "s5",
  "15s": "s15",
  "30s": "s15",
  "1m": "m1",
  "5m": "m5",
};
const CHART_MERGE_PAIRS: Record<ChartTimeframe, boolean> = {
  "10s": true,
  "15s": false,
  "30s": true,
  "1m": false,
  "5m": false,
};
const CHART_TF_SECONDS: Record<ChartTimeframe, number> = {
  "10s": 10,
  "15s": 15,
  "30s": 30,
  "1m": 60,
  "5m": 300,
};

const WEBULL_CHART_URL = "https://quotes-gw.webullfintech.com/api/quote/charts/query";
// History cache TTL (Dec 4): sub-minute history is expensive to
// rebuild (up to 120 timestamp-paged requests), so a fetched history
// is served for 60s; the client's live ticks keep the forming
// candle moving in between, and the tail refresh (below) only
// re-fetches the newest buckets.
const CHART_HISTORY_CACHE_TTL_MS = 60_000;
const CHART_HISTORY_MINUTES = 10;
const CHART_HISTORY_CONCURRENCY = 4;
const chartCache = new Map<string, { at: number; candles: ChartCandle[] }>();

// TickerIds never change; cache them per isolate so every chart
// refetch doesn't re-run the Webull search.
const tickerIdCache = new Map<string, number>();

/** Base-candle timestamps to fetch for the last N minutes, oldest
 * first. For merged timeframes (10s from s5, 30s from s15) each
 * target bucket contributes its two base stamps, so the merged
 * candles land exactly on the target period and match the client's
 * live buckets. Future stamps are dropped. Pure — unit-tested. */
export function historyBaseStamps(
  nowSec: number,
  tfSeconds: number,
  baseSeconds: number,
  minutesBack = CHART_HISTORY_MINUTES,
): number[] {
  const end = Math.floor(nowSec / tfSeconds) * tfSeconds;
  const targets = Math.floor((minutesBack * 60) / tfSeconds);
  const stamps: number[] = [];
  for (let i = targets - 1; i >= 0; i--) {
    const t = end - i * tfSeconds;
    stamps.push(t);
    if (baseSeconds < tfSeconds) stamps.push(t + baseSeconds);
  }
  return stamps.filter((ts) => ts <= nowSec).sort((a, b) => a - b);
}

/** Merge candle lists by time (incoming wins), sorted ascending.
 * Pure — unit-tested. */
export function mergeCandleLists(existing: ChartCandle[], incoming: ChartCandle[]): ChartCandle[] {
  const byTime = new Map<number, ChartCandle>();
  for (const c of existing) byTime.set(c.time, c);
  for (const c of incoming) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** Group base candles into target buckets (10s from s5, 30s from
 * s15), aligned to the target period so they match the client's
 * live buckets. A target bucket with no base candle is skipped (a
 * gap — honest for illiquid tickers). Pure — unit-tested. */
export function mergeBaseCandlesInto(base: ChartCandle[], tfSeconds: number): ChartCandle[] {
  const byBucket = new Map<number, ChartCandle>();
  for (const c of base) {
    const bucket = Math.floor(c.time / tfSeconds) * tfSeconds;
    const cur = byBucket.get(bucket);
    if (!cur) {
      byBucket.set(bucket, {
        time: bucket,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      });
    } else {
      // Base candles arrive time-sorted; later ones close the bucket.
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume += c.volume;
    }
  }
  return [...byBucket.values()].sort((a, b) => a.time - b.time);
}

/** One Webull candle at one timestamp (timestamp paging, verified
 * live Dec 4: count=1 & timestamp=<unix-seconds> returns exactly
 * the candle at that timestamp; without timestamp it returns only
 * the latest candle). Null when the bucket has no candle yet or
 * the request fails (after one retry) — callers skip it. */
async function fetchWebullCandleAt(
  tickerId: number,
  baseType: string,
  ts: number,
  attempt = 0,
): Promise<ChartCandle | null> {
  try {
    const res = await fetch(
      `${WEBULL_CHART_URL}?tickerIds=${tickerId}&type=${baseType}&count=1&timestamp=${ts}`,
      { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(5_000) },
    );
    if (!res.ok) throw new Error(`Webull chart ${res.status}`);
    const json = (await res.json()) as unknown;
    const candles = parseWebullChartData(json);
    return candles[0] ?? null;
  } catch {
    if (attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return fetchWebullCandleAt(tickerId, baseType, ts, 1);
    }
    return null;
  }
}

/** Fetch base candles for a list of bucket timestamps, 4 in
 * flight. Per-bucket failures are skipped — never fail the whole
 * chart. (Webull drops connections on big bursts — 12-way saw
 * RemoteDisconnected, 4-way saw 1 failure in 12 — hence the
 * modest concurrency plus one retry per bucket.) */
async function fetchWebullBuckets(
  tickerId: number,
  baseType: string,
  stamps: number[],
): Promise<ChartCandle[]> {
  const out: ChartCandle[] = [];
  for (let i = 0; i < stamps.length; i += CHART_HISTORY_CONCURRENCY) {
    const chunk = stamps.slice(i, i + CHART_HISTORY_CONCURRENCY);
    const settled = await Promise.allSettled(chunk.map((ts) => fetchWebullCandleAt(tickerId, baseType, ts)));
    for (const s of settled) {
      if (s.status === "fulfilled" && s.value) out.push(s.value);
    }
    if (i + CHART_HISTORY_CONCURRENCY < stamps.length) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  out.sort((a, b) => a.time - b.time);
  return mergeCandleLists([], out);
}

/** Parse Webull's chart .data strings into ascending candles. Pure — unit-tested. */
export function parseWebullChartData(data: unknown): ChartCandle[] {
  if (!Array.isArray(data)) return [];
  const candles: ChartCandle[] = [];
  for (const item of data) {
    const rows = (item as { data?: unknown } | null)?.data;
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (typeof row !== "string") continue;
      const f = row.split(",");
      if (f.length < 7) continue;
      const time = Number(f[0]);
      const open = Number(f[1]);
      const close = Number(f[2]);
      const high = Number(f[3]);
      const low = Number(f[4]);
      const volume = Number(f[6]);
      if (![time, open, close, high, low].every(Number.isFinite)) continue;
      if (time <= 0 || open <= 0 || close <= 0 || high <= 0 || low <= 0) continue;
      candles.push({
        time,
        open,
        high,
        low,
        close,
        volume: Number.isFinite(volume) && volume > 0 ? volume : 0,
      });
    }
  }
  candles.sort((a, b) => a.time - b.time);
  // Dedupe by time (keep the last — the freshest).
  const out: ChartCandle[] = [];
  for (const c of candles) {
    const last = out[out.length - 1];
    if (last && last.time === c.time) out[out.length - 1] = c;
    else out.push(c);
  }
  return out;
}

/** Merge consecutive candle pairs into one (10s from s5, 30s from s15). Pure — unit-tested. */
export function mergeCandlePairs(candles: ChartCandle[]): ChartCandle[] {
  const out: ChartCandle[] = [];
  for (let i = 0; i < candles.length; i += 2) {
    const a = candles[i];
    if (!a) break;
    const b = candles[i + 1];
    if (!b) {
      out.push(a);
      break;
    }
    out.push({
      time: a.time,
      open: a.open,
      close: b.close,
      high: Math.max(a.high, b.high),
      low: Math.min(a.low, b.low),
      volume: a.volume + b.volume,
    });
  }
  return out;
}

async function fetchWebullTickerId(ticker: string): Promise<number | null> {
  const cachedId = tickerIdCache.get(ticker);
  if (cachedId !== undefined) return cachedId;
  try {
    const s = await fetch(
      `https://quotes-gw.webullfintech.com/api/search/pc/tickers?keyword=${encodeURIComponent(ticker)}&pageIndex=1&pageSize=5`,
      { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(10_000) },
    );
    if (!s.ok) return null;
    const sj = (await s.json()) as { data?: { tickerId?: number; symbol?: string }[] };
    const hit = (sj.data ?? []).find((d) => (d.symbol ?? "").toUpperCase() === ticker) ?? sj.data?.[0];
    const id = hit?.tickerId ?? null;
    if (id) tickerIdCache.set(ticker, id);
    return id;
  } catch {
    return null;
  }
}

// Sub-minute history via Webull timestamp paging (Dec 4): the
// chart endpoint returns exactly the candle at
// ?tickerIds=<id>&type=s5|s15&count=1&timestamp=<unix-seconds> —
// verified live Dec 4 with AMD (different timestamps returned
// different exact candles). Without a timestamp it returns only
// the latest candle, which is why the first build had no history.
// 10s = s5 buckets merged in pairs (120 requests), 15s = s15
// buckets (40), 30s = s15 buckets merged in pairs (40), all for
// the last 10 minutes. History is cached 60s; on cache expiry only
// the newest buckets are re-fetched and merged into the cached
// array, so the chart's 5s refetch does NOT re-fire 120 requests.
// If the history fetch fails or returns nothing, the caller gets
// the cached candles (or []) and the chart falls back to its
// live-tick accumulation — never a crash or blank chart.
async function fetchWebullChart(ticker: string, timeframe: ChartTimeframe): Promise<ChartCandle[]> {
  const key = `${ticker}:${timeframe}`;
  const cached = chartCache.get(key);
  const nowSec = Math.floor(Date.now() / 1000);
  const baseType = CHART_BASE_TYPE[timeframe];
  const baseSeconds = baseType === "s5" ? 5 : 15;
  const tfSeconds = CHART_TF_SECONDS[timeframe];
  const merged = CHART_MERGE_PAIRS[timeframe];
  const toTimeframe = (base: ChartCandle[]): ChartCandle[] =>
    merged ? mergeBaseCandlesInto(base, tfSeconds) : base;
  try {
    const tickerId = await fetchWebullTickerId(ticker);
    if (!tickerId) return cached?.candles ?? [];
    if (cached && Date.now() - cached.at < CHART_HISTORY_CACHE_TTL_MS) return cached.candles;
    let candles: ChartCandle[];
    if (cached) {
      // Tail refresh: only the newest buckets (last ~1 minute),
      // merged into the cached history; candles older than 10
      // minutes are dropped.
      const tailBase = await fetchWebullBuckets(
        tickerId,
        baseType,
        historyBaseStamps(nowSec, tfSeconds, baseSeconds, 1),
      );
      const cutoff = nowSec - CHART_HISTORY_MINUTES * 60;
      candles = mergeCandleLists(
        cached.candles.filter((c) => c.time >= cutoff),
        toTimeframe(tailBase),
      );
    } else {
      // Full history: the last 10 minutes, one request per bucket.
      const base = await fetchWebullBuckets(
        tickerId,
        baseType,
        historyBaseStamps(nowSec, tfSeconds, baseSeconds),
      );
      candles = toTimeframe(base);
    }
    chartCache.set(key, { at: Date.now(), candles });
    return candles;
  } catch {
    // A chart failure must never take down the detail sheet: the
    // client shows "No chart data yet" and retries on its next tick.
    return cached?.candles ?? [];
  }
}

// ---------- Yahoo Finance 1m history (detail-sheet chart seed, Dec 4) ----------
// Free public chart API, no key: today's 1m candles (pre-market
// included) for the 1m/5m timeframes, because Webull's intraday
// endpoint returns only the latest candle (see above). Tried live
// Dec 4: query1 returns ~375 candles for AAPL on a trading day.
// Falls back to query2 on failure; any failure returns [] — the
// client then builds candles live from ticks only.

const yahooCache = new Map<string, { at: number; candles: ChartCandle[] }>();
const YAHOO_CACHE_TTL_MS = 10_000;

/** Parse Yahoo's v8 chart JSON into ascending 1m candles. Pure — unit-tested. */
export function parseYahooChartData(json: unknown): ChartCandle[] {
  const result = (json as { chart?: { result?: unknown } } | null)?.chart?.result;
  const first = Array.isArray(result) ? result[0] : undefined;
  const timestamps = (first as { timestamp?: unknown } | undefined)?.timestamp;
  const quote = (first as { indicators?: { quote?: unknown } } | undefined)?.indicators?.quote;
  const q0 = Array.isArray(quote) ? quote[0] : undefined;
  if (!Array.isArray(timestamps) || !q0 || typeof q0 !== "object") return [];
  const rec = q0 as Record<string, unknown>;
  const opens = Array.isArray(rec.open) ? (rec.open as unknown[]) : [];
  const highs = Array.isArray(rec.high) ? (rec.high as unknown[]) : [];
  const lows = Array.isArray(rec.low) ? (rec.low as unknown[]) : [];
  const closes = Array.isArray(rec.close) ? (rec.close as unknown[]) : [];
  const volumes = Array.isArray(rec.volume) ? (rec.volume as unknown[]) : [];
  const candles: ChartCandle[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const time = Number(timestamps[i]);
    const open = Number(opens[i]);
    const high = Number(highs[i]);
    const low = Number(lows[i]);
    const close = Number(closes[i]);
    const volume = Number(volumes[i]);
    // Minutes with no trades come back null — skip them, never invent.
    if (![time, open, high, low, close].every(Number.isFinite)) continue;
    if (time <= 0 || open <= 0 || close <= 0 || high <= 0 || low <= 0) continue;
    candles.push({
      time,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) && volume > 0 ? volume : 0,
    });
  }
  candles.sort((a, b) => a.time - b.time);
  return candles;
}

async function fetchYahooMinuteCandles(ticker: string): Promise<ChartCandle[]> {
  const cached = yahooCache.get(ticker);
  if (cached && Date.now() - cached.at < YAHOO_CACHE_TTL_MS) return cached.candles;
  const url = (host: string) =>
    `https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1m&range=1d&includePrePost=true`;
  for (const host of ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]) {
    try {
      const res = await fetch(url(host), {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as unknown;
      const candles = parseYahooChartData(json);
      if (candles.length > 0) {
        yahooCache.set(ticker, { at: Date.now(), candles });
        return candles;
      }
    } catch {
      // Try the next host.
    }
  }
  return [];
}

/** Aggregate 1m candles into wider buckets (5m = 300s). Pure — unit-tested. */
export function aggregateCandles(candles: ChartCandle[], seconds: number): ChartCandle[] {
  const out: ChartCandle[] = [];
  for (const c of candles) {
    const bucket = Math.floor(c.time / seconds) * seconds;
    const last = out[out.length - 1];
    if (last && last.time === bucket) {
      last.close = c.close;
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.volume += c.volume;
    } else {
      out.push({ time: bucket, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });
    }
  }
  return out;
}

// ---------- background scan + sweep (Dec 4) ----------

/** The stored snapshot's time (scanMeta.asOf), for the manual
 * Refresh response baseline. Cheap D1 read; null when unreadable. */
async function readScanAsOf(ctx: Ctx): Promise<string | null> {
  try {
    const metaRows = await ctx.db.select().from(schema.scanMeta).limit(1);
    const meta = metaRows[0];
    return meta ? meta.asOf.toISOString() : null;
  } catch {
    return null;
  }
}

/** Full-coverage halal pass over the stored ranking (the loop
 * behind runHalalSweep, shared with the manual Refresh background
 * job). Only tickers with a due source are checked; a ticker whose
 * fresh verdicts equal the stored ones is NOT rewritten (saves D1
 * row-writes — verdicts last 7 days, so most re-checks are
 * no-ops). Time-boxed: stops when the budget is spent — the pass
 * is resumable, since only due tickers are picked up next time. */
async function runSweepPass(
  ctx: Ctx,
  budgetMs: number,
): Promise<{ checkedTickers: number; gainersChecked: number }> {
  const startedAt = Date.now();
  const db = ctx.db;
  const rows = await db
    .select()
    .from(schema.scanRows)
    .orderBy(asc(schema.scanRows.id))
    .limit(MAX_STORED_ROWS);
  let checkedTickers = 0;
  // Four tickers in flight: each source still sees only ~2 req/s
  // (Musaffa's own ~1.6s response is the pacing), and a 403/429
  // blocks that source for 10 minutes with its tickers left honestly
  // unchecked (see fetchSourceVerdict).
  const SWEEP_CONCURRENCY = 4;
  for (let i = 0; i < rows.length; i += SWEEP_CONCURRENCY) {
    if (Date.now() - startedAt > budgetMs) break;
    const chunk = rows.slice(i, i + SWEEP_CONCURRENCY);
    await Promise.allSettled(
      chunk.map(async (row) => {
        const prev: StoredSourceFields = {
          mxStatus: toSourceStatus(row.mxStatus),
          mxAt: row.mxAt,
          musaffaStatus: toSourceStatus(row.musaffaStatus),
          musaffaAt: row.musaffaAt,
          zoyaStatus: toSourceStatus(row.zoyaStatus),
          zoyaAt: row.zoyaAt,
        };
        if (!HALAL_SOURCES.some(({ key }) => sourceNeedsCheck(storedSource(prev, key)))) return;
        let fresh: StoredSourceFields;
        try {
          fresh = await checkHalalSources(row.ticker, prev);
        } catch {
          return;
        }
        // Skip the write when nothing changed.
        if (
          fresh.mxStatus === prev.mxStatus &&
          fresh.musaffaStatus === prev.musaffaStatus &&
          fresh.zoyaStatus === prev.zoyaStatus &&
          String(fresh.mxAt) === String(prev.mxAt) &&
          String(fresh.musaffaAt) === String(prev.musaffaAt) &&
          String(fresh.zoyaAt) === String(prev.zoyaAt)
        ) {
          return;
        }
        await db
          .update(schema.scanRows)
          .set({
            mxStatus: fresh.mxStatus,
            mxAt: fresh.mxAt,
            musaffaStatus: fresh.musaffaStatus,
            musaffaAt: fresh.musaffaAt,
            zoyaStatus: fresh.zoyaStatus,
            zoyaAt: fresh.zoyaAt,
          })
          .where(eq(schema.scanRows.ticker, row.ticker));
        checkedTickers++;
      }),
    );
    if (i + SWEEP_CONCURRENCY < rows.length) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  return { checkedTickers, gainersChecked: rows.length };
}

// Manual Refresh background job (Dec 4): the old inline scan took
// ~60s and timed out, showing "Refresh failed" while the feed was
// fine. The scan now runs via ctx.waitUntil and the response
// returns in ~1s; the client watches scanAsOf for it landing.
// At most one background scan runs per isolate — extra taps just
// report "already running".
let backgroundScanInFlight = false;

async function runManualScanInBackground(ctx: Ctx): Promise<void> {
  const startedAt = Date.now();
  try {
    try {
      await fetchAndStoreScan(ctx);
    } catch (e) {
      // A failed background scan is silent: the last good snapshot
      // stays, liveTick keeps flowing, the button just stops
      // spinning (the client times out "Scanning…" after 90s).
      console.error("[refresh] background scan failed", e);
    }
    // Sweep pass afterwards, time-boxed to the Worker's ~30s budget
    // so the whole background job fits: List 2 coverage actually
    // grows on every manual Refresh instead of stalling at the
    // per-scan cap.
    const leftMs = 25_000 - (Date.now() - startedAt);
    if (leftMs > 3_000) {
      try {
        await runSweepPass(ctx, leftMs);
      } catch (e) {
        console.error("[refresh] background sweep failed", e);
      }
    }
  } finally {
    backgroundScanInFlight = false;
  }
}

// ---------- Options Opportunities (Dec 6-7) ----------

/** Build the Options Opportunities response: both equities rankings
 * (Vol + OI, pages 1-2 = up to 100 each), every ranked ticker, each
 * row screened the same way as the main lists — the business-only
 * screen from the Nasdaq map + the user's overrides, and the List 2
 * verdict from the stored MX / Musaffa / Zoya verdicts for that
 * ticker. A ticker outside the stored Top Gainers ranking has no
 * stored verdicts and reads "check", never halal. Headlines come
 * from the stored scan the same way. A read, not a mutation: no D1
 * writes. One rank fetch failing returns that list empty rather
 * than failing the whole call. */
async function fetchOptionsDashboard(ctx: Ctx): Promise<z.infer<typeof optionsResponse>> {
  const db = ctx.db;
  const [overrideRows, storedRows] = await Promise.all([
    db.select().from(schema.businessOverrides),
    db.select().from(schema.scanRows).limit(MAX_STORED_ROWS),
  ]);
  const overrideMap = new Map(overrideRows.map((o) => [o.ticker, { status: o.status, reason: o.reason }]));
  const storedByTicker = new Map(storedRows.map((r) => [r.ticker, r]));
  let bizMap = new Map<string, BizInfo>();
  try {
    bizMap = await fetchBusinessMap();
  } catch {
    bizMap = new Map();
  }
  const toRows = (entries: OptionRankEntry[]): z.infer<typeof optionRowOut>[] =>
    entries.map((e, i) => {
      const stored = storedByTicker.get(e.symbol);
      const biz = bizMap.get(e.symbol) ?? { sector: stored?.sector ?? "", industry: stored?.industry ?? "" };
      const verdict = classifyBusiness(e.symbol, e.name, biz.sector, biz.industry, overrideMap.get(e.symbol));
      const sources: StoredSourceFields = stored
        ? {
            mxStatus: toSourceStatus(stored.mxStatus),
            mxAt: stored.mxAt,
            musaffaStatus: toSourceStatus(stored.musaffaStatus),
            musaffaAt: stored.musaffaAt,
            zoyaStatus: toSourceStatus(stored.zoyaStatus),
            zoyaAt: stored.zoyaAt,
          }
        : EMPTY_SOURCES;
      const l2 = list2VerdictFor(sources);
      return {
        ticker: e.symbol,
        name: e.name,
        rank: i + 1,
        price: e.price,
        change: e.change,
        pctChange: e.pctChange,
        volume: e.volume,
        openInterest: e.openInterest,
        pcRatio: e.pcRatio,
        businessStatus: verdict.status,
        businessReason: verdict.reason,
        newsTitle: stored?.newsTitle ?? null,
        newsUrl: stored?.newsUrl ?? null,
        newsAt: stored?.newsAt ? stored.newsAt.toISOString() : null,
        newsRating: stored?.newsTitle ? rateNews(stored.newsTitle) : null,
        halalSources: l2.halalSources,
        list2Verdict: l2.verdict,
        list2Reason: l2.reason,
      };
    });
  const fetchRank = async (rankType: OptionRankType) => {
    const pages = await Promise.allSettled([
      fetchWebullOptionRank(rankType, 1),
      fetchWebullOptionRank(rankType, 2),
    ]);
    const seen = new Set<string>();
    const entries: OptionRankEntry[] = [];
    let latest: number | null = null;
    for (const p of pages) {
      if (p.status !== "fulfilled") continue;
      if (p.value.latestUpdateTime != null) {
        latest = latest == null ? p.value.latestUpdateTime : Math.max(latest, p.value.latestUpdateTime);
      }
      for (const e of p.value.entries) {
        if (seen.has(e.symbol)) continue;
        seen.add(e.symbol);
        entries.push(e);
      }
    }
    return { entries, latestUpdateTime: latest };
  };
  const [vol, oi] = await Promise.all([fetchRank("totalVolume"), fetchRank("totalPosition")]);
  return {
    asOf: new Date().toISOString(),
    volAsOf: vol.latestUpdateTime != null ? new Date(vol.latestUpdateTime).toISOString() : null,
    oiAsOf: oi.latestUpdateTime != null ? new Date(oi.latestUpdateTime).toISOString() : null,
    vol: toRows(vol.entries),
    oi: toRows(oi.entries),
  };
}

// ---------- actions ----------

// Plain action table (replaces the Muse defineAction() wrapper).
// Each entry keeps its original zod request/response schemas; the
// Worker entrypoint (index.ts) validates both ends with them.
export type ActionDef = {
  description: string;
  request: z.ZodTypeAny;
  response: z.ZodTypeAny;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (ctx: Ctx, args: any) => Promise<unknown>;
};
export const Actions: Record<string, ActionDef> = {
  getDashboard: ({
    description:
      "Returns the dashboard instantly from the stored snapshot: Webull's full Top Gainers ranking screened three switchable ways — List 1 by the business-only halal rule with NO price limit (sub-$1 and $20+ names included), List 2 by the user's final rule: the same ranking at every price (no price limit), where a stock is halal when ANY of Muslim Xchange, Musaffa or Zoya calls it halal on its own public ticker page (any one of the three is enough; each row carries all three verdicts, which sources said halal, and the combined verdict — halal / not halal / not checked yet; a stock no source calls halal is in List 2's filtered-out with the per-source reasons, never shown as halal) — and the 5 Pillars list (business-clean names also passing price $2-$20, gain +10% / +2% pre-market, relative volume 5x Webull's own average volume, float under 10M shares, and a headline fresher than 4 hours). List 1 and List 2 each come with their filtered-out names with reasons. Freshness comes from the client's liveTick poll (a fresh Webull fetch every ~1 second while the page is open in a live session), backed by the every-minute scheduled full scan, so this read never waits on Webull; it only runs a scan itself when there is no snapshot yet or the snapshot is over 10 minutes old in an active session (a safety net if the schedule ever stalls).",
    request: z.object({}),
    response: dashboardResponse,
    async handler(ctx): Promise<z.infer<typeof dashboardResponse>> {
      const db = ctx.db;
      const metaRows = await db.select().from(schema.scanMeta).limit(1);
      const meta = metaRows[0];
      const now = new Date();
      // Instant-on-open (user, Dec 2: "I want the scan to be instant,
      // no delay at all"): a stored snapshot is served as-is, with no
      // blocking Webull fetch — the 1-minute schedule and the client's
      // scan-on-open keep it current. The blocking scan remains only
      // as a safety net: no snapshot at all, or one older than
      // 10 minutes during an active session / 15 minutes otherwise.
      const budgetMs = inActiveSession(now) ? 10 * 60_000 : 15 * 60_000;
      const stale = !meta || now.getTime() - meta.asOf.getTime() > budgetMs;
      if (stale) {
        try {
          await fetchAndStoreScan(ctx);
        } catch {
          // Keep serving the last good snapshot (labeled with its asOf);
          // with no snapshot at all the UI shows its honest empty state.
        }
      }
      return readDashboard(ctx);
    },
  }),

  liveTick: ({
    description:
      "The Webull-like live update: re-fetches Webull's Top Gainers ranking right now (fast path — ranking only, business screen re-run from the cached Nasdaq business map, 5 Pillars enrichment carried over with RVOL recomputed from the fresh volume) and returns the full dashboard built IN MEMORY from that fresh ranking — NO D1 write on a tick (since Dec 4: the old tick rewrote the whole snapshot in D1 every second and burned through D1's free daily row-write limit, freezing the feed; only the scheduled full scan writes now). No price filter — neither List 1 nor List 2 has a price rule. The client polls this every ~1 second while the page is open during a live session (Mon-Fri 4:00 AM-8:00 PM ET); outside that window it just returns the stored dashboard. If Webull doesn't answer, the last good snapshot is returned with its real asOf so the page shows the delay honestly instead of blanking.",
    request: z.object({}),
    response: dashboardResponse,
    async handler(ctx): Promise<z.infer<typeof dashboardResponse>> {
      if (inActiveSession(new Date())) {
        try {
          const snap = await fetchLiveTick(ctx);
          if (snap) return buildDashboardFromSnapshot(snap);
        } catch {
          // Fall through to the stored snapshot below.
        }
      }
      try {
        return readDashboard(ctx);
      } catch (e) {
        // D1 unreadable too: serve the last good snapshot held in
        // this isolate's memory rather than failing outright.
        if (lastGoodSnapshot) return buildDashboardFromSnapshot(lastGoodSnapshot);
        throw e;
      }
    },
  }),

  refreshScan: ({
    description:
      "Re-fetches Webull's Top Gainers ranking (session-aware: pre-market / today / after-hours), re-runs the business-only halal screen, and stores a fresh full-ranking snapshot in Webull's order (no price filter at store time or read time — neither List 1 nor List 2 has a price rule). A schedule runs it every 5 minutes so the snapshot stays fresh through market hours (weekdays 9:30 AM-4:00 PM ET), and the dashboard also fires it the moment it opens; scheduled runs outside 4:00 AM-8:00 PM ET on weekdays are skipped.",
    request: z.object({
      source: z.enum(["manual", "scheduled"]).default("manual"),
    }),
    response: z.object({
      ok: z.boolean(),
      skipped: z.boolean(),
      // Manual refreshes are non-blocking: `started` means a
      // background scan is running; `asOf` is the stored scan's time
      // at tap time, the client's baseline for watching it land.
      started: z.boolean(),
      totalInRange: z.number(),
      stored: z.number(),
      asOf: z.string().nullable(),
    }),
    async handler(ctx, args) {
      if (args.source === "scheduled" && !inRefreshWindow(new Date())) {
        return { ok: true, skipped: true, started: false, totalInRange: 0, stored: 0, asOf: null };
      }
      if (args.source === "manual") {
        // Non-blocking (Dec 4): the old inline scan took ~60s and
        // timed out, showing "Refresh failed" while the feed itself
        // was fine. The scan now runs in the background via
        // waitUntil and this returns in ~1s; the client watches
        // scanAsOf for it landing (liveTick picks it up ~1s after
        // it stores).
        if (!ctx.waitUntil) {
          // No waitUntil (local dev / tests): old awaited path.
          const r = await fetchAndStoreScan(ctx);
          return {
            ok: true,
            skipped: false,
            started: false,
            totalInRange: r.totalInRange,
            stored: r.stored,
            asOf: await readScanAsOf(ctx),
          };
        }
        // Claim the background slot synchronously, before any await,
        // so two concurrent taps can't both start a scan.
        if (backgroundScanInFlight) {
          return {
            ok: true,
            skipped: false,
            started: false,
            totalInRange: 0,
            stored: 0,
            asOf: await readScanAsOf(ctx),
          };
        }
        backgroundScanInFlight = true;
        const beforeAsOf = await readScanAsOf(ctx);
        ctx.waitUntil(runManualScanInBackground(ctx));
        return { ok: true, skipped: false, started: true, totalInRange: 0, stored: 0, asOf: beforeAsOf };
      }
      const r = await fetchAndStoreScan(ctx);
      return {
        ok: true,
        skipped: false,
        started: false,
        totalInRange: r.totalInRange,
        stored: r.stored,
        asOf: await readScanAsOf(ctx),
      };
    },
  }),

  runHalalSweep: ({
    description:
      "Runs a fresh full scan, then checks EVERY stock in the stored Webull Top Gainers ranking (all prices — List 2 has no price limit) against all three halal sources (Muslim Xchange, Musaffa, Zoya), highest gainers first, until every name has a current verdict from each source — the full-coverage pass behind List 2 (the per-scan cap in the regular scan only covers the first 30 due names). Four tickers in flight with a pause between chunks so the sources don't rate-limit; a source that answers 403/429 is left alone for 10 minutes and its tickers stay unchecked rather than getting a fake verdict. Time-boxed to ~25s per call — the pass resumes with still-due tickers on the next call. Returns how many tickers were checked in this run and the resulting List 2 counts (halal / not halal / still unchecked).",
    request: z.object({}),
    response: sweepResponse,
    handler: async (ctx): Promise<z.infer<typeof sweepResponse>> => {
      try {
        await fetchAndStoreScan(ctx);
      } catch {
        // Sweep whatever snapshot is stored rather than failing.
      }
      // List 2 covers the whole stored ranking at every price (its
      // $1-$20 limit was removed Dec 3), so the sweep checks every
      // stored row.
      // Time-boxed to the Worker's ~30s budget: a full sweep of ~200
      // tickers takes longer than one request allows, so this pass
      // covers what fits and reports honestly — the next call
      // resumes with the still-due tickers.
      const { checkedTickers, gainersChecked } = await runSweepPass(ctx, 25_000);
      const dash = await readDashboard(ctx);
      return {
        ok: true,
        checkedTickers,
        gainersChecked,
        list2HalalCount: dash.list2PassCount,
        list2OutCount: dash.list2OutCount,
        list2CheckCount: dash.list2CheckCount,
      };
    },
  }),

  setBusinessOverride: ({
    description:
      "Sets the user's own business-screen verdict for one ticker: 'clean' keeps it in the halal movers, 'haram' filters it out, 'auto' removes the override and returns it to the automatic sector/industry screen. Stored rows are re-classified immediately.",
    request: z.object({
      ticker: z.string().trim().min(1).max(6),
      status: z.enum(["clean", "haram", "auto"]),
    }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<{ ok: true }> => {
      const ticker = args.ticker.toUpperCase();
      if (!/^[A-Z]{1,5}$/.test(ticker)) throw new Error("Enter a valid ticker (1-5 letters).");
      const db = ctx.db;
      if (args.status === "auto") {
        await db.delete(schema.businessOverrides).where(eq(schema.businessOverrides.ticker, ticker));
      } else {
        const reason = args.status === "clean" ? "Marked business-clean by you" : "Marked haram business by you";
        await db
          .insert(schema.businessOverrides)
          .values({ ticker, status: args.status, reason, updatedAt: new Date() })
          .onConflictDoUpdate({
            target: schema.businessOverrides.ticker,
            set: { status: args.status, reason, updatedAt: new Date() },
          });
      }
      // Re-classify any stored scan row for this ticker right away so
      // the lists reflect the user's call without waiting for a refresh.
      const stored = await db.select().from(schema.scanRows).where(eq(schema.scanRows.ticker, ticker));
      const row = stored[0];
      if (row) {
        const override =
          args.status === "auto"
            ? undefined
            : {
                status: args.status,
                reason: args.status === "clean" ? "Marked business-clean by you" : "Marked haram business by you",
              };
        const verdict = classifyBusiness(ticker, row.name, row.sector, row.industry, override);
        await db
          .update(schema.scanRows)
          .set({ businessStatus: verdict.status, businessReason: verdict.reason })
          .where(eq(schema.scanRows.ticker, ticker));
      }
      return { ok: true };
    },
  }),

  importHalalList: ({
    description:
      "Imports tickers into the user's older MX (AAOIFI) list from pasted text. Kept as a cross-check tag only — the business-only screen now decides the halal badge.",
    request: z.object({ text: z.string().min(1).max(500_000) }),
    response: z.object({ added: z.number(), total: z.number() }),
    async handler(ctx, args) {
      const skip = new Set(["TICKER", "SYMBOL", "NAME", "COMPANY", "PRICE", "USA", "US"]);
      const tokens: string[] = (args.text as string)
        .toUpperCase()
        .split(/[^A-Z]+/)
        .filter((t: string) => /^[A-Z]{1,5}$/.test(t) && !skip.has(t));
      const unique = [...new Set(tokens)].slice(0, 5000);
      const db = ctx.db;
      const before = await db.select().from(schema.halalTickers);
      const beforeSet = new Set(before.map((h) => h.ticker));
      const fresh = unique.filter((t) => !beforeSet.has(t));
      if (fresh.length > 0) {
        const statements = fresh.map((t: string) =>
          db.insert(schema.halalTickers).values({ ticker: t }).onConflictDoNothing(),
        ) as BatchItem<"sqlite">[];
        const [first, ...rest] = statements;
        if (first) await db.batch([first, ...rest]);
      }
      return { added: fresh.length, total: before.length + fresh.length };
    },
  }),

  addHalalTicker: ({
    description: "Adds one ticker to the user's older MX (AAOIFI) cross-check list.",
    request: z.object({ ticker: z.string().trim().min(1).max(6) }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<{ ok: true }> => {
      const ticker = args.ticker.toUpperCase();
      if (!/^[A-Z]{1,5}$/.test(ticker)) throw new Error("Enter a valid ticker (1-5 letters).");
      const db = ctx.db;
      await db.insert(schema.halalTickers).values({ ticker }).onConflictDoNothing();
      return { ok: true };
    },
  }),

  removeHalalTicker: ({
    description: "Removes one ticker from the user's older MX (AAOIFI) cross-check list.",
    request: z.object({ ticker: z.string().min(1).max(6) }),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx, args): Promise<{ ok: true }> => {
      const db = ctx.db;
      await db.delete(schema.halalTickers).where(eq(schema.halalTickers.ticker, args.ticker.toUpperCase()));
      return { ok: true };
    },
  }),

  clearHalalList: ({
    description: "Clears the user's entire older MX (AAOIFI) cross-check list.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true) }),
    handler: async (ctx): Promise<{ ok: true }> => {
      const db = ctx.db;
      await db.delete(schema.halalTickers);
      return { ok: true };
    },
  }),

  toggleStar: ({
    description: "Stars or unstars a ticker so the user can pin names they are watching.",
    request: z.object({ ticker: z.string().min(1).max(6) }),
    response: z.object({ starred: z.boolean() }),
    async handler(ctx, args) {
      const ticker = args.ticker.toUpperCase();
      const db = ctx.db;
      const existing = await db.select().from(schema.starred).where(eq(schema.starred.ticker, ticker));
      if (existing.length > 0) {
        await db.delete(schema.starred).where(eq(schema.starred.ticker, ticker));
        return { starred: false };
      }
      await db.insert(schema.starred).values({ ticker }).onConflictDoNothing();
      return { starred: true };
    },
  }),

  getTickerDetail: ({
    description:
      "Fetches live detail for one ticker (price, day range, 52-week range, market cap) plus its business-only screen verdict (List 1) and its List 2 halal verdict — Muslim Xchange's, Musaffa's and Zoya's own public verdicts for the ticker, which of them call it halal, and the combined verdict (halal when any one of the three says halal) — for the tap-to-trade sheet.",
    request: z.object({ ticker: z.string().trim().min(1).max(6) }),
    response: z.object({
      found: z.boolean(),
      name: z.string().nullable(),
      price: z.number().nullable(),
      change: z.number().nullable(),
      changePercent: z.number().nullable(),
      high: z.number().nullable(),
      low: z.number().nullable(),
      week52High: z.number().nullable(),
      week52Low: z.number().nullable(),
      marketCap: z.number().nullable(),
      asOf: z.string().nullable(),
      webullUrl: z.string().nullable(),
      businessStatus: z.enum(["clean", "haram", "unknown"]),
      businessReason: z.string(),
      sector: z.string(),
      industry: z.string(),
      inHalalList: z.boolean(),
      hasOverride: z.boolean(),
      mxStatus: z.enum(["compliant", "not_compliant", "doubtful", "unknown"]),
      mxAt: z.string().nullable(),
      musaffaStatus: z.enum(["compliant", "not_compliant", "doubtful", "unknown"]),
      musaffaAt: z.string().nullable(),
      zoyaStatus: z.enum(["compliant", "not_compliant", "doubtful", "unknown"]),
      zoyaAt: z.string().nullable(),
      halalSources: z.array(z.enum(["MX", "Musaffa", "Zoya"])),
      list2Verdict: z.enum(["halal", "out", "check"]),
      list2Reason: z.string(),
      newsTitle: z.string().nullable(),
      newsUrl: z.string().nullable(),
      newsAt: z.string().nullable(),
      newsRating: z.enum(["up", "down", "neutral"]).nullable(),
    }),
    async handler(ctx, args) {
      const ticker = args.ticker.toUpperCase();
      const db = ctx.db;
      // Business verdict: prefer the stored scan row (already screened);
      // otherwise classify live from the screener map + overrides.
      const storedRows = await db.select().from(schema.scanRows).where(eq(schema.scanRows.ticker, ticker));
      const stored = storedRows[0];
      const overrideRows = await db.select().from(schema.businessOverrides).where(eq(schema.businessOverrides.ticker, ticker));
      const halalRows = await db.select().from(schema.halalTickers).where(eq(schema.halalTickers.ticker, ticker));
      let business: { status: BusinessStatus; reason: string; sector: string; industry: string } = {
        status: "unknown",
        reason: "Business not verified yet",
        sector: "",
        industry: "",
      };
      if (stored) {
        // Read-time re-screen (Dec 7): the stored verdict is never
        // trusted — a rule change (e.g. the meat rule catching JBS)
        // applies the moment the sheet opens, no new scan needed.
        const ov = overrideRows[0];
        const verdict = classifyBusiness(
          ticker,
          stored.name,
          stored.sector,
          stored.industry,
          ov ? { status: ov.status, reason: ov.reason } : undefined,
        );
        business = { status: verdict.status, reason: verdict.reason, sector: stored.sector, industry: stored.industry };
      } else {
        try {
          const map = await fetchBusinessMap();
          const biz = map.get(ticker) ?? { sector: "", industry: "" };
          const ov = overrideRows[0];
          const verdict = classifyBusiness(
            ticker,
            ticker,
            biz.sector,
            biz.industry,
            ov ? { status: ov.status, reason: ov.reason } : undefined,
          );
          business = { status: verdict.status, reason: verdict.reason, sector: biz.sector, industry: biz.industry };
        } catch {
          const ov = overrideRows[0];
          if (ov) business = { status: ov.status, reason: ov.reason, sector: "", industry: "" };
        }
      }
      const storedSources: StoredSourceFields = stored
        ? {
            mxStatus: toSourceStatus(stored.mxStatus),
            mxAt: stored.mxAt,
            musaffaStatus: toSourceStatus(stored.musaffaStatus),
            musaffaAt: stored.musaffaAt,
            zoyaStatus: toSourceStatus(stored.zoyaStatus),
            zoyaAt: stored.zoyaAt,
          }
        : EMPTY_SOURCES;
      const l2 = list2VerdictFor(storedSources);
      const bizOut = {
        businessStatus: business.status,
        businessReason: business.reason,
        sector: business.sector,
        industry: business.industry,
        inHalalList: halalRows.length > 0,
        hasOverride: overrideRows.length > 0,
        mxStatus: storedSources.mxStatus,
        mxAt: stored?.mxAt ? stored.mxAt.toISOString() : null,
        musaffaStatus: storedSources.musaffaStatus,
        musaffaAt: stored?.musaffaAt ? stored.musaffaAt.toISOString() : null,
        zoyaStatus: storedSources.zoyaStatus,
        zoyaAt: stored?.zoyaAt ? stored.zoyaAt.toISOString() : null,
        halalSources: l2.halalSources,
        list2Verdict: l2.verdict,
        list2Reason: stored
          ? l2.reason
          : "Not in the latest Webull Top Gainers scan — not checked on MX, Musaffa or Zoya yet",
        newsTitle: stored?.newsTitle ?? null,
        newsUrl: stored?.newsUrl ?? null,
        newsAt: stored?.newsAt ? stored.newsAt.toISOString() : null,
        newsRating: stored?.newsTitle ? rateNews(stored.newsTitle) : null,
      };

      // Exchange from the Nasdaq quote API so the Webull link lands on
      // the right quote page (wrong exchange = Webull 404). webullUrl is
      // the ticker's page on the Webull WEBSITE — that is what the
      // client's trade button opens. There is NO app-scheme link, NO
      // App Store link and NO shortcuts link anywhere in this project:
      // the only trade routes are the "Webull" web button and the
      // "Webull Desktop" web link in the detail sheet, both opening
      // this same per-stock Webull quote page.
      let webullUrl: string | null = null;
      let fallback: { price: number | null; change: number | null; pct: number | null } | null = null;
      try {
        const q = await fetch(
          `https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/info?assetclass=stocks`,
          { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" } },
        );
        if (q.ok) {
          const qj = (await q.json()) as {
            data?: {
              exchange?: string;
              primaryData?: { lastSalePrice?: string; netChange?: string; percentageChange?: string };
            };
          };
          const pd = qj.data?.primaryData;
          if (pd) {
            fallback = {
              price: parseMoney(pd.lastSalePrice ?? null),
              change: parseMoney(pd.netChange ?? null),
              pct: parsePct(pd.percentageChange ?? null),
            };
          }
          const ex = (qj.data?.exchange ?? "").toUpperCase();
          const slug = ex.startsWith("NASDAQ")
            ? "nasdaq"
            : ex.startsWith("NYSE")
              ? "nyse"
              : ex.startsWith("AMEX") || ex.startsWith("ASE")
                ? "amex"
                : null;
          if (slug) {
            webullUrl = `https://www.webull.com/quote/${slug}-${ticker.toLowerCase()}`;
          }
        }
      } catch {
        webullUrl = null;
      }
      // Cloudflare replacement for the Muse-only ctx.tool.finance_ticker:
      // Webull's own public search (ticker -> tickerId) + getQuote, the
      // same quote endpoint the 5 Pillars enrichment already uses.
      // Verified live Dec 3/4, 2026: getQuote returns close/change/
      // changeRatio/high/low/fiftyTwoWkHigh/fiftyTwoWkLow/marketValue.
      const inst = await fetchWebullDetail(ticker);
      if (!inst) {
        // Fall back to the Nasdaq quote (same source family as the scan) so a
        // ticker the quote provider can't resolve still shows real numbers.
        return {
          found: fallback?.price != null,
          name: null,
          price: fallback?.price ?? null,
          change: fallback?.change ?? null,
          changePercent: fallback?.pct ?? null,
          high: null,
          low: null,
          week52High: null,
          week52Low: null,
          marketCap: null,
          asOf: null,
          webullUrl,
          ...bizOut,
        };
      }
      return {
        found: true,
        name: inst.name,
        price: inst.price,
        change: inst.change,
        changePercent: inst.changePercent,
        high: inst.high,
        low: inst.low,
        week52High: inst.week52High,
        week52Low: inst.week52Low,
        marketCap: inst.marketCap,
        asOf: inst.asOf,
        webullUrl,
        ...bizOut,
      };
    },
  }),

  getOptions: ({
    description:
      "Webull's Options Opportunities equities rankings — Equities (Vol) and Equities (OI) — from Webull's public option rank endpoint (no key; free tier, ~15-min delayed, Webull's data-as-of in volAsOf/oiAsOf). Every ranked ticker in both lists, each row screened the same way as the main lists (business-only screen + MX / Musaffa / Zoya verdict). A read — no D1 writes, no trading.",
    request: z.object({}),
    response: optionsResponse,
    async handler(ctx): Promise<z.infer<typeof optionsResponse>> {
      try {
        return await fetchOptionsDashboard(ctx);
      } catch {
        return { asOf: null, volAsOf: null, oiAsOf: null, vol: [], oi: [] };
      }
    },
  }),

  getChart: ({
    description:
      "Candlestick history for the detail-sheet chart — free, no key. 1m/5m: today's full 1m history from Yahoo Finance's free public chart API (5m aggregated from it), because Webull's intraday endpoint returns only the latest candle without a timestamp (verified Dec 4). 10s/15s/30s: real history from Webull's public chart endpoint via timestamp paging (verified Dec 4: ?timestamp=<unix-seconds> returns exactly the candle at that timestamp) — 10s = merged pairs of 5s candles over the last 10 minutes (120 requests), 15s = 15s buckets (40), 30s = merged pairs of 15s buckets (40), cached 60s with a cheap tail refresh on refetch. The client builds further candles live from the ~1s price ticks while the sheet is open. A read, not a mutation — no API_TOKEN gate. Never throws: on any failure it returns an empty candle list so the sheet keeps working.",
    request: z.object({
      ticker: z.string().trim().min(1).max(6),
      timeframe: z.enum(["10s", "15s", "30s", "1m", "5m"]),
    }),
    response: z.object({
      ticker: z.string(),
      timeframe: z.enum(["10s", "15s", "30s", "1m", "5m"]),
      candles: z.array(
        z.object({
          time: z.number(),
          open: z.number(),
          high: z.number(),
          low: z.number(),
          close: z.number(),
          volume: z.number(),
        }),
      ),
      asOf: z.string().nullable(),
    }),
    async handler(_ctx, args) {
      const ticker = args.ticker.toUpperCase();
      let candles: ChartCandle[];
      if (args.timeframe === "1m" || args.timeframe === "5m") {
        const m1 = await fetchYahooMinuteCandles(ticker);
        candles = args.timeframe === "5m" ? aggregateCandles(m1, 300) : m1;
      } else {
        candles = await fetchWebullChart(ticker, args.timeframe);
      }
      return {
        ticker,
        timeframe: args.timeframe,
        candles,
        asOf: candles.length > 0 ? new Date().toISOString() : null,
      };
    },
  }),

  getScanDiag: ({
    description:
      "Diagnostic (Dec 7): where the last full scan failed — or that it succeeded — plus the stored snapshot's asOf, for comparison. The scan records its step + error message in the single-row scan_diag table (migration 0012) because the Worker's logs are not reachable (logpush off, no tail consumer). Read-only, returns no secrets, no API_TOKEN gate. step is one of: webull_ranking, business_map, d1_reads, core_store, enrichment, ok. A missing/empty row (all nulls) means no scan has recorded anything since the migration was applied — and a stale scanAsOf with no fresh row means the scan never ran or was killed before it could record.",
    request: z.object({}),
    response: z.object({
      step: z.string().nullable(),
      error: z.string().nullable(),
      at: z.string().nullable(),
      scanAsOf: z.string().nullable(),
    }),
    async handler(ctx) {
      const db = ctx.db;
      // The diag table exists only after migration 0012 is applied;
      // until then this read fails and the diagnostic is simply empty.
      let diag: (typeof schema.scanDiag.$inferSelect) | undefined;
      try {
        diag = (await db.select().from(schema.scanDiag).limit(1))[0];
      } catch {
        diag = undefined;
      }
      const metaRows = await db.select().from(schema.scanMeta).limit(1);
      const meta = metaRows[0];
      return {
        step: diag?.step ?? null,
        error: diag?.error ?? null,
        at: diag ? diag.at.toISOString() : null,
        scanAsOf: meta ? meta.asOf.toISOString() : null,
      };
    },
  }),
};
