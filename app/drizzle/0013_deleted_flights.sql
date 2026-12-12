CREATE TABLE `deleted_flights` (
	`id` text PRIMARY KEY NOT NULL,
	`site_code` text NOT NULL,
	`dir` text NOT NULL,
	`date` text DEFAULT '' NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`flight_json` text NOT NULL,
	`deleted_by` text NOT NULL,
	`deleted_at` text NOT NULL,
	`purge_after` text NOT NULL,
	`restored_at` text,
	`purged_at` text
);
--> statement-breakpoint
CREATE INDEX `deleted_flights_site_code` ON `deleted_flights` (`site_code`);--> statement-breakpoint
CREATE UNIQUE INDEX `deleted_flights_one_per_date` ON `deleted_flights` (`site_code`,`dir`) WHERE restored_at IS NULL AND purged_at IS NULL;