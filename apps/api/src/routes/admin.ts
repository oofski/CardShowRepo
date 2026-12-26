import { createDatabase, type JobSender, withTransaction } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { findByHandle, moderateUser } from '../accounts.ts';
import { errorBodySchema } from '../errors.ts';
import { handleSchema } from '../fields.ts';

const adminUserSchema = z
  .object({
    id: z.uuid(),
    handle: z.string(),
    displayName: z.string(),
    status: z.enum(['active', 'suspended']),
    verificationLevel: z.int().min(0).max(3),
    /** An admin's decision. It counts from level 2. */
    trusted: z.boolean(),
    createdAt: z.date(),
  })
  .meta({ id: 'AdminUser' });

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;
const params = z.object({ handle: handleSchema });

export const adminRoutes: FastifyPluginAsyncZod<{ pool: Pool; jobs: JobSender }> = async (
  app,
  { pool, jobs },
) => {
  const db = createDatabase(pool);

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
    async (req) => {
      const user = await findByHandle(db, req.params.handle);
      return { ...user, trusted: user.trustedAt !== null };
    },
  );

  app.patch(
    '/admin/users/:handle',
    {
      config: admin,
      schema: {
        summary: 'Suspend a user, or grant the trusted level',
        description:
          'A suspended user is locked out with their next request, and so is the staff of their ' +
          'seller account. A plan that they pay for ends with the month, and an open page to buy one is ' +
          'closed. Only a user on level 2 can be made trusted. Nobody can change themselves.',
        tags,
        params,
        body: z
          .strictObject({
            status: z.enum(['active', 'suspended']).optional(),
            trusted: z.boolean().optional(),
          })
          .refine((body) => Object.keys(body).length > 0, 'Name at least one change'),
        response: { 200: adminUserSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { handle } = req.params;
      const user = await withTransaction(pool, (tx) =>
        moderateUser(tx, jobs, { handle, actorId: accountOf(req).id, ...req.body }),
      );
      return { ...user, trusted: user.trustedAt !== null };
    },
  );
};
