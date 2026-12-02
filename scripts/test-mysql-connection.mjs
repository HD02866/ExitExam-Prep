// Phase B3 — MySQL connection test + pre-migration safety check
import { readFileSync } from 'fs';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';

config({ path: '.env.local' });

const url = process.env.MYSQL_DATABASE_URL;
if (!url) {
  console.error('❌ MYSQL_DATABASE_URL is not set in .env.local');
  process.exit(1);
}
console.log('✅ MYSQL_DATABASE_URL is configured (value hidden)');

let conn;
try {
  conn = await createConnection(url);
  console.log('✅ MySQL connection established');
} catch (err) {
  console.error('❌ Connection failed:', err.message);
  process.exit(1);
}

// Server info
const [[infoRow]] = await conn.query('SELECT VERSION() AS version, DATABASE() AS db');
console.log(`✅ Server version : ${infoRow.version}`);
console.log(`✅ Active database: ${infoRow.db}`);

// Pre-migration safety check
const [tables] = await conn.query('SHOW TABLES');
console.log(`\n📋 Existing table count: ${tables.length}`);

if (tables.length > 0) {
  console.log('\n⚠️  STOP — tables already exist:');
  tables.forEach(t => {
    const name = Object.values(t)[0];
    console.log(`   • ${name}`);
  });
  console.log('\nPhase B3: Migration NOT applied. Report to user.');
  await conn.end();
  process.exit(2);
}

console.log('✅ Database is empty — safe to apply migration\n');
await conn.end();
process.exit(0);
