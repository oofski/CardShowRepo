import { sales, users } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { bidTools } from '../apps/api/test/bids-scene.ts';
import { type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { NUMBER } from '../apps/api/test/test-deals.ts';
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
  await worker.run('reports.find', {});
  await settle();
  await worker.run('reports.find', {});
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
  await api.db.update(users).set({ isAdmin: true }).where(isBidder);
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
  await api.db.update(sales).set({ dueAt: new Date() }).where(eq(sales.id, sale.id));
  await worker.run('sales.advance', {});
  await settle();
  const { disputes } = await send<{ disputes: { id: string }[] }>(admin, 'GET', '/admin/disputes');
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
  await worker.run('reports.find', {});
  expect(await listFor(admin)).toEqual([]);
  expect(api.reportError).not.toHaveBeenCalled();
});
