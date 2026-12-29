import { randomUUID } from 'node:crypto';
import { ServerResponse } from 'node:http';
import { gunzipSync } from 'node:zlib';

import { businessConfig } from '@app/config';
import { cards, createPool, items, type sales, sealedProducts, users } from '@app/db';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  type MockInstance,
  vi,
} from 'vitest';

import { loadSitemap } from '../src/sitemap.ts';
import { buildBareApp } from './bare-app.ts';
import { DAY, LOCAL, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => api.close());

type Item = Partial<typeof items.$inferInsert>;
type Sitemap = Record<'cards' | 'boxes' | 'collections', string[]>;
const PSA_9 = { grader: 'PSA', grade: '9', certNumber: '84512277' } as const;
const { sitemapMinutes, sitemapCards, sitemapBoxes, sitemapCollections } = businessConfig.website;
const NO_LOG = { warn: () => {} };
const load = () => loadSitemap(api.db, { sitemapCards, sitemapBoxes, sitemapCollections }, NO_LOG);

const addSeller = async () => {
  const owner = await api.addPerson({}, { verificationLevel: 2 });
  return { owner, sellerId: await api.addSeller(owner) };
};
const suspend = (userId: string) =>
  api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, userId));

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

/** One card or one box in each state. The name says whether it belongs into the list. */
async function addOneOfEach(
  addProduct: (values?: { source: string; sellerId?: string }) => Promise<string>,
  itemOf: (productId: string) => Item,
) {
  const [seller, gone] = [await addSeller(), await addSeller()];
  const withItem = async (item: Item, sellerId = seller.sellerId, source = 'test list') => {
    const id = await addProduct({ source });
    return { id, itemId: await api.addItem(sellerId, { ...itemOf(id), ...item }) };
  };
  const live = { visibility: 'live', priceCents: 5_000 } as const;
  const sold = async (values?: Partial<typeof sales.$inferInsert>, sellerId = seller.sellerId) => {
    const { id, itemId } = await withItem(live, sellerId);
    await api.addPublicSale(itemId, values);
    return { id, itemId };
  };
  const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
  const { days } = businessConfig.comps;

  const both = await withItem(live);
  const second = await api.addItem(seller.sellerId, { ...itemOf(both.id), ...live });
  await api.addPublicSale(second);
  const held = await withItem(live);
  await api.holdItem(held.itemId);
  const wanted = {
    'yes, live': (await withItem(live)).id,
    'yes, for the next show and without a price': (await withItem({ visibility: 'next_show' })).id,
    'yes, a teaser': (await withItem({ visibility: 'teaser', priceCents: 700 })).id,
    'yes, on hold': held.id,
    'yes, typed in by a seller': (await withItem(live, seller.sellerId, 'seller')).id,
    'yes, sold online': (await sold()).id,
    'yes, sold online almost a year ago': (await sold({ soldAt: daysAgo(days - 1) })).id,
    'yes, a copy and a sale': both.id,
  };

  const down = await sold();
  const removed = await withItem({});
  for (const { itemId } of [down, removed]) {
    const change = { visibility: 'private', removedAt: new Date() } as const;
    await api.db.update(items).set(change).where(eq(items.id, itemId));
  }
  const back = await withItem(live);
  await api.db.update(items).set({ visibility: 'private' }).where(eq(items.id, back.itemId));
  const paid = await withItem(live);
  await api.addOnlineSale(paid.itemId, { state: 'delivered' });
  const refunded = await withItem(live);
  await api.addOnlineSale(refunded.itemId, { state: 'refunded', paymentState: 'refunded' });
  const unwanted = {
    'no, nothing': await addProduct(),
    'no, private': (await withItem({ priceCents: 700 })).id,
    'no, private and hidden': await addProduct({ source: 'seller', sellerId: seller.sellerId }),
    'no, taken back': back.id,
    'no, taken down': removed.id,
    'no, sold and then taken down': down.id,
    'no, sold at a table': (await withItem({ ...live, saleState: 'completed' })).id,
    'no, paid and not over': paid.id,
    'no, refunded': refunded.id,
    'no, sold too long ago': (await sold({ soldAt: daysAgo(days + 1) })).id,
    'no, of a suspended seller': (await withItem(live, gone.sellerId)).id,
    'no, sold by a suspended seller': (await sold({}, gone.sellerId)).id,
  };
  await suspend(gone.owner.id);
  return { ...wanted, ...unwanted };
}

/** What the page of each card and box says, by the rule of the website: a copy or a public sale. */
async function readPages(): Promise<Sitemap> {
  const [allCards, allBoxes] = [
    await api.db.select({ id: cards.id }).from(cards).orderBy(cards.id),
    await api.db.select({ id: sealedProducts.id }).from(sealedProducts).orderBy(sealedProducts.id),
  ];
  const isWorthIt = async (path: string) => {
    const page = await api.call(undefined, 'GET', `/v1${path}/market`);
    if (page.statusCode === 404) return false;
    const { grades } = page.json<{ grades: Record<'asks' | 'sales', { count: number }>[] }>();
    return grades.some(({ asks, sales: sold }) => asks.count > 0 || sold.count > 0);
  };
  const pick = async (kind: string, rows: { id: string }[]) => {
    const found = [];
    for (const { id } of rows) if (await isWorthIt(`/${kind}/${id}`)) found.push(id);
    return found;
  };
  const collections = [];
  for (const { handle } of await api.db.select().from(users).orderBy(users.handle)) {
    const page = await api.call(undefined, 'GET', `/v1/collections/${handle}`);
    if (page.statusCode === 200 && page.json<{ total: number }>().total > 0) {
      collections.push(handle);
    }
  }
  return {
    cards: await pick('cards', allCards),
    boxes: await pick('boxes', allBoxes),
    collections,
  };
}

/** Somebody who has a card in their collection. */
async function addCollection(values: Partial<typeof users.$inferInsert>, item: Item = {}) {
  const { owner, sellerId } = await addSeller();
  await api.addItem(sellerId, { inCollectionSince: new Date(), ...item });
  await api.db.update(users).set(values).where(eq(users.id, owner.id));
  return owner.handle;
}

const namesOf = (all: Record<string, string>, found: string[]) =>
  Object.keys(all).filter((name) => found.includes(all[name] ?? ''));

describe('the list for search engines', () => {
  it('has exactly the cards and boxes whose page has a copy or a public sale, and the collections that are shown', async () => {
    const oneOfEach = await addOneOfEach(
      (values) => api.addCard(values),
      (cardId) => ({ cardId, ...PSA_9 }),
    );
    const someBoxes = await addOneOfEach(addBox, (sealedProductId) => ({
      cardId: null,
      sealedProductId,
    }));
    // Nobody can see who wants it, and there is nothing to buy.
    await api.addBid({ cardId: oneOfEach['no, nothing'] });
    // The first id leads to the second one from then on.
    const [oldId, newId] = [await api.addCard({ player: 'Shohei Otani' }), await api.addCard()];
    const { sellerId } = await addSeller();
    await api.addItem(sellerId, { cardId: oldId, visibility: 'live' });
    const admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
    const into = { intoCardId: newId, oldNameExists: false };
    const joined = await api.call(admin, 'POST', `/v1/admin/cards/${oldId}/join`, into);
    expect(joined.statusCode).toBe(200);
    // Only a mistake could do this. Their pages are a 404 then.
    const hidden = { source: 'seller', sellerId };
    const [hiddenCard, hiddenBox] = [await api.addCard(hidden), await addBox(hidden)];
    await api.addItem(sellerId, { cardId: hiddenCard, visibility: 'live' });
    await api.addItem(sellerId, {
      cardId: null,
      sealedProductId: hiddenBox,
      visibility: 'live',
    });

    const collectionShownAt = new Date();
    const shown = await addCollection({ collectionShownAt });
    const unseen = [
      await addCollection({ collectionShownAt: null }),
      await addCollection({ collectionShownAt, status: 'suspended' }),
      await addCollection({ collectionShownAt }, { inCollectionSince: null }),
      await addCollection({ collectionShownAt }, { removedAt: new Date() }),
      await addCollection({ collectionShownAt }, { saleState: 'completed' }),
    ];

    const sitemap = await load();
    expect(sitemap.collections).toEqual([shown]);
    expect(unseen).toHaveLength(5);
    const isYes = (name: string) => name.startsWith('yes');
    expect(namesOf(oneOfEach, sitemap.cards)).toEqual(Object.keys(oneOfEach).filter(isYes));
    expect(namesOf(someBoxes, sitemap.boxes)).toEqual(Object.keys(someBoxes).filter(isYes));
    expect(sitemap.cards).toContain(newId);
    expect(sitemap.cards).not.toContain(oldId);
    expect(sitemap.cards).not.toContain(hiddenCard);
    expect(sitemap.boxes).not.toContain(hiddenBox);
    expect(sitemap).toEqual(await readPages());
  });

  it('is the same for everybody, and has nothing but ids and names', async () => {
    const seller = await addSeller();
    await api.addItem(seller.sellerId, { visibility: 'live' });
    const expected = await load();
    for (const who of [undefined, seller.owner, await api.addPerson({}, { isAdmin: true })]) {
      const response = await api.call(who, 'GET', '/v1/sitemap');
      expect([response.statusCode, response.json()]).toEqual([200, expected]);
      expect(response.headers).toMatchObject({
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
    }
  });

  it('is cut at its end, and says so in the log', async () => {
    for (let n = 0; n < 2; n += 1) await addCollection({ collectionShownAt: new Date() });
    const { cards: all, boxes, collections } = await load();
    const warn = vi.fn<FastifyBaseLogger['warn']>();
    const few = { sitemapCards: 2, sitemapBoxes: 1, sitemapCollections: 1 };
    const cut = await loadSitemap(api.db, few, { warn });
    expect(cut).toEqual({
      cards: all.slice(0, 2),
      boxes: boxes.slice(0, 1),
      collections: collections.slice(0, 1),
    });
    expect(warn.mock.calls).toEqual([
      [{ kind: 'cards', most: 2 }, 'the sitemap is cut'],
      [{ kind: 'boxes', most: 1 }, 'the sitemap is cut'],
      [{ kind: 'collections', most: 1 }, 'the sitemap is cut'],
    ]);
    // As many as there is room for is not too many.
    warn.mockClear();
    const most = {
      sitemapCards: all.length,
      sitemapBoxes: boxes.length,
      sitemapCollections: collections.length,
    };
    expect(await loadSitemap(api.db, most, { warn })).toEqual({ cards: all, boxes, collections });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('asking for it', () => {
  let pool: Pool;
  let app: Awaited<ReturnType<typeof buildBareApp>>['app'];
  let queries: MockInstance;
  beforeEach(async () => {
    const options = { applicationName: 'test', onConnectionError: () => {} };
    pool = createPool(api.database.config, options);
    const limits = { ...LOCAL.limits, address: [{ max: 5, seconds: 60 }] };
    ({ app } = await buildBareApp({ pool, limits }));
    queries = vi.spyOn(pool, 'query');
  });
  afterEach(async () => {
    await app.close();
    await pool.end();
  });
  const ask = (headers = {}) => app.inject({ url: '/v1/sitemap', headers });

  it('reads the tables once for all callers, and again some minutes later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const [one, two] = await Promise.all([ask(), ask()]);
    expect([one.statusCode, two.body]).toEqual([200, one.body]);
    expect(queries).toHaveBeenCalledTimes(1);
    const { sellerId } = await addSeller();
    const cardId = await api.addCard();
    await api.addItem(sellerId, { cardId, visibility: 'live' });
    vi.setSystemTime(Date.now() + sitemapMinutes * 60_000);
    expect((await ask()).body).toBe(one.body);
    expect(queries).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 1);
    expect((await ask()).json<Sitemap>().cards).toContain(cardId);
    expect(queries).toHaveBeenCalledTimes(2);
  });

  it('does not keep a mistake', async () => {
    queries.mockRejectedValueOnce(new Error('broken'));
    expect((await ask()).statusCode).toBe(500);
    expect((await ask()).json()).toEqual(await load());
  });

  it('gives the same packed, to whoever can read that', async () => {
    const [plain, packed] = [await ask(), await ask({ 'accept-encoding': 'gzip, br' })];
    expect([plain, packed].map(({ headers }) => headers['content-encoding'])).toEqual([
      undefined,
      'gzip',
    ]);
    expect(gunzipSync(packed.rawPayload).toString()).toBe(plain.body);
    expect(packed.headers['content-type']).toBe(plain.headers['content-type']);
  });

  it('sends the same bytes to everybody, so that whoever never reads them costs no memory', async () => {
    const send = vi.spyOn(ServerResponse.prototype, 'end');
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    for (const coding of ['identity', 'gzip']) {
      send.mockClear();
      for (let n = 0; n < 2; n += 1) {
        await (await fetch(`${url}/v1/sitemap`, { headers: { 'accept-encoding': coding } })).text();
      }
      const [first, second] = send.mock.calls.map(([sent]): unknown => sent);
      expect(first).toBeInstanceOf(Buffer);
      expect(second).toBe(first);
    }
  });

  it('counts like everything that a stranger reads', async () => {
    const statuses = [];
    for (let n = 0; n < 6; n += 1) statuses.push((await ask()).statusCode);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});
