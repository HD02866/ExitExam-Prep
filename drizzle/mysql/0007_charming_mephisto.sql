CREATE TABLE `contact_submissions` (
	`id` varchar(36) NOT NULL,
	`full_name` varchar(120) NOT NULL,
	`email` varchar(254) NOT NULL,
	`subject` varchar(160) NOT NULL,
	`message` text NOT NULL,
	`status` enum('new','in_review','resolved','archived') NOT NULL DEFAULT 'new',
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `contact_submissions_id` PRIMARY KEY(`id`),
	CONSTRAINT `check_contact_submission_status` CHECK(`contact_submissions`.`status` IN ('new', 'in_review', 'resolved', 'archived'))
);
--> statement-breakpoint
CREATE INDEX `idx_contact_submissions_status_created` ON `contact_submissions` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_contact_submissions_email_created` ON `contact_submissions` (`email`,`created_at`);