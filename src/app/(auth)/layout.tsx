import React from 'react';
import { PortalThemeFrame } from '@/components/layout/PortalThemeFrame';

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <PortalThemeFrame variant="auth">{children}</PortalThemeFrame>;
}
