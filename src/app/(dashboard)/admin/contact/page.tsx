import { desc } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { contactSubmissions } from '@/db/schema/mysql/contact';
import { requireAdmin } from '@/lib/auth-helpers';
import { ContactSubmissionsClient } from '@/components/contact/ContactSubmissionsClient';
import type { ContactSubmissionDTO } from '@/actions/contact';

export const dynamic = 'force-dynamic';

export default async function AdminContactSubmissionsPage() {
  await requireAdmin();

  const rows = await mysqlDb
    .select()
    .from(contactSubmissions)
    .orderBy(desc(contactSubmissions.createdAt))
    .limit(500);

  const initialSubmissions: ContactSubmissionDTO[] = rows.map((row) => ({
    id: row.id,
    fullName: row.fullName,
    email: row.email,
    subject: row.subject,
    message: row.message,
    status: row.status,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  }));

  return <ContactSubmissionsClient initialSubmissions={initialSubmissions} />;
}
