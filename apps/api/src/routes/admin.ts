import { businessConfig } from '@app/config';
import { createDatabase, type JobSender, withTransaction } from '@app/db';
import { REPORT_REASONS } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { findByHandle, moderateUser } from '../accounts.ts';
import { loadOverview, overviewSchema } from '../admin-overview.ts';
import { adminUserSchema, loadAdminUser } from '../admin-sellers.ts';
import { errorBodySchema } from '../errors.ts';
import { handleSchema, textSchema } from '../fields.ts';
import { refuseOwnCase } from '../moderation.ts';

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;
const params = z.object({ handle: handleSchema });

export const adminRoutes: FastifyPluginAsyncZod<{ pool: Pool; jobs: JobSender }> = async (
  app,
  { pool, jobs },
) => {
  const db = createDatabase(pool);
  const show = async (adminId: string, handle: string) =>
    loadAdminUser(db, adminId, await findByHandle(db, handle));

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/admin/overview',
    {
      config: admin,
      schema: {
        summary: 'See what waits for an admin',
        description:
          'The counts have your own cases too, which only another admin can end: isYours in the lists. Every ' +
          'admin route answers 403 second_factor_required to an admin who has signed in without a second ' +
          'factor. Ask for the code, and send the request again with the new access token.',
        tags,
        response: { 200: overviewSchema },
      },
    },
    () => loadOverview(db),
  );

  app.get(
    '/admin/users/:handle',
    {
      config: admin,
      schema: {
        summary: 'Look up a user',
        tags,
        params,
        response: { 200: adminUserSchema, 404: errorBodySchema },
      },
    },
    (req) => show(accountOf(req).id, req.params.handle),
  );

  app.patch(
    '/admin/users/:handle',
    {
      config: admin,
      schema: {
        summary: 'Suspend a user, or grant the trusted level',
        description:
          'Suspending needs a reason and a note, which the person can still read and answer. For someone who is ' +
          'suspended already nothing changes, and nothing new is sent. A suspended user is ' +
          'locked out with their next request, and so is the staff of their seller account. A plan that they pay ' +
          'for ends with the month, and an open page to buy one is closed. Their open bids end for good, and ' +
          'their sales go on. Making them active again takes the notice back. Only a user on level 2 can be made trusted. A 409 is own_account or ' +
          'own_case (it is you, someone you work with, or someone you have reported: another admin has to do it), ' +
          'or level_too_low.',
        tags,
        params,
        body: z
          .strictObject({
            status: z.enum(['active', 'suspended']).optional(),
            trusted: z.boolean().optional(),
            reason: z.enum(REPORT_REASONS).optional().describe('Only with suspended, and needed'),
            note: textSchema(businessConfig.moderation.noteLength)
              .optional()
              .describe(
                'The person reads it. Needed with suspended, possible with active. Never write that somebody ' +
                  'has reported them, or who',
              ),
          })
          .refine((body) => Object.keys(body).length > 0, 'Name at least one change')
          .refine(({ status, reason }) => (status === 'suspended') === (reason !== undefined), {
            path: ['reason'],
          })
          .refine(
            ({ status, note }) =>
              status === 'suspended'
                ? note !== undefined
                : status !== undefined || note === undefined,
            { path: ['note'] },
          ),
        response: { 200: adminUserSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { handle } = req.params;
      const { id: actorId } = accountOf(req);
      const { id: userId } = await findByHandle(db, handle);
      // Whoever works for a suspended seller must not let them in again.
      const about = { subject: 'person', id: userId, personId: userId };
      if (userId !== actorId) await refuseOwnCase(db, actorId, about);
      await withTransaction(pool, (tx) => moderateUser(tx, jobs, { userId, actorId, ...req.body }));
      return show(actorId, handle);
    },
  );
};
