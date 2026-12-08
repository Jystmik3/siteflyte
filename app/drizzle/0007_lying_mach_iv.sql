CREATE TABLE `pilots` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`name` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pilots_email_unique` ON `pilots` (`email`);--> statement-breakpoint
ALTER TABLE `sites` ADD `owner_pilot_id` text REFERENCES pilots(id);