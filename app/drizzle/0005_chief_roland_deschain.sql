CREATE TABLE `flight_job_parts` (
	`job_id` text NOT NULL,
	`file_index` integer NOT NULL,
	`part_number` integer NOT NULL,
	`etag` text NOT NULL,
	`size` integer NOT NULL,
	PRIMARY KEY(`job_id`, `file_index`, `part_number`)
);
--> statement-breakpoint
CREATE TABLE `flight_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`site_code` text NOT NULL,
	`dir` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`replace` integer DEFAULT false NOT NULL,
	`state` text DEFAULT 'uploading' NOT NULL,
	`attempt` integer DEFAULT 0 NOT NULL,
	`files` text NOT NULL,
	`error` text,
	`warnings` text DEFAULT '[]' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`started_at` text,
	`finished_at` text,
	`minutes` real
);
--> statement-breakpoint
CREATE INDEX `flight_jobs_site_code` ON `flight_jobs` (`site_code`);--> statement-breakpoint
ALTER TABLE `sites` ADD `crs_code` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `crs_name` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `crs_wkt` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `crs_proj4` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `crs_unit` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `v_datum` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `v_name` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `v_unit` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `dsm_grid` text;