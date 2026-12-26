import {
  type LockedSale,
  moneyMoves,
  moveSale,
  sales,
  type Transaction,
  withTransaction,
} from '@app/db';
import type { SaleChange } from '@app/domain';
import { type Payment, ProviderRefusedError } from '@app/providers';
import { and, eq, ne } from 'drizzle-orm';

import type { PaymentDependencies } from './dependencies.ts';
import { lockThis, type MoneyRow, type ReadSale, readSale, tellOnce } from './rows.ts';

/**
 * Charges the card, or stops the payment when nobody wants it any more, and copies how it stands then.
 * undefined = there is no payment to look at.
 */
export async function stepCharge(
  deps: PaymentDependencies,
  saleId: string,
): Promise<Payment | undefined> {
  const { payments } = deps;
  const found = await readSale(deps, saleId);
  const { paymentState } = found.sale;
  const { charge } = found.moves;
  const cardRef = charge?.paymentMethodRef;
  if (!charge || !cardRef) return undefined; // paid at a booth
  const { providerRef: paymentRef } = charge;
  if (paymentRef === null) {
    // It is not charged at once, because someone can have cancelled meanwhile.
    return (await preparePayment(deps, found, charge)) ? stepCharge(deps, saleId) : undefined;
  }

  let payment = await payments.readPayment(paymentRef);
  if (paymentState === 'processing' && payment.status === 'unconfirmed') {
    const request = { key: `${charge.id}:confirm`, paymentRef, cardRef };
    // This card, and perhaps not another one. So the buyer has a day.
    const answer = await askToCharge(deps, saleId, 'not_paid', () =>
      payments.confirmPayment(request),
    );
    if (answer === undefined) return undefined;
    payment = answer;
  }
  // The clock ends only a payment that has failed. One that nobody has tried is still tried, however late.
  const isUnwanted = paymentState === 'cancelling' || (paymentState === 'failed' && found.isDue);
  if (isUnwanted && payment.status !== 'paid') payment = await payments.cancelPayment(paymentRef);
  await copyPayment(deps, saleId, payment);
  return payment;
}

/**
 * Makes the payment, which moves no money, and saves its id. Only a saved payment is ever charged, so none can
 * take money that we do not know of. false = there is none.
 */
async function preparePayment(
  deps: PaymentDependencies,
  { sale, isDue, customerRef }: ReadSale,
  { id, amountCents }: MoneyRow,
): Promise<boolean> {
  let made: { paymentRef: string } | undefined;
  if (sale.paymentState === 'processing') {
    if (customerRef === null) throw new Error('The buyer has no cards');
    const request = { key: `${id}:create`, saleId: sale.id, customerRef, amountCents };
    // Without a payment there is nothing that another card could pay.
    made = await askToCharge(deps, sale.id, 'given_up', () => deps.payments.createPayment(request));
    if (made === undefined) return false;
  }
  return withTransaction(deps.pool, async (tx) => {
    const locked = await lockThis(tx, sale.id);
    const isThis = eq(moneyMoves.id, id);
    const [now] = await tx.select().from(moneyMoves).where(isThis);
    if (now === undefined) throw new Error('The charge is gone');
    if (now.providerRef !== null) return true; // someone else was faster
    if (made !== undefined && locked.sale.paymentState === 'processing') {
      await tx.update(moneyMoves).set({ providerRef: made.paymentRef }).where(isThis);
      return true;
    }
    const change = sale.paymentState === 'failed' && isDue ? 'given_up' : 'nothing_taken';
    await moveSale(tx, deps.jobs, { ...locked, change, actorId: null });
    return false;
  });
}

/**
 * undefined = the provider refuses to do it at all, and the item is not held for ever. A lost answer says
 * nothing, and is thrown.
 */
async function askToCharge<T>(
  deps: PaymentDependencies,
  saleId: string,
  afterNo: 'not_paid' | 'given_up',
  ask: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof ProviderRefusedError)) throw error;
    await withTransaction(deps.pool, async (tx) => {
      const locked = await lockThis(tx, saleId);
      await moveSale(tx, deps.jobs, { ...locked, change: afterNo, actorId: null });
    });
    await tellOnce(deps, saleId, 'charge', error.code);
    return undefined;
  }
}

/** Copies how a payment stands. An old answer that comes late changes nothing, because no step goes back. */
export async function copyPayment(
  deps: PaymentDependencies,
  saleId: string,
  payment: Payment,
): Promise<void> {
  const problem = await withTransaction(deps.pool, async (tx) => {
    const { status } = payment;
    const locked = await lockThis(tx, saleId);
    const move = (change: SaleChange) =>
      moveSale(tx, deps.jobs, { ...locked, change, actorId: null });
    switch (status) {
      case 'unconfirmed':
      case 'pending':
        return undefined;
      case 'cancelled':
        if ((await move('given_up')) === undefined) await move('nothing_taken');
        return undefined;
      case 'declined':
      case 'confirm':
        if (locked.sale.paymentState === 'failed') {
          // Only the reason can be new. The time to pay does not begin again.
          const isOther = and(eq(sales.id, saleId), ne(sales.paymentProblem, status));
          await tx.update(sales).set({ paymentProblem: status }).where(isOther);
          return undefined;
        }
        await moveSale(tx, deps.jobs, {
          ...locked,
          change: 'not_paid',
          problem: status,
          actorId: null,
        });
        return undefined;
      case 'paid':
        return copyPaid(deps, tx, locked, payment);
    }
  });
  if (problem !== undefined) await tellOnce(deps, saleId, 'charge', problem);
}

/** What a person has to look at, if anything. */
async function copyPaid(
  { jobs }: PaymentDependencies,
  tx: Transaction,
  locked: LockedSale,
  { saleId, paidCents, refundedCents }: Payment,
): Promise<string | undefined> {
  const { id, chargedCents, paymentState } = locked.sale;
  if (saleId !== id || paidCents !== chargedCents) return 'payment_does_not_fit';
  const paid = await moveSale(tx, jobs, { ...locked, change: 'paid', actorId: null });
  if (paid === undefined) {
    const late = await moveSale(tx, jobs, { ...locked, change: 'was_taken', actorId: null });
    if (late !== undefined) return paymentState === 'cancelled' ? 'taken_after_the_end' : undefined;
  }
  if (refundedCents === 0) return undefined;
  // Someone can have given it back by hand, also before we saw that it was paid.
  const now = await lockThis(tx, id);
  if (!HAS_MONEY.has(now.sale.paymentState)) return undefined;
  if (refundedCents < chargedCents) return 'partly_refunded';
  await moveSale(tx, jobs, { ...now, change: 'money_went_back', actorId: null });
  return undefined;
}

/** In all others a refund is one of ours, or there is no money. */
const HAS_MONEY = new Set(['paid', 'payout_pending', 'paid_out']);
