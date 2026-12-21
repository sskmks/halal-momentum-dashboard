import { Component, memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownRight, ArrowUpRight, BadgeCheck, ChevronDown, ChevronRight, CircleHelp,
  ExternalLink, Flame, Layers, Newspaper, RefreshCw, Search, ShieldCheck, ShieldX, Star,
  X,
} from "lucide-react";
import { api, type ApiResponse } from "./api";
import { ChartPanel } from "./ChartPanel";
import { groupRows, statusLabelKind, type CardGroup } from "./groups";
import { highMomentumRows, momentumSideRows, type MomentumSide } from "./momentum";
import { SocialLinks } from "./SocialLinks";
import type { ScanRow, SessionKind, SheetTick } from "./types";

type Dash = ApiResponse<typeof api, "getDashboard">;
type Row = ScanRow;
type BadgeMode = "list1" | "list2";

class ErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  constructor(props: { fallback: ReactNode; children: ReactNode }) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: unknown) { console.error("Detail sheet failed", err); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

const fmtPrice = (n: number) => `$${n.toFixed(2)}`;
const fmtPct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
function fmtVol(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return `${Math.round(n)}`;
}
function fmtCap(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(0)}M`;
  return n > 0 ? `$${n.toFixed(0)}` : "—";
}
function ageText(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "";
  const mins = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = mins / 60;
  return `${h % 1 === 0 ? h.toFixed(0) : h.toFixed(1)}h`;
}
function fmtEt(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit",
  }).format(new Date(iso)) + " ET";
}
const ET_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric",
  hour: "numeric", minute: "2-digit", second: "2-digit",
});

type FloatLike = { displaySharesOut?: number | null; sharesOut?: number | null };
type RvolLike = { displayRvol?: number | null; displayRvolEstimated?: boolean; rvol?: number | null };
const dispFloat = (r: FloatLike) => r.displaySharesOut ?? r.sharesOut ?? null;
const dispRvol = (r: RvolLike) => r.displayRvol ?? r.rvol ?? null;
const fmtFloat = (r: FloatLike) => { const v = dispFloat(r); return v != null ? fmtVol(v) : "—"; };
const fmtRvol = (r: RvolLike) => {
  const v = dispRvol(r);
  return v != null ? `${r.displayRvolEstimated ? "~" : ""}${v.toFixed(1)}x` : "—";
};

type NewsHeat = { newsAt: string | null; newsRating: "up" | "down" | "neutral" | null; newsHot?: boolean };
function isFreshNews(row: NewsHeat, nowMs: number): boolean {
  if (row.newsHot) return true;
  if (row.newsRating !== "up" || !row.newsAt) return false;
  const age = nowMs - new Date(row.newsAt).getTime();
  return age >= -5 * 60_000 && age < 4 * 60 * 60_000;
}

/* Exactly ONE big 🔥 + age beside the ticker; HOT is text-only.
   Own slow interval: ages never re-render the whole list. */
const FireBadge = memo(function FireBadge({ newsAt }: { newsAt: string | null }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 20_000);
    return () => window.clearInterval(id);
  }, []);
  const age = ageText(newsAt, Date.now());
  return (
    <span className="inline-flex shrink-0 items-center gap-1" title="Fresh news">
      <span className="fire-emoji" aria-label="Fresh news">🔥</span>
      {age && <span className="num text-[11px] font-bold text-[#ffb03a]">{age}</span>}
      <span className="hot-chip">HOT</span>
    </span>
  );
});

function NewsRatingChip({ rating }: { rating: "up" | "down" | "neutral" }) {
  const color = rating === "up" ? "var(--gain)" : rating === "down" ? "var(--loss)" : "var(--dim)";
  const bg = rating === "up" ? "var(--halal-bg)" : rating === "down" ? "var(--loss-bg)" : "var(--surface2)";
  return (
    <span className="badge-3d inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-extrabold tracking-wide" style={{ color, background: bg }}>
      {rating === "up" ? <ArrowUpRight size={11} strokeWidth={3} aria-hidden /> : rating === "down" ? <ArrowDownRight size={11} strokeWidth={3} aria-hidden /> : null}
      {rating === "up" ? "UP" : rating === "down" ? "DOWN" : "NEUTRAL"}
    </span>
  );
}

const WEBULL_STOCKS_URL = "https://www.webull.com/quote/us/stocks";

function BusinessBadge({ row, mode = "list1" }: { row: Row; mode?: BadgeMode }) {
  const base = "badge-3d inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold tracking-wide ring-1 ring-inset";
  if (mode === "list2") {
    if (row.list2Verdict === "halal") return <span className={`${base} bg-[var(--halal-bg)] text-[var(--accent)] ring-[var(--accent)]/30`} title={row.list2Reason}><ShieldCheck size={11} strokeWidth={2.75} aria-hidden /> HALAL</span>;
    if (row.list2Verdict === "out") return <span className={`${base} bg-[var(--loss-bg)] text-[var(--loss)] ring-[var(--loss)]/30`} title={row.list2Reason}><ShieldX size={11} strokeWidth={2.75} aria-hidden /> NOT HALAL</span>;
    return <span className={`${base} bg-[var(--warn-bg)] text-[var(--warn)] ring-[var(--warn)]/30`} title={row.list2Reason}><CircleHelp size={11} strokeWidth={2.75} aria-hidden /> CHECK</span>;
  }
  if (row.businessStatus === "clean") return <span className={`${base} bg-[var(--halal-bg)] text-[var(--accent)] ring-[var(--accent)]/30`} title={row.businessReason}><ShieldCheck size={11} strokeWidth={2.75} aria-hidden /> CLEAN</span>;
  if (row.businessStatus === "haram") return <span className={`${base} bg-[var(--loss-bg)] text-[var(--loss)] ring-[var(--loss)]/30`} title={row.businessReason}><ShieldX size={11} strokeWidth={2.75} aria-hidden /> HARAM</span>;
  return <span className={`${base} bg-[var(--warn-bg)] text-[var(--warn)] ring-[var(--warn)]/30`} title={row.businessReason}><CircleHelp size={11} strokeWidth={2.75} aria-hidden /> CHECK BUSINESS</span>;
}

/* Tiny status pill in every list view — the ONLY status pill in a
   list row, priority from statusLabelKind. Same badge-3d pill family
   as BusinessBadge, one size smaller. Since Dec 19 it sits on its
   OWN line directly above the ticker (see .mts-symbol in theme.css),
   so it never shares width with the ticker/country: shrink-0 and no
   truncation — the full word always shows and the price/% column can
   never cover it. */
function StatusLabel({ row }: { row: Row }) {
  const base = "badge-3d inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-[8.5px] font-bold tracking-wide ring-1 ring-inset";
  switch (statusLabelKind(row)) {
    case "halal":
      return <span className={`${base} bg-[var(--halal-bg)] text-[var(--accent)] ring-[var(--accent)]/30`} title={row.list2Reason}><ShieldCheck size={9} strokeWidth={2.75} className="shrink-0" aria-hidden /><span>halal</span></span>;
    case "clean":
      return <span className={`${base} bg-[var(--warn-bg)] text-[var(--warn)] ring-[var(--warn)]/30`} title={row.businessReason}><ShieldCheck size={9} strokeWidth={2.75} className="shrink-0" aria-hidden /><span>clean</span></span>;
    case "haram":
      return <span className={`${base} bg-[var(--loss-bg)] text-[var(--loss)] ring-[var(--loss)]/30`} title={row.businessStatus === "haram" ? row.businessReason : row.list2Reason}><ShieldX size={9} strokeWidth={2.75} className="shrink-0" aria-hidden /><span>haram</span></span>;
    case "unknown":
      return <span className={`${base} bg-[var(--surface2)] text-[var(--dim)] ring-white/10`} title={row.businessReason}><CircleHelp size={9} strokeWidth={2.75} className="shrink-0" aria-hidden /><span>unknown</span></span>;
  }
}

function RankMark({ rank }: { rank: number }) {
  if (rank >= 1 && rank <= 3) return <span className={`num rank-${rank}`}>{rank}</span>;
  return <span className="num text-center text-[13px] font-semibold text-[var(--dim2)]">{rank}</span>;
}

function PctPill({ pct }: { pct: number }) {
  const up = pct >= 0;
  return (
    <span className="pct-pill" style={{
      background: up ? "linear-gradient(180deg, rgba(18,214,154,0.28), rgba(0,192,135,0.13))" : "linear-gradient(180deg, rgba(255,110,110,0.26), rgba(255,92,92,0.12))",
      color: up ? "var(--gain)" : "var(--loss)",
    }}>
      {up ? <ArrowUpRight size={13} strokeWidth={3} aria-hidden /> : <ArrowDownRight size={13} strokeWidth={3} aria-hidden />}
      {fmtPct(pct)}
    </span>
  );
}

/* One line, NO headline text ever. Memoized + structural sharing. */
const StockRow = memo(function StockRow({ row, rank, onOpen, onStar }: {
  row: Row; rank: number; onOpen: (t: string) => void; onStar: (t: string) => void;
}) {
  const fresh = isFreshNews(row, Date.now());
  return (
    <div className="row-3d mts-row border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--surface2)]/60">
      <button type="button" aria-label={`Open ${row.ticker} details`} onClick={() => onOpen(row.ticker)} className="mts-row-main">
        <span className="mts-rank"><RankMark rank={rank} /></span>
        <span className="mts-symbol">
          <span className="mts-symbol-label"><StatusLabel row={row} /></span>
          <span className="mts-symbol-main">
            <span className="num text-[15px] font-bold tracking-tight">{row.ticker}</span>
            {row.displayCountry ? <span className="text-[11px] font-semibold text-[var(--dim)]">{row.displayCountry}</span> : null}
            {fresh && <FireBadge newsAt={row.newsAt} />}
            <span className="mts-name">{row.name}</span>
          </span>
        </span>
        <span className="mts-pricepct">
          <span className="num text-[14px] font-bold leading-tight">{fmtPrice(row.price)}</span>
          <PctPill pct={row.pctChange} />
        </span>
        <span className="num mts-num mts-float text-[13px] text-[var(--dim)]" title="Float">{fmtFloat(row)}</span>
        <span className="num mts-num mts-rvol text-[13px] text-[var(--dim)]" title="RVOL">{fmtRvol(row)}</span>
      </button>
      <button type="button" aria-label={row.starred ? `Unstar ${row.ticker}` : `Star ${row.ticker}`}
        onClick={() => onStar(row.ticker)} className="mts-star"
        style={{ color: row.starred ? "var(--warn)" : "var(--dim2)" }}>
        <Star size={17} fill={row.starred ? "var(--warn)" : "transparent"} strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
});

/* Isolated 1s clock + Last update: only this span re-renders. */
const HeaderClock = memo(function HeaderClock({ asOf, live, backedOff, marketOpen }: {
  asOf: string | null; live: boolean; backedOff: boolean; marketOpen: boolean;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);
  const asOfMs = asOf ? new Date(asOf).getTime() : null;
  const ageSec = asOfMs != null ? Math.max(0, Math.round((nowMs - asOfMs) / 1000)) : null;
  const stale = live && ageSec != null && ageSec > 5;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
      <span className="relative flex h-2.5 w-2.5" aria-hidden>
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style={{ background: live && !stale ? "var(--gain)" : "var(--warn)" }} />
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full" style={{ background: live && !stale ? "var(--gain)" : "var(--warn)" }} />
      </span>
      {live ? (
        <span className="badge-3d inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-extrabold tracking-[0.14em]"
          style={{ background: stale ? "var(--warn-bg)" : "var(--halal-bg)", color: stale ? "var(--warn)" : "var(--gain)" }}>LIVE</span>
      ) : (
        <span className="font-bold">{marketOpen ? "Market Open" : "Market Closed"}</span>
      )}
      <span className="num text-[13px] font-bold tracking-tight" aria-label="Current date and time, Eastern Time">
        {ET_CLOCK.format(new Date(nowMs))} ET
      </span>
      <span className="num text-xs text-[var(--dim)]">
        {!live
          ? ""
          : stale
            ? `· Last update ${ageSec ?? "—"}s ago — reconnecting…`
            : ageSec != null
              ? `· Last update ${ageSec}s ago${backedOff ? " · slowed — rate-limited" : ""}`
              : `· Updated ${fmtEt(asOf)}`}
      </span>
    </div>
  );
});

/* Latest news (24h only), refreshed ~3s while open. Falls back to the
   legacy single headline if the endpoint is missing (old backend). */
function LatestNews({ ticker, fallback }: {
  ticker: string;
  fallback: { title: string | null; url: string | null; at: string | null; rating: "up" | "down" | "neutral" | null };
}) {
  const news = useQuery({
    queryKey: ["ticker-news", ticker],
    queryFn: () => api.getTickerNews({ ticker }),
    refetchInterval: 3_000,
    retry: false,
  });
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 20_000);
    return () => window.clearInterval(id);
  }, []);
  const now = Date.now();
  const items = (news.data?.items ?? [])
    .filter((i) => i.title && now - new Date(i.at).getTime() <= 24 * 60 * 60_000 && new Date(i.at).getTime() <= now + 5 * 60_000)
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  const fallbackItem =
    news.isError && fallback.title && fallback.at && now - new Date(fallback.at).getTime() <= 24 * 60 * 60_000
      ? [{ title: fallback.title, url: fallback.url, at: fallback.at, rating: fallback.rating }]
      : [];
  const shown = items.length > 0 ? items : fallbackItem;
  return (
    <section aria-label={`Latest news for ${ticker}`} className="mt-5">
      <h3 className="flex items-center gap-1.5 text-[13px] font-bold">
        <Newspaper size={15} style={{ color: "var(--accent)" }} aria-hidden /> Latest news
      </h3>
      {news.isPending ? (
        <p className="mt-2 text-sm text-[var(--dim)]">Loading news…</p>
      ) : shown.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--dim)]">No news in the last 24 hours</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {shown.map((i, idx) => (
            <li key={`${i.at}-${idx}`} className="rounded-xl bg-[var(--surface2)] px-3.5 py-3 ring-1 ring-inset ring-white/5">
              <p className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-[var(--dim)]">
                {i.rating && <NewsRatingChip rating={i.rating} />}
                <span className="num font-semibold text-[var(--dim2)]">{ageText(i.at, now)} ago</span>
              </p>
              {i.url ? (
                <a href={i.url} target="_blank" rel="noreferrer" className="mt-1 block text-[13px] font-semibold leading-snug underline decoration-[var(--dim2)] underline-offset-2">{i.title}</a>
              ) : (
                <p className="mt-1 text-[13px] font-semibold leading-snug">{i.title}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* Live price in the sheet, read from the tick ref: only this re-renders. */
function LivePrice({ tickRef, fallbackPrice, fallbackPct }: {
  tickRef: { current: SheetTick | null }; fallbackPrice: number; fallbackPct: number | null;
}) {
  const prevClose = fallbackPct != null && fallbackPrice > 0 ? fallbackPrice / (1 + fallbackPct / 100) : null;
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 1_000);
    return () => window.clearInterval(id);
  }, []);
  const price = tickRef.current?.price ?? fallbackPrice;
  const livePct = prevClose && prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : fallbackPct;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <span className="num text-[42px] font-bold leading-none tracking-tight" style={{ textShadow: "0 2px 10px rgba(0,0,0,0.45)" }}>
        {fmtPrice(price)}
      </span>
      {livePct != null && <PctPill pct={livePct} />}
    </div>
  );
}

const DetailSheet = memo(function DetailSheet({ ticker, row, onClose, onSetBusiness, onStar, mode, tickRef, sidePanel }: {
  ticker: string;
  row: Row | undefined;
  onClose: () => void;
  onSetBusiness: (t: string, s: "clean" | "haram" | "auto") => void;
  onStar: (t: string) => void;
  mode: BadgeMode;
  tickRef: { current: SheetTick | null };
  sidePanel?: boolean;
}) {
  const detail = useQuery({
    queryKey: ["ticker-detail", ticker],
    queryFn: () => api.getTickerDetail({ ticker }),
    refetchInterval: 15_000,
  });
  const d = detail.data;
  const [copied, setCopied] = useState(false);
  const [starred, setStarred] = useState(!!row?.starred);
  useEffect(() => { setStarred(!!row?.starred); }, [ticker, row?.starred]);
  const copyTicker = async () => {
    try { await navigator.clipboard.writeText(ticker); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); }
  };
  const copyAndOpenWebullApp = async () => {
    try { await navigator.clipboard.writeText(ticker); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); }
    window.location.href = "webull://";
  };
  const status = d?.businessStatus ?? row?.businessStatus ?? "unknown";
  const reason = d?.businessReason ?? row?.businessReason ?? "";
  const industry = d?.industry || row?.industry || "";
  const country = d?.displayCountry ?? row?.displayCountry ?? null;
  const floatRow: FloatLike = { displaySharesOut: d?.displaySharesOut ?? row?.displaySharesOut, sharesOut: row?.sharesOut };
  const rvolRow: RvolLike = {
    displayRvol: d?.displayRvol ?? row?.displayRvol,
    displayRvolEstimated: d?.displayRvolEstimated ?? row?.displayRvolEstimated,
    rvol: row?.rvol,
  };
  const pct = d?.changePercent ?? row?.pctChange ?? null;
  const rangePos =
    d?.price != null && d?.low != null && d?.high != null && d.high > d.low
      ? Math.min(100, Math.max(0, ((d.price - d.low) / (d.high - d.low)) * 100))
      : null;
  const badgeRow: Row | undefined = row ?? (d ? ({
    ticker, name: d.name ?? ticker, price: d.price ?? 0, change: d.change ?? 0,
    pctChange: d.changePercent ?? 0, volume: 0, marketCap: d.marketCap ?? 0, nasdaqUrl: "",
    sector: d.sector, industry: d.industry, businessStatus: d.businessStatus,
    businessReason: d.businessReason, inHalalList: d.inHalalList, starred: false,
    avgVol: null, rvol: null, sharesOut: null, newsTitle: d.newsTitle, newsUrl: d.newsUrl,
    newsAt: d.newsAt, newsRating: d.newsRating, mxStatus: d.mxStatus,
    mxAt: d.mxAt, musaffaStatus: d.musaffaStatus, musaffaAt: d.musaffaAt,
    zoyaStatus: d.zoyaStatus, zoyaAt: d.zoyaAt, halalSources: d.halalSources,
    list2Verdict: d.list2Verdict, list2Reason: d.list2Reason,
    displayCountry: d.displayCountry, displaySharesOut: d.displaySharesOut,
    displayRvol: d.displayRvol, displayRvolEstimated: d.displayRvolEstimated,
  } as Row) : undefined);
  const fresh = isFreshNews(
    { newsAt: d?.newsAt ?? row?.newsAt ?? null, newsRating: d?.newsRating ?? row?.newsRating ?? null, newsHot: d?.newsHot ?? row?.newsHot },
    Date.now(),
  );

  const inner = (
    <>
      {!sidePanel && <div className="mx-auto mb-4 h-1.5 w-11 rounded-full bg-[var(--surface3)] shadow-inner" aria-hidden />}
      <div className="mb-1 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="num text-[26px] font-bold leading-none tracking-tight">{ticker}</span>
            {country && <span className="text-sm font-semibold text-[var(--dim)]">{country}</span>}
            {fresh && <FireBadge newsAt={d?.newsAt ?? row?.newsAt ?? null} />}
            {badgeRow && <BusinessBadge row={badgeRow} mode={mode} />}
            <button type="button" aria-label={starred ? `Unstar ${ticker}` : `Star ${ticker}`}
              onClick={() => { setStarred((v) => !v); onStar(ticker); }}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface2)]"
              style={{ color: starred ? "var(--warn)" : "var(--dim2)" }}>
              <Star size={18} fill={starred ? "var(--warn)" : "transparent"} aria-hidden />
            </button>
          </div>
          <p className="mt-1.5 truncate text-sm text-[var(--dim)]">{d?.name ?? row?.name ?? ""}</p>
          {industry && <p className="text-xs text-[var(--dim2)]">Business: {industry}</p>}
        </div>
        <button type="button" aria-label="Close details" onClick={onClose}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface2)] text-[var(--dim)] shadow-md ring-1 ring-inset ring-white/5">
          <X size={16} aria-hidden />
        </button>
      </div>

      {detail.isPending && <p className="py-3 text-sm text-[var(--dim)]">Loading live quote…</p>}
      {detail.isError && <p className="py-3 text-sm" style={{ color: "var(--loss)" }}>Couldn't load the live quote — showing scan numbers.</p>}

      <LivePrice tickRef={tickRef} fallbackPrice={d?.price ?? row?.price ?? 0} fallbackPct={pct} />
      {d?.asOf && <p className="num mt-2 text-[11px] text-[var(--dim2)]">Quote as of {fmtEt(d.asOf)}</p>}

      <dl className="mt-4 grid grid-cols-3 gap-2.5 text-sm">
        {[
          { label: "Float", value: fmtFloat(floatRow) },
          { label: "RVOL", value: fmtRvol(rvolRow) },
          { label: "Country", value: country ?? "—" },
          { label: "Volume", value: row ? fmtVol(row.volume) : "—" },
          { label: "Market cap", value: fmtCap(d?.marketCap ?? row?.marketCap ?? 0) },
          { label: "52w range", value: d?.week52Low != null && d?.week52High != null ? `${fmtPrice(d.week52Low)}–${fmtPrice(d.week52High)}` : "—" },
        ].map((s) => (
          <div key={s.label} className="stat-3d px-3 py-2.5">
            <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dim)]">{s.label}</dt>
            <dd className="num mt-1 truncate text-[15px] font-bold">{s.value}</dd>
          </div>
        ))}
      </dl>

      {rangePos != null && d?.low != null && d?.high != null && (
        <div className="mt-4">
          <div className="flex justify-between text-[11px] text-[var(--dim)]">
            <span>Day low {fmtPrice(d.low)}</span><span>Day high {fmtPrice(d.high)}</span>
          </div>
          <div className="relative mt-1.5 h-1.5 rounded-full bg-[var(--surface3)]">
            <div className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-[var(--surface)] shadow"
              style={{ left: `${rangePos}%`, background: "var(--accent)" }} />
          </div>
        </div>
      )}

      <ErrorBoundary fallback={<p className="mt-5 text-sm text-[var(--dim)]">Chart unavailable right now.</p>}>
        <ChartPanel ticker={ticker} tickRef={tickRef} />
      </ErrorBoundary>

      <LatestNews ticker={ticker} fallback={{
        title: d?.newsTitle ?? row?.newsTitle ?? null,
        url: d?.newsUrl ?? row?.newsUrl ?? null,
        at: d?.newsAt ?? row?.newsAt ?? null,
        rating: d?.newsRating ?? row?.newsRating ?? null,
      }} />

      <div className="mt-5 rounded-xl px-4 py-3 text-[13px] ring-1 ring-inset"
        style={{
          background: status === "clean" ? "var(--halal-bg)" : status === "haram" ? "var(--loss-bg)" : "var(--warn-bg)",
          ["--tw-ring-color" as string]: "rgba(255,255,255,0.08)",
        }}>
        <strong style={{ color: status === "clean" ? "var(--accent)" : status === "haram" ? "var(--loss)" : "var(--warn)" }}>
          {status === "clean" ? "✓ Business clean" : status === "haram" ? "✕ Haram business" : "CHECK BUSINESS"}
        </strong>
        {reason && (
          <details className="mt-1">
            <summary className="cursor-pointer text-xs font-semibold text-[var(--dim)]">Why ▸</summary>
            <p className="mt-1 text-[var(--dim)]">{reason}</p>
          </details>
        )}
      </div>

      {mode === "list2" && (() => {
        const verdict = d?.list2Verdict ?? row?.list2Verdict ?? "check";
        const halalSrc = d?.halalSources ?? row?.halalSources ?? [];
        const sources = [
          { name: "MX", full: "Muslim Xchange", status: d?.mxStatus ?? row?.mxStatus ?? "unknown", at: d?.mxAt ?? row?.mxAt ?? null, url: `https://muslimxchange.com/ticker/${ticker.toLowerCase()}/` },
          { name: "Musaffa", full: "Musaffa", status: d?.musaffaStatus ?? row?.musaffaStatus ?? "unknown", at: d?.musaffaAt ?? row?.musaffaAt ?? null, url: `https://musaffa.com/stock/${ticker.toUpperCase()}/` },
          { name: "Zoya", full: "Zoya", status: d?.zoyaStatus ?? row?.zoyaStatus ?? "unknown", at: d?.zoyaAt ?? row?.zoyaAt ?? null, url: `https://zoya.finance/stocks/${ticker.toLowerCase()}` },
        ] as const;
        const word = (s: (typeof sources)[number]) =>
          s.status === "compliant" ? "HALAL ✓" : s.status === "not_compliant" ? "NOT HALAL ✕" : s.status === "doubtful" ? "Doubtful ✕" : s.at ? "No verdict" : "Not checked yet";
        return (
          <section aria-label={`Halal check for ${ticker}`} className="mt-5">
            <h3 className="flex items-center gap-1.5 text-[13px] font-bold">
              <ShieldCheck size={15} style={{ color: "var(--accent)" }} aria-hidden />
              Halal — MX · Musaffa · Zoya: {verdict === "halal" ? `HALAL — on ${halalSrc.join(" + ")}` : verdict === "out" ? "NOT HALAL" : "NOT CHECKED YET"}
            </h3>
            <dl className="mt-2.5 grid grid-cols-3 gap-2 text-sm">
              {sources.map((s) => (
                <a key={s.name} href={s.url} target="_blank" rel="noreferrer" className="stat-3d px-3 py-2.5">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dim)]">{s.full}</dt>
                  <dd className="num mt-1 text-[13px] font-bold" style={{ color: s.status === "compliant" ? "var(--accent)" : s.status === "unknown" ? "var(--dim2)" : "var(--loss)" }}>{word(s)}</dd>
                  {s.at && <dd className="mt-0.5 text-[10px] text-[var(--dim2)]">{new Date(s.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</dd>}
                </a>
              ))}
            </dl>
          </section>
        );
      })()}

      <div className="mt-4 flex flex-wrap gap-2">
        {status !== "clean" && (
          <button type="button" aria-label={`Mark ${ticker} clean`} onClick={() => onSetBusiness(ticker, "clean")}
            className="btn-3d inline-flex items-center gap-1.5 rounded-full px-4 text-sm font-bold">
            <ShieldCheck size={15} strokeWidth={2.5} aria-hidden /> Mark clean
          </button>
        )}
        {status !== "haram" && (
          <button type="button" aria-label={`Mark ${ticker} haram`} onClick={() => onSetBusiness(ticker, "haram")}
            className="inline-flex items-center gap-1.5 rounded-full px-4 text-sm font-semibold shadow-md"
            style={{ background: "var(--loss-bg)", color: "var(--loss)" }}>
            <ShieldX size={15} strokeWidth={2.5} aria-hidden /> Mark haram
          </button>
        )}
        {d?.hasOverride && (
          <button type="button" aria-label={`Reset ${ticker} to automatic screening`} onClick={() => onSetBusiness(ticker, "auto")}
            className="rounded-full border border-[var(--border)] px-4 text-sm font-medium">Reset to auto</button>
        )}
      </div>

      <div className="mt-6 flex flex-col gap-2">
        <button type="button" onClick={copyAndOpenWebullApp} aria-label="Copy ticker and open in Webull App"
          className="btn-3d flex min-h-11 items-center justify-center gap-1.5 rounded-2xl px-4 text-[15px] font-bold">
          Copy &amp; Open Webull App <ExternalLink size={17} strokeWidth={2.5} aria-hidden />
        </button>
        <div className="flex gap-2">
          <button type="button" onClick={copyTicker} aria-label={`Copy ticker ${ticker}`}
            className="flex min-h-11 flex-1 items-center justify-center rounded-2xl bg-[var(--surface2)] px-4 text-sm font-bold ring-1 ring-inset ring-white/10">
            {copied ? "Copied ✓" : `Copy ${ticker}`}
          </button>
          <a href={d?.webullUrl ?? WEBULL_STOCKS_URL} target="webull" rel="noreferrer" aria-label="Webull"
            className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-[var(--surface2)] px-4 text-sm font-bold ring-1 ring-inset ring-white/10">
            Webull <ExternalLink size={14} aria-hidden />
          </a>
          {row?.nasdaqUrl && (
            <a href={row.nasdaqUrl} target="_blank" rel="noreferrer"
              className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-[var(--surface2)] px-4 text-sm font-semibold ring-1 ring-inset ring-white/10">
              Nasdaq <ExternalLink size={13} className="text-[var(--dim)]" aria-hidden />
            </a>
          )}
        </div>
      </div>
    </>
  );

  if (sidePanel) {
    return (
      <aside aria-label={`${ticker} details`} className="sheet-3d sticky top-4 max-h-[calc(100vh-2rem)] overflow-y-auto rounded-[22px] p-5"
        style={{ transform: "translateZ(0)", willChange: "transform", isolation: "isolate" }}>
        {inner}
      </aside>
    );
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70" role="dialog" aria-modal="true" aria-label={`${ticker} details`}>
      <div className="sheet-3d max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-[26px] p-5 pb-8"
        style={{ transform: "translateZ(0)", willChange: "transform", isolation: "isolate" }}>
        {inner}
      </div>
    </div>
  );
});

/* ---------- snapshot handling: structural sharing + version gate ---------- */
function rowEqual(a: Row, b: Row): boolean {
  const ka = Object.keys(a) as (keyof Row)[];
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    const va = a[k];
    const vb = b[k];
    if (Array.isArray(va) && Array.isArray(vb)) {
      if (va.length !== vb.length || va.some((v, i) => v !== vb[i])) return false;
    } else if (va !== vb) return false;
  }
  return true;
}
function allRowsOf(d: Dash): Row[] {
  if (d.rows && d.rows.length > 0) return d.rows;
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const r of [...d.marketGainers, ...d.haramFiltered, ...d.list2Gainers, ...d.list2Filtered]) {
    if (!seen.has(r.ticker)) { seen.add(r.ticker); out.push(r); }
  }
  return out;
}
function shareRows(prev: Row[] | undefined, next: Row[]): Row[] {
  if (!prev || prev.length === 0) return next;
  const byTicker = new Map(prev.map((r) => [r.ticker, r]));
  return next.map((r) => {
    const p = byTicker.get(r.ticker);
    return p && rowEqual(p, r) ? p : r;
  });
}
// Freshness key is the snapshot time. (Server `version` is a build
// string, not a number — using it here froze the list after first
// paint: every tick compared equal and was dropped.)
const snapKey = (d: Dash) => (d.asOf ? new Date(d.asOf).getTime() : 0);

function loadCachedSnapshot(): Dash | null {
  try {
    const raw = window.localStorage.getItem("mts-dash-cache");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Dash;
    return parsed && Array.isArray(parsed.rows) ? parsed : null;
  } catch { return null; }
}
function useStored<T extends string>(key: string, fallback: T, allowed: readonly T[]) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = window.localStorage.getItem(key) as T | null;
      return saved && allowed.includes(saved) ? saved : fallback;
    } catch { return fallback; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(key, value); } catch { /* private mode */ }
  }, [key, value]);
  return [value, setValue] as const;
}


const SESSIONS: { key: SessionKind; label: string }[] = [
  { key: "preMarket", label: "Pre-market" },
  { key: "1d", label: "Today" },
  { key: "afterMarket", label: "After" },
];

export function App() {
  const queryClient = useQueryClient();
  const [snapshot, setSnapshot] = useState<Dash | null>(() => loadCachedSnapshot());
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<{ ticker: string; row: Row | undefined } | null>(null);
  const [showFiltered, setShowFiltered] = useState(false);
  // Which stat-card group the main list shows. "main" is the toggle's
  // own list (clean business / halal) — both toggle buttons and the
  // Business/Halal card land here.
  const [cardGroup, setCardGroup] = useState<CardGroup>("main");
  const [filter, setFilter] = useState("");
  const [listMode, setListMode] = useStored("halal-list-mode", "list1", ["list1", "list2"] as const);
  // High Momentum view (Dec 21, Shahid-confirmed for the website):
  // a third selector tile beside halal. Session-only state — opening
  // the site still lands on the clean business / halal lists exactly
  // as before. Inside the view, a clean/halal side switch.
  const [hmOpen, setHmOpen] = useState(false);
  const [hmSide, setHmSide] = useState<MomentumSide>("clean");
  const [viewMode, setViewMode] = useState<"phone" | "laptop">(() => {
    try {
      const saved = window.localStorage.getItem("halal-view-mode");
      if (saved === "laptop" || saved === "phone") return saved;
    } catch { /* ignore */ }
    return window.innerWidth >= 1024 ? "laptop" : "phone";
  });
  useEffect(() => {
    try { window.localStorage.setItem("halal-view-mode", viewMode); } catch { /* ignore */ }
  }, [viewMode]);
  const [manualSession, setManualSession] = useState<SessionKind | null>(null);

  const isLaptop = viewMode === "laptop";
  const isList2 = listMode === "list2";
  // Detail-sheet badges follow the view on screen: in High Momentum
  // they follow the active side (clean side = business badges, halal
  // side = the MX / Musaffa / Zoya verdict section), like Muse MTS.
  const badgeMode: BadgeMode = hmOpen ? (hmSide === "halal" ? "list2" : "list1") : isList2 ? "list2" : "list1";
  const effectiveSession: SessionKind | undefined = manualSession ?? snapshot?.session ?? snapshot?.autoSession;

  const snapshotRef = useRef<Dash | null>(snapshot);
  const manualRef = useRef<SessionKind | null>(null);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected?.ticker ?? null;
  const sheetTickRef = useRef<SheetTick | null>(null);
  const sessionCacheRef = useRef(new Map<SessionKind, Dash>());
  const paintedKeyRef = useRef<{ session: SessionKind | undefined; key: number }>({
    session: snapshot?.session, key: snapshot ? snapKey(snapshot) : 0,
  });

  const paint = useCallback((next: Dash, force = false): boolean => {
    const manual = manualRef.current;
    if (manual && next.session && next.session !== manual) return false;
    const key = snapKey(next);
    const painted = paintedKeyRef.current;
    if (!force && painted.session === next.session && key !== 0 && key <= painted.key && snapshotRef.current) {
      return false; // only newer snapshots paint
    }
    const prev = snapshotRef.current;
    const rows = shareRows(prev ? allRowsOf(prev) : undefined, allRowsOf(next));
    const merged: Dash = { ...next, rows };
    snapshotRef.current = merged;
    paintedKeyRef.current = { session: next.session, key };
    if (next.session) sessionCacheRef.current.set(next.session, merged);
    setSnapshot(merged);
    setLoadError(false);
    const open = selectedRef.current;
    if (open) {
      const row = rows.find((r) => r.ticker === open);
      if (row) sheetTickRef.current = { price: row.price, volume: row.volume, at: Date.now() };
    }
    return true;
  }, []);
  const paintRef = useRef(paint);
  paintRef.current = paint;

  /* First paint from getDashboard cache instantly, then pipelined tick:
     a liveTick STARTS every 1s, at most 3 in flight, 4s watchdog frees
     the slot, slow/failed ticks never stall or blank the list. */
  useEffect(() => {
    let cancelled = false;
    let inFlight = 0;
    const startTick = (initial = false) => {
      if (cancelled || document.visibilityState !== "visible") return;
      if (!initial && inFlight >= 3) return;
      inFlight += 1;
      let released = false;
      const release = () => { if (!released) { released = true; inFlight -= 1; } };
      const watchdog = window.setTimeout(release, 4_000);
      const session = manualRef.current ?? undefined;
      const req = initial ? api.getDashboard({ session }) : api.liveTick({ session });
      req
        .then((fresh) => { if (!cancelled && !released) paintRef.current(fresh); })
        .catch(() => { if (initial && !snapshotRef.current) setLoadError(true); })
        .finally(() => { window.clearTimeout(watchdog); release(); });
    };
    startTick(true);
    const id = window.setInterval(() => startTick(false), 1_000);
    const onVisible = () => { if (document.visibilityState === "visible") startTick(false); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  /* Persist last snapshot for instant first paint next open (throttled). */
  useEffect(() => {
    const save = () => {
      try {
        if (snapshotRef.current) window.localStorage.setItem("mts-dash-cache", JSON.stringify(snapshotRef.current));
      } catch { /* quota / private mode */ }
    };
    const id = window.setInterval(save, 15_000);
    window.addEventListener("pagehide", save);
    return () => { window.clearInterval(id); window.removeEventListener("pagehide", save); };
  }, []);

  const pickSession = useCallback((s: SessionKind | null) => {
    manualRef.current = s;
    setManualSession(s);
    if (s) {
      const cached = sessionCacheRef.current.get(s);
      if (cached) paintRef.current(cached, true); // instant paint from cache
    }
    api.getDashboard({ session: s ?? undefined })
      .then((fresh) => paintRef.current(fresh, true))
      .catch(() => { /* tick loop keeps trying */ });
  }, []);

  const [scanning, setScanning] = useState(false);
  const [scanBaseline, setScanBaseline] = useState<string | null>(null);
  const refresh = useMutation({
    mutationFn: async () => api.refreshScan({ source: "manual" }),
    onSuccess: (data) => {
      if (data.started) { setScanBaseline(data.asOf); setScanning(true); }
      api.getDashboard({ session: manualRef.current ?? undefined })
        .then((fresh) => paintRef.current(fresh, true)).catch(() => {});
    },
  });
  useEffect(() => {
    if (!scanning) return;
    const cur = snapshot?.scanAsOf;
    if (cur && (!scanBaseline || cur > scanBaseline)) { setScanning(false); return; }
    const t = window.setTimeout(() => setScanning(false), 90_000);
    return () => window.clearTimeout(t);
  }, [scanning, scanBaseline, snapshot?.scanAsOf]);

  /* Instant scan on open if the stored scan is stale. */
  const kickedRef = useRef(false);
  useEffect(() => {
    if (kickedRef.current || !snapshot) return;
    const asOf = snapshot.scanAsOf ? Date.parse(snapshot.scanAsOf) : NaN;
    if (Number.isFinite(asOf) && Date.now() - asOf < 120_000) { kickedRef.current = true; return; }
    kickedRef.current = true;
    api.refreshScan({ source: "manual" }).catch(() => {});
  }, [snapshot]);

  const refetchDashboard = useCallback(() => {
    api.getDashboard({ session: manualRef.current ?? undefined })
      .then((fresh) => paintRef.current(fresh, true)).catch(() => {});
  }, []);
  const starMut = useMutation({ mutationFn: (t: string) => api.toggleStar({ ticker: t }), onSuccess: refetchDashboard });
  const setBusinessMut = useMutation({
    mutationFn: (v: { ticker: string; status: "clean" | "haram" | "auto" }) => api.setBusinessOverride(v),
    onSuccess: () => {
      refetchDashboard();
      void queryClient.invalidateQueries({ queryKey: ["ticker-detail"] });
    },
  });
  const starRef = useRef(starMut.mutate);
  starRef.current = starMut.mutate;
  const onStar = useCallback((t: string) => starRef.current(t), []);
  const setBizRef = useRef(setBusinessMut.mutate);
  setBizRef.current = setBusinessMut.mutate;
  const onSetBusiness = useCallback((t: string, s: "clean" | "haram" | "auto") => setBizRef.current({ ticker: t, status: s }), []);

  const onOpen = useCallback((ticker: string) => {
    const snap = snapshotRef.current;
    const row = snap ? allRowsOf(snap).find((r) => r.ticker === ticker) : undefined;
    if (row) sheetTickRef.current = { price: row.price, volume: row.volume, at: Date.now() };
    setSelected({ ticker, row });
  }, []);
  const onClose = useCallback(() => { setSelected(null); sheetTickRef.current = null; }, []);

  const data = snapshot;
  const rows = useMemo(() => (data ? allRowsOf(data) : []), [data]);

  // List membership (Dec 19): List 1 = every business-clean mover,
  // List 2 = every mover halal in any one source. No other filter —
  // the 5 Pillars gate was removed completely.
  const { mainList, filteredList, displayList } = useMemo(() => {
    const main = groupRows(rows, listMode, "main");
    const filtered = groupRows(rows, listMode, "filtered");
    const display = groupRows(rows, listMode, cardGroup);
    return { mainList: main, filteredList: filtered, displayList: display };
  }, [rows, listMode, cardGroup]);

  const q = filter.trim().toUpperCase();
  const matches = (ticker: string, name: string) => !q || ticker.includes(q) || name.toUpperCase().includes(q);
  const shownMain = displayList.filter((r) => matches(r.ticker, r.name));
  const shownFiltered = filteredList.filter((r) => matches(r.ticker, r.name));

  // High Momentum (Dec 21): the five rules over the same snapshot
  // rows, then the active side's rule. Derived from `rows`, which
  // changes on every tick paint, so the 4-hour news window and the
  // live RVOL re-check with the feed — no extra fetch.
  const hmAll = useMemo(() => highMomentumRows(rows), [rows]);
  const hmSideList = useMemo(() => momentumSideRows(rows, hmSide), [rows, hmSide]);
  const hmShown = hmSideList.filter((r) => matches(r.ticker, r.name));
  const hmCleanCount = useMemo(() => momentumSideRows(rows, "clean").length, [rows]);
  const hmHalalCount = useMemo(() => momentumSideRows(rows, "halal").length, [rows]);

  const stats: { group: CardGroup; label: string; value: number; sub: string; color: string; glow: string; icon: ReactNode }[] = [
    { group: "all", label: "Top Gainers", value: rows.length || data?.gainersCount || 0, sub: "all prices", color: "var(--text)", glow: "rgba(147,161,175,0.5)", icon: <Layers size={13} aria-hidden /> },
    { group: "main", label: isList2 ? "Halal" : "Business clean", value: mainList.length, sub: isList2 ? "MX · Musaffa · Zoya" : "passed screen", color: isList2 ? "var(--accent)" : "#f7b955", glow: "rgba(0,214,150,0.65)", icon: <ShieldCheck size={13} aria-hidden /> },
    { group: "check", label: "To check", value: groupRows(rows, listMode, "check").length, sub: "not verified", color: "var(--warn)", glow: "rgba(247,185,85,0.6)", icon: <CircleHelp size={13} aria-hidden /> },
    { group: "filtered", label: "Filtered out", value: filteredList.length, sub: isList2 ? "not halal" : "haram", color: "var(--loss)", glow: "rgba(255,99,99,0.55)", icon: <ShieldX size={13} aria-hidden /> },
  ];

  const detailNode = selected ? (
    <ErrorBoundary fallback={
      <div className="sheet-3d rounded-[22px] p-5">
        <p className="text-sm text-[var(--dim)]">Something went wrong opening this stock.</p>
        <button type="button" onClick={onClose} className="btn-3d mt-4 rounded-full px-4 py-2 text-sm font-bold">Close</button>
      </div>
    }>
      <DetailSheet
        key={selected.ticker}
        ticker={selected.ticker}
        row={selected.row}
        onClose={onClose}
        onSetBusiness={onSetBusiness}
        onStar={onStar}
        mode={badgeMode}
        tickRef={sheetTickRef}
        sidePanel={isLaptop}
      />
    </ErrorBoundary>
  ) : null;

  const listSection = (
    <section aria-label="Webull top gainers" className="mt-4 min-w-0">
      <div className="flex items-end justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-extrabold tracking-tight">
          {`Top Gainers — ${isList2 ? "halal" : "clean business"}`}
        </h2>
        <span className="num shrink-0 rounded-full bg-[var(--surface2)] px-3 py-1 text-xs font-bold text-[var(--dim)]">
          {shownMain.length} shown
        </span>
      </div>
      <div className="relative mt-2.5">
        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[var(--dim2)]" aria-hidden><Search size={16} /></span>
        <input aria-label="Search ticker or company" value={filter} onChange={(e) => setFilter(e.target.value)}
          placeholder="Search ticker or company…" className="input-well w-full rounded-2xl py-2.5 pl-10 pr-4 text-sm placeholder:text-[var(--dim2)]" />
      </div>
      <div className="card-3d mt-2.5 overflow-hidden">
        <div className="num mts-head" aria-hidden>
          <span className="mts-rank">#</span>
          <span>Symbol</span>
          <span className="mts-num">Price · %</span>
          <span className="mts-num">Float</span>
          <span className="mts-num">RVOL</span>
          <span className="mts-star" />
        </div>
        <div className="mts-list">
        {shownMain.map((r, i) => (
          <StockRow key={r.ticker} row={r} rank={i + 1} onOpen={onOpen} onStar={onStar} />
        ))}
        </div>
        {data && shownMain.length === 0 && (
          <p className="px-4 py-6 text-center text-sm text-[var(--dim)]">
            {filter ? "No gainers match that search." : cardGroup === "filtered" ? "No match." : "None in this list yet — see Filtered Out."}
          </p>
        )}
        {!data && !loadError && <p className="px-4 py-6 text-center text-sm text-[var(--dim)]">Loading…</p>}
        {!data && loadError && <p className="px-4 py-6 text-center text-sm" style={{ color: "var(--loss)" }}>Couldn't load. Tap Refresh.</p>}
      </div>

      {(data && filteredList.length > 0 && cardGroup !== "filtered") && (
        <section aria-label="Filtered out" className="mt-5">
          <button type="button" aria-expanded={showFiltered} onClick={() => setShowFiltered((v) => !v)}
            className="flex w-full items-center justify-between rounded-2xl border px-3.5 py-3 text-[15px] font-bold shadow-lg"
            style={{ borderColor: "rgba(255,92,92,0.4)", background: "linear-gradient(180deg, rgba(255,92,92,0.18), rgba(255,92,92,0.09))", color: "var(--loss)" }}>
            <span className="inline-flex items-center gap-1.5">
              <ShieldX size={16} strokeWidth={2.5} aria-hidden />
              Filtered Out ({filteredList.length})
            </span>
            {showFiltered ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}
          </button>
          {showFiltered && (
            <div className="card-3d mt-2 overflow-hidden">
              {shownFiltered.map((r, i) => (
                <StockRow key={r.ticker} row={r} rank={i + 1} onOpen={onOpen} onStar={onStar} />
              ))}
              {shownFiltered.length === 0 && <p className="px-4 py-5 text-center text-sm text-[var(--dim)]">No match.</p>}
            </div>
          )}
        </section>
      )}

      <details className="mt-6 text-sm text-[var(--dim)]">
        <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider text-[var(--dim2)]">How the lists work ▸</summary>
        <div className="mt-2 space-y-1.5 rounded-2xl bg-[var(--surface)] p-4 text-[13px] leading-relaxed ring-1 ring-inset ring-white/5">
          <p><strong className="text-[#f7b955]">clean business</strong> — Top Gainers at any price, business-only screen: no pork, alcohol, gambling, riba finance, tobacco, cannabis, adult or weapons. Unverified shows CHECK BUSINESS in Filtered Out, never guessed clean.</p>
          <p><strong className="text-[var(--accent)]">halal</strong> — halal in any one of MX, Musaffa or Zoya.</p>
          <p>🔥 + age = fresh news. No fire = no fresh news. RVOL with ~ is estimated.</p>
        </div>
      </details>
    </section>
  );

  /* High Momentum view (Dec 21): same rows, same row rendering and
     detail sheet as the lists — only the membership changes (all
     five rules + the active side's rule, see momentum.ts). */
  const hmStats: { label: string; value: number; sub: string; color: string; glow: string; icon: ReactNode }[] = [
    { label: "Pass all 5 rules", value: hmAll.length, sub: "$1–$25 · 10%+ · RVOL 5×+", color: "#ffb03a", glow: "rgba(255,150,60,0.6)", icon: <Flame size={13} aria-hidden /> },
    { label: "Clean business side", value: hmCleanCount, sub: "business-clean + all 5", color: "#f7b955", glow: "rgba(247,185,85,0.6)", icon: <ShieldCheck size={13} aria-hidden /> },
    { label: "Halal side", value: hmHalalCount, sub: "MX / Musaffa / Zoya + all 5", color: "var(--accent)", glow: "rgba(0,214,150,0.65)", icon: <BadgeCheck size={13} aria-hidden /> },
  ];
  const hmSection = (
    <section aria-label="High Momentum" className="mt-4 min-w-0">
      {/* Side switch — same tile pattern as the main selector */}
      <div className="card-3d grid grid-cols-2 gap-2 p-2" role="group" aria-label="Choose High Momentum side">
        {([
          { key: "clean", icon: <ShieldCheck size={15} strokeWidth={2.5} aria-hidden />, title: "clean business", sub: "Business clean · all 5 rules", color: "#f7b955", bg: "linear-gradient(180deg, rgba(247,185,85,0.22), rgba(247,185,85,0.10))", ring: "rgba(247,185,85,0.55)" },
          { key: "halal", icon: <BadgeCheck size={15} strokeWidth={2.5} aria-hidden />, title: "halal", sub: "MX • Musaffa • Zoya · all 5 rules", color: "var(--accent)", bg: "linear-gradient(180deg, rgba(18,214,154,0.22), rgba(0,192,135,0.10))", ring: "rgba(0,214,150,0.55)" },
        ] as const).map((t) => {
          const active = hmSide === t.key;
          return (
            <button key={t.key} type="button" aria-pressed={active} onClick={() => setHmSide(t.key)}
              className="rounded-2xl px-2.5 py-2 text-left"
              style={active
                ? { background: t.bg, boxShadow: `inset 0 0 0 1.5px ${t.ring}, inset 0 1px 0 rgba(255,255,255,0.10), 0 4px 12px rgba(0,0,0,0.35)` }
                : { boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.06)" }}>
              <span className="flex items-center gap-1.5 text-xs font-extrabold tracking-tight" style={{ color: t.color, opacity: active ? 1 : 0.75 }}>{t.icon} {t.title}</span>
              <span className="mt-0.5 block text-[10px] leading-snug text-[var(--dim)]">{t.sub}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        {hmStats.map((s) => (
          <div key={s.label} className="stat-3d px-2.5 py-2.5 text-left" style={{ "--stat-glow": s.glow } as CSSProperties}>
            <p className="flex items-center gap-1 text-[10px] font-bold uppercase leading-tight tracking-wider" style={{ color: s.color }}>{s.icon} {s.label}</p>
            <p className="num mt-1 text-[20px] font-bold leading-none" style={{ color: s.color }}>{s.value.toLocaleString()}</p>
            <p className="mt-1 text-[10px] leading-tight text-[var(--dim2)]">{s.sub}</p>
          </div>
        ))}
      </div>

      <div className="mt-4 flex items-end justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-extrabold tracking-tight">
          {`High Momentum — ${hmSide === "halal" ? "halal" : "clean business"}`}
        </h2>
        <span className="num shrink-0 rounded-full bg-[var(--surface2)] px-3 py-1 text-xs font-bold text-[var(--dim)]">
          {hmShown.length} shown
        </span>
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-[var(--dim2)]">
        All 5 must pass — price $1–$25 · +10% in every session · RVOL 5×+ · float under 20M · headline within 4 hours
      </p>
      <div className="relative mt-2.5">
        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[var(--dim2)]" aria-hidden><Search size={16} /></span>
        <input aria-label="Search ticker or company" value={filter} onChange={(e) => setFilter(e.target.value)}
          placeholder="Search ticker or company…" className="input-well w-full rounded-2xl py-2.5 pl-10 pr-4 text-sm placeholder:text-[var(--dim2)]" />
      </div>
      <div className="card-3d mt-2.5 overflow-hidden">
        <div className="num mts-head" aria-hidden>
          <span className="mts-rank">#</span>
          <span>Symbol</span>
          <span className="mts-num">Price · %</span>
          <span className="mts-num">Float</span>
          <span className="mts-num">RVOL</span>
          <span className="mts-star" />
        </div>
        <div className="mts-list">
        {hmShown.map((r, i) => (
          <StockRow key={r.ticker} row={r} rank={i + 1} onOpen={onOpen} onStar={onStar} />
        ))}
        </div>
        {data && hmShown.length === 0 && (
          <p className="px-4 py-6 text-center text-sm text-[var(--dim)]">
            {filter ? "No High Momentum stocks match that search." : "No stock passes all 5 rules right now."}
          </p>
        )}
        {!data && !loadError && <p className="px-4 py-6 text-center text-sm text-[var(--dim)]">Loading…</p>}
        {!data && loadError && <p className="px-4 py-6 text-center text-sm" style={{ color: "var(--loss)" }}>Couldn't load. Tap Refresh.</p>}
      </div>
    </section>
  );

  return (
    <div className={`relative min-h-screen text-[var(--text)]${isLaptop ? " view-laptop" : ""}${isLaptop && selected ? " view-laptop-detail" : ""}`}>
      <div className="scene" aria-hidden />
      <div className="safe-area-top" aria-hidden />
      <main className={`relative mx-auto w-full ${isLaptop ? "max-w-[1600px] px-6 pb-12" : "max-w-2xl px-3 pb-28"}`}>
        <header className="pt-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="flex items-center gap-2 text-[26px] font-extrabold leading-tight tracking-tight">
                <img src="/logo-96.png" alt="" width={34} height={34} className="rounded-[9px]" aria-hidden /> MTS
              </h1>
              <HeaderClock asOf={data?.asOf ?? null} live={!!data?.live} backedOff={!!data?.liveBackedOff} marketOpen={!!data?.marketOpen} />
              <SocialLinks className="mt-1.5" />
            </div>
            <div className="flex shrink-0 flex-col items-end gap-2">
              <button type="button" aria-label="Refresh scan now" onClick={() => refresh.mutate()}
                disabled={refresh.isPending || scanning}
                className="btn-3d inline-flex items-center gap-1.5 rounded-full px-4 text-sm font-bold"
                style={{ opacity: refresh.isPending || scanning ? 0.65 : 1 }}>
                <RefreshCw size={15} strokeWidth={2.75} className={refresh.isPending || scanning ? "animate-spin" : ""} aria-hidden />
                {refresh.isPending || scanning ? "Scanning…" : "Refresh"}
              </button>
              <div className="flex items-center gap-1" role="group" aria-label="Choose phone or laptop view">
                {(["phone", "laptop"] as const).map((v) => (
                  <button key={v} type="button" aria-pressed={viewMode === v}
                    aria-label={`Switch to ${v === "phone" ? "Phone" : "Laptop"} view`}
                    onClick={() => setViewMode(v)}
                    className="rounded-full px-3 py-1 text-[11px] font-extrabold"
                    style={viewMode === v
                      ? { background: "rgba(0,192,135,0.16)", color: "var(--accent)", boxShadow: "inset 0 0 0 1.5px rgba(0,214,150,0.55)" }
                      : { color: "var(--dim)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.06)" }}>
                    {v === "phone" ? "Phone" : "Laptop"}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </header>

        {/* Session buttons: auto-pick default, manual pick sticks */}
        <div className="card mt-3 grid grid-cols-4 gap-1.5 p-1.5" role="group" aria-label="Choose session">
          {SESSIONS.map((s) => {
            const active = effectiveSession === s.key;
            return (
              <button key={s.key} type="button" aria-pressed={active} onClick={() => pickSession(s.key)}
                className="flex min-h-9 items-center justify-center rounded-xl px-2 text-xs font-extrabold tracking-tight"
                style={active
                  ? { color: "var(--accent)", background: "linear-gradient(180deg, rgba(18,214,154,0.20), rgba(0,192,135,0.09))", boxShadow: "inset 0 0 0 1.5px rgba(0,214,150,0.5)" }
                  : { color: "var(--dim)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.05)" }}>
                {s.label}
              </button>
            );
          })}
          <button type="button" aria-pressed={manualSession === null} onClick={() => pickSession(null)}
            className="flex min-h-9 items-center justify-center rounded-xl px-2 text-xs font-extrabold tracking-tight"
            style={manualSession === null
              ? { color: "var(--accent)", background: "linear-gradient(180deg, rgba(18,214,154,0.20), rgba(0,192,135,0.09))", boxShadow: "inset 0 0 0 1.5px rgba(0,214,150,0.5)" }
              : { color: "var(--dim)", boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.05)" }}>
            Auto
          </button>
        </div>

        {/* Main switch — clean business / halal, plus the High
            Momentum view beside halal (Dec 21). */}
        <div className="card-3d mt-2.5 grid grid-cols-3 gap-2 p-2" role="group" aria-label="Choose which list to view">
          {([
            { key: "list1", icon: <ShieldCheck size={15} strokeWidth={2.5} aria-hidden />, title: "clean business", sub: "Business only · all prices", color: "#f7b955", bg: "linear-gradient(180deg, rgba(247,185,85,0.22), rgba(247,185,85,0.10))", ring: "rgba(247,185,85,0.55)" },
            { key: "list2", icon: <BadgeCheck size={15} strokeWidth={2.5} aria-hidden />, title: "halal", sub: "MX • Musaffa • Zoya Verified", color: "var(--accent)", bg: "linear-gradient(180deg, rgba(18,214,154,0.22), rgba(0,192,135,0.10))", ring: "rgba(0,214,150,0.55)" },
          ] as const).map((t) => {
            const active = !hmOpen && listMode === t.key;
            return (
              <button key={t.key} type="button" aria-pressed={active} onClick={() => { setListMode(t.key); setHmOpen(false); setCardGroup("main"); }}
                className="rounded-2xl px-2.5 py-2 text-left"
                style={active
                  ? { background: t.bg, boxShadow: `inset 0 0 0 1.5px ${t.ring}, inset 0 1px 0 rgba(255,255,255,0.10), 0 4px 12px rgba(0,0,0,0.35)` }
                  : { boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.06)" }}>
                <span className="flex items-center gap-1.5 text-xs font-extrabold tracking-tight" style={{ color: t.color, opacity: active ? 1 : 0.75 }}>{t.icon} {t.title}</span>
                <span className="mt-0.5 block text-[10px] leading-snug text-[var(--dim)]">{t.sub}</span>
              </button>
            );
          })}
          <button type="button" aria-pressed={hmOpen} onClick={() => setHmOpen(true)}
            className="rounded-2xl px-2.5 py-2 text-left"
            style={hmOpen
              ? { background: "linear-gradient(180deg, rgba(255,150,60,0.22), rgba(255,110,0,0.10))", boxShadow: "inset 0 0 0 1.5px rgba(255,150,60,0.55), inset 0 1px 0 rgba(255,255,255,0.10), 0 4px 12px rgba(0,0,0,0.35)" }
              : { boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.06)" }}>
            <span className="flex items-center gap-1.5 text-xs font-extrabold tracking-tight" style={{ color: "#ffb03a", opacity: hmOpen ? 1 : 0.75 }}>
              <Flame size={15} strokeWidth={2.5} aria-hidden /> High Momentum
            </span>
            <span className="mt-0.5 block text-[10px] leading-snug text-[var(--dim)]">All 5 rules · $1–$25</span>
          </button>
        </div>

        {refresh.isError && (
          <p className="mt-3 rounded-xl bg-[var(--loss-bg)] px-4 py-3 text-sm font-medium" style={{ color: "var(--loss)" }}>
            Refresh failed — showing the last good scan.
          </p>
        )}
        {setBusinessMut.isError && (
          <p className="mt-3 rounded-xl bg-[var(--loss-bg)] px-4 py-3 text-sm font-medium" style={{ color: "var(--loss)" }}>
            Couldn't save that verdict — try again.
          </p>
        )}

        {!hmOpen && (
        <div className="mt-3 grid grid-cols-4 gap-2">
          {stats.map((s) => {
            const active = cardGroup === s.group;
            return (
              <button key={s.group} type="button" aria-pressed={active} aria-label={`Show ${s.label} list`}
                onClick={() => setCardGroup(s.group)}
                className="stat-3d px-2.5 py-2.5 text-left"
                style={{
                  "--stat-glow": s.glow,
                  ...(active ? {
                    borderColor: s.color,
                    boxShadow: `inset 0 0 0 1.5px ${s.color}, inset 0 1px 0 rgba(255,255,255,0.08), inset 0 -10px 18px rgba(0,0,0,0.28), 0 8px 20px rgba(0,0,0,0.4)`,
                  } : {}),
                } as CSSProperties}>
                <p className="flex items-center gap-1 text-[10px] font-bold uppercase leading-tight tracking-wider" style={{ color: s.color }}>{s.icon} {s.label}</p>
                <p className="num mt-1 text-[20px] font-bold leading-none" style={{ color: s.color }}>{s.value.toLocaleString()}</p>
                <p className="mt-1 text-[10px] leading-tight text-[var(--dim2)]">{s.sub}</p>
              </button>
            );
          })}
        </div>
        )}

        {hmOpen ? (
          isLaptop && selected ? (
            <div className="grid grid-cols-[minmax(0,1fr)_440px] items-start gap-5">
              <div className="min-w-0">{hmSection}</div>
              <div className="mt-4">{detailNode}</div>
            </div>
          ) : (
            hmSection
          )
        ) : isLaptop && selected ? (
          <div className="grid grid-cols-[minmax(0,1fr)_440px] items-start gap-5">
            <div className="min-w-0">{listSection}</div>
            <div className="mt-4">{detailNode}</div>
          </div>
        ) : (
          listSection
        )}

        <footer className="mt-8 flex items-center justify-center border-t border-white/5 pt-4">
          <SocialLinks />
        </footer>
      </main>
      {!isLaptop && detailNode}
    </div>
  );
}
