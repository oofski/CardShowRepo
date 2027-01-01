import { randomUUID } from 'node:crypto';

import { items, sales, sellerAccounts, users } from '@app/db';
import { sendTestJob } from '@app/db/testing';
import { createLogger } from '@app/observability';
import type { FakeCard, SignedEvent } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { startWorker } from '../apps/worker/src/worker.ts';
import { type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import type { SaleBody } from '../apps/api/test/test-deals.ts';

// What milestone M5 has to show: a whole purchase, a refund and a dispute, with the real API, the real worker and
// the real tables. Everything goes through the routes. Only Stripe, Supabase and the clock are stand-ins.

let api: TestApi;
let worker: Awaited<ReturnType<typeof startWorker>>;
/** Everything that Stripe has ever sent. */
const history: SignedEvent[] = [];
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  worker = await startWorker({
    database: api.database.config,
    logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: false }),
    reportError: api.reportError,
    graders: [],
    notifiers: [],
    storage: api.photoStorage,
    payments: api.payments.provider,
  });
});
afterAll(async () => {
  await worker.stop(5_000);
  await api.close();
});

async function send<T>(who: Person, method: 'GET' | 'POST', path: string, body?: object) {
  const response = await api.call(who, method, `/v1${path}`, body && { ...body });
  if (response.statusCode >= 300) throw new Error(`${method} ${path}: ${response.body}`);
  return response.json<T>();
}
const get = <T>(who: Person, path: string) => send<T>(who, 'GET', path);
const post = <T = unknown>(who: Person, path: string, body?: object) =>
  send<T>(who, 'POST', path, body);

/** What Stripe sends to our address. */
async function deliver({ body, signature }: SignedEvent): Promise<void> {
  const response = await api.app.inject({
    method: 'POST',
    url: '/v1/webhooks/stripe',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    payload: body,
  });
  expect(response.statusCode).toBe(200);
}

const openJobs = () =>
  api.database.query(
    `select name, state from pgboss.job where state in ('created', 'retry', 'active', 'failed')
       and name not in ('certs.check', 'deals.expire', 'photos.clean', 'photos.cut', 'system.heartbeat')`,
  );
/** Until Stripe has nothing more to say, and the worker nothing more to do. */
async function settle(): Promise<void> {
  for (;;) {
    await expect.poll(openJobs, { timeout: 15_000, interval: 20 }).toEqual([]);
    const events = api.payments.takeEvents();
    if (events.length === 0) return;
    history.push(...events);
    for (const event of events) await deliver(event);
  }
}

/** The time that a sale waits for is over. */
async function passTime(saleId: string): Promise<void> {
  await api.db.update(sales).set({ dueAt: new Date() }).where(eq(sales.id, saleId));
  await sendTestJob(api.database, 'sales.advance', {});
  await settle();
}

const PRICE = 50_000;
/** 4% of the price, as the seller has the free plan. */
const FEE = 2_000;

async function addSeller() {
  const owner = await api.addPerson();
  await post(owner, '/seller');
  await post(owner, '/seller/onboarding');
  const [seller] = await api.db
    .select()
    .from(sellerAccounts)
    .where(eq(sellerAccounts.ownerUserId, owner.id));
  const accountRef = seller?.providerAccountId ?? '';
  api.payments.changeSeller(accountRef, { enabled: true, need: null }); // on the pages of Stripe
  await settle();
  return { owner, accountRef };
}

async function addBuyer(card?: FakeCard) {
  const buyer = await api.addPerson();
  const address = { name: 'A Buyer', line1: '1 Main St', city: 'Dallas', region: 'TX' };
  const put = await api.app.inject({
    method: 'PUT',
    url: '/v1/me/address',
    headers: { authorization: `Bearer ${await api.auth.tokenFor(buyer)}` },
    payload: { ...address, postalCode: '75201' },
  });
  expect(put.statusCode).toBe(200);
  await post(buyer, '/me/payment-methods');
  const [user] = await api.db.select().from(users).where(eq(users.id, buyer.id));
  const customerRef = user?.providerCustomerId ?? '';
  api.payments.addCard(customerRef, card); // on the form of Stripe
  await settle();
  return { buyer, customerRef };
}

/** An offer for a card, accepted and paid. */
async function buy(card?: FakeCard) {
  const [{ owner, accountRef }, { buyer, customerRef }] = [await addSeller(), await addBuyer(card)];
  const item = await post<{ id: string }>(owner, '/items', {
    card: {
      sport: 'baseball',
      brand: 'Topps',
      year: '2011',
      setName: 'Update',
      cardNumber: 'US175',
      player: 'Mike Trout',
    },
    priceCents: 60_000,
    ships: true,
  });
  await api.addPhoto(item.id); // the way of a photo has its own tests
  await post(owner, '/items/bulk', { itemIds: [item.id], visibility: 'live' });
  const [method] = await get<{ id: string }[] | { paymentMethods: { id: string }[] }>(
    buyer,
    '/me/payment-methods',
  ).then((body) => (Array.isArray(body) ? body : body.paymentMethods));
  const offer = await post<{ id: string }>(buyer, `/items/${item.id}/offers`, {
    channel: 'online',
    amountCents: PRICE,
    paymentMethodId: method?.id,
  });
  const { sale } = await post<{ sale: { id: string } }>(owner, `/offers/${offer.id}/accept`);
  await settle();
  const look = (who = buyer) => get<SaleBody>(who, `/sales/${sale.id}`);
  /** What the buyer has paid, the seller has received, and what is left with us. */
  const money = () => {
    const { buyers, sellers } = api.payments.money();
    return { buyer: buyers[customerRef] ?? 0, seller: sellers[accountRef] ?? 0 };
  };
  const stateOf = async () => {
    const { state, paymentState } = await look(owner); // a buyer never learns about payouts
    const [row] = await api.db.select().from(items).where(eq(items.id, item.id));
    return `${state}/${paymentState}, item ${row?.saleState ?? '?'}`;
  };
  const ship = (who: Person, trackingNumber = '1Z5R89390357567127') =>
    post(who, `/sales/${sale.id}/shipment`, { carrier: 'ups', trackingNumber });
  return { owner, buyer, saleId: sale.id, itemId: item.id, look, money, stateOf, ship };
}

it('a whole purchase: paid, sent, received, and the seller has the money after 48 hours', async () => {
  const { owner, buyer, saleId, look, money, stateOf, ship } = await buy();
  expect([await stateOf(), money()]).toEqual([
    'sold/paid, item sold',
    { buyer: PRICE, seller: 0 }, // we hold it
  ]);
  await ship(owner);
  expect(await stateOf()).toBe('shipped/paid, item shipped');
  await post(buyer, `/sales/${saleId}/received`);
  await settle();
  expect([await stateOf(), money()]).toEqual([
    'delivered/paid, item delivered',
    { buyer: PRICE, seller: 0 },
  ]);
  const hours = (Date.parse((await look()).dueAt ?? '') - Date.now()) / 3_600_000;
  expect(hours).toBeCloseTo(48, 1);

  await passTime(saleId);
  expect([await stateOf(), money()]).toEqual([
    'completed/paid_out, item completed',
    { buyer: PRICE, seller: PRICE - FEE },
  ]);
  await post(buyer, `/sales/${saleId}/rating`, { stars: 5, comment: 'Great' });
  await post(owner, `/sales/${saleId}/rating`, { stars: 5 });
});

it('a refund: the seller cancels, the buyer has everything back, and the card is for sale again', async () => {
  const { owner, saleId, money, stateOf } = await buy();
  await post(owner, `/sales/${saleId}/cancel`);
  await settle();
  expect([await stateOf(), money()]).toEqual([
    'refunded/refunded, item available',
    { buyer: 0, seller: 0 },
  ]);
});

/** The buyer has the card, and says that it is a fake. */
async function disputeFake() {
  const purchase = await buy();
  const { owner, buyer, saleId, ship } = purchase;
  await ship(owner);
  await post(buyer, `/sales/${saleId}/received`);
  const picture = await sharp({
    create: { width: 600, height: 800, channels: 3, background: '#204060' },
  })
    .jpeg()
    .toBuffer();
  const file = new Uint8Array(picture);
  const { photo, upload } = await post<{
    photo: { id: string };
    upload: { method: string; url: string; headers: Record<string, string> };
  }>(buyer, `/sales/${saleId}/evidence`, { contentType: 'image/jpeg', bytes: file.byteLength });
  const { method, headers } = upload;
  expect((await fetch(upload.url, { method, headers, body: file })).status).toBe(200);
  await post(buyer, `/sales/${saleId}/evidence/${photo.id}/uploaded`);
  await post(buyer, `/sales/${saleId}/dispute`, { reason: 'fake', note: 'The label is wrong' });
  await settle();
  const { dispute, photos } = await purchase.look(owner);
  expect(photos).toMatchObject([{ from: 'buyer', status: 'ready' }]);
  return { ...purchase, disputeId: dispute?.id ?? '' };
}

it('a dispute that ends with a return: the card goes back, and the money too', async () => {
  const { owner, buyer, saleId, disputeId, money, stateOf, ship } = await disputeFake();
  const address = { name: 'The Shop', line1: '2 Elm St', city: 'Reno', region: 'NV' };
  const put = await api.app.inject({
    method: 'PUT',
    url: '/v1/me/address',
    headers: { authorization: `Bearer ${await api.auth.tokenFor(owner)}` },
    payload: { ...address, postalCode: '89501' },
  });
  expect(put.statusCode).toBe(200);
  await post(owner, `/disputes/${disputeId}/answer`, { answer: 'return' });
  await ship(buyer, '1Z5R89390357567127');
  expect([await stateOf(), money()]).toEqual([
    'disputed/paid, item disputed',
    { buyer: PRICE, seller: 0 },
  ]);
  await post(owner, `/sales/${saleId}/received`);
  await settle();
  expect([await stateOf(), money()]).toEqual([
    'refunded/refunded, item refunded',
    { buyer: 0, seller: 0 },
  ]);
});

it.for([
  ['complete', 'completed/paid_out, item completed', { buyer: PRICE, seller: PRICE - FEE }],
  ['refund', 'refunded/refunded, item refunded', { buyer: 0, seller: 0 }],
] as const)('a dispute that an admin decides: %s', async ([decision, end, moneyAtTheEnd]) => {
  const { owner, saleId, disputeId, money, stateOf } = await disputeFake();
  const admin = await api.addPerson({}, { isAdmin: true });
  await post(owner, `/disputes/${disputeId}/answer`, { answer: 'contest', note: 'It is real' });
  await passTime(saleId); // the clock never ends it
  expect(money()).toEqual({ buyer: PRICE, seller: 0 });
  await post(admin, `/admin/disputes/${disputeId}/decision`, { decision, note: 'Looked at it' });
  await settle();
  expect([await stateOf(), money()]).toEqual([end, moneyAtTheEnd]);
});

it('a bank that takes the money back: the seller gets nothing, and the sale ends', async () => {
  const { owner, saleId, money, stateOf, ship, buyer } = await buy();
  await ship(owner);
  await post(buyer, `/sales/${saleId}/received`);
  const payment = api.payments.payments().find((one) => one.saleId === saleId);
  const caseRef = api.payments.openChargeback(payment?.ref ?? '');
  await settle();
  await passTime(saleId);
  expect(money().seller).toBe(0);
  api.payments.changeChargeback(caseRef, { status: 'lost' });
  await settle();
  expect([await stateOf(), money()]).toEqual([
    'refunded/refunded, item refunded',
    { buyer: 0, seller: 0 },
  ]);
});

it('a plan: bought, and it takes the 4% away', async () => {
  const { owner } = await addSeller();
  await post(owner, '/subscriptions', { plan: 'seller' });
  const [row] = await api.database.query(
    'select provider_checkout_id as id from app.subscriptions',
  );
  await api.payments.payCheckout(String(row?.['id']));
  await settle();
  expect(await get(owner, '/subscriptions')).toMatchObject({ plan: 'seller' });
});

/** When news went to a phone. The job for it runs every minute, whatever else happens. */
const OF_THE_CLOCK = ['send_at', 'sent_at', 'updated_at'];

/** Every row of every table, except the list of events itself. */
async function allTables({ except = [] as string[] } = {}): Promise<Record<string, unknown[]>> {
  const names = await api.database.query(
    `select table_name as name from information_schema.tables where table_schema = 'app'
       and table_type = 'BASE TABLE' and table_name <> 'webhook_events' order by 1`,
  );
  const rows: Record<string, unknown[]> = {};
  for (const { name } of names) {
    rows[String(name)] = await api.database.query(
      `select to_jsonb(t) - $1::text[] as row from app."${String(name)}" t order by to_jsonb(t) ->> 'id'`,
      [name === 'notifications' ? [...except, ...OF_THE_CLOCK] : except],
    );
  }
  return rows;
}

const countEvents = async () =>
  (await api.database.query('select id from app.webhook_events')).length;

it('events that come again, in reverse and at once, change nothing at all', async () => {
  await settle();
  expect(history.length).toBeGreaterThan(30);
  const [before, money, events] = [await allTables(), api.payments.money(), await countEvents()];
  expect(before['sales']).toHaveLength(6);

  for (const event of history.toReversed()) await deliver(event);
  for (const event of history) await Promise.all([deliver(event), deliver(event)]);
  await settle();
  expect(await countEvents()).toBe(events); // Stripe names each event, so we know it again
  expect([await allTables(), api.payments.money()]).toEqual([before, money]);
});

it('the same news under new names, the latest first, only makes us look again', async () => {
  // When we have last looked at a seller. Nothing else may differ.
  const except = ['provider_checked_at', 'provider_version', 'updated_at'];
  const [before, money, events] = [
    await allTables({ except }),
    api.payments.money(),
    await countEvents(),
  ];
  for (const { body } of history.toReversed()) {
    const event = JSON.parse(body.toString()) as Record<string, unknown>;
    await deliver(api.payments.signEvent(JSON.stringify({ ...event, id: `evt_${randomUUID()}` })));
  }
  await settle();
  const processed = await api.database.query(
    'select id from app.webhook_events where processed_at is not null',
  );
  expect(processed).toHaveLength(events * 2); // some news is about nothing of ours, and is not kept
  expect([await allTables({ except }), api.payments.money()]).toEqual([before, money]);
  expect(api.reportError).not.toHaveBeenCalled();
});
