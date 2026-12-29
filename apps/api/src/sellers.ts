import { businessConfig } from '@app/config';
import {
  createDatabase,
  type Database,
  type JobSender,
  sellerAccounts,
  sellerInvites,
  sellerMembers,
  tell,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import type { GRANTED_PLANS } from '@app/domain';
import { type PaymentDependencies, syncPayouts, updatePlan } from '@app/payments';
import { ProviderRefusedError } from '@app/providers';
import { and, asc, eq, gt, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';

import { findByHandle } from './accounts.ts';
import { HttpError, paymentsOff } from './errors.ts';

type Reader = Pick<Database, 'select'>;

const pendingInvite = () =>
  and(
    isNull(sellerInvites.acceptedAt),
    isNull(sellerInvites.revokedAt),
    gt(sellerInvites.expiresAt, sql`now()`),
  );

/**
 * What has kept the collection of this person until now becomes their shop, with all its cards. It was opened today
 * then: the lists and the numbers of shops go by that.
 */
export async function openSellerAccount(tx: Transaction, ownerUserId: string) {
  const [seller] = await tx
    .insert(sellerAccounts)
    .values({ ownerUserId })
    .onConflictDoUpdate({
      target: sellerAccounts.ownerUserId,
      set: { isShop: true, createdAt: sql`now()` },
      setWhere: eq(sellerAccounts.isShop, false),
    })
    .returning();
  if (seller === undefined) {
    throw new HttpError(409, 'seller_exists', 'You already have a seller account');
  }
  await addOwner(tx, seller.id, ownerUserId);
  await writeAudit(tx, {
    actorId: ownerUserId,
    action: 'seller.opened',
    entity: 'seller_account',
    entityId: seller.id,
    after: { plan: seller.plan },
  });
  return seller;
}

/** Not twice: whoever had a collection is there already. */
export const addOwner = (tx: Transaction, sellerId: string, userId: string) =>
  tx
    .insert(sellerMembers)
    .values({ sellerId, userId, role: 'owner' })
    .onConflictDoNothing({ target: [sellerMembers.sellerId, sellerMembers.userId] });

/** A seller, and what the provider needs to know about the owner. */
export async function loadSeller(db: Reader, sellerId: string) {
  const [found] = await db
    .select({ seller: sellerAccounts, email: users.email, handle: users.handle })
    .from(sellerAccounts)
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(eq(sellerAccounts.id, sellerId));
  if (found === undefined) throw new Error('There is no such seller');
  return found;
}

const payoutsBlocked = () =>
  new HttpError(409, 'payouts_blocked', 'We cannot pay you at the moment. Write to us');

/** A page of the provider: the check of the seller, or what they were paid once that is done. */
export async function startOnboarding(
  deps: PaymentDependencies,
  sellerId: string,
): Promise<{ url: string }> {
  const { pool, payments } = deps;
  const db = createDatabase(pool);
  const { seller, email, handle } = await loadSeller(db, sellerId);
  const { enabled, need } = payoutsOf(seller);
  if (need === 'support') throw payoutsBlocked();
  let accountRef = seller.providerAccountId;
  if (accountRef === null) {
    if (!payments.isOn) throw paymentsOff(); // whoever has one can still see what they were paid
    if (email === null) throw new Error('This needs a confirmed email address');
    const { providerVersion: version } = seller;
    const created = await payments.createSellerAccount({ sellerId, email, handle, version });
    await db
      .update(sellerAccounts)
      .set({
        providerAccountId: created.accountRef,
        payoutsNeed: null,
        // An answer about an older account that comes now is not for this one.
        providerVersion: sql`${sellerAccounts.providerVersion} + 1`,
      })
      .where(and(eq(sellerAccounts.id, sellerId), isNull(sellerAccounts.providerAccountId)));
    // Another request can have been first, with an account of its own after a change of the email address.
    accountRef = (await loadSeller(db, sellerId)).seller.providerAccountId;
    if (accountRef === null) throw new Error('The account was not saved');
  }
  const page = enabled && need === null ? 'dashboard' : 'onboarding';
  try {
    return await payments.createSellerLink({ accountRef, page });
  } catch (error) {
    if (!(error instanceof ProviderRefusedError)) throw error;
    // The provider can have closed the account, and we have not heard of it yet.
    await syncPayouts(deps, sellerId);
    if ((await loadPayouts(db, sellerId)).need === 'support') throw payoutsBlocked();
    throw error;
  }
}

export async function loadPayouts(db: Reader, sellerId: string) {
  return payoutsOf((await loadSeller(db, sellerId)).seller);
}

/**
 * What was copied from the provider last. Our support takes a closed account away (docs/RUNBOOK.md). Then that
 * was about the old one, and the seller begins again.
 */
export function payoutsOf(seller: typeof sellerAccounts.$inferSelect) {
  const { providerAccountId, payoutsEnabled: enabled, payoutsNeed: need } = seller;
  return providerAccountId === null ? { enabled: false, need: null } : { enabled, need };
}

export interface PlanGrant {
  /** Of the owner. */
  handle: string;
  /** null = none any more. */
  grantedPlan: (typeof GRANTED_PLANS)[number] | null;
  actorId: string;
}

/**
 * Gives a seller a plan without a payment, or takes it back. What they pay for is cancelled by a job, and runs
 * to its end.
 */
export async function grantPlan(
  tx: Transaction,
  jobs: JobSender,
  { handle, grantedPlan, actorId }: PlanGrant,
): Promise<string> {
  const owner = await findByHandle(tx, handle);
  const isTheirs = and(eq(sellerAccounts.ownerUserId, owner.id), eq(sellerAccounts.isShop, true));
  const [seller] = await tx.select().from(sellerAccounts).where(isTheirs).for('no key update');
  if (seller === undefined) {
    throw new HttpError(404, 'not_found', 'This person has no seller account');
  }
  if (owner.id === actorId) {
    throw new HttpError(409, 'own_account', 'Another admin has to change your plan');
  }
  if (seller.grantedPlan === grantedPlan) return seller.id;
  await tx.update(sellerAccounts).set({ grantedPlan }).where(isTheirs);
  await writeAudit(tx, {
    actorId,
    action: 'seller.plan_granted',
    entity: 'seller_account',
    entityId: seller.id,
    before: { grantedPlan: seller.grantedPlan },
    after: { grantedPlan },
  });
  await updatePlan(tx, seller.id, actorId);
  await jobs.send(tx, 'sellers.sync', { sellerId: seller.id, what: 'plan' });
  return seller.id;
}

export async function listMembers(db: Reader, sellerId: string) {
  return db
    .select({
      userId: sellerMembers.userId,
      handle: users.handle,
      displayName: users.displayName,
      role: sellerMembers.role,
      since: sellerMembers.createdAt,
    })
    .from(sellerMembers)
    .innerJoin(users, eq(users.id, sellerMembers.userId))
    .where(eq(sellerMembers.sellerId, sellerId))
    .orderBy(asc(sellerMembers.createdAt));
}

/** Also takes back the open invites to their address. Otherwise they could rejoin by themselves. */
export async function removeStaff(
  tx: Transaction,
  { sellerId, userId, actorId }: { sellerId: string; userId: string; actorId: string },
): Promise<void> {
  // Invites first, in the same order as acceptInvite. The other way around the two can deadlock.
  const address = tx
    .select({ email: sql`lower(${users.email})` })
    .from(users)
    .where(eq(users.id, userId));
  await revokePendingInvites(tx, {
    sellerId,
    actorId,
    which: inArray(sellerInvites.email, address),
  });
  const removed = await tx
    .delete(sellerMembers)
    .where(
      and(
        eq(sellerMembers.sellerId, sellerId),
        eq(sellerMembers.userId, userId),
        eq(sellerMembers.role, 'staff'),
      ),
    )
    .returning();
  if (removed.length === 0) {
    throw new HttpError(404, 'not_found', 'This person is not on your staff');
  }
  await writeAudit(tx, {
    actorId,
    action: 'seller.staff_removed',
    entity: 'seller_account',
    entityId: sellerId,
    before: { userId, role: 'staff' },
  });
}

/** Inviting the same address again starts the waiting time anew. */
export async function inviteStaff(
  tx: Transaction,
  { sellerId, email, actorId }: { sellerId: string; email: string; actorId: string },
) {
  const [seller] = await tx
    .select({ plan: sellerAccounts.plan })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.id, sellerId));
  if (seller === undefined || !businessConfig.plans[seller.plan].staffLogins) {
    throw new HttpError(403, 'plan_required', 'Your plan does not include staff logins');
  }
  const minutes = businessConfig.windows.staffInviteMinutes;
  const expiresAt = sql<Date>`now() + make_interval(mins => ${minutes})`;
  const [invite] = await tx
    .insert(sellerInvites)
    .values({ sellerId, email, expiresAt })
    .onConflictDoUpdate({
      target: [sellerInvites.sellerId, sellerInvites.email],
      targetWhere: sql`${sellerInvites.acceptedAt} is null and ${sellerInvites.revokedAt} is null`,
      set: { expiresAt },
    })
    .returning();
  if (invite === undefined) throw new Error('The invite was not saved');
  await writeAudit(tx, {
    actorId,
    action: 'seller.staff_invited',
    entity: 'seller_account',
    entityId: sellerId,
    after: { inviteId: invite.id },
  });
  // The answer says nothing about it: the seller does not learn whether this address has an account.
  const invited = await tx
    .select({ userId: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, isNotNull(users.emailConfirmedAt)));
  const about = { kind: 'staff_invited', groupId: invite.id, refId: invite.id } as const;
  await tell(
    tx,
    invited.map(({ userId }) => ({ ...about, by: actorId, to: 'person', userId }) as const),
  );
  return invite;
}

export async function listPendingInvites(db: Reader, sellerId: string) {
  return db
    .select()
    .from(sellerInvites)
    .where(and(eq(sellerInvites.sellerId, sellerId), pendingInvite()))
    .orderBy(asc(sellerInvites.createdAt));
}

export async function revokeInvite(
  tx: Transaction,
  { sellerId, inviteId, actorId }: { sellerId: string; inviteId: string; actorId: string },
): Promise<void> {
  const which = eq(sellerInvites.id, inviteId);
  const count = await revokePendingInvites(tx, { sellerId, actorId, which });
  if (count === 0) throw noSuchInvite();
}

async function revokePendingInvites(
  tx: Transaction,
  { sellerId, actorId, which }: { sellerId: string; actorId: string; which: SQL },
): Promise<number> {
  const revoked = await tx
    .update(sellerInvites)
    .set({ revokedAt: sql`now()` })
    .where(and(which, eq(sellerInvites.sellerId, sellerId), pendingInvite()))
    .returning({ inviteId: sellerInvites.id });
  for (const { inviteId } of revoked) {
    await writeAudit(tx, {
      actorId,
      action: 'seller.invite_revoked',
      entity: 'seller_account',
      entityId: sellerId,
      before: { inviteId },
    });
  }
  return revoked.length;
}

/** The pending invites for an email address, from sellers that may trade. */
export async function listInvitesFor(db: Reader, email: string) {
  return db
    .select({
      id: sellerInvites.id,
      sellerHandle: users.handle,
      sellerName: users.displayName,
      expiresAt: sellerInvites.expiresAt,
    })
    .from(sellerInvites)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sellerInvites.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(and(eq(sellerInvites.email, email), eq(users.status, 'active'), pendingInvite()))
    .orderBy(asc(sellerInvites.createdAt));
}

export async function acceptInvite(
  tx: Transaction,
  { inviteId, userId, email }: { inviteId: string; userId: string; email: string },
) {
  // The lock lets one of two simultaneous calls win, also against a seller who revokes the invite.
  const [invite] = await tx
    .select({ sellerId: sellerInvites.sellerId })
    .from(sellerInvites)
    .where(and(eq(sellerInvites.id, inviteId), eq(sellerInvites.email, email), pendingInvite()))
    .for('update');
  // The same answer for someone else's invite, so that ids cannot be probed.
  if (invite === undefined) throw noSuchInvite();
  const { sellerId } = invite;
  const [seller] = await tx
    .select({
      plan: sellerAccounts.plan,
      payoutsEnabled: sellerAccounts.payoutsEnabled,
      seller: { handle: users.handle, displayName: users.displayName },
    })
    .from(sellerAccounts)
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(and(eq(sellerAccounts.id, sellerId), eq(users.status, 'active')));
  if (seller === undefined) throw noSuchInvite();
  if (!businessConfig.plans[seller.plan].staffLogins) {
    throw new HttpError(409, 'plan_required', 'The plan of this seller has no staff logins');
  }
  const added = await tx
    .insert(sellerMembers)
    .values({ sellerId, userId, role: 'staff' })
    .onConflictDoNothing({ target: [sellerMembers.sellerId, sellerMembers.userId] })
    .returning();
  if (added.length === 0) {
    throw new HttpError(409, 'already_member', 'You already belong to this seller');
  }
  await tx
    .update(sellerInvites)
    .set({ acceptedAt: sql`now()` })
    .where(eq(sellerInvites.id, inviteId));
  await writeAudit(tx, {
    actorId: userId,
    action: 'seller.staff_joined',
    entity: 'seller_account',
    entityId: sellerId,
    after: { userId, role: 'staff', inviteId },
  });
  return { sellerId, role: 'staff' as const, ...seller };
}

function noSuchInvite(): HttpError {
  return new HttpError(404, 'not_found', 'There is no such pending invite');
}
