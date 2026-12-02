CREATE TABLE `account` (
	`id` varchar(255) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`account_id` varchar(255) NOT NULL,
	`provider_id` varchar(255) NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` timestamp,
	`refresh_token_expires_at` timestamp,
	`scope` text,
	`password` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `account_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `session` (
	`id` varchar(255) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`token` varchar(255) NOT NULL,
	`expires_at` timestamp NOT NULL,
	`ip_address` varchar(45),
	`user_agent` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `session_id` PRIMARY KEY(`id`),
	CONSTRAINT `session_token_unique` UNIQUE(`token`),
	CONSTRAINT `idx_session_token` UNIQUE(`token`)
);
--> statement-breakpoint
CREATE TABLE `user` (
	`id` varchar(36) NOT NULL,
	`name` varchar(255) NOT NULL,
	`email` varchar(255) NOT NULL,
	`email_verified` boolean NOT NULL DEFAULT false,
	`image` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `user_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_email_unique` UNIQUE(`email`)
);
--> statement-breakpoint
CREATE TABLE `verification` (
	`id` varchar(255) NOT NULL,
	`identifier` varchar(255) NOT NULL,
	`value` text NOT NULL,
	`expires_at` timestamp NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `verification_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `courses` (
	`id` varchar(36) NOT NULL,
	`code` varchar(50) NOT NULL,
	`title` varchar(255) NOT NULL,
	`description` text,
	`department_id` varchar(36) NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `courses_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_course_dept_code` UNIQUE(`department_id`,`code`)
);
--> statement-breakpoint
CREATE TABLE `departments` (
	`id` varchar(36) NOT NULL,
	`name` varchar(255) NOT NULL,
	`code` varchar(50) NOT NULL,
	`description` text,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `departments_id` PRIMARY KEY(`id`),
	CONSTRAINT `departments_code_unique` UNIQUE(`code`),
	CONSTRAINT `uq_departments_name` UNIQUE(`name`),
	CONSTRAINT `uq_departments_code` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `instructor_departments` (
	`id` varchar(36) NOT NULL,
	`instructor_id` varchar(36) NOT NULL,
	`department_id` varchar(36) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `instructor_departments_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_instructor_dept` UNIQUE(`instructor_id`,`department_id`)
);
--> statement-breakpoint
CREATE TABLE `profiles` (
	`id` varchar(36) NOT NULL,
	`full_name` varchar(255) NOT NULL,
	`email` varchar(255) NOT NULL,
	`role` enum('admin','instructor','student') NOT NULL DEFAULT 'student',
	`department_id` varchar(36),
	`account_status` enum('active','inactive','suspended') NOT NULL DEFAULT 'active',
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `profiles_id` PRIMARY KEY(`id`),
	CONSTRAINT `profiles_email_unique` UNIQUE(`email`),
	CONSTRAINT `check_profile_role` CHECK(`profiles`.`role` IN ('admin', 'instructor', 'student')),
	CONSTRAINT `check_profile_account_status` CHECK(`profiles`.`account_status` IN ('active', 'inactive', 'suspended'))
);
--> statement-breakpoint
CREATE TABLE `admin_activity_logs` (
	`id` varchar(36) NOT NULL,
	`admin_id` varchar(36),
	`admin_email` varchar(255) NOT NULL,
	`admin_name` varchar(255) NOT NULL,
	`action_type` varchar(100) NOT NULL,
	`entity_type` varchar(100) NOT NULL,
	`entity_id` varchar(255),
	`details` json NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `admin_activity_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `exams` (
	`id` varchar(36) NOT NULL,
	`title` varchar(255) NOT NULL,
	`description` text,
	`department_id` varchar(36) NOT NULL,
	`exam_type` enum('exit_exam','course_exam') NOT NULL,
	`course_id` varchar(36),
	`exam_year` int NOT NULL,
	`duration_minutes` int NOT NULL,
	`total_questions` int NOT NULL DEFAULT 0,
	`max_attempts` int NOT NULL DEFAULT 1,
	`passing_score` decimal(5,2) NOT NULL DEFAULT '50.00',
	`status` enum('draft','published','archived') NOT NULL DEFAULT 'draft',
	`created_by` varchar(36) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `exams_id` PRIMARY KEY(`id`),
	CONSTRAINT `check_exam_year` CHECK(`exams`.`exam_year` >= 2000 AND `exams`.`exam_year` <= 2100),
	CONSTRAINT `check_exam_duration` CHECK(`exams`.`duration_minutes` > 0),
	CONSTRAINT `check_exam_total_questions` CHECK(`exams`.`total_questions` >= 0),
	CONSTRAINT `check_exam_max_attempts` CHECK(`exams`.`max_attempts` >= 1),
	CONSTRAINT `check_exam_passing_score` CHECK(`exams`.`passing_score` >= 0 AND `exams`.`passing_score` <= 100),
	CONSTRAINT `check_exam_type_course` CHECK((`exams`.`exam_type` = 'course_exam' AND `exams`.`course_id` IS NOT NULL) OR (`exams`.`exam_type` = 'exit_exam'))
);
--> statement-breakpoint
CREATE TABLE `question_options` (
	`id` varchar(36) NOT NULL,
	`question_id` varchar(36) NOT NULL,
	`option_key` enum('A','B','C','D') NOT NULL,
	`option_text` text NOT NULL,
	`is_correct` boolean NOT NULL DEFAULT false,
	`correct_question_id` varchar(36) GENERATED ALWAYS AS ((CASE WHEN `is_correct` = 1 THEN `question_id` ELSE NULL END)) VIRTUAL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `question_options_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_question_option_key` UNIQUE(`question_id`,`option_key`),
	CONSTRAINT `uq_question_one_correct` UNIQUE(`correct_question_id`)
);
--> statement-breakpoint
CREATE TABLE `questions` (
	`id` varchar(36) NOT NULL,
	`exam_id` varchar(36) NOT NULL,
	`question_text` text NOT NULL,
	`question_order` int NOT NULL DEFAULT 1,
	`explanation` text,
	`points` decimal(5,2) NOT NULL DEFAULT '1.00',
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `questions_id` PRIMARY KEY(`id`),
	CONSTRAINT `check_question_points` CHECK(`questions`.`points` > 0),
	CONSTRAINT `check_question_order` CHECK(`questions`.`question_order` >= 1)
);
--> statement-breakpoint
ALTER TABLE `account` ADD CONSTRAINT `account_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `session` ADD CONSTRAINT `session_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `courses` ADD CONSTRAINT `courses_department_id_departments_id_fk` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `instructor_departments` ADD CONSTRAINT `instructor_departments_instructor_id_profiles_id_fk` FOREIGN KEY (`instructor_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `instructor_departments` ADD CONSTRAINT `instructor_departments_department_id_departments_id_fk` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `profiles` ADD CONSTRAINT `profiles_id_user_id_fk` FOREIGN KEY (`id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `profiles` ADD CONSTRAINT `profiles_department_id_departments_id_fk` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `admin_activity_logs` ADD CONSTRAINT `admin_activity_logs_admin_id_profiles_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `profiles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exams` ADD CONSTRAINT `exams_department_id_departments_id_fk` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exams` ADD CONSTRAINT `exams_course_id_courses_id_fk` FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exams` ADD CONSTRAINT `exams_created_by_profiles_id_fk` FOREIGN KEY (`created_by`) REFERENCES `profiles`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `question_options` ADD CONSTRAINT `question_options_question_id_questions_id_fk` FOREIGN KEY (`question_id`) REFERENCES `questions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `questions` ADD CONSTRAINT `questions_exam_id_exams_id_fk` FOREIGN KEY (`exam_id`) REFERENCES `exams`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_account_user_id` ON `account` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_session_user_id` ON `session` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_user_email` ON `user` (`email`);--> statement-breakpoint
CREATE INDEX `idx_verification_identifier` ON `verification` (`identifier`);--> statement-breakpoint
CREATE INDEX `idx_courses_dept` ON `courses` (`department_id`);--> statement-breakpoint
CREATE INDEX `idx_courses_active` ON `courses` (`is_active`);--> statement-breakpoint
CREATE INDEX `idx_departments_active` ON `departments` (`is_active`);--> statement-breakpoint
CREATE INDEX `idx_inst_dept_inst` ON `instructor_departments` (`instructor_id`);--> statement-breakpoint
CREATE INDEX `idx_inst_dept_dept` ON `instructor_departments` (`department_id`);--> statement-breakpoint
CREATE INDEX `idx_profiles_role` ON `profiles` (`role`);--> statement-breakpoint
CREATE INDEX `idx_profiles_dept` ON `profiles` (`department_id`);--> statement-breakpoint
CREATE INDEX `idx_profiles_status` ON `profiles` (`account_status`);--> statement-breakpoint
CREATE INDEX `idx_activity_logs_admin_id` ON `admin_activity_logs` (`admin_id`);--> statement-breakpoint
CREATE INDEX `idx_activity_logs_action` ON `admin_activity_logs` (`action_type`);--> statement-breakpoint
CREATE INDEX `idx_activity_logs_entity` ON `admin_activity_logs` (`entity_type`);--> statement-breakpoint
CREATE INDEX `idx_activity_logs_created_at` ON `admin_activity_logs` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_exams_department_id` ON `exams` (`department_id`);--> statement-breakpoint
CREATE INDEX `idx_exams_course_id` ON `exams` (`course_id`);--> statement-breakpoint
CREATE INDEX `idx_exams_status` ON `exams` (`status`);--> statement-breakpoint
CREATE INDEX `idx_exams_created_by` ON `exams` (`created_by`);--> statement-breakpoint
CREATE INDEX `idx_exams_exam_type` ON `exams` (`exam_type`);--> statement-breakpoint
CREATE INDEX `idx_exams_exam_year` ON `exams` (`exam_year`);--> statement-breakpoint
CREATE INDEX `idx_exams_created_at` ON `exams` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_question_options_question_id` ON `question_options` (`question_id`);--> statement-breakpoint
CREATE INDEX `idx_question_options_is_correct` ON `question_options` (`question_id`,`is_correct`);--> statement-breakpoint
CREATE INDEX `idx_questions_exam_id` ON `questions` (`exam_id`);--> statement-breakpoint
CREATE INDEX `idx_questions_exam_order` ON `questions` (`exam_id`,`question_order`);