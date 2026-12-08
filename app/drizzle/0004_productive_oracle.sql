CREATE TABLE `overlays` (
	`id` text PRIMARY KEY NOT NULL,
	`site_code` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`tiles` text NOT NULL,
	`transform` text,
	`opacity` integer DEFAULT 70 NOT NULL,
	`ready` integer DEFAULT false NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `overlays_site_code` ON `overlays` (`site_code`);--> statement-breakpoint
CREATE TABLE `panoramas` (
	`id` text PRIMARY KEY NOT NULL,
	`site_code` text NOT NULL,
	`kind` text DEFAULT 'pano' NOT NULL,
	`flight_dir` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`lat` real NOT NULL,
	`lon` real NOT NULL,
	`height_m` real,
	`yaw` real DEFAULT 0 NOT NULL,
	`pitch` real,
	`taken_at` text,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`tiles` text,
	`track` text,
	`ready` integer DEFAULT false NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `panoramas_site_code` ON `panoramas` (`site_code`);