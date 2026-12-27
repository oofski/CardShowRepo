import './globals.css';
import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';

import { webConfig } from '../src/server/settings.ts';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const { appName } = webConfig().settings;
  return {
    title: appName,
    applicationName: appName,
    appleWebApp: { title: appName, capable: true, statusBarStyle: 'default' },
    icons: { icon: '/icons/icon-192.png', apple: '/icons/apple-touch-icon.png' },
    // iPhones would make the number of a slab one to call.
    formatDetection: { telephone: false, date: false, address: false, email: false },
  };
}
export const viewport: Viewport = {
  themeColor: '#ffffff',
  colorScheme: 'light',
  viewportFit: 'cover',
  // On Android the keyboard would cover the lower end of a sheet.
  interactiveWidget: 'resizes-content',
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
