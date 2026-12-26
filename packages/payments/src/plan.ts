import { isDeepStrictEqual } from 'node:util';

import { businessConfig } from '@app/config';
import {
  createDatabase,
  type Database,
  sellerAccounts,
  subscriptions,
  type Transaction,
  users,
  withTransaction,
  writeAudit,
} from '@app/db';
import { cancelWhen, planOf, subscriptionAfter } from '@app/domain';
import type { PaymentProvider, ProviderSubscription } from '@app/providers';
import { and, eq, ne } from 'drizzle-orm';

import type { PaymentDependencies } from './dependencies.ts';
import { lockUnchanged, type SellerRow, untilWritten } from './payouts.ts';

type Reader = Pick<Database, 'select'>;
type Row = typeof subscriptions.$inferSelect;

/**
 * Copies the subscription of a seller, and works out their plan. Before that it cancels what has to end: a
 * plan that was not paid for too long, and one of a seller who is suspended or has a plan from an admin, also
 * when it is still an open page.
 *
 * @param cancelledBy the owner, who does not want it any more.
 */
export function syncPlan(
  deps: PaymentDependencies,
  sellerId: string,
  cancelledBy: string | null = null,
): Promise<void> {
  const { pool, payments } = deps;
  const db = createDatabase(pool);
  return untilWritten(pool, sellerId, async (seen) => {
    const customerRef = seen.billingCustomerId;
    if (customerRef === null) return true;
    const rows = await readRows(db, sellerId);
    const isUnwanted = cancelledBy !== null || (await isPlanUnwanted(db, seen));
    // Before the subscriptions are read: a page that is over now can still have been paid a moment ago.
    const unpaid = await findUnpaid(payments, rows, isUnwanted);
    let found = await payments.readSubscriptions(customerRef);
    if (await cancelWhatEnds(payments, rows, found, isUnwanted)) {
      found = await payments.readSubscriptions(customerRef);
    }
    return withTransaction(pool, async (tx) => {
      if ((await lockUnchanged(tx, seen)) === undefined) return false;
      await copySubscriptions(tx, deps, sellerId, found, cancelledBy);
      const isOver =
        unpaid === undefined ||
        (await endCheckout(tx, unpaid.id, unpaid.providerCheckoutId, cancelledBy));
      await updatePlan(tx, sellerId, cancelledBy);
      return isOver;
    });
  });
}

const readRows = (db: Reader, sellerId: string) =>
  db.select().from(subscriptions).where(eq(subscriptions.sellerId, sellerId));

/** The first time only our own id tells whose it is. */
const isOfRow = (row: Row, { ref, subscriptionId }: ProviderSubscription) =>
  row.providerSubscriptionId === null
    ? row.id === subscriptionId
    : row.providerSubscriptionId === ref;

/**
 * A purchase whose time is over or that nobody wants any more, after its page was closed without a payment.
 * Nobody ever got the link of a page without a reference.
 */
async function findUnpaid(
  payments: PaymentProvider,
  rows: Row[],
  isUnwanted: boolean,
): Promise<Row | undefined> {
  const row = rows.find(({ state }) => state === 'checkout');
  if (row === undefined || (!isUnwanted && row.checkoutExpiresAt > new Date())) return undefined;
  const ref = row.providerCheckoutId;
  return ref === null || (await payments.closeCheckout(ref)) === 'expired' ? row : undefined;
}

async function isPlanUnwanted(db: Reader, seller: SellerRow): Promise<boolean> {
  if (seller.grantedPlan !== null) return true;
  const [owner] = await db
    .select({ status: users.status })
    .from(users)
    .where(eq(users.id, seller.ownerUserId));
  return owner?.status === 'suspended';
}

/** Whether something was cancelled, so that it has to be read again. */
async function cancelWhatEnds(
  payments: PaymentProvider,
  rows: Row[],
  found: ProviderSubscription[],
  isUnwanted: boolean,
): Promise<boolean> {
  const longAgo = Date.now() - businessConfig.windows.planPastDueMinutes * 60_000;
  let hasCancelled = false;
  for (const one of found) {
    const row = rows.find((candidate) => isOfRow(candidate, one));
    const state = row && subscriptionAfter(row.state, one.status);
    if (row === undefined || state === undefined) continue; // a person has to look: see below
    const isOverdue = row.pastDueSince !== null && row.pastDueSince.getTime() <= longAgo;
    const when = cancelWhen({ state, endsAt: one.endsAt, isOverdue, isUnwanted });
    if (when === undefined) continue;
    await payments.cancelSubscription({ subscriptionRef: one.ref, when });
    hasCancelled = true;
  }
  return hasCancelled;
}

/** The caller holds the seller. */
async function copySubscriptions(
  tx: Transaction,
  { reportError }: PaymentDependencies,
  sellerId: string,
  found: ProviderSubscription[],
  actorId: string | null,
): Promise<void> {
  const report = (problem: string, { ref }: ProviderSubscription) =>
    reportError(
      Object.assign(new Error(problem), { name: 'PlanProblem', code: `${problem}.${ref}` }),
      {},
    );
  const rows = await readRows(tx, sellerId);
  for (const one of found) {
    const row = rows.find((candidate) => isOfRow(candidate, one));
    const state = row && subscriptionAfter(row.state, one.status);
    if (row === undefined || state === undefined) {
      // Made by hand, or paid although our page was over. The seller pays, and we give nothing for it.
      if (one.status !== 'ended') report(row === undefined ? 'no_row' : 'came_back', one);
      continue;
    }
    if (one.plan === null && state !== 'ended') report('unknown_price', one); // it keeps its plan
    // Paid in the same moment in which we ended it, because it was not paid. A person has to refund it.
    if (row.state === 'past_due' && state === 'ended' && one.isPaid) report('paid_and_ended', one);
    const plan = one.plan ?? row.plan;
    const priceCents = businessConfig.plans[plan].monthlyPriceCents;
    await changeSubscription(tx, row, actorId, {
      state,
      plan,
      // Who keeps their plan keeps their price. The portal only offers the present ones.
      ...(plan !== row.plan && priceCents !== null && { priceCents }),
      providerSubscriptionId: one.ref,
      periodEndsAt: one.periodEndsAt,
      endsAt: one.endsAt,
      pastDueSince: state === 'past_due' ? (row.pastDueSince ?? new Date()) : null,
    });
  }
}

/** Writes nothing when nothing is new. */
async function changeSubscription(
  tx: Transaction,
  row: Row,
  actorId: string | null,
  change: Partial<Row>,
): Promise<void> {
  const next = { ...row, ...change };
  if (isDeepStrictEqual(next, row)) return;
  await tx.update(subscriptions).set(change).where(eq(subscriptions.id, row.id));
  const factsOf = ({ state, plan, endsAt }: Row) => ({ state, plan, endsAt });
  const [before, after] = [factsOf(row), factsOf(next)];
  if (isDeepStrictEqual(before, after)) return; // it only goes on for another month
  await writeAudit(tx, {
    actorId,
    action: 'subscription.changed',
    entity: 'subscription',
    entityId: row.id,
    before,
    after,
  });
}

/**
 * Ends a purchase that nobody has paid. The caller holds the seller, and has closed the page of it, if there was
 * one. false = it has got a page since. That one is open, so nothing changes.
 */
export async function endCheckout(
  tx: Transaction,
  subscriptionId: string,
  closedPage: string | null,
  actorId: string | null,
): Promise<boolean> {
  const isOpen = and(eq(subscriptions.id, subscriptionId), eq(subscriptions.state, 'checkout'));
  const [row] = await tx.select().from(subscriptions).where(isOpen).for('update');
  if (row === undefined) return true;
  if (row.providerCheckoutId !== null && row.providerCheckoutId !== closedPage) return false;
  await changeSubscription(tx, row, actorId, { state: 'ended' });
  return true;
}

/**
 * The only code that writes the plan of a seller. It follows from what they pay and what an admin gave them.
 * A smaller one takes nothing away (Q19). The caller holds the seller.
 */
export async function updatePlan(
  tx: Transaction,
  sellerId: string,
  actorId: string | null,
): Promise<void> {
  const isThis = eq(sellerAccounts.id, sellerId);
  const [seller] = await tx
    .select({ plan: sellerAccounts.plan, granted: sellerAccounts.grantedPlan })
    .from(sellerAccounts)
    .where(isThis);
  if (seller === undefined) throw new Error('There is no such seller');
  const [subscription] = await tx
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.sellerId, sellerId), ne(subscriptions.state, 'ended')));
  const plan = planOf(seller.granted, subscription);
  if (plan === seller.plan) return;
  await tx.update(sellerAccounts).set({ plan }).where(isThis);
  await writeAudit(tx, {
    actorId,
    action: 'seller.plan_changed',
    entity: 'seller_account',
    entityId: sellerId,
    before: { plan: seller.plan },
    after: { plan },
  });
}
