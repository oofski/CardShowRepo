import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import {
  bids,
  cards,
  items,
  notifications,
  sealedProducts,
  sellerAccounts,
  sellerMembers,
  users,
} from '@app/db';
import { sendTestJob } from '@app/db/testing';
import { createLogger } from '@app/observability';
import { createSupabaseStorage } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';

import { tellSellers } from '../src/bids.ts';
import { startWorker } from '../src/worker.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

let inventory: TestInventory;
beforeAll(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
});
afterAll(() => inventory.close());

const HOUR = 60 * 60_000;
beforeEach(async () => {
  // A test must not run into the next full hour, when everyone sees other bids.
  const left = HOUR - (Date.now() % HOUR);
  if (left < 15_000) await setTimeout(left + 100);
  await inventory.db.delete(notifications);
  await inventory.db.delete(bids);
  await inventory.db.delete(items);
}, 30_000);

const slab = { grader: 'PSA', grade: '10' } as const;
async function addPerson(): Promise<string> {
  const id = randomUUID();
  const values = { displayName: 'Someone', ageConfirmed: 18, ageConfirmedAt: new Date() };
  const handle = `u_${id.slice(0, 13).replace('-', '_')}`;
  await inventory.db.insert(users).values({ id, handle, ...values });
  return id;
}
async function addShop() {
  const [ownerId, sellerId] = [await addPerson(), randomUUID()];
  await inventory.db.insert(sellerAccounts).values({ id: sellerId, ownerUserId: ownerId });
  await inventory.db.insert(sellerMembers).values({ sellerId, userId: ownerId, role: 'owner' });
  const addStaff = async () => {
    const userId = await addPerson();
    await inventory.db.insert(sellerMembers).values({ sellerId, userId, role: 'staff' });
    return userId;
  };
  return { ownerId, sellerId, addStaff };
}
async function addCard(): Promise<string> {
  const id = randomUUID();
  const [known] = await inventory.db.select().from(cards).limit(1);
  if (known === undefined) throw new Error('No card');
  await inventory.db.insert(cards).values({ ...known, id, identityKey: id });
  return id;
}
/** An open bid that everyone has seen for hours, unless the values say something else. */
async function addBid(values: Partial<typeof bids.$inferInsert> = {}): Promise<string> {
  const id = randomUUID();
  await inventory.db.insert(bids).values({
    id,
    ...slab,
    title: 'A card',
    amountCents: 10_000,
    isAnonymous: true,
    paymentMethodRef: 'pm_test',
    createdAt: new Date(Date.now() - 3 * HOUR),
    expiresAt: new Date(Date.now() + HOUR),
    ...values,
    cardId: values.cardId === undefined ? await addCard() : values.cardId,
    buyerId: values.buyerId ?? (await addPerson()),
  });
  return id;
}
const tellNow = () => tellSellers(inventory.pool, new AbortController().signal);
/** How many new bids each of them reads of. */
async function newsOf(...people: string[]): Promise<number[]> {
  const rows = await inventory.db.select().from(notifications);
  return people.map((id) =>
    rows.filter(({ userId }) => userId === id).reduce((sum, row) => sum + row.count, 0),
  );
}

it('tells everything once after a day without a worker, and nothing twice', async () => {
  const { db, database } = inventory;
  const [shop, other] = [await addShop(), await addShop()];
  const staff = await shop.addStaff();
  const mine = [await addCard(), await addCard()];
  for (const cardId of mine) {
    // Two copies are one card, and one that is private or on hold counts too.
    const values = { sellerId: shop.sellerId, cardId, ...slab, certNumber: '12345678' };
    await inventory.addItem(values);
    await inventory.addItem({ ...values, visibility: 'live', saleState: 'reserved' });
  }
  const [cardId = ''] = mine;
  await inventory.addItem({ sellerId: other.sellerId, cardId, ...slab, grade: '9' });
  await inventory.addItem({ sellerId: other.sellerId, cardId, ...slab, saleState: 'sold' });
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
  let seen = '';
  for (const [index, id] of [...mine, ...mine, ...mine].entries()) {
    seen = await addBid({ cardId: id, createdAt: ago(index * 4 + 2) });
  }
  const over = { status: 'withdrawn', endedBecause: 'by_bidder', endedAt: ago(5) } as const;
  // One of them is over by now, but everyone sees it until the next full hour. A lower number would say so.
  await inventory.db
    .update(bids)
    .set({ ...over, endedAt: new Date(Date.now() + HOUR) }) // surely after the last full hour
    .where(eq(bids.id, seen));
  const untold = [
    await addBid({ cardId, ...over, createdAt: ago(9) }),
    await addBid({ cardId, expiresAt: ago(1), createdAt: ago(9) }), // nobody has written that down
    await addBid({ cardId, createdAt: new Date() }), // nobody can see it yet
  ];

  const worker = await startWorker({
    database: database.config,
    logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: false }),
    reportError: () => {},
    graders: [],
    notifiers: [],
    payments: createFakePayments().provider,
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  });
  await sendTestJob(database, 'bids.tell', {});
  await expect
    .poll(() => newsOf(shop.ownerId, staff, other.ownerId), { timeout: 8_000 })
    .toEqual([6, 6, 0]);
  await worker.stop(1_000);
  await Promise.all([tellNow(), tellNow()]);
  expect(await newsOf(shop.ownerId, staff, other.ownerId)).toEqual([6, 6, 0]);
  // One row for each person, that opens the list of this seller and says nothing else.
  const rows = await db.select().from(notifications);
  const { sellerId } = shop;
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    kind: 'bid_received',
    sellerId,
    groupId: sellerId,
    refId: sellerId,
  });
  const told = await db.select().from(bids).where(isNotNull(bids.toldAt));
  expect(told.filter(({ id }) => untold.includes(id))).toEqual([]);
}, 20_000);

it('tells the owner about a bid of their staff like any other, and not the bidder', async () => {
  const { ownerId, sellerId, addStaff } = await addShop();
  const [bidder, colleague] = [await addStaff(), await addStaff()];
  const cardId = await addCard();
  await inventory.addItem({ sellerId, cardId, ...slab });
  await addBid({ cardId, buyerId: bidder });
  await tellNow();
  expect(await newsOf(ownerId, colleague, bidder)).toEqual([1, 1, 0]);
  await addBid({ cardId });
  await tellNow();
  expect(await newsOf(ownerId, colleague, bidder)).toEqual([2, 2, 1]);
});

it('counts what the list of the seller shows: the bid of a suspended person only without a name', async () => {
  const { ownerId, sellerId } = await addShop();
  const cardId = await addCard();
  await inventory.addItem({ sellerId, cardId, ...slab });
  const [named, hidden] = [await addPerson(), await addPerson()];
  // Both were suspended after the last full hour.
  const endedAt = new Date(Date.now() + HOUR);
  const ended = { cardId, status: 'expired', endedBecause: 'suspended', endedAt } as const;
  await addBid({ ...ended, buyerId: named, isAnonymous: false });
  await addBid({ ...ended, buyerId: hidden });
  await addBid({ cardId, isAnonymous: false });
  const isEither = inArray(users.id, [named, hidden]);
  await inventory.db.update(users).set({ status: 'suspended' }).where(isEither);
  await tellNow();
  expect(await newsOf(ownerId)).toEqual([2]);
  // Nobody hears of it later either.
  await inventory.db.update(users).set({ status: 'active' }).where(isEither);
  await tellNow();
  expect(await newsOf(ownerId)).toEqual([2]);
});

it('tells about a box too', async () => {
  const [{ ownerId, sellerId }, sealedProductId] = [await addShop(), randomUUID()];
  await inventory.db.insert(sealedProducts).values({
    id: sealedProductId,
    upc: '00887521117253',
    sport: 'baseball',
    brand: 'Topps',
    year: '2024',
    name: 'Series 1',
    boxType: 'hobby_box',
    source: 'test list',
    searchWords: [],
  });
  const box = { cardId: null, grader: null, grade: null, sealedProductId };
  await inventory.addItem({ ...box, sellerId });
  await addBid(box);
  await tellNow();
  expect(await newsOf(ownerId)).toEqual([1]);
});

it('waits for the full hour, and leaves a bid that someone is changing for the next time', async () => {
  const { ownerId, sellerId } = await addShop();
  const cardId = await addCard();
  await inventory.addItem({ sellerId, cardId, ...slab });
  const [fresh, busy] = [await addBid({ cardId, createdAt: new Date() }), await addBid({ cardId })];
  await inventory.db.transaction(async (tx) => {
    await tx.select().from(bids).where(eq(bids.id, busy)).for('update');
    await tellNow();
    expect(await newsOf(ownerId)).toEqual([0]);
  });
  await tellNow();
  expect(await newsOf(ownerId)).toEqual([1]);
  const before = new Date(Date.now() - HOUR);
  await inventory.db.update(bids).set({ createdAt: before }).where(eq(bids.id, fresh));
  await tellNow();
  expect(await newsOf(ownerId)).toEqual([2]);
});

it('works in batches, and stops between two when the worker stops', async () => {
  const { ownerId, sellerId } = await addShop();
  const cardId = await addCard();
  await inventory.addItem({ sellerId, cardId, ...slab });
  await addBid({ cardId, amountCents: 777 });
  await inventory.database.query(
    `with people as (
      insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
      select gen_random_uuid(), 'crowd_' || n, 'Someone', 18, now() from generate_series(1, 1200) n
      returning id)
    insert into app.bids (buyer_id, card_id, grader, grade, title, amount_cents, is_anonymous,
      payment_method_ref, created_at, expires_at)
    select people.id, card_id, grader, grade, title, 777, true, payment_method_ref, created_at, expires_at
    from people, app.bids where amount_cents = 777`,
  );
  const countTold = () =>
    inventory.db.$count(bids, and(eq(bids.amountCents, 777), isNotNull(bids.toldAt)));
  const stopping = new AbortController();
  const running = tellSellers(inventory.pool, stopping.signal);
  stopping.abort();
  await running;
  expect([await countTold(), await newsOf(ownerId)]).toEqual([500, [500]]);
  await tellNow();
  expect([await countTold(), await newsOf(ownerId)]).toEqual([1_201, [1_201]]);
});
