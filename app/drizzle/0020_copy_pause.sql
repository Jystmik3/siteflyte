CREATE TABLE `copy_pause` (
	`id` integer PRIMARY KEY NOT NULL,
	`paused_at` integer NOT NULL,
	`note` text DEFAULT '' NOT NULL
);
