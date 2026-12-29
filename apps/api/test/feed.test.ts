import { randomUUID } from 'node:crypto';

import {
  createJobSender,
  createPool,
  items,
  lockSale,
  moneyMoves,
  moveSale,
  sales,
  sealedProducts,
  users,
  withTransaction,
} from '@app/db';
import { DEAL_STATES, PAYMENT_STATES, type SaleChange } from '@app/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';

import type { OfferView } from '../src/deal-views.ts';
import { loadFeed } from '../src/feed.ts';
import { bidTools } from './bids-scene.ts';
import { AT_BOOTH, DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let pool: ReturnType<typeof createPool>;
let jobs: ReturnType<typeof createJobSender>;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  pool = createPool(api.database.config, { applicationName: 'clock', onConnectionError: () => {} });
  jobs = createJobSender(api.database.config, () => {});
});
beforeEach(() => api.database.query('truncate app.users, app.cards cascade'));
afterAll(async () => {
  await jobs.stop();
  await pool.end();
  await api.close();
});

interface Feed {
  sales: {
    card: { id: string } | null;
    sealedProduct: { id: string } | null;
    totalCents: number;
    buyer: { handle: string } | null;
  }[];
  next: string | null;
}
async function readFeed(query = ''): Promise<Feed> {
  const response = await api.call(undefined, 'GET', `/v1/feed${query}`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<Feed>();
}

async function addItem(cardId?: string) {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  const slab = { grader: 'PSA', grade: '9', certNumber: '84512277' } as const;
  const card = cardId ?? (await api.addCard());
  const itemId = await api.addItem(sellerId, { ...slab, cardId: card, visibility: 'live' });
  return { owner, sellerId, itemId, cardId: card, id: card };
}

async function addBox() {
  const owner = await api.addPerson();
  const id = randomUUID();
  const name = { sport: 'baseball', brand: 'Topps', year: '2024', name: 'Chrome' } as const;
  await api.db
    .insert(sealedProducts)
    .values({ ...name, id, boxType: 'blaster', searchWords: [], source: 'test list' });
  const copy = { cardId: null, sealedProductId: id, visibility: 'live' } as const;
  return { owner, itemId: await api.addItem(await api.addSeller(owner), copy), id };
}

/** Where everyone sees a sale of this card in this grade, or of this box. */
async function placesOf(id: string, grade: string | null = '9'): Promise<string[]> {
  const get = async <T>(path: string) => (await api.call(undefined, 'GET', `/v1${path}`)).json<T>();
  const [page, slab] =
    grade === null ? [`/boxes/${id}`, ''] : [`/cards/${id}`, `&grader=PSA&grade=${grade}`];
  const market = await get<{ grades: { sales: { count: number } }[] }>(`${page}/market`);
  // A box has no such list.
  const comps = grade === null ? null : await get<{ sales: unknown[] }>(`${page}/comps`);
  const history = await get<{ count: number; points: unknown[] }>(
    `${page}/sales-history?range=30d${slab}`,
  );
  expect(history.points).toHaveLength(history.count);
  const feed = await readFeed();
  return [
    ...(market.grades.some((one) => one.sales.count > 0) ? ['market'] : []),
    ...(comps !== null && comps.sales.length > 0 ? ['comps'] : []),
    ...(history.count > 0 ? ['history'] : []),
    ...(feed.sales.some((sale) => (sale.card ?? sale.sealedProduct)?.id === id) ? ['feed'] : []),
  ];
}
const EVERYWHERE = ['market', 'comps', 'history', 'feed'];
/** A card and a box, and where a sale of each one is. */
const KINDS = [
  { kind: 'card', add: addItem, grade: '9', everywhere: EVERYWHERE },
  { kind: 'box', add: addBox, grade: null, everywhere: ['market', 'history', 'feed'] },
];

async function move(saleId: string, ...changes: SaleChange[]) {
  for (const change of changes) {
    await withTransaction(pool, async (tx) => {
      const locked = await lockSale(tx, saleId);
      if (locked === undefined) throw new Error('No sale');
      const moved = await moveSale(tx, jobs, { ...locked, change, actorId: null });
      expect(moved).toBeDefined();
    });
  }
}
/** What the provider calls the payment. Without it nobody can have paid. */
const addPayment = (saleId: string) =>
  api.db.update(moneyMoves).set({ providerRef: 'pi_1' }).where(eq(moneyMoves.saleId, saleId));

it.each(KINDS)(
  'has a sale of a $kind from its completion on, and not after its money went back',
  async ({ add, grade, everywhere }) => {
    const { itemId, id } = await add();
    const { saleId } = await api.addOnlineSale(itemId, { state: 'reserved' });
    await addPayment(saleId);
    for (const change of ['paid', 'shipped', 'delivered'] as const) {
      await move(saleId, change);
      expect(await placesOf(id, grade)).toEqual([]);
    }
    await move(saleId, 'inspection_over');
    expect(await placesOf(id, grade)).toEqual(everywhere);
    await move(saleId, 'money_went_back');
    expect(await placesOf(id, grade)).toEqual([]);
  },
);

it.each(KINDS)(
  'has no sale of a $kind that was taken down, or of a seller who is suspended',
  async ({ add, grade, everywhere }) => {
    const { itemId, id, owner } = await add();
    await api.addPublicSale(itemId);
    const setItem = (values: Partial<typeof items.$inferInsert>) =>
      api.db.update(items).set(values).where(eq(items.id, itemId));
    await setItem({ removedAt: new Date(), visibility: 'private' });
    expect(await placesOf(id, grade)).toEqual([]);
    await setItem({ removedAt: null });
    expect(await placesOf(id, grade)).toEqual(everywhere);

    const setSeller = (status: 'active' | 'suspended') =>
      api.db.update(users).set({ status }).where(eq(users.id, owner.id));
    await setSeller('suspended');
    expect(await placesOf(id, grade)).toEqual([]);
    await setSeller('active');
    expect(await placesOf(id, grade)).toEqual(everywhere);
  },
);

type Product = { id: string } | null;
const TYPED = { sport: 'golf', brand: 'Upper Deck', year: '2001' };
it.each([
  {
    kind: 'card',
    product: { card: { ...TYPED, setName: 'Retro', player: 'Zebedee One' } },
    pages: [
      '/feed',
      '/cards/ID/market',
      '/cards/ID/comps',
      '/cards/ID/sales-history?range=30d&raw=true',
      '/cards/ID',
      '/cards?q=zebedee',
    ],
    missing: [0, 404, 404, 404, 404, 0],
    unsold: [0, 0, 0, 0, 200, 1],
    sold: [1, 1, 1, 1, 200, 1],
  },
  {
    kind: 'box',
    product: { sealedProduct: { ...TYPED, name: 'Retro', boxType: 'blaster' } },
    pages: ['/feed', '/boxes/ID/market', '/boxes/ID/sales-history?range=30d'],
    missing: [0, 404, 404],
    unsold: [0, 0, 0],
    sold: [1, 1, 1],
  },
])(
  'agrees with every page about a typed-in $kind that an admin takes down and puts back',
  async ({ product, pages, missing, unsold, sold }) => {
    const [admin, owner] = [await api.addPerson({}, { isAdmin: true }), await api.addPerson()];
    await api.addSeller(owner);
    const added = await api.call(owner, 'POST', '/v1/items', { ...product, ships: false });
    const item = added.json<{ id: string; card?: Product; sealedProduct?: Product }>();
    const id = (item.card ?? item.sealedProduct)?.id ?? '';
    /** How many sales or cards each page has. Without any list, its status. */
    const look = () =>
      Promise.all(
        pages.map(async (page) => {
          const response = await api.call(undefined, 'GET', `/v1${page.replace('ID', id)}`);
          const answer = response.json<{
            grades?: { sales: { count: number } }[];
            sales?: unknown[];
            points?: unknown[];
            cards?: unknown[];
          }>();
          const count = answer.grades?.reduce((sum, grade) => sum + grade.sales.count, 0);
          const list = answer.sales ?? answer.points ?? answer.cards;
          return count ?? list?.length ?? response.statusCode;
        }),
      );

    expect(await look()).toEqual(missing);
    const live = { itemIds: [item.id], visibility: 'live' };
    await api.call(owner, 'POST', '/v1/items/bulk', live);
    expect(await look()).toEqual(unsold);
    const { saleId } = await api.addPublicSale(item.id);
    expect(await look()).toEqual(sold);

    const removal = `/v1/admin/items/${item.id}/removal`;
    const words = { reason: 'fake', note: 'The label is wrong' };
    expect((await api.call(admin, 'POST', removal, words)).statusCode).toBe(201);
    expect(await look()).toEqual(missing);
    // It is private from then on, and nobody can publish it because it is sold.
    const back = await api.call(admin, 'DELETE', removal, { note: 'It is fine' });
    expect(back.json()).toMatchObject({ visibility: 'private', saleState: 'completed' });
    expect(await look()).toEqual(sold);

    await addPayment(saleId);
    await move(saleId, 'money_went_back');
    expect(await look()).toEqual(missing);
  },
);

it('has no sale in any other state, and none that was made at a booth', async () => {
  const shown: string[] = [];
  let allowed = 0;
  for (const state of DEAL_STATES) {
    for (const paymentState of PAYMENT_STATES) {
      const { itemId, cardId } = await addItem();
      try {
        await api.addOnlineSale(itemId, { state, paymentState });
      } catch {
        continue; // the tables do not allow the two together
      }
      allowed += 1;
      const places = await placesOf(cardId);
      if (places.length > 0) shown.push(`${state} ${paymentState} ${places.join()}`);
    }
  }
  expect(allowed).toBeGreaterThan(DEAL_STATES.length);
  expect(shown).toEqual([
    `completed payout_pending ${EVERYWHERE.join()}`,
    `completed paid_out ${EVERYWHERE.join()}`,
  ]);

  const { itemId, sellerId, owner, cardId } = await addItem();
  const buyer = await api.addPerson();
  const offerId = await api.addOffer(itemId, { buyerId: buyer.id, status: 'accepted' });
  const sale = { itemId, sellerId, soldBy: owner.id, buyerId: buyer.id, offerId };
  const values = { ...AT_BOOTH, ...sale, id: randomUUID(), soldAt: new Date(), priceCents: 900 };
  await api.db.insert(sales).values({ ...values, isAnonymous: false });
  expect(await placesOf(cardId)).toEqual([]);
});

it('pages through every sale once, the last completed one first, also while others complete', async () => {
  const buyer = await api.addPerson();
  const start = Date.now() - 10 * DAY;
  const add = async (priceCents: number, hours: number) => {
    const { itemId } = await addItem();
    const completedAt = new Date(start + hours * 60 * 60_000);
    // The day of the payment has nothing to do with the order.
    const soldAt = new Date(start - hours * DAY);
    return api.addPublicSale(itemId, { buyerId: buyer.id, priceCents, completedAt, soldAt });
  };
  // Three at a time have the same moment.
  for (let index = 0; index < 12; index += 1) await add(3_000 + index, Math.floor(index / 3));
  const all = (await readFeed()).sales.map((sale) => sale.totalCents);
  const groups = [1_003, 1_002, 1_001, 1_000].flatMap((group) => [group, group, group]);
  expect(all.map((cents) => Math.floor(cents / 3))).toEqual(groups);

  const seen: number[] = [];
  let next: string | null = null;
  do {
    const page = await readFeed(`?limit=5${next === null ? '' : `&after=${next}`}`);
    seen.push(...page.sales.map((sale) => sale.totalCents));
    ({ next } = page);
    await add(9_000 + seen.length, 50); // it comes first, so nobody on a later page misses it
  } while (next !== null);
  expect(seen).toEqual(all);
});

it('ends a list whose mark is not public', async () => {
  const added = [];
  for (let index = 0; index < 3; index += 1) {
    const { itemId } = await addItem();
    const completedAt = new Date(Date.now() - index * DAY);
    added.push(await api.addPublicSale(itemId, { completedAt }));
  }
  const [mark] = added;
  if (mark === undefined) throw new Error('no sale');
  const after = `?after=${mark.saleId}`;
  expect((await readFeed(after)).sales).toHaveLength(2);
  const hidden = { state: 'refunded', paymentState: 'refunded', endedBecause: 'money_went_back' };
  await api.db
    .update(sales)
    .set(hidden as Partial<typeof sales.$inferInsert>)
    .where(eq(sales.id, mark.saleId));
  for (const query of [after, `?after=${randomUUID()}`]) {
    expect(await readFeed(query)).toEqual({ sales: [], next: null });
  }
  for (const query of ['?after=1', '?limit=0', '?limit=101', '?seller=me']) {
    expect((await api.call(undefined, 'GET', `/v1/feed${query}`)).statusCode).toBe(400);
  }
});

it('names a buyer only as long as they want it', async () => {
  const { itemId } = await addItem();
  const buyer = await api.addPerson({}, { displayName: 'The Buyer' });
  const { saleId } = await api.addPublicSale(itemId, { buyerId: buyer.id });
  const buyerIn = async () => (await readFeed()).sales.map((sale) => sale.buyer);
  const choose = async (who: Person, isAnonymous: boolean) =>
    (await api.call(who, 'PATCH', `/v1/sales/${saleId}`, { isAnonymous })).statusCode;
  expect(await buyerIn()).toEqual([null]);
  expect(await choose(buyer, false)).toBe(200);
  expect(await buyerIn()).toEqual([{ handle: buyer.handle, displayName: 'The Buyer' }]);
  expect(await choose(buyer, true)).toBe(200);
  expect(await buyerIn()).toEqual([null]);
});

it.each([true, false])(
  'takes over from an accepted bid whether it is anonymous: %s',
  async (isAnonymous) => {
    const { addShop, addCopy, addBidder, addBid, accept } = bidTools(api);
    const [{ owner, sellerId }, bidder, cardId] = [
      await addShop(),
      await addBidder('works', { displayName: 'The Bidder' }),
      await api.addCard(),
    ];
    const itemId = await addCopy(sellerId, cardId);
    const bid = await addBid(bidder, cardId, { isAnonymous });
    const { sale } = (await accept(owner, bid.id, itemId)).json<OfferView>();
    const saleId = sale?.id ?? '';
    for (const who of [bidder.person, owner]) {
      const page = await api.call(who, 'GET', `/v1/sales/${saleId}`);
      expect(page.json()).toMatchObject({ isAnonymous });
    }
    await addPayment(saleId);
    await move(saleId, 'paid', 'shipped', 'delivered', 'inspection_over');
    const buyer = { handle: bidder.person.handle, displayName: 'The Bidder' };
    expect((await readFeed()).sales).toMatchObject([
      { card: { id: cardId }, totalCents: 10_000, buyer: isAnonymous ? null : buyer },
    ]);
    expect(await placesOf(cardId, '10')).toEqual(EVERYWHERE);
  },
);

it('says the day of the payment in UTC, whatever the time zone of the database is', async () => {
  const { itemId } = await addItem();
  await api.addPublicSale(itemId, { soldAt: new Date('2026-12-20T02:00:00Z') });
  const { sales: found } = await withTransaction(pool, async (tx) => {
    await tx.execute(sql`set local time zone 'America/Chicago'`);
    return loadFeed(tx, { limit: 1 });
  });
  expect(found.map((sale) => sale.soldOn)).toEqual(['2026-12-20']);
});
