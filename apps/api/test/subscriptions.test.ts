import { Writable } from 'node:stream';
import { setTimeout } from 'node:timers/promises';

import {
  auditLog,
  createJobSender,
  createPool,
  items,
  sellerAccounts,
  subscriptions,
  users,
} from '@app/db';
import { createLogger } from '@app/observability';
import { syncPlan } from '@app/payments';
import { createSupabaseAuth } from '@app/providers';
import type { FakeRequest } from '@app/providers/testing';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { buildApp } from '../src/app.ts';
import { DAY, LOCAL, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let app: FastifyInstance;
let pool: Pool;
/** What the job "sellers.sync" does. */
let sync: (sellerId: string) => Promise<void>;
let logs = '';
/** The same API with more connections, and with a log that the last test reads. */
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  const { config } = api.database;
  pool = createPool(
    { ...config, poolMax: 30 },
    { applicationName: 'plans', onConnectionError: () => {} },
  );
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs += chunk.toString();
      done();
    },
  });
  const jobs = createJobSender(config, () => {});
  app = await buildApp({
    ...LOCAL,
    logger: createLogger({ service: 'api', level: 'trace', rawErrorMessages: false }, destination),
    reportError: api.reportError,
    isDatabaseReady: async () => true,
    serveDocs: false,
    adminsNeedSecondFactor: false,
    pool,
    auth: createSupabaseAuth({ url: api.auth.url, publishableKey: 'test' }),
    payments: api.payments.provider,
    storage: api.photoStorage,
    jobs,
  });
  app.addHook('onClose', () => jobs.stop());
  const { provider: payments } = api.payments;
  sync = (sellerId) => syncPlan({ pool, payments, jobs, reportError: api.reportError }, sellerId);
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await api.close();
});

async function send(
  who: Person,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: Record<string, unknown>,
) {
  const headers = { authorization: `Bearer ${await api.auth.tokenFor(who)}` };
  const url = `/v1${path}`;
  const response = await app.inject({ method, url, headers, ...(body && { payload: body }) });
  const { error } = response.json<{ error?: { code: string } }>();
  return { status: response.statusCode, code: error?.code, response };
}
type Answer = Awaited<ReturnType<typeof send>>;
const outcome = ({ status, code }: Answer) => (code === undefined ? status : `${status} ${code}`);

interface Plan {
  plan: string;
  from: string;
  subscription: {
    plan: string;
    priceCents: number;
    state: string;
    paidUntil: string | null;
    endsAt: string | null;
    payBefore: string | null;
  } | null;
  published: { count: number; limit: number | null };
}
const buy = (who: Person, plan = 'seller') => send(who, 'POST', '/subscriptions', { plan });
const cancel = (who: Person) => send(who, 'POST', '/subscriptions/cancel');
const refresh = (who: Person) => send(who, 'POST', '/seller/refresh');
const show = async (who: Person) =>
  (await send(who, 'GET', '/subscriptions')).response.json<Plan>();
const urlOf = ({ response }: Answer) => response.json<{ url: string }>().url;

async function addSeller(values?: Partial<typeof sellerAccounts.$inferInsert>) {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner, values) };
}
const rowsOf = (sellerId: string) =>
  api.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.sellerId, sellerId))
    .orderBy(asc(subscriptions.createdAt));
async function lastRow(sellerId: string) {
  const row = (await rowsOf(sellerId)).at(-1);
  if (row === undefined) throw new Error('No subscription');
  return row;
}
const setRow = (id: string, values: Partial<typeof subscriptions.$inferInsert>) =>
  api.db.update(subscriptions).set(values).where(eq(subscriptions.id, id));

/** The seller pays on the last page that was opened. */
async function pay(sellerId: string): Promise<string> {
  const { providerCheckoutId } = await lastRow(sellerId);
  const ref = await api.payments.payCheckout(providerCheckoutId ?? '');
  if (ref === undefined) throw new Error('The page is not open');
  return ref;
}
async function addSubscriber(plan = 'seller') {
  const seller = await addSeller();
  expect((await buy(seller.owner, plan)).status).toBe(201);
  const ref = await pay(seller.sellerId);
  expect((await refresh(seller.owner)).status).toBe(200);
  return { ...seller, ref };
}
/** What a request asked the provider for. */
/** Whoever is suspended has to read why. */
const statusOf = (status: string) =>
  status === 'suspended' ? { status, reason: 'scam', note: 'You have sold fakes' } : { status };
const spyOn = (request: FakeRequest) => vi.spyOn(api.payments.provider, request);

describe('the plan of a seller', () => {
  it('is bought, shown, cancelled, and over with the paid month', async () => {
    const { owner, sellerId } = await addSeller();
    expect(await show(owner)).toEqual({
      plan: 'free',
      from: 'free',
      subscription: null,
      published: { count: 0, limit: 50 },
    });
    const bought = await buy(owner, 'team');
    expect([bought.status, bought.response.headers['cache-control']]).toEqual([201, 'no-store']);
    const { expiresAt } = bought.response.json<{ expiresAt: string }>();
    const minutes = (new Date(expiresAt).getTime() - Date.now()) / 60_000;
    expect([minutes > 59, minutes <= 60]).toEqual([true, true]);
    expect((await show(owner)).subscription).toBeNull(); // nothing is paid yet

    const ref = await pay(sellerId);
    const refreshed = (await refresh(owner)).response.json<{ subscription: Plan }>().subscription;
    const { periodEndsAt } = await lastRow(sellerId);
    const paidUntil = periodEndsAt?.toISOString();
    expect(refreshed).toEqual({
      plan: 'team',
      from: 'subscription',
      subscription: {
        plan: 'team',
        priceCents: 10_000,
        currency: 'USD',
        state: 'active',
        paidUntil,
        endsAt: null,
        payBefore: null,
      },
      published: { count: 0, limit: null },
    });
    expect(await show(owner)).toEqual(refreshed);

    const cancelled = await cancel(owner);
    expect(cancelled.response.json()).toMatchObject({
      plan: 'team',
      subscription: { state: 'active', endsAt: paidUntil },
    });
    const history = await api.db.$count(auditLog);
    const again = await cancel(owner);
    expect([again.status, again.response.json()]).toEqual([200, cancelled.response.json()]);
    expect(await api.db.$count(auditLog)).toBe(history);

    api.payments.endPeriod(ref);
    await refresh(owner);
    expect(await show(owner)).toMatchObject({ plan: 'free', from: 'free', subscription: null });
    expect(outcome(await cancel(owner))).toBe(200); // it is over, as they wanted
    expect(outcome(await send(owner, 'POST', '/subscriptions/portal'))).toBe(200); // the invoices
    expect(outcome(await buy(owner))).toBe(201); // and again
  });

  it('that could not be renewed shows until when it can be paid', async () => {
    const { owner, sellerId, ref } = await addSubscriber();
    api.payments.endPeriod(ref, 'declined');
    await refresh(owner);
    const { pastDueSince } = await lastRow(sellerId);
    expect(await show(owner)).toMatchObject({
      plan: 'seller',
      subscription: {
        state: 'past_due',
        paidUntil: null,
        payBefore: new Date((pastDueSince?.getTime() ?? 0) + 14 * DAY).toISOString(),
      },
    });
    expect((await cancel(owner)).response.json()).toMatchObject({
      plan: 'free',
      subscription: null,
    });
  });

  it('can be cancelled and paid by someone who has lost level 1, but not bought', async () => {
    const { owner, sellerId } = await addSubscriber();
    owner.phone = null;
    const lost = { phone: null, phoneConfirmedAt: null, verificationLevel: 0 } as const;
    await api.db.update(users).set(lost).where(eq(users.id, owner.id));
    expect(outcome(await send(owner, 'GET', '/subscriptions'))).toBe(200);
    expect(outcome(await send(owner, 'POST', '/subscriptions/portal'))).toBe(200);
    expect(outcome(await refresh(owner))).toBe(200);
    expect(outcome(await cancel(owner))).toBe(200);
    expect((await lastRow(sellerId)).endsAt).not.toBeNull();
    expect(outcome(await buy(owner))).toBe('403 verification_required');
  });

  it('is needed for its page and to cancel it', async () => {
    const { owner } = await addSeller();
    expect(outcome(await send(owner, 'POST', '/subscriptions/portal'))).toBe('409 no_subscription');
    expect(outcome(await cancel(owner))).toBe('409 no_subscription');
    await buy(owner); // not paid
    expect(outcome(await send(owner, 'POST', '/subscriptions/portal'))).toBe('409 no_subscription');
    expect(outcome(await cancel(owner))).toBe('409 no_subscription');
  });

  it('is cancelled also when the webhook has not come yet', async () => {
    const { owner, sellerId } = await addSeller();
    await buy(owner);
    await pay(sellerId);
    expect((await cancel(owner)).response.json()).toMatchObject({ plan: 'seller' });
    expect((await lastRow(sellerId)).endsAt).not.toBeNull();
  });

  it.each(['free', 'corporate', 'gold', undefined])('cannot be bought as %s', async (plan) => {
    const { owner } = await addSeller();
    expect(outcome(await send(owner, 'POST', '/subscriptions', { plan }))).toBe(
      '400 invalid_request',
    );
  });

  it('is bought once', async () => {
    const { owner, sellerId } = await addSubscriber();
    for (const plan of ['seller', 'team']) {
      expect(outcome(await buy(owner, plan))).toBe('409 already_subscribed');
    }
    expect(await rowsOf(sellerId)).toHaveLength(1);
  });
});

describe('the page to buy a plan', () => {
  it('is the same one again while it is open', async () => {
    const { owner, sellerId } = await addSeller();
    const [first, second] = [await buy(owner), await buy(owner)];
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(second.response.json()).toEqual(first.response.json());
    expect(await rowsOf(sellerId)).toHaveLength(1);
  });

  it('is one for twenty requests at once', async () => {
    const { owner, sellerId } = await addSeller();
    const pages = spyOn('openCheckout');
    const customers = spyOn('createBillingCustomer');
    const answers = await Promise.all(Array.from({ length: 20 }, () => buy(owner)));
    const statuses = answers.map(({ status }) => status).toSorted((a, b) => b - a);
    expect(statuses).toEqual([201, ...Array.from({ length: 19 }, () => 200)]);
    expect(new Set(answers.map(urlOf)).size).toBe(1);
    expect(await rowsOf(sellerId)).toHaveLength(1);
    const isThis = eq(sellerAccounts.id, sellerId);
    const [seller] = await api.db.select().from(sellerAccounts).where(isThis);
    expect(customers.mock.calls.length).toBeGreaterThan(0);
    expect(new Set(pages.mock.calls.map(([page]) => JSON.stringify(page))).size).toBe(1);
    expect(pages.mock.calls[0]?.[0]).toMatchObject({ customerRef: seller?.billingCustomerId });
  });

  it('is left open for one plan only when two are chosen at once, 60 rounds', async () => {
    for (let round = 0; round < 60; round += 1) {
      const { owner, sellerId } = await addSeller();
      const answers = await Promise.all([
        buy(owner, 'seller'),
        buy(owner, 'team'),
        buy(owner, 'seller'),
        buy(owner, 'team'),
      ]);
      for (const answer of answers) expect([200, 201, 409]).toContain(answer.status);
      const codes = new Set(answers.map(({ code }) => code));
      expect([...codes].filter((code) => code !== undefined && code !== 'other_plan')).toEqual([]);
      const open: string[] = [];
      for (const answer of answers.filter(({ status }) => status < 300)) {
        const ref = urlOf(answer).split('/').at(-1) ?? '';
        if ((await api.payments.payCheckout(ref)) !== undefined) open.push(ref);
      }
      expect(open).toHaveLength(1);
      await refresh(owner);
      const states = (await rowsOf(sellerId)).map(({ state }) => state);
      expect(states.filter((state) => state !== 'ended')).toEqual(['active']);
      expect(api.reportError).not.toHaveBeenCalled();
    }
  });

  it('is for the first customer when two are made at once with different email addresses', async () => {
    const { owner, sellerId } = await addSeller();
    const arrives = Promise.withResolvers<void>();
    api.payments.disturbNext('createBillingCustomer', arrives.promise);
    const created = spyOn('createBillingCustomer');
    const slow = buy(owner);
    await expect.poll(() => created.mock.calls.length).toBe(1);
    const email = `${crypto.randomUUID()}@example.com`;
    await api.db.update(users).set({ email }).where(eq(users.id, owner.id));
    const fast = await buy(owner);
    arrives.resolve();
    expect([(await slow).status, fast.status]).toEqual([200, 201]);
    expect(urlOf(await slow)).toBe(urlOf(fast));
    await pay(sellerId);
    await refresh(owner);
    expect(await show(owner)).toMatchObject({ plan: 'seller', from: 'subscription' });
  });

  it('of another plan is closed', async () => {
    const { owner, sellerId } = await addSeller();
    await buy(owner, 'seller');
    const old = (await lastRow(sellerId)).providerCheckoutId ?? '';
    expect((await buy(owner, 'team')).status).toBe(201);
    expect(await api.payments.payCheckout(old)).toBeUndefined();
    const rows = await rowsOf(sellerId);
    expect(rows.map(({ plan, state }) => [plan, state])).toEqual([
      ['seller', 'ended'],
      ['team', 'checkout'],
    ]);
    const history = await api.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, rows[0]?.id ?? ''))
      .orderBy(asc(auditLog.createdAt));
    expect(history).toMatchObject([
      { actorId: owner.id, action: 'subscription.begun', after: { plan: 'seller', sellerId } },
      { actorId: owner.id, action: 'subscription.changed', after: { state: 'ended' } },
    ]);
  });

  it('that is almost over, or was over long ago, is not given again', async () => {
    const { owner, sellerId } = await addSeller();
    await buy(owner);
    await setRow((await lastRow(sellerId)).id, {
      checkoutExpiresAt: new Date(Date.now() + 240_000),
    });
    expect((await buy(owner)).status).toBe(201);
    const { id, providerCheckoutId } = await lastRow(sellerId);
    api.payments.expireCheckout(providerCheckoutId ?? '');
    await setRow(id, { checkoutExpiresAt: new Date(Date.now() - DAY) });
    expect((await buy(owner)).status).toBe(201);
    expect((await rowsOf(sellerId)).map(({ state }) => state)).toEqual([
      'ended',
      'ended',
      'checkout',
    ]);
  });

  it('that was closed at the provider is not given again', async () => {
    const { owner, sellerId } = await addSeller();
    const first = await buy(owner);
    api.payments.expireCheckout((await lastRow(sellerId)).providerCheckoutId ?? '');
    const second = await buy(owner);
    expect([second.status, urlOf(second) === urlOf(first)]).toEqual([201, false]);
  });

  it('with an old price is closed', async () => {
    const { owner, sellerId } = await addSeller();
    await buy(owner);
    const { id, providerCheckoutId } = await lastRow(sellerId);
    await setRow(id, { priceCents: 2_500 });
    expect((await buy(owner)).status).toBe(201);
    expect(await api.payments.payCheckout(providerCheckoutId ?? '')).toBeUndefined();
    expect((await lastRow(sellerId)).priceCents).toBe(3_000);
  });

  it.each(['seller', 'team'])(
    'that was just paid: buying %s again gives the plan',
    async (plan) => {
      const { owner, sellerId } = await addSeller();
      await buy(owner);
      await pay(sellerId); // and no webhook has come
      expect(outcome(await buy(owner, plan))).toBe('409 already_subscribed');
      expect(await show(owner)).toMatchObject({
        plan: 'seller',
        subscription: { state: 'active' },
      });
    },
  );

  it('that is paid while a second tap still waits for it, before anyone is back', async () => {
    const { owner, sellerId } = await addSeller();
    const arrives = Promise.withResolvers<void>();
    const pages = spyOn('openCheckout');
    api.payments.disturbNext('openCheckout', arrives.promise);
    const slow = buy(owner);
    await expect.poll(() => pages.mock.calls.length).toBe(1);
    expect((await buy(owner)).status).toBe(200);
    await pay(sellerId);
    // The webhook: what its job does.
    await refresh(owner);
    arrives.resolve();
    expect(outcome(await slow)).toBe('409 already_subscribed');
    expect(await show(owner)).toMatchObject({ plan: 'seller' });
    expect(await rowsOf(sellerId)).toHaveLength(1);
  });

  it.each(['createBillingCustomer', 'openCheckout'] as const)(
    'is found again when the answer to %s was lost',
    async (request) => {
      const { owner, sellerId } = await addSeller();
      const customers = Object.keys(api.payments.money().buyers).length;
      api.payments.disturbNext(request, 'answer_lost');
      expect(outcome(await buy(owner))).toBe('503 unavailable');
      api.reportError.mockClear();
      const second = await buy(owner);
      expect(second.status).toBe(request === 'openCheckout' ? 200 : 201);
      expect(await rowsOf(sellerId)).toHaveLength(1);
      expect(Object.keys(api.payments.money().buyers)).toHaveLength(customers + 1);
      const ref = await pay(sellerId);
      await refresh(owner);
      expect(await lastRow(sellerId)).toMatchObject({
        state: 'active',
        providerSubscriptionId: ref,
      });
    },
  );

  it('that never reached the provider is made anew when it is too old for it', async () => {
    const { owner, sellerId } = await addSeller();
    api.payments.disturbNext('openCheckout', 'not_sent');
    expect(outcome(await buy(owner))).toBe('503 unavailable');
    api.reportError.mockClear();
    const { id } = await lastRow(sellerId);
    await setRow(id, { checkoutExpiresAt: new Date(Date.now() + 25 * 60_000) });
    expect((await buy(owner)).status).toBe(201);
    expect((await lastRow(sellerId)).id).not.toBe(id);
  });
});

describe('a smaller plan', () => {
  const publish = (who: Person, itemIds: string[]) =>
    send(who, 'POST', '/items/bulk', { itemIds, visibility: 'live' });
  const countPublished = (sellerId: string) =>
    api.db.$count(items, and(eq(items.sellerId, sellerId), ne(items.visibility, 'private')));
  const addItems = (sellerId: string, count: number, cardId: string, values = {}) =>
    Promise.all(Array.from({ length: count }, () => api.addItem(sellerId, { cardId, ...values })));

  it('leaves 51 items where they are, and takes no new one', async () => {
    const { owner, sellerId, ref } = await addSubscriber();
    const cardId = await api.addCard();
    const itemIds = await addItems(sellerId, 52, cardId);
    expect((await publish(owner, itemIds.slice(0, 51))).status).toBe(200);
    await api.addItem(sellerId, { cardId, visibility: 'live', saleState: 'completed' }); // sold
    await api.payments.provider.cancelSubscription({ subscriptionRef: ref, when: 'now' });
    await refresh(owner);
    expect(await show(owner)).toMatchObject({ plan: 'free', published: { count: 51, limit: 50 } });

    const refused = await publish(owner, itemIds.slice(51));
    expect(refused.response.json()).toMatchObject({ refused: [{ reason: 'plan_limit' }] });
    const teaser = { itemIds: itemIds.slice(0, 1), visibility: 'teaser' };
    const moved = await send(owner, 'POST', '/items/bulk', teaser);
    expect(moved.response.json()).toMatchObject({ refused: [] }); // it only changes how it is shown
    expect(await countPublished(sellerId)).toBe(52);
  });

  it.each(['seller', 'free'])(
    '"%s" leaves the staff at work, and nobody new can join',
    async (to) => {
      const { owner, sellerId, ref } = await addSubscriber('team');
      const [staff, invited] = [await api.addPerson(), await api.addPerson()];
      await api.addStaff(sellerId, staff);
      const invite = await send(owner, 'POST', '/seller/invites', { email: invited.email });
      const { id } = invite.response.json<{ id: string }>();
      if (to === 'seller') api.payments.changeSubscription(ref, { plan: to });
      else await api.payments.provider.cancelSubscription({ subscriptionRef: ref, when: 'now' });
      await refresh(owner);
      expect((await show(owner)).plan).toBe(to);

      const itemId = await api.addItem(sellerId, { visibility: 'live' });
      const sale = { clientId: crypto.randomUUID(), priceCents: 500, showId: null };
      expect(outcome(await send(staff, 'GET', '/items'))).toBe(200);
      expect(outcome(await send(staff, 'POST', `/items/${itemId}/mark-sold`, sale))).toBe(201);
      expect(outcome(await send(invited, 'POST', `/invites/${id}/accept`))).toBe(
        '409 plan_required',
      );
      const next = { email: 'somebody@example.com' };
      expect(outcome(await send(owner, 'POST', '/seller/invites', next))).toBe('403 plan_required');
      expect(outcome(await send(owner, 'GET', '/seller/pnl/shows'))).toBe('403 plan_required');
    },
  );

  it('at the moment when 50 items are published counts for all of them or for none, 20 rounds', async () => {
    const cardId = await api.addCard();
    for (let round = 0; round < 20; round += 1) {
      const { owner, sellerId, ref } = await addSubscriber();
      await addItems(sellerId, 40, cardId, { visibility: 'live' });
      const itemIds = await addItems(sellerId, 50, cardId);
      await api.payments.provider.cancelSubscription({ subscriptionRef: ref, when: 'now' });
      const [published, refreshed] = await Promise.all([
        // Both can be first with these waits: seen on a machine with four cores.
        setTimeout(round % 5).then(() => publish(owner, itemIds)),
        refresh(owner),
      ]);
      expect([published.status, refreshed.status]).toEqual([200, 200]);
      const { done, refused } = published.response.json<{ done: string[]; refused: unknown[] }>();
      expect([
        [50, 0],
        [10, 40],
      ]).toContainEqual([done.length, refused.length]);
      expect(await countPublished(sellerId)).toBe(40 + done.length);
      expect((await show(owner)).plan).toBe('free');
    }
  });
});

describe('a plan from an admin', () => {
  const grant = (admin: Person, owner: Person, grantedPlan: string | null) =>
    send(admin, 'PATCH', `/admin/sellers/${owner.handle}`, { grantedPlan });
  const jobsFor = async (sellerId: string) =>
    (
      await api.database.query(
        `select data from pgboss.job where name = 'sellers.sync' and data ->> 'sellerId' = $1`,
        [sellerId],
      )
    ).map((job) => job['data']);

  it('counts at once, ends what is paid with the month, and can be taken back', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    const { owner, sellerId } = await addSubscriber();
    const granted = await grant(admin, owner, 'corporate');
    expect([granted.status, granted.response.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(granted.response.json()).toMatchObject({
      handle: owner.handle,
      plan: 'corporate',
      grantedPlan: 'corporate',
      subscription: { plan: 'seller', state: 'active', endsAt: null },
    });
    expect(await jobsFor(sellerId)).toEqual([{ sellerId, what: 'plan' }]);
    await refresh(owner); // does what the job does
    const { periodEndsAt } = await lastRow(sellerId);
    expect(await show(owner)).toMatchObject({
      plan: 'corporate',
      from: 'granted',
      subscription: { endsAt: periodEndsAt?.toISOString() },
    });
    expect(outcome(await buy(owner, 'team'))).toBe('409 plan_granted');

    const history = await api.db.$count(auditLog);
    expect(outcome(await grant(admin, owner, 'corporate'))).toBe(200); // again
    expect([await api.db.$count(auditLog), await jobsFor(sellerId)]).toEqual([
      history,
      [{ sellerId, what: 'plan' }],
    ]);
    const back = await grant(admin, owner, null);
    expect(back.response.json()).toMatchObject({ plan: 'seller', grantedPlan: null });
    const entries = await api.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, sellerId), eq(auditLog.actorId, admin.id)))
      .orderBy(asc(auditLog.createdAt));
    expect(entries.map(({ action, after }) => [action, after])).toEqual([
      ['seller.plan_granted', { grantedPlan: 'corporate' }],
      ['seller.plan_changed', { plan: 'corporate' }],
      ['seller.plan_granted', { grantedPlan: null }],
      ['seller.plan_changed', { plan: 'seller' }],
    ]);
  });

  it('closes the page from before, so nobody pays for what they have', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    const { owner, sellerId } = await addSeller();
    await buy(owner);
    await grant(admin, owner, 'team');
    expect(outcome(await buy(owner))).toBe('409 plan_granted');
    await sync(sellerId);
    const { state, providerCheckoutId } = await lastRow(sellerId);
    expect(state).toBe('ended');
    expect(await api.payments.payCheckout(providerCheckoutId ?? '')).toBeUndefined();
    await grant(admin, owner, null);
    expect(outcome(await buy(owner))).toBe(201);
  });

  it('ends with the month what was paid before the job came to it', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    const { owner, sellerId } = await addSeller();
    await buy(owner);
    await grant(admin, owner, 'team');
    await pay(sellerId);
    await sync(sellerId);
    const { periodEndsAt, endsAt } = await lastRow(sellerId);
    expect(endsAt).toEqual(periodEndsAt);
    expect(await show(owner)).toMatchObject({ plan: 'team', from: 'granted' });
  });

  it('is refused for the own account, for someone who sells nothing, and for no such plan', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    await api.addSeller(admin);
    expect(outcome(await grant(admin, admin, 'team'))).toBe('409 own_account');
    expect(outcome(await grant(admin, await api.addPerson(), 'team'))).toBe('404 not_found');
    const nobody = { ...admin, handle: 'nobody_at_all' };
    expect(outcome(await grant(admin, nobody, 'team'))).toBe('404 not_found');
    const { owner } = await addSeller();
    expect(outcome(await grant(admin, owner, 'free'))).toBe('400 invalid_request');
  });

  it('and a suspension at once wait for each other without a deadlock, 60 rounds', async () => {
    const admins = [
      await api.addPerson({}, { isAdmin: true }),
      await api.addPerson({}, { isAdmin: true }),
    ] as const;
    const { owner, sellerId } = await addSubscriber();
    const itemId = await api.addItem(sellerId);
    for (let round = 0; round < 60; round += 1) {
      const status = round % 2 === 0 ? 'suspended' : 'active';
      const visibility = round % 2 === 0 ? 'live' : 'private';
      const answers = await Promise.all([
        send(admins[0], 'PATCH', `/admin/users/${owner.handle}`, statusOf(status)),
        grant(admins[1], owner, round % 3 === 0 ? 'team' : null),
        refresh(owner),
        send(owner, 'POST', '/items/bulk', { itemIds: [itemId], visibility }),
      ]);
      const statuses = answers.map((answer) => answer.status);
      expect(statuses.slice(0, 2)).toEqual([200, 200]);
      for (const one of statuses.slice(2)) expect([200, 403]).toContain(one);
    }
  });
});

describe('a purchase of someone who is suspended', () => {
  const suspend = (admin: Person, owner: Person) =>
    send(admin, 'PATCH', `/admin/users/${owner.handle}`, statusOf('suspended'));

  it('is over with the next job, and its page cannot be paid', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    const { owner, sellerId } = await addSeller();
    await buy(owner);
    expect((await suspend(admin, owner)).status).toBe(200);
    await sync(sellerId);
    const { state, providerCheckoutId } = await lastRow(sellerId);
    expect(state).toBe('ended');
    expect(await api.payments.payCheckout(providerCheckoutId ?? '')).toBeUndefined();
  });

  it('does not begin when that happens while we wait for the provider', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    const { owner, sellerId } = await addSeller();
    const arrives = Promise.withResolvers<void>();
    api.payments.disturbNext('createBillingCustomer', arrives.promise);
    const asked = spyOn('createBillingCustomer');
    const slow = buy(owner);
    await expect.poll(() => asked.mock.calls.length).toBe(1);
    await suspend(admin, owner);
    await sync(sellerId);
    arrives.resolve();
    expect(outcome(await slow)).toBe('403 account_suspended');
    expect(await rowsOf(sellerId)).toEqual([]);
  });

  it('or who gets a plan at the same moment leaves no page open, 60 rounds', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    const opened = vi.spyOn(api.payments.provider, 'openCheckout');
    api.payments.chance.slowMs = 10;
    try {
      for (let round = 0; round < 60; round += 1) {
        const { owner, sellerId } = await addSeller();
        const decide = async () => {
          await setTimeout((round % 20) * 4);
          const path = round % 2 === 0 ? 'users' : 'sellers';
          const change = round % 2 === 0 ? statusOf('suspended') : { grantedPlan: 'team' };
          expect(
            (await send(admin, 'PATCH', `/admin/${path}/${owner.handle}`, change)).status,
          ).toBe(200);
          await sync(sellerId);
        };
        await Promise.all([buy(owner), buy(owner), decide()]);
        const states = (await rowsOf(sellerId)).map(({ state }) => state);
        expect([round, states.filter((state) => state !== 'ended')]).toEqual([round, []]);
      }
      const pages = opened.mock.settledResults.flatMap((result) =>
        result.type === 'fulfilled' ? [result.value.checkoutRef] : [],
      );
      expect(pages.length).toBeGreaterThan(20);
      const paid = await Promise.all(pages.map((page) => api.payments.payCheckout(page)));
      expect(paid.filter((ref) => ref !== undefined)).toEqual([]);
    } finally {
      api.payments.chance.slowMs = 0;
    }
  });
});

it('no link of the provider is in a log or in the database', async () => {
  const { owner } = await addSubscriber();
  await send(owner, 'POST', '/subscriptions/portal');
  await send(owner, 'POST', '/seller/onboarding');
  expect(logs).toContain('/v1/subscriptions/portal');
  expect(logs).not.toContain('example.com');
  const tables = await api.db.execute<{ name: string }>(
    sql`select format('%I.%I', table_schema, table_name) as name from information_schema.tables
        where table_schema in ('app', 'pgboss') and table_type = 'BASE TABLE'`,
  );
  expect(tables.rows.length).toBeGreaterThan(30);
  for (const { name } of tables.rows) {
    const found = await api.database.query(
      `select 1 from ${name} t where t::text ~ '(checkout|billing|connect)[.]example[.]com'`,
    );
    expect([name, found.length]).toEqual([name, 0]);
  }
});

it('never fails', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
