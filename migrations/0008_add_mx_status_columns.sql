ALTER TABLE `scan_rows` ADD COLUMN `mx_status` text DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint
ALTER TABLE `scan_rows` ADD COLUMN `mx_at` integer;
