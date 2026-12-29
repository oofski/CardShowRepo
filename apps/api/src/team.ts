import {
  auditLog,
  type Database,
  tell,
  type Transaction,
  USER_LOCK,
  users,
  withTransaction,
  writeAudit,
} from '@app/db';
import { isOfDomain } from '@app/domain';
import type { AuthProvider } from '@app/providers';
import { and, asc, desc, eq, inArray, isNotNull, max, ne, or, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { z } from 'zod';

import type { SignedIn } from './access.ts';
import { type LoadedAccount, saveContacts } from './accounts.ts';
import { HttpError } from './errors.ts';

// Our own team: everybody with the rights of an admin (D72). They count only with the second factor, see access.ts.

export const teamMemberSchema = z
  .object({
    handle: z.string(),
    displayName: z.string(),
    email: z.string().nullable().describe('null = none that is confirmed'),
    status: z
      .enum(['active', 'suspended'])
      .describe('suspended: they have no rights until it is over'),
    since: z
      .date()
      .nullable()
      .describe('When they got the rights last. null = by hand, and nobody has written it down'),
    takenOffAt: z.date().nullable().describe('null = they are on the team'),
    hasSecondStep: z
      .boolean()
      .describe('An authenticator app is set up. Without one their rights do not count'),
    isFromMicrosoft: z
      .boolean()
      .describe(
        'Microsoft knows this account by its email. false: once they are taken off, they can still join with another ' +
          'account and a work email, until their account at Microsoft is closed',
      ),
    isYou: z.boolean(),
  })
  .meta({ id: 'TeamMember' });

// Only a yes or a no: the app may not read the tables of Supabase Auth (migration 0021).
const hasSecondStep = sql<boolean>`app.has_second_step(${users.id})`;
const isFromMicrosoft = sql<boolean>`app.is_named_by_microsoft(${users.id}, ${users.email})`;

/** Those who are on the team, and then those who were taken off. */
export async function listTeam(db: Pick<Database, 'select'>, adminId: string) {
  const granted = db
    .select({ entityId: auditLog.entityId, at: max(auditLog.createdAt).as('granted_at') })
    .from(auditLog)
    .where(and(eq(auditLog.entity, 'user'), eq(auditLog.action, 'user.admin_granted')))
    .groupBy(auditLog.entityId)
    .as('granted');
  const { id, handle, displayName, email, status, isAdmin, adminRevokedAt } = users;
  const rows = await db
    .select({
      id,
      handle,
      displayName,
      email,
      status,
      since: granted.at,
      takenOffAt: adminRevokedAt,
      hasSecondStep,
      isFromMicrosoft,
    })
    .from(users)
    .leftJoin(granted, eq(granted.entityId, id))
    .where(or(eq(isAdmin, true), isNotNull(adminRevokedAt)))
    .orderBy(desc(isAdmin), sql`lower(${displayName})`, asc(id));
  return rows.map(({ id: userId, ...member }) => ({ ...member, isYou: userId === adminId }));
}

interface Surroundings {
  pool: Pool;
  auth: AuthProvider;
  /** undefined: nobody gets the rights by their address. */
  domain: string | undefined;
}

/**
 * Whether somebody is on the team. Whoever has signed in with Microsoft, has an address of ours and has typed the code of
 * an authenticator app gets the rights here. A no never says why, or a stranger could learn who is on the team.
 *
 * All of it is from the token, whose signature is checked, and from Supabase Auth. Nothing is from the person: what they
 * write about themselves there, or send to us, is never read.
 */
export async function joinTeam(
  { pool, auth, domain }: Surroundings,
  { token, claims }: Pick<SignedIn, 'token' | 'claims'>,
  { user }: LoadedAccount,
): Promise<'yes' | 'no' | 'after_code'> {
  if (user.isAdmin) return 'yes';
  const isOurs = (email: string | null) =>
    domain !== undefined && email !== null && isOfDomain(email, domain);
  if (user.adminRevokedAt !== null || !claims.cameWithMicrosoft || !isOurs(claims.email)) {
    return 'no';
  }
  // The token can be an hour old, and it does not say by which address Microsoft knows them.
  const contacts = await auth.fetchMicrosoftContacts(token);
  if (contacts === undefined || !isOurs(contacts.email)) return 'no';
  // The account can be older than their work here, and somebody who had the address before can still get into it, with a
  // phone number or a password of their own. So one and the same sign-in needs both, Microsoft and the code, before there
  // are any rights. With an authenticator app of the other one the owner gets no further, and with that of the owner the
  // other one does not.
  if (!claims.hasSecondFactor) return 'after_code';
  // And every phone from before is signed out, which can have typed a code of an app that has gone since.
  await auth.endOtherSessions(token);
  return withTransaction(pool, async (tx) => {
    const [present] = await tx.select().from(users).where(eq(users.id, user.id)).for(USER_LOCK);
    if (present?.isAdmin) return 'yes'; // by another request, at the same moment
    if (present?.status !== 'active' || present.adminRevokedAt !== null) return 'no';
    await saveContacts(tx, user.id, contacts); // the database compares the address once more
    await grant(tx, user.id, { actorId: user.id, how: 'work_email' });
    return 'yes';
  });
}

/** The caller holds the person. */
async function grant(
  tx: Transaction,
  userId: string,
  { actorId, how }: { actorId: string; how: 'work_email' | 'let_in_again' },
): Promise<void> {
  await tx.update(users).set({ isAdmin: true }).where(eq(users.id, userId));
  await writeAudit(tx, {
    actorId,
    action: 'user.admin_granted',
    entity: 'user',
    entityId: userId,
    before: { isAdmin: false },
    after: { isAdmin: true, how },
  });
  const others = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.isAdmin, true), eq(users.status, 'active'), ne(users.id, userId)));
  await tell(
    tx,
    others.map(({ id }) => ({
      kind: 'team_joined',
      groupId: userId,
      refId: userId,
      by: actorId,
      to: 'person',
      userId: id,
    })),
  );
}

/**
 * Everybody on the team, the one who changes something and the one it is about, all at once and in one order. So two
 * who take each other off do it one after the other, and the second one is no admin any more by then.
 */
async function lockTeam(tx: Transaction, actorId: string, handle: string) {
  const [found] = await tx.select({ id: users.id }).from(users).where(eq(users.handle, handle));
  const people = await tx
    .select({
      id: users.id,
      status: users.status,
      isAdmin: users.isAdmin,
      adminRevokedAt: users.adminRevokedAt,
      hasSecondStep,
    })
    .from(users)
    .where(or(eq(users.isAdmin, true), inArray(users.id, [actorId, found?.id ?? actorId])))
    .orderBy(asc(users.id))
    .for(USER_LOCK);
  const actor = people.find(({ id }) => id === actorId);
  if (actor?.status !== 'active' || !actor.isAdmin) {
    throw new HttpError(403, 'forbidden', 'You are not an admin any more');
  }
  const person = people.find(({ id }) => id === found?.id);
  if (person === undefined || (!person.isAdmin && person.adminRevokedAt === null)) {
    throw new HttpError(404, 'not_found', 'This person was never on the team');
  }
  return { person, others: people.filter(({ id }) => id !== person.id) };
}

/** @returns whether they had the rights until now. Once that is saved, see alarmAboutAdmin(). */
export async function takeOffTeam(
  tx: Transaction,
  actorId: string,
  handle: string,
): Promise<boolean> {
  const { person, others } = await lockTeam(tx, actorId, handle);
  if (person.id === actorId) {
    throw new HttpError(409, 'own_account', 'Another admin has to change your account');
  }
  if (!person.isAdmin) return false;
  const canWork = (one: typeof person) =>
    one.isAdmin && one.status === 'active' && one.hasSecondStep;
  if (canWork(person) && !others.some(canWork)) {
    throw new HttpError(409, 'last_admin', 'Nobody else on the team has a second step that works');
  }
  await tx.update(users).set({ isAdmin: false }).where(eq(users.id, person.id)); // and the database writes when
  await writeAudit(tx, {
    actorId,
    action: 'user.admin_revoked',
    entity: 'user',
    entityId: person.id,
    before: { isAdmin: true },
    after: { isAdmin: false },
  });
  return true;
}

/** Only somebody who was on the team before. Everybody else comes by their address, or by hand (docs/RUNBOOK.md). */
export async function letInAgain(tx: Transaction, actorId: string, handle: string): Promise<void> {
  const { person } = await lockTeam(tx, actorId, handle);
  if (person.isAdmin) return;
  if (person.status !== 'active') {
    throw new HttpError(409, 'is_locked', 'This account is locked. Open it again first');
  }
  await grant(tx, person.id, { actorId, how: 'let_in_again' });
}
