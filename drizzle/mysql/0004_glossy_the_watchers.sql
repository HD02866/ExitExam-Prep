CREATE TABLE `exam_retake_authorizations` (
	`id` varchar(36) NOT NULL,
	`exam_id` varchar(36) NOT NULL,
	`student_id` varchar(36) NOT NULL,
	`authorized_by` varchar(36),
	`authorized_by_name` varchar(255) NOT NULL,
	`authorized_by_email` varchar(255) NOT NULL,
	`authorized_by_role` enum('admin','instructor') NOT NULL,
	`additional_attempts` int NOT NULL DEFAULT 1,
	`reason` varchar(500) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `exam_retake_authorizations_id` PRIMARY KEY(`id`),
	CONSTRAINT `check_retake_additional_attempts` CHECK(`exam_retake_authorizations`.`additional_attempts` >= 1 AND `exam_retake_authorizations`.`additional_attempts` <= 10),
	CONSTRAINT `check_retake_authorized_role` CHECK(`exam_retake_authorizations`.`authorized_by_role` IN ('admin', 'instructor'))
);
--> statement-breakpoint
ALTER TABLE `auth_challenges` DROP CONSTRAINT `check_auth_challenge_purpose`;--> statement-breakpoint
ALTER TABLE `auth_challenges` MODIFY COLUMN `purpose` enum('registration_otp','password_reset','email_verification') NOT NULL;--> statement-breakpoint
ALTER TABLE `user` ADD `must_change_password` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD CONSTRAINT `exam_retake_authorizations_exam_id_exams_id_fk` FOREIGN KEY (`exam_id`) REFERENCES `exams`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD CONSTRAINT `exam_retake_authorizations_student_id_profiles_id_fk` FOREIGN KEY (`student_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD CONSTRAINT `exam_retake_authorizations_authorized_by_profiles_id_fk` FOREIGN KEY (`authorized_by`) REFERENCES `profiles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_retake_auth_student_exam` ON `exam_retake_authorizations` (`student_id`,`exam_id`);--> statement-breakpoint
CREATE INDEX `idx_retake_auth_exam_created` ON `exam_retake_authorizations` (`exam_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_retake_auth_authorized_by` ON `exam_retake_authorizations` (`authorized_by`);--> statement-breakpoint
ALTER TABLE `auth_challenges` ADD CONSTRAINT `check_auth_challenge_purpose` CHECK (`auth_challenges`.`purpose` IN ('registration_otp', 'password_reset', 'email_verification'));