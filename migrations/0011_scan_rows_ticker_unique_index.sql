-- Unique index on scan_rows.ticker so the snapshot write can upsert
-- one row per ticker instead of delete-all + insert-all (~400 D1
-- row-writes per scan -> ~200). Dec 4: the old pattern exhausted
-- D1's free daily row-write limit and every scan failed at the write
-- step. Tickers are unique within the table (one row per ticker per
-- snapshot), so this index always succeeds. The server code falls
-- back to replace-all if this index is not present yet, so the
-- migration can be applied before or after the deploy — but apply
-- it as soon as possible to halve the write burn.
CREATE UNIQUE INDEX IF NOT EXISTS `scan_rows_ticker_unique` ON `scan_rows` (`ticker`);
