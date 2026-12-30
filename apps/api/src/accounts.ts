import {
  bids,
  type Database,
  endBids,
  type JobSender,
  notices,
  pushDevices,
  sellerAccounts,
  sellerMembers,
  type Transaction,
  updateVerificationLevel,
  USER_LOCK,
  users,
  writeAudit,
} from '@app/db';
import type { Account } from '@app/domain';
import type { ConfirmedContacts } from '@app/providers';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';

import { HttpError, type ReportError } from './errors.ts';
import { endNotice, lockNotice, sendNotice, type Words } from './notices.ts';

type Reader = Pick<Database, 'select'>;
type UserRow = typeof users.$inferSelect;

export interface Membership {
  sellerId: string;
  role: 'owner' | 'staff';
  plan: (typeof sellerAccounts.$inferSelect)['plan'];
  payoutsEnabled: boolean;
  /** The owner, as everybody sees them. */
  seller: { handle: string; displayName: string };
}

export interface LoadedAccount extends Account {
  user: UserRow;
  /** Of shops. What keeps only the collection of somebody is none, and stands in `collector`. */
  memberships: Membership[];
  collector: Membership | undefined;
}

/** Whose offers and conversations somebody reads and answers: also those about the cards of their own collection. */
export const answersFor = ({
  memberships,
  collector,
}: Pick<LoadedAccount, 'memberships' | 'collector'>): Membership[] =>
  collector === undefined ? memberships : [...memberships, collector];

/** Read on every request, so a suspension or a removed staff member takes effect at once. */
export async function loadAccount(db: Reader, userId: string): Promise<LoadedAccount | undefined> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (user === undefined) return undefined;
  const all = await readMemberships(db, userId);
  const { id, status, isAdmin, verificationLevel } = user;
  const memberships = all.filter(({ isShop }) => isShop);
  const collector = all.find(({ isShop, role }) => !isShop && role === 'owner');
  return { id, status, isAdmin, verificationLevel, memberships, collector, user };
}

/** The shops that somebody owns or works for. */
export const loadMemberships = async (db: Reader, userId: string): Promise<Membership[]> =>
  (await readMemberships(db, userId)).filter(({ isShop }) => isShop);

/** Without those of a seller who is suspended: the staff cannot act for them. */
async function readMemberships(db: Reader, userId: string) {
  return db
    .select({
      isShop: sellerAccounts.isShop,
      sellerId: sellerMembers.sellerId,
      role: sellerMembers.role,
      plan: sellerAccounts.plan,
      payoutsEnabled: sellerAccounts.payoutsEnabled,
      seller: { handle: users.handle, displayName: users.displayName },
    })
    .from(sellerMembers)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sellerMembers.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(and(eq(sellerMembers.userId, userId), eq(users.status, 'active')))
    .orderBy(asc(sellerMembers.createdAt));
}

export interface NewAccount {
  userId: string;
  handle: string;
  displayName: string;
  /** The minimum age that the person confirmed. */
  ageConfirmed: number;
  /** The version of the terms that they have agreed to. */
  termsAgreed: string | undefined;
  contacts: ConfirmedContacts;
}

export async function createAccount(
  tx: Transaction,
  { userId, handle, displayName, ageConfirmed, termsAgreed, contacts }: NewAccount,
): Promise<UserRow> {
  const created = await tx
    .insert(users)
    .values({
      id: userId,
      handle,
      displayName,
      ageConfirmed,
      ageConfirmedAt: sql`now()`,
      ...(termsAgreed !== undefined && { termsAgreed, termsAgreedAt: sql`now()` }),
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
    after: { ageConfirmed, termsAgreed },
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

/**
 * Refuses every sign-in from before this moment from now on, and sends no news to any phone. Call it after the auth
 * provider has ended them, or a phone could get a new one in between.
 */
export async function endSignIns(tx: Transaction, userId: string): Promise<void> {
  await tx
    .update(users)
    .set({ signedOutAt: sql`now()` })
    .where(eq(users.id, userId));
  await tx.delete(pushDevices).where(eq(pushDevices.userId, userId));
}

/** Never goes back: a phone with an older app sends an older version. Each new yes stays in the history. */
export async function agreeToTerms(
  tx: Transaction,
  userId: string,
  version: string,
): Promise<UserRow> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for(USER_LOCK);
  if (user === undefined) throw new Error('There is no such user');
  const before = { termsAgreed: user.termsAgreed };
  if (before.termsAgreed !== null && before.termsAgreed >= version) return user;
  const [agreed = user] = await tx
    .update(users)
    .set({ termsAgreed: version, termsAgreedAt: sql`now()` })
    .where(eq(users.id, userId))
    .returning();
  await writeAudit(tx, {
    actorId: userId,
    action: 'user.terms_agreed',
    entity: 'user',
    entityId: userId,
    before,
    after: { termsAgreed: version },
  });
  return agreed;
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
  userId: string;
  actorId: string;
  status?: UserRow['status'] | undefined;
  trusted?: boolean | undefined;
  /** Needed with suspended. */
  reason?: Words['reason'] | undefined;
  /** What the person reads: why they are suspended, or why not any more. */
  note?: string | undefined;
}

const isSuspensionOf = (userId: string) =>
  and(eq(notices.userId, userId), eq(notices.kind, 'suspended'), ne(notices.status, 'withdrawn'));

/** The notice of someone who is suspended. null = it was before M6. */
export async function findSuspension(db: Reader, userId: string): Promise<string | null> {
  const [notice] = await db.select({ id: notices.id }).from(notices).where(isSuspensionOf(userId));
  return notice?.id ?? null;
}

/**
 * A person whom an admin is about to change, and the admin. Both in one statement and in one order: two admins who
 * suspend each other then do it one after the other, and the second one is locked out by then. Otherwise there
 * would be none left.
 */
export async function lockForAdmin(
  tx: Transaction,
  actorId: string,
  userId: string,
): Promise<UserRow> {
  const people = await tx
    .select()
    .from(users)
    .where(inArray(users.id, [actorId, userId]))
    .orderBy(asc(users.id))
    .for(USER_LOCK);
  const actor = people.find(({ id }) => id === actorId);
  const user = people.find(({ id }) => id === userId);
  if (user === undefined) throw noSuchUser();
  if (actor?.status !== 'active' || !actor.isAdmin) {
    throw new HttpError(403, 'forbidden', 'You are not an admin any more');
  }
  return user;
}

/**
 * An admin suspends someone, lets them in again, or decides about level 3.
 *
 * @returns whether an admin is locked out now. Once that is saved, see alarmAboutAdmin().
 */
export async function moderateUser(
  tx: Transaction,
  jobs: JobSender,
  { userId, actorId, status, trusted, reason, note }: Moderation,
): Promise<boolean> {
  if (userId === actorId) {
    throw new HttpError(409, 'own_account', 'Another admin has to change your account');
  }
  const user = await lockForAdmin(tx, actorId, userId);
  const change = { actorId, entity: 'user', entityId: userId } as const;
  const isNew = status !== undefined && status !== user.status;

  if (isNew) {
    await tx.update(users).set({ status }).where(eq(users.id, userId));
    await writeAudit(tx, {
      ...change,
      action: 'user.status_changed',
      before: { status: user.status },
      after: { status },
    });
    if (status === 'suspended') {
      if (reason === undefined || note === undefined) throw new Error('They have to read why');
      // For good, or all of them would come back at one moment and show who has made them.
      const end = { status: 'expired', endedBecause: 'suspended' } as const;
      await endBids(tx, actorId, eq(bids.buyerId, userId), end);
      await lockOut(tx, jobs, userId);
      await sendNotice(tx, {
        adminId: actorId,
        userId,
        words: { reason, note },
        kind: 'suspended',
      });
    } else {
      const notice = await lockNotice(tx, isSuspensionOf(userId));
      if (notice !== undefined) await endNotice(tx, actorId, notice, 'withdrawn', note ?? null);
    }
  }
  const wasTrusted = user.trustedAt !== null;
  if (trusted !== undefined && trusted !== wasTrusted) {
    if (trusted && user.verificationLevel < 2) {
      throw new HttpError(409, 'level_too_low', 'The ID and payout account are not checked yet');
    }
    const trustedAt = trusted ? sql`now()` : null;
    await tx.update(users).set({ trustedAt }).where(eq(users.id, userId));
    await writeAudit(tx, {
      ...change,
      action: 'user.trust_changed',
      before: { trusted: wasTrusted },
      after: { trusted },
    });
  }
  await updateVerificationLevel(tx, userId, actorId);
  return isNew && status === 'suspended' && user.isAdmin;
}

/** Perhaps somebody else has the account of the one who did it, and there may be no other admin left to see it. */
export function alarmAboutAdmin(
  reportError: ReportError,
  requestId: string,
  code: 'admin_suspended' | 'admin_taken_off' = 'admin_suspended',
): void {
  const alarm = { name: 'AdminAlarm', code };
  reportError(Object.assign(new Error('An admin has lost their rights'), alarm), { requestId });
}

/** What a person who is suspended cannot end themselves any more. The caller holds them. */
async function lockOut(tx: Transaction, jobs: JobSender, userId: string): Promise<void> {
  // They would go on paying for their plan.
  const isTheirs = eq(sellerAccounts.ownerUserId, userId);
  const owned = await tx.select({ id: sellerAccounts.id }).from(sellerAccounts).where(isTheirs);
  for (const { id } of owned) {
    await jobs.send(tx, 'sellers.sync', { sellerId: id, what: 'plan' });
  }
}

function noSuchUser(): HttpError {
  return new HttpError(404, 'not_found', 'There is no such user');
}
