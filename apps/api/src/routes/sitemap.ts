import { businessConfig } from '@app/config';
import { createDatabase } from '@app/db';
import type { FastifyPluginAsync } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';

import { pack, takesGzip } from '../compress.ts';
import { idSchema } from '../fields.ts';
import { remember } from '../remember.ts';
import { loadSitemap } from '../sitemap.ts';

const { website } = businessConfig;

/** Not with the types of Zod, because it sends an answer that is ready. */
export const sitemapRoutes: FastifyPluginAsync<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);
  // Two megabytes. To write and pack them for each request would let one stranger keep the process busy. As bytes,
  // because Node copies a text for each answer and holds the copy until it is read, and a stranger need not read it.
  const load = remember(website.sitemapMinutes, async () => {
    const text = JSON.stringify(await loadSitemap(db, website, app.log));
    return { plain: Buffer.from(text), packed: await pack(text) };
  });

  app.get(
    '/sitemap',
    {
      config: { access: { who: 'anyone' } },
      schema: {
        summary: 'List the pages for search engines',
        description:
          'For the website, which makes its sitemap.xml of it. The ids of all cards and boxes whose page has a ' +
          'copy, held ones and teasers included, or a sale: what GET /cards/{id}/market counts as asks and sales. ' +
          `By id, at most ${website.sitemapCards} cards and ${website.sitemapBoxes} boxes. And the handles of ` +
          `those who show a collection, at most ${website.sitemapCollections}. It can be ` +
          `${website.sitemapMinutes} minutes old, so a page can be gone by then.`,
        tags: ['Market'],
        response: {
          200: z
            .object({
              cards: z.array(idSchema),
              boxes: z.array(idSchema),
              collections: z.array(z.string()),
            })
            .meta({ id: 'Sitemap' }),
        },
      },
    },
    async (req, reply) => {
      const { plain, packed } = await load();
      const isPacked = takesGzip(req.headers['accept-encoding']);
      if (isPacked) reply.header('content-encoding', 'gzip');
      return reply.type('application/json; charset=utf-8').send(isPacked ? packed : plain);
    },
  );
};
