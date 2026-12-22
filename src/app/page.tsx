import Link from 'next/link';
import { asc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { departments } from '@/db/schema/mysql/academic';
import { getCurrentProfile } from '@/lib/auth-helpers';
import { mapDepartmentRow } from '@/lib/db/mappers';
import { PortalThemeFrame } from '@/components/layout/PortalThemeFrame';
import { PublicNavbar } from '@/components/layout/PublicNavbar';
import { Footer } from '@/components/layout/Footer';
import { ContactForm } from '@/components/home/ContactForm';
import { HeroTypewriter } from '@/components/home/HeroTypewriter';
import { ParticleField } from '@/components/ui/ParticleField';
import type { Department } from '@/types/database.types';
import {
  GraduationCap,
  BookOpen,
  Building2,
  ShieldCheck,
  ArrowRight,
  Clock,
  Layers,
  Mail,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const [activeDeptRows, currentProfile] = await Promise.all([
    mysqlDb
      .select()
      .from(departments)
      .where(eq(departments.isActive, true))
      .orderBy(asc(departments.name)),
    getCurrentProfile().catch(() => null),
  ]);

  const activeDepartments: Department[] = activeDeptRows.map(mapDepartmentRow);
  const isAuthenticated = Boolean(
    currentProfile && currentProfile.account_status === 'active'
  );

  return (
    <PortalThemeFrame variant="public">
      <PublicNavbar />

      <main className="flex-1">
        {/* Hero Section */}
        <section
          id="home"
          className="scroll-mt-20 ambient-canvas-surface relative overflow-hidden py-16 sm:py-28 border-b border-slate-200"
        >
          <ParticleField density="hero" />
          <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
            <div className="hero-stagger-1 inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-blue-50/90 border border-blue-200 text-[#1D4ED8] text-xs font-semibold uppercase tracking-wide mb-7 shadow-xs">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Online Exam Preparation Platform
            </div>
            <HeroTypewriter />
            <p className="hero-stagger-2 mt-6 text-base sm:text-xl text-slate-700 max-w-3xl mx-auto leading-relaxed">
              A comprehensive online examination preparation platform organized by department, course, and examination year. Practice with timed assessments, strengthen your knowledge, track your progress, and prepare confidently for your university examinations. Instructors can also create and manage structured question banks to support effective learning.
            </p>
            <div className="hero-stagger-3 mt-10 flex flex-wrap items-center justify-center gap-4">
              <Link
                href="/register"
                className="btn-corner-glow btn-primary-glow inline-flex items-center gap-2 px-6 py-3.5 rounded-xl font-semibold text-sm sm:text-base"
              >
                <span className="inline-flex items-center gap-2">
                  Get Started as a Student
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </span>
              </Link>
              <Link
                href="/login"
                className="btn-corner-glow btn-outline-glow inline-flex items-center gap-2 px-6 py-3.5 rounded-xl font-semibold text-sm sm:text-base"
              >
                <span>Access Portal</span>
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
                Assigned instructors maintain department-scoped courses, author standardized examination question banks, and monitor attempt integrity.
              </p>
            </div>

            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs hover:border-blue-200 transition-all">
              <div className="h-10 w-10 rounded-xl bg-sky-50 text-[#0284C7] border border-sky-200/70 flex items-center justify-center mb-4">
                <GraduationCap className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="text-lg font-bold text-[#142B4D] mb-2">Student Preparedness</h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Students explore active department courses, sit timed examinations with live progress tracking, and review attempt outcomes.
              </p>
            </div>
          </div>
        </section>

        {/* Academic Departments Overview */}
        <section className="py-12 bg-white border-y border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
              <div>
                <h2 className="text-xl font-bold text-[#142B4D]">Participating Academic Departments</h2>
                <p className="text-sm text-slate-500">
                  Currently active departments offering structured examination preparation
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
                    <h3 className="font-semibold text-[#142B4D] text-sm">{dept.name}</h3>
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

        {/* About Us Section */}
        <section id="about" className="scroll-mt-20 py-14 sm:py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
            <div className="lg:col-span-7">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-[#1D4ED8] text-xs font-semibold uppercase tracking-wide mb-4">
                About Us
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold text-[#142B4D]">
                About Our Platform
              </h2>
              <p className="mt-4 text-sm sm:text-base text-slate-600 leading-relaxed">
                Our platform helps university students prepare effectively for examinations through organized academic resources, realistic timed assessments, and structured practice. Students can access examination materials by department, course, and academic year, while instructors can contribute and manage quality question banks.
              </p>
            </div>

            <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-4">
              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-start gap-3.5">
                <div className="h-9 w-9 rounded-lg bg-blue-50 text-[#1D4ED8] border border-blue-200/70 flex items-center justify-center shrink-0">
                  <Layers className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#142B4D]">Organized by Curriculum</h3>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Browse materials clearly structured by department, course, and academic year.
                  </p>
                </div>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-start gap-3.5">
                <div className="h-9 w-9 rounded-lg bg-sky-50 text-[#0284C7] border border-sky-200/70 flex items-center justify-center shrink-0">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#142B4D]">Realistic Timed Practice</h3>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Build confidence with timed assessments, progress tracking, and instructor-curated question banks.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Contact Us Section */}
        <section id="contact" className="scroll-mt-20 py-14 sm:py-20 bg-slate-50/70 border-t border-slate-200">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center mb-8 sm:mb-10">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-[#1D4ED8] text-xs font-semibold uppercase tracking-wide mb-4">
                <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Get in Touch
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold text-[#142B4D]">Contact Us</h2>
              <p className="mt-2 text-sm sm:text-base text-slate-600 max-w-2xl mx-auto">
                Have a question about examinations, department access, or instructor question banks? Send a message to our administrative team.
              </p>
            </div>

            <ContactForm
              defaultName={isAuthenticated ? currentProfile?.full_name : ''}
              defaultEmail={isAuthenticated ? currentProfile?.email : ''}
            />
          </div>
        </section>
      </main>

      <Footer />
    </PortalThemeFrame>
  );
}
