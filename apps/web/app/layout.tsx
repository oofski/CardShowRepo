import './globals.css';
import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { preload } from 'react-dom';

import { webConfig } from '../src/server/settings.ts';
import { version } from '../src/server/version.ts';

/** For every page, also for one that is not there. A public page says more with describe(). */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const { settings, site } = webConfig();
  const { appName } = settings;
  return {
    title: appName,
    metadataBase: new URL(site.appUrl),
    robots: { index: false }, // a page has to ask for it
    openGraph: {
      siteName: appName,
      title: appName,
      type: 'website',
      images: '/icons/icon-512.png',
    },
    twitter: { card: 'summary' },
    // How the service worker knows that a page and its list of files belong together.
    other: { version: (await version()).id },
    applicationName: appName,
    appleWebApp: { title: appName, capable: true, statusBarStyle: 'default' },
    icons: {
      icon: [
        { url: '/icons/mark.svg', type: 'image/svg+xml' },
        { url: '/icons/mark-32.png', type: 'image/png', sizes: '32x32' }, // for browsers that take no SVG
      ],
      apple: '/icons/apple-touch-icon.png',
    },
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

/** The letters of every page in English, so that they are there when the page is drawn first (hanken.css). */
const LETTERS = new URL(
  '@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2',
  import.meta.url,
).toString();

export default function Layout({ children }: { children: ReactNode }) {
  preload(LETTERS, { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' });
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
