ALTER TABLE `scan_rows` ADD COLUMN `avg_vol50` real;
--> statement-breakpoint
ALTER TABLE `scan_rows` ADD COLUMN `rvol` real;
--> statement-breakpoint
ALTER TABLE `scan_rows` ADD COLUMN `shares_out` real;
--> statement-breakpoint
ALTER TABLE `scan_rows` ADD COLUMN `news_title` text;
--> statement-breakpoint
ALTER TABLE `scan_rows` ADD COLUMN `news_url` text;
--> statement-breakpoint
ALTER TABLE `scan_rows` ADD COLUMN `news_at` integer;
