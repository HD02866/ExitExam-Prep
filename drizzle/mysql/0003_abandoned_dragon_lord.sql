CREATE TABLE `auth_challenges` (
	`id` varchar(36) NOT NULL,
	`purpose` enum('registration_otp','password_reset') NOT NULL,
	`identifier` varchar(255) NOT NULL,
	`user_id` varchar(36),
	`secret_hash` varchar(128) NOT NULL,
	`attempt_count` int NOT NULL DEFAULT 0,
	`max_attempts` int NOT NULL DEFAULT 5,
	`resend_count` int NOT NULL DEFAULT 1,
	`last_sent_at` timestamp NOT NULL DEFAULT (now()),
	`expires_at` timestamp NOT NULL,
	`used_at` timestamp,
	`requested_ip` varchar(64),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `auth_challenges_id` PRIMARY KEY(`id`),
	CONSTRAINT `check_auth_challenge_purpose` CHECK(`auth_challenges`.`purpose` IN ('registration_otp', 'password_reset')),
	CONSTRAINT `check_auth_challenge_attempts` CHECK(`auth_challenges`.`attempt_count` >= 0 AND `auth_challenges`.`max_attempts` >= 1),
	CONSTRAINT `check_auth_challenge_resend` CHECK(`auth_challenges`.`resend_count` >= 1)
);
--> statement-breakpoint
ALTER TABLE `exam_attempts` DROP CONSTRAINT `check_attempt_status`;--> statement-breakpoint
ALTER TABLE `exam_attempts` DROP CONSTRAINT `check_attempt_integrity_status`;--> statement-breakpoint
ALTER TABLE `exam_attempts` MODIFY COLUMN `status` enum('in_progress','submitted','expired','terminated') NOT NULL DEFAULT 'in_progress';--> statement-breakpoint
ALTER TABLE `exam_attempts` MODIFY COLUMN `integrity_status` enum('clean','warned','flagged_review','auto_submitted','terminated') NOT NULL DEFAULT 'clean';--> statement-breakpoint
ALTER TABLE `user` ADD `username` varchar(30);--> statement-breakpoint
ALTER TABLE `user` ADD `display_username` varchar(30);--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `termination_reason` varchar(500);--> statement-breakpoint
ALTER TABLE `user` ADD CONSTRAINT `user_username_unique` UNIQUE(`username`);--> statement-breakpoint
ALTER TABLE `auth_challenges` ADD CONSTRAINT `auth_challenges_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_auth_challenges_lookup` ON `auth_challenges` (`purpose`,`identifier`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_auth_challenges_hash` ON `auth_challenges` (`purpose`,`secret_hash`);--> statement-breakpoint
CREATE INDEX `idx_auth_challenges_ip` ON `auth_challenges` (`purpose`,`requested_ip`,`created_at`);--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD CONSTRAINT `check_attempt_status` CHECK (`exam_attempts`.`status` IN ('in_progress', 'submitted', 'expired', 'terminated'));--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD CONSTRAINT `check_attempt_integrity_status` CHECK (`exam_attempts`.`integrity_status` IN ('clean', 'warned', 'flagged_review', 'auto_submitted', 'terminated'));