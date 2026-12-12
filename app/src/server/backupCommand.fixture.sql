PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE IF NOT EXISTS "d1_migrations"(
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		name       TEXT UNIQUE,
		applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(1,'0000_pale_veda.sql','2026-12-12 16:51:18');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(2,'0001_lumpy_spencer_smythe.sql','2026-12-12 16:51:19');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(3,'0002_loose_kid_colt.sql','2026-12-12 16:51:19');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(4,'0003_secret_titanium_man.sql','2026-12-12 16:51:20');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(5,'0004_productive_oracle.sql','2026-12-12 16:51:20');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(6,'0005_chief_roland_deschain.sql','2026-12-12 16:51:21');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(7,'0006_site_crs.sql','2026-12-12 16:51:21');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(8,'0007_lying_mach_iv.sql','2026-12-12 16:51:22');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(9,'0008_one_active_job_per_date.sql','2026-12-12 16:51:22');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(10,'0009_markup_owner.sql','2026-12-12 16:51:23');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(11,'0010_sign_in.sql','2026-12-12 16:51:23');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(12,'0011_sign_in_devices.sql','2026-12-12 16:51:24');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(13,'0012_site_closed.sql','2026-12-12 16:51:24');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(14,'0013_deleted_flights.sql','2026-12-12 16:51:25');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(15,'0014_crs_claimed_by.sql','2026-12-12 16:51:26');
INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(16,'0015_job_activity.sql','2026-12-12 16:51:26');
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
INSERT INTO "share_links" ("id","site_code","token_hash","label","mode","enabled","expires_at","created_by","created_at","last_used_at") VALUES('s1','abc','h','Client','view',1,NULL,'u1','2026-12-12 16:51:40',NULL);
CREATE TABLE `site_members` (
	`site_code` text NOT NULL,
	`email` text NOT NULL,
	`added_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	PRIMARY KEY(`site_code`, `email`)
);
CREATE TABLE `sites` (
	`code` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`client` text,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
, `crs_code` text, `crs_name` text, `crs_wkt` text, `crs_proj4` text, `crs_unit` text, `v_datum` text, `v_name` text, `v_unit` text, `dsm_grid` text, `owner_pilot_id` text REFERENCES pilots(id), `closed_at` text, `crs_claimed_by` text);
INSERT INTO "sites" ("code","name","client","created_by","created_at","crs_code","crs_name","crs_wkt","crs_proj4","crs_unit","v_datum","v_name","v_unit","dsm_grid","owner_pilot_id","closed_at","crs_claimed_by") VALUES('abc','Main St; phase 1',replace('Line one\nline two','\n',char(10)),'u1','2026-12-12 16:51:40',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "sites" ("code","name","client","created_by","created_at","crs_code","crs_name","crs_wkt","crs_proj4","crs_unit","v_datum","v_name","v_unit","dsm_grid","owner_pilot_id","closed_at","crs_claimed_by") VALUES('def','Depot',NULL,'u1','2026-12-12 16:51:40',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'2026-12-01 00:00:00',NULL);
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
, `name` text DEFAULT '' NOT NULL, `description` text DEFAULT '' NOT NULL, `color` text DEFAULT '' NOT NULL, `opacity` integer DEFAULT 100 NOT NULL, `owner` text);
INSERT INTO "markups" ("id","site_code","n","kind","geometry","label","detail","by","created_at","name","description","color","opacity","owner") VALUES('m1','abc',1,'pin','{"type":"Point","coordinates":[1,2]}','Crack','a "quoted" note','u1','2026-12-12 16:51:40','','','',100,NULL);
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
CREATE TABLE `flight_job_parts` (
	`job_id` text NOT NULL,
	`file_index` integer NOT NULL,
	`part_number` integer NOT NULL,
	`etag` text NOT NULL,
	`size` integer NOT NULL,
	PRIMARY KEY(`job_id`, `file_index`, `part_number`)
);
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
, `activity_at` text, `inputs_purged_at` text);
CREATE TABLE `pilots` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`name` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (current_timestamp) NOT NULL
);
CREATE TABLE `auth_events` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`kind` text NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`actor` text DEFAULT '' NOT NULL,
	`origin` text DEFAULT '' NOT NULL
);
CREATE TABLE `rate_limits` (
	`key` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer NOT NULL
);
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`source` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
CREATE TABLE `sign_in_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`code_hash` text NOT NULL,
	`source` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`used_at` integer
, `requester` text DEFAULT '' NOT NULL);
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`role` text NOT NULL,
	`state` text DEFAULT 'invited' NOT NULL,
	`invite_expires_at` integer,
	`enabled` integer DEFAULT true NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_sign_in_at` integer
);
INSERT INTO "users" ("id","email","name","role","state","invite_expires_at","enabled","created_by","created_at","last_sign_in_at") VALUES('u1','a@example.com','Al O''Neil','owner','active',NULL,1,'u1',1765500000,NULL);
CREATE TABLE `known_devices` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer NOT NULL
);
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
INSERT INTO "deleted_flights" ("id","site_code","dir","date","label","flight_json","deleted_by","deleted_at","purge_after","restored_at","purged_at") VALUES('d1','abc','sites/abc/20261201','','','{}','u1','2026-12-01','2026-12-31',NULL,NULL);
DELETE FROM sqlite_sequence;
INSERT INTO "sqlite_sequence" ("name","seq") VALUES('d1_migrations',16);
CREATE UNIQUE INDEX `share_links_token_hash_unique` ON `share_links` (`token_hash`);
CREATE INDEX `markups_site_code` ON `markups` (`site_code`);
CREATE INDEX `overlays_site_code` ON `overlays` (`site_code`);
CREATE INDEX `panoramas_site_code` ON `panoramas` (`site_code`);
CREATE INDEX `flight_jobs_site_code` ON `flight_jobs` (`site_code`);
CREATE UNIQUE INDEX `pilots_email_unique` ON `pilots` (`email`);
CREATE UNIQUE INDEX `flight_jobs_one_active_per_date` ON `flight_jobs` (`site_code`,`dir`) WHERE state IN ('uploading', 'converting');
CREATE INDEX `auth_events_at` ON `auth_events` (`at`);
CREATE UNIQUE INDEX `sessions_token_hash_unique` ON `sessions` (`token_hash`);
CREATE INDEX `sessions_user_id` ON `sessions` (`user_id`);
CREATE INDEX `sign_in_codes_email` ON `sign_in_codes` (`email`);
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);
CREATE INDEX `known_devices_user_id` ON `known_devices` (`user_id`);
CREATE INDEX `rate_limits_window_start` ON `rate_limits` (`window_start`);
CREATE INDEX `deleted_flights_site_code` ON `deleted_flights` (`site_code`);
CREATE UNIQUE INDEX `deleted_flights_one_per_date` ON `deleted_flights` (`site_code`,`dir`) WHERE restored_at IS NULL AND purged_at IS NULL;