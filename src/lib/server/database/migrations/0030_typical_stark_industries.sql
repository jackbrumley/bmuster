ALTER TABLE `console_sessions` ADD `remembered` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `sign_in_challenges` ADD `remember` integer DEFAULT false NOT NULL;