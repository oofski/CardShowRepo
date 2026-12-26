import { disputeEvidence, sales, sellerAccounts, users } from '@app/db';
import { sendTestJob } from '@app/db/testing';
import { createLogger } from '@app/observability';
import type { FakeCard } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, inject, it, vi } from 'vitest';

// oxlint-disable-next-line no-restricted-imports -- the real worker has to charge and pay
import { startWorker } from '../../worker/src/worker.ts';
import type { OfferView } from '../src/deal-views.ts';
import { type BidBody, bidTools, SLAB } from './bids-scene.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';
import type { SaleBody } from './test-deals.ts';

// From a bid to the money of the seller, with the real API, the real worker and the real tables, and through
// the routes alone. Only Stripe, Supabase and the clock are stand-ins. See test/milestone-5.test.ts.

vi.setConfig({ testTimeout: 40_000 }); // the worker looks for a job every two seconds

let api: TestApi;
let worker: Awaited<ReturnType<typeof startWorker>>;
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

afterEach(() => bidTools(api).throwReported());

async function send<T>(who: Person, method: 'GET' | 'POST' | 'PUT', path: string, body?: object) {
  const response = await api.app.inject({
    method,
    url: `/v1${path}`,
    headers: { authorization: `Bearer ${await api.auth.tokenFor(who)}` },
    ...(body && { payload: body }),
  });
  if (response.statusCode >= 300) throw new Error(`${method} ${path}: ${response.body}`);
  return response.json<T>();
}
const get = <T>(who: Person, path: string) => send<T>(who, 'GET', path);
const post = <T = unknown>(who: Person, path: string, body?: object) =>
  send<T>(who, 'POST', path, body);

/** Until Stripe has nothing more to say, and the worker nothing more to do. */
async function settle(): Promise<void> {
  const openJobs = () =>
    api.database.query(
      `select name from pgboss.job where state in ('created', 'retry', 'active', 'failed')
         and name like any (array['payments.step', 'provider.event', 'sellers.sync', 'sales.advance',
           'evidence.process', 'users.level'])`,
    );
  for (;;) {
    await expect.poll(openJobs, { timeout: 15_000, interval: 20 }).toEqual([]);
    const events = api.payments.takeEvents();
    if (events.length === 0) return;
    for (const { body, signature } of events) {
      const response = await api.app.inject({
        method: 'POST',
        url: '/v1/webhooks/stripe',
        headers: { 'content-type': 'application/json', 'stripe-signature': signature },
        payload: body,
      });
      expect(response.statusCode).toBe(200);
    }
  }
}
/** The time that a sale waits for is over. */
async function passTime(saleId: string): Promise<void> {
  await api.db.update(sales).set({ dueAt: new Date() }).where(eq(sales.id, saleId));
  await sendTestJob(api.database, 'sales.advance', {});
  await settle();
}

const HOME = {
  name: 'Someone',
  line1: '1 Main St',
  city: 'Dallas',
  region: 'TX',
  postalCode: '75201',
};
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
  return { owner, accountRef };
}
async function addBidder(card?: FakeCard) {
  const bidder = await api.addPerson();
  await send(bidder, 'PUT', '/me/address', HOME);
  await post(bidder, '/me/payment-methods');
  const [user] = await api.db.select().from(users).where(eq(users.id, bidder.id));
  const customerRef = user?.providerCustomerId ?? '';
  api.payments.addCard(customerRef, card); // on the form of Stripe
  const { paymentMethods } = await get<{ paymentMethods: { id: string }[] }>(
    bidder,
    '/me/payment-methods',
  );
  return { bidder, customerRef, paymentMethodId: paymentMethods[0]?.id };
}

let copies = 0;
/** A bid that the seller has accepted, after the charge. */
async function sellToBid(amountCents: number, card?: FakeCard) {
  const [seller, buyer] = [await addSeller(), await addBidder(card)];
  await settle();
  const { owner } = seller;
  const { bidder } = buyer;
  const addItem = async () => {
    copies += 1;
    const item = await post<{ id: string; card: { id: string } }>(owner, '/items', {
      card: {
        sport: 'baseball',
        brand: 'Topps',
        year: '2011',
        setName: 'Update',
        cardNumber: 'US175',
        player: 'Mike Trout',
      },
      slab: { ...SLAB, certNumber: String(30_000_000 + copies) },
      ships: true,
    });
    await api.addPhoto(item.id); // the way of a photo has its own tests
    await post(owner, '/items/bulk', { itemIds: [item.id], visibility: 'live' });
    return item;
  };
  const item = await addItem();
  const terms = { cardId: item.card.id, slab: SLAB, amountCents, isAnonymous: true };
  const bid = await post<BidBody>(bidder, '/bids', {
    ...terms,
    paymentMethodId: buyer.paymentMethodId,
  });
  const offer = await post<OfferView>(owner, `/bids/${bid.id}/accept`, { itemId: item.id });
  const saleId = offer.sale?.id ?? '';
  await settle();
  const look = (who = bidder) => get<SaleBody>(who, `/sales/${saleId}`);
  const stateOf = async () => {
    const { state, paymentState } = await look(owner);
    const { saleState } = await get<{ saleState: string }>(owner, `/items/${item.id}`);
    return `${state}/${paymentState}, item ${saleState}`;
  };
  const money = () => {
    const { buyers, sellers } = api.payments.money();
    return [buyers[buyer.customerRef] ?? 0, sellers[seller.accountRef] ?? 0];
  };
  const ship = (who: Person) =>
    post(who, `/sales/${saleId}/shipment`, {
      carrier: 'ups',
      trackingNumber: '1Z5R89390357567127',
    });
  return { ...seller, ...buyer, item, bid, offer, saleId, look, stateOf, money, ship, addItem };
}

it.each([
  [4_000, 160],
  [500_000, 20_000],
])('a bid of %i cents: charged, sent, received, paid out and rated', async (price, fee) => {
  const { owner, bidder, bid, offer, saleId, look, stateOf, money, ship } = await sellToBid(price);
  expect([await stateOf(), money()]).toEqual(['sold/paid, item sold', [price, 0]]);
  // Only now the seller learns where the bidder lives.
  expect((await look(owner)).shipTo).toMatchObject({ line1: HOME.line1 });
  await ship(owner);
  expect(await stateOf()).toBe('shipped/paid, item shipped');
  await post(bidder, `/sales/${saleId}/received`);
  await settle();
  expect([await stateOf(), money()]).toEqual(['delivered/paid, item delivered', [price, 0]]);
  await passTime(saleId);
  expect([await stateOf(), money()]).toEqual([
    'completed/paid_out, item completed',
    [price, price - fee],
  ]);
  await post(bidder, `/sales/${saleId}/rating`, { stars: 5, comment: 'Great' });
  await post(owner, `/sales/${saleId}/rating`, { stars: 5 });
  expect((await look()).ratings).toMatchObject({ yours: { stars: 5 }, theirs: { stars: 5 } });
  const { bids: mine } = await get<{ bids: BidBody[] }>(bidder, '/bids?tab=closed');
  expect(mine).toMatchObject([{ id: bid.id, status: 'accepted', offerId: offer.id }]);
});

it('a payment that fails: the item is free again after a day, and the bid is not', async () => {
  const { owner, bidder, bid, item, saleId, stateOf, money, look, addItem, paymentMethodId } =
    await sellToBid(4_000, 'declined');
  expect([await stateOf(), money()]).toEqual(['reserved/failed, item reserved', [0, 0]]);
  const next = { cardId: item.card.id, slab: SLAB, amountCents: 100, isAnonymous: true };
  const again = () => post<BidBody>(bidder, '/bids', { ...next, paymentMethodId });
  await expect(again()).rejects.toThrow('pay_first');
  await passTime(saleId);
  expect([await stateOf(), money()]).toEqual(['cancelled/cancelled, item available', [0, 0]]);
  expect((await look()).endedBecause).toBe('payment_failed');
  const other = await addItem();
  const accept = post(owner, `/bids/${bid.id}/accept`, { itemId: other.id });
  await expect(accept).rejects.toThrow('bid_closed');
  // They can bid once more, and give that one up themselves. That was the second time.
  const second = await again();
  const offer = await post<OfferView>(owner, `/bids/${second.id}/accept`, { itemId: other.id });
  await post(bidder, `/sales/${offer.sale?.id ?? ''}/cancel`);
  await expect(again()).rejects.toThrow('bids_paused');
  await settle();
  expect(money()).toEqual([0, 0]);
});

it('a refund: the seller cancels, the bidder has everything back, and the card is for sale again', async () => {
  const { owner, saleId, stateOf, money } = await sellToBid(500_000);
  await post(owner, `/sales/${saleId}/cancel`);
  await settle();
  expect([await stateOf(), money()]).toEqual(['refunded/refunded, item available', [0, 0]]);
});

it('a dispute: the card is a fake, goes back, and the money too', async () => {
  const { owner, bidder, saleId, look, stateOf, money, ship } = await sellToBid(4_000);
  await ship(owner);
  await post(bidder, `/sales/${saleId}/received`);
  const { photo } = await post<{ photo: { id: string } }>(bidder, `/sales/${saleId}/evidence`, {
    contentType: 'image/jpeg',
    bytes: 1_000,
  });
  const isPhoto = eq(disputeEvidence.id, photo.id);
  await api.db.update(disputeEvidence).set({ status: 'ready' }).where(isPhoto); // see milestone-5
  await post(bidder, `/sales/${saleId}/dispute`, { reason: 'fake', note: 'The label is wrong' });
  await settle();
  await send(owner, 'PUT', '/me/address', HOME);
  const { dispute } = await look(owner);
  await post(owner, `/disputes/${dispute?.id ?? ''}/answer`, { answer: 'return' });
  await ship(bidder);
  expect([await stateOf(), money()]).toEqual(['disputed/paid, item disputed', [4_000, 0]]);
  await post(owner, `/sales/${saleId}/received`);
  await settle();
  expect([await stateOf(), money()]).toEqual(['refunded/refunded, item refunded', [0, 0]]);
});
