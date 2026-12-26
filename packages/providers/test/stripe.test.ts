import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type PaymentProvider,
  ProviderRefusedError,
  ProviderUnavailableError,
} from '../src/index.ts';
import {
  type Body,
  example,
  failureOf,
  list,
  paymentsAt,
  refusal,
  startStripe,
  type StripeServer,
} from './stripe-server.ts';

let stripe: StripeServer;
let payments: PaymentProvider;
beforeEach(async () => {
  stripe = await startStripe();
  payments = paymentsAt(stripe.url);
});
afterEach(() => stripe.close());

const SECRET = 'pi_1_secret_1';
const charge = example('charge', { id: 'ch_1', amount: 5_000, amount_refunded: 0 });
const intent = (values: Body = {}) =>
  example('payment_intent', {
    id: 'pi_1',
    amount: 5_000,
    client_secret: SECRET,
    metadata: { sale_id: 'sale-1' },
    last_payment_error: null,
    ...values,
  });
const paid = intent({ status: 'succeeded', amount_received: 5_000, latest_charge: charge });
const PAID = {
  ref: 'pi_1',
  saleId: 'sale-1',
  amountCents: 5_000,
  paidCents: 5_000,
  refundedCents: 0,
  chargeRef: 'ch_1',
  status: 'paid',
  clientSecret: null,
};
const refused = (code: string) => {
  const failed = { ...charge, status: 'failed' };
  return intent({ last_payment_error: { type: 'card_error', code }, latest_charge: failed });
};

describe('a payment', () => {
  it('is made without a word about the buyer or the card', async () => {
    stripe.on('POST /v1/payment_intents', intent());
    const payment = {
      key: 'row:create',
      saleId: 'sale-1',
      customerRef: 'cus_1',
      amountCents: 5_000,
    };
    expect(await payments.createPayment(payment)).toEqual({ paymentRef: 'pi_1' });
    expect(stripe.sent('POST /v1/payment_intents')).toEqual({
      amount: '5000',
      currency: 'usd',
      customer: 'cus_1',
      'allowed_payment_method_types[0]': 'card',
      transfer_group: 'sale-1',
      'metadata[sale_id]': 'sale-1',
    });
    const headers = stripe.requests[0]?.headers;
    expect(headers?.['idempotency-key']).toBe('row:create');
    expect(headers?.['stripe-version']).toBe('2026-12-16.endive');
  });

  it.each([
    ['nobody has tried yet', intent(), 'unconfirmed', SECRET],
    [
      'with a card, but not tried',
      intent({ status: 'requires_confirmation' }),
      'unconfirmed',
      SECRET,
    ],
    ['at the bank', intent({ status: 'processing' }), 'pending', null],
    ['with a question of the bank', intent({ status: 'requires_action' }), 'confirm', SECRET],
    ['that needs the buyer', refused('authentication_required'), 'confirm', SECRET],
    ['that was refused', refused('card_declined'), 'declined', SECRET],
    [
      'that was refused, and changed by hand since then',
      { ...refused('card_declined'), last_payment_error: null },
      'declined',
      SECRET,
    ],
    ['that was stopped', intent({ status: 'canceled' }), 'cancelled', null],
  ])('%s', async (_, answer, expected, clientSecret) => {
    stripe.on('GET /v1/payment_intents/pi_1', answer);
    const unpaid = { ...PAID, paidCents: 0, chargeRef: null };
    expect(await payments.readPayment('pi_1')).toEqual({
      ...unpaid,
      status: expected,
      clientSecret,
    });
  });

  it('that is paid names its charge and what went back', async () => {
    const latest_charge = { ...charge, amount_refunded: 1_200 };
    stripe.on('GET /v1/payment_intents/pi_1', paid, { ...paid, latest_charge });
    expect(await payments.readPayment('pi_1')).toEqual(PAID);
    expect(await payments.readPayment('pi_1')).toEqual({ ...PAID, refundedCents: 1_200 });
    expect(stripe.requests[0]?.params).toEqual({ 'expand[0]': 'latest_charge' });
  });

  it('of something else has no sale', async () => {
    stripe.on('GET /v1/payment_intents/pi_1', { ...paid, metadata: {} });
    expect((await payments.readPayment('pi_1')).saleId).toBeNull();
  });

  it.each([
    ['a status that we do not use', intent({ status: 'requires_capture' })],
    ['a new status', intent({ status: 'on_hold' })],
    ['a charge without its refunds', { ...paid, latest_charge: 'ch_1' }],
    ['no charge at all', { ...paid, latest_charge: null }],
  ])('is not guessed from %s', async (_, answer) => {
    stripe.on('GET /v1/payment_intents/pi_1', answer);
    expect(await failureOf(payments.readPayment('pi_1'))).toBeInstanceOf(ProviderUnavailableError);
  });
});

describe('charging a card', () => {
  const CONFIRM = 'POST /v1/payment_intents/pi_1/confirm';
  const confirm = () =>
    payments.confirmPayment({ key: 'row:confirm', paymentRef: 'pi_1', cardRef: 'pm_1' });

  it('says that the buyer is not there', async () => {
    stripe.on(CONFIRM, paid);
    expect(await confirm()).toEqual(PAID);
    expect(stripe.sent(CONFIRM)).toEqual({
      payment_method: 'pm_1',
      off_session: 'true',
      'expand[0]': 'latest_charge',
    });
    expect(stripe.requests[0]?.headers['idempotency-key']).toBe('row:confirm');
  });

  it.each([
    ['card_declined', 'declined'],
    ['expired_card', 'declined'],
    ['authentication_required', 'confirm'],
  ])('is an answer when the bank says %s', async (code, expected) => {
    const answer = refused(code);
    stripe.on(CONFIRM, refusal(402, { type: 'card_error', code, payment_intent: answer }));
    stripe.on('GET /v1/payment_intents/pi_1', answer);
    expect(await confirm()).toMatchObject({ status: expected, clientSecret: SECRET });
  });

  it('is an answer when it was paid or stopped before', async () => {
    const code = 'payment_intent_unexpected_state';
    stripe.on(CONFIRM, refusal(400, { code, payment_intent: { ...paid, latest_charge: 'ch_1' } }));
    stripe.on('GET /v1/payment_intents/pi_1', paid, intent({ status: 'canceled' }));
    expect(await confirm()).toEqual(PAID);
    expect((await confirm()).status).toBe('cancelled');
  });

  describe('with a card that is gone', () => {
    const CARDS = 'GET /v1/customers/cus_1/payment_methods';
    const PAYMENT = '/v1/payment_intents/pi_1';
    beforeEach(() => {
      const noted = intent({ metadata: { sale_id: 'sale-1', card_gone: 'true' } });
      stripe.on(CONFIRM, refusal(400, {})); // we do not know the words
      stripe.on(`GET ${PAYMENT}`, intent({ customer: 'cus_1' }), noted);
      stripe.on(`POST ${PAYMENT}`, noted);
      stripe.on(CARDS, list(example('payment_method', { id: 'pm_2' })));
    });

    it('counts as declined, also when it is read later', async () => {
      expect(await confirm()).toMatchObject({ status: 'declined', clientSecret: SECRET });
      expect(stripe.sent(`POST ${PAYMENT}`)).toEqual({
        'metadata[card_gone]': 'true',
        'expand[0]': 'latest_charge',
      });
      expect((await payments.readPayment('pi_1')).status).toBe('declined');
    });

    it('is not the reason when the buyer still has the card', async () => {
      stripe.on(CARDS, list(example('payment_method', { id: 'pm_1' })));
      expect(await failureOf(confirm())).toBeInstanceOf(ProviderRefusedError);
    });

    it('is not guessed when Stripe does not answer', async () => {
      stripe.on(CARDS, refusal(500, {}));
      expect(await failureOf(confirm())).toBeInstanceOf(ProviderUnavailableError);
    });
  });
});

describe('stopping a payment', () => {
  const CANCEL = 'POST /v1/payment_intents/pi_1/cancel';

  it('sends no key of ours, so that an old no is not repeated', async () => {
    stripe.on(CANCEL, intent({ status: 'canceled' }));
    expect((await payments.cancelPayment('pi_1')).status).toBe('cancelled');
    expect(stripe.sent(CANCEL)).toEqual({
      cancellation_reason: 'abandoned',
      'expand[0]': 'latest_charge',
    });
    expect(stripe.requests[0]?.headers['idempotency-key']).toMatch(/^stripe-node-retry-/);
  });

  it.each([
    ['paid', paid],
    ['pending', intent({ status: 'processing' })],
    ['cancelled', intent({ status: 'canceled' })],
  ])('can come too late: %s', async (expected, now) => {
    stripe.on(CANCEL, refusal(400, { code: 'payment_intent_unexpected_state' }));
    stripe.on('GET /v1/payment_intents/pi_1', now);
    expect((await payments.cancelPayment('pi_1')).status).toBe(expected);
  });
});

describe('a refund', () => {
  const refund = (values: Body = {}) =>
    example('refund', { id: 're_1', amount: 5_000, payment_intent: 'pi_1', charge, ...values });

  it('is for all that is left', async () => {
    stripe.on('POST /v1/refunds', refund());
    const done = { ref: 're_1', paymentRef: 'pi_1', status: 'done' };
    expect(await payments.refund({ key: 'row:1', paymentRef: 'pi_1' })).toEqual(done);
    expect(stripe.sent('POST /v1/refunds')).toEqual({ payment_intent: 'pi_1' });
    expect(stripe.requests[0]?.headers['idempotency-key']).toBe('row:1');
  });

  it.each([
    ['succeeded', 'done'],
    ['pending', 'pending'],
    ['requires_action', 'pending'],
    ['failed', 'failed'],
    ['canceled', 'failed'],
    [null, 'pending'],
    ['a_new_word', 'pending'],
  ])('with the status %s is %s', async (word, expected) => {
    stripe.on('GET /v1/refunds', list(refund({ status: word })));
    expect(await payments.findRefund('pi_1')).toEqual({
      ref: 're_1',
      paymentRef: 'pi_1',
      status: expected,
    });
  });

  const all = (status: string) => refund({ id: 're_all', status });
  const rest = (status: string) => refund({ id: 're_rest', amount: 3_800, status });
  const byHand = (status: string) => refund({ id: 're_hand', amount: 1_200, status });

  it.each([
    ['there is none', []],
    ['only a part went back by hand', [byHand('succeeded')]],
    ['a part by hand has failed', [byHand('failed')]],
    [
      'one part by hand is on its way and another one failed',
      [byHand('failed'), byHand('pending')],
    ],
  ])('is not found when %s', async (_, newestFirst) => {
    stripe.on('GET /v1/refunds', list(...newestFirst));
    expect(await payments.findRefund('pi_1')).toBeUndefined();
    expect(stripe.sent('GET /v1/refunds')).toMatchObject({ payment_intent: 'pi_1' });
  });

  it.each([
    ['done with all its parts', [rest('succeeded'), byHand('succeeded')], 're_rest', 'done'],
    ['pending with the rest', [rest('pending'), byHand('succeeded')], 're_rest', 'pending'],
    ['pending with the part by hand', [rest('succeeded'), byHand('pending')], 're_hand', 'pending'],
    ['failed with the rest', [rest('failed'), byHand('succeeded')], 're_rest', 'failed'],
    ['failed, also after another part', [byHand('succeeded'), all('failed')], 're_all', 'failed'],
    ['failed with the part by hand', [rest('succeeded'), byHand('failed')], 're_hand', 'failed'],
    ['done by a second try', [all('succeeded'), all('failed')], 're_all', 'done'],
  ])('is %s', async (_, newestFirst, ref, expected) => {
    stripe.on('GET /v1/refunds', list(...newestFirst));
    const found = await payments.findRefund('pi_1');
    expect(found).toEqual({ ref, paymentRef: 'pi_1', status: expected });
  });

  it('is listed since a moment, on every page, and only with a payment', async () => {
    const more = { ...list(refund({ id: 're_9' })), has_more: true };
    stripe.on('GET /v1/refunds', more, list(refund(), refund({ payment_intent: null })));
    const found = await payments.listRefunds(new Date('2026-12-20T00:00:00.900Z'));
    expect(found.map(({ ref }) => ref)).toEqual(['re_9', 're_1']);
    expect(stripe.requests.map(({ params }) => params)).toEqual([
      { 'created[gte]': '1797724800', limit: '100' },
      { 'created[gte]': '1797724800', limit: '100', starting_after: 're_9' },
    ]);
  });

  it('is found by its id, and only with a payment', async () => {
    const ONE = 'GET /v1/refunds/re_1';
    stripe.on(ONE, refund({ status: 'failed' }), refund({ payment_intent: null }));
    const failed = { ref: 're_1', paymentRef: 'pi_1', status: 'failed' };
    expect(await payments.readRefund('re_1')).toEqual(failed);
    expect(await payments.readRefund('re_1')).toBeUndefined();
    expect(await payments.readRefund('re_none')).toBeUndefined();
    stripe.on(ONE, refusal(500, {}));
    expect(await failureOf(payments.readRefund('re_1'))).toBeInstanceOf(ProviderUnavailableError);
  });
});

describe('the share of the seller', () => {
  const transfer = example('transfer', { id: 'tr_1', amount: 4_800, amount_reversed: 0 });

  it('comes out of the money of the sale', async () => {
    stripe.on('POST /v1/transfers', transfer);
    const answer = await payments.transfer({
      key: 'row:1',
      saleId: 'sale-1',
      accountRef: 'acct_1',
      chargeRef: 'ch_1',
      amountCents: 4_800,
    });
    expect(answer).toEqual({ ref: 'tr_1', amountCents: 4_800, takenBackCents: 0 });
    expect(stripe.sent('POST /v1/transfers')).toEqual({
      amount: '4800',
      currency: 'usd',
      destination: 'acct_1',
      source_transaction: 'ch_1',
      transfer_group: 'sale-1',
    });
    expect(stripe.requests[0]?.headers['idempotency-key']).toBe('row:1');
  });

  it('is found by the sale', async () => {
    const back = { ...transfer, amount_reversed: 4_800, reversed: true };
    stripe.on('GET /v1/transfers', list(), list(back));
    expect(await payments.findTransfer('sale-1')).toBeUndefined();
    expect(await payments.findTransfer('sale-1')).toMatchObject({ takenBackCents: 4_800 });
    expect(stripe.requests[0]?.params).toMatchObject({ transfer_group: 'sale-1' });
  });

  it('can be taken back, unless the balance of the seller is too low', async () => {
    stripe.on(
      'POST /v1/transfers/tr_1/reversals',
      example('transfer_reversal', { id: 'trr_1' }),
      refusal(400, { code: 'balance_insufficient' }),
    );
    const reversal = { key: 'row:1', transferRef: 'tr_1' };
    expect(await payments.reverse(reversal)).toEqual({ reversalRef: 'trr_1' });
    expect(stripe.requests[0]?.params).toEqual({});
    expect(await failureOf(payments.reverse(reversal))).toMatchObject({
      name: 'ProviderRefusedError',
      code: 'balance_insufficient',
    });
  });
});

describe('a chargeback', () => {
  const dispute = (values: Body) =>
    example('dispute', { id: 'dp_1', amount: 5_000, payment_intent: 'pi_1', ...values });

  it.each([
    ['warning_needs_response', 'open', true],
    ['warning_under_review', 'open', true],
    ['needs_response', 'open', true],
    ['under_review', 'open', true],
    ['appeal_needs_response', 'open', true],
    ['appeal_under_review', 'open', true],
    ['won', 'won', true],
    ['warning_closed', 'won', true],
    ['lost', 'lost', true],
    ['prevented', 'open', false],
    ['a_new_word', 'open', false],
  ])('with the status %s is %s', async (word, expected, isKnown) => {
    stripe.on('GET /v1/disputes/dp_1', dispute({ status: word, is_charge_refundable: false }));
    const isAsked = word.endsWith('needs_response');
    expect(await payments.readChargeback('dp_1')).toEqual({
      ref: 'dp_1',
      paymentRef: 'pi_1',
      status: expected,
      isKnown,
      isRefundable: false,
      amountCents: 5_000,
      reason: 'general',
      respondBy: isAsked ? new Date(1_723_679_999_000) : null,
    });
  });

  it('has no date when the bank takes no answer', async () => {
    const evidence_details = { due_by: 0 };
    stripe.on('GET /v1/disputes', list(dispute({ status: 'needs_response', evidence_details })));
    const found = await payments.listChargebacks(new Date('2026-12-20T00:00:00Z'));
    expect(found).toMatchObject([{ respondBy: null, isRefundable: true }]);
    expect(stripe.sent('GET /v1/disputes')).toEqual({ 'created[gte]': '1797724800', limit: '100' });
  });
});

describe('the cards of a buyer', () => {
  const card = example('payment_method', { id: 'pm_1', customer: 'cus_1' });

  it('belong to a customer without a name', async () => {
    stripe.on('POST /v1/customers', example('customer', { id: 'cus_1' }));
    expect(await payments.createCustomer({ userId: 'user-1' })).toEqual({ customerRef: 'cus_1' });
    expect(stripe.sent('POST /v1/customers')).toEqual({ 'metadata[user_id]': 'user-1' });
    expect(stripe.requests[0]?.headers['idempotency-key']).toBe('customer:user-1');
  });

  it('are saved for later', async () => {
    stripe.on('POST /v1/setup_intents', example('setup_intent', { client_secret: 'seti_1' }));
    expect(await payments.startSavingCard('cus_1')).toEqual({ clientSecret: 'seti_1' });
    expect(stripe.sent('POST /v1/setup_intents')).toEqual({
      customer: 'cus_1',
      'allowed_payment_method_types[0]': 'card',
      usage: 'off_session',
    });
  });

  it('are listed without the address that Stripe has', async () => {
    stripe.on('GET /v1/customers/cus_1/payment_methods', list(card));
    expect(await payments.listCards('cus_1')).toEqual([
      { ref: 'pm_1', brand: 'visa', last4: '4242', expMonth: 8, expYear: 2030 },
    ]);
  });

  it('are removed only for their owner', async () => {
    stripe.on('GET /v1/customers/cus_1/payment_methods', list(card));
    stripe.on('POST /v1/payment_methods/pm_1/detach', card, refusal(400, {}), refusal(500, {}));
    const remove = (cardRef: string) => payments.removeCard({ customerRef: 'cus_1', cardRef });
    expect(await remove('pm_2')).toBe(false);
    expect(await remove('../../customers')).toBe(false);
    expect(stripe.requests).toHaveLength(2);
    expect(await remove('pm_1')).toBe(true);
    expect(await remove('pm_1')).toBe(false); // someone else was faster
    expect(await failureOf(remove('pm_1'))).toBeInstanceOf(ProviderUnavailableError);
  });
});

describe('a seller', () => {
  const ACCOUNTS = 'POST /v2/core/accounts';
  const seller = { sellerId: 'seller-1', email: 'ann@example.com', handle: 'anns_cards' };

  it('gets an account with nothing but an email address and a handle', async () => {
    stripe.on(ACCOUNTS, { id: 'acct_1', object: 'v2.core.account' });
    expect(await payments.createSellerAccount(seller)).toEqual({ accountRef: 'acct_1' });
    expect(stripe.sent(ACCOUNTS)).toEqual({
      contact_email: 'ann@example.com',
      display_name: 'anns_cards',
      identity: { country: 'us' },
      dashboard: 'express',
      defaults: {
        currency: 'usd',
        responsibilities: { fees_collector: 'application', losses_collector: 'application' },
      },
      configuration: {
        recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
      },
      metadata: { seller_id: 'seller-1' },
    });
  });

  it('gets the same key again, and another one with other words', async () => {
    stripe.on(ACCOUNTS, { id: 'acct_1' });
    for (const change of [{}, {}, { email: 'new@example.com' }, { version: 1 }]) {
      await payments.createSellerAccount({ ...seller, ...change });
    }
    const keys = stripe.requests.map(({ headers }) => headers['idempotency-key']);
    expect(keys[0]).toMatch(/^seller:seller-1:[0-9a-f]{64}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(3);
  });

  it('gets a link to the check, or to the dashboard', async () => {
    const LINKS = 'POST /v2/core/account_links';
    stripe.on(LINKS, { url: 'https://connect.stripe.com/x' });
    const link = await payments.createSellerLink({ accountRef: 'acct_1', page: 'onboarding' });
    expect(link).toEqual({ url: 'https://connect.stripe.com/x' });
    await payments.createSellerLink({ accountRef: 'acct_1', page: 'dashboard' });
    const refresh_url = 'https://app.example.com/seller/payouts?link=expired';
    const return_url = 'https://app.example.com/seller/payouts';
    expect(stripe.requests.map(({ params }) => params['use_case'])).toEqual([
      { type: 'account_onboarding', account_onboarding: { refresh_url, return_url } },
      { type: 'account_dashboard', account_dashboard: { refresh_url } },
    ]);
  });

  const works = { status: 'active', status_details: [] };
  const not = (word: string, code: string, resolution: string) => ({
    status: word,
    status_details: [{ code, resolution }],
  });
  const asked = (from: string, deadline: string) => ({
    entries: [{ awaiting_action_from: from, minimum_deadline: { status: deadline } }],
  });
  const incomplete = not('restricted', 'requirements_past_due', 'provide_info');
  const checking = not('restricted', 'requirements_pending_verification', 'no_resolution');
  const over = not('rejected', 'rejected_fraud', 'no_resolution');

  it.each([
    ['who can be paid', works, works, {}, true, null],
    ['who is asked later', works, works, asked('user', 'eventually_due'), true, null],
    ['whom Stripe is checking again', works, works, asked('stripe', 'currently_due'), true, null],
    ['who is asked now', works, works, asked('user', 'currently_due'), true, 'details'],
    ['who has not begun', incomplete, incomplete, asked('user', 'past_due'), false, 'details'],
    ['without a bank account', works, incomplete, {}, false, 'details'],
    [
      'who waits',
      not('pending', 'determining_status', 'no_resolution'),
      works,
      {},
      false,
      'review',
    ],
    ['whose papers are checked', checking, checking, {}, false, 'review'],
    ['whom Stripe has rejected', over, incomplete, {}, false, 'support'],
    [
      'from elsewhere',
      not('unsupported', 'unsupported_country', 'no_resolution'),
      works,
      {},
      false,
      'support',
    ],
    [
      'who has to write to Stripe',
      works,
      not('restricted', 'restricted_other', 'contact_stripe'),
      {},
      false,
      'support',
    ],
    ['about whom Stripe says nothing', works, undefined, {}, false, 'support'],
  ])('%s', async (_, stripe_transfers, payouts, requirements, enabled, need) => {
    const capabilities = { stripe_balance: { stripe_transfers, payouts } };
    const account = { id: 'acct_1', configuration: { recipient: { capabilities } }, requirements };
    stripe.on('GET /v2/core/accounts/acct_1', account);
    expect(await payments.readSellerAccount('acct_1')).toEqual({ enabled, need });
    expect(stripe.requests[0]?.params).toEqual({
      'include[0]': 'configuration.recipient',
      'include[1]': 'requirements',
    });
  });

  it('whose account is closed needs help', async () => {
    const capabilities = { stripe_balance: { stripe_transfers: works, payouts: works } };
    const configuration = { recipient: { capabilities } };
    stripe.on('GET /v2/core/accounts/acct_1', { id: 'acct_1', closed: true, configuration });
    const closed = { enabled: false, need: 'support' };
    expect(await payments.readSellerAccount('acct_1')).toEqual(closed);
  });
});

describe('buying a plan', () => {
  const PRICES = 'GET /v1/prices';
  const SESSIONS = 'POST /v1/checkout/sessions';
  const price = (values: Body = {}) =>
    example('price', {
      id: 'price_1',
      unit_amount: 3_000,
      metadata: { plan: 'seller' },
      ...values,
    });
  const session = (values: Body = {}) =>
    example('checkout.session', { id: 'cs_1', url: 'https://checkout.stripe.com/x', ...values });
  const checkout = {
    subscriptionId: 'row-1',
    customerRef: 'cus_1',
    plan: 'seller',
    priceCents: 3_000,
    expiresAt: new Date('2026-12-26T12:00:00Z'),
  } as const;

  it('uses a customer of its own', async () => {
    stripe.on('POST /v1/customers', example('customer', { id: 'cus_1' }));
    const seller = { sellerId: 'seller-1', email: 'ann@example.com' };
    expect(await payments.createBillingCustomer(seller)).toEqual({ customerRef: 'cus_1' });
    expect(stripe.sent('POST /v1/customers')).toEqual({
      email: 'ann@example.com',
      'metadata[seller_id]': 'seller-1',
    });
    const key = stripe.requests[0]?.headers['idempotency-key'];
    expect(key).toMatch(/^billing-customer:seller-1:/);
    expect(key).not.toContain('ann');
  });

  it('happens on a page for our row', async () => {
    stripe.on(PRICES, list(price()));
    stripe.on(SESSIONS, session());
    stripe.on('GET /v1/checkout/sessions/cs_1', session());
    expect(await payments.openCheckout(checkout)).toEqual({
      checkoutRef: 'cs_1',
      state: 'open',
      url: 'https://checkout.stripe.com/x',
    });
    expect(stripe.sent(PRICES)).toMatchObject({ 'lookup_keys[0]': 'plan_seller', active: 'true' });
    expect(stripe.sent(SESSIONS)).toEqual({
      mode: 'subscription',
      customer: 'cus_1',
      'line_items[0][price]': 'price_1',
      'line_items[0][quantity]': '1',
      'allowed_payment_method_types[0]': 'card',
      'subscription_data[metadata][subscription_id]': 'row-1',
      expires_at: '1798286400',
      success_url: 'https://app.example.com/seller/plan?checkout=done',
      cancel_url: 'https://app.example.com/seller/plan',
    });
    const [, made] = stripe.requests;
    expect(made?.headers['idempotency-key']).toBe('checkout:row-1');
  });

  it.each(['complete', 'expired'])('shows a page that is %s by now', async (now) => {
    stripe.on(PRICES, list(price()));
    stripe.on(SESSIONS, session()); // the answer of the first request, again
    stripe.on('GET /v1/checkout/sessions/cs_1', session({ status: now, url: null }));
    expect(await payments.openCheckout(checkout)).toEqual({
      checkoutRef: 'cs_1',
      state: now,
      url: null,
    });
  });

  it.each([
    ['is missing', list()],
    ['is another one', list(price({ unit_amount: 2_500 }))],
    ['is for a year', list(price({ recurring: { interval: 'year', interval_count: 1 } }))],
    ['is for two months', list(price({ recurring: { interval: 'month', interval_count: 2 } }))],
    ['is in another currency', list(price({ currency: 'cad' }))],
    ['was made by hand, without the plan', list(price({ metadata: {} }))],
  ])('is refused when the price %s', async (_, prices) => {
    stripe.on(PRICES, prices);
    const failure = await failureOf(payments.openCheckout(checkout));
    expect(failure).toMatchObject({ name: 'ProviderRefusedError', code: 'price_not_set_up' });
    expect(stripe.requests).toHaveLength(1);
  });

  it('can be stopped, unless it was faster', async () => {
    const EXPIRE = 'POST /v1/checkout/sessions/cs_1/expire';
    stripe.on(EXPIRE, session({ status: 'expired' }), refusal(400, {}));
    stripe.on('GET /v1/checkout/sessions/cs_1', session({ status: 'complete' }), session());
    expect(await payments.closeCheckout('cs_1')).toBe('expired');
    expect(await payments.closeCheckout('cs_1')).toBe('complete');
    expect(await failureOf(payments.closeCheckout('cs_1'))).toBeInstanceOf(
      ProviderUnavailableError,
    );
  });

  it('ends on a page with our own settings', async () => {
    const PORTALS = 'GET /v1/billing_portal/configurations';
    const portal = (id: string, metadata: Body) =>
      example('billing_portal.configuration', { id, metadata });
    const byHand = portal('bpc_1', {});
    stripe.on(PORTALS, list(byHand), list(byHand, portal('bpc_2', { made_for: 'seller_plans' })));
    const url = 'https://billing.stripe.com/x';
    stripe.on('POST /v1/billing_portal/sessions', example('billing_portal.session', { url }));
    expect(await failureOf(payments.openPortal('cus_1'))).toMatchObject({
      code: 'portal_not_set_up',
    });
    expect(await payments.openPortal('cus_1')).toEqual({ url });
    expect(stripe.sent('POST /v1/billing_portal/sessions')).toEqual({
      customer: 'cus_1',
      configuration: 'bpc_2',
      return_url: 'https://app.example.com/seller/plan',
    });
  });
});

describe('a subscription', () => {
  const END = 1_798_286_400;
  const subscription = (values: Body = {}, plan: string | undefined = 'seller') => {
    const price = example('price', { metadata: plan === undefined ? {} : { plan } });
    return example('subscription', {
      id: 'sub_1',
      status: 'active',
      metadata: { subscription_id: 'row-1' },
      items: list({ id: 'si_1', current_period_end: END, price }),
      cancel_at: null,
      cancel_at_period_end: false,
      ended_at: null,
      ...values,
    });
  };
  const read = async (...found: Body[]) => {
    stripe.on('GET /v1/subscriptions', list(...found));
    return payments.readSubscriptions('cus_1');
  };

  it.each([
    ['incomplete', 'incomplete'],
    ['trialing', 'active'],
    ['active', 'active'],
    ['past_due', 'past_due'],
    ['unpaid', 'stopped'],
    ['paused', 'stopped'],
    ['canceled', 'ended'],
    ['incomplete_expired', 'ended'],
  ])('with the status %s is %s', async (word, expected) => {
    expect(await read(subscription({ status: word }))).toEqual([
      {
        ref: 'sub_1',
        subscriptionId: 'row-1',
        plan: 'seller',
        status: expected,
        periodEndsAt: new Date(END * 1_000),
        endsAt: null,
        isPaid: false,
      },
    ]);
    expect(stripe.sent('GET /v1/subscriptions')).toMatchObject({
      customer: 'cus_1',
      status: 'all',
    });
  });

  it('ends with the month, on a day, or has ended', async () => {
    const found = await read(
      subscription({ cancel_at_period_end: true }),
      subscription({ cancel_at: END + 5 }),
      subscription({ status: 'canceled', cancel_at: END, ended_at: END - 5 }),
    );
    expect(found.map(({ endsAt }) => endsAt?.getTime())).toEqual(
      [END, END + 5, END - 5].map((seconds) => seconds * 1_000),
    );
  });

  it('says whether its last bill is paid, also when it is over', async () => {
    const words = ['paid', 'open', 'draft', 'uncollectible', 'void'];
    const found = await read(
      ...words.map((word) => {
        const latest_invoice = { id: 'in_1', object: 'invoice', status: word };
        return subscription({ status: 'canceled', latest_invoice });
      }),
    );
    expect(found.map(({ isPaid }) => isPaid)).toEqual([true, false, false, false, false]);
  });

  it('can be made by hand, for something that we do not know', async () => {
    const [found] = await read(subscription({ metadata: {} }, 'gold'));
    expect(found).toMatchObject({ subscriptionId: null, plan: null });
  });

  it('is not guessed from a new status', async () => {
    expect(await failureOf(read(subscription({ status: 'resting' })))).toBeInstanceOf(
      ProviderUnavailableError,
    );
  });

  it('ends with the month or at once', async () => {
    stripe.on('POST /v1/subscriptions/sub_1', subscription());
    stripe.on('DELETE /v1/subscriptions/sub_1', subscription());
    await payments.cancelSubscription({ subscriptionRef: 'sub_1', when: 'period_end' });
    await payments.cancelSubscription({ subscriptionRef: 'sub_1', when: 'now' });
    expect(stripe.sent('POST /v1/subscriptions/sub_1')).toEqual({
      cancel_at: 'min_period_end',
      proration_behavior: 'none',
    });
    expect(stripe.sent('DELETE /v1/subscriptions/sub_1')).toEqual({});
  });

  it('can have ended already, but not only be refused', async () => {
    stripe.on('DELETE /v1/subscriptions/sub_1', refusal(404, { code: 'resource_missing' }));
    stripe.on('GET /v1/subscriptions/sub_1', subscription({ status: 'canceled' }), subscription());
    const cancel = { subscriptionRef: 'sub_1', when: 'now' } as const;
    await payments.cancelSubscription(cancel);
    expect(await failureOf(payments.cancelSubscription(cancel))).toBeInstanceOf(
      ProviderRefusedError,
    );
  });
});
