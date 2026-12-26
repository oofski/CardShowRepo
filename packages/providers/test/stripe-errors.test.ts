import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createStripePayments,
  type PaymentProvider,
  ProviderRefusedError,
  ProviderUnavailableError,
} from '../src/index.ts';
import {
  type Body,
  example,
  failureOf,
  KEY,
  paymentsAt,
  PLANS,
  refusal,
  startStripe,
  status,
  type StripeServer,
} from './stripe-server.ts';

let stripe: StripeServer;
let payments: PaymentProvider;
beforeEach(async () => {
  stripe = await startStripe();
  payments = paymentsAt(stripe.url);
});
afterEach(() => stripe.close());

const REFUND = 'POST /v1/refunds';
const refund = () => payments.refund({ key: 'row:1', paymentRef: 'pi_1' });

describe('we do not know what happened', () => {
  it.each([
    ['a wrong key', 401, {}, 'StripeAuthenticationError'],
    ['a key without the right', 403, {}, 'StripePermissionError'],
    ['the same key at the same time', 409, { code: 'lock_timeout' }, 'StripeAPIError'],
    ['too many requests', 429, { code: 'rate_limit' }, 'StripeRateLimitError'],
    [
      'too many requests, as v2 says it',
      429,
      { type: 'rate_limit', code: 'account_rate_limit_exceeded' },
      'StripeRateLimitError',
    ],
    ['a failure of Stripe', 500, { type: 'api_error' }, 'StripeAPIError'],
    ['a key for something else', 400, { type: 'idempotency_error' }, 'StripeIdempotencyError'],
    [
      'a key for something else, as v2 says it',
      400,
      { type: undefined, code: 'idempotency_error' },
      'StripeInvalidRequestError',
    ],
  ])('%s', async (_, code, error: Body, type) => {
    stripe.on(REFUND, refusal(code, error));
    const failure = await failureOf(refund());
    expect(failure).toBeInstanceOf(ProviderUnavailableError);
    expect(failure).toMatchObject({ cause: { name: type } });
    expect(stripe.requests).toHaveLength(1); // this client has no retries
  });

  it('when there is no answer', async () => {
    payments = paymentsAt(stripe.url, { timeoutMs: 200 });
    stripe.on(REFUND, 'hang');
    expect(await failureOf(refund())).toMatchObject({ cause: { name: 'StripeConnectionError' } });
    stripe.on(REFUND, 'drop');
    expect(await failureOf(refund())).toMatchObject({ cause: { name: 'StripeConnectionError' } });
    await stripe.close();
    expect(await failureOf(refund())).toBeInstanceOf(ProviderUnavailableError);
    stripe = await startStripe(); // for afterEach
  });

  it('when something in between answers', async () => {
    stripe.on(REFUND, status(502, { message: 'Bad gateway for jenny@example.com' }));
    expect(await failureOf(refund())).toMatchObject({ cause: { name: 'StripeAPIError' } });
  });
});

it.each([
  ['a card', 402, { type: 'card_error', code: 'card_declined' }, 'card_declined'],
  ['a request', 400, { code: 'charge_already_refunded' }, 'charge_already_refunded'],
  ['a request without a code', 400, {}, 'invalid_request_error'],
  ['something that is not there', 404, { code: 'resource_missing' }, 'resource_missing'],
])('Stripe refuses %s with a clear no', async (_, code, error: Body, expected) => {
  stripe.on(REFUND, refusal(code, error));
  const failure = await failureOf(refund());
  expect(failure).toBeInstanceOf(ProviderRefusedError);
  expect(failure).toMatchObject({ code: expected });
});

it('says no in v2 as well', async () => {
  const code = 'account_creation_liability_unacknowledged';
  stripe.on('POST /v2/core/accounts', refusal(400, { type: undefined, code }));
  const seller = { sellerId: 'seller-1', email: 'jenny@example.com', handle: 'jenny' };
  expect(await failureOf(payments.createSellerAccount(seller))).toMatchObject({ code });
});

it('keeps the payment inside an error for itself', async () => {
  const payment_intent = example('payment_intent', { receipt_email: 'jenny@example.com' });
  const error = refusal(402, { type: 'card_error', code: 'card_declined', payment_intent });
  stripe.on(REFUND, error);
  expect(await failureOf(refund())).toBeInstanceOf(ProviderRefusedError);
  stripe.on('POST /v1/payment_intents/pi_1/confirm', error); // and then the payment cannot be read
  const confirm = { key: 'row:confirm', paymentRef: 'pi_1', cardRef: 'pm_1' };
  expect(await failureOf(payments.confirmPayment(confirm))).toBeInstanceOf(ProviderRefusedError);
  stripe.on('GET /v1/payment_intents/pi_1', refusal(500, { payment_intent }));
  expect(await failureOf(payments.confirmPayment(confirm))).toBeInstanceOf(
    ProviderUnavailableError,
  );
});

it('repeats a request as often as we say, with the same key', async () => {
  payments = paymentsAt(stripe.url, { retries: 2 }); // not 1, because the package does that by itself
  const failure = refusal(500, {});
  stripe.on(REFUND, failure, failure, example('refund', { payment_intent: 'pi_1' }));
  expect((await refund()).status).toBe('done');
  const keys = stripe.requests.map(({ headers }) => headers['idempotency-key']);
  expect(keys).toEqual(['row:1', 'row:1', 'row:1']);
});

describe('the key', () => {
  it.each(['sk_live_topsecret', 'rk_live_topsecret', 'pk_test_topsecret', 'topsecret', ''])(
    'is refused without showing it: %s',
    async (secretKey) => {
      const failure = await failureOf(() => paymentsAt(stripe.url, { secretKey }));
      expect(String(failure)).toContain('Only a test key of Stripe is allowed');
    },
  );

  it('can be a restricted one for tests', () => {
    expect(() => paymentsAt(stripe.url, { secretKey: 'rk_test_1' })).not.toThrow();
  });

  it('can be missing. Then everything says that payments are off', async () => {
    const none = createStripePayments({
      secretKey: undefined,
      webhookSecret: undefined,
      isOn: false,
      appUrl: 'http://127.0.0.1:3001',
      plans: PLANS,
      timeoutMs: 1_000,
      retries: 0,
    });
    const { isOn, canAsk, ...rest } = none;
    expect({ isOn, canAsk }).toEqual({ isOn: false, canAsk: false });
    // Each gets something that fits none of them, because it must not look at it.
    const functions = Object.values(rest) as ((nothing: unknown) => unknown)[];
    expect(functions).toHaveLength(28);
    for (const call of functions) {
      const failure = await failureOf(async () => call({ words: [] }));
      expect(failure).toMatchObject({ name: 'PaymentsOffError' });
    }
  });

  it('is sent, and nothing about us or how long it took', async () => {
    stripe.on('GET /v1/transfers', { data: [] });
    await payments.findTransfer('sale-1');
    await payments.findTransfer('sale-1');
    const headers = stripe.requests[1]?.headers;
    expect(headers?.authorization).toBe(`Bearer ${KEY}`);
    expect(headers).not.toHaveProperty('x-stripe-client-telemetry');
  });
});
