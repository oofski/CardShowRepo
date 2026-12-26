import { randomUUID } from 'node:crypto';

import {
  createJobSender,
  createPool,
  items,
  lockSale,
  moneyMoves,
  moveSale,
  sales,
  users,
  withTransaction,
} from '@app/db';
import { DEAL_STATES, PAYMENT_STATES, type SaleChange } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';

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
  sales: { card: { id: string } | null; totalCents: number; buyer: { handle: string } | null }[];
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
  return { owner, sellerId, itemId, cardId: card };
}

/** Where everyone sees a sale of this card. */
async function placesOf(cardId: string): Promise<string[]> {
  const get = async <T>(path: string) => (await api.call(undefined, 'GET', `/v1${path}`)).json<T>();
  const market = await get<{ grades: { sales: { count: number } }[] }>(`/cards/${cardId}/market`);
  const comps = await get<{ sales: unknown[] }>(`/cards/${cardId}/comps`);
  const feed = await readFeed();
  return [
    ...(market.grades.some((grade) => grade.sales.count > 0) ? ['market'] : []),
    ...(comps.sales.length > 0 ? ['comps'] : []),
    ...(feed.sales.some((sale) => sale.card?.id === cardId) ? ['feed'] : []),
  ];
}
const EVERYWHERE = ['market', 'comps', 'feed'];

it('has a sale from its completion on, and not after its money went back', async () => {
  const { itemId, cardId } = await addItem();
  const { saleId } = await api.addOnlineSale(itemId, { state: 'reserved' });
  // What the provider calls the payment. Without it nobody can have paid.
  await api.db.update(moneyMoves).set({ providerRef: 'pi_1' }).where(eq(moneyMoves.saleId, saleId));
  const move = (change: SaleChange) =>
    withTransaction(pool, async (tx) => {
      const locked = await lockSale(tx, saleId);
      if (locked === undefined) throw new Error('No sale');
      const moved = await moveSale(tx, jobs, { ...locked, change, actorId: null });
      expect(moved).toBeDefined();
    });
  for (const change of ['paid', 'shipped', 'delivered'] as const) {
    await move(change);
    expect(await placesOf(cardId)).toEqual([]);
  }
  await move('inspection_over');
  expect(await placesOf(cardId)).toEqual(EVERYWHERE);
  await move('money_went_back');
  expect(await placesOf(cardId)).toEqual([]);
});

it('has no sale of an item that was taken down, or of a seller who is suspended', async () => {
  const { itemId, cardId, owner } = await addItem();
  await api.addPublicSale(itemId);
  const setItem = (values: Partial<typeof items.$inferInsert>) =>
    api.db.update(items).set(values).where(eq(items.id, itemId));
  await setItem({ removedAt: new Date(), visibility: 'private' });
  expect(await placesOf(cardId)).toEqual([]);
  await setItem({ removedAt: null });
  expect(await placesOf(cardId)).toEqual(EVERYWHERE);

  const setSeller = (status: 'active' | 'suspended') =>
    api.db.update(users).set({ status }).where(eq(users.id, owner.id));
  await setSeller('suspended');
  expect(await placesOf(cardId)).toEqual([]);
  await setSeller('active');
  expect(await placesOf(cardId)).toEqual(EVERYWHERE);
});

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
