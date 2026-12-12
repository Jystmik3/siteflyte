CREATE TABLE `site_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_code` text NOT NULL,
	`kind` text NOT NULL,
	`at` text NOT NULL,
	`by` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `site_events_site_code` ON `site_events` (`site_code`,`at`);
--> statement-breakpoint
INSERT INTO `site_events` (`site_code`, `kind`, `at`, `by`)
	SELECT `code`, 'created', `created_at`, `created_by` FROM `sites` ORDER BY `created_at`, `code`;
--> statement-breakpoint
INSERT INTO `site_events` (`site_code`, `kind`, `at`, `by`)
	SELECT `code`, 'closed', `closed_at`, '' FROM `sites` WHERE `closed_at` IS NOT NULL ORDER BY `closed_at`, `code`;
