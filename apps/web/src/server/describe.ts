import type { Metadata } from 'next';

import { webConfig } from './settings.ts';
import { isOurs } from './version.ts';

export interface Description {
  /** Without a query, and with the id of the answer: an old id can lead to another card. */
  path: string;
  title: string;
  /** Chats and search engines keep it for years. So never a price, a number of copies, a seller or a place. */
  description: string;
  /** An address from the API. The icon when it is missing. */
  picture?: string | undefined;
  /** Whether it may stand in a search engine, once they may come. Pages of the app wait until the website is open. */
  isIndexed: boolean;
}

/** What browsers, search engines and chats show of a page. For generateMetadata(). */
export function describe({
  path,
  title,
  description,
  picture = '/icons/icon-512.png',
  isIndexed,
}: Description): Metadata {
  const { settings, site } = webConfig();
  const isAllowed = site.isInSearch && (site.isOpen || !isOurs(path.split('/')[1]));
  const { appName } = settings;
  const isHome = path === '/';
  const whole = isHome ? `${appName}: ${title}` : `${title} · ${appName}`;
  return {
    title: whole,
    description,
    alternates: { canonical: path },
    openGraph: {
      siteName: appName,
      type: 'website',
      title: isHome ? whole : title,
      description,
      url: path,
      images: picture,
    },
    twitter: { card: 'summary' }, // the rest is that of openGraph
    robots: isAllowed && isIndexed ? null : { index: false },
  };
}
