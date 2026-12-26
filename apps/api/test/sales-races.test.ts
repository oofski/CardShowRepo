import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import { businessConfig } from '@app/config';
import {
  auditLog,
  closeOffers,
  endOffers,
  items,
  lockItem,
  offers,
  reservations,
  sales,
  type Transaction,
} from '@app/db';
import { findWrongListings } from '@app/db/testing';
import { COUNTED_SALE_STATES, saleStateAfter } from '@app/domain';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

type Response = Awaited<ReturnType<TestApi['call']>>;
/** The status, and why it was refused. */
const codeOf = (response: Response) =>
  response.statusCode < 400
    ? String(response.statusCode)
    : `${response.statusCode} ${response.json<{ error: { code: string } }>().error.code}`;
const idOf = (response: Response) => response.json<{ id: string }>().id;
const times = <T>(count: number, make: (index: number) => Promise<T>) =>
  Promise.all(Array.from({ length: count }, (_, index) => make(index)));
/** How often each answer came. */
const tally = (responses: readonly Response[]) => {
  const counts: Record<string, number> = {};
  for (const code of responses.map(codeOf)) counts[code] = (counts[code] ?? 0) + 1;
  return counts;
};

async function addShop(plan: 'free' | 'team' = 'team') {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner, { plan }) };
}
const sell = (who: Person, itemId: string, body: Record<string, unknown> = {}) =>
  api.call(who, 'POST', `/v1/items/${itemId}/mark-sold`, {
    clientId: randomUUID(),
    priceCents: 1_000,
    showId: null,
    ...body,
  });
const undo = (who: Person, saleId: string) => api.call(who, 'POST', `/v1/sales/${saleId}/undo`);
const itemNow = async (itemId: string) => {
  const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
  return item && { saleState: item.saleState, version: item.version };
};

/** An item is sold exactly when it has a sale, and then nobody holds it or can still accept an offer. */
async function findWrong(): Promise<unknown[]> {
  const wrong = await api.database.query(`
    select i.id, i.sale_state from app.items i
    where (i.sale_state = 'completed') <> exists (
        select from app.sales s where s.item_id = i.id and s.undone_at is null)
      or (i.sale_state = 'reserved') <> exists (
        select from app.reservations r where r.item_id = i.id and r.released_at is null)
      or i.sale_state = 'completed' and exists (
        select from app.offers o where o.item_id = i.id and o.status = 'open')`);
  const failures = api.reportError.mock.calls; // a 500, for example because of a deadlock
  return [...wrong, ...(await findWrongListings(api.database)), ...failures];
}

const ROUNDS = Array.from({ length: 6 }, (_, round) => round);

it.each(ROUNDS)('twenty phones sell one item once (%i)', async () => {
  const { owner, sellerId } = await addShop();
  const itemId = await api.addItem(sellerId, { visibility: 'live' });
  const responses = await times(20, (index) => sell(owner, itemId, { priceCents: index }));
  expect(tally(responses)).toEqual({ 201: 1, '409 already_sold': 19 });
  const sold = responses.filter((response) => response.statusCode === 201).map(idOf);
  const named = responses
    .filter((response) => response.statusCode === 409)
    .map(
      (response) =>
        response.json<{ error: { details: { issue: string }[] } }>().error.details[0]?.issue,
    );
  expect(new Set(named)).toEqual(new Set(sold));
  expect(await itemNow(itemId)).toEqual({ saleState: 'completed', version: 2 });
  expect(await findWrong()).toEqual([]);
});

it.each(ROUNDS)('one sale that is sent twenty times is saved once (%i)', async () => {
  const { owner, sellerId } = await addShop();
  const itemId = await api.addItem(sellerId);
  const clientId = randomUUID();
  const responses = await times(20, () => sell(owner, itemId, { clientId }));
  expect(tally(responses)).toEqual({ 200: 19, 201: 1 });
  expect(new Set(responses.map(idOf)).size).toBe(1);
  expect(await itemNow(itemId)).toEqual({ saleState: 'completed', version: 2 });
  expect(await findWrong()).toEqual([]);
});

/** What accepting an offer does to the item, its hold and its offers. */
async function accept(tx: Transaction, itemId: string, offerId: string): Promise<boolean> {
  const item = await lockItem(tx, itemId);
  const saleState = item && saleStateAfter(item.saleState, 'offer_accepted');
  if (saleState === undefined) return false;
  const [accepted] = await endOffers(tx, null, eq(offers.id, offerId), { status: 'accepted' });
  if (accepted === undefined) return false;
  const [offer] = await tx.select().from(offers).where(eq(offers.id, offerId));
  if (offer === undefined) throw new Error('No offer');
  await closeOffers(tx, null, eq(offers.itemId, itemId), 'other_accepted');
  const expiresAt = new Date(Date.now() + 60_000);
  await tx.insert(reservations).values({ itemId, buyerId: offer.buyerId, offerId, expiresAt });
  await tx.update(items).set({ saleState }).where(eq(items.id, itemId));
  return true;
}

it('a sale stands, whether an offer is accepted just before or just after it', async () => {
  const { owner, sellerId } = await addShop();
  const outcomes = { acceptedFirst: 0, soldFirst: 0 };
  for (let round = 0; round < 40; round += 1) {
    const itemId = await api.addItem(sellerId, { visibility: 'live', priceCents: 5_000 });
    const offerIds = await times(4, () => api.addOffer(itemId));
    const acceptSoon = async (offerId: string) => {
      await setTimeout(round); // a request has more to do before it gets here
      return api.db.transaction((tx) => accept(tx, itemId, offerId));
    };
    const [accepted, sold] = await Promise.all([
      Promise.all(offerIds.map(acceptSoon)),
      times(3, () => sell(owner, itemId)),
    ]);
    expect(tally(sold)).toEqual({ 201: 1, '409 already_sold': 2 });
    const holds = await api.db.select().from(reservations).where(eq(reservations.itemId, itemId));
    expect(holds.map((hold) => hold.releaseReason)).toEqual(
      accepted.filter(Boolean).map(() => 'sold_to_other'),
    );
    expect(holds.length).toBeLessThanOrEqual(1);
    outcomes[holds.length === 1 ? 'acceptedFirst' : 'soldFirst'] += 1;
  }
  expect(Math.min(...Object.values(outcomes))).toBeGreaterThan(0);
  expect(await findWrong()).toEqual([]);
});

it.each(ROUNDS)('taking back sales publishes no more than the plan allows (%i)', async () => {
  const { owner, sellerId } = await addShop('free');
  const limit = businessConfig.plans.free.publishedItemLimit ?? 0;
  const cardId = await api.addCard();
  const add = async (count: number, visibility: 'live' | 'private') => {
    const rows = Array.from({ length: count }, () => ({
      sellerId,
      cardId,
      visibility,
      ships: false,
    }));
    return (await api.db.insert(items).values(rows).returning({ id: items.id })).map(
      (row) => row.id,
    );
  };
  const toSell = await add(6, 'live');
  const saleIds = (await Promise.all(toSell.map((itemId) => sell(owner, itemId)))).map(idOf);
  await add(limit - 4, 'live');
  const hidden = await add(6, 'private');
  const publish = (itemIds: string[]) =>
    api.call(owner, 'POST', '/v1/items/bulk', { itemIds, visibility: 'live' });

  const [undone, edited, bulk] = await Promise.all([
    Promise.all(saleIds.map((saleId) => undo(owner, saleId))),
    Promise.all(
      hidden
        .slice(0, 3)
        .map((id) =>
          api.call(owner, 'PATCH', `/v1/items/${id}`, { version: 1, visibility: 'live' }),
        ),
    ),
    publish(hidden.slice(3)),
  ]);
  expect(tally(undone)).toEqual({ 200: 6 }); // taking back is never refused
  const published = await api.db.$count(
    items,
    and(
      eq(items.sellerId, sellerId),
      ne(items.visibility, 'private'),
      inArray(items.saleState, [...COUNTED_SALE_STATES]),
    ),
  );
  expect(published).toBe(limit); // 12 wanted one of the 4 places
  const got = undone.filter((response) => !response.json<{ isPlanFull: boolean }>().isPlanFull);
  const edits = edited.filter((response) => response.statusCode === 200);
  const { done } = bulk.json<{ done: string[] }>();
  expect(got.length + edits.length + done.length).toBe(4);
  expect(await findWrong()).toEqual([]);
});

it.each(ROUNDS)('a sale is taken back once, however many ask (%i)', async () => {
  const { owner, sellerId } = await addShop();
  const itemId = await api.addItem(sellerId, { visibility: 'live' });
  const saleId = idOf(await sell(owner, itemId));
  const responses = await times(10, () => undo(owner, saleId));
  expect(tally(responses)).toEqual({ 200: 10 });
  expect(new Set(responses.map((one) => one.json<{ undoneAt: string }>().undoneAt)).size).toBe(1);
  expect(await itemNow(itemId)).toEqual({ saleState: 'available', version: 3 });
  const undone = and(eq(auditLog.entityId, itemId), eq(auditLog.action, 'item.sale_undone'));
  expect(await api.db.$count(auditLog, undone)).toBe(1);
  expect(await findWrong()).toEqual([]);
});

it('taking back a sale and selling again leave at most one sale', async () => {
  const { owner, sellerId } = await addShop();
  for (let round = 0; round < 20; round += 1) {
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const old = idOf(await sell(owner, itemId));
    const [undone, sold] = await Promise.all([
      times(2, () => undo(owner, old)),
      times(3, () => sell(owner, itemId)),
    ]);
    expect(tally(undone)).toEqual({ 200: 2 });
    const added = sold.filter((response) => response.statusCode === 201).map(idOf);
    const active = await api.db
      .select({ id: sales.id })
      .from(sales)
      .where(and(eq(sales.itemId, itemId), isNull(sales.undoneAt)));
    expect(active.map((sale) => sale.id)).toEqual(added);
    expect(added.length).toBeLessThanOrEqual(1);
  }
  expect(await findWrong()).toEqual([]);
});

it('selling, editing, publishing and deleting the same items wait for each other', async () => {
  const { owner, sellerId } = await addShop();
  const seen: Record<string, number> = {};
  for (let round = 0; round < 25; round += 1) {
    const itemIds = await times(4, () => api.addItem(sellerId, { visibility: 'teaser' }));
    const [first = '', second = '', third = ''] = itemIds;
    const bulk = (visibility: string, ids: string[]) =>
      api.call(owner, 'POST', '/v1/items/bulk', { itemIds: ids, visibility });
    const remove = (id: string) => api.call(owner, 'DELETE', `/v1/items/${id}`);
    const responses = await Promise.all([
      bulk('live', itemIds),
      ...itemIds.map((id) => sell(owner, id)),
      bulk('private', itemIds.toReversed()),
      api.call(owner, 'PATCH', `/v1/items/${first}`, { version: 1, priceCents: 100 }),
      api.call(owner, 'PATCH', `/v1/items/${second}`, { version: 1, costCents: 100 }),
      remove(third),
      sell(owner, third).then((sold) => (sold.statusCode === 201 ? undo(owner, idOf(sold)) : sold)),
      remove(first),
    ]);
    for (const code of responses.map(codeOf)) seen[code] = (seen[code] ?? 0) + 1;
    for (const id of itemIds) {
      const [item, active] = [
        await itemNow(id),
        await api.db.$count(sales, and(eq(sales.itemId, id), isNull(sales.undoneAt))),
      ];
      expect(active).toBe(item?.saleState === 'completed' ? 1 : 0);
    }
  }
  const expected = ['200', '201', '204', '404 not_found', '409 already_sold'];
  const refusals = ['409 not_available', '409 version_conflict'];
  expect([...expected, ...refusals]).toEqual(expect.arrayContaining(Object.keys(seen)));
  expect(seen['201']).toBeGreaterThan(0);
  expect(await findWrong()).toEqual([]);
});
