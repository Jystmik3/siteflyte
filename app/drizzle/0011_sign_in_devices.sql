CREATE TABLE `known_devices` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `known_devices_user_id` ON `known_devices` (`user_id`);--> statement-breakpoint
ALTER TABLE `sign_in_codes` ADD `requester` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX `rate_limits_window_start` ON `rate_limits` (`window_start`);