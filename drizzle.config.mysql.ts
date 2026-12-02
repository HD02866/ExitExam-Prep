import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config({ path: '.env.local' });
dotenv.config();

export default defineConfig({
  schema: './src/db/schema/mysql/index.ts',
  out: './drizzle/mysql',
  dialect: 'mysql',
  dbCredentials: {
    url:
      process.env.MYSQL_DATABASE_URL ||
      'mysql://exitexam_user:placeholder_password@localhost:3306/exitexam_prep',
  },
  verbose: true,
  strict: true,
});
