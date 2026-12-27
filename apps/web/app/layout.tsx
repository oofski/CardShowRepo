import '@fontsource-variable/inter/wght.css';

import '../src/look/tokens.css';
import '../src/look/components.css';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Show Floor',
  referrer: 'strict-origin-when-cross-origin',
};
export const viewport: Viewport = { themeColor: '#ffffff', viewportFit: 'cover' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
