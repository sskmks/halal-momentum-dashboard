DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE halal_tickers (
  ticker TEXT PRIMARY KEY,
  added_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE scan_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticker TEXT NOT NULL,
  name TEXT NOT NULL,
  price REAL NOT NULL,
  change REAL NOT NULL,
  pct_change REAL NOT NULL,
  volume INTEGER NOT NULL,
  market_cap REAL NOT NULL,
  nasdaq_path TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE scan_meta (
  id INTEGER PRIMARY KEY,
  as_of INTEGER NOT NULL,
  total_in_range INTEGER NOT NULL,
  gainers_count INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE starred (
  ticker TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
