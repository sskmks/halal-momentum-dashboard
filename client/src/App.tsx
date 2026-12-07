import { Component, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownRight,
  ArrowUpRight,
  BadgeCheck,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  ExternalLink,
  Flame,
  Landmark,
  Layers,
  Newspaper,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldX,
  Star,
  TrendingUp,
  X,
} from "lucide-react";
import { api, type ApiResponse } from "./api";
import { ChartPanel } from "./ChartPanel";
import type { OptionRankKind, OptionRow, SheetTick } from "./types";

type Dash = ApiResponse<typeof api, "getDashboard">;
type Row = Dash["marketGainers"][number];

// Find one ticker's row in a fresh dashboard snapshot, searching
// the same six lists selectedRow is built from. Used by the ~1s
// liveTick while a detail sheet is open (FIX 4): the tick loop
// pulls the open ticker's latest price/volume out of the fresh
// snapshot and writes it to the sheet tick ref, without pushing
// the snapshot into the cache (which would re-render the page).
function findRowInDashboard(d: Dash, ticker: string): Row | undefined {
  return [...d.marketGainers, ...d.pillarMovers, ...d.haramFiltered, ...d.list2Gainers, ...d.list2PillarMovers, ...d.list2Filtered].find(
    (r) => r.ticker === ticker,
  );
}

// Error boundary (Dec 4, FIX 4): the app runs React 19, where an
// uncaught throw in an effect unmounts the WHOLE root — the page
// goes black and stays black, which is exactly the iPhone symptom
// (whole screen black ~1s after tapping a ticker, when the first
// chart update lands). A boundary around the detail sheet and
// around the chart means a chart/seed failure shows a small
// fallback instead of ever taking the page down again. Class
// components are the only way to write one.
class ErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  constructor(props: { fallback: ReactNode; children: ReactNode }) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.error("Detail sheet failed", err);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function fmtPrice(n: number): string {
  return `$${n.toFixed(2)}`;
}
function fmtPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}
function fmtVol(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return `${n}`;
}
function fmtCap(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(0)}M`;
  return n > 0 ? `$${n.toFixed(0)}` : "—";
}
function fmtShares(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return `${Math.round(n)}`;
}
function fmtNewsAge(iso: string | null): string {
  if (!iso) return "";
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m ago`;
  return `${(mins / 60).toFixed(1)}h ago`;
}

/* News heat (Dec 7): a ticker's latest headline, rated UP, is HOT
   while it is under an hour old, and a big 3D fire sticker while it
   is under 15 minutes old. The rating never changes any list rule —
   display only. */
type NewsHeat = { newsAt: string | null; newsRating: "up" | "down" | "neutral" | null };
function isHotNews(row: NewsHeat, nowMs: number): boolean {
  if (row.newsRating !== "up" || !row.newsAt) return false;
  const age = nowMs - new Date(row.newsAt).getTime();
  return age >= 0 && age < 60 * 60_000;
}
function isFireNews(row: NewsHeat, nowMs: number): boolean {
  if (row.newsRating !== "up" || !row.newsAt) return false;
  const age = nowMs - new Date(row.newsAt).getTime();
  return age >= 0 && age < 15 * 60_000;
}

function HotChip() {
  return (
    <span className="hot-chip" title="Fresh good news — under an hour old">
      <Flame size={11} strokeWidth={2.75} aria-hidden /> HOT
    </span>
  );
}

function FireSticker({ size = 22 }: { size?: number }) {
  return (
    <span
      className="fire-sticker"
      style={{ width: size, height: size }}
      title="Breaking good news — under 15 minutes old"
      aria-label="Breaking good news"
    >
      <Flame size={Math.max(11, Math.round(size * 0.62))} strokeWidth={2.5} aria-hidden />
    </span>
  );
}

function NewsRatingChip({ rating }: { rating: "up" | "down" | "neutral" }) {
  const color = rating === "up" ? "var(--gain)" : rating === "down" ? "var(--loss)" : "var(--dim)";
  const bg = rating === "up" ? "var(--halal-bg)" : rating === "down" ? "var(--loss-bg)" : "var(--surface2)";
  return (
    <span
      className="badge-3d inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-extrabold tracking-wide"
      style={{ color, background: bg }}
    >
      {rating === "up" ? (
        <ArrowUpRight size={11} strokeWidth={3} aria-hidden />
      ) : rating === "down" ? (
        <ArrowDownRight size={11} strokeWidth={3} aria-hidden />
      ) : null}
      {rating === "up" ? "UP" : rating === "down" ? "DOWN" : "NEUTRAL"}
    </span>
  );
}
/* The trade route out (user, Dec 3: "use that Webull stocks link
   and remove the old browser button"; later the same day: "add a
   button that just says Webull", then "Take this Webull link off
   not the other one inside the ticker"): the ONLY Webull button
   left is the one inside each stock's detail sheet, labelled
   exactly "Webull" (nothing else in the label). It opens that
   stock's own Webull web quote page (built server-side in
   getTickerDetail as https://www.webull.com/quote/<exchange>-
   <ticker>), falling back to Webull's US stocks page —
   https://www.webull.com/quote/us/stocks, NOT the webull.com
   homepage — when no per-stock page is known. The big Webull
   button that sat at the top of the dashboard under the LIVE
   clock, together with the caption line under it, is REMOVED at
   the user's direction. The old browser-named button
   is gone entirely. The copy-ticker fallback stays under the
   detail sheet's Webull button.
   Dec 3, later: "Keep both no problem. I need the Webull app
   link where I can click and go to the app not web I hate web"
   — a SECOND button, "Webull App", sat directly under the
   "Webull" web button in the same detail sheet, a plain <a> to
   the app-scheme deep link for that ticker, with a plain <a> to
   Webull's App Store page under it. REMOVED the same day at the
   user's direction ("Take the app button off that's it. The
   app button doesn't work."): no app-scheme link and no App
   Store link anywhere; the detail sheet keeps only the
   "Webull" web button, copy-ticker and the Nasdaq link.
   Dec 3, later still: a "Webull Desktop" button sat directly
   under the "Webull" web button in the same detail sheet —
   first as an app.webull.com web link, then, at the user's
   direction ("Put app not the web"), as an app-scheme deep
   link meant to open the installed Webull Desktop app. REMOVED
   later the same day at the user's direction ("Take the app
   button off it does not work"): no app-scheme link and no
   desktop-app button anywhere. The detail sheet keeps only
   the "Webull" web button, copy-ticker and the Nasdaq link,
   and there is still NO top-of-dashboard Webull button. */
const WEBULL_STOCKS_URL = "https://www.webull.com/quote/us/stocks";
/* Dec 4: the "Webull Desktop" button was removed at the user's
   direction ("Delete Webull desktop"). app.webull.com ignores
   any ticker in the URL (verified live Dec 3), so it never
   opened the stock — the detail sheet now keeps only the
   "Webull" web button and "Copy & Open Webull App". */

function fmtEt(iso: string | null): string {
  if (!iso) return "—";
  return (
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso)) + " ET"
  );
}

/* The header's live clock (user, Dec 3: "I want it live time date
   refresh every second"): current date + time WITH seconds, in
   Eastern Time like everything else on this dashboard, re-rendered
   every second by the same 1s ticker that drives the "Updated Xs
   ago" counter — so he can see the page is alive at a glance. */
const ET_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
function fmtClock(ms: number): string {
  return `${ET_CLOCK.format(new Date(ms))} ET`;
}

/* List rows pass `compact`: on a phone the middle column is only ~70px
   wide once the rank, tile, price column and star take their share, so
   the full "HALAL · BUSINESS CLEAN" badge (~150px) overflowed its box
   and painted underneath the price. The compact one-word label fits
   the column; the detail sheet keeps the full label. */
/* In halal mode the badge carries the halal verdict, which comes
   only from the three halal sources (MX / Musaffa / Zoya): HALAL
   when at least one of them calls the stock halal — the badge names
   the source(s) — NOT HALAL when a source says not halal / doubtful
   and none says halal, and CHECK when no source has a verdict for
   the stock yet. An unchecked stock is never badged halal. */
function BusinessBadge({ row, compact = false, mode = "list1" }: { row: Row; compact?: boolean; mode?: "list1" | "list2" }) {
  if (mode === "list2") {
    if (row.list2Verdict === "halal") {
      return (
        <span
          className="badge-3d inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--halal-bg)] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--accent)] ring-1 ring-inset ring-[var(--accent)]/30"
          title={row.list2Reason}
        >
          <ShieldCheck size={11} strokeWidth={2.75} aria-hidden /> {compact ? "HALAL" : `HALAL · ${row.halalSources.join(" + ")} ✓`}
        </span>
      );
    }
    if (row.list2Verdict === "out") {
      return (
        <span
          className="badge-3d inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--loss-bg)] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--loss)] ring-1 ring-inset ring-[var(--loss)]/30"
          title={row.list2Reason}
        >
          <ShieldX size={11} strokeWidth={2.75} aria-hidden /> {compact ? "NOT HALAL" : "NOT HALAL"}
        </span>
      );
    }
    return (
      <span
        className="badge-3d inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--warn-bg)] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--warn)] ring-1 ring-inset ring-[var(--warn)]/30"
        title={row.list2Reason}
      >
        <CircleHelp size={11} strokeWidth={2.75} aria-hidden /> {compact ? "CHECK" : "CHECK SOURCES"}
      </span>
    );
  }
  if (row.businessStatus === "clean") {
    return (
      <span
        className="badge-3d inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--halal-bg)] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--accent)] ring-1 ring-inset ring-[var(--accent)]/30"
        title={`Business clean: ${row.businessReason}`}
      >
        <ShieldCheck size={11} strokeWidth={2.75} aria-hidden /> {compact ? "HALAL" : "HALAL · BUSINESS CLEAN"}
      </span>
    );
  }
  if (row.businessStatus === "haram") {
    return (
      <span
        className="badge-3d inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--loss-bg)] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--loss)] ring-1 ring-inset ring-[var(--loss)]/30"
        title={row.businessReason}
      >
        <ShieldX size={11} strokeWidth={2.75} aria-hidden /> {compact ? "HARAM" : "HARAM BUSINESS"}
      </span>
    );
  }
  return (
    <span
      className="badge-3d inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--warn-bg)] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--warn)] ring-1 ring-inset ring-[var(--warn)]/30"
      title={row.businessReason}
    >
      <CircleHelp size={11} strokeWidth={2.75} aria-hidden /> {compact ? "CHECK" : "CHECK BUSINESS"}
    </span>
  );
}

/* Raised monogram chip carrying the ticker's first letters */
function TickerTile({ ticker, status, size = 46 }: { ticker: string; status: string; size?: number }) {
  const cls = status === "haram" ? "tile-3d tile-loss" : status === "unknown" ? "tile-3d tile-warn" : "tile-3d";
  return (
    <span className={cls} style={{ width: size, height: size, fontSize: size >= 52 ? 17 : 13.5 }} aria-hidden>
      {ticker.slice(0, 2)}
    </span>
  );
}

/* Rank: gold / silver / bronze medal chips for the top 3, plain number after */
function RankMark({ rank }: { rank: number }) {
  if (rank >= 1 && rank <= 3) {
    return <span className={`num rank-${rank} w-[26px] shrink-0`}>{rank}</span>;
  }
  return <span className="num w-[26px] shrink-0 text-center text-[13px] font-semibold text-[var(--dim2)]">{rank}</span>;
}

/* COMPACT PASS, Dec 4 (user: make the dashboard a bit more
   compact): rows and buttons tightened ~15-20% — row padding
   14px -> 12px, ticker/price 17px -> 15px, name 13px -> 12px,
   %-pill 14px -> 13px, trade buttons 52px -> 44px (the iPhone
   tap-target floor — never below 44px), switches a notch smaller.
   Layout, 3D look, medals and hero unchanged. */
function StockRow({
  row,
  rank,
  onOpen,
  onStar,
  pillarStrip,
  mode = "list1",
  nowMs,
}: {
  row: Row;
  rank: number;
  onOpen: (t: string) => void;
  onStar: (t: string) => void;
  pillarStrip?: ReactNode;
  mode?: "list1" | "list2";
  nowMs: number;
}) {
  const up = row.pctChange >= 0;
  return (
    <div className="row-3d border-b border-[var(--border)] last:border-b-0 last:rounded-b-[20px] hover:bg-[var(--surface2)]/60">
      <div className="flex items-stretch">
      <button
        type="button"
        aria-label={`Open ${row.ticker} details`}
        onClick={() => onOpen(row.ticker)}
        className="flex min-w-0 flex-1 items-center gap-2.5 px-3.5 py-2.5 text-left active:bg-[var(--surface2)]"
      >
        <span className="flex w-7 shrink-0 justify-center">
          <RankMark rank={rank} />
        </span>
        <TickerTile ticker={row.ticker} status={row.businessStatus} />
        <span className="min-w-0 flex-1 overflow-hidden">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="num text-[15px] font-bold tracking-tight">{row.ticker}</span>
            {isFireNews(row, nowMs) ? <FireSticker size={22} /> : isHotNews(row, nowMs) ? <HotChip /> : null}
            <BusinessBadge row={row} compact mode={mode} />
            {mode === "list1" && row.inHalalList && (
              <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-[var(--dim)]" title="Also on your older MX (AAOIFI) list">
                <BadgeCheck size={11} aria-hidden /> MX
              </span>
            )}
          </span>
          <span className="mt-0.5 block truncate text-xs text-[var(--dim)]">{row.name}</span>
          <span className="block truncate text-[11px] text-[var(--dim2)]">
            {mode === "list2" ? row.list2Reason : row.businessReason}
          </span>
          <span className="num mt-0.5 block text-[10px] tracking-tight text-[var(--dim2)]">
            Vol {fmtVol(row.volume)} · Cap {fmtCap(row.marketCap)}
          </span>
        </span>
        <span className="flex w-[112px] shrink-0 flex-col items-end gap-1.5">
          <span className="num text-[15px] font-bold leading-none">{fmtPrice(row.price)}</span>
          <span
            className="pct-pill"
            style={{
              background: up
                ? "linear-gradient(180deg, rgba(18,214,154,0.28), rgba(0,192,135,0.13))"
                : "linear-gradient(180deg, rgba(255,110,110,0.26), rgba(255,92,92,0.12))",
              color: up ? "var(--gain)" : "var(--loss)",
            }}
          >
            {up ? <ArrowUpRight size={14} strokeWidth={3} aria-hidden /> : <ArrowDownRight size={14} strokeWidth={3} aria-hidden />} {fmtPct(row.pctChange)}
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label={row.starred ? `Unstar ${row.ticker}` : `Star ${row.ticker}`}
        onClick={() => onStar(row.ticker)}
        className="flex w-10 shrink-0 items-center justify-center pr-1"
        style={{ color: row.starred ? "var(--warn)" : "var(--dim2)" }}
      >
        <Star size={19} fill={row.starred ? "var(--warn)" : "transparent"} strokeWidth={2} aria-hidden />
      </button>
      </div>
      {pillarStrip}
    </div>
  );
}

/* One row of the single 5 Pillars list. The proof for the three pillars
   the main list doesn't show (relative volume, float, fresh news) sits
   as one compact line inside the row itself — no separate strip or card
   per stock, so the whole section reads as one list. */
function PillarListRow({
  row,
  rank,
  onOpen,
  onStar,
  mode = "list1",
  nowMs,
}: {
  row: Row;
  rank: number;
  onOpen: (t: string) => void;
  onStar: (t: string) => void;
  mode?: "list1" | "list2";
  nowMs: number;
}) {
  const up = row.pctChange >= 0;
  return (
    <div className="row-3d border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--surface2)]/60">
      <div className="flex items-stretch">
        <button
          type="button"
          aria-label={`Open ${row.ticker} details`}
          onClick={() => onOpen(row.ticker)}
          className="flex min-w-0 flex-1 items-center gap-2.5 px-3.5 py-2.5 text-left active:bg-[var(--surface2)]"
        >
          <span className="flex w-7 shrink-0 justify-center">
            <RankMark rank={rank} />
          </span>
          <TickerTile ticker={row.ticker} status={row.businessStatus} />
          <span className="min-w-0 flex-1 overflow-hidden">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="num text-[15px] font-bold tracking-tight">{row.ticker}</span>
              {isFireNews(row, nowMs) ? <FireSticker size={22} /> : isHotNews(row, nowMs) ? <HotChip /> : null}
              <BusinessBadge row={row} compact mode={mode} />
              <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-[var(--accent)]" title="Passes all 5 pillars">
                <Check size={11} strokeWidth={3} aria-hidden /> 5/5
              </span>
            </span>
            <span className="mt-0.5 block truncate text-xs text-[var(--dim)]">{row.name}</span>
            <span className="num mt-0.5 block truncate text-[11px] tracking-tight text-[var(--dim2)]">
              RVOL {row.rvol != null ? `${row.rvol.toFixed(1)}×` : "—"} · Float{" "}
              {row.sharesOut != null ? fmtShares(row.sharesOut) : "—"} · News{" "}
              {row.newsAt ? fmtNewsAge(row.newsAt) : "—"} · Vol {fmtVol(row.volume)}
            </span>
          </span>
          <span className="flex w-[112px] shrink-0 flex-col items-end gap-1.5">
            <span className="num text-[15px] font-bold leading-none">{fmtPrice(row.price)}</span>
            <span
              className="pct-pill"
              style={{
                background: up
                  ? "linear-gradient(180deg, rgba(18,214,154,0.28), rgba(0,192,135,0.13))"
                  : "linear-gradient(180deg, rgba(255,110,110,0.26), rgba(255,92,92,0.12))",
                color: up ? "var(--gain)" : "var(--loss)",
              }}
            >
              {up ? <ArrowUpRight size={14} strokeWidth={3} aria-hidden /> : <ArrowDownRight size={14} strokeWidth={3} aria-hidden />} {fmtPct(row.pctChange)}
            </span>
          </span>
        </button>
        <button
          type="button"
          aria-label={row.starred ? `Unstar ${row.ticker}` : `Star ${row.ticker}`}
          onClick={() => onStar(row.ticker)}
          className="flex w-10 shrink-0 items-center justify-center pr-1"
          style={{ color: row.starred ? "var(--warn)" : "var(--dim2)" }}
        >
          <Star size={19} fill={row.starred ? "var(--warn)" : "transparent"} strokeWidth={2} aria-hidden />
        </button>
      </div>
    </div>
  );
}

function FilteredRow({
  row,
  rank,
  onOpen,
  onMarkClean,
  mode = "list1",
}: {
  row: Row;
  rank: number;
  onOpen: (t: string) => void;
  onMarkClean: (t: string) => void;
  mode?: "list1" | "list2";
}) {
  // In halal mode a name lands here because none of MX / Musaffa / Zoya
  // calls it halal — show the per-source reason, and "Mark clean"
  // (a clean-business override) can't change a source's verdict,
  // so it isn't offered in halal mode at all.
  const list2Mode = mode === "list2";
  const outReason = list2Mode ? row.list2Reason : row.businessReason;
  return (
    <div className="row-3d flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-2.5 last:border-b-0">
      <button
        type="button"
        aria-label={`Open filtered-out ${row.ticker} details`}
        onClick={() => onOpen(row.ticker)}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
      >
        <span className="flex w-7 shrink-0 justify-center">
          <RankMark rank={rank} />
        </span>
        <TickerTile ticker={row.ticker} status={row.businessStatus} />
        <span className="min-w-0 flex-1 overflow-hidden">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="num text-[15px] font-bold tracking-tight">{row.ticker}</span>
            <BusinessBadge row={row} compact mode={mode} />
          </span>
          <span className="mt-0.5 block truncate text-xs text-[var(--dim)]">{row.name}</span>
          <span className="mt-0.5 block text-[11px] font-medium" style={{ color: "var(--loss)" }}>
            Out: {outReason}
          </span>
        </span>
        <span className="flex w-[112px] shrink-0 flex-col items-end gap-1.5">
          <span className="num text-[15px] font-bold leading-none">{fmtPrice(row.price)}</span>
          <span
            className="pct-pill"
            style={{ background: "linear-gradient(180deg, rgba(18,214,154,0.28), rgba(0,192,135,0.13))", color: "var(--gain)" }}
          >
            <ArrowUpRight size={14} strokeWidth={3} aria-hidden /> {fmtPct(row.pctChange)}
          </span>
        </span>
      </button>
      {!list2Mode && (
        <button
          type="button"
          aria-label={`Mark ${row.ticker} business clean — the screen got it wrong`}
          onClick={() => onMarkClean(row.ticker)}
          className="shrink-0 rounded-full border border-[var(--accent)]/50 px-3 text-xs font-bold text-[var(--accent)]"
        >
          Mark clean
        </button>
      )}
    </div>
  );
}

/* One row of the Options watchlist (Dec 6-7): Webull's Options
   Opportunities equities ranking — ticker, live price & %, total
   option volume, total open interest, OI put/call ratio. The
   volume / OI numbers are Webull's free (15-min delayed) data;
   price & % are overlaid live from the dashboard tick when the
   ticker is also in the Top Gainers snapshot. */
function OptionRow({
  row,
  rank,
  onOpen,
  mode = "list1",
  nowMs,
  livePrice,
  livePct,
}: {
  row: OptionRow;
  rank: number;
  onOpen: (t: string) => void;
  mode?: "list1" | "list2";
  nowMs: number;
  livePrice?: number;
  livePct?: number;
}) {
  const price = livePrice ?? row.price;
  const pct = livePct ?? row.pctChange;
  const up = pct >= 0;
  // BusinessBadge needs a ScanRow shape — the option row carries
  // the same verdict fields, so a thin adapter is enough.
  const badgeRow = {
    ...row,
    marketCap: 0,
    nasdaqUrl: "",
    sector: "",
    industry: "",
    inHalalList: false,
    starred: false,
    avgVol: null,
    rvol: null,
    sharesOut: null,
    pillarsPassed: 0,
    mxStatus: "unknown" as const,
    mxAt: null,
    musaffaStatus: "unknown" as const,
    musaffaAt: null,
    zoyaStatus: "unknown" as const,
    zoyaAt: null,
  };
  return (
    <div className="row-3d border-b border-[var(--border)] last:border-b-0 last:rounded-b-[20px] hover:bg-[var(--surface2)]/60">
      <div className="flex items-stretch">
        <button
          type="button"
          aria-label={`Open ${row.ticker} details`}
          onClick={() => onOpen(row.ticker)}
          className="flex min-w-0 flex-1 items-center gap-2.5 px-3.5 py-2.5 text-left active:bg-[var(--surface2)]"
        >
          <span className="flex w-7 shrink-0 justify-center">
            <RankMark rank={rank} />
          </span>
          <TickerTile ticker={row.ticker} status={row.businessStatus} />
          <span className="min-w-0 flex-1 overflow-hidden">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="num text-[15px] font-bold tracking-tight">{row.ticker}</span>
              {isFireNews(row, nowMs) ? <FireSticker size={22} /> : isHotNews(row, nowMs) ? <HotChip /> : null}
              <BusinessBadge row={badgeRow} compact mode={mode} />
            </span>
            <span className="mt-0.5 block truncate text-xs text-[var(--dim)]">{row.name}</span>
            <span className="num mt-0.5 block truncate text-[11px] tracking-tight text-[var(--dim2)]">
              Opt Vol {fmtVol(row.volume)} · OI {fmtVol(row.openInterest)} · P/C{" "}
              {row.pcRatio != null ? row.pcRatio.toFixed(2) : "—"}
            </span>
          </span>
          <span className="flex w-[112px] shrink-0 flex-col items-end gap-1.5">
            <span className="num text-[15px] font-bold leading-none">{fmtPrice(price)}</span>
            <span
              className="pct-pill"
              style={{
                background: up
                  ? "linear-gradient(180deg, rgba(18,214,154,0.28), rgba(0,192,135,0.13))"
                  : "linear-gradient(180deg, rgba(255,110,110,0.26), rgba(255,92,92,0.12))",
                color: up ? "var(--gain)" : "var(--loss)",
              }}
            >
              {up ? <ArrowUpRight size={14} strokeWidth={3} aria-hidden /> : <ArrowDownRight size={14} strokeWidth={3} aria-hidden />} {fmtPct(pct)}
            </span>
          </span>
        </button>
      </div>
    </div>
  );
}

/* Cross-check: opens THIS stock's halal verdict page on the three checkers
   the user uses. URL patterns verified live Dec 2, 2026:
   Musaffa  musaffa.com/stock/AAPL/ · MX  muslimxchange.com/ticker/aapl/
   Zoya     zoya.finance/stocks/aapl */
function CrossCheck({ ticker }: { ticker: string }) {
  const upper = encodeURIComponent(ticker.toUpperCase());
  const lower = encodeURIComponent(ticker.toLowerCase());
  const links = [
    { name: "Musaffa", note: "AAOIFI screen", url: `https://musaffa.com/stock/${upper}/` },
    { name: "MX", note: "Muslim Xchange", url: `https://muslimxchange.com/ticker/${lower}/` },
    { name: "Zoya", note: "AAOIFI screen", url: `https://zoya.finance/stocks/${lower}` },
  ];
  return (
    <section aria-label={`Cross-check ${ticker} halal status`} className="mt-5">
      <h3 className="flex items-center gap-1.5 text-[13px] font-bold">
        <ShieldCheck size={15} style={{ color: "var(--accent)" }} aria-hidden />
        Cross-check this stock
      </h3>
      <div className="mt-2.5 grid grid-cols-3 gap-2">
        {links.map((l) => (
          <a
            key={l.name}
            href={l.url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Check ${ticker} on ${l.name}`}
            className="stat-3d flex min-h-[58px] flex-col items-center justify-center gap-0.5 px-2 py-2 text-center active:scale-[0.98]"
          >
            <span className="flex items-center gap-1 text-sm font-bold">
              {l.name}
              <ExternalLink size={12} className="text-[var(--dim)]" aria-hidden />
            </span>
            <span className="text-[10px] font-medium leading-tight text-[var(--dim)]">{l.note}</span>
          </a>
        ))}
      </div>
    </section>
  );
}

function DetailSheet({
  ticker,
  row,
  gainThreshold,
  onClose,
  onSetBusiness,
  mode = "list1",
  tickRef,
}: {
  ticker: string;
  row: Row | undefined;
  gainThreshold: number;
  onClose: () => void;
  onSetBusiness: (t: string, s: "clean" | "haram" | "auto") => void;
  mode?: "list1" | "list2";
  // Latest live tick for this ticker, written by App's liveTick
  // (FIX 4): the chart polls it itself instead of getting a price
  // prop that would re-render the sheet on every tick.
  tickRef: { current: SheetTick | null };
}) {
  const detail = useQuery({
    queryKey: ["ticker-detail", ticker],
    queryFn: () => api.getTickerDetail({ ticker }),
    // While the sheet is open, keep its live quote moving too.
    refetchInterval: 15_000,
  });
  const d = detail.data;
  const webullWebUrl = d?.webullUrl ?? null;
  const pct = d?.changePercent ?? row?.pctChange;
  const up = (pct ?? 0) >= 0;
  const rangePos =
    d?.price != null && d?.low != null && d?.high != null && d.high > d.low
      ? Math.min(100, Math.max(0, ((d.price - d.low) / (d.high - d.low)) * 100))
      : null;
  const [copied, setCopied] = useState(false);
  const copyTicker = async () => {
    try {
      await navigator.clipboard.writeText(ticker);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  /* COPY & OPEN WEBULL APP — Dec 4, at the user's direction:
     copy this stock's ticker, then open the Webull app with the
     plain webull:// scheme. The ticker is already on the
     clipboard when the app opens, so in the app he only has to
     paste it into search ("I only paste"). webull://quote/<TICKER>
     was tried and proven Dec 4 NOT to switch the ticker — the app
     just opens wherever it already was — so no ticker goes in the
     link. No Webull account connection, OAuth or API trading is
     involved, and no App Store, Shortcuts or Chrome link is used. */
  const copyAndOpenWebullApp = async () => {
    try {
      await navigator.clipboard.writeText(ticker);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
    window.location.href = "webull://";
  };
  const status = d?.businessStatus ?? row?.businessStatus ?? "unknown";
  const reason = d?.businessReason ?? row?.businessReason ?? "";
  const industry = d?.industry || row?.industry || "";
  // Latest headline for this stock (detail fetch wins, scan row is
  // the fallback) — shown with its UP / DOWN / NEUTRAL rating.
  const newsTitle = d?.newsTitle ?? row?.newsTitle ?? null;
  const newsUrl = d?.newsUrl ?? row?.newsUrl ?? null;
  const newsAt = d?.newsAt ?? row?.newsAt ?? null;
  const newsRating = d?.newsRating ?? row?.newsRating ?? null;
  const sheetFire = newsRating === "up" && newsAt != null && Date.now() - new Date(newsAt).getTime() < 15 * 60_000;
  const badgeRow: Row | undefined = row
    ? row
    : d
      ? ({
          ticker,
          name: d.name ?? ticker,
          price: d.price ?? 0,
          change: d.change ?? 0,
          pctChange: d.changePercent ?? 0,
          volume: 0,
          marketCap: d.marketCap ?? 0,
          nasdaqUrl: "",
          sector: d.sector,
          industry: d.industry,
          businessStatus: d.businessStatus,
          businessReason: d.businessReason,
          inHalalList: d.inHalalList,
          starred: false,
          avgVol: null,
          rvol: null,
          sharesOut: null,
          newsTitle: d.newsTitle,
          newsUrl: d.newsUrl,
          newsAt: d.newsAt,
          newsRating: d.newsRating,
          pillarsPassed: 0,
          mxStatus: d.mxStatus,
          mxAt: d.mxAt,
          musaffaStatus: d.musaffaStatus,
          musaffaAt: d.musaffaAt,
          zoyaStatus: d.zoyaStatus,
          zoyaAt: d.zoyaAt,
          halalSources: d.halalSources,
          list2Verdict: d.list2Verdict,
          list2Reason: d.list2Reason,
        } as Row)
      : undefined;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70" role="dialog" aria-modal="true" aria-label={`${ticker} details`}>
      {/* Backdrop: dim only, NO backdrop-blur. Dec 4: the blur plus the
          chart's canvas was the first suspect for the iPhone screen
          going black when a ticker was tapped — but the blackout
          came back after the blur was removed, so the blur was not
          the (only) cause. The sheet panel and the chart wrapper
          now get their own compositing layers (translateZ(0) +
          will-change + isolation) to isolate the canvas from the
          page's ~1s repaint churn — see ChartPanel. */}
      <div
        className="sheet-3d max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-[26px] p-5 pb-8"
        style={{ transform: "translateZ(0)", willChange: "transform", isolation: "isolate" }}
      >
        <div className="mx-auto mb-4 h-1.5 w-11 rounded-full bg-[var(--surface3)] shadow-inner" aria-hidden />
        <div className="mb-1 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <TickerTile ticker={ticker} status={status} size={54} />
            {sheetFire && <FireSticker size={30} />}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="num text-[26px] font-bold leading-none tracking-tight">{ticker}</span>
                {badgeRow && <BusinessBadge row={badgeRow} mode={mode} />}
              </div>
              <p className="mt-1.5 text-sm text-[var(--dim)]">{d?.name ?? row?.name ?? ""}</p>
              {industry && <p className="text-xs text-[var(--dim2)]">Business: {industry}</p>}
            </div>
          </div>
          <button type="button" aria-label="Close details" onClick={onClose} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface2)] text-[var(--dim)] shadow-md ring-1 ring-inset ring-white/5">
            <X size={16} aria-hidden />
          </button>
        </div>

        {detail.isPending ? (
          <p className="py-6 text-sm text-[var(--dim)]">Loading live quote…</p>
        ) : detail.isError ? (
          <p className="py-6 text-sm" style={{ color: "var(--loss)" }}>
            Couldn't load the live quote. The scan numbers below are from the last refresh.
          </p>
        ) : d && !d.found ? (
          <p className="py-3 text-sm text-[var(--dim)]">
            Live detail isn't available for this ticker right now — showing the latest scan numbers below.
          </p>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="num text-[42px] font-bold leading-none tracking-tight" style={{ textShadow: "0 2px 10px rgba(0,0,0,0.45)" }}>{fmtPrice(d?.price ?? row?.price ?? 0)}</span>
          {pct != null && (
            <span
              className="pct-pill"
              style={{
                background: up
                  ? "linear-gradient(180deg, rgba(18,214,154,0.28), rgba(0,192,135,0.13))"
                  : "linear-gradient(180deg, rgba(255,110,110,0.26), rgba(255,92,92,0.12))",
                color: up ? "var(--gain)" : "var(--loss)",
              }}
            >
              {up ? <ArrowUpRight size={15} strokeWidth={3} aria-hidden /> : <ArrowDownRight size={15} strokeWidth={3} aria-hidden />} {fmtPct(pct)}
            </span>
          )}
        </div>
        {d?.asOf && <p className="num mt-2 text-[11px] text-[var(--dim2)]">Quote as of {fmtEt(d.asOf)}</p>}

        {newsTitle && (
          <div className="mt-4 rounded-xl bg-[var(--surface2)] px-3.5 py-3 ring-1 ring-inset ring-white/5">
            <p className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">
              <Newspaper size={12} aria-hidden /> Latest headline
              {newsRating && <NewsRatingChip rating={newsRating} />}
              {newsAt && <span className="num font-semibold normal-case tracking-normal text-[var(--dim2)]">{fmtNewsAge(newsAt)}</span>}
            </p>
            {newsUrl ? (
              <a
                href={newsUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-1.5 block text-[13px] font-semibold leading-snug underline decoration-[var(--dim2)] underline-offset-2"
              >
                {newsTitle}
              </a>
            ) : (
              <p className="mt-1.5 text-[13px] font-semibold leading-snug">{newsTitle}</p>
            )}
          </div>
        )}

        {rangePos != null && d?.low != null && d?.high != null && (
          <div className="mt-5">
            <div className="flex justify-between text-[11px] text-[var(--dim)]">
              <span>Day low {fmtPrice(d.low)}</span>
              <span>Day high {fmtPrice(d.high)}</span>
            </div>
            <div className="relative mt-1.5 h-1.5 rounded-full bg-[var(--surface3)]">
              <div
                className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-[var(--surface)] shadow"
                style={{ left: `${rangePos}%`, background: "var(--accent)" }}
              />
            </div>
          </div>
        )}

        <dl className="mt-5 grid grid-cols-2 gap-2.5 text-sm">
          {[
            { label: "Volume", value: row ? fmtVol(row.volume) : "—" },
            { label: "Market cap", value: fmtCap(d?.marketCap ?? row?.marketCap ?? 0) },
            { label: "52-week low", value: d?.week52Low != null ? fmtPrice(d.week52Low) : "—" },
            { label: "52-week high", value: d?.week52High != null ? fmtPrice(d.week52High) : "—" },
          ].map((s) => (
            <div key={s.label} className="stat-3d px-3.5 py-3">
              <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dim)]">{s.label}</dt>
              <dd className="num mt-1 text-base font-bold">{s.value}</dd>
            </div>
          ))}
        </dl>

        {/* Live candlestick chart (user, Dec 4): 10s / 15s / 30s / 1m /
            5m, default 1m, black background with EMA 5 / 9 / 20 and
            VWAP overlays. Sits below the price header and stats, above
            the trade buttons. The chart reads the ~1s liveTick price
            from tickRef (App writes it; the panel polls it) so the
            forming candle moves between the chart's 5s refetches
            without re-rendering the sheet. Wrapped in an error
            boundary (FIX 4): a chart failure shows a fallback here
            instead of ever blanking the whole page. */}
        <ErrorBoundary fallback={<p className="mt-5 text-sm text-[var(--dim)]">Chart unavailable right now.</p>}>
          <ChartPanel ticker={ticker} tickRef={tickRef} />
        </ErrorBoundary>

        {/* Business-only verdict panel */}
        {status === "clean" && (
          <div className="mt-5 rounded-xl bg-[var(--halal-bg)] px-4 py-3 text-[13px] ring-1 ring-inset ring-[var(--accent)]/25">
            <strong style={{ color: "var(--accent)" }}>✓ Business clean — {reason}.</strong>
          </div>
        )}
        {status === "haram" && (
          <div className="mt-5 rounded-xl bg-[var(--loss-bg)] px-4 py-3 text-[13px] ring-1 ring-inset ring-[var(--loss)]/25">
            <strong style={{ color: "var(--loss)" }}>✕ Filtered out — haram business: {reason}.</strong>
          </div>
        )}
        {status === "unknown" && (
          <div className="mt-5 rounded-xl bg-[var(--warn-bg)] px-4 py-3 text-[13px] ring-1 ring-inset ring-[var(--warn)]/25">
            <strong className="text-[var(--warn)]">Business not verified yet.</strong>{" "}
            <span className="text-[var(--dim)]">{reason}</span>
          </div>
        )}
        {/* Halal panel: the three halal sources' own verdicts for
            this stock, with the checked dates and links — halal on
            ANY one of them puts the stock in the halal list */}
        {mode === "list2" && (() => {
          const verdict = d?.list2Verdict ?? row?.list2Verdict ?? "check";
          const halalSrc = d?.halalSources ?? row?.halalSources ?? [];
          const sources = [
            {
              name: "MX",
              full: "Muslim Xchange",
              status: d?.mxStatus ?? row?.mxStatus ?? "unknown",
              at: d?.mxAt ?? row?.mxAt ?? null,
              url: `https://muslimxchange.com/ticker/${ticker.toLowerCase()}/`,
              linkLabel: "See it on Muslim Xchange",
            },
            {
              name: "Musaffa",
              full: "Musaffa",
              status: d?.musaffaStatus ?? row?.musaffaStatus ?? "unknown",
              at: d?.musaffaAt ?? row?.musaffaAt ?? null,
              url: `https://musaffa.com/stock/${ticker.toUpperCase()}/`,
              linkLabel: "See it on Musaffa",
            },
            {
              name: "Zoya",
              full: "Zoya",
              status: d?.zoyaStatus ?? row?.zoyaStatus ?? "unknown",
              at: d?.zoyaAt ?? row?.zoyaAt ?? null,
              url: `https://zoya.finance/stocks/${ticker.toLowerCase()}`,
              linkLabel: "See it on Zoya",
            },
          ] as const;
          const word = (s: (typeof sources)[number]) =>
            s.status === "compliant"
              ? s.name === "Musaffa"
                ? "HALAL ✓"
                : "Shariah Compliant ✓"
              : s.status === "not_compliant"
                ? s.name === "Musaffa"
                  ? "NOT HALAL ✕"
                  : "NOT Shariah compliant ✕"
                : s.status === "doubtful"
                  ? "Doubtful ✕"
                  : s.at
                    ? "No verdict for this stock"
                    : "Not checked yet";
          return (
            <section aria-label={`Halal check for ${ticker}`} className="mt-5">
              <h3 className="flex items-center gap-1.5 text-[13px] font-bold">
                <ShieldCheck size={15} style={{ color: "var(--accent)" }} aria-hidden />
                Halal — MX · Musaffa · Zoya: {verdict === "halal" ? `HALAL — on ${halalSrc.join(" + ")}` : verdict === "out" ? "NOT HALAL" : "NOT CHECKED YET"}
              </h3>
              <dl className="mt-2.5 grid grid-cols-1 gap-2.5 text-sm">
                {sources.map((s) => (
                  <div key={s.name} className="stat-3d px-3.5 py-3">
                    <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dim)]">{s.full}</dt>
                    <dd
                      className="num mt-1 text-base font-bold"
                      style={{ color: s.status === "compliant" ? "var(--accent)" : s.status === "unknown" ? "var(--dim2)" : "var(--loss)" }}
                    >
                      {word(s)}
                    </dd>
                    <dd className="mt-0.5 text-[11px] text-[var(--dim2)]">
                      {s.full}'s own verdict
                      {s.at ? ` · checked ${new Date(s.at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}.{" "}
                      <a
                        href={s.url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2"
                      >
                        {s.linkLabel}
                      </a>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })()}

        <div className="mt-3 flex flex-wrap gap-2">
          {status !== "clean" && (
            <button
              type="button"
              aria-label={`Mark ${ticker} business clean`}
              onClick={() => onSetBusiness(ticker, "clean")}
              className="btn-3d inline-flex items-center gap-1.5 rounded-full px-4 text-sm font-bold"
            >
              <ShieldCheck size={15} strokeWidth={2.5} aria-hidden /> Mark business clean
            </button>
          )}
          {status !== "haram" && (
            <button
              type="button"
              aria-label={`Mark ${ticker} haram business`}
              onClick={() => onSetBusiness(ticker, "haram")}
              className="inline-flex items-center gap-1.5 rounded-full px-4 text-sm font-semibold shadow-md"
              style={{ background: "var(--loss-bg)", color: "var(--loss)" }}
            >
              <ShieldX size={15} strokeWidth={2.5} aria-hidden /> Mark haram business
            </button>
          )}
          {d?.hasOverride && (
            <button
              type="button"
              aria-label={`Reset ${ticker} to automatic screening`}
              onClick={() => onSetBusiness(ticker, "auto")}
              className="rounded-full border border-[var(--border)] px-4 text-sm font-medium"
            >
              Reset to auto screen
            </button>
          )}
        </div>

        {/* The 5 Pillars checklist for this stock (halal business is the
            verdict panel above; these are the five momentum pillars) */}
        {row && (
          <section aria-label={`Five pillars check for ${ticker}`} className="mt-5">
            <h3 className="flex items-center gap-1.5 text-[13px] font-bold">
              <Landmark size={15} style={{ color: "var(--accent)" }} aria-hidden />
              The 5 Pillars — {row.pillarsPassed}/5
            </h3>
            <ul className="mt-2.5 space-y-1.5">
              {[
                {
                  label: "Price Range",
                  rule: "$2.00 – $20.00",
                  pass: row.price >= 2 && row.price <= 20,
                  value: fmtPrice(row.price),
                },
                {
                  label: "Percentage Gain",
                  rule: gainThreshold === 2 ? "Up 2%+ pre-market" : "Up 10% or more",
                  pass: row.pctChange >= gainThreshold,
                  value: fmtPct(row.pctChange),
                },
                {
                  label: "Relative Volume",
                  rule: "At least 5× the average volume",
                  pass: row.rvol != null && row.rvol >= 5,
                  value:
                    row.rvol != null
                      ? `${row.rvol.toFixed(1)}× today${row.avgVol != null ? ` · Webull avg ${fmtVol(row.avgVol)}` : ""}`
                      : "Not checked for this stock",
                },
                {
                  label: "Share Float",
                  rule: "Under 10M shares",
                  pass: row.sharesOut != null && row.sharesOut < 10_000_000,
                  value: row.sharesOut != null ? `${fmtShares(row.sharesOut)} shares out` : "Not checked for this stock",
                },
                {
                  label: "News Catalyst",
                  rule: "Fresh headline within 4 hours",
                  // Judged exactly as the server judges it (same
                  // 5-minute future tolerance, same 4-hour window) so
                  // this checklist can never disagree with the
                  // server's pillarsPassed count for the same stock.
                  pass:
                    row.newsAt != null &&
                    new Date(row.newsAt).getTime() <= Date.now() + 5 * 60_000 &&
                    Date.now() - new Date(row.newsAt).getTime() <= 4 * 60 * 60_000,
                  value: row.newsTitle
                    ? `${row.newsTitle} (${fmtNewsAge(row.newsAt)})`
                    : "No headline found in the last scan",
                },
              ].map((p) => (
                <li
                  key={p.label}
                  className="flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-[13px]"
                  style={{
                    background: p.pass ? "var(--halal-bg)" : "var(--surface2)",
                    boxShadow: `inset 0 0 0 1px ${p.pass ? "rgba(0,214,150,0.25)" : "rgba(255,255,255,0.05)"}`,
                  }}
                >
                  <span
                    className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                    style={{
                      background: p.pass ? "var(--accent)" : "var(--surface3)",
                      color: p.pass ? "#03130c" : "var(--dim2)",
                    }}
                  >
                    {p.pass ? <Check size={12} strokeWidth={3.5} aria-hidden /> : <X size={12} strokeWidth={3} aria-hidden />}
                  </span>
                  <span className="min-w-0">
                    <span className="font-bold">{p.label}</span>{" "}
                    <span className="text-[var(--dim)]">· {p.rule}</span>
                    <span className="block truncate text-xs text-[var(--dim)]" title={p.value}>{p.value}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <CrossCheck ticker={ticker} />

        <div className="mt-6 flex flex-col gap-2">
          {/* WEBULL WEBSITE — the trade route: a plain https link to
              this stock's own page on the Webull website (its US
              stocks quote pages), where the user logs in to his
              account and buys and sells. When no per-stock page is
              known, it falls back to Webull's US stocks page —
              https://www.webull.com/quote/us/stocks — the direct
              link the user asked for (not the Webull homepage).
              The Webull website button uses target="webull" (a
              NAMED tab, Dec 4): the first tap opens one Webull tab
              and later taps reuse that same already-logged-in tab
              instead of opening a fresh tab that asks to log in
              again. Do not change it back to _blank. (The "Copy &
              Open Webull App" button below is the exception: it
              uses the webull:// app scheme and must NOT target a
              named tab.) */}
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dim)]">
            Webull — trade this stock
          </p>
          <a
            href={webullWebUrl ?? WEBULL_STOCKS_URL}
            target="webull"
            rel="noreferrer"
            aria-label="Webull"
            className="btn-3d flex min-h-11 items-center justify-center gap-1.5 rounded-2xl px-4 text-[15px] font-bold"
          >
            Webull <ExternalLink size={17} strokeWidth={2.5} aria-hidden />
          </a>
          {/* COPY & OPEN WEBULL APP — directly under the Webull
              button, at the user's direction (Dec 4). Copies the
              ticker, then opens the Webull app with plain
              webull:// — in the app he only pastes the ticker
              into search. webull://quote/<TICKER> was tried and
              proven Dec 4 NOT to switch the ticker, so no ticker
              goes in the link. webulltrade:// never worked — never
              use it. A custom-scheme link must NOT target a named
              browser tab, so this button has no target attribute.
              No Webull account connection, OAuth or API trading
              is involved, and no App Store, Shortcuts or Chrome
              link is used. */}
          <button
            type="button"
            onClick={copyAndOpenWebullApp}
            aria-label="Copy ticker and open in Webull App"
            className="flex min-h-11 items-center justify-center gap-1.5 rounded-2xl bg-[var(--surface2)] px-4 text-[15px] font-bold shadow-md ring-1 ring-inset ring-white/10"
          >
            Copy &amp; Open Webull App <ExternalLink size={17} strokeWidth={2.5} aria-hidden />
          </button>
          {/* Copy-ticker fallback: search the ticker in Webull
              yourself if the web page doesn't load. */}
          <div className="rounded-2xl bg-[var(--surface2)] px-4 py-3 text-[13px] leading-relaxed text-[var(--dim)] ring-1 ring-inset ring-white/5">
            <p className="flex flex-wrap items-center gap-2">
              <span>
                Or open Webull yourself and search{" "}
                <span className="num font-bold text-[var(--text)]">{ticker}</span>:
              </span>
              <button
                type="button"
                onClick={copyTicker}
                aria-label={`Copy ticker ${ticker} to paste into Webull`}
                className="rounded-full border border-[var(--accent)]/50 px-3 py-1 text-xs font-bold text-[var(--accent)]"
              >
                {copied ? "Copied ✓" : `Copy ${ticker}`}
              </button>
            </p>
          </div>
          {row && (
            <a
              href={row.nasdaqUrl}
              target="_blank"
              rel="noreferrer"
              className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-[var(--surface2)] px-4 text-sm font-semibold shadow-md ring-1 ring-inset ring-white/5"
            >
              Full quote on Nasdaq.com <ExternalLink size={13} className="text-[var(--dim)]" aria-hidden />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  // FIX 4 (Dec 4) — sheet-open gates. While a detail sheet is open
  // the ~1s liveTick must NOT push the fresh dashboard into the
  // React Query cache: that re-renders the whole page (200 rows,
  // hero, stats AND the sheet + chart) every second, and ~1s after
  // the tap that repaint storm is what blacked the entire iPhone
  // screen out and left it black. Instead:
  // - selectedRef mirrors `selected` for the tick loop / clock.
  // - pendingDashboardRef holds the latest fresh snapshot while
  //   the sheet is open; it is flushed into the cache the moment
  //   the sheet closes, so the list jumps straight to the newest data.
  // - sheetTickRef holds the open ticker's latest price/volume;
  //   the chart reads it on its own interval (see ChartPanel), so
  //   ticks keep flowing to the chart without re-rendering App.
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;
  const pendingDashboardRef = useRef<Dash | null>(null);
  const sheetTickRef = useRef<SheetTick | null>(null);
  const [showFiltered, setShowFiltered] = useState(false);
  const [filter, setFilter] = useState("");
  // Which list is on screen: "clean business" = Webull Top Gainers,
  // business clean only, NO price limit; "halal" = the same ranking,
  // also with NO price limit, halal on MX, Musaffa or Zoya; "option"
  // = Webull's Options Opportunities equities ranking. EACH of the
  // first two carries its own inside switch (5 Pillars); the option
  // list carries its own Vol / OI switch and its own clean / halal
  // switch. The top choice AND each list's inside choice are
  // remembered separately on this device, so the dashboard reopens
  // exactly where he left each list.
  const [listMode, setListMode] = useState<"list1" | "list2" | "option">(() => {
    try {
      const saved = window.localStorage.getItem("halal-list-mode");
      return saved === "list2" || saved === "option" ? saved : "list1";
    } catch {
      return "list1";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("halal-list-mode", listMode);
    } catch {
      // Storage unavailable (private mode etc.) — the switch still works.
    }
  }, [listMode]);
  // Options view switches: which ranking (Vol / OI) and which
  // halal cut (clean business / halal), remembered per device.
  const [optionRank, setOptionRank] = useState<OptionRankKind>(() => {
    try {
      return window.localStorage.getItem("halal-option-rank") === "oi" ? "oi" : "vol";
    } catch {
      return "vol";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("halal-option-rank", optionRank);
    } catch {
      // Storage unavailable — the switch still works.
    }
  }, [optionRank]);
  const [optionList, setOptionList] = useState<"clean" | "halal">(() => {
    try {
      return window.localStorage.getItem("halal-option-list") === "halal" ? "halal" : "clean";
    } catch {
      return "clean";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("halal-option-list", optionList);
    } catch {
      // Storage unavailable — the switch still works.
    }
  }, [optionList]);
  const [list1View, setList1View] = useState<"main" | "pillars">(() => {
    try {
      const saved = window.localStorage.getItem("halal-list1-view");
      if (saved === "pillars" || saved === "main") return saved;
      // Migration: the old standalone 5 Pillars tab reopens as
      // the clean-business inside 5 Pillars view (its halal rule
      // was the business screen's).
      return window.localStorage.getItem("halal-list-mode") === "pillars" ? "pillars" : "main";
    } catch {
      return "main";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("halal-list1-view", list1View);
    } catch {
      // Storage unavailable — the switch still works.
    }
  }, [list1View]);
  const [list2View, setList2View] = useState<"main" | "pillars">(() => {
    try {
      return window.localStorage.getItem("halal-list2-view") === "pillars" ? "pillars" : "main";
    } catch {
      return "main";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("halal-list2-view", list2View);
    } catch {
      // Storage unavailable — the switch still works.
    }
  }, [list2View]);
  // Phone / Laptop view switch (user, Dec 4: on his laptop the
  // dashboard still looks like a phone layout — he wants a switch
  // for a proper full-screen desktop look). Phone = the current
  // narrow mobile layout, exactly as it is now. Laptop = a wide
  // full-screen desktop layout (see the main container below and
  // the .view-laptop rules in theme.css). Remembered per device,
  // so the laptop stays on Laptop and the phone stays on Phone.
  const [viewMode, setViewMode] = useState<"phone" | "laptop">(() => {
    try {
      return window.localStorage.getItem("halal-view-mode") === "laptop" ? "laptop" : "phone";
    } catch {
      return "phone";
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("halal-view-mode", viewMode);
    } catch {
      // Storage unavailable — the switch still works.
    }
  }, [viewMode]);
  const isLaptop = viewMode === "laptop";
  const isList2 = listMode === "list2";
  const isOption = listMode === "option";
  // The active list's inside view: "pillars" shows that list's own
  // 5 Pillars (its own halal rule + all five pillars). The option
  // list has no 5 Pillars view.
  const inPillars = !isOption && (isList2 ? list2View : list1View) === "pillars";
  // Badges and the detail sheet speak the ACTIVE list's language:
  // clean business (and its 5 Pillars) uses the business screen;
  // halal (and its 5 Pillars) uses the MX / Musaffa / Zoya verdicts.
  const badgeMode: "list1" | "list2" = isList2 || (isOption && optionList === "halal") ? "list2" : "list1";
  const dash = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.getDashboard({}),
  });
  // Options rankings: fetched only while the option list is on
  // screen, refreshed every 60s (Webull's free options data is
  // ~15-min delayed, so a 1s poll would buy nothing).
  const optionsQuery = useQuery({
    queryKey: ["options"],
    queryFn: () => api.getOptions({}),
    enabled: isOption,
    refetchInterval: 60_000,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["dashboard"] });

  // Background Refresh state (Dec 4): the server answers a manual
  // Refresh in ~1s and runs the scan in the background, so the
  // button must not spin until the mutation returns — it spins
  // until the new scan actually LANDS (scanAsOf newer than the
  // baseline recorded at tap time, picked up by the ~1s liveTick).
  // A failed mutation (couldn't even start the scan) still shows
  // the "Refresh failed" banner; a background scan that is still
  // running never shows it. Safety timeout: never spin past 90s.
  const [scanning, setScanning] = useState(false);
  const [scanBaseline, setScanBaseline] = useState<string | null>(null);

  const refresh = useMutation({
    mutationFn: () => api.refreshScan({ source: "manual" }),
    onSuccess: (data) => {
      if (data.started) {
        setScanBaseline(data.asOf);
        setScanning(true);
      }
      invalidate();
    },
  });

  useEffect(() => {
    if (!scanning) return;
    const cur = dash.data?.scanAsOf;
    if (cur && (!scanBaseline || cur > scanBaseline)) {
      setScanning(false);
      invalidate();
      return;
    }
    const t = window.setTimeout(() => setScanning(false), 90_000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning, scanBaseline, dash.data?.scanAsOf]);
  // Instant scan on open (user, Dec 2: "I want the scan to be instant,
  // no delay at all"): the stored snapshot renders immediately, and a
  // fresh scan fires in the background the moment the dashboard opens
  // — no waiting for the next scheduled slot. When it lands, the
  // dashboard query invalidates and the fresh rows swap in. A failed
  // background scan is silent: the page keeps the last good snapshot
  // with its real "Updated" time.
  // Dec 4: skip the kick when the stored scan is already fresh
  // (<2 min old) — every open used to fire a full scan (~200 D1
  // row-writes), which helped exhaust the free daily write limit.
  const kickScan = useMutation({
    mutationFn: () => api.refreshScan({ source: "manual" }),
    onSuccess: invalidate,
    onError: () => {},
  });
  const kickedRef = useRef(false);
  useEffect(() => {
    if (kickedRef.current) return;
    if (dash.isPending) return;
    const asOf = dash.data?.scanAsOf ? Date.parse(dash.data.scanAsOf) : NaN;
    if (Number.isFinite(asOf) && Date.now() - asOf < 120_000) return;
    kickedRef.current = true;
    kickScan.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dash.isPending, dash.data?.scanAsOf, kickScan]);

  // LIVE polling — Webull-style (user, Dec 2: "It doesn't scan
  // instantly like in Webull — I want it same"; then "make it more
  // fast", then "make the scanning more faster as possible really
  // fast"). While the page is open and visible, liveTick re-fetches
  // Webull's Top Gainers on the server and returns the whole
  // dashboard, so prices, %, ranks, the business screen and the 5
  // Pillars all update in place. The fast tick is lightweight: the
  // server re-fetches ONLY the Webull ranking (price / % / rank /
  // volume) and re-runs the screen from its cached business map;
  // the heavier 5 Pillars enrichment (average volume, float,
  // headlines) refreshes in the background on the every-minute full
  // scan. The loop runs immediately on open, then ticks START every
  // ~1 second during a live session (start-to-start pacing — see the
  // loop itself), so fresh data lands about every second: Webull's
  // ranking answers in ~0.8-1s and the server floors ticks at 0.4s,
  // backing off automatically if Webull ever rate-limits (the header
  // reports that instead of claiming 1s). Outside the session it
  // slows to once a minute since the lists barely move.
  // A failed tick keeps the last good data — the header's
  // seconds-ago counter keeps climbing, which is the honest delay
  // signal. Hidden pages don't fetch at all.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      if (cancelled) return;
      // START-TO-START pacing (user, Dec 3: "make this dash fast
      // second by second"): the next tick is due 1s after THIS one
      // STARTED, not 1s after it finished. The server round-trip
      // itself takes most of a second (Webull's ranking fetch), so
      // waiting a full second after each fetch landed the updates
      // only every ~2s — subtracting the elapsed fetch time makes
      // fresh price / % / rank / volume actually land on screen
      // about every second. If a fetch ever runs long, the next
      // tick fires immediately (delay 0) rather than drifting.
      const startedAt = Date.now();
      let liveSession = true;
      if (document.visibilityState === "visible") {
        try {
          const fresh = await api.liveTick({});
          if (!cancelled) {
            const openTicker = selectedRef.current;
            if (openTicker) {
              // Sheet open (FIX 4): do NOT push the snapshot into
              // the cache — that re-renders the whole page every
              // second behind the sheet. Stash it for the flush on
              // close, and feed only this ticker's tick to the chart.
              pendingDashboardRef.current = fresh;
              const row = findRowInDashboard(fresh, openTicker);
              if (row) sheetTickRef.current = { price: row.price, volume: row.volume, at: Date.now() };
            } else {
              queryClient.setQueryData(["dashboard"], fresh);
            }
            liveSession = fresh.live;
          }
        } catch {
          liveSession = true;
        }
      }
      if (!cancelled) {
        const nextDelay = liveSession ? Math.max(0, 1_000 - (Date.now() - startedAt)) : 60_000;
        timer = window.setTimeout(tick, nextDelay);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [queryClient]);

  // One-second clock driving the header's live date/time display
  // and the LIVE "updated Xs ago" counter. FIX 4 (Dec 4): frozen
  // while a detail sheet is open — the header is hidden behind the
  // sheet anyway, and this interval is the second ~1s full-page
  // re-render (on top of liveTick) in the repaint storm that
  // blacked the screen out. It resumes the moment the sheet closes.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => {
      if (selectedRef.current) return;
      setNowMs(Date.now());
    }, 1_000);
    return () => window.clearInterval(t);
  }, []);
  const star = useMutation({
    mutationFn: (t: string) => api.toggleStar({ ticker: t }),
    onSuccess: invalidate,
  });
  const setBusiness = useMutation({
    mutationFn: async (v: { ticker: string; status: "clean" | "haram" | "auto" }) =>
      await api.setBusinessOverride({ ticker: v.ticker, status: v.status }),
    onSuccess: () => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["ticker-detail"] });
    },
  });
  const data = dash.data;
  // The active list + inside view drives everything below: hero,
  // main list, stats and Filtered Out all swap together. In a
  // 5 Pillars inside view the main list IS that list's pillar
  // qualifiers — clean business: business-clean + all five pillars;
  // halal: halal on MX / Musaffa / Zoya + all five pillars.
  const mainList = inPillars
    ? isList2
      ? // The server already sends only halal 5/5 rows in
        // list2PillarMovers; this client-side re-check is a hard
        // guarantee that the halal 5 Pillars can NEVER render a
        // partial passer — or a stock no source calls halal — as a
        // qualifier, whatever a future server change might send.
        (data?.list2PillarMovers ?? []).filter((r) => r.pillarsPassed === 5 && r.list2Verdict === "halal")
      : // Same hard guarantee for the clean-business 5 Pillars: only
        // business-clean 5/5 rows from pillarMovers can render.
        (data?.pillarMovers ?? []).filter((r) => r.pillarsPassed === 5 && r.businessStatus === "clean")
    : isList2
      ? (data?.list2Gainers ?? [])
      : (data?.marketGainers ?? []);
  const filteredList = isList2 ? (data?.list2Filtered ?? []) : (data?.haramFiltered ?? []);
  // Options view: the active ranking (Vol / OI), cut by the active
  // halal list — clean business keeps business-clean names, halal
  // keeps names halal on MX / Musaffa / Zoya. Everything else is
  // the options Filtered Out below.
  const optionRankRows = optionsQuery.data ? (optionRank === "vol" ? optionsQuery.data.vol : optionsQuery.data.oi) : [];
  const optionMain =
    optionList === "clean"
      ? optionRankRows.filter((r) => r.businessStatus === "clean")
      : optionRankRows.filter((r) => r.list2Verdict === "halal");
  const optionFiltered =
    optionList === "clean"
      ? optionRankRows.filter((r) => r.businessStatus === "haram")
      : optionRankRows.filter((r) => r.list2Verdict !== "halal");
  // Live price/% overlay for option rows: when the ticker is also
  // in the Top Gainers snapshot, the dashboard's ~1s tick is
  // fresher than the rank's own (15-min delayed) price.
  const liveByTicker = new Map<string, Row>();
  if (data) {
    for (const r of [
      ...data.marketGainers,
      ...data.pillarMovers,
      ...data.haramFiltered,
      ...data.list2Gainers,
      ...data.list2PillarMovers,
      ...data.list2Filtered,
    ]) {
      if (!liveByTicker.has(r.ticker)) liveByTicker.set(r.ticker, r);
    }
  }
  // An option row as a ScanRow, so the detail sheet can open for a
  // ticker that is only in the options ranking (its live quote and
  // source verdicts come from getTickerDetail instead).
  const optionRowAsRow = (o: OptionRow): Row => ({
    ticker: o.ticker,
    name: o.name,
    price: o.price,
    change: o.change,
    pctChange: o.pctChange,
    volume: 0,
    marketCap: 0,
    nasdaqUrl: "",
    sector: "",
    industry: "",
    businessStatus: o.businessStatus,
    businessReason: o.businessReason,
    inHalalList: false,
    starred: false,
    avgVol: null,
    rvol: null,
    sharesOut: null,
    newsTitle: o.newsTitle,
    newsUrl: o.newsUrl,
    newsAt: o.newsAt,
    newsRating: o.newsRating,
    pillarsPassed: 0,
    mxStatus: "unknown",
    mxAt: null,
    musaffaStatus: "unknown",
    musaffaAt: null,
    zoyaStatus: "unknown",
    zoyaAt: null,
    halalSources: o.halalSources,
    list2Verdict: o.list2Verdict,
    list2Reason: o.list2Reason,
  });
  const selectedRow = data
    ? [...data.marketGainers, ...data.pillarMovers, ...data.haramFiltered, ...data.list2Gainers, ...data.list2PillarMovers, ...data.list2Filtered].find((r) => r.ticker === selected) ??
      (selected && optionsQuery.data
        ? [...optionsQuery.data.vol, ...optionsQuery.data.oi].map(optionRowAsRow).find((r) => r.ticker === selected)
        : undefined)
    : undefined;
  // FIX 4 (Dec 4) — sheet open/close bookkeeping for the liveTick
  // gate above. On open, seed the chart's tick ref with the row's
  // price at tap time so the chart has a tick before the next
  // liveTick lands (~1s). On close, flush the latest stashed
  // snapshot into the cache so the list jumps straight to the
  // newest data, and clear the tick ref. The dashboard then
  // resumes its normal ~1s live updates immediately.
  useEffect(() => {
    if (selected) {
      if (selectedRow) {
        sheetTickRef.current = { price: selectedRow.price, volume: selectedRow.volume, at: Date.now() };
      }
    } else {
      if (pendingDashboardRef.current) {
        queryClient.setQueryData(["dashboard"], pendingDashboardRef.current);
        pendingDashboardRef.current = null;
      }
      sheetTickRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  // The hero is the #1 gainer of the list's main view; a 5 Pillars
  // inside view leads with its rules header instead of a hero, and
  // the option list has no hero.
  const hero = isOption || inPillars ? undefined : mainList[0];
  const marketFiltered = mainList.filter(
    (r) => !filter || r.ticker.includes(filter.toUpperCase()) || r.name.toLowerCase().includes(filter.toLowerCase()),
  );
  const optionFilteredRows = optionMain.filter(
    (r) => !filter || r.ticker.includes(filter.toUpperCase()) || r.name.toLowerCase().includes(filter.toLowerCase()),
  );
  // LIVE freshness: seconds since the snapshot on screen was actually
  // scanned (server asOf), ticking every second. >6s old during a
  // live session (several missed ~1s ticks) means ticks are failing —
  // shown as "reconnecting", never hidden.
  const asOfMs = data?.asOf ? new Date(data.asOf).getTime() : null;
  const ageSec = asOfMs != null ? Math.max(0, Math.round((nowMs - asOfMs) / 1000)) : null;
  const isLive = !!data?.live;
  const liveStale = isLive && ageSec != null && ageSec > 6;
  const liveBackedOff = !!data?.liveBackedOff;

  return (
    <div className={`relative min-h-screen text-[var(--text)]${isLaptop ? " view-laptop" : ""}`}>
      <div className="scene" aria-hidden />
      <div className="safe-area-top" aria-hidden />
      <main className={`relative mx-auto w-full pb-12 ${isLaptop ? "max-w-7xl px-6" : "max-w-2xl px-4"}`}>
        {/* Header */}
        <header className="pt-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="flex items-center gap-2 text-[26px] font-extrabold leading-tight tracking-tight">
                <TrendingUp size={24} strokeWidth={2.75} style={{ color: "var(--accent)" }} aria-hidden />
                MTS
              </h1>
              <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-[var(--dim)]">
                <span className="badge-3d rounded-md bg-[var(--surface2)] px-1.5 py-0.5 font-bold text-[var(--text)] ring-1 ring-inset ring-white/5">
                  {isOption ? "WEBULL OPTIONS" : inPillars ? "$2–$20 · 5 PILLARS" : "ALL PRICES"}
                </span>
                <span className="badge-3d inline-flex items-center gap-1 rounded-md bg-[var(--halal-bg)] px-1.5 py-0.5 font-bold text-[var(--accent)] ring-1 ring-inset ring-[var(--accent)]/30">
                  <ShieldCheck size={11} strokeWidth={2.75} aria-hidden />{" "}
                  {isOption ? "OPTIONS" : isList2 ? "HALAL · MX · MUSAFFA · ZOYA" : "CLEAN BUSINESS"}
                </span>
                <span>{isOption ? "Options Opportunities" : (data?.sourceLabel ?? "Webull Top Gainers")}</span>
              </p>
            </div>
            <button
              type="button"
              aria-label="Refresh scan now"
              onClick={() => refresh.mutate()}
              disabled={refresh.isPending || scanning}
              className="btn-3d mt-1 inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-bold"
              style={{ opacity: refresh.isPending || scanning ? 0.65 : 1 }}
            >
              <RefreshCw size={15} strokeWidth={2.75} className={refresh.isPending || scanning ? "animate-spin" : ""} aria-hidden />
              {refresh.isPending || scanning ? "Scanning…" : "Refresh"}
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px]">
            <span className="relative flex h-2.5 w-2.5">
              <span
                className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60"
                style={{ background: isLive && !liveStale ? "var(--gain)" : "var(--warn)" }}
              />
              <span
                className="relative inline-flex h-2.5 w-2.5 rounded-full"
                style={{ background: isLive && !liveStale ? "var(--gain)" : "var(--warn)" }}
              />
            </span>
            {isLive ? (
              <>
                <span
                  className="badge-3d inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-extrabold tracking-[0.14em]"
                  style={{
                    background: liveStale ? "var(--warn-bg)" : "var(--halal-bg)",
                    color: liveStale ? "var(--warn)" : "var(--gain)",
                  }}
                >
                  LIVE
                </span>
                <span className="num text-[13px] font-bold tracking-tight text-[var(--text)]" aria-label="Current date and time, Eastern Time">
                  {fmtClock(nowMs)}
                </span>
                <span className="num text-xs text-[var(--dim)]">
                  {liveStale
                    ? `· Last update ${ageSec ?? "—"}s ago — reconnecting…`
                    : liveBackedOff
                      ? `· Updated ${ageSec ?? 0}s ago · slowed down — Webull is rate-limiting, retrying slower`
                      : `· Updated ${ageSec ?? 0}s ago · updates every ~1s while open`}
                </span>
              </>
            ) : (
              <>
                <span className="font-bold">{data?.marketOpen ? "Market Open" : "Market Closed"}</span>
                <span className="num text-[13px] font-bold tracking-tight text-[var(--text)]" aria-label="Current date and time, Eastern Time">
                  {fmtClock(nowMs)}
                </span>
                <span className="num text-xs text-[var(--dim)]">
                  · Updated {fmtEt(data?.asOf ?? null)} · Live updates run 4 AM–8 PM ET on trading days
                </span>
              </>
            )}
          </div>
        </header>

        {/* Phone / Laptop view switch — sits in the header area,
            right above the list tabs. Phone keeps the
            current narrow mobile layout; Laptop switches the whole
            page to a wide full-screen desktop layout. */}
        <div className="mt-4 flex items-center justify-end gap-2" role="group" aria-label="Choose phone or laptop view">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim2)]">View</span>
          {(["phone", "laptop"] as const).map((v) => {
            const active = viewMode === v;
            return (
              <button
                key={v}
                type="button"
                aria-pressed={active}
                aria-label={`Switch to ${v === "phone" ? "Phone" : "Laptop"} view`}
                onClick={() => setViewMode(v)}
                className="rounded-full px-3.5 py-1.5 text-xs font-extrabold"
                style={
                  active
                    ? {
                        background: "linear-gradient(180deg, rgba(18,214,154,0.22), rgba(0,192,135,0.10))",
                        color: "var(--accent)",
                        boxShadow: "inset 0 0 0 1.5px rgba(0,214,150,0.55), 0 4px 12px rgba(0,0,0,0.35)",
                      }
                    : { color: "var(--dim)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.06)" }
                }
              >
                {v === "phone" ? "Phone" : "Laptop"}
              </button>
            );
          })}
        </div>

        {/* The list switch: three lists side by side, one tap apart.
            Each button keeps its own color whether selected or not —
            selected just makes the same color stronger. */}
        <div className="card-3d mt-4 grid grid-cols-3 gap-2 p-2" role="group" aria-label="Choose which list to view">
          {(
            [
              {
                key: "list1",
                icon: <ShieldCheck size={15} strokeWidth={2.5} aria-hidden />,
                title: "clean business",
                sub: "Business only · all prices",
                aria: "Show clean business: Webull Top Gainers, business clean only, no price limit",
                color: "#f7b955",
                bg: "linear-gradient(180deg, rgba(247,185,85,0.22), rgba(247,185,85,0.10))",
                ring: "rgba(247,185,85,0.55)",
              },
              {
                key: "list2",
                icon: <BadgeCheck size={15} strokeWidth={2.5} aria-hidden />,
                title: "halal",
                sub: "MX • Musaffa • Zoya Verified",
                aria: "Show halal: Webull Top Gainers at any price that are halal on Muslim Xchange, Musaffa or Zoya",
                color: "var(--accent)",
                bg: "linear-gradient(180deg, rgba(18,214,154,0.22), rgba(0,192,135,0.10))",
                ring: "rgba(0,214,150,0.55)",
              },
              {
                key: "option",
                icon: <Layers size={15} strokeWidth={2.5} aria-hidden />,
                title: "option",
                sub: "Options Opportunities",
                aria: "Show options: Webull Options Opportunities equities ranking",
                color: "#aab8c5",
                bg: "linear-gradient(180deg, rgba(148,163,184,0.22), rgba(148,163,184,0.10))",
                ring: "rgba(148,163,184,0.55)",
              },
            ] as const
          ).map((t) => {
            const active = listMode === t.key;
            return (
              <button
                key={t.key}
                type="button"
                aria-pressed={active}
                aria-label={t.aria}
                onClick={() => setListMode(t.key)}
                className="rounded-2xl px-2.5 py-2 text-left"
                style={
                  active
                    ? {
                        background: t.bg,
                        boxShadow: `inset 0 0 0 1.5px ${t.ring}, inset 0 1px 0 rgba(255,255,255,0.10), 0 4px 12px rgba(0,0,0,0.35)`,
                      }
                    : { boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.06)" }
                }
              >
                <span className="flex items-center gap-1.5 text-xs font-extrabold tracking-tight" style={{ color: t.color, opacity: active ? 1 : 0.75 }}>
                  {t.icon} {t.title}
                </span>
                <span className="mt-0.5 block text-[10px] leading-snug text-[var(--dim)]">{t.sub}</span>
              </button>
            );
          })}
        </div>
        {/* The inside switch: every list has its own 5 Pillars
            inside it — clean business follows the business screen +
            all five pillars; halal follows MX / Musaffa / Zoya +
            all five pillars. Each list remembers its own choice. */}
        {!isOption && (
        <div className="card mt-2.5 grid grid-cols-2 gap-1.5 p-1.5" role="group" aria-label={isList2 ? "Choose halal or its 5 Pillars view" : "Choose clean business or its 5 Pillars view"}>
          {(
            [
              {
                key: "main",
                icon: isList2 ? <BadgeCheck size={14} strokeWidth={2.5} aria-hidden /> : <ShieldCheck size={14} strokeWidth={2.5} aria-hidden />,
                title: isList2 ? "halal" : "clean business",
                aria: isList2
                  ? "Show halal main view: Webull Top Gainers halal on Muslim Xchange, Musaffa or Zoya"
                  : "Show clean business main view: Webull Top Gainers, business clean only",
              },
              {
                key: "pillars",
                icon: <Landmark size={14} strokeWidth={2.5} aria-hidden />,
                title: "5 Pillars",
                aria: isList2
                  ? "Show halal 5 Pillars: stocks halal on Muslim Xchange, Musaffa or Zoya that also pass all five pillars"
                  : "Show clean business 5 Pillars: business-clean stocks passing all five pillars",
              },
            ] as const
          ).map((t) => {
            const active = (isList2 ? list2View : list1View) === t.key;
            return (
              <button
                key={t.key}
                type="button"
                aria-pressed={active}
                aria-label={t.aria}
                onClick={() => (isList2 ? setList2View(t.key) : setList1View(t.key))}
                className="flex min-h-9 items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-extrabold tracking-tight"
                style={
                  active
                    ? {
                        color: "var(--accent)",
                        background: "linear-gradient(180deg, rgba(18,214,154,0.20), rgba(0,192,135,0.09))",
                        boxShadow: "inset 0 0 0 1.5px rgba(0,214,150,0.5), inset 0 1px 0 rgba(255,255,255,0.08)",
                      }
                    : { color: "var(--dim)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.05)" }
                }
              >
                {t.icon} {t.title}
              </button>
            );
          })}
        </div>
        )}
        {/* Options switches: which ranking (Vol / OI) and which
            halal cut (clean business / halal) — each ranking has
            the same two halal lists. */}
        {isOption && (
          <>
            <div className="card mt-2.5 grid grid-cols-2 gap-1.5 p-1.5" role="group" aria-label="Choose Equities by volume or by open interest">
              {(
                [
                  { key: "vol", title: "Equities (Vol)", aria: "Show options ranked by total option volume" },
                  { key: "oi", title: "Equities (OI)", aria: "Show options ranked by total open interest" },
                ] as const
              ).map((t) => {
                const active = optionRank === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    aria-pressed={active}
                    aria-label={t.aria}
                    onClick={() => setOptionRank(t.key)}
                    className="flex min-h-9 items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-extrabold tracking-tight"
                    style={
                      active
                        ? {
                            color: "#aab8c5",
                            background: "linear-gradient(180deg, rgba(148,163,184,0.20), rgba(148,163,184,0.09))",
                            boxShadow: "inset 0 0 0 1.5px rgba(148,163,184,0.5), inset 0 1px 0 rgba(255,255,255,0.08)",
                          }
                        : { color: "var(--dim)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.05)" }
                    }
                  >
                    {t.title}
                  </button>
                );
              })}
            </div>
            <div className="card mt-2 grid grid-cols-2 gap-1.5 p-1.5" role="group" aria-label="Choose clean business or halal options">
              {(
                [
                  {
                    key: "clean",
                    icon: <ShieldCheck size={14} strokeWidth={2.5} aria-hidden />,
                    title: "clean business",
                    color: "#f7b955",
                    bg: "linear-gradient(180deg, rgba(247,185,85,0.20), rgba(247,185,85,0.09))",
                    ring: "rgba(247,185,85,0.5)",
                    aria: "Show business-clean options",
                  },
                  {
                    key: "halal",
                    icon: <BadgeCheck size={14} strokeWidth={2.5} aria-hidden />,
                    title: "halal",
                    color: "var(--accent)",
                    bg: "linear-gradient(180deg, rgba(18,214,154,0.20), rgba(0,192,135,0.09))",
                    ring: "rgba(0,214,150,0.5)",
                    aria: "Show options halal on Muslim Xchange, Musaffa or Zoya",
                  },
                ] as const
              ).map((t) => {
                const active = optionList === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    aria-pressed={active}
                    aria-label={t.aria}
                    onClick={() => setOptionList(t.key)}
                    className="flex min-h-9 items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-extrabold tracking-tight"
                    style={
                      active
                        ? {
                            color: t.color,
                            background: t.bg,
                            boxShadow: `inset 0 0 0 1.5px ${t.ring}, inset 0 1px 0 rgba(255,255,255,0.08)`,
                          }
                        : { color: "var(--dim)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.05)" }
                    }
                  >
                    {t.icon} {t.title}
                  </button>
                );
              })}
            </div>
            {optionsQuery.data && (
              <p className="num mt-2 px-1 text-[11px] text-[var(--dim2)]">
                Webull options data as of{" "}
                {fmtEt(optionRank === "vol" ? optionsQuery.data.volAsOf : optionsQuery.data.oiAsOf)} · 15-min delayed
              </p>
            )}
          </>
        )}

        {refresh.isError && (
          <p className="mt-3 rounded-xl bg-[var(--loss-bg)] px-4 py-3 text-sm font-medium" style={{ color: "var(--loss)" }}>
            Refresh failed — showing the last good scan. Check your connection and try again.
          </p>
        )}
        {setBusiness.isError && (
          <p className="mt-3 rounded-xl bg-[var(--loss-bg)] px-4 py-3 text-sm font-medium" style={{ color: "var(--loss)" }}>
            Couldn't save that business verdict — try again.
          </p>
        )}

        {/* Universe stats — the tiles follow the active list and
            its inside view: clean business counts the whole ranking
            (no price limit), halal counts its all-prices universe,
            and a 5 Pillars inside view leads with that list's own
            pillar qualifiers. */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {(isOption
            ? [
                { label: "Ranked", value: optionRankRows.length.toLocaleString(), sub: optionRank === "vol" ? "by total option volume" : "by total open interest", color: "var(--text)", glow: "rgba(147,161,175,0.5)", icon: <Layers size={13} aria-hidden /> },
                optionList === "halal"
                  ? { label: "Halal", value: optionMain.length.toLocaleString(), sub: "halal on MX, Musaffa or Zoya", color: "var(--accent)", glow: "rgba(0,214,150,0.65)", icon: <ShieldCheck size={13} aria-hidden /> }
                  : { label: "Business clean", value: optionMain.length.toLocaleString(), sub: "passed the screen", color: "#f7b955", glow: "rgba(247,185,85,0.6)", icon: <ShieldCheck size={13} aria-hidden /> },
                optionList === "halal"
                  ? { label: "To check", value: optionRankRows.filter((r) => r.list2Verdict === "check").length.toLocaleString(), sub: "no verdict from the 3 yet", color: "var(--warn)", glow: "rgba(247,185,85,0.6)", icon: <CircleHelp size={13} aria-hidden /> }
                  : { label: "To check", value: optionRankRows.filter((r) => r.businessStatus === "unknown").length.toLocaleString(), sub: "not verified yet", color: "var(--warn)", glow: "rgba(247,185,85,0.6)", icon: <CircleHelp size={13} aria-hidden /> },
                { label: "Filtered out", value: optionFiltered.length.toLocaleString(), sub: optionList === "halal" ? "not halal · or still checking" : "haram business", color: "var(--loss)", glow: "rgba(255,99,99,0.55)", icon: <ShieldX size={13} aria-hidden /> },
              ]
            : [
            { label: "Webull gainers", value: data ? data.gainersCount.toLocaleString() : "—", sub: "all prices — no limit", color: "var(--text)", glow: "rgba(147,161,175,0.5)", icon: <Layers size={13} aria-hidden /> },
            inPillars
              ? isList2
                ? { label: "Pass all 5 pillars", value: data ? data.list2PillarCount.toLocaleString() : "—", sub: "halal + 5/5", color: "var(--accent)", glow: "rgba(0,214,150,0.65)", icon: <Landmark size={13} aria-hidden /> }
                : { label: "Pass all 5 pillars", value: data ? data.pillarCount.toLocaleString() : "—", sub: "business-clean + 5/5", color: "var(--accent)", glow: "rgba(0,214,150,0.65)", icon: <Landmark size={13} aria-hidden /> }
              : isList2
                ? { label: "Halal", value: data ? data.list2PassCount.toLocaleString() : "—", sub: "halal on MX, Musaffa or Zoya", color: "var(--accent)", glow: "rgba(0,214,150,0.65)", icon: <ShieldCheck size={13} aria-hidden /> }
                : { label: "Business clean", value: data ? data.cleanCount.toLocaleString() : "—", sub: "passed the screen", color: "#f7b955", glow: "rgba(247,185,85,0.6)", icon: <ShieldCheck size={13} aria-hidden /> },
            isList2
              ? { label: "To check", value: data ? data.list2CheckCount.toLocaleString() : "—", sub: "no verdict from the 3 yet", color: "var(--warn)", glow: "rgba(247,185,85,0.6)", icon: <CircleHelp size={13} aria-hidden /> }
              : { label: "To check", value: data ? data.unknownCount.toLocaleString() : "—", sub: "not verified yet", color: "var(--warn)", glow: "rgba(247,185,85,0.6)", icon: <CircleHelp size={13} aria-hidden /> },
            isList2
              ? { label: "Filtered out", value: data ? data.list2FilteredCount.toLocaleString() : "—", sub: "not halal · or still checking", color: "var(--loss)", glow: "rgba(255,99,99,0.55)", icon: <ShieldX size={13} aria-hidden /> }
              : { label: "Filtered out", value: data ? data.haramCount.toLocaleString() : "—", sub: "haram business", color: "var(--loss)", glow: "rgba(255,99,99,0.55)", icon: <ShieldX size={13} aria-hidden /> },
          ]).map((s) => (
            <div key={s.label} className="stat-3d px-3 py-2.5" style={{ "--stat-glow": s.glow } as CSSProperties}>
              <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider" style={{ color: s.color }}>
                {s.icon} {s.label}
              </p>
              <p className="num mt-1.5 text-[22px] font-bold leading-none" style={{ color: s.color, textShadow: "0 2px 8px rgba(0,0,0,0.4)" }}>{s.value}</p>
              <p className="mt-1 text-[11px] text-[var(--dim2)]">{s.sub}</p>
            </div>
          ))}
        </div>

        {dash.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">Running your first scan…</p>}
        {dash.isError && (
          <p className="py-10 text-center text-sm" style={{ color: "var(--loss)" }}>
            Couldn't load the dashboard. Pull Refresh to try again.
          </p>
        )}
        {data && !data.asOf && (
          <div className="card mt-6 p-5 text-center">
            <p className="font-bold">No scan yet</p>
            <p className="mt-1 text-sm text-[var(--dim)]">The market feed didn't answer. Tap Refresh to run the scan.</p>
          </div>
        )}

        {/* Hero: #1 on the one list */}
        {hero && (
          <div className="hero-wrap mt-5">
            <button
              type="button"
              aria-label={`Open top Webull gainer ${hero.ticker}`}
              onClick={() => setSelected(hero.ticker)}
              className="hero-3d block w-full overflow-hidden rounded-[22px] p-4 text-left text-white"
            >
              <span className="hero-shine" aria-hidden />
              {/* Decorative glow only — no giant % watermark text: it sat
                  behind the price and the % pill, so the price rendered
                  on top of the watermark digits and was hard to read. */}
              <span
                className="pointer-events-none absolute -right-12 -top-12 h-48 w-48 rounded-full"
                style={{ background: "radial-gradient(circle, rgba(46,230,171,0.20), transparent 70%)" }}
                aria-hidden
              />
              <span className="relative flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-white/10 px-2 py-1 text-[10px] font-bold tracking-[0.14em] text-emerald-300 shadow-inner ring-1 ring-inset ring-white/15">
                  <TrendingUp size={12} strokeWidth={2.75} aria-hidden /> #1 TOP GAINER · ALL PRICES
                </span>
                {(() => {
                  const heroPass = isList2
                    ? hero.list2Verdict === "halal"
                    : hero.businessStatus === "clean";
                  const heroLabel = isList2
                    ? `HALAL — ${hero.halalSources.join(" + ")} ✓`
                    : hero.businessStatus === "clean"
                      ? "BUSINESS CLEAN"
                      : "CHECK BUSINESS";
                  return (
                    <span
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-bold tracking-wide shadow-md"
                      style={{
                        background: heroPass ? "rgba(0,192,135,0.25)" : "rgba(245,176,76,0.25)",
                        color: heroPass ? "#3ce8b2" : "#f5b04c",
                      }}
                    >
                      {heroPass ? (
                        <><ShieldCheck size={11} strokeWidth={2.75} aria-hidden /> {heroLabel}</>
                      ) : (
                        <><CircleHelp size={11} strokeWidth={2.75} aria-hidden /> {heroLabel}</>
                      )}
                    </span>
                  );
                })()}
              </span>
              <span className="relative mt-4 flex items-end justify-between gap-3">
                <span className="flex min-w-0 items-center gap-3.5">
                  <TickerTile ticker={hero.ticker} status={hero.businessStatus} size={58} />
                  {isFireNews(hero, nowMs) && <FireSticker size={34} />}
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="num block text-[38px] font-bold leading-none tracking-tight" style={{ textShadow: "0 3px 14px rgba(0,0,0,0.5)" }}>{hero.ticker}</span>
                      {!isFireNews(hero, nowMs) && isHotNews(hero, nowMs) && <HotChip />}
                    </span>
                    <span className="mt-1.5 block truncate text-sm text-white/70">{hero.name}</span>
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="num block text-[22px] font-bold leading-none" style={{ textShadow: "0 2px 8px rgba(0,0,0,0.45)" }}>{fmtPrice(hero.price)}</span>
                  <span
                    className="num mt-2 inline-flex items-center gap-0.5 rounded-[9px] px-2.5 py-1.5 text-lg font-bold leading-none text-[#03130c]"
                    style={{
                      background: "linear-gradient(180deg, #2fe6ab, #00c087)",
                      boxShadow: "inset 0 1px 0 rgba(255,255,255,0.5), inset 0 -2px 0 rgba(0,70,48,0.35), 0 6px 16px rgba(0,0,0,0.4)",
                    }}
                  >
                    <ArrowUpRight size={18} strokeWidth={3} aria-hidden /> {fmtPct(hero.pctChange)}
                  </span>
                </span>
              </span>
              <span className="num relative mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/10 pt-3 text-xs text-white/75">
                {hero.newsTitle ? (
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <Newspaper size={12} className="shrink-0" style={{ color: "var(--accent)" }} aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-sans font-semibold normal-case tracking-normal text-white/85">{hero.newsTitle}</span>
                    {hero.newsRating && <NewsRatingChip rating={hero.newsRating} />}
                    <span className="shrink-0">{fmtNewsAge(hero.newsAt)}</span>
                  </span>
                ) : (
                  <span>{isList2 ? hero.list2Reason : `Business: ${hero.businessReason}`}</span>
                )}
                <span>Vol {fmtVol(hero.volume)}</span>
                <span>Cap {fmtCap(hero.marketCap)}</span>
                <span className="inline-flex items-center gap-1 font-bold text-emerald-300">
                  Tap — open details <ChevronRight size={13} strokeWidth={2.75} aria-hidden />
                </span>
              </span>
            </button>
            <div className="hero-floor" aria-hidden />
          </div>
        )}

        {/* The main list: the ACTIVE list + inside view's stocks.
            Clean business = Webull Top Gainers at every price,
            business-only screen. Halal = the same ranking at every
            price, halal on MX / Musaffa / Zoya. A 5 Pillars inside
            view = that list's own halal rule + all five pillars.
            Option = Webull's Options Opportunities ranking. */}
        <section aria-label={isOption ? "Options opportunities" : inPillars ? "Five pillars halal movers" : "Webull top gainers"} className="mt-7">
          <div className="flex items-end justify-between gap-3">
            <div>
              {isOption ? (
                <h2 className="text-xl font-extrabold tracking-tight">
                  Options — Equities ({optionRank === "vol" ? "Vol" : "OI"}) · {optionList === "halal" ? "halal" : "clean business"}
                </h2>
              ) : inPillars ? (
                <h2 className="flex items-center gap-2 text-xl font-extrabold tracking-tight">
                  <Landmark size={20} strokeWidth={2.5} style={{ color: "var(--accent)" }} aria-hidden />
                  The 5 Pillars — {isList2 ? "halal" : "clean business"}
                </h2>
              ) : (
                <h2 className="text-xl font-extrabold tracking-tight">Top Gainers{isList2 ? " — halal" : " — clean business"}</h2>
              )}
            </div>
            <span className="num shrink-0 rounded-full bg-[var(--surface2)] px-3 py-1.5 text-xs font-bold text-[var(--dim)]">
              {isOption
                ? `${optionFilteredRows.length} shown`
                : inPillars
                  ? `${marketFiltered.length} qualify`
                  : `${marketFiltered.length} shown`}
            </span>
          </div>
          <div className="relative mt-3">
            <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[var(--dim2)]" aria-hidden>
              <Search size={16} />
            </span>
            <input
              aria-label="Filter gainers by ticker or company"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Search ticker or company…"
              className="input-well w-full rounded-2xl py-3 pl-10 pr-4 text-sm placeholder:text-[var(--dim2)]"
            />
          </div>
          <div className="card-3d mt-3 overflow-hidden">
            {(isOption ? optionFilteredRows.length > 0 : marketFiltered.length > 0) && (
              <div className="num flex items-center gap-3 border-b border-[var(--border)] bg-[var(--surface2)]/50 px-4 py-2.5 text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--dim2)]">
                <span className="w-7 text-center">#</span>
                <span className="w-[46px] shrink-0" aria-hidden />
                <span className="flex-1">Symbol</span>
                <span className="pr-10 text-right">Price · Change</span>
              </div>
            )}
            {isOption
              ? optionFilteredRows.map((r, i) => {
                  const live = liveByTicker.get(r.ticker);
                  return (
                    <OptionRow
                      key={r.ticker}
                      row={r}
                      rank={i + 1}
                      onOpen={setSelected}
                      mode={badgeMode}
                      nowMs={nowMs}
                      livePrice={live?.price}
                      livePct={live?.pctChange}
                    />
                  );
                })
              : inPillars
                ? marketFiltered.map((r, i) => (
                    <PillarListRow key={r.ticker} row={r} rank={i + 1} onOpen={setSelected} onStar={(t) => star.mutate(t)} mode={badgeMode} nowMs={nowMs} />
                  ))
                : marketFiltered.map((r, i) => (
                    <StockRow key={r.ticker} row={r} rank={i + 1} onOpen={setSelected} onStar={(t) => star.mutate(t)} mode={badgeMode} nowMs={nowMs} />
                  ))}
            {isOption && optionsQuery.isPending && (
              <p className="px-4 py-6 text-center text-sm text-[var(--dim)]">Loading options…</p>
            )}
            {isOption && optionsQuery.isError && (
              <p className="px-4 py-6 text-center text-sm" style={{ color: "var(--loss)" }}>
                Couldn't load the options ranking. Pull Refresh to try again.
              </p>
            )}
            {isOption && optionsQuery.data && optionFilteredRows.length === 0 && (
              <p className="px-4 py-6 text-center text-sm text-[var(--dim)]">
                {filter
                  ? "No options match that search."
                  : optionList === "halal"
                    ? "No ranked option is halal on MX, Musaffa or Zoya yet — everything else is in Filtered Out below."
                    : "No ranked options passed the business screen yet."}
              </p>
            )}
            {!isOption && data && marketFiltered.length === 0 && !inPillars && (
              <p className="px-4 py-6 text-center text-sm text-[var(--dim)]">
                {filter
                  ? "No gainers match that search."
                  : isList2
                    ? "No gainer is halal on MX, Musaffa or Zoya in the last scan yet — everything else is in Filtered Out below."
                    : "No gainers passed the business screen in the last scan."}
              </p>
            )}
            {!isOption && data && marketFiltered.length === 0 && inPillars && (
              <div className="px-4 py-6 text-center">
                {filter ? (
                  <p className="text-sm text-[var(--dim)]">No pillar stocks match that search.</p>
                ) : (
                  <p className="font-bold">No stock passes all 5 pillars right now</p>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Filtered out — haram business (clean business) / not
            halal on MX, Musaffa or Zoya, or not checked yet (halal).
            A 5 Pillars inside view shows only its qualifiers, no
            filtered panel. */}
        {((isOption && optionFiltered.length > 0) || (!isOption && data && !inPillars && filteredList.length > 0)) && (
          <section aria-label="Filtered out" className="mt-7">
            <button
              type="button"
              aria-expanded={showFiltered}
              onClick={() => setShowFiltered((v) => !v)}
              className="flex w-full items-center justify-between rounded-2xl border px-3.5 py-3 text-[15px] font-bold shadow-lg"
              style={{ borderColor: "rgba(255,92,92,0.4)", background: "linear-gradient(180deg, rgba(255,92,92,0.18), rgba(255,92,92,0.09))", color: "var(--loss)", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.08), 0 10px 24px rgba(0,0,0,0.35)" }}
            >
              <span className="inline-flex items-center gap-1.5">
                <ShieldX size={16} strokeWidth={2.5} aria-hidden />{" "}
                {isList2 || (isOption && optionList === "halal")
                  ? `Filtered Out — Not Halal on MX / Musaffa / Zoya, or Not Checked Yet (${isOption ? optionFiltered.length : filteredList.length})`
                  : `Filtered Out — Haram Business (${isOption ? optionFiltered.length : filteredList.length})`}
              </span>
              {showFiltered ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}
            </button>
            {showFiltered && (
              <div className="card-3d mt-2 overflow-hidden">
                {(isOption ? optionFiltered.map(optionRowAsRow) : filteredList).map((r, i) => (
                  <FilteredRow
                    key={r.ticker}
                    row={r}
                    rank={i + 1}
                    onOpen={setSelected}
                    onMarkClean={(t) => setBusiness.mutate({ ticker: t, status: "clean" })}
                    mode={badgeMode}
                  />
                ))}
              </div>
            )}
          </section>
        )}

      </main>

      {selected && (
        <ErrorBoundary
          fallback={
            <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70" role="dialog" aria-modal="true">
              <div className="sheet-3d w-full max-w-lg rounded-t-[26px] p-5 pb-8">
                <p className="text-sm text-[var(--dim)]">Something went wrong opening this stock.</p>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="btn-3d mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold"
                >
                  Close
                </button>
              </div>
            </div>
          }
        >
          <DetailSheet
            ticker={selected}
            row={selectedRow}
            gainThreshold={data?.gainThreshold ?? 10}
            onClose={() => setSelected(null)}
            onSetBusiness={(t, s) => setBusiness.mutate({ ticker: t, status: s })}
            mode={badgeMode}
            tickRef={sheetTickRef}
          />
        </ErrorBoundary>
      )}
    </div>
  );
}
