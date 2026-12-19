CREATE TABLE `recovery_codes` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`code_hash` varchar(128) NOT NULL,
	`failed_attempts` int NOT NULL DEFAULT 0,
	`max_attempts` int NOT NULL DEFAULT 5,
	`used_at` timestamp,
	`revoked_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `recovery_codes_id` PRIMARY KEY(`id`),
	CONSTRAINT `check_recovery_code_attempts` CHECK(`recovery_codes`.`failed_attempts` >= 0 AND `recovery_codes`.`max_attempts` >= 1)
);
--> statement-breakpoint
ALTER TABLE `auth_challenges` DROP CONSTRAINT `check_auth_challenge_purpose`;--> statement-breakpoint
ALTER TABLE `auth_challenges` MODIFY COLUMN `purpose` enum('registration_otp','password_reset','email_verification','recovery_reset','student_register') NOT NULL;--> statement-breakpoint
ALTER TABLE `recovery_codes` ADD CONSTRAINT `recovery_codes_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_recovery_codes_user` ON `recovery_codes` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `auth_challenges` ADD CONSTRAINT `check_auth_challenge_purpose` CHECK (`auth_challenges`.`purpose` IN ('registration_otp', 'password_reset', 'email_verification', 'recovery_reset', 'student_register'));