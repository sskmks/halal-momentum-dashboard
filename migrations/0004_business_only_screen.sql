ALTER TABLE scan_rows ADD COLUMN sector TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE scan_rows ADD COLUMN industry TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE scan_rows ADD COLUMN business_status TEXT NOT NULL DEFAULT 'unknown';
--> statement-breakpoint
ALTER TABLE scan_rows ADD COLUMN business_reason TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE business_overrides (
  ticker TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
