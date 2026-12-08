CREATE TABLE `markups` (
	`id` text PRIMARY KEY NOT NULL,
	`site_code` text NOT NULL,
	`n` integer NOT NULL,
	`kind` text NOT NULL,
	`geometry` text NOT NULL,
	`label` text NOT NULL,
	`detail` text NOT NULL,
	`by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `markups_site_code` ON `markups` (`site_code`);