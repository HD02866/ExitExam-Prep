'use client';

import React, { useState } from 'react';
import { usePathname } from 'next/navigation';
import { Sidebar } from './Sidebar';
import { Navbar } from './Navbar';
import { Footer } from './Footer';
import { useExamTheme } from '@/components/exams/ExamRoomTheme';
import { SessionActivityMonitor } from './SessionActivityMonitor';
import type { Profile } from '@/types/database.types';

interface DashboardShellProps {
  profile: Profile;
  children: React.ReactNode;
}

export const DashboardShell: React.FC<DashboardShellProps> = ({ profile, children }) => {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const { isDark, toggleTheme } = useExamTheme();
  const pathname = usePathname();
  const isDedicatedExamRoom = /^\/student\/exams\/[^/]+\/take\/?$/.test(pathname);

  if (isDedicatedExamRoom) {
    return <div className="min-h-screen w-full">{children}</div>;
  }

  return (
    <div
      data-portal-theme={isDark ? 'dark' : 'light'}
      className={`flex min-h-screen transition-colors ${
        isDark ? 'portal-dark bg-[#0B1220] text-slate-100' : 'bg-[#F8FAFC] text-slate-900'
      }`}
    >
      <SessionActivityMonitor role={profile.role} />
      <Sidebar
        profile={profile}
        isOpen={isSidebarOpen}
        isDark={isDark}
        onClose={() => setIsSidebarOpen(false)}
      />
      <div className="flex flex-1 flex-col overflow-x-hidden">
        <Navbar
          profile={profile}
          isDark={isDark}
          onToggleTheme={toggleTheme}
          onMenuToggle={() => setIsSidebarOpen((prev) => !prev)}
        />
        <main className="dashboard-main flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {children}
        </main>
        <Footer />
      </div>
    </div>
  );
};
