import {
  chargebacks,
  createDatabase,
  lockSale,
  moneyMoves,
  moveSale,
  withTransaction,
} from '@app/db';
import type { Chargeback } from '@app/providers';
import { and, eq, inArray } from 'drizzle-orm';

import type { PaymentDependencies } from './dependencies.ts';

/**
 * A person has to look at a case at the provider. Its text is taken out of logs and error reports like any
 * other, but its code gets through, so it only names the problem. RUNBOOK.md says how to find the case.
 */
class BankCaseAlarm extends Error {
  readonly code: string;

  constructor(code: string, ref: string) {
    super(`${code}: ${ref}`);
    this.name = 'BankCaseAlarm';
    this.code = code;
  }
}

/**
 * Copies what the bank of a buyer has done or decided. An open case stops the payout, and nothing else of the
 * deal. "lost" takes the money back from the sale, and is final: a late answer cannot undo it.
 */
export async function copyChargeback(
  { pool, payments, jobs, reportError }: PaymentDependencies,
  ref: string,
): Promise<void> {
  const seen = await payments.readChargeback(ref);
  const saleId = await findSale(createDatabase(pool), seen);
  if (saleId === undefined) {
    // Of a plan, or made by hand at the provider. We have no place for it.
    if (seen.status === 'open') reportError(new BankCaseAlarm('case_of_no_sale', ref), {});
    return;
  }

  const problems = await withTransaction(pool, async (tx) => {
    const locked = await lockSale(tx, saleId);
    if (locked === undefined) throw new Error('The sale is gone');
    const { sale } = locked;
    const [known] = await tx.select().from(chargebacks).where(eq(chargebacks.providerRef, ref));
    if (known?.status === 'lost') return [];
    const { status, isRefundable, amountCents, reason, respondBy } = seen;
    const copy = { status, isRefundable, amountCents, reason, respondBy };
    if (known === undefined) {
      await tx.insert(chargebacks).values({ saleId, providerRef: ref, ...copy });
    } else {
      await tx.update(chargebacks).set(copy).where(eq(chargebacks.id, known.id));
    }

    if (status === 'lost') {
      await moveSale(tx, jobs, { ...locked, change: 'money_went_back', actorId: null });
    } else if (status === 'won' && known?.status !== 'won') {
      await jobs.send(tx, 'payments.step', { saleId }); // a payout or a refund can have waited for it
    }

    // Each hour an open case is read again, so an alarm for the same thing comes once. A question of the bank
    // that has become a real case is something new.
    const isNew =
      known?.status !== status ||
      known.amountCents !== amountCents ||
      known.isRefundable !== isRefundable;
    // Also a refund that is on its way: we cannot stop it any more.
    const isSent = and(
      eq(moneyMoves.saleId, saleId),
      eq(moneyMoves.kind, 'refund'),
      inArray(moneyMoves.status, ['sending', 'done']),
    );
    const isRefunded =
      sale.paymentState === 'refunded' || (await tx.$count(moneyMoves, isSent)) > 0;
    return [
      // This one comes until it is over: only a person knows what the word means, and the payout waits.
      !seen.isKnown && 'unknown_status',
      isNew && amountCents !== sale.chargedCents && 'other_amount',
      isNew && isRefunded && status !== 'won' && 'refunded_already',
    ].filter((problem) => problem !== false);
  });
  for (const problem of problems) reportError(new BankCaseAlarm(problem, ref), {});
}

async function findSale(
  db: ReturnType<typeof createDatabase>,
  { paymentRef }: Chargeback,
): Promise<string | undefined> {
  if (paymentRef === null) return undefined;
  const isCharge = and(eq(moneyMoves.kind, 'charge'), eq(moneyMoves.providerRef, paymentRef));
  const [charge] = await db.select({ saleId: moneyMoves.saleId }).from(moneyMoves).where(isCharge);
  return charge?.saleId;
}
