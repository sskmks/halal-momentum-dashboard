// High Momentum — pure logic, no imports beyond types, so it is
// unit-testable from tests/momentum.test.ts and reusable from the
// App component.
//
// The five rules are Shahid's Muse MTS High Momentum scanner
// (Dec 21), confirmed for the website the same day: a stock
// qualifies ONLY when it passes ALL five —
//   1. price $1–$25 inclusive
//   2. gain at least 10% — the row's pctChange, which is the gain
//      of the session the dashboard is showing (pre-market / today /
//      after-hours). The same 10% cut applies in EVERY session:
//      no lower pre-market cut (unlike the old 5 Pillars).
//   3. real-time RVOL at least 5x — the row's displayRvol, Webull's
//      own live Relative Volume (10D) value, with the marked "~"
//      estimate only where Webull publishes none (exactly the value
//      the row displays as its primary RVOL). Null fails.
//   4. float under 20M shares outstanding — the row's display float
//      (displaySharesOut ?? sharesOut), the same figure every row
//      shows. Null fails.
//   5. a fresh headline within 4 hours — the row's newsAt, with the
//      same 5-minute future tolerance the scan's news rules use.
//      Missing or unparseable news fails.
// Unchecked values (null RVOL / float / news) fail — never passed
// on a guess. Derived from the rows the dashboard already ships,
// so the view adds no fetch.

import type { BusinessStatus, List2Verdict } from "./types";

export interface MomentumRowLike {
  price: number;
  pctChange: number;
  displayRvol?: number | null;
  displaySharesOut?: number | null;
  sharesOut?: number | null;
  newsAt: string | null;
  businessStatus: BusinessStatus;
  list2Verdict: List2Verdict;
}

export function isHighMomentumRow(r: MomentumRowLike, nowMs: number = Date.now()): boolean {
  if (r.price < 1 || r.price > 25) return false;
  if (r.pctChange < 10) return false;
  if (r.displayRvol == null || r.displayRvol < 5) return false;
  const floatShares = r.displaySharesOut ?? r.sharesOut;
  if (floatShares == null || floatShares >= 20_000_000) return false;
  if (r.newsAt == null) return false;
  const newsMs = Date.parse(r.newsAt);
  if (!Number.isFinite(newsMs)) return false;
  return newsMs <= nowMs + 5 * 60_000 && nowMs - newsMs <= 4 * 60 * 60_000;
}

export type MomentumSide = "clean" | "halal";

// One side of the High Momentum view: all five rules AND the side's
// own rule — "clean" is the site's clean-business screen
// (businessStatus "clean"), "halal" is the site's halal label
// (list2Verdict "halal": confirmed by any one of MX / Musaffa /
// Zoya). Webull's order is kept, exactly like the other lists.
export function momentumSideRows<T extends MomentumRowLike>(
  rows: readonly T[],
  side: MomentumSide,
  nowMs: number = Date.now(),
): T[] {
  return rows.filter(
    (r) =>
      isHighMomentumRow(r, nowMs) &&
      (side === "halal" ? r.list2Verdict === "halal" : r.businessStatus === "clean"),
  );
}

export function highMomentumRows<T extends MomentumRowLike>(rows: readonly T[], nowMs: number = Date.now()): T[] {
  return rows.filter((r) => isHighMomentumRow(r, nowMs));
}
