import { businessConfig } from '@app/config';
import {
  createDatabase,
  type Database,
  items,
  sellerAccounts,
  subscriptions,
  type Transaction,
  USER_LOCK,
  users,
  withTransaction,
  writeAudit,
} from '@app/db';
import { COUNTED_SALE_STATES, type PaidPlan } from '@app/domain';
import { endCheckout, type PaymentDependencies, syncPlan } from '@app/payments';
import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';

import type { Author } from './catalog.ts';
import { HttpError } from './errors.ts';
import { lockSeller } from './items.ts';
import { loadSeller } from './sellers.ts';

type Reader = Pick<Database, 'select' | '$count'>;

const MINUTE = 60_000;
const { plans, windows } = businessConfig;

/** With less time left nobody gets this page again: they still have to type in a card. */
const ENOUGH_TO_PAY = 5 * MINUTE;
/** The provider makes no page that is open for less than 30 minutes. */
const SHORTEST_PAGE = 31 * MINUTE;

const alreadySubscribed = () =>
  new HttpError(409, 'already_subscribed', 'You have a plan already. Change it on its own page');
const otherPlan = () =>
  new HttpError(409, 'other_plan', 'Another plan was chosen at the same moment');

/**
 * The page where a plan is bought. Our row is written before the provider is asked, and its id is the key
 * there. So two taps and a lost answer end up at the same page, and there are never two that can be paid.
 */
export async function startCheckout(
  deps: PaymentDependencies,
  author: Author,
  plan: PaidPlan,
): Promise<{ url: string; expiresAt: Date; isNew: boolean }> {
  const { pool, payments } = deps;
  const { sellerId, userId } = author;
  const db = createDatabase(pool);
  const customerRef = await billingCustomerOf(deps, sellerId);
  // The second time is after a page that is over or for another plan. More only when many ask at once.
  for (let tries = 0; tries < 5; tries += 1) {
    const { row, isNew } = await withTransaction(pool, (tx) => findOrBegin(tx, author, plan));
    if (row.state !== 'checkout') throw alreadySubscribed();
    const { id, priceCents, checkoutExpiresAt: expiresAt, providerCheckoutId } = row;
    const timeLeft = expiresAt.getTime() - Date.now();
    const isFit =
      row.plan === plan &&
      priceCents === plans[plan].monthlyPriceCents &&
      timeLeft > (providerCheckoutId === null ? SHORTEST_PAGE : ENOUGH_TO_PAY);
    // Always with what is in the row, because a key only works for the same request.
    const page = isFit
      ? await payments.openCheckout({
          subscriptionId: id,
          customerRef,
          plan,
          priceCents,
          expiresAt,
        })
      : undefined;
    if (page?.url && (await keepPage(db, id, page.checkoutRef))) {
      return { url: page.url, expiresAt, isNew };
    }
    const checkoutRef = page?.checkoutRef ?? providerCheckoutId;
    if (checkoutRef !== null && (await payments.closeCheckout(checkoutRef)) === 'complete') {
      await syncPlan(deps, sellerId); // paid, and the webhook is still on its way
      throw alreadySubscribed();
    }
    if (page?.url) throw otherPlan(); // somebody has ended our row while we asked for its page
    await withTransaction(pool, async (tx) => {
      await lockSeller(tx, sellerId);
      await endCheckout(tx, id, checkoutRef, userId);
    });
  }
  throw otherPlan();
}

type SubscriptionRow = typeof subscriptions.$inferSelect;

/** A seller has one at most that is not over. It can also be a page that is still open. */
async function findLive(db: Reader, sellerId: string): Promise<SubscriptionRow | undefined> {
  const isTheirs = eq(subscriptions.sellerId, sellerId);
  const [live] = await db
    .select()
    .from(subscriptions)
    .where(and(isTheirs, ne(subscriptions.state, 'ended')));
  return live;
}

/** The purchase or the plan that goes on, or else a new purchase. */
async function findOrBegin(
  tx: Transaction,
  { sellerId, userId }: Author,
  plan: PaidPlan,
): Promise<{ row: SubscriptionRow; isNew: boolean }> {
  // The owner before the seller. An admin can have suspended them since the request began. With the lock we
  // either see that, or the job that follows it finds our row and closes its page.
  const isOwner = eq(users.id, userId);
  const [owner] = await tx
    .select({ status: users.status })
    .from(users)
    .where(isOwner)
    .for(USER_LOCK);
  if (owner?.status !== 'active') {
    throw new HttpError(403, 'account_suspended', 'This account is suspended');
  }
  await lockSeller(tx, sellerId);
  const { seller } = await loadSeller(tx, sellerId);
  if (seller.grantedPlan !== null) {
    throw new HttpError(409, 'plan_granted', 'You have a plan from us, and nothing to pay');
  }
  const live = await findLive(tx, sellerId);
  if (live !== undefined) return { row: live, isNew: false };

  const priceCents = plans[plan].monthlyPriceCents;
  if (priceCents === null) throw new Error('This plan has no price');
  const checkoutExpiresAt = new Date(Date.now() + windows.planCheckoutMinutes * MINUTE);
  const [row] = await tx
    .insert(subscriptions)
    .values({ sellerId, plan, priceCents, checkoutExpiresAt })
    .returning();
  if (row === undefined) throw new Error('The purchase was not saved');
  await writeAudit(tx, {
    actorId: userId,
    action: 'subscription.begun',
    entity: 'subscription',
    entityId: row.id,
    after: { sellerId, plan, priceCents },
  });
  return { row, isNew: true };
}

/** Whether the page belongs to a purchase that still goes on. */
async function keepPage(db: Database, id: string, checkoutRef: string): Promise<boolean> {
  const kept = await db
    .update(subscriptions)
    .set({ providerCheckoutId: checkoutRef })
    .where(and(eq(subscriptions.id, id), eq(subscriptions.state, 'checkout')))
    .returning({ id: subscriptions.id });
  return kept.length === 1;
}

/** Who pays for the plan at the provider. Saved before anything else, like the account for payouts. */
async function billingCustomerOf(
  { pool, payments }: PaymentDependencies,
  sellerId: string,
): Promise<string> {
  const db = createDatabase(pool);
  const { seller, email } = await loadSeller(db, sellerId);
  if (seller.billingCustomerId !== null) return seller.billingCustomerId;
  if (email === null) throw new Error('This needs a confirmed email address');
  const { customerRef } = await payments.createBillingCustomer({ sellerId, email });
  await db
    .update(sellerAccounts)
    .set({ billingCustomerId: customerRef })
    .where(and(eq(sellerAccounts.id, sellerId), isNull(sellerAccounts.billingCustomerId)));
  const saved = (await loadSeller(db, sellerId)).seller.billingCustomerId;
  if (saved === null) throw new Error('The customer was not saved');
  return saved;
}

/** The page of the provider with the card and the invoices, also of a plan that is over. */
export async function openPortal(
  { pool, payments }: PaymentDependencies,
  sellerId: string,
): Promise<{ url: string }> {
  return payments.openPortal(await payingCustomerOf(createDatabase(pool), sellerId));
}

/** What is paid runs to its end. When a renewal could not be paid, the plan ends now. */
export async function cancelPlan(
  deps: PaymentDependencies,
  { sellerId, userId }: Author,
): Promise<void> {
  await syncPlan(deps, sellerId, userId);
  await payingCustomerOf(createDatabase(deps.pool), sellerId);
}

async function payingCustomerOf(db: Database, sellerId: string): Promise<string> {
  const { seller } = await loadSeller(db, sellerId);
  const hasPaid = and(
    eq(subscriptions.sellerId, sellerId),
    isNotNull(subscriptions.providerSubscriptionId),
  );
  if (seller.billingCustomerId === null || (await db.$count(subscriptions, hasPaid)) === 0) {
    throw new HttpError(409, 'no_subscription', 'You have never paid for a plan');
  }
  return seller.billingCustomerId;
}

/** The plan of a seller, what they pay for it, and how much of it they use. */
export async function loadPlan(db: Reader, sellerId: string) {
  const { seller } = await loadSeller(db, sellerId);
  const { plan, grantedPlan } = seller;
  const count = await db.$count(
    items,
    and(
      eq(items.sellerId, sellerId),
      ne(items.visibility, 'private'),
      inArray(items.saleState, [...COUNTED_SALE_STATES]),
    ),
  );
  return {
    plan,
    from: plan === 'free' ? 'free' : plan === grantedPlan ? 'granted' : 'subscription',
    subscription: viewSubscription(await findLive(db, sellerId)),
    published: { count, limit: plans[plan].publishedItemLimit },
  } as const;
}

/** null = nothing is paid for, also while someone is on the page to buy it. */
function viewSubscription(row: SubscriptionRow | undefined) {
  if (row === undefined) return null;
  const { plan, priceCents, currency, state, periodEndsAt, endsAt, pastDueSince } = row;
  if (state === 'checkout' || state === 'ended') return null;
  return {
    plan,
    priceCents,
    currency,
    state,
    // The provider begins the next month before it has the money for it.
    paidUntil: state === 'active' ? periodEndsAt : null,
    endsAt,
    payBefore:
      pastDueSince && new Date(pastDueSince.getTime() + windows.planPastDueMinutes * MINUTE),
  };
}
