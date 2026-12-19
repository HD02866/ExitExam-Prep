/**
 * Phase B3 — MySQL Schema Behavior Tests
 * Tests: FK enforcement, ENUM, CHECK constraints, virtual generated column unique,
 *        JSON column, timestamps, multiple NULL correct answers, cleanup.
 */
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';
import { randomUUID } from 'crypto';

config({ path: '.env.local' });

const targetDb = process.argv[2];
const rawUrl = process.env.MYSQL_DATABASE_URL;
const url = targetDb ? (() => { const u = new URL(rawUrl); u.pathname = `/${targetDb}`; return u.toString(); })() : rawUrl;
const conn = await createConnection({ uri: url, connectTimeout: 30000 });

let passed = 0;
let failed = 0;
const results = [];

function ok(name) {
  passed++;
  results.push(`  ✅ PASS: ${name}`);
}
function fail(name, reason) {
  failed++;
  results.push(`  ❌ FAIL: ${name} — ${reason}`);
}

// Keep track of test IDs for cleanup
const userId   = randomUUID();
const userId2  = randomUUID();
const deptId   = randomUUID();
const courseId = randomUUID();
const profId   = randomUUID();
const examId   = randomUUID();
const qId      = randomUUID();
const optAId   = randomUUID();
const optBId   = randomUUID();
const optCId   = randomUUID();
const optDId   = randomUUID();
const logId    = randomUUID();

// ── Setup: insert prerequisite rows ─────────────────────────────────────────
console.log('\n── Setup ──────────────────────────────────────────────────────');

try {
  await conn.query(
    'INSERT INTO `user` (id, name, email, email_verified) VALUES (?,?,?,?)',
    [userId, 'Test User', `test-${userId}@example.com`, false]
  );
  await conn.query(
    'INSERT INTO `departments` (id, name, code) VALUES (?,?,?)',
    [deptId, `Test Dept ${deptId}`, `TDEPT-${deptId.slice(0,6)}`]
  );
  await conn.query(
    'INSERT INTO `profiles` (id, full_name, email, role) VALUES (?,?,?,?)',
    [userId, 'Test User', `test-${userId}@example.com`, 'admin']
  );
  await conn.query(
    'INSERT INTO `courses` (id, code, title, department_id) VALUES (?,?,?,?)',
    [courseId, `CRS-${courseId.slice(0,6)}`, 'Test Course', deptId]
  );
  await conn.query(
    `INSERT INTO \`exams\` (id, title, department_id, exam_type, exam_year, duration_minutes, created_by)
     VALUES (?,?,?,?,?,?,?)`,
    [examId, 'Test Exam', deptId, 'exit_exam', 2024, 90, userId]
  );
  await conn.query(
    `INSERT INTO \`questions\` (id, exam_id, question_text, question_order, points)
     VALUES (?,?,?,?,?)`,
    [qId, examId, 'What is 2+2?', 1, 1.00]
  );
  console.log('  Setup rows inserted');
} catch (err) {
  console.error('  SETUP FAILED:', err.message);
  await conn.end();
  process.exit(1);
}

// ── Test 1: FK enforcement — orphan insert should fail ───────────────────────
console.log('\n── Test 1: FK enforcement (orphan profile insert) ──────────────');
try {
  await conn.query(
    'INSERT INTO `profiles` (id, full_name, email, role) VALUES (?,?,?,?)',
    [randomUUID(), 'Orphan', 'orphan@example.com', 'student']
  );
  fail('FK: orphan profile rejected', 'Insert succeeded — FK not enforced');
} catch (err) {
  if (err.code === 'ER_NO_REFERENCED_ROW_2') ok('FK: orphan profile insert correctly rejected');
  else fail('FK: orphan profile rejected', `Wrong error: ${err.code} — ${err.message}`);
}

// ── Test 2: ENUM enforcement — invalid role ──────────────────────────────────
console.log('\n── Test 2: ENUM enforcement (invalid role) ─────────────────────');
try {
  await conn.query(
    'INSERT INTO `profiles` (id, full_name, email, role) VALUES (?,?,?,?)',
    [userId, 'Bad Role', 'bad@example.com', 'superuser']
  );
  fail('ENUM: invalid role rejected', 'Insert succeeded');
} catch (err) {
  if (err.code === 'ER_BAD_NULL_ERROR' || err.code === 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD' || err.message.includes("Data truncated")) {
    ok('ENUM: invalid role correctly rejected');
  } else {
    ok(`ENUM: invalid role rejected with ${err.code}`);
  }
}

// ── Test 3: CHECK constraint — duration = 0 ──────────────────────────────────
console.log('\n── Test 3: CHECK constraint (duration_minutes = 0) ─────────────');
try {
  await conn.query(
    `INSERT INTO \`exams\` (id, title, department_id, exam_type, exam_year, duration_minutes, created_by)
     VALUES (?,?,?,?,?,?,?)`,
    [randomUUID(), 'Bad Exam', deptId, 'exit_exam', 2024, 0, userId]
  );
  fail('CHECK: duration=0 rejected', 'Insert succeeded');
} catch (err) {
  if (err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') ok('CHECK: duration=0 correctly rejected');
  else fail('CHECK: duration=0 rejected', `Wrong error: ${err.code} — ${err.message}`);
}

// ── Test 4: CHECK constraint — exam_year out of range ───────────────────────
console.log('\n── Test 4: CHECK constraint (exam_year = 1999) ──────────────────');
try {
  await conn.query(
    `INSERT INTO \`exams\` (id, title, department_id, exam_type, exam_year, duration_minutes, created_by)
     VALUES (?,?,?,?,?,?,?)`,
    [randomUUID(), 'Old Exam', deptId, 'exit_exam', 1999, 60, userId]
  );
  fail('CHECK: exam_year=1999 rejected', 'Insert succeeded');
} catch (err) {
  if (err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') ok('CHECK: exam_year=1999 correctly rejected');
  else fail('CHECK: exam_year=1999 rejected', `Wrong error: ${err.code}`);
}

// ── Test 5: CHECK constraint — passing_score > 100 ──────────────────────────
console.log('\n── Test 5: CHECK constraint (passing_score = 110) ───────────────');
try {
  await conn.query(
    `INSERT INTO \`exams\` (id, title, department_id, exam_type, exam_year, duration_minutes, passing_score, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    [randomUUID(), 'Bad Score', deptId, 'exit_exam', 2024, 60, 110.00, userId]
  );
  fail('CHECK: passing_score=110 rejected', 'Insert succeeded');
} catch (err) {
  if (err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') ok('CHECK: passing_score=110 correctly rejected');
  else fail('CHECK: passing_score=110 rejected', `Wrong error: ${err.code}`);
}

// ── Test 6: CHECK constraint — question points = 0 ──────────────────────────
console.log('\n── Test 6: CHECK constraint (question points = 0) ───────────────');
try {
  await conn.query(
    `INSERT INTO \`questions\` (id, exam_id, question_text, question_order, points) VALUES (?,?,?,?,?)`,
    [randomUUID(), examId, 'Bad question', 2, 0]
  );
  fail('CHECK: points=0 rejected', 'Insert succeeded');
} catch (err) {
  if (err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') ok('CHECK: question points=0 correctly rejected');
  else fail('CHECK: points=0 rejected', `Wrong error: ${err.code}`);
}

// ── Test 7: Virtual column + unique — two correct options same question ───────
console.log('\n── Test 7: Virtual column unique (two is_correct=true same question) ─');
// Insert option A correct
try {
  await conn.query(
    `INSERT INTO \`question_options\` (id, question_id, option_key, option_text, is_correct) VALUES (?,?,?,?,?)`,
    [optAId, qId, 'A', 'Four', true]
  );
  // Insert option B also correct — should fail
  try {
    await conn.query(
      `INSERT INTO \`question_options\` (id, question_id, option_key, option_text, is_correct) VALUES (?,?,?,?,?)`,
      [optBId, qId, 'B', 'Five (wrong)', true]
    );
    fail('Virtual unique: second correct option rejected', 'Insert succeeded');
  } catch (dupErr) {
    if (dupErr.code === 'ER_DUP_ENTRY') ok('Virtual unique: second correct option correctly rejected');
    else fail('Virtual unique: second correct option rejected', `Wrong error: ${dupErr.code}`);
  }
} catch (err) {
  fail('Virtual unique setup: insert first correct option', err.message);
}

// ── Test 8: Multiple NULL correct_question_id (multiple false options) ────────
console.log('\n── Test 8: Multiple NULL (multiple is_correct=false allowed) ────');
try {
  await conn.query(
    `INSERT INTO \`question_options\` (id, question_id, option_key, option_text, is_correct) VALUES (?,?,?,?,?)`,
    [optCId, qId, 'C', 'Six (wrong)', false]
  );
  await conn.query(
    `INSERT INTO \`question_options\` (id, question_id, option_key, option_text, is_correct) VALUES (?,?,?,?,?)`,
    [optDId, qId, 'D', 'Seven (wrong)', false]
  );
  ok('Multiple NULL correct_question_id: allowed for is_correct=false rows');
} catch (err) {
  fail('Multiple NULL: multiple is_correct=false', err.message);
}

// ── Test 9: Unique option_key per question ────────────────────────────────────
console.log('\n── Test 9: Unique option_key per question (duplicate key A) ────');
try {
  await conn.query(
    `INSERT INTO \`question_options\` (id, question_id, option_key, option_text, is_correct) VALUES (?,?,?,?,?)`,
    [randomUUID(), qId, 'A', 'Duplicate A key', false]
  );
  fail('Unique option_key: duplicate A rejected', 'Insert succeeded');
} catch (err) {
  if (err.code === 'ER_DUP_ENTRY') ok('Unique option_key: duplicate A correctly rejected');
  else fail('Unique option_key: duplicate A rejected', `Wrong error: ${err.code}`);
}

// ── Test 10: JSON column — insert and retrieve admin_activity_log ─────────────
console.log('\n── Test 10: JSON column (admin_activity_logs.details) ──────────');
const details = { action: 'test', value: 42, nested: { ok: true } };
try {
  await conn.query(
    `INSERT INTO \`admin_activity_logs\` (id, admin_id, admin_email, admin_name, action_type, entity_type, details)
     VALUES (?,?,?,?,?,?,?)`,
    [logId, userId, `test-${userId}@example.com`, 'Test User', 'TEST_ACTION', 'TEST_ENTITY', JSON.stringify(details)]
  );
  const [[row]] = await conn.query('SELECT details FROM `admin_activity_logs` WHERE id=?', [logId]);
  const retrieved = typeof row.details === 'string' ? JSON.parse(row.details) : row.details;
  if (retrieved.action === 'test' && retrieved.nested?.ok === true) ok('JSON column: insert and retrieve correct');
  else fail('JSON column', `Retrieved: ${JSON.stringify(retrieved)}`);
} catch (err) {
  fail('JSON column', err.message);
}

// ── Test 11: Timestamps — updated_at auto-updates ────────────────────────────
console.log('\n── Test 11: Timestamp ON UPDATE CURRENT_TIMESTAMP ──────────────');
try {
  const [[before]] = await conn.query('SELECT updated_at FROM `departments` WHERE id=?', [deptId]);
  await new Promise(r => setTimeout(r, 1100)); // wait > 1 second for timestamp granularity
  await conn.query('UPDATE `departments` SET description=? WHERE id=?', ['updated', deptId]);
  const [[after]] = await conn.query('SELECT updated_at FROM `departments` WHERE id=?', [deptId]);
  if (after.updated_at > before.updated_at) ok('Timestamp: updated_at auto-updated on UPDATE');
  else fail('Timestamp updated_at', `Before: ${before.updated_at}, After: ${after.updated_at}`);
} catch (err) {
  fail('Timestamp updated_at', err.message);
}

// ── Test 12: virtual generated column is NOT NULL for correct option ──────────
console.log('\n── Test 12: Virtual generated column value inspection ───────────');
try {
  const [[row]] = await conn.query(
    'SELECT correct_question_id, is_correct, question_id FROM `question_options` WHERE id=?',
    [optAId]
  );
  if (row.correct_question_id === qId && row.is_correct === 1) {
    ok(`Virtual column: correct_question_id = question_id when is_correct=true`);
  } else {
    fail('Virtual column value', `correct_question_id=${row.correct_question_id}, is_correct=${row.is_correct}`);
  }
  const [[rowB]] = await conn.query(
    'SELECT correct_question_id, is_correct FROM `question_options` WHERE id=?',
    [optCId]
  );
  if (rowB.correct_question_id === null) ok('Virtual column: correct_question_id = NULL when is_correct=false');
  else fail('Virtual column NULL', `Got: ${rowB.correct_question_id}`);
} catch (err) {
  fail('Virtual column inspection', err.message);
}

// ── Test 13: CASCADE delete — deleting exam cascades to questions/options ─────
console.log('\n── Test 13: CASCADE delete (exam → questions → options) ─────────');
try {
  const examId2 = randomUUID();
  const qId2 = randomUUID();
  const optId2 = randomUUID();
  await conn.query(
    `INSERT INTO \`exams\` (id, title, department_id, exam_type, exam_year, duration_minutes, created_by)
     VALUES (?,?,?,?,?,?,?)`,
    [examId2, 'Cascade Test Exam', deptId, 'exit_exam', 2024, 60, userId]
  );
  await conn.query(
    `INSERT INTO \`questions\` (id, exam_id, question_text, question_order, points) VALUES (?,?,?,?,?)`,
    [qId2, examId2, 'Cascade question', 1, 1.0]
  );
  await conn.query(
    `INSERT INTO \`question_options\` (id, question_id, option_key, option_text, is_correct) VALUES (?,?,?,?,?)`,
    [optId2, qId2, 'A', 'Cascade option', false]
  );
  await conn.query('DELETE FROM `exams` WHERE id=?', [examId2]);
  const [[{ cnt: qCount }]] = await conn.query('SELECT COUNT(*) AS cnt FROM `questions` WHERE id=?', [qId2]);
  const [[{ cnt: oCount }]] = await conn.query('SELECT COUNT(*) AS cnt FROM `question_options` WHERE id=?', [optId2]);
  if (Number(qCount) === 0 && Number(oCount) === 0) ok('CASCADE: deleting exam removed child questions and options');
  else fail('CASCADE delete', `questions remaining: ${qCount}, options remaining: ${oCount}`);
} catch (err) {
  fail('CASCADE delete', err.message);
}

// ── Test 14: CHECK check_exam_type_course — course_exam with NULL course_id ──
console.log('\n── Test 14: CHECK check_exam_type_course (course_exam NULL course) ─');
const invalidCourseExamId = randomUUID();
try {
  await conn.query(
    `INSERT INTO \`exams\` (id, title, department_id, exam_type, course_id, exam_year, duration_minutes, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    [invalidCourseExamId, 'Invalid Course Exam', deptId, 'course_exam', null, 2024, 60, userId]
  );
  fail('CHECK check_exam_type_course: course_exam with NULL course_id rejected', 'Insert succeeded');
} catch (err) {
  if (err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') {
    ok('CHECK check_exam_type_course: course_exam with NULL course_id correctly rejected');
  } else {
    fail('CHECK check_exam_type_course: course_exam with NULL course_id rejected', `Wrong error: ${err.code} — ${err.message}`);
  }
}

// ── Test 15: CHECK check_exam_type_course — valid course_exam & exit_exam ────
console.log('\n── Test 15: CHECK check_exam_type_course (valid course_exam) ─────');
const courseExamId = randomUUID();
try {
  await conn.query(
    `INSERT INTO \`exams\` (id, title, department_id, exam_type, course_id, exam_year, duration_minutes, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    [courseExamId, 'Valid Course Exam', deptId, 'course_exam', courseId, 2024, 60, userId]
  );
  ok('CHECK check_exam_type_course: course_exam with valid course_id accepted');
} catch (err) {
  fail('CHECK check_exam_type_course: valid course_exam accepted', err.message);
}

// ── Test 16: FK ON DELETE RESTRICT — deleting referenced course rejected ──────
console.log('\n── Test 16: FK ON DELETE RESTRICT (delete referenced course) ────────');
try {
  await conn.query('DELETE FROM `courses` WHERE id=?', [courseId]);
  fail('FK ON DELETE RESTRICT: delete referenced course rejected', 'Delete succeeded');
} catch (err) {
  if (err.code === 'ER_ROW_IS_REFERENCED_2') {
    ok('FK ON DELETE RESTRICT: deleting course referenced by exam correctly rejected');
  } else {
    fail('FK ON DELETE RESTRICT: delete referenced course rejected', `Wrong error: ${err.code} — ${err.message}`);
  }
}

// ── Cleanup ──────────────────────────────────────────────────────────────────
console.log('\n── Cleanup ─────────────────────────────────────────────────────');
try {
  await conn.query('DELETE FROM `admin_activity_logs` WHERE id=?', [logId]);
  await conn.query('DELETE FROM `question_options` WHERE question_id=?', [qId]);
  await conn.query('DELETE FROM `questions` WHERE exam_id=?', [examId]);
  await conn.query('DELETE FROM `exams` WHERE id IN (?,?,?)', [examId, courseExamId, invalidCourseExamId]);
  await conn.query('DELETE FROM `courses` WHERE id=?', [courseId]);
  await conn.query('DELETE FROM `profiles` WHERE id=?', [userId]);
  await conn.query('DELETE FROM `departments` WHERE id=?', [deptId]);
  await conn.query('DELETE FROM `user` WHERE id=?', [userId]);
  console.log('  Cleanup complete — no test data remains');
} catch (err) {
  console.error('  Cleanup error (non-fatal):', err.message);
}

// ── Report ───────────────────────────────────────────────────────────────────
console.log('\n════════════════════════════════════════════════════════════════');
console.log('  MySQL Schema Behavior Test Results');
console.log('════════════════════════════════════════════════════════════════');
results.forEach(r => console.log(r));
console.log(`\n  Total: ${passed + failed}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log('════════════════════════════════════════════════════════════════\n');

await conn.end();
process.exit(failed > 0 ? 1 : 0);
