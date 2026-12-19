import { redirect } from 'next/navigation';
import { asc, eq } from 'drizzle-orm';
import { getCurrentProfile } from '@/lib/auth-helpers';
import { mysqlDb } from '@/db/mysql';
import { departments } from '@/db/schema/mysql/academic';
import type { Department } from '@/types/database.types';
import { RegisterForm } from './RegisterForm';

export const dynamic = 'force-dynamic';

export default async function RegisterPage() {
  const profile = await getCurrentProfile();
  if (profile && profile.account_status === 'active') {
    redirect(`/${profile.role}`);
  }

  let activeDepartments: Department[] = [];
  try {
    const rows = await mysqlDb
      .select()
      .from(departments)
      .where(eq(departments.isActive, true))
      .orderBy(asc(departments.name));

    activeDepartments = rows.map((row) => ({
      id: row.id,
      name: row.name,
      code: row.code,
      description: row.description ?? null,
      is_active: row.isActive,
      created_at: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      updated_at: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    }));
  } catch {
    activeDepartments = [];
  }

  return <RegisterForm departments={activeDepartments} />;
}
