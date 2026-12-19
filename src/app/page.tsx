import Link from 'next/link';
import { asc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { departments } from '@/db/schema/mysql/academic';
import { mapDepartmentRow } from '@/lib/db/mappers';
import { BrandMark, InstitutionalLogo } from '@/components/ui/BrandMark';
import {
  PortalThemeFrame,
  PublicThemeToggle,
} from '@/components/layout/PortalThemeFrame';
import type { Department } from '@/types/database.types';
import { GraduationCap, BookOpen, Building2, ShieldCheck, ArrowRight } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const activeDeptRows = await mysqlDb
    .select()
    .from(departments)
    .where(eq(departments.isActive, true))
    .orderBy(asc(departments.name));

  const activeDepartments: Department[] = activeDeptRows.map(mapDepartmentRow);

  return (
    <PortalThemeFrame variant="public">
      {/* Navigation Header */}
      <header className="border-b border-slate-200 bg-white/80 backdrop-blur sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
          <Link href="/" className="rounded-lg min-w-0">
            <BrandMark size="md" subtitle="University Examination Platform" />
          </Link>
          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            <PublicThemeToggle />
            <Link
              href="/login"
              className="text-xs sm:text-sm font-medium text-slate-700 hover:text-slate-900 px-2 sm:px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap"
            >
              Sign In
            </Link>
            <Link
              href="/register"
              className="text-xs sm:text-sm font-semibold bg-[#1D4ED8] text-white hover:bg-[#1E40AF] px-2.5 sm:px-4 py-2 rounded-lg transition-colors shadow-xs whitespace-nowrap"
            >
              <span className="sm:hidden">Register</span>
              <span className="hidden sm:inline">Student Registration</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="flex-1">
        <section className="hero-surface relative overflow-hidden py-14 sm:py-24 bg-gradient-to-b from-white via-[#F8FAFC] to-[#F1F5F9] border-b border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
            <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-blue-50 border border-blue-200 text-[#1D4ED8] text-xs font-semibold uppercase tracking-wide mb-6">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Structured Exit &amp; Course Examination Preparation
            </div>
            <h1 className="text-3xl sm:text-5xl lg:text-6xl font-extrabold text-[#142B4D] tracking-tight max-w-4xl mx-auto leading-tight">
              Master Your University{' '}
              <span className="text-[#1D4ED8]">Exit Examinations</span> With Confidence
            </h1>
            <p className="mt-5 text-base sm:text-xl text-slate-600 max-w-2xl mx-auto leading-relaxed">
              A comprehensive academic platform organized by department, course, and examination year. Built for students to practice under timed assessment conditions and instructors to curate rigorous question banks.
            </p>
            <div className="mt-9 flex flex-wrap items-center justify-center gap-3.5">
              <Link
                href="/register"
                className="inline-flex items-center gap-2 bg-[#1D4ED8] text-white hover:bg-[#1E40AF] px-6 py-3 rounded-xl font-semibold shadow-sm transition-all text-sm sm:text-base"
              >
                Get Started as a Student
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <Link
                href="/login"
                className="inline-flex items-center gap-2 bg-white text-[#142B4D] hover:bg-slate-50 border border-slate-300 px-6 py-3 rounded-xl font-semibold shadow-xs transition-all text-sm sm:text-base"
              >
                Access Portal
              </Link>
            </div>
          </div>
        </section>

        {/* System Pillars */}
        <section className="py-14 sm:py-16 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-10 sm:mb-12">
            <h2 className="text-2xl sm:text-3xl font-bold text-[#142B4D]">
              Structured Academic Excellence
            </h2>
            <p className="text-slate-600 text-sm sm:text-base mt-2">
              Role-based academic workflows supporting standardized assessment quality across faculties.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 sm:gap-8">
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs hover:border-blue-200 transition-all">
              <div className="h-10 w-10 rounded-xl bg-indigo-50 text-[#142B4D] border border-indigo-200/70 flex items-center justify-center mb-4">
                <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="text-lg font-bold text-[#142B4D] mb-2">Centralized Administration</h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Platform-wide governance allowing administrators to manage departments, courses, faculty assignments, integrity reviews, and audit trails securely.
              </p>
            </div>

            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs hover:border-blue-200 transition-all">
              <div className="h-10 w-10 rounded-xl bg-blue-50 text-[#1D4ED8] border border-blue-200/70 flex items-center justify-center mb-4">
                <BookOpen className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="text-lg font-bold text-[#142B4D] mb-2">Departmental Instruction</h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Assigned instructors maintain department-scoped courses, author standardized exit exam question banks, and monitor attempt integrity.
              </p>
            </div>

            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs hover:border-blue-200 transition-all">
              <div className="h-10 w-10 rounded-xl bg-sky-50 text-[#0284C7] border border-sky-200/70 flex items-center justify-center mb-4">
                <GraduationCap className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="text-lg font-bold text-[#142B4D] mb-2">Student Preparedness</h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Students explore active department courses, sit timed exit or course examinations with live progress tracking, and review attempt outcomes.
              </p>
            </div>
          </div>
        </section>

        {/* Academic Departments Overview */}
        <section className="py-12 bg-white border-y border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
              <div>
                <h3 className="text-xl font-bold text-[#142B4D]">Participating Academic Departments</h3>
                <p className="text-sm text-slate-500">
                  Currently active departments offering exit exam preparation
                </p>
              </div>
              <Link
                href="/register"
                className="inline-flex items-center text-sm font-semibold text-[#1D4ED8] hover:text-[#1E40AF]"
              >
                Join your department <ArrowRight className="ml-1 h-4 w-4" aria-hidden="true" />
              </Link>
            </div>

            {activeDepartments.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {activeDepartments.map((dept) => (
                  <div
                    key={dept.id}
                    className="p-5 rounded-xl border border-slate-200 bg-slate-50/70 hover:bg-white hover:border-blue-200 hover:shadow-xs transition-all"
                  >
                    <div className="inline-block px-2.5 py-0.5 rounded-md bg-blue-50 border border-blue-200/70 text-[#1D4ED8] text-xs font-bold uppercase mb-2 font-mono">
                      {dept.code}
                    </div>
                    <h4 className="font-semibold text-[#142B4D] text-sm">{dept.name}</h4>
                    {dept.description && (
                      <p className="text-xs text-slate-500 mt-1 line-clamp-2">{dept.description}</p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-8 text-center bg-slate-50 rounded-xl border border-slate-200">
                <Building2 className="mx-auto h-8 w-8 text-slate-400 mb-2" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-700">Academic structure initialized</p>
                <p className="text-xs text-slate-500">
                  Sign in as Admin to manage departments and courses.
                </p>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-white py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-2.5">
            <InstitutionalLogo size="xs" />
            <span>&copy; {new Date().getFullYear()} Exam Prep Platform — Oda Bultum University. All rights reserved.</span>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-6">
            <Link href="/login" className="hover:text-slate-800 transition-colors">
              Sign In
            </Link>
            <Link href="/register" className="hover:text-slate-800 transition-colors">
              Student Registration
            </Link>
            <Link href="/reset-password" className="hover:text-slate-800 transition-colors">
              Password Assistance
            </Link>
          </div>
        </div>
      </footer>
    </PortalThemeFrame>
  );
}
