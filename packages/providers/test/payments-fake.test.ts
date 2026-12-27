import { createHmac } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  type CheckoutRequest,
  InvalidSignatureError,
  PaymentsOffError,
  type PaymentProvider,
  ProviderRefusedError,
  ProviderUnavailableError,
} from '../src/index.ts';
import {
  createFakePayments,
  type FakeCard,
  type FakePayments,
  paymentContract,
  type SignedEvent,
} from '../src/testing/index.ts';

let fake: FakePayments;
let provider: PaymentProvider;
beforeEach(() => {
  fake = createFakePayments();
  ({ provider } = fake);
});

/** To compare an error with: the message has the code in it. */
const refusal = (code: string) => new ProviderRefusedError('The fake', code);
const aDate = expect.any(Date) as Date;
const HOUR = 60 * 60_000;

/** A new buyer with a payment for a new sale. */
async function prepare(amountCents = 10_000) {
  const { customerRef } = await provider.createCustomer({ userId: crypto.randomUUID() });
  const saleId = crypto.randomUUID();
  const key = `${saleId}:create`;
  const { paymentRef } = await provider.createPayment({ key, saleId, customerRef, amountCents });
  const confirm = (card: FakeCard = 'works', name = 'confirm') =>
    provider.confirmPayment({
      key: `${saleId}:${name}`,
      paymentRef,
      cardRef: fake.testCards[card],
    });
  const paidByBuyer = () => fake.money().buyers[customerRef];
  return { customerRef, saleId, paymentRef, confirm, paidByBuyer };
}

async function pay(amountCents?: number) {
  const prepared = await prepare(amountCents);
  const { chargeRef } = await prepared.confirm();
  return { ...prepared, chargeRef: chargeRef ?? '' };
}

async function addSeller(isEnabled = true) {
  const seller = { sellerId: crypto.randomUUID(), email: 'a@example.com', handle: 'a' };
  const { accountRef } = await provider.createSellerAccount(seller);
  if (isEnabled) fake.changeSeller(accountRef, { enabled: true, need: null });
  return { accountRef, received: () => fake.money().sellers[accountRef] };
}

async function openCheckout() {
  const seller = { sellerId: crypto.randomUUID(), email: 'a@example.com' };
  const { customerRef } = await provider.createBillingCustomer(seller);
  const request: CheckoutRequest = {
    subscriptionId: crypto.randomUUID(),
    customerRef,
    plan: 'seller',
    priceCents: 3_000,
    expiresAt: new Date(Date.now() + HOUR),
  };
  const { checkoutRef } = await provider.openCheckout(request);
  const read = async () => (await provider.readSubscriptions(customerRef))[0];
  return { request, customerRef, checkoutRef, read, paid: () => fake.money().buyers[customerRef] };
}

const readEvents = (events: SignedEvent[]) =>
  events.map(({ body, signature }) => provider.readEvent(body, signature));

describe('the contract', () => {
  it.each(paymentContract)('$name', async ({ run }) => {
    fake.chance.slowMs = 3; // so that the buyer is sometimes faster and sometimes slower
    const { finishAsBuyer, testCards: cards } = fake;
    const helpers = { cards, finishAsBuyer: (ref: string) => finishAsBuyer(ref), name: 'run-1' };
    await expect(run(provider, helpers)).resolves.toBeUndefined();
  });
});

describe('keys', () => {
  it('repeats the first answer, although the buyer has paid since', async () => {
    const { paymentRef, confirm } = await prepare();
    const declined = await confirm('declined');
    await fake.finishAsBuyer(paymentRef);
    expect(await confirm('declined')).toEqual(declined);
    expect(await provider.readPayment(paymentRef)).toMatchObject({ status: 'paid' });
  });

  it('repeats a refusal, although the request would work by now', async () => {
    const { saleId, chargeRef } = await pay();
    const { accountRef, received } = await addSeller(false);
    const transfer = { saleId, accountRef, chargeRef, amountCents: 9_000 };
    const refused = refusal('transfers_not_allowed');
    await expect(provider.transfer({ key: 'a', ...transfer })).rejects.toEqual(refused);
    fake.changeSeller(accountRef, { enabled: true, need: null });
    await expect(provider.transfer({ key: 'a', ...transfer })).rejects.toEqual(refused);
    await provider.transfer({ key: 'b', ...transfer });
    expect(received()).toBe(9_000);
  });

  it('takes a key again only for the same request', async () => {
    async function check<T>(
      send: (request: T) => Promise<unknown>,
      request: T,
      changes: Partial<T>[],
    ) {
      const first = await send(request);
      expect(await send(request)).toEqual(first);
      for (const change of changes) {
        const other = send({ ...request, ...change });
        await expect(other).rejects.toThrow(ProviderUnavailableError);
      }
    }
    const [one, two] = [await pay(), await pay()];
    const [{ accountRef }, { accountRef: otherAccount }] = [await addSeller(), await addSeller()];
    const { saleId, customerRef, chargeRef, paymentRef } = one;

    await check(provider.createPayment, { key: 'a', saleId, customerRef, amountCents: 5_000 }, [
      { saleId: two.saleId },
      { customerRef: two.customerRef },
      { amountCents: 5_001 },
    ]);
    await check(provider.confirmPayment, { key: 'b', paymentRef, cardRef: fake.testCards.works }, [
      { paymentRef: two.paymentRef },
      { cardRef: fake.testCards.declined },
    ]);
    await check(provider.transfer, { key: 'c', saleId, accountRef, chargeRef, amountCents: 100 }, [
      { saleId: two.saleId },
      { accountRef: otherAccount },
      { chargeRef: two.chargeRef },
      { amountCents: 101 },
    ]);
    const { ref: transferRef } = (await provider.findTransfer(saleId)) ?? { ref: '' };
    await check(provider.reverse, { key: 'd', transferRef }, [{ transferRef: 'tr_other' }]);
    await check(provider.refund, { key: 'e', paymentRef }, [{ paymentRef: two.paymentRef }]);
    const forSomethingElse = provider.refund({ key: 'c', paymentRef: two.paymentRef });
    await expect(forSomethingElse).rejects.toThrow(ProviderUnavailableError);

    const { request } = await openCheckout();
    await check(provider.openCheckout, request, [
      { customerRef },
      { plan: 'team' },
      { priceCents: 3_001 },
      { expiresAt: new Date(request.expiresAt.getTime() + 1) },
    ]);
  });

  it('forgets keys, and then only the state prevents that a transfer happens twice', async () => {
    const { saleId, chargeRef } = await pay();
    const { accountRef, received } = await addSeller();
    const transfer = { key: 'a', saleId, accountRef, chargeRef, amountCents: 4_000 };
    const first = await provider.transfer(transfer);
    expect(await provider.transfer(transfer)).toEqual(first);
    fake.forgetKeys();
    const second = await provider.transfer(transfer);
    expect(second.ref).not.toBe(first.ref);
    expect(received()).toBe(8_000);
    expect(await provider.findTransfer(saleId)).toEqual(second);
  });
});

describe('cards', () => {
  it('keeps cards by customer, and only removes the own ones', async () => {
    const [{ customerRef }, other] = [await prepare(), await prepare()];
    const [first, second] = [fake.addCard(customerRef), fake.addCard(customerRef, 'declined')];
    fake.addCard(other.customerRef);
    const refs = async () => (await provider.listCards(customerRef)).map(({ ref }) => ref);
    expect(await refs()).toEqual([second, first]);
    const stolen = { customerRef: other.customerRef, cardRef: first };
    expect(await provider.removeCard(stolen)).toBe(false);
    expect(await provider.removeCard({ customerRef, cardRef: first })).toBe(true);
    expect(await provider.removeCard({ customerRef, cardRef: first })).toBe(false);
    expect(await refs()).toEqual([second]);
  });

  it('declines a card that is gone or belongs to someone else, without an event', async () => {
    const stranger = await prepare();
    for (const isOwn of [true, false]) {
      const { customerRef, paymentRef, paidByBuyer } = await prepare();
      const cardRef = fake.addCard(isOwn ? customerRef : stranger.customerRef);
      if (isOwn) await provider.removeCard({ customerRef, cardRef });
      fake.takeEvents();
      const answer = await provider.confirmPayment({ key: cardRef, paymentRef, cardRef });
      expect(answer).toMatchObject({ status: 'declined', paidCents: 0 });
      expect(answer.clientSecret).not.toBeNull();
      expect(await provider.readPayment(paymentRef)).toEqual(answer);
      expect(fake.takeEvents()).toEqual([]);
      await fake.finishAsBuyer(paymentRef);
      expect(paidByBuyer()).toBe(10_000);
    }
  });

  it('does not forget how a payment stands when the next card is gone', async () => {
    const { paymentRef, confirm } = await prepare();
    const tryGoneCard = (key: string) =>
      provider.confirmPayment({ key, paymentRef, cardRef: 'pm_none' });
    const asked = await confirm('needsBuyer');
    expect(await tryGoneCard('a')).toEqual(asked);
    await fake.finishAsBuyer(paymentRef);
    expect(await tryGoneCard('b')).toMatchObject({ status: 'paid', clientSecret: null });
  });

  it('waits for the bank, and nobody can cancel or pay meanwhile', async () => {
    const [good, bad] = [await prepare(), await prepare()];
    for (const { paymentRef, confirm, paidByBuyer } of [good, bad]) {
      expect(await confirm('pending')).toMatchObject({ status: 'pending', clientSecret: null });
      await fake.finishAsBuyer(paymentRef);
      expect(await confirm('works', 'again')).toMatchObject({ status: 'pending' });
      expect(await provider.cancelPayment(paymentRef)).toMatchObject({ status: 'pending' });
      expect(paidByBuyer()).toBe(0);
    }
    fake.bankAnswers(good.paymentRef, 'works');
    fake.bankAnswers(bad.paymentRef, 'declined');
    expect(await provider.readPayment(good.paymentRef)).toMatchObject({ status: 'paid' });
    expect(await provider.readPayment(bad.paymentRef)).toMatchObject({ status: 'declined' });
    expect([good.paidByBuyer(), bad.paidByBuyer()]).toEqual([10_000, 0]);
    expect(() => fake.bankAnswers(bad.paymentRef, 'works')).toThrow('nothing to answer');
  });

  it('lets the buyer try several cards', async () => {
    const { paymentRef, confirm } = await prepare();
    const statusAfter = async (card: FakeCard) => {
      await fake.finishAsBuyer(paymentRef, card);
      return (await provider.readPayment(paymentRef)).status;
    };
    await confirm('needsBuyer');
    expect(await statusAfter('declined')).toBe('declined');
    expect(await statusAfter('needsBuyer')).toBe('paid'); // the bank can ask them now
    expect(await statusAfter('declined')).toBe('paid');
  });

  it('ends either way when the buyer pays while we cancel', async () => {
    fake.chance.slowMs = 5;
    const ends = await Promise.all(
      Array.from({ length: 100 }, async () => {
        const { paymentRef, confirm, paidByBuyer } = await prepare();
        await confirm('declined');
        const [{ status }] = await Promise.all([
          provider.cancelPayment(paymentRef),
          fake.finishAsBuyer(paymentRef),
        ]);
        expect(paidByBuyer()).toBe(status === 'paid' ? 10_000 : 0);
        return status;
      }),
    );
    expect(new Set(ends)).toEqual(new Set(['paid', 'cancelled']));
  });
});

describe('refunds', () => {
  it('waits, is done, and fails days later', async () => {
    const { paymentRef, paidByBuyer } = await pay();
    fake.areRefundsPending = true;
    const { ref, status } = await provider.refund({ key: 'a', paymentRef });
    expect([status, paidByBuyer()]).toEqual(['pending', 10_000]);
    const again = provider.refund({ key: 'b', paymentRef });
    await expect(again).rejects.toEqual(refusal('charge_already_refunded'));

    fake.finishRefund(ref, 'done');
    expect(await provider.findRefund(paymentRef)).toEqual({ ref, paymentRef, status: 'done' });
    expect(paidByBuyer()).toBe(0);
    fake.finishRefund(ref, 'failed');
    expect(await provider.findRefund(paymentRef)).toEqual({ ref, paymentRef, status: 'failed' });
    expect(await provider.readPayment(paymentRef)).toMatchObject({ refundedCents: 0 });
    expect(paidByBuyer()).toBe(10_000);

    fake.areRefundsPending = false;
    const second = await provider.refund({ key: 'c', paymentRef });
    expect(await provider.findRefund(paymentRef)).toEqual(second); // not the one that failed
    expect(paidByBuyer()).toBe(0);
  });

  it('waits while our balance is too low', async () => {
    const { paymentRef, paidByBuyer } = await pay();
    fake.emptyBalance('us');
    const { ref, status } = await provider.refund({ key: 'a', paymentRef });
    expect(status).toBe('pending');
    expect(() => fake.finishRefund(ref, 'done')).toThrow('balance is too low');
    expect(fake.money().us).toBe(10_000);
    fake.refillBalance('us');
    fake.finishRefund(ref, 'done');
    expect([paidByBuyer(), fake.money().us]).toEqual([0, 0]);
  });

  it('counts parts together, so that a buyer never misses one', async () => {
    const [{ paymentRef }, other] = [await pay(), await pay()];
    const byHand = fake.refundByHand(paymentRef, 1_000);
    await provider.refund({ key: 'a', paymentRef }); // the rest
    fake.finishRefund(byHand, 'failed');
    const failed = { ref: byHand, paymentRef, status: 'failed' };
    expect(await provider.findRefund(paymentRef)).toEqual(failed);

    const small = fake.refundByHand(other.paymentRef, 1_000);
    fake.finishRefund(small, 'failed');
    expect(await provider.findRefund(other.paymentRef)).toBeUndefined(); // nobody tried it all yet
  });

  it('gives back the rest when someone gave back a part by hand', async () => {
    const [{ paymentRef, paidByBuyer }, other] = [await pay(), await pay()];
    const byHand = fake.refundByHand(paymentRef, 1_000);
    expect(await provider.readPayment(paymentRef)).toMatchObject({ refundedCents: 1_000 });
    // As the money job does it.
    const giveBack = async (key: string) =>
      (await provider.findRefund(paymentRef)) ?? (await provider.refund({ key, paymentRef }));
    const { ref } = await giveBack('a');
    expect(paidByBuyer()).toBe(0);
    expect((await giveBack('b')).ref).toBe(ref);
    expect(await provider.findRefund(other.paymentRef)).toBeUndefined();
    const listed = await provider.listRefunds(new Date(Date.now() - HOUR));
    expect(listed.map((refund) => refund.ref)).toEqual([ref, byHand]);
    expect(() => fake.refundByHand(paymentRef)).toThrow('charge_already_refunded');
  });
});

describe('the share of the seller', () => {
  it('refuses a transfer that the balance, the account or the charge does not allow', async () => {
    const { saleId, chargeRef } = await pay();
    const [ready, notReady, closed] = [
      await addSeller(),
      await addSeller(false),
      await addSeller(),
    ];
    fake.closeSeller(closed.accountRef);
    let count = 0;
    const transfer = (accountRef: string, amountCents = 9_000) =>
      provider.transfer({ key: `${count++}`, saleId, accountRef, chargeRef, amountCents });

    await expect(transfer(notReady.accountRef)).rejects.toEqual(refusal('transfers_not_allowed'));
    await expect(transfer(closed.accountRef)).rejects.toEqual(refusal('transfers_not_allowed'));
    await expect(transfer('acct_none')).rejects.toEqual(refusal('resource_missing'));
    for (const wrong of [0, -5, 10.5]) {
      const refused = refusal('parameter_invalid_integer');
      await expect(transfer(ready.accountRef, wrong)).rejects.toEqual(refused);
    }
    await pay(); // the money of another sale must not help
    const aboveTheCharge = refusal('invalid_request_error');
    await expect(transfer(ready.accountRef, 10_001)).rejects.toEqual(aboveTheCharge);
    fake.emptyBalance('us');
    await expect(transfer(ready.accountRef)).rejects.toEqual(refusal('balance_insufficient'));
    fake.refillBalance('us');
    await transfer(ready.accountRef);
    await expect(transfer(ready.accountRef)).rejects.toEqual(aboveTheCharge); // 1,000 are left
    expect([ready.received(), notReady.received(), fake.money().us]).toEqual([9_000, 0, 11_000]);
  });

  it('shows the loss when a sale is refunded and paid out', async () => {
    const [{ saleId, paymentRef, chargeRef }] = [await pay(), await pay()];
    const { accountRef } = await addSeller();
    await provider.refund({ key: 'a', paymentRef });
    await provider.transfer({ key: 'b', saleId, accountRef, chargeRef, amountCents: 9_000 });
    expect(fake.money().us).toBe(1_000); // of the other sale
  });

  it('takes a transfer back once, and only when the seller still has the money', async () => {
    const { saleId, chargeRef } = await pay();
    const { accountRef, received } = await addSeller();
    const transfer = { key: 'a', saleId, accountRef, chargeRef, amountCents: 9_000 };
    const { ref: transferRef } = await provider.transfer(transfer);
    fake.emptyBalance(accountRef);
    expect(received()).toBe(9_000); // at their bank
    const low = refusal('balance_insufficient');
    await expect(provider.reverse({ key: 'b', transferRef })).rejects.toEqual(low);
    fake.refillBalance(accountRef);
    await provider.reverse({ key: 'c', transferRef });
    const taken = { ref: transferRef, amountCents: 9_000, takenBackCents: 9_000 };
    expect(await provider.findTransfer(saleId)).toEqual(taken);
    const again = provider.reverse({ key: 'd', transferRef });
    await expect(again).rejects.toThrow(ProviderRefusedError);
    expect([received(), fake.money().us]).toEqual([0, 10_000]);
  });
});

describe('chargebacks', () => {
  it('takes the money at once, and gives it to the buyer or back to us', async () => {
    const [won, lost] = [await pay(), await pay()];
    const refs = [fake.openChargeback(won.paymentRef), fake.openChargeback(lost.paymentRef)];
    expect(fake.money()).toMatchObject({ us: 0, disputed: 20_000 });
    const refund = provider.refund({ key: 'a', paymentRef: won.paymentRef });
    await expect(refund).rejects.toEqual(refusal('charge_disputed'));

    fake.changeChargeback(refs[0] ?? '', { status: 'won' });
    fake.changeChargeback(refs[1] ?? '', { status: 'lost' });
    expect(fake.money()).toMatchObject({ us: 10_000, disputed: 0 });
    expect([won.paidByBuyer(), lost.paidByBuyer()]).toEqual([10_000, 0]);
    const listed = await provider.listChargebacks(new Date(Date.now() - HOUR));
    expect(listed.map(({ ref, status }) => [ref, status])).toEqual([
      [refs[1], 'lost'],
      [refs[0], 'won'],
    ]);

    expect(await provider.listChargebacks(new Date(Date.now() + HOUR))).toEqual([]);

    await provider.refund({ key: 'b', paymentRef: won.paymentRef });
    expect(won.paidByBuyer()).toBe(0);
    const second = provider.refund({ key: 'c', paymentRef: lost.paymentRef });
    await expect(second).rejects.toEqual(refusal('charge_disputed'));
  });

  it('leaves the money with us while the bank only asks, and a refund ends that', async () => {
    const [refunded, taken] = [await pay(), await pay()];
    const [first, second] = [refunded, taken].map(({ paymentRef }) =>
      fake.openChargeback(paymentRef, { isRefundable: true }),
    );
    expect(fake.money().us).toBe(20_000);
    fake.refundByHand(refunded.paymentRef, 1_000); // a part is not enough
    expect(await provider.readChargeback(first ?? '')).toMatchObject({ status: 'open' });
    await provider.refund({ key: 'a', paymentRef: refunded.paymentRef });
    expect(await provider.readChargeback(first ?? '')).toMatchObject({ status: 'won' });
    fake.changeChargeback(second ?? '', { isRefundable: false });
    expect(fake.money()).toMatchObject({ us: 0, disputed: 10_000 });
  });

  it('can use a word that we do not know, and concern a part', async () => {
    const { paymentRef } = await pay();
    const values = { isKnown: false, isRefundable: true, amountCents: 4_000, reason: 'general' };
    const ref = fake.openChargeback(paymentRef, values);
    const expected = { ref, paymentRef, status: 'open', respondBy: aDate, ...values };
    expect(await provider.readChargeback(ref)).toEqual(expected);
    fake.changeChargeback(ref, { isKnown: true, status: 'lost' });
    expect(fake.money().us).toBe(6_000);
  });

  it('stops a refund that waits, and can come after one that is done', async () => {
    const [waiting, done] = [await pay(), await pay()];
    fake.areRefundsPending = true;
    await provider.refund({ key: 'a', paymentRef: waiting.paymentRef });
    fake.openChargeback(waiting.paymentRef);
    const refund = await provider.findRefund(waiting.paymentRef);
    expect(refund).toMatchObject({ status: 'failed' });

    fake.areRefundsPending = false;
    await provider.refund({ key: 'b', paymentRef: done.paymentRef });
    fake.changeChargeback(fake.openChargeback(done.paymentRef), { status: 'lost' });
    expect(done.paidByBuyer()).toBe(-10_000); // the buyer has it twice, and it was our money
    expect(fake.money()).toMatchObject({ us: -10_000, disputed: 10_000 });
  });

  it('refuses one for a payment that was never paid', async () => {
    const { paymentRef } = await prepare();
    expect(() => fake.openChargeback(paymentRef)).toThrow('Nothing was charged');
  });
});

it('answers a seller who has changed their address or handle since the first try', async () => {
  const seller = { sellerId: 'one', email: 'a@example.com', handle: 'a' };
  const first = await provider.createSellerAccount(seller);
  expect(await provider.createSellerAccount(seller)).toEqual(first);
  const changes = [
    { email: 'b@example.com' },
    { handle: 'b' },
    { sellerId: 'two' },
    { version: 1 },
  ];
  for (const change of changes) {
    const other = await provider.createSellerAccount({ ...seller, ...change });
    expect(other).not.toEqual(first);
  }
  const customer = await provider.createBillingCustomer(seller);
  expect(await provider.createBillingCustomer(seller)).toEqual(customer);
  for (const change of [{ email: 'b@example.com' }, { sellerId: 'two' }]) {
    const other = await provider.createBillingCustomer({ ...seller, ...change });
    expect(other).not.toEqual(customer);
  }
});

it('moves a seller account between all its states', async () => {
  const { accountRef } = await addSeller(false);
  const read = () => provider.readSellerAccount(accountRef);
  expect(await read()).toEqual({ enabled: false, need: 'details' });
  for (const state of [
    { enabled: false, need: 'review' },
    { enabled: true, need: null },
    { enabled: true, need: 'details' }, // a warning
    { enabled: false, need: 'support' },
  ] as const) {
    fake.changeSeller(accountRef, state);
    expect(await read()).toEqual(state);
  }
  const link = { accountRef, page: 'dashboard' } as const;
  const [first, second] = [
    await provider.createSellerLink(link),
    await provider.createSellerLink(link),
  ];
  expect(first.url).not.toBe(second.url);
  fake.closeSeller(accountRef);
  expect(await read()).toEqual({ enabled: false, need: 'support' });
  await expect(provider.createSellerLink(link)).rejects.toThrow(ProviderRefusedError);
  expect(() => fake.changeSeller(accountRef, { enabled: true, need: null })).toThrow('closed');
});

describe('plans', () => {
  it('starts one when the page is paid, and the page stays complete', async () => {
    const { request, checkoutRef, read, paid } = await openCheckout();
    const ref = await fake.payCheckout(checkoutRef);
    const { subscriptionId } = request;
    const running = { ref, subscriptionId, plan: 'seller', status: 'active', endsAt: null };
    expect(await read()).toEqual({ ...running, isPaid: true, periodEndsAt: aDate });
    expect(paid()).toBe(3_000);
    expect(await fake.payCheckout(checkoutRef)).toBeUndefined();
    expect(await provider.closeCheckout(checkoutRef)).toBe('complete');
    const complete = { checkoutRef, state: 'complete', url: null };
    expect(await provider.openCheckout(request)).toEqual(complete);
    expect(paid()).toBe(3_000);
    // The payment is not one of ours.
    expect(fake.payments()).toMatchObject([{ saleId: null, status: 'paid', paidCents: 3_000 }]);
  });

  it('cannot be paid when the page is over', async () => {
    const [{ request, checkoutRef, read }, other] = [await openCheckout(), await openCheckout()];
    await fake.payCheckout(other.checkoutRef);
    fake.expireCheckout(checkoutRef);
    expect(await fake.payCheckout(checkoutRef)).toBeUndefined();
    expect(await provider.openCheckout(request)).toMatchObject({ state: 'expired', url: null });
    expect(await read()).toBeUndefined();
  });

  it('refuses a page that is open for less than 30 minutes or more than a day', async () => {
    const { request } = await openCheckout();
    for (const hours of [0.4, 25]) {
      const expiresAt = new Date(Date.now() + hours * HOUR);
      const page = provider.openCheckout({ ...request, subscriptionId: `${hours}`, expiresAt });
      await expect(page).rejects.toThrow(ProviderRefusedError);
    }
  });

  it('changes in the portal, and is cancelled there and taken back', async () => {
    const { checkoutRef, read, paid } = await openCheckout();
    const ref = (await fake.payCheckout(checkoutRef)) ?? '';
    fake.changeSubscription(ref, { plan: 'team', priceCents: 10_000 });
    const { periodEndsAt } = (await read()) ?? {};
    await provider.cancelSubscription({ subscriptionRef: ref, when: 'period_end' });
    expect(await read()).toMatchObject({ plan: 'team', status: 'active', endsAt: periodEndsAt });
    fake.changeSubscription(ref, { endsAt: null });
    fake.endPeriod(ref);
    expect(await read()).toMatchObject({ status: 'active', endsAt: null });
    expect(paid()).toBe(13_000);
    await provider.cancelSubscription({ subscriptionRef: ref, when: 'period_end' });
    fake.endPeriod(ref);
    expect(await read()).toMatchObject({ status: 'ended' });
    expect(paid()).toBe(13_000);
  });

  it('is past due after a renewal that failed, until it is paid or cancelled', async () => {
    const { checkoutRef, read, paid } = await openCheckout();
    const ref = (await fake.payCheckout(checkoutRef)) ?? '';
    const { periodEndsAt: before = new Date() } = (await read()) ?? {};
    fake.endPeriod(ref, 'declined');
    const late = await read();
    expect(late).toMatchObject({ status: 'past_due', isPaid: false });
    expect(late?.periodEndsAt.getTime()).toBeGreaterThan(before.getTime());
    expect(paid()).toBe(3_000);
    fake.retryRenewal(ref);
    expect(await read()).toMatchObject({ status: 'active', isPaid: true });
    expect(paid()).toBe(6_000);
    expect(() => fake.retryRenewal(ref)).toThrow('Nothing is left to pay');

    const cancel = (when: 'now' | 'period_end') =>
      provider.cancelSubscription({ subscriptionRef: ref, when });
    fake.disturbNext('cancelSubscription', 'answer_lost');
    await expect(cancel('now')).rejects.toThrow(ProviderUnavailableError);
    const ended = await read();
    expect(ended).toMatchObject({ status: 'ended', endsAt: aDate, isPaid: true });
    fake.takeEvents();
    await cancel('now');
    await cancel('period_end');
    expect(await read()).toEqual(ended);
    expect(fake.takeEvents()).toEqual([]);
  });

  it('can be made by hand, with a price that we do not know', async () => {
    const { customerRef, read } = await openCheckout();
    const ref = fake.addSubscription({ customerRef, plan: 'team', priceCents: 7_500 });
    fake.changeSubscription(ref, { plan: null, status: 'stopped' });
    const expected = { ref, subscriptionId: null, plan: null, status: 'stopped' };
    expect(await read()).toMatchObject(expected);
  });
});

describe('trouble', () => {
  it('loses a request, or only its answer', async () => {
    const { paymentRef, confirm, paidByBuyer } = await prepare();
    fake.disturbNext('confirmPayment', 'not_sent');
    fake.disturbNext('confirmPayment', 'answer_lost');
    await expect(confirm()).rejects.toThrow(ProviderUnavailableError);
    expect(paidByBuyer()).toBe(0);
    await expect(confirm()).rejects.toThrow(ProviderUnavailableError);
    expect(paidByBuyer()).toBe(10_000);
    expect(await confirm()).toMatchObject({ status: 'paid' });
    expect(paidByBuyer()).toBe(10_000);

    await provider.refund({ key: 'a', paymentRef });
    fake.disturbNext('refund', 'answer_lost'); // a refusal gets lost too
    const again = provider.refund({ key: 'b', paymentRef });
    await expect(again).rejects.toThrow(ProviderUnavailableError);
  });

  it('holds an answer back until it is old', async () => {
    const { accountRef } = await addSeller();
    const { promise, resolve } = Promise.withResolvers<void>();
    fake.disturbNext('readSellerAccount', promise);
    const old = provider.readSellerAccount(accountRef);
    fake.changeSeller(accountRef, { enabled: false, need: 'support' });
    const { enabled } = await provider.readSellerAccount(accountRef);
    resolve();
    expect([enabled, (await old).enabled]).toEqual([false, true]);
  });

  it('is down for everything, and comes back', async () => {
    const { paymentRef } = await prepare();
    fake.isDown = true;
    const requests = [
      provider.readPayment(paymentRef),
      provider.createCustomer({ userId: 'a' }),
      provider.findProblems(),
    ];
    for (const request of requests) {
      await expect(request).rejects.toThrow(ProviderUnavailableError);
    }
    fake.isDown = false;
    fake.problems.push('the portal is missing');
    expect(await provider.findProblems()).toEqual(['the portal is missing']);
  });

  it('comes by chance, as often as the test wants', async () => {
    const { paymentRef } = await prepare();
    fake.chance = { notSent: 0.1, answerLost: 0.2, slowMs: 0 };
    let lost = 0;
    for (let index = 0; index < 2_000; index += 1) {
      await provider.readPayment(paymentRef).catch(() => (lost += 1));
    }
    expect(lost / 2_000).toBeCloseTo(0.28, 1); // 1 - 0.9 * 0.8
  });
});

describe('events', () => {
  it('tells of each change, and only what to look at', async () => {
    const { paymentRef, saleId, chargeRef, customerRef } = await pay();
    const { accountRef } = await addSeller();
    const refundRef = fake.refundByHand(paymentRef, 1_000);
    const transfer = { key: 'a', saleId, accountRef, chargeRef, amountCents: 5_000 };
    await provider.transfer(transfer);
    const chargebackRef = fake.openChargeback(paymentRef);
    const checkout = await openCheckout();
    const subscriptionRef = await fake.payCheckout(checkout.checkoutRef);

    const events = fake.takeEvents();
    const read = readEvents(events);
    // The first is about the customer. We do not use that one, or the one about our own transfer.
    expect(events[0]?.body.toString()).toContain(customerRef);
    expect(read[0]).toBeNull();
    const told = read.flatMap((event) => (event === null ? [] : [[event.about, event.ref]]));
    expect(told).toEqual([
      ['payment', paymentRef],
      ['seller_account', accountRef],
      ['refund', refundRef],
      ['refund', refundRef],
      ['chargeback', chargebackRef],
      ['payment', fake.payments().at(-1)?.ref],
      ['subscription', subscriptionRef],
      ['subscription', checkout.checkoutRef],
    ]);
    const ids = read.flatMap((event) => event?.id ?? []);
    expect(new Set(ids).size).toBe(told.length);
    expect(readEvents(events)).toEqual(read); // the same one can come twice
    expect(fake.takeEvents()).toEqual([]);
  });

  it('tells how each of them goes on', async () => {
    const [paid, open] = [await pay(), await prepare()];
    const { saleId, chargeRef } = paid;
    const { accountRef } = await addSeller();
    const transfer = { key: 'a', saleId, accountRef, chargeRef, amountCents: 5_000 };
    const { ref: transferRef } = await provider.transfer(transfer);
    const [{ checkoutRef }, bought] = [await openCheckout(), await openCheckout()];
    const subscriptionRef = (await fake.payCheckout(bought.checkoutRef)) ?? '';
    fake.takeEvents();

    await open.confirm('pending');
    fake.bankAnswers(open.paymentRef, 'declined');
    await provider.cancelPayment(open.paymentRef);
    await provider.reverse({ key: 'b', transferRef });
    const refundRef = fake.refundByHand(paid.paymentRef, 1_000);
    fake.finishRefund(refundRef, 'failed');
    const chargebackRef = fake.openChargeback(paid.paymentRef);
    fake.changeChargeback(chargebackRef, { isKnown: false });
    fake.changeChargeback(chargebackRef, { status: 'won' });
    fake.closeSeller(accountRef);
    fake.expireCheckout(checkoutRef);
    fake.changeSubscription(subscriptionRef, { plan: 'team' });
    await provider.cancelSubscription({ subscriptionRef, when: 'now' });

    const told = readEvents(fake.takeEvents());
    expect(told.map((event) => event && [event.type, event.about, event.ref])).toEqual([
      null, // it is processing, which nobody has to know
      ['v1.payment_intent.payment_failed', 'payment', open.paymentRef],
      ['v1.payment_intent.canceled', 'payment', open.paymentRef],
      ['v1.transfer.reversed', 'transfer', transferRef],
      ['v1.refund.created', 'refund', refundRef],
      ['v1.refund.updated', 'refund', refundRef],
      ['v1.refund.failed', 'refund', refundRef],
      ['v1.charge.dispute.created', 'chargeback', chargebackRef],
      ['v1.charge.dispute.updated', 'chargeback', chargebackRef],
      ['v1.charge.dispute.closed', 'chargeback', chargebackRef],
      ['v2.core.account.closed', 'seller_account', accountRef],
      ['v1.checkout.session.expired', 'subscription', checkoutRef],
      ['v1.customer.subscription.updated', 'subscription', subscriptionRef],
      ['v1.customer.subscription.deleted', 'subscription', subscriptionRef],
    ]);
  });

  it('only takes what was signed with the secret', async () => {
    await pay();
    const [event = fake.signEvent('')] = fake.takeEvents();
    const { body, signature } = event;
    const changed = Buffer.from(body.toString().replace('created', 'deleted'));
    const foreign = createHmac('sha256', 'whsec_other').update(body).digest('hex');
    for (const [wrongBody, wrongSignature] of [
      [changed, signature],
      [body, foreign],
      [body, undefined],
    ] as const) {
      expect(() => provider.readEvent(wrongBody, wrongSignature)).toThrow(InvalidSignatureError);
    }
    const unused = fake.signEvent('{"id":"evt_1","type":"v1.invoice.paid","ref":"in_1"}');
    expect(readEvents([event, unused])).toEqual([null, null]);
  });
});

const total = (amounts: number[]) => amounts.reduce((sum, cents) => sum + cents, 0);

/**
 * Buyers, sellers, banks and our own jobs do something at random, three at the same moment, and requests and
 * answers get lost. Gives everything that happened.
 */
async function runAtRandom(seed: number, steps: number, slowMs = 0): Promise<string[]> {
  fake = createFakePayments({ seed });
  ({ provider } = fake);
  const below = (limit: number) => Math.floor(fake.random() * limit);
  function pick<T>(values: readonly T[]): T {
    const value = values[below(values.length)];
    if (value === undefined) throw new Error('Nothing is there yet');
    return value;
  }
  let count = 0;
  const newId = () => `${(count += 1)}`;
  const buyers: string[] = [];
  const sellers: string[] = [];
  const refunds: string[] = [];
  const transfers: string[] = [];
  const chargebacks: string[] = [];
  const checkouts: string[] = [];
  const subscriptions: string[] = [];
  const sellerOfSale = new Map<string, string>();
  const card = () => pick(['works', 'works', 'declined', 'needsBuyer', 'pending'] as const);
  const payment = () => pick(fake.payments());
  const paymentRef = () => payment().ref;

  const sent: (() => Promise<unknown>)[] = [];
  /** So that it can be sent again, as a job does that got no answer. */
  function send(request: () => Promise<unknown>): Promise<unknown> {
    sent.push(request);
    return request();
  }

  function createPayment() {
    const request = { key: newId(), saleId: newId(), customerRef: pick(buyers) };
    const amountCents = 50 + below(20_000);
    return send(() => provider.createPayment({ ...request, amountCents }));
  }
  function confirmPayment() {
    const request = { key: newId(), paymentRef: paymentRef(), cardRef: fake.testCards[card()] };
    return send(() => provider.confirmPayment(request));
  }
  function refund() {
    const request = { key: newId(), paymentRef: paymentRef() };
    return send(async () => refunds.push((await provider.refund(request)).ref));
  }
  function transfer() {
    const { chargeRef, paidCents } = payment();
    const [saleId, accountRef] = [newId(), pick(sellers)];
    sellerOfSale.set(saleId, accountRef);
    const amountCents = 1 + below(paidCents);
    const request = { key: newId(), saleId, accountRef, chargeRef: chargeRef ?? '', amountCents };
    return send(async () => transfers.push((await provider.transfer(request)).ref));
  }
  function reverse() {
    const request = { key: newId(), transferRef: pick(transfers) };
    return send(() => provider.reverse(request));
  }
  function openPage() {
    const plan = { plan: 'seller' as const, priceCents: 3_000 };
    const expiresAt = new Date(Date.now() + HOUR);
    const request = { subscriptionId: newId(), customerRef: pick(buyers), ...plan, expiresAt };
    return send(async () => checkouts.push((await provider.openCheckout(request)).checkoutRef));
  }

  const actions: (() => unknown)[] = [
    async () => buyers.push((await provider.createCustomer({ userId: newId() })).customerRef),
    async () => {
      const seller = { sellerId: newId(), email: 'a@example.com', handle: 'a' };
      const { accountRef } = await provider.createSellerAccount(seller);
      sellers.push(accountRef);
      fake.changeSeller(accountRef, { enabled: below(5) > 0, need: null });
    },
    createPayment,
    createPayment,
    confirmPayment,
    confirmPayment,
    refund,
    transfer,
    transfer,
    reverse,
    openPage,
    () => pick(sent)(),
    () => pick(sent)(),
    () => provider.cancelPayment(paymentRef()),
    () => provider.cancelSubscription({ subscriptionRef: pick(subscriptions), when: 'period_end' }),
    () => fake.finishAsBuyer(paymentRef(), card()),
    () => fake.bankAnswers(paymentRef(), pick(['works', 'declined'])),
    () => refunds.push(fake.refundByHand(paymentRef(), 1 + below(9_000))),
    () => fake.finishRefund(pick(refunds), pick(['done', 'failed'])),
    () => {
      const values = { isRefundable: below(2) === 0, amountCents: 1 + below(9_000) };
      chargebacks.push(fake.openChargeback(paymentRef(), values));
    },
    () => fake.changeChargeback(pick(chargebacks), { status: pick(['open', 'won', 'lost']) }),
    async () => subscriptions.push((await fake.payCheckout(pick(checkouts))) ?? 'none'),
    () => fake.endPeriod(pick(subscriptions), pick(['works', 'declined'])),
    () => fake.retryRenewal(pick(subscriptions)),
    () => fake.emptyBalance(pick(['us', ...sellers])),
    () => fake.refillBalance(pick(['us', ...sellers])),
    () => {
      fake.areRefundsPending = below(2) === 0;
    },
  ];

  /** The sums of the fake have to be the ones that its answers give. */
  async function checkMoney(): Promise<void> {
    const { buyers: paid, sellers: received, us, disputed } = fake.money();
    const allPaid = total(Object.values(paid));
    expect(allPaid).toBe(total(Object.values(received)) + us + disputed);

    const [open, lost] = [[0], [0]];
    for (const one of await provider.listChargebacks(new Date(0))) {
      if (one.status === 'lost') lost.push(one.amountCents);
      if (one.status === 'open' && !one.isRefundable) open.push(one.amountCents);
    }
    const kept = fake.payments().map((one) => {
      expect(one.paidCents).toBe(one.status === 'paid' ? one.amountCents : 0);
      expect(one.refundedCents).toBeLessThanOrEqual(one.paidCents);
      return one.paidCents - one.refundedCents;
    });
    expect(disputed).toBe(total(open));
    expect(allPaid).toBe(total(kept) - total(lost));

    const expected = Object.fromEntries(Object.keys(received).map((ref) => [ref, 0]));
    for (const [saleId, accountRef] of sellerOfSale) {
      const { amountCents = 0, takenBackCents = 0 } = (await provider.findTransfer(saleId)) ?? {};
      expected[accountRef] = (expected[accountRef] ?? 0) + amountCents - takenBackCents;
    }
    expect(received).toEqual(expected);
  }

  const log: string[] = [];
  for (let step = 1; step <= steps; step += 1) {
    fake.chance = { notSent: 0.05, answerLost: 0.1, slowMs };
    const three = [pick(actions), pick(actions), pick(actions)];
    const answers = await Promise.allSettled(three.map(async (action) => action()));
    for (const answer of answers) {
      const value: unknown = answer.status === 'fulfilled' ? answer.value : answer.reason;
      // A no, trouble, or someone who tries what makes no sense now. But never a mistake of the fake.
      expect(value).not.toBeInstanceOf(TypeError);
      log.push(value instanceof Error ? String(value) : JSON.stringify(value ?? null));
    }
    if (step % 100 > 0) continue;
    fake.chance = { notSent: 0, answerLost: 0, slowMs: 0 };
    // A refund that waits counts for its payment, and the buyer does not have the money yet.
    for (const { ref, status } of await provider.listRefunds(new Date(0))) {
      if (status === 'pending') fake.finishRefund(ref, 'failed');
    }
    await checkMoney();
  }
  return [...log, ...fake.takeEvents().map(({ body }) => body.toString())];
}

it('never loses or invents a cent, whatever happens', async () => {
  const log = await runAtRandom(2_026, 3_000);
  // Everything has happened, trouble included.
  const expected = [
    'intent.processing intent.payment_failed intent.succeeded intent.canceled',
    'refund.updated refund.failed transfer.created transfer.reversed',
    'dispute.created dispute.updated dispute.closed',
    'session.completed subscription.created subscription.updated subscription.deleted',
    'not_allowed balance_insufficient already_refunded charge_disputed',
    'ProviderUnavailableError',
  ];
  const words = expected.join(' ').split(' ');
  expect(words.filter((word) => !log.some((line) => line.includes(word)))).toEqual([]);
});

it('never loses or invents a cent when requests and answers overtake each other', async () => {
  expect(await runAtRandom(2_027, 200, 5)).not.toEqual([]);
});

it('does the same again with the same seed', async () => {
  const run = async () =>
    (await runAtRandom(7, 300)).map((line) => line.replaceAll(/"\d{4}-\d\d-.*?"/g, 'a date'));
  expect(await run()).toEqual(await run());
});

it('lets the seed decide who overtakes whom, and not the timers', async () => {
  async function race(): Promise<number[]> {
    const one = createFakePayments({ seed: 7 });
    one.chance.slowMs = 5;
    const arrived: number[] = [];
    const callers = [1, 2, 3, 4, 5].map(async (caller) => {
      for (let count = 0; count < 10; count += 1) {
        await one.provider.findProblems();
        arrived.push(caller);
      }
    });
    await Promise.all(callers);
    return arrived;
  }
  const first = await race();
  expect(first.slice(0, 5)).not.toEqual([1, 2, 3, 4, 5]);
  for (let count = 0; count < 5; count += 1) expect(await race()).toEqual(first);
});

it('refuses a seed that gives no random numbers', () => {
  for (const seed of [0, -1, 1.5, 2 ** 31 - 1]) {
    expect(() => createFakePayments({ seed })).toThrow('The seed has to be');
  }
});

it('has other references without a seed', async () => {
  const refs = [createFakePayments(), createFakePayments()].map(async (one) => {
    const { customerRef } = await one.provider.createCustomer({ userId: 'a' });
    return customerRef;
  });
  expect(new Set(await Promise.all(refs)).size).toBe(2);
});

it('can be switched off, and its key taken away, in the middle of a test', async () => {
  expect([provider.isOn, provider.canAsk]).toEqual([true, true]);
  const { paymentRef } = await pay();
  fake.isOn = false;
  expect([provider.isOn, provider.canAsk]).toEqual([false, true]);
  expect((await provider.readPayment(paymentRef)).status).toBe('paid'); // what has begun goes on

  fake.canAsk = false;
  const { isOn: _isOn, canAsk, ...functions } = provider;
  expect(canAsk).toBe(false);
  for (const call of Object.values(functions) as ((nothing: unknown) => unknown)[]) {
    await expect((async () => call({}))()).rejects.toThrow(PaymentsOffError);
  }
  fake.canAsk = true;
  expect((await provider.readPayment(paymentRef)).status).toBe('paid');

  const off = createFakePayments({ isOn: false, canAsk: false }).provider;
  expect([off.isOn, off.canAsk]).toEqual([false, false]);
});
