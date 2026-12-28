import { connection } from 'next/server';

import { sitemap, streamOf } from '../../src/public/sitemap.ts';
import { webConfig } from '../../src/server/settings.ts';

/** Every page that search engines may show. There is none before they may come. */
export async function GET(): Promise<Response> {
  await connection(); // the settings of the moment, and not those of the build
  if (!webConfig().site.isInSearch) return new Response(null, { status: 404 });
  const bytes = await sitemap().catch(() => undefined);
  // They come again, and go on with the one that they have.
  if (bytes === undefined) return new Response(null, { status: 503 });
  return new Response(streamOf(bytes), {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      // Next would pack it anew for each reader. It cannot be packed here: Next takes the header away that says so.
      'cache-control': 'no-transform',
    },
  });
}
