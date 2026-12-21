CREATE TABLE `project_coords` (
	`id` text PRIMARY KEY NOT NULL,
	`site_code` text NOT NULL,
	`kind` text NOT NULL,
	`pairs` text NOT NULL,
	`fit` text NOT NULL,
	`strong` integer NOT NULL,
	`verdict` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`replaced_at` text
);
--> statement-breakpoint
CREATE INDEX `project_coords_site` ON `project_coords` (`site_code`,`replaced_at`);--> statement-breakpoint
ALTER TABLE `overlays` ADD `kind` text DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE `overlays` ADD `drawing` text;--> statement-breakpoint
ALTER TABLE `overlays` ADD `check_needed` integer DEFAULT false NOT NULL;