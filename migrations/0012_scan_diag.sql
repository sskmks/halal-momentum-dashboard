-- Scan diagnostic (Dec 7): single-row table recording where the last
-- full scan failed (or that it succeeded), so the exact failure step
-- is readable from D1 when the Worker's logs are not reachable
-- (logpush off, no tail consumer — console.error is invisible).
-- One row only (id = 1, upserted on every record) so it never grows
-- and costs 1 D1 write per scan at most. The scan itself never
-- depends on this table: the diagnostic write is best-effort and
-- a missing table (migration not applied yet) is silently ignored.
CREATE TABLE IF NOT EXISTS `scan_diag` (
  `id` INTEGER PRIMARY KEY,
  `step` TEXT NOT NULL DEFAULT '',
  `error` TEXT NOT NULL DEFAULT '',
  `at` INTEGER NOT NULL
);
