import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import './globals.css';
import { SessionProvider } from '../components/session';
import { Shell } from '../components/shell';

export const metadata: Metadata = { title: 'AurumDesk Agent', robots: { index: false } };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body><SessionProvider><Shell>{children}</Shell></SessionProvider></body>
    </html>
  );
}
