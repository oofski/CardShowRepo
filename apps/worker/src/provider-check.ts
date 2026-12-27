import { businessConfig } from '@app/config';
import {
  chargebacks,
  createDatabase,
  type Database,
  hasNoJob,
  moneyMoves,
  type QueueWorker,
  sales,
  sellerAccounts,
  subscriptions,
  withTransaction,
} from '@app/db';
import { copyChargeback } from '@app/payments';
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, or, type SQL, sql } from 'drizzle-orm';

import { countWaiting } from './sales.ts';
import type { MoneyJobDependencies } from './worker.ts';

/** provider.check. */
export async function registerProviderCheck(
  worker: QueueWorker,
  deps: MoneyJobDependencies,
): Promise<void> {
  await worker.handle('provider.check', (_payload, signal) =>
    checkProvider(deps, signal, new Date()),
  );
  await worker.schedule('provider.check', '23 * * * *');
}

const DAY = 24 * 60 * 60_000;
/** In UTC: the morning in the United States. */
export const ALARM_HOUR = 14;
/** How many sellers one run looks at. */
const SELLERS_AT_ONCE = 200;

/**
 * Finds what no webhook has told us, because it was lost or we were away. What it finds goes the same way as
 * after a webhook.
 */
export async function checkProvider(
  deps: MoneyJobDependencies,
  signal: AbortSignal,
  now: Date,
): Promise<void> {
  const db = createDatabase(deps.pool);
  const parts = deps.payments.canAsk ? [checkChargebacks, checkRefunds, checkSellers] : [];
  if (now.getUTCHours() === ALARM_HOUR) parts.push(raiseAlarms);
  for (const part of parts) {
    if (signal.aborted) return;
    await goOnAfter(deps, () => part(deps, db));
  }
}

/** One that fails must not stop the others. */
async function goOnAfter(deps: MoneyJobDependencies, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    deps.reportError(error, { queue: 'provider.check' });
  }
}

const aWeekAgo = () => new Date(Date.now() - 7 * DAY);

/** Those that we know as open, and new or changed ones about our sales. */
async function checkChargebacks(deps: MoneyJobDependencies, db: Database): Promise<void> {
  const { providerRef: ref, status } = chargebacks;
  const open = await db.select({ ref }).from(chargebacks).where(eq(status, 'open'));
  const recent = await deps.payments.listChargebacks(aWeekAgo());
  const refs = recent.map((one) => one.ref);
  const known = await db.select({ ref, status }).from(chargebacks).where(inArray(ref, refs));
  const statusOf = new Map(known.map((one) => [one.ref, one.status]));
  const ours = new Set((await findPaid(db, recent)).map((sale) => sale.paymentRef));
  const news = recent.filter(
    (one) => ours.has(one.paymentRef) && statusOf.get(one.ref) !== one.status,
  );
  for (const chargeback of new Set([...open, ...news].map((one) => one.ref))) {
    await goOnAfter(deps, () => copyChargeback(deps, chargeback));
  }
}

/** Someone can give the money back by hand, and a refund that was done can fail days later. */
async function checkRefunds(deps: MoneyJobDependencies, db: Database): Promise<void> {
  const recent = await deps.payments.listRefunds(aWeekAgo());
  const failed = new Set(
    recent.filter((one) => one.status === 'failed').map((one) => one.paymentRef),
  );
  const hasNoStep = hasNoJob('payments.step', 'saleId', moneyMoves.saleId);
  const news = (await findPaid(db, recent, hasNoStep)).filter(
    ({ paymentRef, paymentState }) => paymentState !== 'refunded' || failed.has(paymentRef ?? ''),
  );
  await withTransaction(deps.pool, async (tx) => {
    for (const { saleId } of news) await deps.jobs.send(tx, 'payments.step', { saleId });
  });
}

/** The sales that some payments are for. The others are of plans, or belong to someone else. */
function findPaid(db: Database, about: readonly { paymentRef: string | null }[], where?: SQL) {
  const refs = about.map((one) => one.paymentRef).filter((ref) => ref !== null);
  const { saleId, kind, providerRef: paymentRef } = moneyMoves;
  return db
    .select({ saleId, paymentRef, paymentState: sales.paymentState })
    .from(moneyMoves)
    .innerJoin(sales, eq(sales.id, saleId))
    .where(and(eq(kind, 'charge'), inArray(paymentRef, refs), where));
}

/** Sellers whom nobody has looked at for a day, and plans that waited too long for a payment. */
async function checkSellers({ pool, jobs }: MoneyJobDependencies, db: Database): Promise<void> {
  const { id, billingCustomerId, providerAccountId, providerCheckedAt } = sellerAccounts;
  const forgotten = await db
    .select({ id, billingCustomerId, providerAccountId })
    .from(sellerAccounts)
    .where(
      and(
        or(isNotNull(billingCustomerId), isNotNull(providerAccountId)),
        or(isNull(providerCheckedAt), lt(providerCheckedAt, daysAgo(1))),
        hasNoJob('sellers.sync', 'sellerId', id),
      ),
    )
    .orderBy(sql`${providerCheckedAt} nulls first`)
    .limit(SELLERS_AT_ONCE);
  const { sellerId, state, checkoutExpiresAt, pastDueSince } = subscriptions;
  const mostPastDue = sql`now() - make_interval(mins => ${businessConfig.windows.planPastDueMinutes})`;
  const late = await db
    .select({ id: sellerId })
    .from(subscriptions)
    .where(
      and(
        or(
          and(eq(state, 'checkout'), lte(checkoutExpiresAt, sql`now()`)),
          lte(pastDueSince, mostPastDue),
        ),
        hasNoJob('sellers.sync', 'sellerId', sellerId),
      ),
    );
  const buyers = forgotten.filter((seller) => seller.billingCustomerId !== null);
  const plans = new Set([...buyers, ...late].map((seller) => seller.id));
  const payouts = forgotten.filter((seller) => seller.providerAccountId !== null);
  await withTransaction(pool, async (tx) => {
    for (const seller of plans) {
      await jobs.send(tx, 'sellers.sync', { sellerId: seller, what: 'plan' });
    }
    for (const { id: seller } of payouts) {
      await jobs.send(tx, 'sellers.sync', { sellerId: seller, what: 'payouts' });
    }
  });
}

const daysAgo = (days: number) => sql`now() - make_interval(days => ${days})`;
const countOf = (what: SQL) => sql`count(*) filter (where ${what})`.mapWith(Number);

/** What a person has to look at, once a day. Only numbers: the rest is in the database. */
async function raiseAlarms(
  { payments, reportError }: MoneyJobDependencies,
  db: Database,
): Promise<void> {
  const { kind, status, createdAt } = moneyMoves;
  // Without a key none of it moves by itself, so all of it counts at once.
  const isLate = (days: number) =>
    sql`${status} in ('waiting', 'sending') and ${createdAt} < ${daysAgo(payments.canAsk ? days : 0)}`;
  // A buyer whose payment has failed has a day to pay in another way.
  const isTheirTurn = sql`${sales.paymentState} = 'failed' and ${sales.dueAt} > now()`;
  const [money] = await db
    .select({
      charges: countOf(sql`${kind} = 'charge' and ${isLate(1)} and not (${isTheirTurn})`),
      refunds: countOf(sql`${kind} = 'refund' and ${isLate(1)}`),
      transfers: countOf(sql`${kind} = 'transfer' and ${isLate(30)}`),
      // Not a loss that is over: somebody still waits for this money.
      failed: countOf(
        sql`${status} = 'failed' and ${sales.paymentState} in ('refund_pending', 'payout_pending')`,
      ),
    })
    .from(moneyMoves)
    .innerJoin(sales, eq(sales.id, moneyMoves.saleId));
  const { respondBy } = chargebacks;
  const isUrgent = and(
    eq(chargebacks.status, 'open'),
    gt(respondBy, sql`now()`),
    lt(respondBy, sql`now() + interval '3 days'`),
  );
  const counts = {
    ...money,
    bank_cases: await db.$count(chargebacks, isUrgent),
    ...(await countWaiting(db)),
  };
  const found = Object.entries(counts).filter(([, count]) => count > 0);
  if (found.length === 0) return;
  // An error report leaves out the message (D5). Its code stays.
  const code = found.map(([what, count]) => `${what}.${count}`).join('-');
  const alarm = Object.assign(new Error('Money waits for a person'), { name: 'MoneyAlarm', code });
  reportError(alarm, { queue: 'provider.check' });
}
