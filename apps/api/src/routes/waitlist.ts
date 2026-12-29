import type { BusinessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { contactSearchSchema } from '../admin-people.ts';
import type { NetworkReader } from '../client-address.ts';
import { type ReportError, TooManyRequestsError } from '../errors.ts';
import { emailSchema } from '../fields.ts';
import type { Limiter } from '../limits.ts';
import {
  countWaitlist,
  findWaiting,
  joinWaitlist,
  leaveWaitlist,
  takeWaitlist,
  waitingPersonSchema,
  waitlistCountsSchema,
  waitlistInputSchema,
} from '../waitlist.ts';

/** So many join that we take no more of them for now. A person has to look whether they are people. */
class WaitlistFull extends Error {
  constructor() {
    super('Too many people join the waitlist');
    this.name = 'WaitlistFull';
  }
}
/** It stays full for as long as they go on, and a person needs to hear of it only once. */
const ONE_ALARM = [{ max: 1, seconds: 60 * 60 }];

interface WaitlistRouteOptions {
  pool: Pool;
  limiter: Limiter;
  limits: BusinessConfig['limits']['waitlist'];
  networkFor: NetworkReader;
  reportError: ReportError;
}

const admin = { access: { who: 'admin' } } as const;
const adminAction = { ...admin, limit: 'adminActions' } as const;

export const waitlistRoutes: FastifyPluginAsyncZod<WaitlistRouteOptions> = async (
  app,
  { pool, limiter, limits, networkFor, reportError },
) => {
  const db = createDatabase(pool);

  app.post(
    '/waitlist',
    {
      config: { access: { who: 'anyone' } },
      schema: {
        summary: 'Hear when the app opens',
        description:
          'The answer is the same whether the email was on the list or not, so the same request can go out again ' +
          'after a lost answer. A second time only adds what was missing. We send no mail, and nobody checks ' +
          'whose email it is.',
        tags: ['Waitlist'],
        body: waitlistInputSchema,
        response: { 204: z.null() },
      },
    },
    async (req, reply) => {
      const network = networkFor(req);
      // The limits count here and not before the body is read, so that a typing mistake uses nothing up. First that of the
      // address, so that one who floods us does not take the room of everybody else.
      const ofAddress = [{ key: `from ${network.name} waitlist`, limits: limits.address }];
      const seconds = network.isOurs ? 0 : limiter.take(ofAddress);
      if (seconds > 0) throw new TooManyRequestsError(seconds);
      const secondsForAll = limiter.take([{ key: 'waitlist', limits: limits.everybody }]);
      if (secondsForAll > 0) {
        if (limiter.take([{ key: 'waitlist alarm', limits: ONE_ALARM }]) === 0) {
          req.log.error('too many people join the waitlist');
          reportError(new WaitlistFull(), { requestId: req.id });
        }
        throw new TooManyRequestsError(secondsForAll);
      }
      await joinWaitlist(db, req.body);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/admin/waitlist',
    {
      config: admin,
      schema: {
        summary: 'Count who is on the waitlist',
        description: 'One person can be in several of the numbers, or only in the first.',
        tags: ['Admin'],
        response: { 200: waitlistCountsSchema },
      },
    },
    () => countWaitlist(db),
  );

  app.post(
    '/admin/waitlist/search',
    {
      config: admin,
      schema: {
        summary: 'See who is on the waitlist',
        description:
          'The newest first. q looks at the email and the phone number. For the next page, send "next" as "after". ' +
          'A POST that changes nothing, so that no email and no phone number stands in an address.',
        tags: ['Admin'],
        body: contactSearchSchema,
        response: {
          200: z.object({
            people: z.array(waitingPersonSchema),
            count: z.int().describe('On all pages together'),
            next: z.string().nullable(),
          }),
        },
      },
    },
    (req) => findWaiting(db, req.body),
  );

  app.post(
    '/admin/waitlist/file',
    {
      config: adminAction,
      schema: {
        summary: 'Take the whole waitlist',
        description:
          'A text to save as a CSV file, with every email and phone number. A POST, because we write down who took it.',
        tags: ['Admin'],
        response: { 200: z.object({ people: z.int(), csv: z.string() }) },
      },
    },
    (req) => withTransaction(pool, (tx) => takeWaitlist(tx, accountOf(req).id)),
  );

  app.post(
    '/admin/waitlist/removal',
    {
      config: adminAction,
      schema: {
        summary: 'Take somebody off the waitlist',
        description: 'They can join again.',
        tags: ['Admin'],
        body: z.strictObject({ email: emailSchema }),
        response: {
          200: z.object({
            wasThere: z.boolean().describe('false: nobody with this email is on it'),
          }),
        },
      },
    },
    async (req) => ({
      wasThere: await withTransaction(pool, (tx) =>
        leaveWaitlist(tx, accountOf(req).id, req.body.email),
      ),
    }),
  );
};
