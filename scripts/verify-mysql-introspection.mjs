// Phase B3 — Verify MySQL schema introspection (tables, FKs, indexes, check constraints, generated columns)
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';

config({ path: '.env.local' });

const targetDb = process.argv[2];
const rawUrl = process.env.MYSQL_DATABASE_URL;
const url = targetDb ? (() => { const u = new URL(rawUrl); u.pathname = `/${targetDb}`; return u.toString(); })() : rawUrl;
const conn = await createConnection({ uri: url, connectTimeout: 30000 });

const [[meta]] = await conn.query('SELECT VERSION() AS version, DATABASE() AS db');
console.log(`Server: ${meta.version} | Database: ${meta.db}`);

// 1. Tables
const [tables] = await conn.query('SHOW TABLES');
console.log(`\n[Tables] Count: ${tables.length}`);
tables.forEach((t) => console.log(`  - ${Object.values(t)[0]}`));

// 2. Foreign Keys
const [fks] = await conn.query(`
  SELECT k.TABLE_NAME, k.COLUMN_NAME, k.CONSTRAINT_NAME, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, rc.DELETE_RULE
  FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE k
  JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS rc
    ON k.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA
    AND k.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
  WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME IS NOT NULL
  ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME
`);
console.log(`\n[Foreign Keys] Count: ${fks.length}`);
fks.forEach((r) =>
  console.log(`  - ${r.TABLE_NAME}.${r.COLUMN_NAME} -> ${r.REFERENCED_TABLE_NAME}.${r.REFERENCED_COLUMN_NAME} (${r.CONSTRAINT_NAME}, ON DELETE ${r.DELETE_RULE})`)
);

// 3. Indexes
const [indexes] = await conn.query(`
  SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME, NON_UNIQUE, SEQ_IN_INDEX
  FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
  ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
`);
console.log(`\n[Indexes] Row entries: ${indexes.length}`);
const idxSummary = new Map();
for (const idx of indexes) {
  const key = `${idx.TABLE_NAME}.${idx.INDEX_NAME} (${idx.NON_UNIQUE === 0 ? 'UNIQUE' : 'INDEX'})`;
  if (!idxSummary.has(key)) idxSummary.set(key, []);
  idxSummary.get(key).push(idx.COLUMN_NAME);
}
for (const [k, cols] of idxSummary) {
  console.log(`  - ${k}: (${cols.join(', ')})`);
}

// 4. Check Constraints
const [checks] = await conn.query(`
  SELECT tc.TABLE_NAME, cc.CONSTRAINT_NAME, cc.CHECK_CLAUSE
  FROM INFORMATION_SCHEMA.CHECK_CONSTRAINTS cc
  JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
    ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
    AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
  WHERE cc.CONSTRAINT_SCHEMA = DATABASE()
  ORDER BY tc.TABLE_NAME, cc.CONSTRAINT_NAME
`);
console.log(`\n[Check Constraints] Count: ${checks.length}`);
checks.forEach((c) => console.log(`  - ${c.TABLE_NAME}.${c.CONSTRAINT_NAME}: ${c.CHECK_CLAUSE}`));

// 5. SHOW CREATE TABLE question_options
const [[createQO]] = await conn.query('SHOW CREATE TABLE `question_options`');
console.log('\n[SHOW CREATE TABLE question_options]');
console.log(createQO['Create Table']);

await conn.end();
