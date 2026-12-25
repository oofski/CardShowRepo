import { businessConfig } from '@app/config';
import { type Database, sellerAccounts, sellerMembers, type Transaction, users } from '@app/db';
import { type Account, verificationLevel } from '@app/domain';
import type { ConfirmedContacts } from '@app/providers';
import { and, asc, eq, sql } from 'drizzle-orm';

import { writeAudit } from './audit.ts';
import { HttpError } from './errors.ts';

type Reader = Pick<Database, 'select'>;
type UserRow = typeof users.$inferSelect;

/**
 * Makes changes to one user wait for each other. A plain FOR UPDATE would also block every new row that
 * refers to the user, such as an audit entry, and two admins who change each other would deadlock.
 */
const USER_LOCK = 'no key update';

export interface Membership {
  sellerId: string;
  role: 'owner' | 'staff';
  plan: (typeof sellerAccounts.$inferSelect)['plan'];
  payoutsEnabled: boolean;
}

export interface LoadedAccount extends Account {
  user: UserRow;
  memberships: Membership[];
}

/** Read on every request, so a suspension or a removed staff member takes effect at once. */
export async function loadAccount(db: Reader, userId: string): Promise<LoadedAccount | undefined> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (user === undefined) return undefined;
  const memberships = await db
    .select({
      sellerId: sellerMembers.sellerId,
      role: sellerMembers.role,
      plan: sellerAccounts.plan,
      payoutsEnabled: sellerAccounts.payoutsEnabled,
    })
    .from(sellerMembers)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sellerMembers.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    // Staff cannot act for a suspended seller.
    .where(and(eq(sellerMembers.userId, userId), eq(users.status, 'active')))
    .orderBy(asc(sellerMembers.createdAt));
  const { id, status, isAdmin } = user;
  return { id, status, isAdmin, verificationLevel: user.verificationLevel, memberships, user };
}

/**
 * Works out the level again from what is known about the user. Call it in the same transaction as any
 * change to those facts: confirmed contact details, payouts, or an admin's decision.
 */
export async function updateVerificationLevel(
  tx: Transaction,
  userId: string,
  actorId: string | null,
): Promise<UserRow> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for(USER_LOCK);
  if (user === undefined) throw new Error('There is no such user');
  const [seller] = await tx
    .select({ payoutsEnabled: sellerAccounts.payoutsEnabled })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.ownerUserId, userId));
  const level = verificationLevel(
    {
      emailConfirmed: user.emailConfirmedAt !== null,
      phoneConfirmed: user.phoneConfirmedAt !== null,
      payoutsEnabled: seller?.payoutsEnabled ?? false,
      trustedByAdmin: user.trustedAt !== null,
      completedSales: 0, // sales arrive in M4, and M5 completes them
    },
    businessConfig.trustedLevel,
  );
  if (level === user.verificationLevel) return user;
  const [updated] = await tx
    .update(users)
    .set({ verificationLevel: level })
    .where(eq(users.id, userId))
    .returning();
  if (updated === undefined) throw new Error('The level was not saved');
  await writeAudit(tx, {
    actorId,
    action: 'user.level_changed',
    entity: 'user',
    entityId: userId,
    before: { verificationLevel: user.verificationLevel },
    after: { verificationLevel: level },
  });
  return updated;
}

export interface NewAccount {
  userId: string;
  handle: string;
  displayName: string;
  /** The minimum age that the person confirmed. */
  ageConfirmed: number;
  contacts: ConfirmedContacts;
}

export async function createAccount(
  tx: Transaction,
  { userId, handle, displayName, ageConfirmed, contacts }: NewAccount,
): Promise<UserRow> {
  const created = await tx
    .insert(users)
    .values({
      id: userId,
      handle,
      displayName,
      ageConfirmed,
      ageConfirmedAt: sql`now()`,
      ...contacts,
    })
    .onConflictDoNothing()
    .returning();
  if (created.length === 0) {
    const existing = await tx.select().from(users).where(eq(users.id, userId));
    throw existing.length > 0
      ? new HttpError(409, 'account_exists', 'You already have an account')
      : new HttpError(409, 'handle_taken', 'This handle is taken');
  }
  await writeAudit(tx, {
    actorId: userId,
    action: 'user.created',
    entity: 'user',
    entityId: userId,
    after: { ageConfirmed },
  });
  return updateVerificationLevel(tx, userId, null);
}

/** Saves what the auth provider says is confirmed now. This can also lower the level. */
export async function saveContacts(
  tx: Transaction,
  userId: string,
  contacts: ConfirmedContacts,
): Promise<UserRow> {
  await tx.update(users).set(contacts).where(eq(users.id, userId));
  return updateVerificationLevel(tx, userId, null);
}

export async function renameUser(
  db: Pick<Database, 'update'>,
  userId: string,
  displayName: string,
): Promise<UserRow> {
  const [user] = await db
    .update(users)
    .set({ displayName })
    .where(eq(users.id, userId))
    .returning();
  if (user === undefined) throw new Error('There is no such user');
  return user;
}

export async function findByHandle(db: Reader, handle: string): Promise<UserRow> {
  const [user] = await db.select().from(users).where(eq(users.handle, handle));
  if (user === undefined) throw noSuchUser();
  return user;
}

export interface Moderation {
  handle: string;
  actorId: string;
  status?: UserRow['status'] | undefined;
  trusted?: boolean | undefined;
}

/** An admin suspends someone or decides about level 3. */
export async function moderateUser(
  tx: Transaction,
  { handle, actorId, status, trusted }: Moderation,
): Promise<UserRow> {
  const [user] = await tx.select().from(users).where(eq(users.handle, handle)).for(USER_LOCK);
  if (user === undefined) throw noSuchUser();
  if (user.id === actorId) {
    throw new HttpError(409, 'own_account', 'Another admin has to change your account');
  }
  const change = { actorId, entity: 'user', entityId: user.id } as const;

  if (status !== undefined && status !== user.status) {
    await tx.update(users).set({ status }).where(eq(users.id, user.id));
    await writeAudit(tx, {
      ...change,
      action: 'user.status_changed',
      before: { status: user.status },
      after: { status },
    });
  }
  const wasTrusted = user.trustedAt !== null;
  if (trusted !== undefined && trusted !== wasTrusted) {
    if (trusted && user.verificationLevel < 2) {
      throw new HttpError(409, 'level_too_low', 'The ID and payout account are not checked yet');
    }
    const trustedAt = trusted ? sql`now()` : null;
    await tx.update(users).set({ trustedAt }).where(eq(users.id, user.id));
    await writeAudit(tx, {
      ...change,
      action: 'user.trust_changed',
      before: { trusted: wasTrusted },
      after: { trusted },
    });
  }
  return updateVerificationLevel(tx, user.id, actorId);
}

function noSuchUser(): HttpError {
  return new HttpError(404, 'not_found', 'There is no such user');
}
