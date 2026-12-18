import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

// The user's own halal universe: tickers imported from their MX
// "Halal 1-20" screen (US, AAOIFI Compliant, $1-$20). The dashboard never
// invents a halal verdict — membership in this table IS the halal signal.
export const halalTickers = sqliteTable("halal_tickers", {
  ticker: text("ticker").primaryKey(),
  addedAt: integer("added_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Latest scan snapshot: Webull's full Top Gainers ranking (no price
// filter anywhere since Dec 3 — neither List 1 nor List 2 has a price
// rule; List 2's $1-$20 filter was removed the same day as List 1's),
// one row per ticker, replaced
// wholesale on every refresh. sector/industry come
// from the Nasdaq screener and drive the business-only halal screen;
// businessStatus is 'clean' | 'haram' | 'unknown' with the reason kept
// alongside so the UI can always show WHY a name passed or was filtered.
export const scanRows = sqliteTable("scan_rows", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  name: text("name").notNull(),
  price: real("price").notNull(),
  change: real("change").notNull(),
  pctChange: real("pct_change").notNull(),
  volume: integer("volume").notNull(),
  marketCap: real("market_cap").notNull(),
  nasdaqPath: text("nasdaq_path").notNull(),
  sector: text("sector").notNull().default(""),
  industry: text("industry").notNull().default(""),
  businessStatus: text("business_status").notNull().default("unknown"),
  businessReason: text("business_reason").notNull().default(""),
  // 5 Pillars enrichment (Dec 2; RVOL basis changed Dec 3 at the
  // user's direction — the 50-day average is OUT): filled only for
  // $2-$20 candidates passing the gain threshold AND one of the two
  // halal rules — business-clean (List 1's 5 Pillars) or List 2-halal
  // in the previous snapshot (List 2's 5 Pillars, since the 5 Pillars
  // moved inside each list on Dec 3);
  // null = not checked / no data. avgVol = Webull's OWN average
  // volume for the stock (its quote endpoint's avgVol3M, falling
  // back to avgVol10D); rvol = today's Webull volume / avgVol;
  // sharesOut = Webull shares outstanding (float can never exceed
  // it, so <10M here guarantees the float pillar — the limit was
  // tightened from 20M to 10M on Dec 3); news* = newest Google News
  // headline.
  avgVol: real("avg_vol"),
  rvol: real("rvol"),
  sharesOut: real("shares_out"),
  newsTitle: text("news_title"),
  newsUrl: text("news_url"),
  newsAt: integer("news_at", { mode: "timestamp_ms" }),
  // LEGACY List 2 ratio screen (Dec 3, superseded the same day): the
  // EDGAR ratio columns below are kept so old snapshots stay readable,
  // but List 2 no longer uses them — the user replaced the 4-rule
  // EDGAR screen with the MX / Musaffa / Zoya verdicts further down
  // ("do not worry about my 5 rules just change that to mx and
  // musaffa or zoya"). Nothing reads or writes these columns anymore.
  // haramIncomePct = interest income / total revenue x 100 for the
  // filing period; debtUsd / cashInvestUsd / totalAssetsUsd are dollar
  // amounts at the latest balance-sheet date. ratiosAt = when the
  // ratios were last computed.
  haramIncomePct: real("haram_income_pct"),
  debtUsd: real("debt_usd"),
  cashInvestUsd: real("cash_invest_usd"),
  totalAssetsUsd: real("total_assets_usd"),
  ratiosAt: integer("ratios_at", { mode: "timestamp_ms" }),
  // Halal-source verdicts (Dec 3, the user's final List 2 rule):
  // List 2 = Webull Top Gainers at every price (the same ranking as
  // List 1)
  // where the stock is halal in ANY of Muslim Xchange, Musaffa or
  // Zoya — any one of the three is enough. Each source's own public
  // verdict for the ticker ('compliant' | 'not_compliant' |
  // 'doubtful' | 'unknown') is read from the meta description of its
  // public ticker page during the full scan, for EVERY gainer in the
  // ranking (highest gainers first): muslimxchange.com/ticker/<t>/,
  // musaffa.com/stock/<T>/, zoya.finance/stocks/<t>. 'unknown' = the
  // source has no verdict for the ticker or hasn't been checked yet;
  // a stock with no halal verdict from any of the three is never
  // shown as halal in List 2. The *At columns are when that source
  // was last successfully checked (null = never / fetch failed).
  mxStatus: text("mx_status").notNull().default("unknown"),
  mxAt: integer("mx_at", { mode: "timestamp_ms" }),
  musaffaStatus: text("musaffa_status").notNull().default("unknown"),
  musaffaAt: integer("musaffa_at", { mode: "timestamp_ms" }),
  zoyaStatus: text("zoya_status").notNull().default("unknown"),
  zoyaAt: integer("zoya_at", { mode: "timestamp_ms" }),
});

// The user's own verdicts for the business-only screen. A row here beats
// the automatic sector/industry classification in both directions:
// 'clean' = "I checked, this business is clean", 'haram' = "keep this
// out". Deleting the row returns the ticker to automatic screening.
export const businessOverrides = sqliteTable("business_overrides", {
  ticker: text("ticker").primaryKey(),
  status: text("status", { enum: ["clean", "haram"] }).notNull(),
  reason: text("reason").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Single-row scan metadata (id = 1). `source` is the Webull Top Gainers
// ranking the snapshot came from: '1d' (today), 'preMarket', 'afterMarket'.
export const scanMeta = sqliteTable("scan_meta", {
  id: integer("id").primaryKey(),
  asOf: integer("as_of", { mode: "timestamp_ms" }).notNull(),
  totalInRange: integer("total_in_range").notNull(),
  gainersCount: integer("gainers_count").notNull(),
  source: text("source").notNull().default("1d"),
});

// Tickers the user starred to pin/watch.
export const starred = sqliteTable("starred", {
  ticker: text("ticker").primaryKey(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Single-row scan diagnostic (Dec 7, id = 1): where the last full
// scan failed (or that it succeeded), with the error message —
// readable from D1 when the Worker's logs are not reachable
// (logpush off, no tail consumer). One row only, upserted on every
// record, so it never grows and costs at most 1 D1 write per scan.
// The scan never depends on this table: the diagnostic write is
// best-effort and a missing table (migration not applied yet) is
// silently ignored.
export const scanDiag = sqliteTable("scan_diag", {
  id: integer("id").primaryKey(),
  step: text("step").notNull().default(""),
  error: text("error").notNull().default(""),
  at: integer("at", { mode: "timestamp_ms" }).notNull(),
});

// ---- Dec 18 MTS-parity caches ----
// Per-ticker enrichment caches, written ONLY by targeted upserts of
// changed rows (behind the live tick / in enrichment), never by
// rewriting the whole snapshot. They exist so business data,
// country, float/RVOL inputs, halal verdicts and headlines survive
// isolate restarts and can NEVER be blanked by a failed upstream
// fetch: a blank sector/industry/country from Nasdaq (the Dec 17
// MTS bug, live on the website as cleanCount 0 / unknownCount 200)
// must not overwrite a known value. All reads/writes of these
// tables are best-effort in server.ts, so the Worker keeps working
// before migration 0013 is applied (fields just fill from memory).

// Business identity per ticker: Nasdaq screener sector/industry/
// country, layered with SEC SIC description + business-address
// country as fallback. Non-empty fields only ever overwrite.
export const tickerBusinessCache = sqliteTable("ticker_business_cache", {
  ticker: text("ticker").primaryKey(),
  sector: text("sector").notNull().default(""),
  industry: text("industry").notNull().default(""),
  country: text("country"),
  sic: text("sic"),
  source: text("source").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// Webull quote metrics per ticker (getQuote): the inputs for
// displaySharesOut (outstandingShares) and the ~ RVOL estimate
// (avgVol10D / avgVol3M) where Webull publishes no rvol10d value.
export const tickerQuoteMetrics = sqliteTable("ticker_quote_metrics", {
  ticker: text("ticker").primaryKey(),
  tickerId: integer("ticker_id").notNull().default(0),
  avgVol10d: real("avg_vol_10d"),
  avgVol3m: real("avg_vol_3m"),
  sharesOut: real("shares_out"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// MX / Musaffa / Zoya verdicts per ticker, independent of the scan
// snapshot so a ticker that leaves and re-enters the ranking (or is
// only in a manually picked session / the options lists) keeps its
// verdicts. Same semantics as the scan_rows source columns.
export const tickerSourceCache = sqliteTable("ticker_source_cache", {
  ticker: text("ticker").primaryKey(),
  mxStatus: text("mx_status").notNull().default("unknown"),
  mxAt: integer("mx_at", { mode: "timestamp_ms" }),
  musaffaStatus: text("musaffa_status").notNull().default("unknown"),
  musaffaAt: integer("musaffa_at", { mode: "timestamp_ms" }),
  zoyaStatus: text("zoya_status").notNull().default("unknown"),
  zoyaAt: integer("zoya_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// Newest known headline per ticker (wire + per-ticker rotation).
export const tickerNewsCache = sqliteTable("ticker_news_cache", {
  ticker: text("ticker").primaryKey(),
  title: text("title").notNull(),
  url: text("url").notNull(),
  at: integer("at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});
