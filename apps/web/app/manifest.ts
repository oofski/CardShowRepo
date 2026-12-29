import type { MetadataRoute } from 'next';

import { webConfig } from '../src/server/settings.ts';

export const dynamic = 'force-dynamic'; // the name is a setting

/** The id never changes: it is how a phone knows that an installed app is this one. */
export default function manifest(): MetadataRoute.Manifest {
  const { appName } = webConfig().settings;
  return {
    id: '/',
    name: appName,
    short_name: appName,
    description: 'The convenient marketplace for card shows',
    lang: 'en',
    start_url: '/cards',
    scope: '/',
    display: 'standalone',
    background_color: '#f7f7f8',
    theme_color: '#ffffff',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      {
        src: '/icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
    shortcuts: [
      { name: 'Sell', url: '/sell' },
      { name: 'Inventory', url: '/inventory' },
    ],
  };
}
