import type { Metadata } from 'next';
import { headers } from 'next/headers';
import './globals.css';

export const metadata: Metadata = {
  title: 'Exam Prep — Oda Bultum University Examination Platform',
  description: 'A web-based university examination preparation platform for Exit Exams and Course Exams.',
  icons: {
    icon: '/images/oda-bultum-university-logo.png',
    shortcut: '/images/oda-bultum-university-logo.png',
    apple: '/images/oda-bultum-university-logo.png',
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let nonce: string | undefined;
  try {
    nonce = (await headers()).get('x-nonce') || undefined;
  } catch {
    nonce = undefined;
  }

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('exitexam-exam-theme');if(t==='dark'){document.documentElement.classList.add('portal-dark-root');document.documentElement.setAttribute('data-portal-theme','dark');}}catch(e){}})();`,
          }}
        />
      </head>
      <body className="antialiased min-h-screen bg-slate-50 text-slate-900">
        {children}
      </body>
    </html>
  );
}
