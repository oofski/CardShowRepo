import { businessConfig } from '@app/config';
import {
  DEAL_SIDES,
  dealNews,
  type EndedBecause,
  isRunning,
  type PaymentProblem,
  type ReleaseReason,
  SALE_NEWS,
  saleAfter,
  type SaleChange,
} from '@app/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { writeAudit } from './audit.ts';
import { endHold, lockItem } from './deals.ts';
import { tell } from './news.ts';
import type { Transaction } from './pool.ts';
import type { JobSender } from './queue.ts';
import { disputes, items, moneyMoves, sales, sellerAccounts } from './schema/index.ts';

export type SaleRow = typeof sales.$inferSelect;
export interface LockedSale {
  item: typeof items.$inferSelect;
  sale: SaleRow;
}

/**
 * A sale and its item, as they are once nobody else can change them. A sale has no lock of its own, like an
 * offer: whoever changes one starts here. A transaction that holds an item never locks a user or a seller.
 */
export async function lockSale(tx: Transaction, saleId: string): Promise<LockedSale | undefined> {
  const [found] = await tx.select({ itemId: sales.itemId }).from(sales).where(eq(sales.id, saleId));
  const item = found && (await lockItem(tx, found.itemId));
  const [sale] = await tx.select().from(sales).where(eq(sales.id, saleId)); // again, after the wait
  return item === undefined || sale === undefined ? undefined : { item, sale };
}

const { windows } = businessConfig;
const inMinutes = (minutes: number) => sql<Date>`now() + make_interval(mins => ${minutes})`;

/** How long the clock lets a deal wait in each state. */
const MINUTES = {
  reserved: windows.fixPaymentMinutes,
  sold: windows.shipMinutes,
  shipped: windows.deliveryMinutes,
  delivered: windows.inspectionMinutes,
  disputed: windows.disputeAnswerMinutes,
};

const BECAUSE: Partial<Record<SaleChange, EndedBecause>> = {
  given_up: 'payment_failed',
  cancelled_by_buyer: 'cancelled_by_buyer',
  cancelled_by_seller: 'cancelled_by_seller',
  sold_at_booth: 'sold_at_booth',
  not_shipped: 'not_shipped',
  dispute_refunded: 'dispute',
  money_went_back: 'money_went_back',
};

/** What becomes of the hold when the money is there, or the deal is off before. */
const RELEASE: Partial<Record<SaleChange, ReleaseReason>> = {
  paid: 'sold',
  given_up: 'payment_failed',
  cancelled_by_buyer: 'cancelled_by_buyer',
  cancelled_by_seller: 'cancelled_by_seller',
  sold_at_booth: 'sold_to_other',
};

/** The states of the money in which payments.step has something to do. */
const NEEDS_PROVIDER = new Set(['processing', 'cancelling', 'refund_pending', 'payout_pending']);

interface Move extends LockedSale {
  change: SaleChange;
  /** null = the clock, a job or the provider. */
  actorId: string | null;
  /** Of a payment that failed. */
  problem?: PaymentProblem;
  /** Instead of the usual time of the new state. */
  dueInMinutes?: number;
}

/**
 * The only way to change the states of a sale. It writes everything that follows: the item, the hold, the
 * money that has to move, the end of a dispute, the history, the job that asks the provider, and the news.
 *
 * The caller holds the item, and has read the sale after that: see lockSale().
 *
 * @returns the sale after it, or undefined when this is not possible in its present state.
 */
export async function moveSale(
  tx: Transaction,
  jobs: JobSender,
  { item, sale, change, actorId, problem, dueInMinutes }: Move,
): Promise<SaleRow | undefined> {
  const to = saleAfter(sale, change);
  if (to === undefined) return undefined;
  const { state, paymentState } = to;
  const isOver = !isRunning(state);
  const waitsAgain = state !== sale.state || change === 'not_paid';
  const minutes = dueInMinutes ?? (state in MINUTES ? MINUTES[state as keyof typeof MINUTES] : 0);
  const [moved] = await tx
    .update(sales)
    .set({
      state,
      paymentState,
      paymentProblem: paymentState === 'failed' ? (problem ?? 'declined') : null,
      ...(isOver && { dueAt: null }),
      ...(!isOver && waitsAgain && { dueAt: inMinutes(minutes) }),
      ...(change === 'paid' && { soldAt: sql`now()` }),
      ...(state === 'completed' && sale.completedAt === null && { completedAt: sql`now()` }),
      ...(isOver &&
        state !== 'completed' && { endedBecause: sale.endedBecause ?? BECAUSE[change] }),
    })
    .where(eq(sales.id, sale.id))
    .returning();
  if (moved === undefined) throw new Error('The sale is gone');

  if (to.item !== undefined && to.item !== item.saleState) {
    // Whoever gets a card back that was paid already decides again whether it is for sale. The plan can be
    // full too.
    const isBack = to.item === 'available' && item.saleState === 'sold';
    await tx
      .update(items)
      .set({
        saleState: to.item,
        ...(isBack && { visibility: 'private' as const, version: item.version + 1 }),
      })
      .where(eq(items.id, item.id));
  }
  const release = RELEASE[change];
  if (sale.state === 'reserved' && release !== undefined) {
    await endHold(tx, item.id, () => release);
  }
  await writeMoney(tx, moved, change);
  if (change === 'money_went_back') {
    await tx
      .update(disputes)
      .set({ status: 'closed', decision: 'money_went_back', closedAt: sql`now()` })
      .where(and(eq(disputes.saleId, sale.id), inArray(disputes.status, OPEN_DISPUTES)));
  }
  await writeAudit(tx, {
    actorId,
    action: 'sale.changed',
    entity: 'sale',
    entityId: sale.id,
    before: {
      state: sale.state,
      paymentState: sale.paymentState,
      // Bids ask for it after the end, and the sale itself has forgotten it by then.
      ...(sale.paymentProblem && { paymentProblem: sale.paymentProblem }),
    },
    after: { state, paymentState, change, itemId: item.id, ...(problem && { problem }) },
  });

  if (NEEDS_PROVIDER.has(paymentState) || change === 'money_went_back') {
    await jobs.send(tx, 'payments.step', { saleId: sale.id });
  }
  const countsForLevel = businessConfig.trustedLevel.completedSales !== null;
  if (countsForLevel && (state === 'completed') !== (sale.state === 'completed')) {
    // A job, because this transaction holds an item and must not wait for a user.
    const [seller] = await tx
      .select({ userId: sellerAccounts.ownerUserId })
      .from(sellerAccounts)
      .where(eq(sellerAccounts.id, sale.sellerId));
    if (seller !== undefined) await jobs.send(tx, 'users.level', seller);
  }
  const news = SALE_NEWS[change];
  if (news !== null) {
    const about = { kind: news.kind, groupId: sale.id, refId: sale.id, by: actorId };
    await tell(tx, dealNews(about, news.to === 'both' ? DEAL_SIDES : ['buyer'], sale));
  }
  return moved;
}

const OPEN_DISPUTES = ['seller', 'admin', 'return', 'returning'] as const;

/** Writes down what has to move next, and what no longer has to. The provider is asked by a job. */
async function writeMoney(tx: Transaction, sale: SaleRow, change: SaleChange): Promise<void> {
  const ofSale = eq(moneyMoves.saleId, sale.id);
  const setCharge = (status: 'done' | 'cancelled') =>
    tx
      .update(moneyMoves)
      .set({ status })
      .where(and(ofSale, eq(moneyMoves.kind, 'charge')));
  // Once for each kind: a refund that failed later stays there, for a person.
  const add = (kind: 'refund' | 'transfer' | 'reversal', amountCents: number) =>
    tx.insert(moneyMoves).values({ saleId: sale.id, kind, amountCents }).onConflictDoNothing();

  if (change === 'paid' || change === 'was_taken') await setCharge('done');
  if (change === 'given_up' || change === 'nothing_taken') await setCharge('cancelled');
  if (sale.paymentState === 'refund_pending') await add('refund', sale.chargedCents);
  if (sale.paymentState === 'payout_pending') await add('transfer', sale.sellerCents);
  if (change !== 'money_went_back') return;

  // Only what we have not asked for yet. How the others ended is for the provider to say.
  await tx
    .update(moneyMoves)
    .set({ status: 'cancelled' })
    .where(
      and(
        ofSale,
        inArray(moneyMoves.kind, ['refund', 'transfer']),
        eq(moneyMoves.status, 'waiting'),
      ),
    );
  const isPaidOut = and(ofSale, eq(moneyMoves.kind, 'transfer'), eq(moneyMoves.status, 'done'));
  if ((await tx.$count(moneyMoves, isPaidOut)) > 0) await add('reversal', sale.sellerCents);
}
