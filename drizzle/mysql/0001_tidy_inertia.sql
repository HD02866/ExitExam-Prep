CREATE TABLE `exam_attempts` (
	`id` varchar(36) NOT NULL,
	`exam_id` varchar(36) NOT NULL,
	`student_id` varchar(36) NOT NULL,
	`attempt_number` int NOT NULL,
	`status` enum('in_progress','submitted','expired') NOT NULL DEFAULT 'in_progress',
	`active_attempt_key` varchar(80) GENERATED ALWAYS AS ((CASE WHEN `status` = 'in_progress' THEN CONCAT(`student_id`, ':', `exam_id`) ELSE NULL END)) VIRTUAL,
	`started_at` timestamp NOT NULL DEFAULT (now()),
	`deadline_at` timestamp NOT NULL,
	`submitted_at` timestamp,
	`earned_marks` decimal(7,2),
	`max_marks` decimal(7,2),
	`percentage` decimal(5,2),
	`passed` boolean,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `exam_attempts_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_exam_student_attempt_num` UNIQUE(`exam_id`,`student_id`,`attempt_number`),
	CONSTRAINT `uq_attempt_one_active` UNIQUE(`active_attempt_key`),
	CONSTRAINT `check_attempt_status` CHECK(`exam_attempts`.`status` IN ('in_progress', 'submitted', 'expired')),
	CONSTRAINT `check_attempt_number` CHECK(`exam_attempts`.`attempt_number` >= 1),
	CONSTRAINT `check_attempt_deadline` CHECK(`exam_attempts`.`deadline_at` >= `exam_attempts`.`started_at`),
	CONSTRAINT `check_attempt_marks` CHECK((`exam_attempts`.`earned_marks` IS NULL AND `exam_attempts`.`max_marks` IS NULL) OR (`exam_attempts`.`earned_marks` >= 0 AND `exam_attempts`.`max_marks` >= 0 AND `exam_attempts`.`earned_marks` <= `exam_attempts`.`max_marks`)),
	CONSTRAINT `check_attempt_percentage` CHECK(`exam_attempts`.`percentage` IS NULL OR (`exam_attempts`.`percentage` >= 0 AND `exam_attempts`.`percentage` <= 100))
);
--> statement-breakpoint
CREATE TABLE `student_answers` (
	`id` varchar(36) NOT NULL,
	`attempt_id` varchar(36) NOT NULL,
	`question_id` varchar(36) NOT NULL,
	`selected_option_id` varchar(36),
	`selected_option_key` enum('A','B','C','D'),
	`saved_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `student_answers_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_answer_attempt_question` UNIQUE(`attempt_id`,`question_id`)
);
--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD CONSTRAINT `exam_attempts_exam_id_exams_id_fk` FOREIGN KEY (`exam_id`) REFERENCES `exams`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exam_attempts` ADD CONSTRAINT `exam_attempts_student_id_profiles_id_fk` FOREIGN KEY (`student_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `student_answers` ADD CONSTRAINT `student_answers_attempt_id_exam_attempts_id_fk` FOREIGN KEY (`attempt_id`) REFERENCES `exam_attempts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `student_answers` ADD CONSTRAINT `student_answers_question_id_questions_id_fk` FOREIGN KEY (`question_id`) REFERENCES `questions`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `student_answers` ADD CONSTRAINT `student_answers_selected_option_id_question_options_id_fk` FOREIGN KEY (`selected_option_id`) REFERENCES `question_options`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_attempts_exam_id` ON `exam_attempts` (`exam_id`);--> statement-breakpoint
CREATE INDEX `idx_attempts_student_id` ON `exam_attempts` (`student_id`);--> statement-breakpoint
CREATE INDEX `idx_attempts_status` ON `exam_attempts` (`status`);--> statement-breakpoint
CREATE INDEX `idx_attempts_student_exam` ON `exam_attempts` (`student_id`,`exam_id`);--> statement-breakpoint
CREATE INDEX `idx_answers_attempt_id` ON `student_answers` (`attempt_id`);--> statement-breakpoint
CREATE INDEX `idx_answers_question_id` ON `student_answers` (`question_id`);--> statement-breakpoint
CREATE INDEX `idx_answers_option_id` ON `student_answers` (`selected_option_id`);