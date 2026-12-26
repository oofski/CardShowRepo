import { deepEqual, equal, notEqual, ok, rejects, throws } from 'node:assert/strict';

import {
  InvalidSignatureError,
  ProviderRefusedError,
  ProviderUnavailableError,
} from '../errors.ts';
import type { PaymentProvider } from '../payments.ts';

export interface ContractHelpers {
  /** References of test cards that work without being saved. */
  cards: { works: string; declined: string; needsBuyer: string };
  /** The buyer pays with a card that works, on their phone. */
  finishAsBuyer: (paymentRef: string) => Promise<unknown>;
  /** Another one for each run. It is in all keys and ids, so that a run finds nothing of an older one. */
  name: string;
}

export interface ContractCheck {
  name: string;
  /** Throws when the provider does not keep what the interface promises. */
  run: (provider: PaymentProvider, helpers: ContractHelpers) => Promise<void>;
}

const PRICE = 12_345;
/** The price of the plan "seller" in packages/config. Stripe has to be set up with the same. */
const PLAN_PRICE = 3_000;

/** A payment that nobody has tried to charge. The label has to be different in each check. */
async function preparePayment(provider: PaymentProvider, { name }: ContractHelpers, label: string) {
  const id = `${name}-${label}`;
  const { customerRef } = await provider.createCustomer({ userId: id });
  const request = { key: `${id}-create`, saleId: id, customerRef, amountCents: PRICE };
  const { paymentRef } = await provider.createPayment(request);
  return { id, request, paymentRef };
}

async function preparePaid(provider: PaymentProvider, helpers: ContractHelpers, label: string) {
  const prepared = await preparePayment(provider, helpers, label);
  const { id, paymentRef } = prepared;
  const cardRef = helpers.cards.works;
  const paid = await provider.confirmPayment({ key: `${id}-confirm`, paymentRef, cardRef });
  ok(paid.chargeRef !== null, 'the payment has no charge');
  return { ...prepared, chargeRef: paid.chargeRef };
}

/**
 * What our code relies on, for every PaymentProvider. In the tests it runs against the fake, and with a test
 * key against Stripe. So it only uses what both can do: nobody here can open a chargeback, finish the
 * onboarding of a seller, save a card or pay for a plan, and no test card leaves a payment pending. Without a
 * seller who is ready it also says nothing about a transfer that works, or one that is above its charge.
 */
export const paymentContract: ContractCheck[] = [
  {
    name: 'makes a payment without charging it',
    async run(provider, helpers) {
      const { id, paymentRef } = await preparePayment(provider, helpers, 'make');
      const { clientSecret, ...payment } = await provider.readPayment(paymentRef);
      ok(clientSecret, 'the buyer cannot pay it when we may not try');
      deepEqual(payment, {
        ref: paymentRef,
        saleId: id,
        amountCents: PRICE,
        paidCents: 0,
        refundedCents: 0,
        chargeRef: null,
        status: 'unconfirmed',
      });
    },
  },
  {
    name: 'makes one payment for a key, and does not take another request with it',
    async run(provider, helpers) {
      const { request, paymentRef } = await preparePayment(provider, helpers, 'key');
      equal((await provider.createPayment(request)).paymentRef, paymentRef);
      for (const change of [{ amountCents: PRICE + 1 }, { saleId: `${request.saleId}-other` }]) {
        const other = provider.createPayment({ ...request, ...change });
        await rejects(other, ProviderUnavailableError);
      }
    },
  },
  {
    name: 'refuses amounts that no card can pay',
    async run(provider, helpers) {
      const { id, request } = await preparePayment(provider, helpers, 'amount');
      for (const amountCents of [49, 100_000_000]) {
        const payment = { ...request, key: `${id}-${amountCents}`, amountCents };
        await rejects(provider.createPayment(payment), ProviderRefusedError);
      }
    },
  },
  {
    name: 'charges a card once, whatever the keys are',
    async run(provider, helpers) {
      const { id, paymentRef } = await preparePayment(provider, helpers, 'charge');
      const confirm = (key: string, cardRef = helpers.cards.works) =>
        provider.confirmPayment({ key, paymentRef, cardRef });
      const first = await confirm(`${id}-1`);
      equal(first.status, 'paid');
      equal(first.paidCents, PRICE);
      equal(first.refundedCents, 0);
      equal(first.clientSecret, null);
      notEqual(first.chargeRef, null);
      deepEqual(await confirm(`${id}-1`), first);
      deepEqual(await confirm(`${id}-2`), first);
      await rejects(confirm(`${id}-1`, helpers.cards.declined), ProviderUnavailableError);
      deepEqual(await provider.readPayment(paymentRef), first);
    },
  },
  {
    name: 'says that a card was declined, and the buyer can still pay the same payment',
    async run(provider, helpers) {
      const { id, paymentRef } = await preparePayment(provider, helpers, 'decline');
      const confirm = { key: `${id}-1`, paymentRef, cardRef: helpers.cards.declined };
      const declined = await provider.confirmPayment(confirm);
      equal(declined.status, 'declined');
      equal(declined.paidCents, 0);
      equal(declined.chargeRef, null); // Stripe has a charge here, but one that failed
      ok(declined.clientSecret, 'the buyer cannot finish it without the secret');
      deepEqual(await provider.readPayment(paymentRef), declined);

      await helpers.finishAsBuyer(paymentRef);
      const paid = await provider.readPayment(paymentRef);
      equal(paid.status, 'paid');
      equal(paid.paidCents, PRICE);
      equal(paid.clientSecret, null);
      // A job that hangs behind sends its request again.
      await provider.confirmPayment(confirm);
      deepEqual(await provider.readPayment(paymentRef), paid);
    },
  },
  {
    // Nobody asks the bank here. The money job would try for ever, or have nothing for the buyer to pay with.
    name: 'says that a card is declined when it does not exist any more',
    async run(provider, helpers) {
      const { id, paymentRef } = await preparePayment(provider, helpers, 'gone');
      const confirm = { key: `${id}-1`, paymentRef, cardRef: 'pm_none' };
      const declined = await provider.confirmPayment(confirm);
      equal(declined.status, 'declined');
      equal(declined.paidCents, 0);
      ok(declined.clientSecret, 'the buyer cannot finish it without the secret');
      deepEqual(await provider.readPayment(paymentRef), declined);

      await helpers.finishAsBuyer(paymentRef);
      equal((await provider.readPayment(paymentRef)).status, 'paid');
    },
  },
  {
    name: 'says that the bank wants to ask the buyer, and the buyer can confirm',
    async run(provider, helpers) {
      const { id, paymentRef } = await preparePayment(provider, helpers, 'ask');
      const cardRef = helpers.cards.needsBuyer;
      const asked = await provider.confirmPayment({ key: `${id}-1`, paymentRef, cardRef });
      equal(asked.status, 'confirm');
      equal(asked.paidCents, 0);
      equal(asked.chargeRef, null);
      ok(asked.clientSecret, 'the buyer cannot finish it without the secret');
      deepEqual(await provider.readPayment(paymentRef), asked);

      await helpers.finishAsBuyer(paymentRef);
      equal((await provider.readPayment(paymentRef)).status, 'paid');
    },
  },
  {
    name: 'cancels a payment for good',
    async run(provider, helpers) {
      const { id, paymentRef } = await preparePayment(provider, helpers, 'cancel');
      const cancelled = await provider.cancelPayment(paymentRef);
      equal(cancelled.status, 'cancelled');
      equal(cancelled.paidCents, 0);
      equal(cancelled.clientSecret, null);
      deepEqual(await provider.cancelPayment(paymentRef), cancelled);
      const confirm = { key: `${id}-1`, paymentRef, cardRef: helpers.cards.works };
      deepEqual(await provider.confirmPayment(confirm), cancelled);
      deepEqual(await provider.readPayment(paymentRef), cancelled);
    },
  },
  {
    name: 'cancels a payment that waits for the buyer',
    async run(provider, helpers) {
      for (const card of ['declined', 'needsBuyer'] as const) {
        const { id, paymentRef } = await preparePayment(provider, helpers, `leave-${card}`);
        const cardRef = helpers.cards[card];
        await provider.confirmPayment({ key: `${id}-1`, paymentRef, cardRef });
        const cancelled = await provider.cancelPayment(paymentRef);
        equal(cancelled.status, 'cancelled');
        equal(cancelled.clientSecret, null);
      }
    },
  },
  {
    name: 'does not cancel what is paid',
    async run(provider, helpers) {
      const { paymentRef } = await preparePaid(provider, helpers, 'late');
      const answer = await provider.cancelPayment(paymentRef);
      equal(answer.status, 'paid');
      equal(answer.paidCents, PRICE);
      deepEqual(await provider.readPayment(paymentRef), answer);
    },
  },
  {
    name: 'ends as paid or as cancelled when the buyer pays at the same moment',
    async run(provider, helpers) {
      const { id, paymentRef } = await preparePayment(provider, helpers, 'race');
      const cardRef = helpers.cards.declined;
      await provider.confirmPayment({ key: `${id}-1`, paymentRef, cardRef });
      const [cancel] = await Promise.allSettled([
        provider.cancelPayment(paymentRef),
        helpers.finishAsBuyer(paymentRef),
      ]);
      const { status, paidCents } = await provider.readPayment(paymentRef);
      ok(status === 'paid' || status === 'cancelled', `it ended as ${status}`);
      equal(paidCents, status === 'paid' ? PRICE : 0);
      if (cancel.status === 'fulfilled') equal(cancel.value.status, status);
    },
  },
  {
    name: 'gives all the money back, once',
    async run(provider, helpers) {
      const since = new Date(Date.now() - 60_000); // the clock of the provider can be another
      const { id, paymentRef } = await preparePaid(provider, helpers, 'refund');
      equal(await provider.findRefund(paymentRef), undefined);
      const refund = await provider.refund({ key: `${id}-refund`, paymentRef });
      equal(refund.paymentRef, paymentRef);
      notEqual(refund.status, 'failed');
      equal((await provider.refund({ key: `${id}-refund`, paymentRef })).ref, refund.ref);
      equal((await provider.findRefund(paymentRef))?.ref, refund.ref);
      equal((await provider.readRefund(refund.ref))?.paymentRef, paymentRef);
      equal(await provider.readRefund('re_none'), undefined);
      await rejects(provider.refund({ key: `${id}-again`, paymentRef }), ProviderRefusedError);

      const payment = await provider.readPayment(paymentRef);
      equal(payment.status, 'paid');
      equal(payment.paidCents, PRICE);
      equal(payment.refundedCents, PRICE);

      const isListed = async (from: Date) =>
        (await provider.listRefunds(from)).some(({ ref }) => ref === refund.ref);
      equal(await isListed(since), true);
      equal(await isListed(new Date(Date.now() + 3_600_000)), false);
    },
  },
  {
    name: 'refuses to give back what nobody has paid',
    async run(provider, helpers) {
      const { id, paymentRef } = await preparePayment(provider, helpers, 'nothing');
      await rejects(provider.refund({ key: `${id}-refund`, paymentRef }), ProviderRefusedError);
      equal(await provider.findRefund(paymentRef), undefined);
    },
  },
  {
    name: 'gives a seller one account, and a page to fill in the details',
    async run(provider, { name }) {
      const seller = { sellerId: name, email: 'seller@example.com', handle: 'contract' };
      const { accountRef } = await provider.createSellerAccount(seller);
      equal((await provider.createSellerAccount(seller)).accountRef, accountRef);
      // They can change both while we still wait for the first answer. That must not block them.
      await provider.createSellerAccount({ ...seller, email: 'b@example.com', handle: 'other' });
      deepEqual(await provider.readSellerAccount(accountRef), { enabled: false, need: 'details' });
      const link = await provider.createSellerLink({ accountRef, page: 'onboarding' });
      equal(new URL(link.url).protocol, 'https:');
    },
  },
  {
    name: 'refuses a transfer to an account that cannot receive it, or does not exist',
    async run(provider, helpers) {
      const { id, chargeRef } = await preparePaid(provider, helpers, 'transfer');
      const seller = { sellerId: id, email: 'seller@example.com', handle: 'contract' };
      const { accountRef: notReady } = await provider.createSellerAccount(seller);
      for (const accountRef of [notReady, 'acct_none']) {
        const transfer = { saleId: id, chargeRef, accountRef, amountCents: PRICE };
        const answer = provider.transfer({ ...transfer, key: `${id}-${accountRef}` });
        await rejects(answer, ProviderRefusedError);
      }
      equal(await provider.findTransfer(id), undefined);
    },
  },
  {
    name: 'starts without cards, and does not remove one that is not there',
    async run(provider, { name }) {
      const { customerRef } = await provider.createCustomer({ userId: `${name}-cards` });
      ok((await provider.startSavingCard(customerRef)).clientSecret, 'there is no secret');
      deepEqual(await provider.listCards(customerRef), []);
      equal(await provider.removeCard({ customerRef, cardRef: 'pm_none' }), false);
    },
  },
  {
    name: 'opens one page for a plan, and closes it',
    async run(provider, { name }) {
      const seller = { sellerId: `${name}-plan`, email: 'seller@example.com' };
      const { customerRef } = await provider.createBillingCustomer(seller);
      equal((await provider.createBillingCustomer(seller)).customerRef, customerRef);
      await provider.createBillingCustomer({ ...seller, email: 'b@example.com' });
      equal(new URL((await provider.openPortal(customerRef)).url).protocol, 'https:');

      const request = {
        subscriptionId: `${name}-subscription`,
        customerRef,
        plan: 'seller' as const,
        priceCents: PLAN_PRICE,
        expiresAt: new Date(Date.now() + 3_600_000),
      };
      const opened = await provider.openCheckout(request);
      equal(opened.state, 'open');
      equal(new URL(opened.url ?? '').protocol, 'https:');
      deepEqual(await provider.openCheckout(request), opened);
      const later = new Date(request.expiresAt.getTime() + 60_000);
      const changed = provider.openCheckout({ ...request, expiresAt: later });
      await rejects(changed, ProviderUnavailableError);

      equal(await provider.closeCheckout(opened.checkoutRef), 'expired');
      equal(await provider.closeCheckout(opened.checkoutRef), 'expired');
      const closed = { checkoutRef: opened.checkoutRef, state: 'expired', url: null };
      deepEqual(await provider.openCheckout(request), closed);
      deepEqual(await provider.readSubscriptions(customerRef), []);
    },
  },
  {
    name: 'refuses what it does not know',
    async run(provider, { name, cards }) {
      const key = `${name}-unknown`;
      const requests = [
        provider.readSellerAccount('acct_none'),
        provider.createSellerLink({ accountRef: 'acct_none', page: 'onboarding' }),
        provider.startSavingCard('cus_none'),
        provider.createPayment({ key, saleId: name, customerRef: 'cus_none', amountCents: PRICE }),
        provider.confirmPayment({
          key: `${key}-1`,
          paymentRef: 'pi_none',
          cardRef: cards.works,
        }),
        provider.readPayment('pi_none'),
        provider.cancelPayment('pi_none'),
        provider.refund({ key: `${key}-2`, paymentRef: 'pi_none' }),
        provider.reverse({ key: `${key}-3`, transferRef: 'tr_none' }),
        provider.readChargeback('du_none'),
        provider.closeCheckout('cs_none'),
        provider.openPortal('cus_none'),
        provider.cancelSubscription({ subscriptionRef: 'sub_none', when: 'now' }),
        provider.cancelSubscription({ subscriptionRef: 'sub_none', when: 'period_end' }),
      ];
      const answers = await Promise.allSettled(requests);
      for (const [index, answer] of answers.entries()) {
        const isRefused =
          answer.status === 'rejected' && answer.reason instanceof ProviderRefusedError;
        ok(isRefused, `request ${index + 1} was not refused`);
      }
    },
  },
  {
    name: 'lists chargebacks and its own problems',
    async run(provider) {
      deepEqual(await provider.listChargebacks(new Date(Date.now() + 3_600_000)), []);
      ok(Array.isArray(await provider.findProblems()));
    },
  },
  {
    name: 'takes no event that someone else has signed',
    run(provider) {
      const body = Buffer.from('{"id":"evt_1","type":"v1.refund.created"}');
      for (const signature of [undefined, '', 'wrong', `t=1,v1=${'0'.repeat(64)}`]) {
        throws(() => provider.readEvent(body, signature), InvalidSignatureError);
      }
      return Promise.resolve();
    },
  },
];
