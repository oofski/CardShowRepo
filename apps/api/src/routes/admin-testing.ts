import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { errorBodySchema, HttpError } from '../errors.ts';
import { idSchema } from '../fields.ts';
import { startTesting } from '../test-world/start-testing.ts';
import type { TestWorld } from '../test-world/world.ts';

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;

const testPersonSchema = z
  .object({
    id: idSchema.describe('Goes into the address: /v1/testing/{id}/me in place of /v1/me'),
    handle: z.string(),
    displayName: z.string(),
    email: z.string().describe('Made up. For an invite to the team of a shop'),
  })
  .meta({ id: 'TestPerson' });

/** Where an admin becomes a test buyer or a test seller (D73). What they do as that person is behind another door. */
export const adminTestingRoutes: FastifyPluginAsyncZod<{
  pool: Pool;
  testWorld: TestWorld | undefined;
}> = async (app, { pool, testWorld }) => {
  app.get(
    '/admin/testing',
    {
      config: admin,
      schema: {
        summary: 'See whether there is a testing mode',
        description: 'It says what the settings of the server say, and not whether it works now.',
        tags,
        response: { 200: z.object({ isOn: z.boolean() }) },
      },
    },
    async () => ({ isOn: testWorld !== undefined }),
  );

  app.post(
    '/admin/testing',
    {
      config: { ...admin, limit: 'adminActions' },
      schema: {
        summary: 'Start testing',
        description:
          'Gives the two test people of this admin, and makes what is missing: the two, an example shop and a show ' +
          'that is on now. The first time takes some seconds. Send it again after any failure, it goes on where it was. ' +
          'As one of them, every route of this document has another address: /v1/testing/{id} in place of /v1, with the ' +
          'own access token. There, 403 testing_over says that testing has ended: the second step is too old, the ' +
          'person is off the team, or this is none of their test people. Go back to the real app then. The team shares ' +
          'the test world, and nobody else sees it. A 409 is testing_off: there is no testing mode on this server. ' +
          'With 503 it does not work at the moment, and everything else does.',
        tags,
        response: {
          200: z.object({ buyer: testPersonSchema, seller: testPersonSchema }),
          409: errorBodySchema,
        },
      },
    },
    async (req) => {
      if (testWorld === undefined) {
        throw new HttpError(409, 'testing_off', 'Testing mode is not switched on yet');
      }
      return startTesting(pool, testWorld, accountOf(req).user);
    },
  );
};
