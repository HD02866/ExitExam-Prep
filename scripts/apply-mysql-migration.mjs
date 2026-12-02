// Phase B3 — Apply MySQL migration (only on empty database)
import { readFileSync } from 'fs';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';

config({ path: '.env.local' });

const url = process.env.MYSQL_DATABASE_URL;
if (!url) { console.error('❌ MYSQL_DATABASE_URL not set'); process.exit(1); }

const conn = await createConnection(url);

// Safety check: abort if tables already exist
const [tables] = await conn.query('SHOW TABLES');
if (tables.length > 0) {
  console.error(`❌ STOP — ${tables.length} table(s) already exist. Migration not applied.`);
  await conn.end();
  process.exit(2);
}
console.log('✅ Database is empty — proceeding with migration');

const sql = readFileSync('./drizzle/mysql/0000_fresh_preak.sql', 'utf8');
const statements = sql
  .split(/-->\s*statement-breakpoint/g)
  .map(s => s.trim())
  .filter(Boolean);

console.log(`📄 Statements to execute: ${statements.length}`);

let executed = 0;
let failed = 0;
for (const stmt of statements) {
  try {
    await conn.query(stmt);
    executed++;
  } catch (err) {
    console.error(`❌ Statement ${executed + 1} failed: ${err.message}`);
    console.error(`   SQL preview: ${stmt.slice(0, 120)}`);
    failed++;
  }
}

console.log(`\n✅ Executed : ${executed}`);
if (failed > 0) {
  console.log(`❌ Failed   : ${failed}`);
  await conn.end();
  process.exit(1);
}

// Verify table count
const [finalTables] = await conn.query('SHOW TABLES');
console.log(`✅ Tables created: ${finalTables.length}`);
finalTables.forEach(t => console.log(`   • ${Object.values(t)[0]}`));

await conn.end();
console.log('\n✅ Migration applied successfully');
