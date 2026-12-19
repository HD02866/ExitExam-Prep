CREATE TABLE `exam_violation_events` (
	`id` varchar(36) NOT NULL,
	`attempt_id` varchar(36) NOT NULL,
	`student_id` varchar(36) NOT NULL,
	`event_type` enum('fullscreen_exit','tab_hidden','window_blur','navigation_attempt','fullscreen_denied') NOT NULL,
	`client_event_id` varchar(64) NOT NULL,
	`details` varchar(500),
	`occurred_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `exam_violation_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_violation_attempt_client_evt` UNIQUE(`attempt_id`,`client_event_id`),
	CONSTRAINT `check_violation_event_type` CHECK(`exam_violation_events`.`event_type` IN ('fullscreen_exit', 'tab_hidden', 'window_blur', 'navigation_attempt', 'fullscreen_denied'))
);
--> statement-breakpoint
CREATE TABLE `student_question_flags` (
	`id` varchar(36) NOT NULL,
	`attempt_id` varchar(36) NOT NULL,
	`question_id` varchar(36) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `student_question_flags_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_flag_attempt_question` UNIQUE(`attempt_id`,`question_id`)
);
--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `violation_count` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD `integrity_status` enum('clean','warned','flagged_review','auto_submitted') DEFAULT 'clean' NOT NULL;--> statement-breakpoint
ALTER TABLE `exam_violation_events` ADD CONSTRAINT `exam_violation_events_attempt_id_exam_attempts_id_fk` FOREIGN KEY (`attempt_id`) REFERENCES `exam_attempts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exam_violation_events` ADD CONSTRAINT `exam_violation_events_student_id_profiles_id_fk` FOREIGN KEY (`student_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `student_question_flags` ADD CONSTRAINT `student_question_flags_attempt_id_exam_attempts_id_fk` FOREIGN KEY (`attempt_id`) REFERENCES `exam_attempts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `student_question_flags` ADD CONSTRAINT `student_question_flags_question_id_questions_id_fk` FOREIGN KEY (`question_id`) REFERENCES `questions`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_violations_attempt_id` ON `exam_violation_events` (`attempt_id`);--> statement-breakpoint
CREATE INDEX `idx_violations_student_id` ON `exam_violation_events` (`student_id`);--> statement-breakpoint
CREATE INDEX `idx_violations_attempt_occurred` ON `exam_violation_events` (`attempt_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `idx_flags_attempt_id` ON `student_question_flags` (`attempt_id`);--> statement-breakpoint
CREATE INDEX `idx_flags_question_id` ON `student_question_flags` (`question_id`);--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD CONSTRAINT `check_attempt_violation_count` CHECK (`exam_attempts`.`violation_count` >= 0);--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD CONSTRAINT `check_attempt_integrity_status` CHECK (`exam_attempts`.`integrity_status` IN ('clean', 'warned', 'flagged_review', 'auto_submitted'));