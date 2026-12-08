CREATE TABLE `share_links` (
	`id` text PRIMARY KEY NOT NULL,
	`site_code` text NOT NULL,
	`token_hash` text NOT NULL,
	`label` text NOT NULL,
	`mode` text DEFAULT 'view' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`expires_at` text,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`last_used_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_links_token_hash_unique` ON `share_links` (`token_hash`);--> statement-breakpoint
CREATE TABLE `site_members` (
	`site_code` text NOT NULL,
	`email` text NOT NULL,
	`added_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	PRIMARY KEY(`site_code`, `email`)
);
--> statement-breakpoint
CREATE TABLE `sites` (
	`code` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`client` text,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
