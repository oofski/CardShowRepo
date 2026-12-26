import { randomUUID } from 'node:crypto';

import { eq, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import {
  auditLog,
  bids,
  bidsShownAt,
  cards,
  closeBidsFor,
  createDatabase,
  createPool,
  type Database,
  endBids,
  isBidOpen,
  isBidShown,
  notifications,
  settleBids,
  users,
  withTransaction,
} from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

let database: TestDatabase;
let pool: Pool;
let db: Database;
const cardId = randomUUID();
let people: string[];
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  pool = createPool(database.config, { applicationName: 'test', onConnectionError: () => {} });
  db = createDatabase(pool);
  people = Array.from({ length: 12 }, () => randomUUID());
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  await db.insert(users).values(
    people.map((id, index) => ({
      id,
      handle: `bidder_${index}`,
      displayName: 'Someone',
      ...age,
    })),
  );
  await db.insert(cards).values({
    id: cardId,
    identityKey: 'a card',
    sport: 'baseball',
    brand: 'Topps',
    year: '2011',
    setName: 'Update',
    insertName: '',
    cardNumber: 'US175',
    variation: '',
    parallel: '',
    player: 'Mike Trout',
    source: 'test list',
    searchWords: [],
    extraWords: 0,
  });
});
beforeEach(async () => {
  await db.delete(bids);
  await db.delete(notifications);
  await database.query('delete from app.audit_log'); // the app cannot
});
afterAll(async () => {
  await pool.end();
  await database.drop();
});

const minutes = (count: number) => new Date(Date.now() + count * 60_000);
type Bid = typeof bids.$inferInsert;
async function addBid(person: number, values: Partial<Bid> = {}): Promise<string> {
  const id = randomUUID();
  await db.insert(bids).values({
    id,
    buyerId: people[person] ?? '',
    cardId,
    grader: 'PSA',
    grade: '10',
    title: 'A card',
    amountCents: 10_000,
    isAnonymous: true,
    paymentMethodRef: 'pm_1',
    expiresAt: minutes(60),
    ...values,
  });
  return id;
}
const stateOf = async (id: string) => {
  const [bid] = await db.select().from(bids).where(eq(bids.id, id));
  return [bid?.status, bid?.endedBecause, bid?.endedAt !== null];
};
const told = async () =>
  (await db.select().from(notifications)).map(({ userId, kind, refId }) => [userId, kind, refId]);

describe('ending bids', () => {
  it('ends only open ones, writes the history, and tells people what they did not do', async () => {
    const [mine, other] = [await addBid(0), await addBid(1)];
    const isMine = eq(bids.id, mine);
    const [me = ''] = people;
    const end = { status: 'withdrawn', endedBecause: 'by_bidder' } as const;
    const run = () => withTransaction(pool, (tx) => endBids(tx, me, isMine, end));
    expect([await run(), await run()]).toEqual([[mine], []]);
    expect(await stateOf(mine)).toEqual(['withdrawn', 'by_bidder', true]);
    expect(await stateOf(other)).toEqual(['open', null, false]);
    expect(await db.select().from(auditLog)).toMatchObject([
      { actorId: me, action: 'bid.withdrawn', entity: 'bid', entityId: mine, after: end },
    ]);
    expect(await told()).toEqual([]);
  });

  it('ends all for a card that becomes another one, whoever made them', async () => {
    const ids = [await addBid(0), await addBid(1, { grade: '9' })];
    await withTransaction(pool, (tx) => closeBidsFor(tx, people[2] ?? '', { cardId }));
    for (const id of ids) expect(await stateOf(id)).toEqual(['expired', 'card_corrected', true]);
    const news = await told();
    expect(news).toHaveLength(2);
    expect(news).toEqual(
      expect.arrayContaining([
        [people[0], 'bid_ended', ids[0]],
        [people[1], 'bid_ended', ids[1]],
      ]),
    );
  });

  it('writes down the end of the time, waits for nobody, and does the rest later', async () => {
    const over = [
      await addBid(0, { expiresAt: minutes(-1) }),
      await addBid(1, { expiresAt: minutes(-1) }),
    ];
    const running = await addBid(2);
    const settle = (limit: number) => withTransaction(pool, (tx) => settleBids(tx, limit));
    await withTransaction(pool, async (tx) => {
      await tx
        .select()
        .from(bids)
        .where(eq(bids.id, over[0] ?? ''))
        .for('update');
      expect([await settle(10), await settle(10)]).toEqual([1, 0]);
    });
    expect([await settle(10), await settle(10)]).toEqual([1, 0]);
    for (const id of over) expect(await stateOf(id)).toEqual(['expired', 'time', true]);
    expect(await stateOf(running)).toEqual(['open', null, false]);
    expect(await told()).toHaveLength(2);
  });

  it('has one order, so all bids of a person and all for a card can end at once', async () => {
    for (let round = 0; round < 15; round += 1) {
      await db.delete(bids);
      const ids: string[] = [];
      for (const [index] of people.entries()) {
        for (const grade of ['10', '9', '8']) ids.push(await addBid(index, { grade }));
      }
      const end = { status: 'expired', endedBecause: 'suspended' } as const;
      const ended = await Promise.all([
        ...people.map((id) =>
          withTransaction(pool, (tx) => endBids(tx, null, eq(bids.buyerId, id), end)),
        ),
        ...[1, 2, 3].map(() =>
          withTransaction(pool, (tx) => closeBidsFor(tx, people[0] ?? '', { cardId })),
        ),
      ]);
      expect(ended.flat().toSorted()).toEqual(ids.toSorted()); // each of them once
    }
  });
});

describe('what everyone sees', () => {
  it('is how the bids were at the last full hour', async () => {
    const [clock] = await db
      .select({ at: bidsShownAt.mapWith(bids.createdAt) })
      .from(users)
      .limit(1);
    const hour = clock?.at ?? new Date(0);
    expect([hour.getUTCMinutes(), hour.getUTCSeconds(), hour.getMilliseconds()]).toEqual([0, 0, 0]);
    const from = (seconds: number) => new Date(hour.getTime() + seconds * 1_000);
    const ended = { status: 'withdrawn', endedBecause: 'by_bidder' } as const;
    const cases = {
      'made before': { createdAt: from(-1) },
      'made after': { createdAt: from(1) },
      'ended before': { createdAt: from(-9), ...ended, endedAt: from(-1) },
      'ended after': { createdAt: from(-9), ...ended, endedAt: from(1) },
      'over before, and nobody has written it down': { createdAt: from(-9), expiresAt: from(-1) },
      'over after': { createdAt: from(-9), expiresAt: from(1) },
    };
    const names = new Map<string, string>();
    for (const [index, [name, values]] of Object.entries(cases).entries()) {
      names.set(await addBid(index, values), name);
    }
    const shown = await db.select({ id: bids.id }).from(bids).where(isBidShown);
    expect(shown.map(({ id }) => names.get(id) ?? id).toSorted()).toEqual([
      'ended after',
      'made before',
      'over after',
    ]);
    // What someone can do with a bid does not wait for the hour.
    const open = await db
      .select({ id: bids.id })
      .from(bids)
      .where(sql`${inArray(bids.id, [...names.keys()])} and ${isBidOpen}`);
    expect(open.map(({ id }) => names.get(id))).toEqual(
      expect.arrayContaining(['made after', 'made before']),
    );
    expect(open.map(({ id }) => names.get(id))).not.toContain('ended after');
  });
});
