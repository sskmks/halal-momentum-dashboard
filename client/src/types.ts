// Response types for the Cloudflare Worker API (/api/*).
// These mirror the zod response schemas in worker/src/server.ts
// (scanRowOut / dashboardResponse / getTickerDetail response).
// Keep the two in sync if the server shapes ever change.

export type BusinessStatus = "clean" | "haram" | "unknown";
export type SourceStatus = "compliant" | "not_compliant" | "doubtful" | "unknown";
export type SourceName = "MX" | "Musaffa" | "Zoya";
export type List2Verdict = "halal" | "out" | "check";
export type SessionKind = "preMarket" | "1d" | "afterMarket";

export interface ScanRow {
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
  newsRating: "up" | "down" | "neutral" | null;
  pillarsPassed: number;
  mxStatus: SourceStatus;
  mxAt: string | null;
  musaffaStatus: SourceStatus;
  musaffaAt: string | null;
  zoyaStatus: SourceStatus;
  zoyaAt: string | null;
  halalSources: SourceName[];
  list2Verdict: List2Verdict;
  list2Reason: string;
  // Dec 18 display fields (optional so an older backend still parses).
  displayCountry?: string | null;
  displaySharesOut?: number | null;
  displayRvol?: number | null;
  displayRvolEstimated?: boolean;
  newsHot?: boolean;
}

export type OptionRankKind = "vol" | "oi";

export interface OptionRow {
  ticker: string;
  name: string;
  rank: number;
  price: number;
  change: number;
  pctChange: number;
  volume: number;
  openInterest: number;
  pcRatio: number | null;
  businessStatus: BusinessStatus;
  businessReason: string;
  newsTitle: string | null;
  newsUrl: string | null;
  newsAt: string | null;
  newsRating: "up" | "down" | "neutral" | null;
  halalSources: SourceName[];
  list2Verdict: List2Verdict;
  list2Reason: string;
  displayCountry?: string | null;
  displaySharesOut?: number | null;
  displayRvol?: number | null;
  displayRvolEstimated?: boolean;
  newsHot?: boolean;
}

export interface OptionsResponse {
  asOf: string | null;
  volAsOf: string | null;
  oiAsOf: string | null;
  vol: OptionRow[];
  oi: OptionRow[];
}

export interface BusinessOverride {
  ticker: string;
  status: "clean" | "haram";
  reason: string;
}

export interface DashboardResponse {
  asOf: string | null;
  // When the last FULL scan stored (scanMeta.asOf). Distinct from
  // asOf (the live tick's time): the client watches scanAsOf to know
  // a background Refresh actually landed.
  scanAsOf: string | null;
  sourceLabel: string;
  totalInRange: number;
  gainersCount: number;
  cleanCount: number;
  haramCount: number;
  unknownCount: number;
  cleanMovers: ScanRow[];
  gainThreshold: number;
  pillarCount: number;
  pillarMovers: ScanRow[];
  marketGainers: ScanRow[];
  haramFiltered: ScanRow[];
  list2PassCount: number;
  list2CheckCount: number;
  list2OutCount: number;
  list2FilteredCount: number;
  list2Gainers: ScanRow[];
  list2Filtered: ScanRow[];
  list2PillarCount: number;
  list2PillarMovers: ScanRow[];
  overrides: BusinessOverride[];
  halalCount: number;
  halalTickers: string[];
  starredTickers: string[];
  marketOpen: boolean;
  live: boolean;
  liveBackedOff: boolean;
  // Dec 18: full 200-row Webull-order snapshot the client derives
  // every list from, plus session/version for the pipelined tick.
  rows?: ScanRow[];
  session?: SessionKind;
  autoSession?: SessionKind;
  version?: number;
}

export interface TickerDetail {
  found: boolean;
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
  webullUrl: string | null;
  businessStatus: BusinessStatus;
  businessReason: string;
  sector: string;
  industry: string;
  inHalalList: boolean;
  hasOverride: boolean;
  mxStatus: SourceStatus;
  mxAt: string | null;
  musaffaStatus: SourceStatus;
  musaffaAt: string | null;
  zoyaStatus: SourceStatus;
  zoyaAt: string | null;
  halalSources: SourceName[];
  list2Verdict: List2Verdict;
  list2Reason: string;
  newsTitle: string | null;
  newsUrl: string | null;
  newsAt: string | null;
  newsRating: "up" | "down" | "neutral" | null;
  displayCountry?: string | null;
  displaySharesOut?: number | null;
  displayRvol?: number | null;
  displayRvolEstimated?: boolean;
  newsHot?: boolean;
}

export interface TickerNewsItem {
  title: string;
  url: string | null;
  at: string;
  rating: "up" | "down" | "neutral" | null;
}
export interface TickerNewsResponse {
  ticker: string;
  items: TickerNewsItem[];
}

export interface RefreshResponse {
  ok: boolean;
  skipped: boolean;
  // Manual refreshes are non-blocking: `started` means a background
  // scan is running; `asOf` is the stored scan's time at tap time,
  // the baseline for watching it land (see scanAsOf above).
  started: boolean;
  totalInRange: number;
  stored: number;
  asOf: string | null;
}

export type ChartTimeframe = "10s" | "15s" | "30s" | "1m" | "5m";

// The latest live price/volume for the ticker whose detail sheet is
// open, held in a ref (see App.tsx FIX 4, Dec 4). The ~1s liveTick
// writes here while a sheet is open instead of pushing the whole
// dashboard into the React Query cache — the chart reads it on its
// own 1s interval, so the background list never re-renders while
// the sheet is open.
export interface SheetTick {
  price: number;
  volume: number | null;
  at: number; // Date.now() ms when the tick landed
}

export interface ChartCandle {
  time: number; // unix seconds (UTCTimestamp for lightweight-charts)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ChartResponse {
  ticker: string;
  timeframe: ChartTimeframe;
  candles: ChartCandle[];
  asOf: string | null;
}

export interface SweepResponse {
  ok: boolean;
  checkedTickers: number;
  gainersChecked: number;
  list2HalalCount: number;
  list2OutCount: number;
  list2CheckCount: number;
}
