import { businessConfig } from '@app/config';
import { createDatabase, type Queryable, withTransaction } from '@app/db';
import { CHANGE_PLACES, CHANGE_STATES, cleanTimeZone } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { businessSchema, loadBusiness, loadPhotoWork, photoWorkSchema } from '../admin-business.ts';
import {
  addChange,
  changeSchema,
  deleteChange,
  listChanges,
  loadChange,
  updateChange,
} from '../admin-changes.ts';
import { badQuery, errorBodySchema } from '../errors.ts';
import { idSchema, textSchema } from '../fields.ts';
import { createStatusReader, statusSchema } from '../status.ts';

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;
const adminAction = { ...admin, limit: 'adminActions' } as const;
const params = z.object({ changeId: idSchema });
const text = textSchema(businessConfig.changes.textLength);
const place = z.enum(CHANGE_PLACES);

interface DashboardOptions {
  pool: Pool;
  /** As for GET /status. */
  healthPool: Queryable;
}

/** What the owner sees of the business and of the servers, and the list of what they want to be different in the app. */
export const adminDashboardRoutes: FastifyPluginAsyncZod<DashboardOptions> = async (
  app,
  { pool, healthPool },
) => {
  const db = createDatabase(pool);
  const readStatus = createStatusReader(healthPool, app.log);

  app.get(
    '/admin/business',
    {
      config: admin,
      schema: {
        summary: 'See how the business does',
        description:
          'The numbers of the last days, with today, and of as many days before them. What a seller has paid ' +
          'for a card or earned with it is never in here.',
        tags,
        querystring: z.strictObject({
          days: z.enum(['7', '30', '90']).default('30'),
          zone: z.string().max(60).describe('Whose days these are: America/Chicago'),
        }),
        response: { 200: businessSchema },
      },
    },
    (req) => {
      const { days, zone } = req.query;
      const timeZone = cleanTimeZone(zone);
      if (timeZone === undefined) throw badQuery('/zone', 'not_a_time_zone');
      return loadBusiness(db, { days: ({ 7: 7, 30: 30, 90: 90 } as const)[days], timeZone });
    },
  );

  app.get(
    '/admin/operations',
    {
      config: admin,
      schema: {
        summary: 'See whether everything runs',
        description: 'What waits for a person is in GET /admin/overview.',
        tags,
        response: {
          200: z.object({
            status: statusSchema.describe('As in GET /status'),
            photos: photoWorkSchema,
          }),
        },
      },
    },
    async () => ({ status: await readStatus(), photos: await loadPhotoWork(db) }),
  );

  app.get(
    '/admin/changes',
    {
      config: admin,
      schema: {
        summary: 'List what should be different in the app',
        description:
          'Those that are new or in work come first, and then the rest. The newest first.',
        tags,
        querystring: z.strictObject({
          after: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
        response: {
          200: z.object({ changes: z.array(changeSchema), next: z.string().nullable() }),
        },
      },
    },
    (req) => listChanges(db, req.query),
  );

  app.post(
    '/admin/changes',
    {
      config: adminAction,
      schema: {
        summary: 'Ask for a change of the app',
        description:
          'For whoever works on the app, who reads the list each time. The same clientId again adds nothing, and ' +
          'answers 200 with what was saved first.',
        tags,
        body: z.strictObject({
          clientId: idSchema.describe('A new one for each change'),
          text: text.describe('What should be different, in the words of the owner'),
          place,
        }),
        response: { 200: changeSchema, 201: changeSchema },
      },
    },
    async (req, reply) => {
      const { id: adminId } = accountOf(req);
      const { change, isNew } = await withTransaction(pool, async (tx) => {
        const added = await addChange(tx, adminId, req.body);
        return { change: await loadChange(tx, added.changeId), isNew: added.isNew };
      });
      return reply.code(isNew ? 201 : 200).send(change);
    },
  );

  app.patch(
    '/admin/changes/:changeId',
    {
      config: adminAction,
      schema: {
        summary: 'Correct a change, or say how far it is',
        description:
          'text and place only as long as it is new, or 409 change_not_new: load the list again. state, version ' +
          'and answer are for whoever works on the app.',
        tags,
        params,
        body: z
          .strictObject({
            text: text.optional(),
            place: place.optional(),
            state: z.enum(CHANGE_STATES).optional(),
            version: z
              .string()
              .regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/)
              .optional()
              .describe(
                '1.2.0. Needed with live, and only possible then. It goes when the state changes again',
              ),
            answer: text.nullable().optional().describe('null takes it away'),
          })
          .refine((body) => Object.keys(body).length > 0, 'Name at least one change'),
        response: { 200: changeSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    (req) => {
      const { changeId } = req.params;
      return withTransaction(pool, async (tx) => {
        await updateChange(tx, accountOf(req).id, changeId, req.body);
        return loadChange(tx, changeId);
      });
    },
  );

  app.delete(
    '/admin/changes/:changeId',
    {
      config: adminAction,
      schema: {
        summary: 'Delete a change that is new',
        description: 'Later it can only be answered, and this is 409 change_not_new.',
        tags,
        params,
        response: { 204: z.null(), 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      const { id: adminId } = accountOf(req);
      await withTransaction(pool, (tx) => deleteChange(tx, adminId, req.params.changeId));
      return reply.code(204).send(null);
    },
  );
};
