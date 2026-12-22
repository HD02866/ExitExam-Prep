'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import type { Department, StudentAvailableExam } from '@/types/database.types';
import {
  AlertCircle,
  ArrowRight,
  Award,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileCheck,
  PlayCircle,
  Search,
} from 'lucide-react';

interface StudentExamsClientProps {
  department: Department | null;
  initialExams: StudentAvailableExam[];
}

export function StudentExamsClient({
  department,
  initialExams,
}: StudentExamsClientProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'exit_exam' | 'course_exam'>('all');

  const filteredExams = initialExams.filter((exam) => {
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      exam.title.toLowerCase().includes(q) ||
      (exam.description && exam.description.toLowerCase().includes(q)) ||
      (exam.course_code && exam.course_code.toLowerCase().includes(q)) ||
      (exam.course_title && exam.course_title.toLowerCase().includes(q));
    const matchesType = typeFilter === 'all' || exam.exam_type === typeFilter;
    return matchesSearch && matchesType;
  });

  const getAvailabilityBadge = (exam: StudentAvailableExam) => {
    switch (exam.availability_status) {
      case 'in_progress':
        return <Badge variant="warning">In Progress</Badge>;
      case 'awaiting_retake_authorization':
        return <Badge variant="danger">Retake Authorization Required</Badge>;
      case 'completed':
        return exam.termination_retake_authorized ? (
          <Badge variant="info">Retake Authorized</Badge>
        ) : (
          <Badge variant="info">Completed (Retake Available)</Badge>
        );
      case 'attempts_exhausted':
        return <Badge variant="default">Attempts Completed</Badge>;
      default:
        return <Badge variant="success">Available</Badge>;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Available Examinations
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            {department
              ? `Published exit and course examinations for ${department.name} (${department.code})`
              : 'Select your primary department to discover published examinations'}
          </p>
        </div>

        <Link href="/student/results">
          <Button variant="outline" size="sm">
            <Award className="h-4 w-4 mr-1.5" />
            My Attempt History
          </Button>
        </Link>
      </div>

      {!department ? (
        <div className="p-6 rounded-2xl border border-amber-200 bg-amber-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-bold text-amber-900">Department Selection Required</h2>
              <p className="text-xs text-amber-700 mt-0.5">
                You must select an active university department before accessing department examinations.
              </p>
            </div>
          </div>
          <Link href="/student/departments">
            <Button size="sm" variant="primary">
              Select Department &rarr;
            </Button>
          </Link>
        </div>
      ) : !department.is_active ? (
        <div className="p-6 rounded-2xl border border-amber-200 bg-amber-50/80 flex items-start gap-3">
          <AlertCircle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-bold text-amber-900">Department Currently Inactive</h2>
            <p className="text-xs text-amber-700 mt-0.5">
              Your selected department ({department.code} — {department.name}) is inactive. Examinations are currently unavailable.
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* Filter Bar */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex flex-col sm:flex-row gap-3 items-center justify-between">
            <div className="w-full sm:w-80 relative">
              <Search className="h-4 w-4 absolute left-3 top-2.5 text-slate-400" />
              <input
                type="text"
                placeholder="Search exams by title or course..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-[#1D4ED8]"
              />
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <select
                value={typeFilter}
                onChange={(e) =>
                  setTypeFilter(e.target.value as 'all' | 'exit_exam' | 'course_exam')
                }
                className="text-xs rounded-lg border border-slate-300 py-1.5 px-2.5 bg-white text-slate-700 focus:outline-none focus:border-[#1D4ED8]"
              >
                <option value="all">All Examination Types</option>
                <option value="exit_exam">Exit Examinations</option>
                <option value="course_exam">Course Examinations</option>
              </select>
              <span className="text-xs text-slate-500 font-medium whitespace-nowrap">
                {filteredExams.length} exam(s)
              </span>
            </div>
          </div>

          {filteredExams.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {filteredExams.map((exam) => (
                <div
                  key={exam.id}
                  className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs flex flex-col justify-between hover:border-slate-300 transition-all"
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <div className="flex items-center gap-2">
                        <Badge variant={exam.exam_type === 'exit_exam' ? 'purple' : 'info'}>
                          {exam.exam_type === 'exit_exam' ? 'Exit Exam' : 'Course Exam'}
                        </Badge>
                        {exam.course_code && (
                          <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                            {exam.course_code}
                          </span>
                        )}
                      </div>
                      {getAvailabilityBadge(exam)}
                    </div>

                    <h2 className="text-base font-bold text-slate-900">{exam.title}</h2>
                    {exam.course_title && (
                      <p className="text-xs text-slate-600 mt-0.5 flex items-center gap-1">
                        <BookOpen className="h-3.5 w-3.5 text-slate-400" />
                        {exam.course_code} — {exam.course_title}
                      </p>
                    )}
                    {exam.description && (
                      <p className="text-xs text-slate-500 mt-2 line-clamp-2 leading-relaxed">
                        {exam.description}
                      </p>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-4 pt-4 border-t border-slate-100 text-xs">
                      <div className="bg-slate-50 rounded-lg p-2.5">
                        <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                          Duration
                        </span>
                        <span className="font-semibold text-slate-800 flex items-center gap-1 mt-0.5">
                          <Clock className="h-3.5 w-3.5 text-slate-500" />
                          {exam.duration_minutes}m
                        </span>
                      </div>
                      <div className="bg-slate-50 rounded-lg p-2.5">
                        <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                          Questions
                        </span>
                        <span className="font-semibold text-slate-800 flex items-center gap-1 mt-0.5">
                          <FileCheck className="h-3.5 w-3.5 text-slate-500" />
                          {exam.total_questions}
                        </span>
                      </div>
                      <div className="bg-slate-50 rounded-lg p-2.5">
                        <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                          Pass Mark
                        </span>
                        <span className="font-semibold text-slate-800 flex items-center gap-1 mt-0.5">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                          {exam.passing_score}%
                        </span>
                      </div>
                      <div className="bg-slate-50 rounded-lg p-2.5">
                        <span className="text-[10px] uppercase tracking-wider text-slate-400 block">
                          Attempts
                        </span>
                        <span className="font-semibold text-slate-800 block mt-0.5 tabular-nums">
                          {exam.allow_unlimited_attempts
                            ? `${exam.attempts_used} (Unlimited)`
                            : `${exam.attempts_used} / ${exam.effective_max_attempts}`}
                        </span>
                        {exam.termination_hold_active ? (
                          <span className="text-[10px] font-medium text-rose-600 block mt-1">
                            Terminated — staff approval required
                          </span>
                        ) : exam.termination_retake_authorized ? (
                          <span className="text-[10px] font-medium text-blue-600 block mt-1">
                            Retake authorized by staff
                          </span>
                        ) : exam.allow_unlimited_attempts ? (
                          <span className="text-[10px] font-medium text-[#1D4ED8] block mt-1">
                            Sequential retakes open
                          </span>
                        ) : (
                          <>
                            <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  exam.attempts_used >= exam.effective_max_attempts
                                    ? 'bg-slate-400'
                                    : 'bg-[#1D4ED8]'
                                }`}
                                style={{
                                  width: `${Math.min(
                                    100,
                                    Math.round(
                                      (exam.attempts_used /
                                        Math.max(1, exam.effective_max_attempts)) *
                                        100
                                    )
                                  )}%`,
                                }}
                              />
                            </div>
                            <span className="text-[10px] font-medium text-slate-500 block mt-1">
                              {Math.max(0, exam.effective_max_attempts - exam.attempts_used)} remaining
                              {exam.authorized_extra_attempts > 0
                                ? ` (+${exam.authorized_extra_attempts} granted)`
                                : ''}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 pt-4 border-t border-slate-100 flex items-center justify-between gap-3">
                    {exam.latest_attempt_id && exam.latest_attempt_status !== 'in_progress' ? (
                      <Link
                        href={`/student/results/${exam.latest_attempt_id}`}
                        className="text-xs font-semibold text-slate-600 hover:text-slate-900"
                      >
                        Last Score:{' '}
                        <span
                          className={
                            exam.latest_passed ? 'text-emerald-600' : 'text-rose-600'
                          }
                        >
                          {exam.latest_percentage !== null
                            ? `${exam.latest_percentage}%`
                            : 'Recorded'}
                        </span>
                      </Link>
                    ) : (
                      <span className="text-xs text-slate-400">Year {exam.exam_year}</span>
                    )}

                    {exam.in_progress_attempt_id ? (
                      <Link href={`/student/exams/${exam.id}/take`}>
                        <Button size="sm" variant="primary">
                          <PlayCircle className="h-4 w-4 mr-1.5" />
                          Resume Attempt
                        </Button>
                      </Link>
                    ) : exam.can_start ? (
                      <Link href={`/student/exams/${exam.id}`}>
                        <Button size="sm" variant="primary">
                          {exam.attempts_used > 0 ? 'Retake Examination' : 'Instructions & Start'}
                          <ArrowRight className="h-4 w-4 ml-1.5" />
                        </Button>
                      </Link>
                    ) : exam.latest_attempt_id ? (
                      <Link href={`/student/results/${exam.latest_attempt_id}`}>
                        <Button size="sm" variant="outline">
                          View Result
                        </Button>
                      </Link>
                    ) : (
                      <Button size="sm" variant="outline" disabled>
                        Unavailable
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No published examinations available"
              description="There are currently no published examinations matching your filters in your academic department."
              icon={<ClipboardCheck className="h-6 w-6" />}
            />
          )}
        </>
      )}
    </div>
  );
}
