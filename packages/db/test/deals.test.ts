import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import {
  auditLog,
  closeOffers,
  createDatabase,
  createPool,
  type Database,
  isHeld,
  items,
  lockItem,
  lockItems,
  notifications,
  offers,
  offerStatus,
  reservations,
  saleStateNow,
  sellerAccounts,
  settleDue,
  users,
  withTransaction,
} from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

let database: TestDatabase;
let pool: Pool;
let db: Database;
let sellerId: string;
let buyerId: string;
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  pool = createPool(database.config, { applicationName: 'test', onConnectionError: () => {} });
  db = createDatabase(pool);
  const addUser = async (handle: string) => {
    const id = randomUUID();
    const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
    await db.insert(users).values({ id, handle, displayName: handle, ...age });
    return id;
  };
  sellerId = randomUUID();
  await db
    .insert(sellerAccounts)
    .values({ id: sellerId, ownerUserId: await addUser('the_seller') });
  buyerId = await addUser('the_buyer');
});
afterAll(async () => {
  await pool.end();
  await database.drop();
});

const minutes = (count: number) => new Date(Date.now() + count * 60_000);

/** An item with an accepted offer whose hold ends then, and one more open offer of someone else. */
async function addHeldItem(holdEnds: Date | null, offerEnds = holdEnds ?? minutes(5)) {
  const [item] = await db
    .insert(items)
    .values({ sellerId, saleState: 'reserved', certNumber: '1', grader: 'PSA' })
    .returning();
  if (item === undefined) throw new Error('No item');
  const terms = { itemId: item.id, sellerId, itemTitle: 'A card', channel: 'booth' } as const;
  const other = randomUUID();
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  const handle = `u_${other.slice(0, 8)}`;
  await db.insert(users).values({ id: other, handle, displayName: 'Other', ...age });
  const [accepted, open] = await db
    .insert(offers)
    .values([
      {
        ...terms,
        buyerId,
        madeBy: 'buyer',
        amountCents: 100,
        status: 'accepted',
        expiresAt: minutes(1),
      },
      { ...terms, buyerId: other, madeBy: 'buyer', amountCents: 100, expiresAt: offerEnds },
    ])
    .returning();
  if (accepted === undefined || open === undefined) throw new Error('No offers');
  await db
    .insert(reservations)
    .values({ itemId: item.id, buyerId, offerId: accepted.id, expiresAt: holdEnds });
  return { itemId: item.id, openId: open.id };
}

const look = async (itemId: string) => {
  const [now] = await db
    .select({ stored: items.saleState, now: saleStateNow, held: isHeld, version: items.version })
    .from(items)
    .where(eq(items.id, itemId));
  return now;
};

describe('a hold and an offer', () => {
  it('are over when the time is up, before anything has written it down', async () => {
    const { itemId, openId } = await addHeldItem(minutes(-1));
    expect(await look(itemId)).toEqual({
      stored: 'reserved',
      now: 'available',
      held: false,
      version: 1,
    });
    const [offer] = await db
      .select({ status: offerStatus })
      .from(offers)
      .where(eq(offers.id, openId));
    expect(offer?.status).toBe('expired');
  });

  it('are not over before that, and never without an end', async () => {
    for (const end of [minutes(1), null]) {
      const { itemId, openId } = await addHeldItem(end);
      expect(await look(itemId)).toMatchObject({ now: 'reserved', held: true });
      await withTransaction(pool, async (tx) => {
        expect((await lockItem(tx, itemId))?.saleState).toBe('reserved');
      });
      const [offer] = await db
        .select({ status: offerStatus })
        .from(offers)
        .where(eq(offers.id, openId));
      expect(offer?.status).toBe('open');
    }
  });

  it('are written down by whoever locks the item, once and without a new version', async () => {
    const { itemId, openId } = await addHeldItem(minutes(-1));
    for (let round = 0; round < 2; round += 1) {
      await withTransaction(pool, async (tx) => {
        expect((await lockItem(tx, itemId))?.saleState).toBe('available');
      });
    }
    expect(await look(itemId)).toEqual({
      stored: 'available',
      now: 'available',
      held: false,
      version: 1,
    });
    const [hold] = await db.select().from(reservations).where(eq(reservations.itemId, itemId));
    expect(hold?.releaseReason).toBe('expired');
    const [offer] = await db.select().from(offers).where(eq(offers.id, openId));
    expect(offer).toMatchObject({ status: 'expired', expiredBecause: 'time' });
    const entries = await db
      .select({ action: auditLog.action, actorId: auditLog.actorId })
      .from(auditLog)
      .where(inArray(auditLog.entityId, [itemId, openId]))
      .orderBy(asc(auditLog.action));
    expect(entries).toEqual([
      { action: 'item.released', actorId: null },
      { action: 'offer.expired', actorId: null },
    ]);
    // Once, although two transactions have looked.
    const news = await db
      .select({ kind: notifications.kind, count: notifications.count, refId: notifications.refId })
      .from(notifications)
      .where(eq(notifications.groupId, itemId))
      .orderBy(asc(notifications.kind));
    expect(news).toEqual([
      { kind: 'hold_ended', count: 1, refId: hold?.offerId },
      { kind: 'offer_ended', count: 1, refId: openId },
    ]);
  });

  it('are written down by a job that never waits for anyone', async () => {
    const [busy, free] = [await addHeldItem(minutes(-1)), await addHeldItem(minutes(-1))];
    const settleAll = async () => {
      while ((await withTransaction(pool, (tx) => settleDue(tx, 1))) > 0);
    };
    await withTransaction(pool, async (tx) => {
      await tx.select().from(items).where(eq(items.id, busy.itemId)).for('update');
      await Promise.all([settleAll(), settleAll(), settleAll()]);
      expect((await look(free.itemId))?.stored).toBe('available');
      expect((await look(busy.itemId))?.stored).toBe('reserved');
    });
    await settleAll();
    expect((await look(busy.itemId))?.stored).toBe('available');
    const written = and(eq(auditLog.entityId, free.itemId), eq(auditLog.action, 'item.released'));
    expect(await db.$count(auditLog, written)).toBe(1);
  });
});

it('gives several items as they are after the wait, and only those that were asked for', async () => {
  const [over, held] = [await addHeldItem(minutes(-1)), await addHeldItem(minutes(5))];
  await withTransaction(pool, async (tx) => {
    const locked = await lockItems(tx, inArray(items.id, [held.itemId, over.itemId]));
    const states = new Map(locked.map((item) => [item.id, item.saleState]));
    expect(states).toEqual(
      new Map([
        [over.itemId, 'available'],
        [held.itemId, 'reserved'],
      ]),
    );
  });
});

it('closes only open offers, and says why', async () => {
  const { itemId, openId } = await addHeldItem(minutes(5));
  await withTransaction(pool, async (tx) => {
    await lockItem(tx, itemId);
    await closeOffers(tx, buyerId, eq(offers.itemId, itemId), 'sold');
  });
  const rows = await db.select().from(offers).where(eq(offers.itemId, itemId));
  expect(new Map(rows.map((row) => [row.status, row.expiredBecause]))).toEqual(
    new Map([
      ['accepted', null],
      ['expired', 'sold'],
    ]),
  );
  const [entry] = await db.select().from(auditLog).where(eq(auditLog.entityId, openId));
  expect(entry).toMatchObject({
    actorId: buyerId,
    after: { status: 'expired', expiredBecause: 'sold' },
  });
});

it('never lets an offer for a card that is only shown become one online, where a card is charged', async () => {
  const slab = { grader: 'PSA', certNumber: '1' } as const;
  const [item] = await db
    .insert(items)
    .values({ sellerId, ...slab })
    .returning();
  const terms = {
    itemId: item?.id ?? '',
    sellerId,
    buyerId,
    madeBy: 'buyer',
    itemTitle: 'A card',
    amountCents: 100,
    expiresAt: minutes(5),
    inCollection: true,
  } as const;
  const online = { channel: 'online', shippingPaidBy: 'seller', paymentMethodRef: 'pm' } as const;
  const isRefused = { cause: { constraint: 'offers_collection_check' } };
  await expect(db.insert(offers).values({ ...terms, ...online })).rejects.toMatchObject(isRefused);
  const [made] = await db
    .insert(offers)
    .values({ ...terms, channel: 'booth' })
    .returning();
  const isThis = eq(offers.id, made?.id ?? '');
  await expect(db.update(offers).set(online).where(isThis)).rejects.toMatchObject(isRefused);
});

it('closes thousands of offers at once', async () => {
  const count = 11_000; // with six values each, more than Postgres takes in one statement
  const numbers = sql`generate_series(1, ${count}::int) n`;
  await db.execute(sql`
    insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
    select md5('many' || n)::uuid, 'many_' || n, 'Many', 18, now() from ${numbers}`);
  const { itemId } = await addHeldItem(minutes(5));
  await db.execute(sql`
    insert into app.offers (item_id, seller_id, buyer_id, made_by, item_title, channel, amount_cents, expires_at)
    select ${itemId}, ${sellerId}, md5('many' || n)::uuid, 'buyer', 'A card', 'booth', 100, now() + interval '1 hour'
    from ${numbers}`);
  await withTransaction(pool, async (tx) => {
    await lockItem(tx, itemId);
    await closeOffers(tx, buyerId, eq(offers.itemId, itemId), 'unavailable');
  });
  const closed = and(eq(offers.itemId, itemId), eq(offers.expiredBecause, 'unavailable'));
  const ids = db.select({ id: offers.id }).from(offers).where(closed);
  expect(await db.$count(auditLog, inArray(auditLog.entityId, ids))).toBe(count + 1);
  expect(await db.$count(notifications, eq(notifications.groupId, itemId))).toBe(count + 1);
});
