// Stat-card grouping tests — run with `npm test`.
// They import the pure grouping functions from client/src/groups.ts
// (compiled to JS first by the test script — see tests/run.mjs).
// No network, no DOM: these prove the card -> list mapping itself.
import test from "node:test";
import assert from "node:assert/strict";
import { groupRows, isCheckRow, isMainRow, statusLabelKind } from "../build-test/groups.mjs";

const row = (ticker: string, businessStatus: string, list2Verdict: string) => ({ ticker, businessStatus, list2Verdict });

// One row per status/verdict combination that matters.
const ROWS = [
  row("CLEAN", "clean", "halal"),
  row("HARAM", "haram", "out"),
  row("UNVER", "unknown", "check"),
  row("CLEANOUT", "clean", "out"), // clean business, but a source says not halal
  row("HARAMCHK", "haram", "check"), // haram business, sources not checked yet
];
const tickers = (rs: { ticker: string }[]) => rs.map((r) => r.ticker);

test("list1 (clean business): card groups follow businessStatus", () => {
  assert.deepEqual(tickers(groupRows(ROWS, "list1", "main")), ["CLEAN", "CLEANOUT"]);
  assert.deepEqual(tickers(groupRows(ROWS, "list1", "check")), ["UNVER"]);
  assert.deepEqual(tickers(groupRows(ROWS, "list1", "filtered")), ["HARAM", "UNVER", "HARAMCHK"]);
  assert.deepEqual(tickers(groupRows(ROWS, "list1", "all")), ["CLEAN", "HARAM", "UNVER", "CLEANOUT", "HARAMCHK"]);
});

test("list2 (halal): card groups follow list2Verdict", () => {
  assert.deepEqual(tickers(groupRows(ROWS, "list2", "main")), ["CLEAN"]);
  assert.deepEqual(tickers(groupRows(ROWS, "list2", "check")), ["UNVER", "HARAMCHK"]);
  assert.deepEqual(tickers(groupRows(ROWS, "list2", "filtered")), ["HARAM", "UNVER", "CLEANOUT", "HARAMCHK"]);
  assert.deepEqual(tickers(groupRows(ROWS, "list2", "all")), ["CLEAN", "HARAM", "UNVER", "CLEANOUT", "HARAMCHK"]);
});

test("groups partition the scan: main + filtered = all, check is inside filtered", () => {
  for (const mode of ["list1", "list2"] as const) {
    const all = groupRows(ROWS, mode, "all");
    const main = groupRows(ROWS, mode, "main");
    const filtered = groupRows(ROWS, mode, "filtered");
    const check = groupRows(ROWS, mode, "check");
    assert.equal(main.length + filtered.length, all.length);
    assert.ok(check.every((r) => filtered.includes(r)), `${mode}: every check row is in filtered`);
    assert.ok(main.every((r) => !filtered.includes(r)), `${mode}: main and filtered never overlap`);
  }
});

test("status label: exactly one label per row, by priority halal > clean > haram > unknown", () => {
  const label = (businessStatus: string, list2Verdict: string) => statusLabelKind({ businessStatus, list2Verdict });
  // Halal wins over everything, including a clean business.
  assert.equal(label("clean", "halal"), "halal");
  assert.equal(label("haram", "halal"), "halal");
  assert.equal(label("unknown", "halal"), "halal");
  // Business clean next — even when a source verdict is still pending,
  // and even when a source says "out" (the business screen passed it).
  assert.equal(label("clean", "check"), "clean");
  assert.equal(label("clean", "out"), "clean");
  // Haram comes from the business check only — a source "out" verdict
  // on an unverified business does NOT make the label haram.
  assert.equal(label("haram", "check"), "haram");
  assert.equal(label("haram", "out"), "haram");
  assert.equal(label("unknown", "out"), "unknown");
  // Nothing verified yet -> unknown.
  assert.equal(label("unknown", "check"), "unknown");
  // The fixture rows agree too.
  assert.deepEqual(ROWS.map((r) => statusLabelKind(r)), ["halal", "haram", "unknown", "clean", "haram"]);
});

test("row predicates agree with the card counts the UI has always shown", () => {
  // "To check" card: unknown (list1) / check (list2).
  assert.equal(ROWS.filter((r) => isCheckRow(r, "list1")).length, 1);
  assert.equal(ROWS.filter((r) => isCheckRow(r, "list2")).length, 2);
  // Main card: clean (list1) / halal (list2).
  assert.equal(ROWS.filter((r) => isMainRow(r, "list1")).length, 2);
  assert.equal(ROWS.filter((r) => isMainRow(r, "list2")).length, 1);
  // Empty scan stays empty in every group.
  for (const mode of ["list1", "list2"] as const) {
    for (const group of ["main", "all", "check", "filtered"] as const) {
      assert.deepEqual(groupRows([], mode, group), []);
    }
  }
});
