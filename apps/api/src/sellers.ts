import { businessConfig } from '@app/config';
import {
  type Database,
  sellerAccounts,
  sellerInvites,
  sellerMembers,
  type Transaction,
  users,
} from '@app/db';
import type { PayoutProvider } from '@app/providers';
import { and, asc, eq, gt, inArray, isNull, type SQL, sql } from 'drizzle-orm';

import { writeAudit } from './audit.ts';
import { HttpError } from './errors.ts';

type Reader = Pick<Database, 'select'>;

const pendingInvite = () =>
  and(
    isNull(sellerInvites.acceptedAt),
    isNull(sellerInvites.revokedAt),
    gt(sellerInvites.expiresAt, sql`now()`),
  );

export async function openSellerAccount(tx: Transaction, ownerUserId: string) {
  const [seller] = await tx
    .insert(sellerAccounts)
    .values({ ownerUserId })
    .onConflictDoNothing({ target: sellerAccounts.ownerUserId })
    .returning();
  if (seller === undefined) {
    throw new HttpError(409, 'seller_exists', 'You already have a seller account');
  }
  await tx
    .insert(sellerMembers)
    .values({ sellerId: seller.id, userId: ownerUserId, role: 'owner' });
  await writeAudit(tx, {
    actorId: ownerUserId,
    action: 'seller.opened',
    entity: 'seller_account',
    entityId: seller.id,
    after: { plan: seller.plan },
  });
  return seller;
}

/** Calls the provider outside a transaction, so a slow provider holds no locks. */
export async function startOnboarding(
  db: Database,
  payouts: PayoutProvider,
  sellerId: string,
): Promise<{ url: string }> {
  const [seller] = await db
    .select({ providerAccountId: sellerAccounts.providerAccountId })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.id, sellerId));
  let providerAccountId = seller?.providerAccountId;
  if (providerAccountId === null || providerAccountId === undefined) {
    ({ providerAccountId } = await payouts.createAccount({ sellerId }));
    await db
      .update(sellerAccounts)
      .set({ providerAccountId })
      .where(and(eq(sellerAccounts.id, sellerId), isNull(sellerAccounts.providerAccountId)));
  }
  return payouts.createOnboardingLink({ providerAccountId });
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
    .select({ plan: sellerAccounts.plan, payoutsEnabled: sellerAccounts.payoutsEnabled })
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
