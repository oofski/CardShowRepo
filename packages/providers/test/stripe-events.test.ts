import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';

import { InvalidSignatureError, ProviderUnavailableError } from '../src/index.ts';
import { type Body, failureOf, KEY, paymentsAt, WEBHOOK_SECRET } from './stripe-server.ts';

const payments = paymentsAt('http://127.0.0.1:1'); // an event is checked without a request
const signer = new Stripe(KEY);

/** As v2.core.event in Stripe's OpenAPI file. v1 objects have the same form since 2026-09-30. */
const event = (type: string, values: Body = {}) => ({
  id: 'evt_1',
  object: 'v2.core.event',
  type,
  livemode: false,
  created: '2026-12-26T10:00:00.000Z',
  related_object: { id: 'pi_1', type: 'payment_intent', url: '/v1/payment_intents/pi_1' },
  ...values,
});
const PAID = event('v1.payment_intent.succeeded');

interface Signing {
  secret?: string;
  secondsAgo?: number;
}
function sign(payload: string, { secret = WEBHOOK_SECRET, secondsAgo = 0 }: Signing = {}): string {
  const timestamp = Math.floor(Date.now() / 1_000) - secondsAgo;
  return signer.webhooks.generateTestHeaderString({ payload, secret, timestamp });
}
const bytes = (text: string) => new Uint8Array(Buffer.from(text));
function read(body: object, signing?: Signing) {
  const text = JSON.stringify(body);
  return payments.readEvent(bytes(text), sign(text, signing));
}

describe('an event', () => {
  it('only says what to look at', () => {
    expect(read(PAID)).toEqual({
      id: 'evt_1',
      type: 'v1.payment_intent.succeeded',
      about: 'payment',
      ref: 'pi_1',
    });
  });

  it.each([
    ['v1.payment_intent.payment_failed', 'payment'],
    ['v1.refund.failed', 'refund'],
    ['v1.transfer.reversed', 'transfer'],
    ['v1.charge.dispute.created', 'chargeback'],
    ['v1.checkout.session.completed', 'subscription'],
    ['v1.customer.subscription.updated', 'subscription'],
    ['v2.core.account[configuration.recipient].capability_status_updated', 'seller_account'],
    ['v2.core.account[requirements].updated', 'seller_account'],
  ])('%s is about a %s', (type, about) => {
    const related_object = { id: 'x_1', type: 'x', url: '/x' };
    expect(read(event(type, { related_object }))).toMatchObject({ about, ref: 'x_1' });
  });

  it.each([
    ['v1.payment_intent.created', {}],
    ['v2.core.event_destination.ping', {}],
    ['v9.something.new', { related_object: null }],
    ['v1.balance.available', { related_object: { type: 'balance', url: '/v1/balance' } }],
  ])('%s is not for us', (type, values) => {
    expect(read(event(type, values))).toBeNull();
  });
});

describe('it is not from Stripe, or not meant for us', () => {
  const text = JSON.stringify(PAID);
  const snapshot = { id: 'evt_1', object: 'event', type: 'payment_intent.succeeded' };

  it.each([
    ['another secret', () => read(PAID, { secret: 'whsec_other' })],
    ['more than 5 minutes ago', () => read(PAID, { secondsAgo: 301 })],
    ['another body', () => payments.readEvent(bytes(text.replace('pi_1', 'pi_2')), sign(text))],
    ['other spaces', () => payments.readEvent(bytes(JSON.stringify(PAID, null, 1)), sign(text))],
    ['no signature', () => payments.readEvent(bytes(text), undefined)],
    ['a signature without sense', () => payments.readEvent(bytes(text), 'v1=1')],
    ['real money', () => read({ ...PAID, livemode: true })],
    ['no word about real money', () => read({ ...PAID, livemode: undefined })],
    ['an event with the whole object', () => read({ ...snapshot, livemode: false })],
    ['no JSON', () => payments.readEvent(bytes('jenny'), sign('jenny'))],
  ])('%s', async (_, call) => {
    expect(await failureOf(call)).toBeInstanceOf(InvalidSignatureError);
  });

  it('accepts one that is a little late', () => {
    expect(read(PAID, { secondsAgo: 290 })).not.toBeNull();
  });
});

it('cannot be checked without the secret', async () => {
  const none = paymentsAt('http://127.0.0.1:1', { webhookSecret: undefined });
  const text = JSON.stringify(PAID);
  expect(await failureOf(() => none.readEvent(bytes(text), sign(text)))).toBeInstanceOf(
    ProviderUnavailableError,
  );
});
