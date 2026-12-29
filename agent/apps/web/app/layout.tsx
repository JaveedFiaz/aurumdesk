import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/space-grotesk';
import './globals.css';
import { SessionProvider } from '../components/session';
import { Shell } from '../components/shell';

export const metadata: Metadata = { title: 'AurumDesk Agent', robots: { index: false }, appleWebApp: { title: 'AurumDesk', capable: true, statusBarStyle: 'black' } };
export const viewport: Viewport = { themeColor: '#04080b' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body><div className="aurora" aria-hidden /><SessionProvider><Shell>{children}</Shell></SessionProvider></body>
    </html>
  );
}
