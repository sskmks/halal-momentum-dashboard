// Stat-card list grouping — pure logic, no imports beyond types, so it
// is unit-testable from tests/groups.test.ts and reusable from the App
// component.
//
// The four stat cards are list selectors. Each selects a group of the
// scanned rows, relative to the current clean business / halal toggle:
//
//   "main"     — the toggle's main list: businessStatus "clean" (list1)
//                or list2Verdict "halal" (list2). This is the group the
//                second stat card (Business clean / Halal) selects, and
//                the group both toggle buttons reset the selection to.
//   "all"      — every scanned row (Top Gainers card).
//   "check"    — not verified yet: businessStatus "unknown" (list1) or
//                list2Verdict "check" (list2). Same rows the "To check"
//                card has always counted.
//   "filtered" — everything the toggle's main list leaves out (haram +
//                unknown in list1, out + check in list2). Exactly the
//                rows the Filtered Out card counts and the Filtered Out
//                section has always shown, badges included — so the
//                "check" group is a subset of it, as the counts suggest.

import type { BusinessStatus, List2Verdict } from "./types";

export type CardGroup = "main" | "all" | "check" | "filtered";
export type ListMode = "list1" | "list2";

export interface GroupRowLike {
  businessStatus: BusinessStatus;
  list2Verdict: List2Verdict;
}

export function isMainRow(row: GroupRowLike, mode: ListMode): boolean {
  return mode === "list2" ? row.list2Verdict === "halal" : row.businessStatus === "clean";
}

export function isCheckRow(row: GroupRowLike, mode: ListMode): boolean {
  return mode === "list2" ? row.list2Verdict === "check" : row.businessStatus === "unknown";
}

// Tiny per-row status label, shown only in the Top Gainers ("all")
// group, where a row's status isn't implied by the view itself. Exactly
// one label per row, by priority:
//   1. halal          — list2Verdict "halal" (a source verified it)
//   2. business clean — businessStatus "clean" (business-only screen)
//   3. haram          — businessStatus "haram" or list2Verdict "out"
//   4. check          — everything else (not verified yet)
export type StatusLabelKind = "halal" | "clean" | "haram" | "check";

export function statusLabelKind(row: GroupRowLike): StatusLabelKind {
  if (row.list2Verdict === "halal") return "halal";
  if (row.businessStatus === "clean") return "clean";
  if (row.businessStatus === "haram" || row.list2Verdict === "out") return "haram";
  return "check";
}

export function groupRows<T extends GroupRowLike>(rows: readonly T[], mode: ListMode, group: CardGroup): T[] {
  switch (group) {
    case "all":
      return [...rows];
    case "check":
      return rows.filter((r) => isCheckRow(r, mode));
    case "filtered":
      return rows.filter((r) => !isMainRow(r, mode));
    case "main":
      return rows.filter((r) => isMainRow(r, mode));
  }
}
