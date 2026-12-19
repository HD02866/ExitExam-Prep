import { desc } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { adminActivityLogs } from '@/db/schema/mysql/audit';
import { sanitizeDetails } from '@/lib/activity-logger';
import { requireAdmin } from '@/lib/auth-helpers';
import { mapAdminActivityLogRow } from '@/lib/db/mappers';
import { ActivityLogsClient } from './ActivityLogsClient';
import type { AdminActivityLog, Json } from '@/types/database.types';

export const dynamic = 'force-dynamic';

export default async function AdminActivityLogsPage() {
  await requireAdmin();

  const logRows = await mysqlDb
    .select()
    .from(adminActivityLogs)
    .orderBy(desc(adminActivityLogs.createdAt), desc(adminActivityLogs.id))
    .limit(100);

  const logs: AdminActivityLog[] = logRows.map((row) => {
    const mapped = mapAdminActivityLogRow(row);
    const safeDetails: Json =
      mapped.details && typeof mapped.details === 'object' && !Array.isArray(mapped.details)
        ? (sanitizeDetails(mapped.details as Record<string, unknown>) as Json)
        : mapped.details;

    return {
      ...mapped,
      details: safeDetails,
    };
  });

  return <ActivityLogsClient logs={logs} />;
}
