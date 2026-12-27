import { businessConfig } from '@app/config';
import { createDatabase, type JobSender, withTransaction } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { addDevice, removeDevice } from '../devices.ts';
import { errorBodySchema } from '../errors.ts';
import { idSchema } from '../fields.ts';

const deviceSchema = z.object({ id: idSchema }).meta({ id: 'Device' });

const { devicesPerPerson, keepDays } = businessConfig.notifications;
const tags = ['News'];
const account = { access: { who: 'account' } } as const;

/** Phones that get news while the app is closed. */
export const deviceRoutes: FastifyPluginAsyncZod<{ pool: Pool; jobs: JobSender }> = async (
  app,
  { pool, jobs },
) => {
  app.post(
    '/me/devices',
    {
      config: { ...account, limit: 'devices' },
      schema: {
        summary: 'Get news on this phone while the app is closed',
        description:
          'Send what PushManager.subscribe() gives, with pushKey of GET /settings as its key. Send it again when it ' +
          'has changed, and once a week: a phone that says nothing for ' +
          `${keepDays} days gets no more news. The phone belongs to whoever sends it last, and gets the news of ` +
          `nobody else. Everybody has room for ${devicesPerPerson}, and with one more the one that was silent for ` +
          'longest goes. A new one gets a first message within a minute, so its owner sees that it works. A message is ' +
          '{ "web_push": 8030, "notification": { "title", "navigate", "tag" } }, which Safari shows by itself. The ' +
          'title is a text as in GET /notifications, without a card, a name or an amount. A 400 for /endpoint is ' +
          'unknown_service: we do not know the service of this browser.',
        tags,
        body: z.strictObject({
          endpoint: z.url({ normalize: true }).max(1_000),
          p256dh: z.string().regex(/^[\w-]{87}$/),
          auth: z.string().regex(/^[\w-]{22}$/),
        }),
        response: {
          200: deviceSchema.describe('We know this phone. Now we also know that it is still there'),
          201: deviceSchema.describe('It is new, or it was the phone of somebody else'),
        },
      },
    },
    async (req, reply) => {
      const { deviceId, isNew } = await withTransaction(pool, (tx) =>
        addDevice(tx, jobs, accountOf(req).id, req.body),
      );
      return reply.code(isNew ? 201 : 200).send({ id: deviceId });
    },
  );

  app.delete(
    '/me/devices/:deviceId',
    {
      config: account,
      schema: {
        summary: 'Get no more news on this phone',
        description: 'Send it before a sign-out.',
        tags,
        params: z.object({ deviceId: idSchema }),
        response: { 204: z.null(), 404: errorBodySchema },
      },
    },
    async (req, reply) => {
      await removeDevice(createDatabase(pool), accountOf(req).id, req.params.deviceId);
      return reply.code(204).send(null);
    },
  );
};
