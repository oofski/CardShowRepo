import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import {
  handleSchema,
  idSchema,
  lineSchema,
  publicSellerSchema,
  showDaySchema,
  showSchema,
} from '../fields.ts';
import { addShow, changeShow, listShows, loadManagedShow, loadShow } from '../shows.ts';

export const managedShowSchema = showSchema
  .extend({
    organizer: publicSellerSchema.nullable().describe('Runs this show. null = only admins do'),
    version: z.int(),
  })
  .meta({ id: 'ManagedShow' });

const showInput = z.strictObject({
  name: lineSchema(100),
  venue: lineSchema(100),
  city: lineSchema(80),
  region: lineSchema(40).describe('The state'),
  timeZone: z.string().max(60).describe('Of the place: America/Chicago. Not CST'),
  website: z
    .url({ protocol: /^https$/, hostname: z.regexes.domain, normalize: true })
    .max(300)
    .nullable()
    .optional()
    .describe('The official page. Tickets and special hours belong there'),
  days: z.array(showDaySchema).min(1).max(businessConfig.shows.maxDays),
  organizerHandle: handleSchema
    .nullable()
    .optional()
    .describe('Who can run this show, besides admins. Only an admin can say so'),
});

const params = z.object({ showId: idSchema });
const tags = ['Shows'];
const anyone = { access: { who: 'anyone' } } as const;
const publicErrors = { 400: errorBodySchema, 404: errorBodySchema, 500: errorBodySchema };

export const showRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);

  // A copy must not announce a show that is over, or a seller who has left.
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/shows',
    {
      config: anyone,
      schema: {
        summary: 'List the shows',
        description:
          'Those that are not over, the next one first. A cancelled show stays until its date. For the ' +
          'next page, send "next" as "after".',
        tags,
        querystring: z.strictObject({
          after: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
        response: {
          200: z.object({ shows: z.array(showSchema), next: z.string().nullable() }),
          400: errorBodySchema,
          500: errorBodySchema,
        },
      },
    },
    (req) => listShows(db, req.query),
  );

  app.get(
    '/shows/:showId',
    {
      config: anyone,
      schema: {
        summary: 'Show one show',
        description: 'Also when it is over or cancelled, so that an old link explains itself.',
        tags,
        params,
        response: { 200: showSchema, ...publicErrors },
      },
    },
    (req) => loadShow(db, req.params.showId),
  );

  app.post(
    '/shows',
    {
      config: { access: { who: 'admin' } },
      schema: {
        summary: 'Add a show',
        description:
          'Times are on the clock of the show. A time that does not exist, or that comes twice, on the ' +
          'night when the clock changes is refused.',
        tags,
        body: showInput,
        response: { 201: managedShowSchema, 404: errorBodySchema },
      },
    },
    async (req, reply) => {
      const account = accountOf(req);
      const show = await withTransaction(pool, async (tx) =>
        loadManagedShow(tx, account, await addShow(tx, account.id, req.body)),
      );
      return reply.code(201).send(show);
    },
  );

  app.patch(
    '/shows/:showId',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'Change or cancel a show',
        description:
          'For admins and the organizer of this show. Send the version that you have seen. Fields that ' +
          'you leave out stay as they are. A day that was not there before asks all sellers again: ' +
          'their booths are invitations until they accept. A cancelled show stays cancelled. A 409 is ' +
          'version_conflict (load it again and ask the person), show_cancelled or show_over (nothing about it ' +
          'can change any more). 403 admin_only: leave out organizerHandle, only an admin can send it.',
        tags,
        params,
        body: z.strictObject({
          version: z.int().positive(),
          ...showInput.partial().shape,
          isCancelled: z.literal(true).optional(),
        }),
        response: { 200: managedShowSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const account = accountOf(req);
      const { showId } = req.params;
      return withTransaction(pool, async (tx) => {
        await changeShow(tx, account, showId, req.body);
        return loadManagedShow(tx, account, showId);
      });
    },
  );
};
