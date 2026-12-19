-- ==============================================================================
-- ExitExam Prep — Phase B3.2 Prepared Live Database Synchronization SQL
-- Target Database : exitexam_prep (MySQL 8.4.13)
-- Purpose         : Synchronize live `exams` table with repaired baseline:
--                     1) Change `exams_course_id_courses_id_fk` to ON DELETE RESTRICT
--                     2) Add `check_exam_type_course` CHECK constraint
-- Safety          : Non-destructive; preserves all existing records.
--                   DO NOT EXECUTE without explicit authorization and verified backup.
-- ==============================================================================

USE `exitexam_prep`;

-- ------------------------------------------------------------------------------
-- 1. PRE-MIGRATION CHECKS (Read-Only)
-- ------------------------------------------------------------------------------
-- 1a. Confirm active schema and server version
SELECT VERSION() AS mysql_version, DATABASE() AS active_database;

-- 1b. Confirm row counts before migration
SELECT COUNT(*) AS total_exams_before FROM `exams`;

-- 1c. Check for records that violate `check_exam_type_course` (MUST be 0)
SELECT COUNT(*) AS conflicting_course_exams
FROM `exams`
WHERE `exam_type` = 'course_exam' AND `course_id` IS NULL;

-- 1d. Check for orphaned `course_id` values not in `courses` (MUST be 0)
SELECT COUNT(*) AS orphaned_course_references
FROM `exams` e
LEFT JOIN `courses` c ON e.`course_id` = c.`id`
WHERE e.`course_id` IS NOT NULL AND c.`id` IS NULL;

-- 1e. Inspect current `exams.course_id` FK rule and CHECK constraints
SELECT rc.CONSTRAINT_NAME, rc.UPDATE_RULE, rc.DELETE_RULE
FROM `INFORMATION_SCHEMA`.`REFERENTIAL_CONSTRAINTS` rc
WHERE rc.CONSTRAINT_SCHEMA = DATABASE()
  AND rc.TABLE_NAME = 'exams'
  AND rc.CONSTRAINT_NAME = 'exams_course_id_courses_id_fk';

SELECT tc.CONSTRAINT_NAME, cc.CHECK_CLAUSE
FROM `INFORMATION_SCHEMA`.`CHECK_CONSTRAINTS` cc
JOIN `INFORMATION_SCHEMA`.`TABLE_CONSTRAINTS` tc
  ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
 AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
WHERE cc.CONSTRAINT_SCHEMA = DATABASE()
  AND tc.TABLE_NAME = 'exams'
ORDER BY tc.CONSTRAINT_NAME;

-- ------------------------------------------------------------------------------
-- 2. FORWARD MIGRATION (DDL — implicit commit in MySQL 8.4)
--    Order is critical:
--      1. Drop the ON DELETE SET NULL FK first (MySQL 8.4 forbids adding
--         `check_exam_type_course` while `course_id` participates in SET NULL).
--      2. Re-add `exams_course_id_courses_id_fk` with ON DELETE RESTRICT.
--      3. Add `check_exam_type_course` CHECK constraint.
-- ------------------------------------------------------------------------------
ALTER TABLE `exams`
  DROP FOREIGN KEY `exams_course_id_courses_id_fk`;

ALTER TABLE `exams`
  ADD CONSTRAINT `exams_course_id_courses_id_fk`
    FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`)
    ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE `exams`
  ADD CONSTRAINT `check_exam_type_course`
    CHECK ((`exam_type` = 'course_exam' AND `course_id` IS NOT NULL) OR (`exam_type` = 'exit_exam'));

-- ------------------------------------------------------------------------------
-- 3. POST-MIGRATION VERIFICATION
-- ------------------------------------------------------------------------------
-- 3a. Confirm row count preserved
SELECT COUNT(*) AS total_exams_after FROM `exams`;

-- 3b. Confirm FK is ON DELETE RESTRICT (expect 13 total FKs across exitexam_prep)
SELECT COUNT(*) AS total_foreign_keys
FROM `INFORMATION_SCHEMA`.`REFERENTIAL_CONSTRAINTS`
WHERE CONSTRAINT_SCHEMA = DATABASE();

SELECT rc.CONSTRAINT_NAME, rc.UPDATE_RULE, rc.DELETE_RULE
FROM `INFORMATION_SCHEMA`.`REFERENTIAL_CONSTRAINTS` rc
WHERE rc.CONSTRAINT_SCHEMA = DATABASE()
  AND rc.TABLE_NAME = 'exams'
  AND rc.CONSTRAINT_NAME = 'exams_course_id_courses_id_fk';

-- 3c. Confirm CHECK constraint exists (expect 10 total CHECK constraints across exitexam_prep)
SELECT COUNT(*) AS total_check_constraints
FROM `INFORMATION_SCHEMA`.`CHECK_CONSTRAINTS`
WHERE CONSTRAINT_SCHEMA = DATABASE();

SELECT tc.CONSTRAINT_NAME, cc.CHECK_CLAUSE
FROM `INFORMATION_SCHEMA`.`CHECK_CONSTRAINTS` cc
JOIN `INFORMATION_SCHEMA`.`TABLE_CONSTRAINTS` tc
  ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
 AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
WHERE cc.CONSTRAINT_SCHEMA = DATABASE()
  AND tc.TABLE_NAME = 'exams'
  AND tc.CONSTRAINT_NAME = 'check_exam_type_course';

-- 3d. Inspect resulting table DDL
SHOW CREATE TABLE `exams`;

-- ------------------------------------------------------------------------------
-- 4. ROLLBACK STRATEGY (Run ONLY if reverting this synchronization)
--    Order is critical:
--      1. Drop `check_exam_type_course` BEFORE restoring ON DELETE SET NULL,
--         otherwise MySQL 8.4 rejects ON DELETE SET NULL on `course_id`.
--      2. Drop ON DELETE RESTRICT FK and restore ON DELETE SET NULL FK.
--    Fallback: If data/schema recovery beyond constraints is needed, restore
--    from the verified timestamped `mysqldump` backup created in Phase B3.2.
-- ------------------------------------------------------------------------------
/*
USE `exitexam_prep`;

ALTER TABLE `exams`
  DROP CHECK `check_exam_type_course`;

ALTER TABLE `exams`
  DROP FOREIGN KEY `exams_course_id_courses_id_fk`;

ALTER TABLE `exams`
  ADD CONSTRAINT `exams_course_id_courses_id_fk`
    FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`)
    ON DELETE SET NULL ON UPDATE NO ACTION;

SHOW CREATE TABLE `exams`;
*/
