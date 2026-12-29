import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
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
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { startTestClock } from '../../../test/test-clock.ts';
import type { OfferView } from '../src/deal-views.ts';
import { loadFeed } from '../src/feed.ts';
import { bidTools } from './bids-scene.ts';
import { AT_BOOTH, DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let pool: ReturnType<typeof createPool>;
let jobs: ReturnType<typeof createJobSender>;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  await startTestClock(api.database);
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
    earlierCents: number | null;
    buyer: { handle: string } | null;
  }[];
  next: string | null;
  showBar: boolean;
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
    expect(await readFeed(query)).toEqual({ sales: [], next: null, showBar: false });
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

/** With one seller and one buyer, because many sales are needed. */
async function startSelling() {
  const [sellerId, buyer] = [await api.addSeller(await api.addPerson()), await api.addPerson()];
  return async (
    copy: Partial<typeof items.$inferInsert>,
    priceCents: number,
    soldAt: Date,
    values: Partial<typeof sales.$inferInsert> = {},
  ) => {
    const itemId = await api.addItem(sellerId, { ...copy, visibility: 'live' });
    const sale = { buyerId: buyer.id, priceCents, soldAt, ...values };
    return (await api.addPublicSale(itemId, sale)).saleId;
  };
}
const giveBack = (saleId: string) =>
  api.db
    .update(sales)
    .set({ state: 'refunded', paymentState: 'refunded', endedBecause: 'money_went_back' })
    .where(eq(sales.id, saleId));

describe('the bar', () => {
  const { bar } = businessConfig.feed;
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  const at = (ago: number, time = '12:00:00') =>
    new Date(`${new Date(today - ago * DAY).toISOString().slice(0, 10)}T${time}Z`);
  const goTo = (now: Date) =>
    api.database.query(`update clock.ahead set by = $1::timestamptz - pg_catalog.now()`, [now]);
  /** Noon, so that no day ends in the middle of a test. */
  beforeEach(() => goTo(at(0)));
  afterAll(() => api.database.query(`update clock.ahead set by = '0'`));
  const isShown = async (query = '') => (await readFeed(query)).showBar;

  it(`shows from ${bar.fromSales} sales on that were made in the last ${bar.days} days`, async () => {
    expect(await isShown()).toBe(false);
    const sell = await startSelling();
    const cardId = await api.addCard();
    // Those that do not count: too old, with the money back, and one that is not over yet.
    await sell({ cardId }, 900, at(bar.days), { completedAt: at(0, '11:00:00') });
    await giveBack(await sell({ cardId }, 900, at(1)));
    await sell({ cardId }, 900, at(1), {
      state: 'delivered',
      paymentState: 'paid',
      completedAt: null,
      dueAt: at(-1),
    });
    for (let count = 1; count < bar.fromSales; count += 1) await sell({ cardId }, 900, at(count));
    expect(await isShown()).toBe(false);
    const last = await sell({ cardId }, 900, at(bar.days - 1));
    expect(await isShown()).toBe(true);

    // The same on every page.
    const { next } = await readFeed('?limit=2');
    expect(await isShown(`?limit=2&after=${next}`)).toBe(true);
    await giveBack(last);
    expect(await isShown()).toBe(false);
  });

  it('loses a sale at midnight in UTC, and not at the second of its payment or its completion', async () => {
    const sell = await startSelling();
    const cardId = await api.addCard();
    for (let count = 1; count < bar.fromSales; count += 1) await sell({ cardId }, 900, at(0));
    const oldest = { completedAt: at(bar.days - 4, '15:00:00') };
    await sell({ cardId }, 900, at(bar.days - 1, '12:30:00'), oldest);
    for (const [now, isThere] of [
      [at(0, '12:29:00'), true],
      [at(0, '12:31:00'), true],
      [at(0, '15:01:00'), true],
      [at(0, '23:59:00'), true],
      [at(-1, '00:00:00'), false],
    ] as const) {
      await goTo(now);
      expect({ now, isThere: await isShown() }).toEqual({ now, isThere });
    }
    // The first moment of the first day still counts, in any time zone of the database.
    await goTo(at(0));
    await sell({ cardId }, 900, at(bar.days - 1, '00:00:00'));
    await goTo(at(0, '23:59:00'));
    for (const zone of ['America/Chicago', 'Pacific/Kiritimati']) {
      const found = await withTransaction(pool, async (tx) => {
        await tx.execute(sql`select set_config('timezone', ${zone}, true)`);
        return loadFeed(tx, { limit: 1 });
      });
      expect({ zone, showBar: found.showBar }).toEqual({ zone, showBar: true });
    }
  });

  it('is away for everybody when it is switched off', async () => {
    const sell = await startSelling();
    const cardId = await api.addCard();
    for (let count = 0; count < bar.fromSales; count += 1) await sell({ cardId }, 900, at(0));
    expect(await loadFeed(api.db, { limit: 1 }, { ...bar, isOn: true })).toMatchObject({
      showBar: true,
    });
    const off = await loadFeed(api.db, { limit: 1 }, { ...bar, isOn: false });
    expect(off).toMatchObject({ sales: [{ totalCents: 900 }], showBar: false });
  });
});

describe('the price of the sale before', () => {
  const ago = (days: number) => new Date(Date.now() - days * DAY);
  const slab = (grader: 'PSA' | 'BGS', grade: string) => ({
    grader,
    grade,
    certNumber: '84512277',
  });
  /** By the price of each sale, because a sale has no mark here. */
  const earlier = async (query = '') =>
    Object.fromEntries(
      (await readFeed(query)).sales.map((sale) => [sale.totalCents, sale.earlierCents]),
    );

  it('is that of the same card in the same grade, by the time of the payment', async () => {
    const sell = await startSelling();
    const cardId = await api.addCard();
    const nine = { cardId, ...slab('PSA', '9') };
    // They are completed in another order.
    await sell(nine, 1_000, ago(20), { completedAt: ago(1) });
    await sell(nine, 3_000, ago(15), { completedAt: ago(3) });
    await sell(nine, 2_000, ago(10), {
      completedAt: ago(2),
      shippingPaidBy: 'buyer',
      shippingCents: 50,
    });
    await sell(nine, 4_000, ago(5), { completedAt: ago(0) });
    // Each of these is something else.
    await sell({ cardId, ...slab('PSA', '10') }, 9_001, ago(12));
    await sell({ cardId, ...slab('PSA', '9 OC') }, 9_002, ago(11));
    await sell({ cardId, ...slab('BGS', '9') }, 9_003, ago(9));
    await sell({ cardId }, 9_004, ago(8));
    await sell({ cardId: await api.addCard(), ...slab('PSA', '9') }, 9_005, ago(7));
    expect(await earlier()).toEqual({
      1_000: null,
      3_000: 1_000,
      2_050: 3_000,
      4_000: 2_050,
      9_001: null,
      9_002: null,
      9_003: null,
      9_004: null,
      9_005: null,
    });
    // The one before need not be on the same page.
    const { next } = await readFeed('?limit=6');
    expect(await earlier(`?after=${next}&limit=1`)).toEqual({ 1_000: null });
    expect(await earlier('?limit=6')).toMatchObject({ 4_000: 2_050 });
  });

  it('is missing for a card without a slab, whose condition nobody knows', async () => {
    const sell = await startSelling();
    const cardId = await api.addCard();
    for (const [cents, days] of [
      [1_000, 3],
      [2_000, 2],
      [3_000, 1],
    ] as const) {
      await sell({ cardId }, cents, ago(days));
    }
    expect(await earlier()).toEqual({ 1_000: null, 2_000: null, 3_000: null });
  });

  it('leaves out a sale whose money went back, and one that is not public yet', async () => {
    const sell = await startSelling();
    const nine = { cardId: await api.addCard(), ...slab('PSA', '9') };
    await sell(nine, 1_000, ago(9));
    const second = await sell(nine, 5_000, ago(8));
    await sell(nine, 7_000, ago(7), {
      state: 'delivered',
      paymentState: 'paid',
      completedAt: null,
      dueAt: ago(-1),
    });
    await sell(nine, 2_000, ago(6));
    expect(await earlier()).toEqual({ 1_000: null, 5_000: 1_000, 2_000: 5_000 });
    await giveBack(second);
    expect(await earlier()).toEqual({ 1_000: null, 2_000: 1_000 });
  });

  it('is that of the same box', async () => {
    const [{ id }, other] = [await addBox(), await addBox()];
    const sell = await startSelling();
    const sellBox = (sealedProductId: string, cents: number, days: number) =>
      sell({ cardId: null, sealedProductId }, cents, ago(days));
    await sellBox(id, 12_000, 9);
    await sellBox(other.id, 5_000, 8);
    await sellBox(id, 9_000, 7);
    expect(await earlier()).toEqual({ 12_000: null, 5_000: null, 9_000: 12_000 });
  });
});
