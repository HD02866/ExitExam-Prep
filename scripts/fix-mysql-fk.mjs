// Phase B3 — Fix missing FK: drop conflicting CHECK, add exams_course_id FK
// MySQL 8.4 bug: a column used in CHECK with SET NULL FK referential action is rejected.
// Resolution: drop check_exam_type_course (enforce at app layer), add the FK.
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';

config({ path: '.env.local' });
const conn = await createConnection(process.env.MYSQL_DATABASE_URL);

// 1. Verify current state: check that check_exam_type_course exists
const [checks] = await conn.query(`
  SELECT CONSTRAINT_NAME, CHECK_CLAUSE 
  FROM INFORMATION_SCHEMA.CHECK_CONSTRAINTS 
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'check_exam_type_course'
`);
console.log('check_exam_type_course exists:', checks.length > 0);

// 2. Verify the FK is missing
const [fks] = await conn.query(`
  SELECT CONSTRAINT_NAME FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE 
  WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'exams_course_id_courses_id_fk'
`);
console.log('exams_course_id FK already exists:', fks.length > 0);
if (fks.length > 0) {
  console.log('Nothing to do — FK already present');
  await conn.end();
  process.exit(0);
}

// 3. Drop the conflicting CHECK constraint
try {
  await conn.query('ALTER TABLE `exams` DROP CHECK `check_exam_type_course`');
  console.log('✅ Dropped CHECK check_exam_type_course (enforced at application layer instead)');
} catch (err) {
  console.error('❌ Could not drop check_exam_type_course:', err.message);
  // Continue anyway — it may already be absent
}

// 4. Add the FK
try {
  await conn.query(`
    ALTER TABLE \`exams\` 
    ADD CONSTRAINT \`exams_course_id_courses_id_fk\` 
    FOREIGN KEY (\`course_id\`) REFERENCES \`courses\`(\`id\`) ON DELETE SET NULL ON UPDATE NO ACTION
  `);
  console.log('✅ Added FK exams_course_id_courses_id_fk (course_id → courses.id ON DELETE SET NULL)');
} catch (err) {
  console.error('❌ Failed to add FK:', err.message);
  await conn.end();
  process.exit(1);
}

// 5. Confirm FK count now = 13
const [allFks] = await conn.query(`
  SELECT TABLE_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME 
  FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE 
  WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
`);
console.log(`\n✅ Total FKs now: ${allFks.length}`);
allFks.forEach(r => console.log(`   • ${r.TABLE_NAME} → ${r.REFERENCED_TABLE_NAME} (${r.CONSTRAINT_NAME})`));

await conn.end();
process.exit(allFks.length === 13 ? 0 : 1);
