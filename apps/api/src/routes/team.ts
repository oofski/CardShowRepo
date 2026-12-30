import { createDatabase, withTransaction } from '@app/db';
import type { AuthProvider } from '@app/providers';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, signedInOf } from '../access.ts';
import { alarmAboutAdmin } from '../accounts.ts';
import { errorBodySchema, type ReportError } from '../errors.ts';
import { handleSchema } from '../fields.ts';
import { joinTeam, letInAgain, listTeam, takeOffTeam, teamMemberSchema } from '../team.ts';

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;
const adminAction = { ...admin, limit: 'adminActions' } as const;
const params = z.object({ handle: handleSchema });
const teamSchema = z.object({ team: z.array(teamMemberSchema) });

interface TeamRouteOptions {
  pool: Pool;
  auth: AuthProvider;
  reportError: ReportError;
  adminsNeedSecondFactor: boolean;
  teamEmailDomain: string | undefined;
}

/** The door for our own team, and who is on it. */
export const teamRoutes: FastifyPluginAsyncZod<TeamRouteOptions> = async (
  app,
  { pool, auth, reportError, adminsNeedSecondFactor, teamEmailDomain: domain },
) => {
  const db = createDatabase(pool);

  app.post(
    '/me/team',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'Ask to be let in to the team',
        description:
          'Whoever has signed in with Microsoft, has a work email of ours and has typed the code of a second factor gets ' +
          'the rights of an admin, unless an admin has taken this account off the team. Their other sign-ins end then. ' +
          'For everybody else it changes nothing, and does not say why. The same again is fine. Load GET /me after a yes.',
        tags: ['Account'],
        response: {
          200: z.object({
            isOnTeam: z.boolean(),
            needsCode: z
              .boolean()
              .describe(
                'They have to type the code of a second factor first. Without isOnTeam: ask again after that, and they ' +
                  'are on the team. With isOnTeam: their rights do not count before',
              ),
          }),
        },
      },
    },
    async (req) => {
      const signedIn = signedInOf(req);
      const answer = await joinTeam({ pool, auth, domain }, signedIn, accountOf(req));
      const isOnTeam = answer === 'yes';
      const isWeak = adminsNeedSecondFactor && !signedIn.claims.hasSecondFactor;
      return { isOnTeam, needsCode: answer === 'after_code' || (isOnTeam && isWeak) };
    },
  );

  app.get(
    '/admin/team',
    {
      config: admin,
      schema: {
        summary: 'See who is on the team',
        description:
          'Everybody with the rights of an admin, by their name, and then everybody who was taken off.',
        tags,
        response: { 200: teamSchema },
      },
    },
    async (req) => ({ team: await listTeam(db, accountOf(req).id) }),
  );

  app.delete(
    '/admin/team/:handle',
    {
      config: adminAction,
      schema: {
        summary: 'Take somebody off the team',
        description:
          'They lose the rights with their next request, and do not get them back by signing in to this account again. ' +
          'Another account of theirs with a work email can still join: see isFromMicrosoft, and close their account at ' +
          'Microsoft first. The same again changes nothing. A 409 is own_account (it is you: another admin has to do it) or last_admin ' +
          '(nobody else on the team has a second step that works, so nobody could do anything any more).',
        tags,
        params,
        response: { 200: teamSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { id: adminId } = accountOf(req);
      const isNew = await withTransaction(pool, (tx) =>
        takeOffTeam(tx, adminId, req.params.handle),
      );
      if (isNew) alarmAboutAdmin(reportError, req.id, 'admin_taken_off');
      return { team: await listTeam(db, adminId) };
    },
  );

  app.post(
    '/admin/team/:handle',
    {
      config: adminAction,
      schema: {
        summary: 'Let somebody in to the team again',
        description:
          'Only somebody who was taken off, and they have the rights at once. The same again changes nothing. A 409 is ' +
          'is_locked: the account is locked, so open it again first.',
        tags,
        params,
        response: { 200: teamSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { id: adminId } = accountOf(req);
      await withTransaction(pool, (tx) => letInAgain(tx, adminId, req.params.handle));
      return { team: await listTeam(db, adminId) };
    },
  );
};
