-- Dec 18 MTS parity: per-ticker enrichment caches (business/country,
-- Webull quote metrics, MX/Musaffa/Zoya verdicts, newest headline).
-- Written only by targeted upserts of changed rows behind the live
-- tick; the scan snapshot in scan_rows is unchanged. Server code
-- treats these tables as best-effort, so applying this migration
-- after deploying is safe (fields fill from memory until then),
-- but apply it promptly so caches survive isolate restarts.
CREATE TABLE IF NOT EXISTS `ticker_business_cache` (
  `ticker` TEXT PRIMARY KEY,
  `sector` TEXT NOT NULL DEFAULT '',
  `industry` TEXT NOT NULL DEFAULT '',
  `country` TEXT,
  `sic` TEXT,
  `source` TEXT NOT NULL DEFAULT '',
  `updated_at` INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS `ticker_quote_metrics` (
  `ticker` TEXT PRIMARY KEY,
  `ticker_id` INTEGER NOT NULL DEFAULT 0,
  `avg_vol_10d` REAL,
  `avg_vol_3m` REAL,
  `shares_out` REAL,
  `updated_at` INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS `ticker_source_cache` (
  `ticker` TEXT PRIMARY KEY,
  `mx_status` TEXT NOT NULL DEFAULT 'unknown',
  `mx_at` INTEGER,
  `musaffa_status` TEXT NOT NULL DEFAULT 'unknown',
  `musaffa_at` INTEGER,
  `zoya_status` TEXT NOT NULL DEFAULT 'unknown',
  `zoya_at` INTEGER,
  `updated_at` INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS `ticker_news_cache` (
  `ticker` TEXT PRIMARY KEY,
  `title` TEXT NOT NULL,
  `url` TEXT NOT NULL,
  `at` INTEGER NOT NULL,
  `updated_at` INTEGER NOT NULL
);
