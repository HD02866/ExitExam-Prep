import Link from 'next/link';
import { notFound } from 'next/navigation';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { examAttempts, examRetakeAuthorizations } from '@/db/schema/mysql/attempts';
import { exams } from '@/db/schema/mysql/exams';
import { requireAuth } from '@/lib/auth-helpers';
import { mapExamAttemptRow, mapExamRow } from '@/lib/db/mappers';
import {
  checkStudentExamEligibility,
  syncExpiredAttemptsForStudent,
} from '@/lib/db/student-exams';
import { evaluateRetakeAuthorizationState } from '@/lib/exam-integrity';
import { ExamInstructionsClient } from './ExamInstructionsClient';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { ArrowLeft, ShieldAlert } from 'lucide-react';

export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function StudentExamInstructionsPage({ params }: PageProps) {
  const { id } = await params;
  const { profile } = await requireAuth();

  if (profile.role !== 'student') {
    return (
      <div className="max-w-xl mx-auto py-10 space-y-4">
        <Alert
          type="info"
          title="Student Account Required"
          message="Only student accounts may initiate or take published examinations."
        />
        <Link href={`/${profile.role}`}>
          <Button size="sm" variant="outline">
            Return to Dashboard
          </Button>
        </Link>
      </div>
    );
  }

  const [examExists] = await mysqlDb
    .select({ id: exams.id })
    .from(exams)
    .where(eq(exams.id, id))
    .limit(1);

  if (!examExists) {
    notFound();
  }

  await syncExpiredAttemptsForStudent(profile.id, id);

  const eligibility = await checkStudentExamEligibility(profile, id);
  if (!eligibility.eligible || !eligibility.exam || !eligibility.department) {
    return (
      <div className="max-w-xl mx-auto py-12 text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
          <ShieldAlert className="h-6 w-6" />
        </div>
        <h2 className="text-xl font-bold text-slate-900">Examination Unavailable</h2>
        <p className="text-sm text-slate-500 leading-relaxed">
          {eligibility.error || 'You are not eligible to access this examination.'}
        </p>
        <div className="pt-2">
          <Link
            href="/student/exams"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF]"
          >
            <ArrowLeft className="h-4 w-4" />
            Return to Available Examinations
          </Link>
        </div>
      </div>
    );
  }

  const [studentAttemptsRows, retakeAuthRows] = await Promise.all([
    mysqlDb
      .select()
      .from(examAttempts)
      .where(
        and(
          eq(examAttempts.studentId, profile.id),
          eq(examAttempts.examId, id)
        )
      )
      .orderBy(desc(examAttempts.attemptNumber)),
    mysqlDb
      .select({
        id: examRetakeAuthorizations.id,
        sourceAttemptId: examRetakeAuthorizations.sourceAttemptId,
        additionalAttempts: examRetakeAuthorizations.additionalAttempts,
        revokedAt: examRetakeAuthorizations.revokedAt,
        createdAt: examRetakeAuthorizations.createdAt,
      })
      .from(examRetakeAuthorizations)
      .where(
        and(
          eq(examRetakeAuthorizations.studentId, profile.id),
          eq(examRetakeAuthorizations.examId, id),
          isNull(examRetakeAuthorizations.revokedAt)
        )
      ),
  ]);

  const studentAttempts = studentAttemptsRows.map(mapExamAttemptRow);
  const mappedExam = mapExamRow(eligibility.exam);
  const retakeState = evaluateRetakeAuthorizationState({
    allowUnlimitedAttempts: Boolean(eligibility.exam.allowUnlimitedAttempts),
    maxAttempts: Number(eligibility.exam.maxAttempts),
    attempts: studentAttemptsRows.map((a) => ({
      id: a.id,
      attemptNumber: Number(a.attemptNumber),
      status: a.status,
      submittedAt: a.submittedAt,
    })),
    grants: retakeAuthRows,
  });

  return (
    <ExamInstructionsClient
      exam={mappedExam}
      department={eligibility.department}
      course={eligibility.course ?? null}
      attempts={studentAttempts}
      authorizedExtraAttempts={retakeState.authorizedExtraAttempts}
      terminationHoldActive={retakeState.terminationHoldActive}
      terminationRetakeAuthorized={retakeState.terminationRetakeAuthorized}
      startBlockReason={retakeState.blockReason}
    />
  );
}
