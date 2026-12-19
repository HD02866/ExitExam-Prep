CREATE TABLE `conversation_messages` (
	`id` varchar(36) NOT NULL,
	`conversation_id` varchar(36) NOT NULL,
	`sender_id` varchar(36) NOT NULL,
	`sender_role` enum('admin','instructor','student') NOT NULL,
	`body` text NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `conversation_messages_id` PRIMARY KEY(`id`),
	CONSTRAINT `check_conv_message_sender_role` CHECK(`conversation_messages`.`sender_role` IN ('admin', 'instructor', 'student'))
);
--> statement-breakpoint
CREATE TABLE `conversation_reads` (
	`id` varchar(36) NOT NULL,
	`conversation_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`last_read_message_id` varchar(36),
	`last_read_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `conversation_reads_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_conv_read_user` UNIQUE(`conversation_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `conversations` (
	`id` varchar(36) NOT NULL,
	`subject` varchar(200) NOT NULL,
	`category` enum('examination','technical_support','account','general') NOT NULL DEFAULT 'general',
	`status` enum('open','closed') NOT NULL DEFAULT 'open',
	`recipient_type` enum('instructor','admin') NOT NULL,
	`creator_id` varchar(36) NOT NULL,
	`student_id` varchar(36),
	`department_id` varchar(36),
	`exam_id` varchar(36),
	`assigned_instructor_id` varchar(36),
	`assigned_admin_id` varchar(36),
	`last_message_id` varchar(36),
	`last_message_sender_id` varchar(36),
	`last_message_preview` varchar(240) NOT NULL,
	`last_message_at` timestamp NOT NULL DEFAULT (now()),
	`closed_at` timestamp,
	`closed_by` varchar(36),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `conversations_id` PRIMARY KEY(`id`),
	CONSTRAINT `check_conversation_category` CHECK(`conversations`.`category` IN ('examination', 'technical_support', 'account', 'general')),
	CONSTRAINT `check_conversation_status` CHECK(`conversations`.`status` IN ('open', 'closed')),
	CONSTRAINT `check_conversation_recipient_type` CHECK(`conversations`.`recipient_type` IN ('instructor', 'admin'))
);
--> statement-breakpoint
ALTER TABLE `exams` ADD `allow_unlimited_attempts` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD `source_attempt_id` varchar(36);--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD `revoked_at` timestamp;--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD `revoked_by` varchar(36);--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD `revoked_by_name` varchar(255);--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD `revoked_by_email` varchar(255);--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD `revocation_reason` varchar(500);--> statement-breakpoint
ALTER TABLE `conversation_messages` ADD CONSTRAINT `conversation_messages_conversation_id_conversations_id_fk` FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversation_messages` ADD CONSTRAINT `conversation_messages_sender_id_profiles_id_fk` FOREIGN KEY (`sender_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversation_reads` ADD CONSTRAINT `conversation_reads_conversation_id_conversations_id_fk` FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversation_reads` ADD CONSTRAINT `conversation_reads_user_id_profiles_id_fk` FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_creator_id_profiles_id_fk` FOREIGN KEY (`creator_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_student_id_profiles_id_fk` FOREIGN KEY (`student_id`) REFERENCES `profiles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_department_id_departments_id_fk` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_exam_id_exams_id_fk` FOREIGN KEY (`exam_id`) REFERENCES `exams`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_assigned_instructor_id_profiles_id_fk` FOREIGN KEY (`assigned_instructor_id`) REFERENCES `profiles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_assigned_admin_id_profiles_id_fk` FOREIGN KEY (`assigned_admin_id`) REFERENCES `profiles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_last_message_sender_id_profiles_id_fk` FOREIGN KEY (`last_message_sender_id`) REFERENCES `profiles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_closed_by_profiles_id_fk` FOREIGN KEY (`closed_by`) REFERENCES `profiles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_conv_messages_conv_created` ON `conversation_messages` (`conversation_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_conv_messages_sender_created` ON `conversation_messages` (`sender_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_conv_reads_user` ON `conversation_reads` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_conversations_creator` ON `conversations` (`creator_id`);--> statement-breakpoint
CREATE INDEX `idx_conversations_student` ON `conversations` (`student_id`);--> statement-breakpoint
CREATE INDEX `idx_conversations_department` ON `conversations` (`department_id`);--> statement-breakpoint
CREATE INDEX `idx_conversations_exam` ON `conversations` (`exam_id`);--> statement-breakpoint
CREATE INDEX `idx_conversations_assigned_inst` ON `conversations` (`assigned_instructor_id`);--> statement-breakpoint
CREATE INDEX `idx_conversations_assigned_admin` ON `conversations` (`assigned_admin_id`);--> statement-breakpoint
CREATE INDEX `idx_conversations_recipient_status` ON `conversations` (`recipient_type`,`status`);--> statement-breakpoint
CREATE INDEX `idx_conversations_last_msg_at` ON `conversations` (`last_message_at`);--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD CONSTRAINT `exam_retake_authorizations_source_attempt_id_exam_attempts_id_fk` FOREIGN KEY (`source_attempt_id`) REFERENCES `exam_attempts`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exam_retake_authorizations` ADD CONSTRAINT `exam_retake_authorizations_revoked_by_profiles_id_fk` FOREIGN KEY (`revoked_by`) REFERENCES `profiles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_retake_auth_source_attempt` ON `exam_retake_authorizations` (`source_attempt_id`);--> statement-breakpoint
CREATE INDEX `idx_retake_auth_revoked_at` ON `exam_retake_authorizations` (`revoked_at`);