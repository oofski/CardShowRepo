import { randomUUID } from 'node:crypto';

import { sales, users } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { bidTools } from '../apps/api/test/bids-scene.ts';
import { type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { dealTools, NUMBER, type SaleBody } from '../apps/api/test/test-deals.ts';
import { findReports } from '../apps/worker/src/reports.ts';
import { type QuickWorker, startQuickWorker } from './quick-worker.ts';

// The work of an admin together with the jobs, through the real routes. Only Stripe, Supabase and the clock are
// stand-ins.

let api: TestApi;
let worker: QuickWorker;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  worker = await startQuickWorker(api);
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(async () => {
  await worker.stop();
  await api.close();
});

type Body = Record<string, unknown>;
async function send<T>(who: Person, method: 'GET' | 'POST', path: string, body?: Body, status = 0) {
  const response = await api.call(who, method, `/v1${path}`, body);
  const isGood = status === 0 ? response.statusCode < 300 : response.statusCode === status;
  if (!isGood) throw new Error(`${method} ${path}: ${response.body}`);
  return response.json<T>();
}
/** Until Stripe has nothing more to say, and the worker nothing more to do. */
async function settle(): Promise<void> {
  for (;;) {
    await worker.runAll();
    const events = api.payments.takeEvents();
    if (events.length === 0) return;
    for (const { body, signature } of events) {
      const headers = { 'content-type': 'application/json', 'stripe-signature': signature };
      await api.app.inject({ method: 'POST', url: '/v1/webhooks/stripe', headers, payload: body });
    }
  }
}

/** The time that a sale waits for is over. */
async function passTime(saleId: string): Promise<void> {
  await api.db.update(sales).set({ dueAt: new Date() }).where(eq(sales.id, saleId));
  await worker.run('sales.advance', {});
  await settle();
}

/** The hourly job, and never at the hour of its daily alarm, whenever this test runs. */
const findFakes = () =>
  findReports(
    { pool: worker.pool, reportError: api.reportError },
    new Date('2026-12-26T03:17:00Z'),
  );

interface Line {
  reportId: string;
  title: string | null;
  isYours: boolean;
}

it('an item that was sold from a bid is reported, found, taken down and decided like any other', async () => {
  const tools = bidTools(api);
  const [victim, shop] = [await tools.addShop(), await tools.addShop()];
  const cardId = await api.addCard({ player: 'Zebedee Quokka' });
  const certNumber = '84512277';
  await tools.addCopy(victim.sellerId, cardId, { certNumber });
  const itemId = await tools.addCopy(shop.sellerId, cardId, { certNumber });
  const bidder = await tools.addBidder('works', { displayName: 'Hidden Bidder' });
  const reporter = await api.addPerson();
  await send(reporter, 'POST', '/reports', { itemId, reason: 'fake' });

  const { id: bidId } = await tools.addBid(bidder, cardId);
  const { sale } = await send<{ sale: { id: string } }>(
    shop.owner,
    'POST',
    `/bids/${bidId}/accept`,
    { itemId },
  );
  // It is on hold, and everyone still sees it. Once it is paid it is gone, and the case stays.
  await findFakes();
  await settle();
  await findFakes();
  const listFor = async (who: Person) =>
    (await send<{ cases: Line[] }>(who, 'GET', '/admin/reports')).cases;
  const title = '2024 Topps Chrome #1 Zebedee Quokka (base) PSA 10';
  const [line, ...others] = await listFor(admin);
  expect(others).toEqual([]);
  expect(line).toMatchObject({ title, reasons: ['fake', 'same_cert'], people: 1, isYours: false });
  const reportId = line?.reportId ?? '';
  const found = await send<{ reports: { id: string }[] }>(
    admin,
    'GET',
    `/admin/reports/${reportId}`,
  );
  expect(found).toMatchObject({
    now: { title, saleState: 'sold', saleId: sale.id, priceCents: null },
    sameCert: [{ seller: { handle: victim.owner.handle } }],
    decisions: ['none', 'remove', 'warn', 'suspend'],
  });
  // Nobody who looks at the item needs to know who has bought it.
  for (const name of ['Hidden', bidder.person.handle, bidder.person.id]) {
    expect(JSON.stringify(found)).not.toContain(name);
  }
  // Whoever made the bid is a part of it, although their name is nowhere.
  const isBidder = eq(users.id, bidder.person.id);
  await api.asOwner.update(users).set({ isAdmin: true }).where(isBidder);
  expect(await listFor(bidder.person)).toMatchObject([{ reportId, isYours: true }]);
  const own = { error: { code: 'own_case' } };
  for (const path of [`/admin/reports/${reportId}`, `/admin/items/${itemId}`]) {
    expect(await send(bidder.person, 'GET', path, undefined, 409)).toMatchObject(own);
  }

  const reportIds = found.reports.map(({ id }) => id);
  const words = { decision: 'remove', reason: 'fake', note: 'The label is not real' };
  await send(admin, 'POST', `/admin/reports/${reportId}/decision`, { reportIds, ...words });
  expect(await listFor(admin)).toEqual([]);

  // The sale goes on, but the seller is not paid.
  const parcel = { carrier: 'ups', trackingNumber: NUMBER };
  await send(shop.owner, 'POST', `/sales/${sale.id}/shipment`, parcel);
  await send(bidder.person, 'POST', `/sales/${sale.id}/received`);
  const listWaiting = () => send<{ disputes: { id: string }[] }>(admin, 'GET', '/admin/disputes');
  await settle();
  expect(await listWaiting()).toMatchObject({ disputes: [] }); // the buyer can still report a problem
  await passTime(sale.id);
  const { disputes } = await listWaiting();
  expect(disputes).toMatchObject([{ saleId: sale.id, title, reason: 'check' }]);
  const url = `/admin/disputes/${disputes[0]?.id}`;
  expect(await send(admin, 'GET', url)).toMatchObject({
    sale: { itemId, itemRemovedAt: expect.any(String) as string },
  });
  expect(await send(bidder.person, 'GET', url, undefined, 409)).toMatchObject({
    error: { code: 'own_deal' },
  });
  await send(admin, 'POST', `${url}/decision`, { decision: 'refund', note: 'It is a fake' });
  await settle();
  const [over] = await api.db.select().from(sales).where(eq(sales.id, sale.id));
  expect([over?.state, over?.paymentState]).toEqual(['refunded', 'refunded']);
  await findFakes();
  expect(await listFor(admin)).toEqual([]);
  expect(api.reportError).not.toHaveBeenCalled();
});

/** The buyer has the card, says that it is a fake, and has heard from the seller. Then we take it down. */
async function takeDownInDispute(answer?: 'contest' | 'return') {
  const tools = bidTools(api);
  const { provider } = api.payments;
  const account = { email: 'seller@example.com', handle: 'seller' };
  const { accountRef } = await provider.createSellerAccount({ sellerId: randomUUID(), ...account });
  api.payments.changeSeller(accountRef, { enabled: true, need: null });
  const shop = await tools.addShop({ providerAccountId: accountRef, payoutsEnabled: true });
  await api.addAddress(shop.owner.id);
  const cardId = await api.addCard();
  const itemId = await tools.addCopy(shop.sellerId, cardId);
  const bidder = await tools.addBidder();
  const { owner } = shop;
  const { person: buyer } = bidder;

  const { id: bidId } = await tools.addBid(bidder, cardId);
  const { sale } = await send<{ sale: { id: string } }>(owner, 'POST', `/bids/${bidId}/accept`, {
    itemId,
  });
  await settle();
  const url = `/sales/${sale.id}`;
  const ship = (who: Person) =>
    send(who, 'POST', `${url}/shipment`, { carrier: 'ups', trackingNumber: NUMBER });
  await ship(owner);
  await send(buyer, 'POST', `${url}/received`);
  await dealTools(api).addPhotoOf({ saleId: sale.id }, buyer);
  const fake = { reason: 'fake', note: 'The label is wrong' };
  const { dispute } = await send<SaleBody>(buyer, 'POST', `${url}/dispute`, fake);
  const disputeId = dispute?.id ?? '';
  if (answer !== undefined) {
    await send(owner, 'POST', `/disputes/${disputeId}/answer`, { answer, note: 'It is real' });
  }
  const words = { reason: 'fake', note: 'The label is not real' };
  await send(admin, 'POST', `/admin/items/${itemId}/removal`, words);

  const [found] = await api.db.select().from(users).where(eq(users.id, buyer.id));
  /** Where the sale is, and what the two have paid and received. */
  const now = async () => {
    const { state, paymentState } = await send<SaleBody>(owner, 'GET', url);
    const { buyers, sellers } = api.payments.money();
    const [paid, received] = [buyers[found?.providerCustomerId ?? ''], sellers[accountRef]];
    return `${state}/${paymentState}, ${paid ?? 0} paid, ${received ?? 0} received`;
  };
  return { owner, buyer, saleId: sale.id, disputeId, url, ship, now };
}
const HELD = 'disputed/paid, 10000 paid, 0 received';

it.each([
  ['the seller has not answered', undefined, 'refund'],
  ['the seller says that it is real', 'contest', 'complete'],
  ['the buyer never sends it back', 'return', 'refund'],
] as const)(
  'only an admin pays the seller for a card that we have taken down: %s',
  async (_, answer, decision) => {
    const { buyer, saleId, disputeId, url, now } = await takeDownInDispute(answer);
    expect((await send<SaleBody>(buyer, 'GET', url)).actions).not.toContain('withdraw');
    const refused = await send(buyer, 'POST', `/disputes/${disputeId}/withdraw`, undefined, 409);
    expect(refused).toMatchObject({ error: { code: 'not_yours' } });
    for (let times = 0; times < 3; times += 1) {
      await passTime(saleId);
      expect(await now()).toBe(HELD);
    }
    const { disputes } = await send<{ disputes: object[] }>(admin, 'GET', '/admin/disputes');
    expect(disputes).toMatchObject([{ id: disputeId, saleId, reason: 'fake' }]);
    const words = { decision, note: 'We have looked at it' };
    await send(admin, 'POST', `/admin/disputes/${disputeId}/decision`, words);
    await settle();
    expect(await now()).toBe(
      decision === 'refund'
        ? 'refunded/refunded, 0 paid, 0 received'
        : 'completed/paid_out, 10000 paid, 9600 received',
    );
    expect(api.reportError).not.toHaveBeenCalled();
  },
);

it('the buyer gets the money when a card that we have taken down comes back', async () => {
  const { owner, buyer, url, ship, now } = await takeDownInDispute('return');
  await ship(buyer);
  expect(await now()).toBe(HELD);
  await send(owner, 'POST', `${url}/received`);
  await settle();
  expect(await now()).toBe('refunded/refunded, 0 paid, 0 received');
  // Nor does the clock need the seller for that.
  const silent = await takeDownInDispute('return');
  await silent.ship(silent.buyer);
  await passTime(silent.saleId);
  expect(await silent.now()).toBe('refunded/refunded, 0 paid, 0 received');
});
