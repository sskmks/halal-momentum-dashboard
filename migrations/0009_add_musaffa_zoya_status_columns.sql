ALTER TABLE `scan_rows` ADD COLUMN `musaffa_status` text DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint
ALTER TABLE `scan_rows` ADD COLUMN `musaffa_at` integer;
--> statement-breakpoint
ALTER TABLE `scan_rows` ADD COLUMN `zoya_status` text DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint
ALTER TABLE `scan_rows` ADD COLUMN `zoya_at` integer;
