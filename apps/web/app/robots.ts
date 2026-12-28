import type { MetadataRoute } from 'next';

import { webConfig } from '../src/server/settings.ts';

export const dynamic = 'force-dynamic'; // the address is a setting

/**
 * Robots may read every page, also while SEARCH_ENGINES is off: a page that they may not read cannot tell them to leave it
 * out. An address with a query shows a part of a page that has an address of its own.
 */
export default function robots(): MetadataRoute.Robots {
  const { appUrl, isInSearch } = webConfig().site;
  return {
    rules: { userAgent: '*', disallow: ['/v1/', '/*?'] },
    ...(isInSearch && { sitemap: `${appUrl}/sitemap.xml` }),
  };
}
