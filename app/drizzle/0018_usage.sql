CREATE TABLE `job_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` text NOT NULL,
	`site_code` text NOT NULL,
	`dir` text NOT NULL,
	`attempt` integer NOT NULL,
	`started_at` text,
	`ended_at` text,
	`minutes` real,
	`outcome` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_attempts_job_attempt` ON `job_attempts` (`job_id`,`attempt`);--> statement-breakpoint
CREATE INDEX `job_attempts_site_code` ON `job_attempts` (`site_code`);--> statement-breakpoint
CREATE TABLE `usage_cache` (
	`site_code` text PRIMARY KEY NOT NULL,
	`bytes` integer NOT NULL,
	`objects` integer NOT NULL,
	`computed_at` text NOT NULL
);

--> statement-breakpoint
INSERT INTO `job_attempts` (`job_id`, `site_code`, `dir`, `attempt`, `started_at`, `ended_at`, `minutes`, `outcome`)
	SELECT `id`, `site_code`, `dir`, `attempt`, `started_at`, `finished_at`, `minutes`,
		CASE WHEN `state` = 'done' THEN 'done'
			WHEN `error` LIKE 'The conversion stopped responding%' THEN 'stalled'
			ELSE 'failed' END
	FROM `flight_jobs` WHERE `attempt` > 0 AND `state` IN ('done', 'failed') ORDER BY `created_at`, `id`;
