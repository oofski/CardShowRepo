import { randomUUID } from 'node:crypto';

import { chargebacks, sales, sellerAccounts } from '@app/db';
import { ProviderRefusedError, ProviderUnavailableError } from '@app/providers';
import type { FakeRequest } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { copyChargeback, readPaymentOf, stepSale } from '../src/index.ts';
import { payOut } from '../src/money-out.ts';
import { readSale } from '../src/rows.ts';
import { startTestSales, type TestSales } from './test-sales.ts';

let test: TestSales;
beforeAll(async () => {
  test = await startTestSales(inject('databaseServerUrl'));
});
afterAll(() => test.close());
afterEach(() => {
  test.payments.areRefundsPending = false;
  test.payments.isDown = false;
  test.payments.refillBalance('us');
  test.payments.refillBalance(test.seller.accountRef);
  test.reportError.mockClear();
  vi.restoreAllMocks();
});

const PRICE = 10_500;
const DAY = 24 * 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms);

const step = (saleId: string) => stepSale(test.deps, saleId);
const TO_PAYOUT = ['shipped', 'delivered', 'inspection_over'] as const;
/** What the reports say. Their messages stay here (D5), so a person finds a sale by the same word in its rows. */
const reported = () =>
  test.reportError.mock.calls.map(([error]) => (error as Error & { code: string }).code);

/** A sale that is paid. */
async function addPaid(): Promise<string> {
  const saleId = await test.addSale();
  await step(saleId);
  return saleId;
}
const paymentOf = (saleId: string) => {
  const [payment, ...more] = test.paymentsOf(saleId);
  if (payment === undefined || more.length > 0) throw new Error('Not one payment');
  return payment;
};
/** What the buyer has paid for it and not got back, and what the seller has. */
async function moneyOf(saleId: string) {
  const charged = test.paymentsOf(saleId).reduce((sum, one) => sum + one.paidCents, 0);
  const back = test.paymentsOf(saleId).reduce((sum, one) => sum + one.refundedCents, 0);
  const transfer = await test.payments.provider.findTransfer(saleId);
  return {
    paid: charged - back,
    seller: (transfer?.amountCents ?? 0) - (transfer?.takenBackCents ?? 0),
  };
}
/** The status, the attempt and the last no of a row. */
async function rowOf(...args: Parameters<TestSales['rowOf']>) {
  const row = await test.rowOf(...args);
  return row && [row.status, row.attempt, row.problem];
}
const countJobs = async (saleId: string) => {
  const isJob = `name = 'payments.step' and data ->> 'saleId' = $1`;
  return (await test.database.query(`select from pgboss.job where ${isJob}`, [saleId])).length;
};
const addCase = (saleId: string, status: 'open' | 'lost', isRefundable = false) =>
  test.db.insert(chargebacks).values({
    saleId,
    providerRef: `du_${saleId}`,
    status,
    isRefundable,
    amountCents: PRICE,
    reason: 'fraudulent',
  });
/** The bank has decided for the buyer. */
async function loseCase(saleId: string) {
  await addCase(saleId, 'lost');
  await test.move(saleId, 'money_went_back');
}
const setPayouts = (payoutsEnabled: boolean) =>
  test.db
    .update(sellerAccounts)
    .set({ payoutsEnabled })
    .where(eq(sellerAccounts.id, test.seller.sellerId));

describe('a charge', () => {
  it('is made once, however often it is asked for', async () => {
    const saleId = await test.addSale();
    await Promise.allSettled(Array.from({ length: 8 }, () => step(saleId)));
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('sold/paid, item sold');
    expect(paymentOf(saleId)).toMatchObject({ status: 'paid', paidCents: PRICE });
    expect(await rowOf(saleId, 'charge')).toEqual(['done', 1, null]);
    expect(test.reportError).not.toHaveBeenCalled();
  });

  it.each<[FakeRequest, 'not_sent' | 'answer_lost']>([
    ['createPayment', 'not_sent'],
    ['createPayment', 'answer_lost'],
    ['readPayment', 'not_sent'],
    ['confirmPayment', 'not_sent'],
    ['confirmPayment', 'answer_lost'],
  ])('is made once when a request has trouble: %s %s', async (request, trouble) => {
    const saleId = await test.addSale();
    test.payments.disturbNext(request, trouble);
    await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
    // We do not know, and that is not a no.
    expect(await test.stateOf(saleId)).toBe('reserved/processing, item reserved');
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('sold/paid, item sold');
    expect(paymentOf(saleId).paidCents).toBe(PRICE);
  });

  it('that nobody has tried for a day is tried, and not cancelled', async () => {
    const saleId = await test.addSale();
    await test.endTime(saleId);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('sold/paid, item sold');
  });

  it('waits for the bank', async () => {
    const saleId = await test.addSale('pending');
    await step(saleId);
    await test.endTime(saleId);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('reserved/processing, item reserved');
    test.payments.bankAnswers(paymentOf(saleId).ref, 'works');
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('sold/paid, item sold');
  });

  it('is never confirmed when someone cancels before its id is saved', async () => {
    const saleId = await test.addSale();
    const { promise, resolve } = Promise.withResolvers<void>();
    test.payments.disturbNext('createPayment', promise);
    const running = step(saleId);
    await expect.poll(() => test.paymentsOf(saleId).length).toBe(1);
    await test.move(saleId, 'cancelled_by_buyer');
    resolve();
    await running;
    expect(await test.stateOf(saleId)).toBe('cancelled/cancelled, item available');
    expect(paymentOf(saleId).status).toBe('unconfirmed');
    expect(await rowOf(saleId, 'charge')).toEqual(['cancelled', 1, null]);
  });

  it('is not made twice when two jobs have made two payments, because the key was forgotten', async () => {
    const saleId = await test.addSale();
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    test.payments.disturbNext('createPayment', first.promise);
    const slow = step(saleId);
    await expect.poll(() => test.paymentsOf(saleId).length).toBe(1);
    test.payments.forgetKeys();
    test.payments.disturbNext('confirmPayment', second.promise);
    const fast = step(saleId);
    const paid = () => test.paymentsOf(saleId).filter(({ status }) => status === 'paid');
    await expect.poll(() => paid().length).toBe(1);
    // The sale does not know of it yet, and the slow one goes on.
    test.payments.forgetKeys();
    first.resolve();
    await slow;
    second.resolve();
    await fast;
    expect(paid()).toHaveLength(1);
    expect(await test.stateOf(saleId)).toBe('sold/paid, item sold');
    expect((await test.rowOf(saleId, 'charge'))?.providerRef).toBe(paid()[0]?.ref);
  });

  it('that was cancelled before it began needs no payment', async () => {
    const saleId = await test.addSale();
    await test.move(saleId, 'cancelled_by_seller');
    test.payments.isDown = true;
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('cancelled/cancelled, item available');
    expect(test.paymentsOf(saleId)).toEqual([]);
  });

  it('that is not what the sale says changes nothing, and one person hears of it once', async () => {
    for (const wrong of [{ amountCents: PRICE - 1 }, { saleId: 'another' }]) {
      test.reportError.mockClear();
      const saleId = await test.addSale();
      const request = { key: `wrong:${saleId}`, saleId, customerRef: test.customerRef };
      const made = { ...request, amountCents: PRICE, ...wrong };
      const { paymentRef } = await test.payments.provider.createPayment(made);
      await test.setRow(saleId, 'charge', { providerRef: paymentRef });
      await step(saleId);
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('reserved/processing, item reserved');
      expect(reported()).toEqual(['payment_does_not_fit']);
    }
  });
});

describe('a payment that fails', () => {
  it.each(['declined', 'needsBuyer'] as const)(
    'gives the buyer a day, and a second failure not another one: %s',
    async (card) => {
      const saleId = await test.addSale(card);
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('reserved/failed, item reserved');
      const { dueAt, paymentProblem } = await test.read(saleId);
      expect(paymentProblem).toBe(card === 'declined' ? 'declined' : 'confirm');
      expect((dueAt?.getTime() ?? 0) - Date.now()).toBeGreaterThan(DAY - 60_000);

      const { ref } = paymentOf(saleId);
      await test.payments.finishAsBuyer(ref, 'declined');
      await step(saleId);
      const again = await test.read(saleId);
      expect([again.paymentProblem, again.dueAt]).toEqual(['declined', dueAt]);

      await test.payments.finishAsBuyer(ref, 'works');
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('sold/paid, item sold');
      expect((await test.read(saleId)).paymentProblem).toBeNull();
      expect(paymentOf(saleId).paidCents).toBe(PRICE);
    },
  );

  it('gives the buyer their day also when it is tried too late', async () => {
    const saleId = await test.addSale('declined');
    await test.endTime(saleId);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('reserved/failed, item reserved');
    expect((await test.read(saleId)).dueAt?.getTime()).toBeGreaterThan(Date.now() + DAY - 60_000);
    expect(paymentOf(saleId).status).toBe('declined');
  });

  it('is stopped at the provider when someone cancels', async () => {
    const saleId = await test.addSale('declined');
    await step(saleId);
    await test.move(saleId, 'cancelled_by_buyer');
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('cancelled/cancelled, item available');
    expect(paymentOf(saleId).status).toBe('cancelled');
  });

  it('ends when the time is over, but only after the provider has stopped it', async () => {
    const saleId = await test.addSale('declined');
    await step(saleId);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('reserved/failed, item reserved');
    await test.endTime(saleId);
    test.payments.isDown = true;
    await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
    expect(await test.stateOf(saleId)).toBe('reserved/failed, item reserved');
    test.payments.isDown = false;
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('cancelled/cancelled, item available');
    expect((await test.read(saleId)).endedBecause).toBe('payment_failed');
    expect(paymentOf(saleId).status).toBe('cancelled');
  });

  it('belongs to the buyer who paid in the last second', async () => {
    const saleId = await test.addSale('declined');
    await step(saleId);
    await test.endTime(saleId);
    await test.payments.finishAsBuyer(paymentOf(saleId).ref);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('sold/paid, item sold');
  });

  const no = new ProviderRefusedError('Test', 'some_word');

  it('ends at once when the provider refuses to make it, because no other card would help', async () => {
    const saleId = await test.addSale();
    vi.spyOn(test.payments.provider, 'createPayment').mockRejectedValue(no);
    await step(saleId);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('cancelled/cancelled, item available');
    expect(reported()).toEqual(['some_word']);
  });

  it('can be paid with another card when the provider refuses to try this one', async () => {
    for (const isPaid of [true, false]) {
      const saleId = await test.addSale();
      const refuse = vi.spyOn(test.payments.provider, 'confirmPayment').mockRejectedValue(no);
      await step(saleId);
      await step(saleId);
      expect(refuse).toHaveBeenCalledTimes(1);
      refuse.mockRestore();
      expect(await test.stateOf(saleId)).toBe('reserved/failed, item reserved');
      expect(await rowOf(saleId, 'charge')).toEqual(['waiting', 1, 'some_word']);
      expect(reported()).toEqual(['some_word']);
      const { ref } = paymentOf(saleId);
      const secret = { status: 'unconfirmed', clientSecret: `${ref}_secret` };
      expect(await readPaymentOf(test.deps, saleId)).toMatchObject(secret);
      if (isPaid) await test.payments.finishAsBuyer(ref);
      else await test.endTime(saleId);
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe(
        isPaid ? 'sold/paid, item sold' : 'cancelled/cancelled, item available',
      );
      test.reportError.mockClear();
    }
  });
});

describe('readPaymentOf', () => {
  it('copies what is true now, and gives the secret of the same payment', async () => {
    const saleId = await test.addSale('declined');
    expect(await readPaymentOf(test.deps, saleId)).toBeUndefined();
    await step(saleId);
    const { ref } = paymentOf(saleId);
    const failed = await readPaymentOf(test.deps, saleId);
    expect(failed).toMatchObject({ ref, status: 'declined', clientSecret: `${ref}_secret` });
    await test.payments.finishAsBuyer(ref);
    expect(await readPaymentOf(test.deps, saleId)).toMatchObject({ clientSecret: null });
    expect(await test.stateOf(saleId)).toBe('sold/paid, item sold');
  });
});

describe('money for a buyer who does not get the card', () => {
  it('goes back when the payment came although nobody wanted it any more', async () => {
    const saleId = await test.addSale('declined');
    await step(saleId);
    await test.move(saleId, 'cancelled_by_seller');
    await test.payments.finishAsBuyer(paymentOf(saleId).ref);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('cancelled/refunded, item available');
    expect(await moneyOf(saleId)).toEqual({ paid: 0, seller: 0 });
  });

  it('goes back even when the provider had said that the payment is stopped, and is reported', async () => {
    const saleId = await test.addSale('declined');
    await step(saleId);
    await test.move(saleId, 'cancelled_by_seller', 'nothing_taken');
    await test.payments.finishAsBuyer(paymentOf(saleId).ref);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('cancelled/refunded, item available');
    expect(reported()).toEqual(['taken_after_the_end']);
  });

  it('goes back once, whatever gets lost on the way', async () => {
    for (const trouble of ['not_sent', 'answer_lost'] as const) {
      const saleId = await addPaid();
      await test.move(saleId, 'not_shipped');
      test.payments.disturbNext('refund', trouble);
      await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
      expect(await test.stateOf(saleId)).toBe('refunded/refund_pending, item available');
      expect(await rowOf(saleId, 'refund')).toEqual(['sending', 1, null]);
      test.payments.forgetKeys();
      await Promise.allSettled([step(saleId), step(saleId), step(saleId)]);
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
      expect(await rowOf(saleId, 'refund')).toEqual(['done', 1, null]);
      expect(await moneyOf(saleId)).toEqual({ paid: 0, seller: 0 });
    }
  });

  it('counts only when it has arrived, and is sent again when it did not', async () => {
    const saleId = await addPaid();
    await test.move(saleId, 'cancelled_by_seller');
    test.payments.areRefundsPending = true;
    await step(saleId);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refund_pending, item available');
    const first = await test.rowOf(saleId, 'refund');
    test.payments.finishRefund(first?.providerRef ?? '', 'failed');
    await step(saleId);
    expect(await rowOf(saleId, 'refund')).toEqual(['waiting', 2, 'refund_failed']);
    await step(saleId);
    const second = await test.rowOf(saleId, 'refund');
    expect(second?.providerRef).not.toBe(first?.providerRef);
    test.payments.finishRefund(second?.providerRef ?? '', 'done');
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
    expect(await moneyOf(saleId)).toEqual({ paid: 0, seller: 0 });
    expect(test.reportError).not.toHaveBeenCalled();
  });

  it('is sent again when it did not arrive and we never heard of the first', async () => {
    const saleId = await addPaid();
    await test.move(saleId, 'cancelled_by_seller');
    test.payments.disturbNext('refund', 'answer_lost');
    await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
    const first = await test.payments.provider.findRefund(paymentOf(saleId).ref);
    test.payments.finishRefund(first?.ref ?? '', 'failed');
    // The provider repeats its first answer for the same key: "done".
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refund_pending, item available');
    expect(await rowOf(saleId, 'refund')).toEqual(['waiting', 2, 'refund_failed']);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
    expect(await moneyOf(saleId)).toEqual({ paid: 0, seller: 0 });
    expect(test.reportError).not.toHaveBeenCalled();
  });

  it('needs a person when it comes back days later, and is not sent again', async () => {
    const saleId = await addPaid();
    await test.move(saleId, 'cancelled_by_seller');
    await step(saleId);
    const row = await test.rowOf(saleId, 'refund');
    test.payments.finishRefund(row?.providerRef ?? '', 'failed');
    for (let count = 0; count < 3; count += 1) await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refund_pending, item available');
    expect(await rowOf(saleId, 'refund')).toEqual(['failed', 1, 'refund_failed']);
    expect(reported()).toEqual(['refund_failed']);
    expect(await moneyOf(saleId)).toEqual({ paid: PRICE, seller: 0 });
    // Someone sends it again by hand.
    test.payments.refundByHand(paymentOf(saleId).ref);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
  });

  it('is not needed any more when it comes back after the bank has paid the buyer too', async () => {
    const saleId = await addPaid();
    await test.move(saleId, 'cancelled_by_seller');
    await step(saleId);
    const row = await test.rowOf(saleId, 'refund');
    await addCase(saleId, 'lost');
    test.payments.finishRefund(row?.providerRef ?? '', 'failed');
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
    expect(await rowOf(saleId, 'refund')).toEqual(['done', 1, null]);
    expect(test.reportError).not.toHaveBeenCalled();
  });

  it('is only what is left after someone has given back a part', async () => {
    const saleId = await addPaid();
    test.payments.refundByHand(paymentOf(saleId).ref, 1_000);
    await test.move(saleId, 'cancelled_by_seller');
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
    expect(await moneyOf(saleId)).toEqual({ paid: 0, seller: 0 });
  });
});

describe('money that someone gave back by hand', () => {
  it('ends the sale when it is all of it, also when nobody had seen the payment before', async () => {
    const paid = await addPaid();
    const waiting = await test.addSale('declined');
    await step(waiting);
    await test.payments.finishAsBuyer(paymentOf(waiting).ref);
    for (const saleId of [paid, waiting]) {
      test.payments.refundByHand(paymentOf(saleId).ref);
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
      expect((await test.read(saleId)).endedBecause).toBe('money_went_back');
    }
  });

  it('leaves nothing with the seller, whether they were paid already or not', async () => {
    for (const isPaidOut of [false, true]) {
      const saleId = await addPaid();
      await test.move(saleId, ...TO_PAYOUT);
      if (isPaidOut) await step(saleId);
      const paymentState = isPaidOut ? 'paid_out' : 'payout_pending';
      expect(await test.stateOf(saleId)).toBe(`completed/${paymentState}, item completed`);
      test.payments.refundByHand(paymentOf(saleId).ref);
      await step(saleId);
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('refunded/refunded, item refunded');
      expect((await rowOf(saleId, 'transfer'))?.[0]).toBe(isPaidOut ? 'done' : 'cancelled');
      expect((await rowOf(saleId, 'reversal'))?.[0]).toBe(isPaidOut ? 'done' : undefined);
      expect(await moneyOf(saleId)).toEqual({ paid: 0, seller: 0 });
    }
  });

  it.each([
    ['after it was done', false, [PRICE]],
    ['before it was done', true, [PRICE]],
    ['in both of its parts', false, [500, PRICE - 500]],
  ])('is sent again by us when it comes back %s', async (_when, isPending, parts) => {
    const saleId = await addPaid();
    test.payments.areRefundsPending = isPending;
    const { ref } = paymentOf(saleId);
    const refunds = parts.map((amountCents) => test.payments.refundByHand(ref, amountCents));
    await step(saleId);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
    expect(await rowOf(saleId, 'refund')).toBeUndefined();

    for (const refund of refunds) test.payments.finishRefund(refund, 'failed');
    test.payments.areRefundsPending = false;
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refund_pending, item available');
    await Promise.all([step(saleId), step(saleId), step(saleId)]);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
    expect(await rowOf(saleId, 'refund')).toEqual(['done', 1, null]);
    expect(await moneyOf(saleId)).toEqual({ paid: 0, seller: 0 });
    expect(test.reportError).not.toHaveBeenCalled();
  });

  it('is sent again once, also when a slow job hears of it after ours has arrived', async () => {
    const saleId = await addPaid();
    const byHand = test.payments.refundByHand(paymentOf(saleId).ref);
    await step(saleId);
    test.payments.finishRefund(byHand, 'failed');
    const { promise, resolve } = Promise.withResolvers<void>();
    const findRefund = vi.spyOn(test.payments.provider, 'findRefund');
    test.payments.disturbNext('findRefund', promise);
    const slow = step(saleId);
    await expect.poll(() => findRefund.mock.calls.length).toBe(1);
    await step(saleId);
    await step(saleId);
    resolve();
    await slow;
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
    expect(await rowOf(saleId, 'refund')).toEqual(['done', 1, null]);
    expect(test.reportError).not.toHaveBeenCalled();
  });

  it('needs a person when ours comes back too, and the seller still does not keep their share', async () => {
    const addPayout = async () => {
      const saleId = await addPaid();
      await test.move(saleId, ...TO_PAYOUT);
      return saleId;
    };
    const [paidOut, onItsWay] = [await addPayout(), await addPayout()];
    await step(paidOut);
    test.payments.disturbNext('transfer', 'answer_lost');
    await expect(step(onItsWay)).rejects.toThrow(ProviderUnavailableError);

    for (const saleId of [paidOut, onItsWay]) {
      test.payments.emptyBalance(test.seller.accountRef);
      const byHand = test.payments.refundByHand(paymentOf(saleId).ref);
      await readPaymentOf(test.deps, saleId); // it only sees the refund
      test.payments.finishRefund(byHand, 'failed');
      await step(saleId);
      await step(saleId);
      const ours = await test.rowOf(saleId, 'refund');
      test.payments.finishRefund(ours?.providerRef ?? '', 'failed');
      await step(saleId);
      expect((await rowOf(saleId, 'reversal'))?.[0]).toBe('waiting');
      test.payments.refillBalance(test.seller.accountRef);
      await test.setRow(saleId, 'reversal', { updatedAt: ago(DAY) });
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('refunded/refund_pending, item refunded');
      expect(await rowOf(saleId, 'refund')).toEqual(['failed', 1, 'refund_failed']);
      expect((await rowOf(saleId, 'reversal'))?.[0]).toBe('done');
      expect(await moneyOf(saleId)).toEqual({ paid: PRICE, seller: 0 });
    }
    expect(reported()).toEqual(['refund_failed', 'refund_failed']);
  });

  it('is not sent again by us when the bank has paid the buyer meanwhile', async () => {
    const saleId = await addPaid();
    test.payments.areRefundsPending = true;
    const { ref } = paymentOf(saleId);
    test.payments.refundByHand(ref);
    await step(saleId);
    // The provider ends a refund that is on its way when the bank takes the money.
    const bankCase = test.payments.openChargeback(ref);
    test.payments.changeChargeback(bankCase, { status: 'lost' });
    await addCase(saleId, 'lost');
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item available');
    expect(await rowOf(saleId, 'refund')).toBeUndefined();
  });

  it('stops the payout when it is a part, and a person hears of it once', async () => {
    const saleId = await addPaid();
    test.payments.refundByHand(paymentOf(saleId).ref, 1_000);
    await step(saleId);
    await test.move(saleId, ...TO_PAYOUT);
    await step(saleId);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('completed/payout_pending, item completed');
    expect(await moneyOf(saleId)).toEqual({ paid: PRICE - 1_000, seller: 0 });
    expect(reported()).toEqual(['partly_refunded']);

    // Only a person knows what the seller should get now. When they have sent it, the sale is over.
    const { chargeRef } = paymentOf(saleId);
    const byHand = { key: 'by hand', saleId, chargeRef: chargeRef ?? '', amountCents: 9_000 };
    await test.payments.provider.transfer({ ...byHand, accountRef: test.seller.accountRef });
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('completed/paid_out, item completed');
    expect(await moneyOf(saleId)).toEqual({ paid: PRICE - 1_000, seller: 9_000 });
  });
});

describe('the share of the seller', () => {
  const addPayout = async () => {
    const saleId = await addPaid();
    await test.move(saleId, ...TO_PAYOUT);
    return saleId;
  };

  it('is sent once, whatever gets lost on the way', async () => {
    for (const trouble of ['not_sent', 'answer_lost'] as const) {
      const saleId = await addPayout();
      test.payments.disturbNext('transfer', trouble);
      await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
      expect(await rowOf(saleId, 'transfer')).toEqual(['sending', 1, null]);
      test.payments.forgetKeys();
      await Promise.allSettled([step(saleId), step(saleId), step(saleId)]);
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('completed/paid_out, item completed');
      expect(await moneyOf(saleId)).toEqual({ paid: PRICE, seller: 10_100 });
    }
  });

  it('is found after a lost answer, also when something would be in the way of a new one', async () => {
    for (const isPartBack of [true, false]) {
      const saleId = await addPayout();
      test.payments.disturbNext('transfer', 'answer_lost');
      await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
      if (isPartBack) test.payments.refundByHand(paymentOf(saleId).ref, 1_000);
      else await setPayouts(false);
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('completed/paid_out, item completed');
    }
    await setPayouts(true);
  });

  it('waits until the seller can be paid', async () => {
    const saleId = await addPayout();
    await setPayouts(false);
    await step(saleId);
    expect(await rowOf(saleId, 'transfer')).toEqual(['waiting', 1, null]);
    await setPayouts(true);
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('completed/paid_out, item completed');
  });

  it('is tried with a new key after a clear no', async () => {
    const saleId = await addPayout();
    test.payments.emptyBalance('us');
    await step(saleId);
    await step(saleId);
    expect(await rowOf(saleId, 'transfer')).toEqual(['waiting', 3, 'balance_insufficient']);
    test.payments.refillBalance('us');
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('completed/paid_out, item completed');
    expect(await rowOf(saleId, 'transfer')).toEqual(['done', 3, null]);
  });
});

describe('an open case at the bank', () => {
  const closeCase = (saleId: string) =>
    test.db.update(chargebacks).set({ status: 'won' }).where(eq(chargebacks.saleId, saleId));

  it('stops the payout, also when it is only a question', async () => {
    for (const isRefundable of [true, false]) {
      const saleId = await addPaid();
      await addCase(saleId, 'open', isRefundable);
      await test.move(saleId, ...TO_PAYOUT);
      await step(saleId);
      expect(await rowOf(saleId, 'transfer')).toEqual(['waiting', 1, null]);
      await closeCase(saleId);
      await step(saleId);
      expect(await test.stateOf(saleId)).toBe('completed/paid_out, item completed');
    }
  });

  it('stops the payout too when nobody has told us of it, however long ago it began', async () => {
    const [open, lost] = [await addPaid(), await addPaid()];
    const refs: string[] = [];
    for (const saleId of [open, lost]) {
      const createdAt = ago(30 * DAY);
      await test.db.update(sales).set({ createdAt }).where(eq(sales.id, saleId));
      vi.useFakeTimers({ toFake: ['Date'], now: ago(29 * DAY) });
      refs.push(test.payments.openChargeback(paymentOf(saleId).ref));
      vi.useRealTimers();
      await test.move(saleId, ...TO_PAYOUT);
    }
    const [openRef = '', lostRef = ''] = refs;
    test.payments.changeChargeback(lostRef, { status: 'lost' });
    // One about a plan has nothing to do with them.
    const { customerRef } = test;
    test.payments.addSubscription({ customerRef, plan: 'seller', priceCents: 3_000 });
    test.payments.openChargeback(test.payments.payments().at(-1)?.ref ?? '');
    await Promise.all([open, lost].flatMap((saleId) => [step(saleId), step(saleId), step(saleId)]));
    expect(await rowOf(open, 'transfer')).toEqual(['waiting', 1, null]);
    expect(await test.stateOf(lost)).toBe('refunded/refunded, item refunded');
    expect([(await moneyOf(open)).seller, (await moneyOf(lost)).seller]).toEqual([0, 0]);

    // From here on the check of each hour looks at it.
    const read = vi.spyOn(test.payments.provider, 'readChargeback');
    await step(open);
    expect(read).not.toHaveBeenCalled();
    test.payments.changeChargeback(openRef, { status: 'won' });
    await copyChargeback(test.deps, openRef);
    await step(open);
    expect(await test.stateOf(open)).toBe('completed/paid_out, item completed');
    expect(test.reportError).not.toHaveBeenCalled();
  });

  it('stops a refund only when the bank has the money already', async () => {
    const [question, taken] = [await addPaid(), await addPaid()];
    await addCase(question, 'open', true);
    await addCase(taken, 'open');
    for (const saleId of [question, taken]) {
      await test.move(saleId, 'not_shipped');
      await step(saleId);
    }
    expect(await test.stateOf(question)).toBe('refunded/refunded, item available');
    expect(await test.stateOf(taken)).toBe('refunded/refund_pending, item available');
    expect(await moneyOf(taken)).toEqual({ paid: PRICE, seller: 0 });
    await closeCase(taken);
    await step(taken);
    expect(await test.stateOf(taken)).toBe('refunded/refunded, item available');
  });
});

describe('when the bank takes the money while something is on its way', () => {
  /** The transfer is asked for and its answer is lost. Then the bank decides. */
  async function addLost(trouble: 'not_sent' | 'answer_lost') {
    const saleId = await addPaid();
    await test.move(saleId, ...TO_PAYOUT);
    test.payments.disturbNext('transfer', trouble);
    await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
    await loseCase(saleId);
    return saleId;
  }

  it('a transfer that happened is found and taken back', async () => {
    const saleId = await addLost('answer_lost');
    const before = await countJobs(saleId);
    await step(saleId);
    expect(await rowOf(saleId, 'reversal')).toEqual(['waiting', 1, null]);
    expect(await countJobs(saleId)).toBe(before + 1); // it does not wait for the next check
    await step(saleId);
    expect(await test.stateOf(saleId)).toBe('refunded/refunded, item refunded');
    expect((await moneyOf(saleId)).seller).toBe(0);
    expect(await rowOf(saleId, 'transfer')).toEqual(['done', 1, null]);
    expect(await rowOf(saleId, 'reversal')).toEqual(['done', 1, null]);
  });

  it('a transfer that did not happen is given up after a while, and not before', async () => {
    const saleId = await addLost('not_sent');
    await step(saleId);
    expect(await rowOf(saleId, 'transfer')).toEqual(['sending', 1, null]);
    await test.setRow(saleId, 'transfer', { updatedAt: ago(11 * 60_000) });
    await step(saleId);
    expect(await rowOf(saleId, 'transfer')).toEqual(['cancelled', 1, null]);
    expect((await moneyOf(saleId)).seller).toBe(0);
  });

  it('a payout is not sent by a job that has looked before', async () => {
    const saleId = await addPaid();
    await test.move(saleId, ...TO_PAYOUT);
    test.payments.disturbNext('transfer', 'not_sent');
    await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
    const before = await readSale(test.deps, saleId);
    await loseCase(saleId);
    await payOut(test.deps, before, paymentOf(saleId));
    expect((await moneyOf(saleId)).seller).toBe(0);
  });

  it('a payout that was refused at that moment is not tried again', async () => {
    const saleId = await addPaid();
    await test.move(saleId, ...TO_PAYOUT);
    await loseCase(saleId);
    await test.setRow(saleId, 'transfer', { status: 'waiting', attempt: 2 });
    await step(saleId);
    expect(await rowOf(saleId, 'transfer')).toEqual(['cancelled', 2, null]);
  });

  it('a refund that has arrived too is reported, because the buyer has it twice', async () => {
    const saleId = await addPaid();
    await test.move(saleId, 'not_shipped');
    test.payments.disturbNext('refund', 'answer_lost');
    await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
    await loseCase(saleId);
    await step(saleId);
    await step(saleId);
    expect(await rowOf(saleId, 'refund')).toEqual(['done', 1, 'refunded_twice']);
    expect(reported()).toEqual(['refunded_twice']);
  });

  it('a refund that is on its way is not given up, however long it takes', async () => {
    const saleId = await addPaid();
    await test.move(saleId, 'not_shipped');
    test.payments.areRefundsPending = true;
    await step(saleId);
    await loseCase(saleId);
    await test.setRow(saleId, 'refund', { updatedAt: ago(DAY) });
    await step(saleId);
    expect(await rowOf(saleId, 'refund')).toEqual(['sending', 1, null]);
  });

  it('a refund that never began is given up after a while', async () => {
    const saleId = await addPaid();
    await test.move(saleId, 'not_shipped');
    test.payments.disturbNext('refund', 'not_sent');
    await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
    await loseCase(saleId);
    await step(saleId);
    expect(await rowOf(saleId, 'refund')).toEqual(['sending', 1, null]);
    await test.setRow(saleId, 'refund', { updatedAt: ago(11 * 60_000) });
    await step(saleId);
    expect(await rowOf(saleId, 'refund')).toEqual(['cancelled', 1, null]);
  });
});

describe('taking money back from a seller', () => {
  async function addPaidOut() {
    const saleId = await addPaid();
    await test.move(saleId, ...TO_PAYOUT);
    await step(saleId);
    test.payments.emptyBalance(test.seller.accountRef);
    await loseCase(saleId);
    await step(saleId);
    return saleId;
  }

  it('is tried once a day while their balance is too low', async () => {
    const saleId = await addPaidOut();
    const no = 'balance_insufficient';
    expect(await rowOf(saleId, 'reversal')).toEqual(['waiting', 2, no]);
    test.payments.refillBalance(test.seller.accountRef);
    await step(saleId);
    expect(await rowOf(saleId, 'reversal')).toEqual(['waiting', 2, no]);
    await test.setRow(saleId, 'reversal', { updatedAt: ago(DAY) });
    await step(saleId);
    expect(await rowOf(saleId, 'reversal')).toEqual(['done', 2, null]);
    expect((await moneyOf(saleId)).seller).toBe(0);
  });

  it('ends after 30 days, and a person hears of it', async () => {
    const saleId = await addPaidOut();
    const old = { createdAt: ago(30 * DAY), updatedAt: ago(DAY) };
    await test.setRow(saleId, 'reversal', old);
    await step(saleId);
    await step(saleId);
    expect(await rowOf(saleId, 'reversal')).toEqual(['failed', 3, 'not_taken_back']);
    expect(reported()).toEqual(['not_taken_back']);
  });

  it('counts when someone has done it by hand, or our own answer was lost for a day', async () => {
    const saleId = await addPaidOut();
    test.payments.refillBalance(test.seller.accountRef);
    await test.setRow(saleId, 'reversal', { updatedAt: ago(DAY) });
    test.payments.disturbNext('reverse', 'answer_lost');
    await expect(step(saleId)).rejects.toThrow(ProviderUnavailableError);
    test.payments.forgetKeys();
    await step(saleId);
    expect((await rowOf(saleId, 'reversal'))?.[0]).toBe('done');
    expect((await moneyOf(saleId)).seller).toBe(0);
  });
});

it('changes no row when it looks again at something that waits or is over', async () => {
  const failed = await test.addSale('declined');
  const cancelled = await test.addSale();
  await test.move(cancelled, 'cancelled_by_buyer');
  const [paid, paidOut, refunded, takenBack] = [
    await addPaid(),
    await addPaid(),
    await addPaid(),
    await addPaid(),
  ];
  await test.move(paidOut, ...TO_PAYOUT);
  await test.move(takenBack, ...TO_PAYOUT);
  await test.move(refunded, 'not_shipped');
  const all = [failed, cancelled, paid, paidOut, refunded, takenBack];
  for (const saleId of all) await step(saleId);
  await loseCase(takenBack);
  await step(takenBack);

  const everything = async () => {
    const tables = ['sales', 'money_moves', 'items', 'reservations', 'audit_log'];
    const sums = tables.map(
      (name) => `(select md5(string_agg(t::text, '|' order by t::text)) from app.${name} t)`,
    );
    const jobs = `(select count(*) from pgboss.job where name = 'payments.step')`;
    return test.database.query(
      `select ${[...sums, jobs].map((one, n) => `${one} as c${n}`).join()}`,
    );
  };
  const before = await everything();
  for (const saleId of [...all, ...all.toReversed()]) await step(saleId);
  expect(await everything()).toEqual(before);
  expect(await Promise.all(all.map(test.stateOf))).toEqual([
    'reserved/failed, item reserved',
    'cancelled/cancelled, item available',
    'sold/paid, item sold',
    'completed/paid_out, item completed',
    'refunded/refunded, item available',
    'refunded/refunded, item refunded',
  ]);
});

it('holds no connection to the database while it asks the provider', async () => {
  const { pool, payments } = test.deps;
  const inUse: number[] = [];
  const watched = new Proxy(payments, {
    get(target, name, receiver) {
      inUse.push(pool.totalCount - pool.idleCount);
      return Reflect.get(target, name, receiver) as unknown;
    },
  });
  const deps = { ...test.deps, payments: watched };
  const [paidOut, refunded] = [await test.addSale(), await test.addSale()];
  await stepSale(deps, paidOut);
  await stepSale(deps, refunded);
  await test.move(paidOut, ...TO_PAYOUT);
  await stepSale(deps, paidOut);
  await loseCase(paidOut);
  await stepSale(deps, paidOut);
  await test.move(refunded, 'not_shipped');
  await stepSale(deps, refunded);
  expect(inUse.length).toBeGreaterThan(10);
  expect(new Set(inUse)).toEqual(new Set([0]));
});

it('has nothing to do for a sale at a booth', async () => {
  const cancelled = await test.addSale();
  await test.move(cancelled, 'given_up');
  const { itemId, sellerId, soldBy } = await test.read(cancelled);
  const id = randomUUID();
  await test.db.insert(sales).values({
    id,
    itemId,
    sellerId,
    soldBy,
    channel: 'booth',
    state: 'completed',
    paymentState: 'none',
    soldAt: new Date(),
    completedAt: new Date(),
    priceCents: 100,
  });
  test.payments.isDown = true;
  await expect(step(id)).resolves.toBeUndefined();
});
