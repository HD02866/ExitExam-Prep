'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BrandMark } from '@/components/ui/BrandMark';
import type { Profile } from '@/types/database.types';
import {
  LayoutDashboard,
  Users,
  Building2,
  BookOpen,
  UserCheck,
  UserCircle,
  ClipboardList,
  ClipboardCheck,
  Award,
  MessageSquare,
  Mail,
  ShieldAlert,
  X,
} from 'lucide-react';

interface SidebarProps {
  profile: Profile;
  isOpen?: boolean;
  isDark?: boolean;
  onClose?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  profile,
  isOpen,
  isDark = false,
  onClose,
}) => {
  const pathname = usePathname();

  useEffect(() => {
    if (!isOpen || !onClose) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const adminNav = [
    { href: '/admin', label: 'Overview', icon: LayoutDashboard },
    { href: '/admin/exams', label: 'Examinations', icon: ClipboardCheck },
    { href: '/admin/integrity', label: 'Integrity & Retakes', icon: ShieldAlert },
    { href: '/admin/messages', label: 'Messages', icon: MessageSquare },
    { href: '/admin/contact', label: 'Contact Inquiries', icon: Mail },
    { href: '/admin/users', label: 'User Accounts', icon: Users },
    { href: '/admin/departments', label: 'Departments', icon: Building2 },
    { href: '/admin/courses', label: 'Courses', icon: BookOpen },
    { href: '/admin/instructors', label: 'Instructor Assignments', icon: UserCheck },
    { href: '/admin/activity', label: 'Activity Logs', icon: ClipboardList },
    { href: '/admin/profile', label: 'My Profile', icon: UserCircle },
  ];

  const instructorNav = [
    { href: '/instructor', label: 'Dashboard', icon: LayoutDashboard },
    { href: '/instructor/exams', label: 'Examinations', icon: ClipboardCheck },
    { href: '/instructor/integrity', label: 'Integrity & Retakes', icon: ShieldAlert },
    { href: '/instructor/messages', label: 'Messages', icon: MessageSquare },
    { href: '/instructor/departments', label: 'Assigned Departments', icon: Building2 },
    { href: '/instructor/profile', label: 'My Profile', icon: UserCircle },
  ];

  const studentNav = [
    { href: '/student', label: 'My Dashboard', icon: LayoutDashboard },
    { href: '/student/exams', label: 'Examinations', icon: ClipboardCheck },
    { href: '/student/results', label: 'My Results', icon: Award },
    { href: '/student/messages', label: 'Messages', icon: MessageSquare },
    { href: '/student/departments', label: 'Departments & Courses', icon: Building2 },
    { href: '/student/profile', label: 'My Profile', icon: UserCircle },
  ];

  let navItems = studentNav;
  if (profile.role === 'admin') navItems = adminNav;
  else if (profile.role === 'instructor') navItems = instructorNav;

  return (
    <>
      {/* Mobile backdrop */}
      {isOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-xs md:hidden"
          onClick={onClose}
        />
      )}

      <aside
        aria-label="Primary portal navigation"
        className={`fixed top-0 bottom-0 left-0 z-50 flex w-64 flex-col border-r border-slate-200 bg-white transition-transform duration-200 ease-in-out md:static md:translate-x-0 ${
          isOpen ? 'translate-x-0 shadow-xl md:shadow-none' : '-translate-x-full'
        }`}
      >
        {/* Brand Header */}
        <div className="flex h-16 items-center justify-between border-b border-slate-100 px-5 shrink-0">
          <Link href={`/${profile.role}`} onClick={onClose} className="rounded-lg">
            <BrandMark size="md" subtitle="Assessment Portal" dark={isDark} />
          </Link>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="text-slate-400 hover:text-slate-600 md:hidden p-1.5 rounded-lg transition-colors"
              aria-label="Close sidebar"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Navigation Section */}
        <div className="flex-1 overflow-y-auto px-3.5 py-5">
          <p className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2.5">
            {profile.role} Navigation
          </p>
          <nav className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive =
                item.href === `/${profile.role}`
                  ? pathname === item.href
                  : pathname === item.href || pathname.startsWith(`${item.href}/`);

              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onClose}
                  aria-current={isActive ? 'page' : undefined}
                  className={`group flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm border transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1D4ED8] ${
                    isActive
                      ? 'sidebar-nav-active bg-[#1D4ED8] text-white font-bold border-[#1D4ED8] shadow-sm'
                      : 'sidebar-nav-inactive font-semibold text-slate-700 hover:bg-blue-50 hover:text-[#1D4ED8] border-transparent hover:border-blue-200'
                  }`}
                >
                  <Icon
                    aria-hidden="true"
                    className={`h-[18px] w-[18px] shrink-0 transition-colors ${
                      isActive
                        ? 'text-white stroke-[2.25]'
                        : 'text-slate-500 stroke-[2] group-hover:text-[#1D4ED8]'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Academic Role Indicator */}
        <div className="border-t border-slate-100 p-4 bg-slate-50/70 shrink-0">
          <Link
            href={`/${profile.role}/profile`}
            onClick={onClose}
            className="block rounded-xl border border-slate-200/80 bg-white p-3 shadow-xs hover:border-blue-300 transition-colors"
          >
            <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
              Signed in as
            </p>
            <p className="text-xs font-bold text-[#142B4D] capitalize mt-0.5 truncate">
              {profile.full_name}
            </p>
            <p className="text-[11px] font-medium text-slate-600 truncate mt-0.5">{profile.email}</p>
          </Link>
        </div>
      </aside>
    </>
  );
};
