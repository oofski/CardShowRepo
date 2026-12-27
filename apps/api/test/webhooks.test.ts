import { createHmac } from 'node:crypto';
import { Writable } from 'node:stream';

import { businessConfig } from '@app/config';
import { createJobSender, createPool, webhookEvents } from '@app/db';
import { createLogger } from '@app/observability';
import { createStripePayments, createSupabaseAuth } from '@app/providers';
import type { SignedEvent } from '@app/providers/testing';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { buildApp } from '../src/app.ts';
import { LOCAL, startTestApi, type TestApi } from './test-api.ts';

const SECRET = 'whsec_test';

let api: TestApi;
/** The same API, with the real way to check a signature. It makes no request to Stripe. */
let real: FastifyInstance;
let pool: Pool;
let logs = '';
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  const { config } = api.database;
  pool = createPool(config, { applicationName: 'webhooks', onConnectionError: () => {} });
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs += chunk.toString();
      done();
    },
  });
  const jobs = createJobSender(config, () => {});
  real = await buildApp({
    ...LOCAL,
    logger: createLogger({ service: 'api', level: 'trace', rawErrorMessages: false }, destination),
    reportError: api.reportError,
    isDatabaseReady: async () => true,
    serveDocs: false,
    adminsNeedSecondFactor: false,
    pool,
    auth: createSupabaseAuth({ url: api.auth.url, publishableKey: 'test' }),
    payments: createStripePayments({
      secretKey: 'sk_test_none',
      webhookSecret: SECRET,
      isOn: true,
      appUrl: 'https://app.example.com',
      plans: businessConfig.plans,
      timeoutMs: 1_000,
      retries: 0,
    }),
    storage: api.photoStorage,
    jobs,
  });
  real.addHook('onClose', () => jobs.stop());
});
afterAll(async () => {
  await real.close();
  await pool.end();
  await api.close();
});
beforeEach(async () => {
  await api.database.query('truncate app.webhook_events');
  await api.database.query(`delete from pgboss.job where name = 'provider.event'`);
});

async function post(
  app: FastifyInstance,
  { body, signature }: { body: string | Buffer; signature?: string | undefined },
  contentType = 'application/json; charset=utf-8',
) {
  const headers = {
    'content-type': contentType,
    ...(signature !== undefined && { 'stripe-signature': signature }),
  };
  const response = await app.inject({
    method: 'POST',
    url: '/v1/webhooks/stripe',
    headers,
    payload: body,
  });
  expect(response.headers['cache-control']).toBe('no-store');
  const { error } = response.json<{ error?: { code: string } }>();
  return error === undefined ? response.statusCode : `${response.statusCode} ${error.code}`;
}
const stored = () => api.db.select().from(webhookEvents);
const jobs = async () =>
  (await api.database.query(`select data from pgboss.job where name = 'provider.event'`)).map(
    (job) => job['data'],
  );

/** One event that is ours, from the stand-in. */
async function takeEvent(): Promise<SignedEvent> {
  const words = { sellerId: 'somebody', email: 'somebody@example.com', handle: 'somebody' };
  const { accountRef } = await api.payments.provider.createSellerAccount(words);
  api.payments.changeSeller(accountRef, { enabled: true, need: null });
  const event = api.payments.takeEvents().at(-1);
  if (event === undefined) throw new Error('No event');
  return event;
}

describe('an event', () => {
  it('is kept with its job, and never what it says', async () => {
    const event = await takeEvent();
    expect(await post(api.app, event)).toBe(200);
    const { id, type, ref } = JSON.parse(event.body.toString()) as Record<string, string>;
    const rows = await stored();
    expect(rows).toMatchObject([
      {
        provider: 'stripe',
        eventId: id,
        type,
        about: 'seller_account',
        objectRef: ref,
        processedAt: null,
      },
    ]);
    expect(await jobs()).toEqual([{ eventId: rows[0]?.id }]);
  });

  it('that comes fifty times at once is one row and one job', async () => {
    const event = await takeEvent();
    const answers = await Promise.all(Array.from({ length: 50 }, () => post(api.app, event)));
    expect(new Set(answers)).toEqual(new Set([200]));
    expect([(await stored()).length, (await jobs()).length]).toEqual([1, 1]);
    // Also when it was done long ago.
    await api.db.update(webhookEvents).set({ processedAt: new Date() });
    const before = await stored();
    expect(await post(api.app, event)).toBe(200);
    expect(await stored()).toEqual(before);
    expect(await jobs()).toHaveLength(1);
  });

  it('that we do not use is accepted, and not kept', async () => {
    const body = JSON.stringify({ id: 'evt_other', type: 'v1.customer.created', ref: 'cus_1' });
    expect(await post(api.app, api.payments.signEvent(body))).toBe(200);
    expect([await stored(), await jobs()]).toEqual([[], []]);
  });

  it('is not kept without its job, so the provider sends it again', async () => {
    const event = await takeEvent();
    const table = 'alter table pgboss.job_common';
    await api.database.query(`${table} add constraint never check (false) not valid`);
    try {
      expect(await post(api.app, event)).toBe('500 internal_error');
    } finally {
      await api.database.query(`${table} drop constraint never`);
    }
    expect(await stored()).toEqual([]);
    api.reportError.mockClear();
    expect(await post(api.app, event)).toBe(200);
    expect([(await stored()).length, (await jobs()).length]).toEqual([1, 1]);
  });
});

/** As Stripe signs what it sends. */
function sign(body: string, { secret = SECRET, secondsAgo = 0 } = {}): string {
  const time = Math.floor(Date.now() / 1_000) - secondsAgo;
  const signature = createHmac('sha256', secret).update(`${time}.${body}`).digest('hex');
  return `t=${time},v1=${signature}`;
}
const PAID = {
  id: 'evt_1',
  object: 'v2.core.event',
  type: 'v1.payment_intent.succeeded',
  livemode: false,
  created: '2026-12-26T10:00:00.000Z',
  related_object: { id: 'pi_xylophone', type: 'payment_intent', url: '/v1/payment_intents/pi_1' },
};
const text = JSON.stringify(PAID);

describe('the signature', () => {
  it('counts for exactly the bytes that came, whatever they call themselves', async () => {
    const spaced = `${JSON.stringify(PAID, null, 2)}\n`; // JSON that was read and written again would differ
    expect(await post(real, { body: spaced, signature: sign(spaced) })).toBe(200);
    expect(await stored()).toMatchObject([{ eventId: 'evt_1', about: 'payment' }]);
    for (const type of ['text/plain', 'application/octet-stream', 'text/csv']) {
      expect(await post(real, { body: text, signature: sign(text) }, type)).toBe(200);
    }
    expect(await stored()).toHaveLength(1);
  });

  const snapshot = JSON.stringify({
    id: 'evt_1',
    object: 'event',
    type: 'payment_intent.succeeded',
    livemode: false,
    data: { object: {} },
  });
  const live = JSON.stringify({ ...PAID, livemode: true });
  it.each([
    ['none', text, undefined],
    ['of nobody', text, 'nonsense'],
    ['with another secret', text, sign(text, { secret: 'whsec_other' })],
    ['of another body', text.replace('pi_xylophone', 'pi_2'), sign(text)],
    ['that is too old', text, sign(text, { secondsAgo: 301 })],
    ['of an event with the whole object', snapshot, sign(snapshot)],
    ['of real money', live, sign(live)],
    ['of nothing', '', sign('')],
    ['of something else', 'hello', sign('hello')],
  ])('is refused: %s', async (_name, body, signature) => {
    expect(await post(real, { body, signature })).toBe('400 invalid_signature');
    expect([await stored(), await jobs()]).toEqual([[], []]);
  });

  it('is not even checked for more than 64 KB', async () => {
    const [most, more] = ['x'.repeat(64 * 1024), 'x'.repeat(64 * 1024 + 1)];
    expect(await post(real, { body: most, signature: sign(most) })).toBe('400 invalid_signature');
    expect(await post(real, { body: more, signature: sign(more) })).toBe('413 invalid_request');
  });

  it('is in no log, and neither is the event', () => {
    expect(logs).toContain('/v1/webhooks/stripe');
    expect(logs).not.toMatch(/xylophone|evt_1|v1=|whsec/);
  });
});

it('leaves the JSON of all other routes alone', async () => {
  const person = await api.addPerson();
  expect((await api.call(person, 'PATCH', '/v1/me', { displayName: 'Another' })).statusCode).toBe(
    200,
  );
  const authorization = `Bearer ${await api.auth.tokenFor(person)}`;
  const headers = { authorization, 'content-type': 'application/xml' };
  const other = { method: 'PATCH', url: '/v1/me', headers, payload: '{}' } as const;
  expect((await api.app.inject(other)).statusCode).toBe(415);
});

it('never fails', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
