import {
  chargebacks,
  createDatabase,
  moneyMoves,
  moveSale,
  sellerAccounts,
  withTransaction,
} from '@app/db';
import { type Payment, ProviderRefusedError, type Refund, type Transfer } from '@app/providers';
import { and, eq, inArray } from 'drizzle-orm';

import type { PaymentDependencies } from './dependencies.ts';
import { isRow, lockThis, type MoneyRow, type ReadSale, tellOnce } from './rows.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const isOlder = (moment: Date, ms: number) => Date.now() - moment.getTime() >= ms;

/** Gives the buyer everything back, with the shipping. */
export async function giveBack(
  deps: PaymentDependencies,
  { sale, moves }: ReadSale,
  { ref: paymentRef }: Payment,
): Promise<void> {
  const { payments } = deps;
  if (moves.refund?.status === 'failed') {
    // It came back after it was done, so only a person sends it again.
    const byHand = await payments.findRefund(paymentRef);
    if (byHand?.status === 'done') await noteRefund(deps, moves.refund, byHand);
    return;
  }
  const row = await begin(deps, sale.id, 'refund');
  if (row === undefined) return;
  const found = await payments.findRefund(paymentRef);
  if (found?.status === 'failed' && found.ref === row.providerRef) {
    return noteNo(deps, row, 'refund_failed');
  }
  const refund =
    found === undefined || found.status === 'failed'
      ? await ask(deps, row, (key) => payments.refund({ key, paymentRef }))
      : found;
  if (refund !== undefined) await noteRefund(deps, row, refund);
}

/** Pays the seller their share. It waits until they can be paid. */
export async function payOut(
  deps: PaymentDependencies,
  { sale }: ReadSale,
  { chargeRef, refundedCents }: Payment,
): Promise<void> {
  const { payments } = deps;
  if (chargeRef === null || refundedCents > 0) return;
  const [seller] = await createDatabase(deps.pool)
    .select({ ref: sellerAccounts.providerAccountId, isEnabled: sellerAccounts.payoutsEnabled })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.id, sale.sellerId));
  const accountRef = seller?.isEnabled === true ? seller.ref : null;
  if (accountRef === null) return;
  const row = await begin(deps, sale.id, 'transfer');
  if (row === undefined) return;
  const request = { saleId: sale.id, accountRef, chargeRef, amountCents: row.amountCents };
  const transfer =
    (await payments.findTransfer(sale.id)) ??
    (await ask(deps, row, (key) => payments.transfer({ key, ...request })));
  if (transfer !== undefined) await noteTransfer(deps, row, transfer);
}

/**
 * The buyer has their money back, perhaps from their bank. This ends what was on its way at that moment, and
 * notices a refund that came back later.
 */
export async function settleRest(
  deps: PaymentDependencies,
  { sale, moves: { refund, transfer, reversal } }: ReadSale,
  { ref: paymentRef }: Payment,
): Promise<void> {
  if (refund?.status === 'done') {
    const found = await deps.payments.findRefund(paymentRef);
    if (found?.status === 'failed') await noteLostRefund(deps, refund);
  }
  if (refund?.status === 'sending') {
    const found = await deps.payments.findRefund(paymentRef);
    if (found?.status === 'done') await noteRefund(deps, refund, found);
    else if (found?.status !== 'pending') await giveUp(deps, refund);
  }
  if (transfer?.status === 'sending') {
    const found = await deps.payments.findTransfer(sale.id);
    await (found === undefined ? giveUp(deps, transfer) : noteTransfer(deps, transfer, found));
  }
  for (const row of [refund, transfer]) if (row?.status === 'waiting') await giveUp(deps, row);
  if (reversal?.status === 'waiting') await takeBack(deps, reversal);
}

/**
 * Writes down that we are about to ask, if the sale still wants it and no bank is in the way. From then on only
 * the provider can say how it ended.
 */
function begin(deps: PaymentDependencies, saleId: string, kind: 'refund' | 'transfer') {
  return withTransaction(deps.pool, async (tx): Promise<MoneyRow | undefined> => {
    const { sale } = await lockThis(tx, saleId);
    const wanted = kind === 'refund' ? 'refund_pending' : 'payout_pending';
    if (sale.paymentState !== wanted) return undefined;
    const isInTheWay = and(
      eq(chargebacks.saleId, saleId),
      eq(chargebacks.status, 'open'),
      // The bank has not taken anything yet when it can still be ended with a refund.
      kind === 'refund' ? eq(chargebacks.isRefundable, false) : undefined,
    );
    if ((await tx.$count(chargebacks, isInTheWay)) > 0) return undefined;
    const [row] = await tx
      .update(moneyMoves)
      .set({ status: 'sending' })
      .where(and(isRow(saleId, kind), isOpen))
      .returning();
    return row;
  });
}
const isOpen = inArray(moneyMoves.status, ['waiting', 'sending']);

/** After a lost answer the same key is used again. undefined = a clear no, for this time. */
async function ask<T>(
  deps: PaymentDependencies,
  row: MoneyRow,
  request: (key: string) => Promise<T>,
): Promise<T | undefined> {
  try {
    return await request(`${row.id}:${row.attempt}`);
  } catch (error) {
    if (!(error instanceof ProviderRefusedError)) throw error;
    await noteNo(deps, row, error.code);
    return undefined;
  }
}

/** The next try needs another key, because this one would only bring the same answer again. */
async function noteNo({ pool }: PaymentDependencies, row: MoneyRow, problem: string) {
  const { id, attempt } = row;
  await createDatabase(pool)
    .update(moneyMoves)
    .set({ status: 'waiting', attempt: attempt + 1, providerRef: null, problem })
    .where(and(eq(moneyMoves.id, id), eq(moneyMoves.attempt, attempt), isOpen));
}

/** Nobody needs it any more. What was asked for can still be on its way for a while. */
async function giveUp({ pool }: PaymentDependencies, { id, status, updatedAt }: MoneyRow) {
  if (status === 'sending' && !isOlder(updatedAt, 10 * MINUTE)) return;
  await createDatabase(pool)
    .update(moneyMoves)
    .set({ status: 'cancelled' })
    .where(and(eq(moneyMoves.id, id), eq(moneyMoves.status, status)));
}

/** A refund counts when the money has arrived. Until then we only keep its id. */
async function noteRefund(deps: PaymentDependencies, row: MoneyRow, { ref, status }: Refund) {
  const isTwice = await withTransaction(deps.pool, async (tx) => {
    const locked = await lockThis(tx, row.saleId);
    const isThis = eq(moneyMoves.id, row.id);
    const [now] = await tx.select().from(moneyMoves).where(isThis);
    if (now === undefined || now.status === 'done') return false; // someone else was faster
    if (status !== 'done') {
      await tx.update(moneyMoves).set({ providerRef: ref }).where(isThis);
      return false;
    }
    await tx.update(moneyMoves).set({ status, providerRef: ref, problem: null }).where(isThis);
    const change = 'refund_done';
    return (await moveSale(tx, deps.jobs, { ...locked, change, actorId: null })) === undefined;
  });
  // The bank of the buyer has given it back as well.
  if (isTwice) await tellOnce(deps, row.saleId, 'refund', 'refunded_twice');
}

/** The bank of the buyer did not take it, for example because the card is closed. Trying again does not help. */
async function noteLostRefund(deps: PaymentDependencies, row: MoneyRow) {
  await withTransaction(deps.pool, async (tx) => {
    const locked = await lockThis(tx, row.saleId);
    await tx.update(moneyMoves).set({ status: 'failed' }).where(eq(moneyMoves.id, row.id));
    await moveSale(tx, deps.jobs, { ...locked, change: 'refund_failed', actorId: null });
  });
  await tellOnce(deps, row.saleId, 'refund', 'refund_failed');
}

async function noteTransfer(deps: PaymentDependencies, row: MoneyRow, { ref }: Transfer) {
  const { saleId, amountCents } = row;
  await withTransaction(deps.pool, async (tx) => {
    const locked = await lockThis(tx, saleId);
    await tx
      .update(moneyMoves)
      .set({ status: 'done', providerRef: ref, problem: null })
      .where(eq(moneyMoves.id, row.id));
    await moveSale(tx, deps.jobs, { ...locked, change: 'transferred', actorId: null });
    if (locked.sale.paymentState !== 'refunded') return;
    // The money went back to the buyer while this was on its way, so moveSale() did not know of it.
    const added = await tx
      .insert(moneyMoves)
      .values({ saleId, kind: 'reversal', amountCents })
      .onConflictDoNothing()
      .returning({ id: moneyMoves.id });
    if (added.length > 0) await deps.jobs.send(tx, 'payments.step', { saleId });
  });
}

/**
 * Takes the share of the seller back. After a payout their balance is usually empty, so it is tried once a day,
 * and after 30 days the loss is ours (Q53).
 */
async function takeBack(deps: PaymentDependencies, row: MoneyRow): Promise<void> {
  if (row.attempt > 1 && !isOlder(row.updatedAt, DAY)) return;
  const transfer = await deps.payments.findTransfer(row.saleId);
  if (transfer === undefined) throw new Error('There is nothing to take back');
  const { ref: transferRef, amountCents, takenBackCents } = transfer;
  // By hand, or by us when the answer was lost for so long that the provider has forgotten the key.
  const isBack = takenBackCents >= amountCents;
  const reversal = isBack
    ? { reversalRef: `${transferRef}:reversed` }
    : await ask(deps, row, (key) => deps.payments.reverse({ key, transferRef }));
  const isThis = eq(moneyMoves.id, row.id);
  const db = createDatabase(deps.pool);
  if (reversal !== undefined) {
    const done = { status: 'done', providerRef: reversal.reversalRef, problem: null } as const;
    await db.update(moneyMoves).set(done).where(isThis);
  } else if (isOlder(row.createdAt, 30 * DAY)) {
    await db.update(moneyMoves).set({ status: 'failed' }).where(and(isThis, isOpen));
    await tellOnce(deps, row.saleId, 'reversal', 'not_taken_back');
  }
}
