CREATE TABLE `security_alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`summary` text NOT NULL,
	`made_by` text NOT NULL,
	`at` integer NOT NULL,
	`seen_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `security_alerts_user` ON `security_alerts` (`user_id`,`at`);--> statement-breakpoint
ALTER TABLE `sign_in_failures` ADD `counter` text DEFAULT 'sign-in' NOT NULL;