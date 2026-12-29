import { businessConfig } from '@app/config';
import { createDatabase, type JobSender, withTransaction } from '@app/db';
import { REPORT_REASONS } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { alarmAboutAdmin, findByHandle, moderateUser } from '../accounts.ts';
import { loadOverview, overviewSchema } from '../admin-overview.ts';
import { adminUserLineSchema, findPeople, peopleSearchSchema } from '../admin-people.ts';
import { adminUserSchema, loadAdminUser } from '../admin-sellers.ts';
import type { NetworkReader } from '../client-address.ts';
import { errorBodySchema, type ReportError } from '../errors.ts';
import { handleSchema, textSchema } from '../fields.ts';
import { refuseOwnCase } from '../moderation.ts';

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;
const adminAction = { ...admin, limit: 'adminActions' } as const;
const params = z.object({ handle: handleSchema });

interface AdminRouteOptions {
  pool: Pool;
  jobs: JobSender;
  reportError: ReportError;
  networkFor: NetworkReader;
}

export const adminRoutes: FastifyPluginAsyncZod<AdminRouteOptions> = async (
  app,
  { pool, jobs, reportError, networkFor },
) => {
  const db = createDatabase(pool);
  const show = async (adminId: string, handle: string) =>
    loadAdminUser(db, adminId, await findByHandle(db, handle));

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
        response: {
          200: overviewSchema.extend({
            yourNetwork: z
              .string()
              .describe(
                'The address that this request came from, or the first half of it with IPv6. To see that we ' +
                  'count people by their own address and not by that of a machine in front of us',
              ),
          }),
        },
      },
    },
    async (req) => ({ ...(await loadOverview(db)), yourNetwork: networkFor(req).name }),
  );

  app.post(
    '/admin/people/search',
    {
      config: admin,
      schema: {
        summary: 'See everybody with an account',
        description:
          'The newest first, and before them whoever has just q as their handle. q looks at the name, the handle, the ' +
          'email and the phone number. For the next page, send "next" as "after". A POST that changes nothing, so that ' +
          'no email and no phone number stands in an address.',
        tags,
        body: peopleSearchSchema,
        response: {
          200: z.object({
            people: z.array(adminUserLineSchema),
            count: z.int().describe('On all pages together'),
            next: z.string().nullable(),
          }),
        },
      },
    },
    (req) => findPeople(db, req.body),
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
      config: adminAction,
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
      const change = { userId, actorId, ...req.body };
      const isAdminOut = await withTransaction(pool, (tx) => moderateUser(tx, jobs, change));
      if (isAdminOut) alarmAboutAdmin(reportError, req.id);
      return show(actorId, handle);
    },
  );
};
