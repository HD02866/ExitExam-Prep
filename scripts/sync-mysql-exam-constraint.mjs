// Phase B3.1 — Non-destructive sync of live exitexam_prep.exams to match repaired baseline
// Replaces ON DELETE SET NULL FK with ON DELETE RESTRICT + restores CHECK check_exam_type_course
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';

config({ path: '.env.local' });

const conn = await createConnection(process.env.MYSQL_DATABASE_URL);

try {
  // 1. Inspect existing exams count and invalid rows
  const [[{ total }]] = await conn.query('SELECT COUNT(*) AS total FROM `exams`');
  const [[{ invalid }]] = await conn.query(
    "SELECT COUNT(*) AS invalid FROM `exams` WHERE `exam_type` = 'course_exam' AND `course_id` IS NULL"
  );
  console.log(`Live exams rows: ${total} (invalid course_exam w/ NULL course_id: ${invalid})`);
  if (Number(invalid) > 0) {
    console.error('❌ Cannot add check_exam_type_course: invalid rows exist.');
    process.exit(1);
  }

  // 2. Inspect current FK delete rule
  const [fkMeta] = await conn.query(`
    SELECT CONSTRAINT_NAME, DELETE_RULE
    FROM INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE()
      AND TABLE_NAME = 'exams'
      AND CONSTRAINT_NAME = 'exams_course_id_courses_id_fk'
  `);
  console.log('Current FK state:', fkMeta);

  if (fkMeta.length > 0 && fkMeta[0].DELETE_RULE !== 'RESTRICT') {
    await conn.query('ALTER TABLE `exams` DROP FOREIGN KEY `exams_course_id_courses_id_fk`');
    console.log('✅ Dropped old ON DELETE SET NULL FK exams_course_id_courses_id_fk');
  }

  // 3. Add check_exam_type_course if missing
  const [checks] = await conn.query(`
    SELECT CONSTRAINT_NAME FROM INFORMATION_SCHEMA.CHECK_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'check_exam_type_course'
  `);
  if (checks.length === 0) {
    await conn.query(`
      ALTER TABLE \`exams\`
      ADD CONSTRAINT \`check_exam_type_course\`
      CHECK ((\`exam_type\` = 'course_exam' AND \`course_id\` IS NOT NULL) OR (\`exam_type\` = 'exit_exam'))
    `);
    console.log('✅ Added CHECK constraint check_exam_type_course');
  } else {
    console.log('ℹ️ check_exam_type_course already exists');
  }

  // 4. Re-add FK with ON DELETE RESTRICT if missing
  const [fkAfter] = await conn.query(`
    SELECT CONSTRAINT_NAME, DELETE_RULE
    FROM INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA = DATABASE()
      AND TABLE_NAME = 'exams'
      AND CONSTRAINT_NAME = 'exams_course_id_courses_id_fk'
  `);
  if (fkAfter.length === 0) {
    await conn.query(`
      ALTER TABLE \`exams\`
      ADD CONSTRAINT \`exams_course_id_courses_id_fk\`
      FOREIGN KEY (\`course_id\`) REFERENCES \`courses\`(\`id\`)
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    console.log('✅ Added FK exams_course_id_courses_id_fk (ON DELETE RESTRICT)');
  }

  // 5. Verify final live state
  const [[createExams]] = await conn.query('SHOW CREATE TABLE `exams`');
  console.log('\n[SHOW CREATE TABLE exams]');
  console.log(createExams['Create Table']);
} finally {
  await conn.end();
}
