import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { items, listings, reservations, sealedProducts, users } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';

import { waitForRoomInTheHour } from './bids-scene.ts';
import { startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());
beforeEach(waitForRoomInTheHour, 30_000);

interface Group {
  slab: { grader: string; grade: string } | null;
  asks: { count: number; lowestCents: number | null };
  bids: { count: number; highest: { amountCents: number; bidder: { handle: string } | null }[] };
  sales: { count: number; lastCents: number | null };
}
interface Market {
  card: { id: string } | null;
  sealedProduct: { id: string } | null;
  bidsShownAt: string;
  grades: Group[];
}
async function read<T>(path: string): Promise<T> {
  const response = await api.call(undefined, 'GET', `/v1${path}`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<T>();
}
const marketOf = (cardId: string) => read<Market>(`/cards/${cardId}/market`);

const addSeller = async () => {
  const owner = await api.addPerson({}, { verificationLevel: 2 });
  return { owner, sellerId: await api.addSeller(owner) };
};
type Copy = Partial<typeof items.$inferInsert>;
const slab = (grader: 'PSA' | 'BGS' | 'CGC', grade: string) => ({
  grader,
  grade,
  certNumber: '84512277',
});

async function addBox(values: Partial<typeof sealedProducts.$inferInsert> = {}): Promise<string> {
  const id = randomUUID();
  await api.db.insert(sealedProducts).values({
    id,
    sport: 'baseball',
    brand: 'Topps',
    year: '2024',
    name: 'Chrome',
    boxType: 'blaster',
    searchWords: [],
    source: 'test list',
    ...values,
  });
  return id;
}

/** The number of asks is what the search finds, so that the link from one to the other keeps its promise. */
async function compareWithSearch(product: string, grades: Group[]): Promise<void> {
  const total = async (query: string) =>
    (await read<{ total: { count: number } }>(`/listings?${product}${query}`)).total.count;
  for (const { slab: one, asks } of grades) {
    const copy = one === null ? { raw: 'true' } : { ...one };
    const query = product.startsWith('cardId') ? `&${new URLSearchParams(copy).toString()}` : '';
    expect([one, asks.count]).toEqual([one, await total(query)]);
  }
  expect(await total('')).toBe(grades.reduce((sum, { asks }) => sum + asks.count, 0));
}

it('has a group for each grade with an ask, a bid or a sale, the best first', async () => {
  const cardId = await api.addCard();
  const { sellerId } = await addSeller();
  const add = (copy: Copy, priceCents: number | null = 1_000) =>
    api.addItem(sellerId, { ...copy, cardId, priceCents, visibility: 'live' });
  await add({});
  await add(slab('PSA', '9 OC'));
  await add(slab('PSA', '9'), 7_000);
  await add(slab('PSA', '9'), 6_000);
  await add(slab('BGS', '10 Black Label'));
  await add(slab('CGC', '10'), null);
  await api.addBid({ cardId, grade: '8.5', amountCents: 400 });
  await api.addBid({ cardId, grade: '9', amountCents: 5_000 });
  await api.addPublicSale(await add(slab('PSA', '10')), { priceCents: 90_000 });
  await api.addPublicSale(await add(slab('PSA', '9')), { priceCents: 6_500 });
  // Nothing of these is public.
  await api.addItem(sellerId, { ...slab('PSA', '7'), cardId, priceCents: 100 });
  await api.addBid({ cardId, grade: '6', createdAt: new Date() });
  await api.addOnlineSale(await add(slab('PSA', '5')), { state: 'delivered' });

  const market = await marketOf(cardId);
  const { shownEveryMinutes } = businessConfig.bids;
  const shownAt = Date.parse(market.bidsShownAt);
  expect(shownAt % (shownEveryMinutes * 60_000)).toBe(0);
  expect(Date.now() - shownAt).toBeLessThan((shownEveryMinutes + 1) * 60_000);
  expect(market).toMatchObject({ card: { id: cardId }, sealedProduct: null, currency: 'USD' });
  expect(
    market.grades.map((group) => [
      group.slab === null ? null : `${group.slab.grader} ${group.slab.grade}`,
      group.asks.count,
      group.asks.lowestCents,
      group.bids.highest[0]?.amountCents,
      group.sales.lastCents,
    ]),
  ).toEqual([
    ['PSA 10', 0, null, undefined, 90_000],
    ['PSA 9', 2, 6_000, 5_000, 6_500],
    ['PSA 8.5', 0, null, 400, null],
    ['PSA 9 OC', 1, 1_000, undefined, null],
    ['BGS 10 Black Label', 1, 1_000, undefined, null],
    ['CGC 10', 1, null, undefined, null],
    [null, 1, 1_000, undefined, null],
  ]);
  await compareWithSearch(`cardId=${cardId}`, market.grades);
});

it('says the lowest price that someone can pay now, and nothing of a teaser but that it is there', async () => {
  const cardId = await api.addCard();
  const { sellerId } = await addSeller();
  const add = (copy: Copy) => api.addItem(sellerId, { ...copy, cardId });
  const asks = async () => {
    const { grades } = await marketOf(cardId);
    await compareWithSearch(`cardId=${cardId}`, grades);
    return grades.map((group) => group.asks);
  };
  await add({ visibility: 'live', priceCents: 5_000 });
  await add({ visibility: 'live', priceCents: null });
  expect(await asks()).toEqual([{ count: 2, lowestCents: 5_000 }]);

  const teaserId = await add({ visibility: 'teaser', priceCents: 100 });
  const withTeaser = await api.call(undefined, 'GET', `/v1/cards/${cardId}/market`);
  expect(await asks()).toEqual([{ count: 3, lowestCents: 5_000 }]);
  for (const priceCents of [null, 0, 408_598_765]) {
    await api.db.update(items).set({ priceCents }).where(eq(items.id, teaserId));
    const again = await api.call(undefined, 'GET', `/v1/cards/${cardId}/market`);
    expect(again.body).toBe(withTeaser.body);
  }

  const heldId = await add({ visibility: 'next_show', priceCents: 3_000 });
  expect(await asks()).toEqual([{ count: 4, lowestCents: 3_000 }]);
  const holdId = await api.holdItem(heldId);
  expect(await asks()).toEqual([{ count: 4, lowestCents: 5_000 }]);
  // Over by the clock, although nobody has written it down yet.
  await api.db
    .update(reservations)
    .set({ expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(reservations.id, holdId));
  expect(await asks()).toEqual([{ count: 4, lowestCents: 3_000 }]);

  const other = await addSeller();
  await api.addItem(other.sellerId, { cardId, visibility: 'live', priceCents: 1 });
  expect(await asks()).toEqual([{ count: 5, lowestCents: 1 }]);
  await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, other.owner.id));
  expect(await asks()).toEqual([{ count: 4, lowestCents: 3_000 }]);
});

it('is an empty list for a card that nobody sells or wants', async () => {
  const cardId = await api.addCard();
  expect((await marketOf(cardId)).grades).toEqual([]);
});

it('has one group for a sealed box', async () => {
  const boxId = await addBox({ upc: '00887521124350' });
  const page = () => read<Market>(`/boxes/${boxId}/market`);
  expect(await page()).toMatchObject({ card: null, sealedProduct: { id: boxId }, grades: [] });
  const { sellerId } = await addSeller();
  const box = { cardId: null, sealedProductId: boxId, visibility: 'live' } as const;
  await api.addItem(sellerId, { ...box, priceCents: 3_000 });
  await api.addPublicSale(await api.addItem(sellerId, box), { priceCents: 2_500 });
  await api.addBid({ sealedProductId: boxId, amountCents: 2_000 });
  const { grades } = await page();
  expect(grades).toMatchObject([
    {
      slab: null,
      asks: { count: 1, lowestCents: 3_000 },
      bids: { count: 1, highest: [{ amountCents: 2_000, bidder: null }] },
      sales: { count: 1, lastCents: 2_500, typical: null },
    },
  ]);
  await compareWithSearch(`sealedProductId=${boxId}`, grades);
});

it('is nothing for a box that a seller typed in and has not published', async () => {
  const { sellerId, owner } = await addSeller();
  const typed = { source: 'seller' };
  const privateId = await addBox(typed);
  const box = { cardId: null, sealedProductId: privateId } as const;
  const itemId = await api.addItem(sellerId, box);
  const hidden = [privateId, await addBox({ ...typed, sellerId }), randomUUID()];
  const statusOf = async (boxId: string) =>
    (await api.call(owner, 'GET', `/v1/boxes/${boxId}/market`)).statusCode;
  for (const boxId of hidden) expect(await statusOf(boxId)).toBe(404);
  await api.db.update(items).set({ visibility: 'teaser' }).where(eq(items.id, itemId));
  expect(await statusOf(privateId)).toBe(200);
  await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, owner.id));
  expect((await api.call(undefined, 'GET', `/v1/boxes/${privateId}/market`)).statusCode).toBe(404);
});

it('has no ask for a private item that a mistake has left in the list', async () => {
  const cardId = await api.addCard();
  const { sellerId } = await addSeller();
  const itemId = await api.addItem(sellerId, { cardId, visibility: 'live', priceCents: 5_000 });
  expect((await marketOf(cardId)).grades).toHaveLength(1);
  // Without the trigger that takes it out of the list.
  await api.database.query(`begin; set local session_replication_role = replica;
    update app.items set visibility = 'private' where id = '${itemId}'; commit`);
  expect(await api.db.$count(listings, eq(listings.itemId, itemId))).toBe(1);
  expect((await marketOf(cardId)).grades).toEqual([]);
});

it('is that of the other card under the id of one that an admin has joined to it', async () => {
  const [oldId, cardId] = [await api.addCard({ player: 'Shohei Otani' }), await api.addCard()];
  const { sellerId } = await addSeller();
  const live = { visibility: 'live' } as const;
  for (const [index, id] of [oldId, cardId].entries()) {
    await api.addItem(sellerId, { ...slab('PSA', '9'), ...live, cardId: id, priceCents: 5_000 });
    await api.addItem(sellerId, { ...live, cardId: id, priceCents: 700 });
    const soldId = await api.addItem(sellerId, { ...slab('PSA', '9'), ...live, cardId: id });
    await api.addPublicSale(soldId, { priceCents: 6_000 + index });
  }
  await api.addItem(sellerId, { ...slab('BGS', '9'), ...live, cardId: oldId });
  // The join ends it. Like every bid that has ended, it shows until the next full hour.
  await api.addBid({ cardId: oldId, grade: '9' });
  const admin = await api.addPerson({}, { isAdmin: true });
  const into = { intoCardId: cardId, oldNameExists: false };
  const joined = await api.call(admin, 'POST', `/v1/admin/cards/${oldId}/join`, into);
  expect(joined.statusCode).toBe(200);

  for (const path of [
    (id: string) => `/cards/${id}/market`,
    (id: string) => `/cards/${id}/comps`,
    (id: string) => `/listings?cardId=${id}`,
    (id: string) => `/listings?cardId=${id}&grader=PSA&grade=9`,
  ]) {
    expect(await read(path(oldId))).toEqual(await read(path(cardId)));
    expect(await read(path(oldId.toUpperCase()))).toEqual(await read(path(cardId)));
  }
  const { card, grades } = await marketOf(oldId);
  expect(card).toMatchObject({ id: cardId });
  expect(grades.map(({ asks, bids, sales }) => [asks.count, bids.count, sales.count])).toEqual([
    [2, 1, 2],
    [1, 0, 0],
    [2, 0, 0],
  ]);
  await compareWithSearch(`cardId=${oldId}`, grades);
  const { sales } = await read<{ sales: { card: { id: string } | null }[] }>('/feed');
  const sold = sales.map((sale) => sale.card?.id);
  expect([sold.includes(oldId), sold.filter((id) => id === cardId).length]).toEqual([false, 2]);
});
