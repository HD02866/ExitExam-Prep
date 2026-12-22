import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config({ path: '.env.local' });
dotenv.config();

const databaseUrl =
  process.env.MYSQL_DATABASE_URL ||
  (process.env.DATABASE_URL?.startsWith('mysql://')
    ? process.env.DATABASE_URL
    : undefined);

if (!databaseUrl) {
  throw new Error(
    'Drizzle MySQL configuration missing: set MYSQL_DATABASE_URL in .env.local.'
  );
}

export default defineConfig({
  schema: './src/db/schema/mysql/index.ts',
  out: './drizzle/mysql',
  dialect: 'mysql',
  dbCredentials: {
    url: databaseUrl,
  },
  verbose: true,
  strict: true,
});
