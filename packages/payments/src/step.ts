import type { Payment } from '@app/providers';

import { copyPayment, stepCharge } from './charge.ts';
import type { PaymentDependencies } from './dependencies.ts';
import { endPayout, giveBack, payOut, settleRefund } from './money-out.ts';
import { readSale } from './rows.ts';

/**
 * Brings the money of a sale to where its state wants it: a charge, a stop, a refund, a payout. It asks the
 * provider first what is true, so it can run at any time, twice at once, and after any lost answer.
 */
export async function stepSale(deps: PaymentDependencies, saleId: string): Promise<void> {
  const payment = await stepCharge(deps, saleId);
  if (payment === undefined) return; // nothing was charged, so nothing else can move
  const now = await readSale(deps, saleId);
  const { state, paymentState } = now.sale;
  if (paymentState === 'refund_pending') await giveBack(deps, now, payment);
  if (paymentState === 'payout_pending') await payOut(deps, now, payment);
  if (paymentState === 'refunded') await settleRefund(deps, now, payment);
  if (state === 'refunded') await endPayout(deps, now); // also while the buyer still waits for theirs
}

/**
 * Only copies what the provider says about the payment of a sale. For a buyer who has just paid, or is about to:
 * the answer has the secret for it. undefined = there is no payment yet.
 */
export async function readPaymentOf(
  deps: PaymentDependencies,
  saleId: string,
): Promise<Payment | undefined> {
  const { charge } = (await readSale(deps, saleId)).moves;
  if (!charge?.providerRef) return undefined;
  const payment = await deps.payments.readPayment(charge.providerRef);
  await copyPayment(deps, saleId, payment);
  return payment;
}
