import { randomUUID } from 'node:crypto';

import { type News, NEWS_KINDS } from '@app/domain';
import { asc, eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import {
  createDatabase,
  createPool,
  type Database,
  notifications,
  sellerAccounts,
  sellerMembers,
  tell,
  users,
  withTransaction,
} from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

let database: TestDatabase;
let pool: Pool;
let db: Database;
const [ownerId, staffId, buyerId] = [randomUUID(), randomUUID(), randomUUID()];
const sellerId = randomUUID();
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  pool = createPool(
    { ...database.config, poolMax: 20 },
    { applicationName: 'test', onConnectionError: () => {} },
  );
  db = createDatabase(pool);
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  for (const [id, handle] of [
    [ownerId, 'the_owner'],
    [staffId, 'the_staff'],
    [buyerId, 'the_buyer'],
  ] as const) {
    await db.insert(users).values({ id, handle, displayName: handle, ...age });
  }
  await db.insert(sellerAccounts).values({ id: sellerId, ownerUserId: ownerId });
  await db.insert(sellerMembers).values([
    { sellerId, userId: ownerId, role: 'owner' },
    { sellerId, userId: staffId, role: 'staff' },
  ]);
});
beforeEach(() => db.delete(notifications));
afterAll(async () => {
  await pool.end();
  await database.drop();
});

const say = (...news: News[]) => withTransaction(pool, (tx) => tell(tx, news));
const read = (userId: string) =>
  db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(asc(notifications.createdAt), asc(notifications.kind));
const offer = (groupId: string, refId = randomUUID()): News => ({
  kind: 'offer_received',
  groupId,
  refId,
  by: buyerId,
  to: 'seller',
  sellerId,
});
const message = (groupId: string): News => ({
  kind: 'message_received',
  groupId,
  refId: groupId,
  by: ownerId,
  to: 'person',
  userId: buyerId,
});

describe('news', () => {
  it('is one row for each reader, and unread news about one thing is added up', async () => {
    const [item, other, last] = [randomUUID(), randomUUID(), randomUUID()];
    await say(offer(item));
    await say(offer(item), offer(other));
    await say(offer(item, last));
    for (const userId of [ownerId, staffId]) {
      const rows = await read(userId);
      const seen = rows.map(({ groupId, count, sellerId: of }) => [groupId, count, of]);
      expect(seen).toHaveLength(2);
      expect(seen).toEqual(
        expect.arrayContaining([
          [item, 3, sellerId],
          [other, 1, sellerId],
        ]),
      );
      expect(rows.find(({ groupId }) => groupId === item)?.refId).toBe(last);
    }
    expect(await read(buyerId)).toEqual([]);
  });

  it('begins again once it was read', async () => {
    const thread = randomUUID();
    await say(message(thread));
    await say(message(thread));
    await db.update(notifications).set({ readAt: new Date(), sendAt: null });
    await say(message(thread));
    expect((await read(buyerId)).map(({ count, readAt }) => [count, readAt === null])).toEqual([
      [2, false],
      [1, true],
    ]);
  });

  it('exists only when the change does', async () => {
    const failed = withTransaction(pool, async (tx) => {
      await tell(tx, message(randomUUID()));
      throw new Error('no');
    });
    await expect(failed).rejects.toThrow('no');
    expect(await db.$count(notifications)).toBe(0);
    await say(); // nothing to say is nothing to write
    expect(await db.$count(notifications)).toBe(0);
  });

  it('takes every kind', async () => {
    const groupId = randomUUID();
    const all = NEWS_KINDS.map((kind): News => ({ ...message(groupId), kind }) as News);
    await say(...all);
    expect(await db.$count(notifications)).toBe(NEWS_KINDS.length);
  });
});

describe('news for a phone', () => {
  const waitFor = async () => {
    const [row] = await read(buyerId);
    return row?.sendAt === null || row === undefined
      ? null
      : Math.max(0, Math.round((row.sendAt.getTime() - Date.now()) / 60_000));
  };
  const markSent = () => db.update(notifications).set({ sendAt: null, sentAt: new Date() });

  it('goes at once, and again a little later while it is still unread', async () => {
    const thread = randomUUID();
    await say(message(thread));
    expect(await waitFor()).toBe(0);
    await markSent();
    await say(message(thread));
    expect(await waitFor()).toBe(15);
    await say(message(thread)); // the time of the first one stays
    expect(await waitFor()).toBe(15);
  });

  it('goes at most once a day when it is only an alert, and never when nobody has to act', async () => {
    const alert = { ...message(buyerId), kind: 'want_offered', by: null } as const;
    await say(alert);
    expect(await waitFor()).toBe(0);
    await markSent();
    await say(alert);
    expect(await waitFor()).toBe(24 * 60);
    await db.delete(notifications);
    await say({ ...message(randomUUID()), kind: 'sale_completed' });
    expect(await waitFor()).toBeNull();
  });
});

it('never waits in a circle, whatever many people write at once', async () => {
  const things = Array.from({ length: 6 }, () => randomUUID());
  const pick = () => things[Math.floor(Math.random() * things.length)] ?? '';
  let said = 0;
  const writers = Array.from({ length: 200 }, () => {
    const news = Array.from({ length: 5 }, () => [offer(pick()), message(pick())]).flat();
    said += 5;
    return say(...news);
  });
  await Promise.all(writers);
  for (const userId of [ownerId, staffId, buyerId]) {
    const rows = await read(userId);
    expect(rows.reduce((sum, { count }) => sum + count, 0)).toBe(said);
  }
});
