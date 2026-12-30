CREATE TABLE `address_blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`reason` text NOT NULL,
	`step` integer NOT NULL,
	`watched` integer NOT NULL,
	`started_at` integer NOT NULL,
	`until` integer NOT NULL,
	`lifted_at` integer
);
--> statement-breakpoint
CREATE INDEX `address_blocks_address` ON `address_blocks` (`address`,`started_at`);--> statement-breakpoint
CREATE INDEX `address_blocks_until` ON `address_blocks` (`until`);--> statement-breakpoint
CREATE TABLE `address_rules` (
	`range` text PRIMARY KEY NOT NULL,
	`action` text NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `blocked_attempts` (
	`address` text NOT NULL,
	`kind` text NOT NULL,
	`hour` integer NOT NULL,
	`count` integer NOT NULL,
	`last_at` integer NOT NULL,
	`path` text NOT NULL,
	PRIMARY KEY(`address`, `kind`, `hour`)
);
--> statement-breakpoint
CREATE INDEX `blocked_attempts_last` ON `blocked_attempts` (`last_at`);--> statement-breakpoint
CREATE TABLE `held_file_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`rule` text NOT NULL,
	`description` text,
	`digest` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`deny_note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `held_file_actions_status` ON `held_file_actions` (`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `held_file_actions_user` ON `held_file_actions` (`user_id`,`machine_id`,`digest`);--> statement-breakpoint
CREATE TABLE `known_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `known_devices_user_token` ON `known_devices` (`user_id`,`token_hash`);--> statement-breakpoint
CREATE TABLE `log_forwarding` (
	`id` integer PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	`host` text NOT NULL,
	`port` integer NOT NULL,
	`transport` text NOT NULL,
	`ca_pem` text,
	`position` integer NOT NULL,
	`last_sent_at` integer,
	`last_error` text
);
--> statement-breakpoint
CREATE TABLE `risk_allowed_commands` (
	`saved_command_id` text NOT NULL,
	`version` integer NOT NULL,
	`allowed_at` integer NOT NULL,
	`allowed_by` text NOT NULL,
	PRIMARY KEY(`saved_command_id`, `version`),
	FOREIGN KEY (`allowed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `risk_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`machine_id` text,
	`way` text NOT NULL,
	`rule` text NOT NULL,
	`level` text NOT NULL,
	`outcome` text NOT NULL,
	`ip` text NOT NULL,
	`at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `risk_events_user` ON `risk_events` (`user_id`,`at`);--> statement-breakpoint
CREATE INDEX `risk_events_at` ON `risk_events` (`at`);--> statement-breakpoint
CREATE TABLE `risk_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`phrase` text,
	`level` text NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `security_alert_counts` (
	`kind` text PRIMARY KEY NOT NULL,
	`alerted_at` integer NOT NULL,
	`since` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `command_runs` ADD `held_rule` text;--> statement-breakpoint
ALTER TABLE `users` ADD `paused_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `paused_reason` text;