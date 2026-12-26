import { cardJoins, cards, createPool, items, wantItems, withTransaction } from '@app/db';
import { type CardIdentity, cardIdentityKey } from '@app/domain';
import { eq, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { againIfJoined } from '../src/catalog.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, times } from './test-deals.ts';

// What others ask for at the moment when an admin joins a card to another one.

let api: TestApi;
let admin: Person;
let pool: Pool;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { connections: 20 });
  admin = await api.addPerson({}, { isAdmin: true });
  pool = createPool(api.database.config, { applicationName: 'other', onConnectionError: () => {} });
});
beforeEach(() => api.reportError.mockClear());
afterAll(async () => {
  await pool.end();
  await api.close();
});

let count = 0;
/** Of a set that no other test uses. */
const nextCard = (): CardIdentity => ({
  sport: 'golf',
  brand: 'Upper Deck',
  year: '2001',
  setName: `Set ${(count += 1)}`,
  insertName: '',
  cardNumber: '1',
  variation: '',
  parallel: '',
  player: 'Tiger Woods',
});
const post = (who: Person, path: string, body: Record<string, unknown> | string) =>
  api.call(who, 'POST', `/v1${path}`, body);
const join = (cardId: string, intoCardId: string) =>
  post(admin, `/admin/cards/${cardId}/join`, { intoCardId });
const addCard = (card: CardIdentity, source = 'test list') =>
  api.addCard({ ...card, source, identityKey: cardIdentityKey(card) });
/** Two cards of the catalog that are the same, and an item with the wrong one, which a seller has typed in. */
async function addPair(visibility: 'live' | 'private' = 'live') {
  const [old, right] = [nextCard(), nextCard()];
  const [oldId, rightId] = [await addCard(old, 'seller'), await addCard(right)];
  const sellerId = await api.addSeller(await api.addPerson());
  await api.addItem(sellerId, { cardId: oldId, visibility });
  return { old, right, oldId, rightId };
}
type Pair = Awaited<ReturnType<typeof addPair>>;
/** For which of the two each person looks. */
const wantsOf = async ({ old, right }: Pair) => {
  const names = new Map([
    [cardIdentityKey(old), 'old'],
    [cardIdentityKey(right), 'right'],
  ]);
  const wants = await api.db
    .select()
    .from(wantItems)
    .where(inArray(wantItems.productKey, [...names.keys()]));
  return wants.map(({ userId, productKey, card }) => ({
    userId,
    wants: names.get(productKey),
    isSaid: cardIdentityKey(card) === productKey,
  }));
};

const isWaiting = sql`datname = current_database() and wait_event_type = 'Lock'`;
const waitFor = (waiting: number) =>
  expect
    .poll(
      async () =>
        (await api.db.execute(sql`select from pg_stat_activity where ${isWaiting}`)).rows.length,
      { interval: 5, timeout: 5_000 },
    )
    .toBe(waiting);

/**
 * Sends requests while the join of a pair is being saved: it has both cards, and waits for somebody who is changing
 * a want at this moment. All of them have to wait for one of the cards.
 */
async function duringJoin(
  { old, oldId, rightId }: Pair,
  requests: (() => ReturnType<typeof post>)[],
) {
  const { id: userId } = await api.addPerson();
  const want = { userId, card: old, productKey: cardIdentityKey(old), copy: 'any' as const };
  await api.db.insert(wantItems).values(want);
  const { joining, answers } = await withTransaction(pool, async (tx) => {
    await tx.select().from(wantItems).where(eq(wantItems.userId, userId)).for('update');
    const waits = { joining: join(oldId, rightId), answers: [] as ReturnType<typeof post>[] };
    await waitFor(1);
    waits.answers = requests.map((send) => send());
    await waitFor(1 + requests.length);
    return waits;
  });
  expect(codeOf(await joining)).toBe('200');
  return Promise.all(answers);
}

describe('while a join is being saved', () => {
  it('a want for either card, by its id or as typed, is for the other card', async () => {
    const pair = await addPair();
    const { old, right, oldId, rightId } = pair;
    const people = await times(4, () => api.addPerson());
    const bodies = [{ cardId: oldId }, { card: old }, { cardId: rightId }, { card: right }];
    const answers = await duringJoin(
      pair,
      people.map((who, index) => () => post(who, '/wants', bodies[index] ?? {})),
    );
    for (const answer of answers) {
      expect(codeOf(answer)).toBe('201');
      expect(answer.json()).toMatchObject({ card: right, cardId: rightId });
    }
    // The same again finds them, now that it is saved.
    for (const [index, who] of people.entries()) {
      expect(codeOf(await post(who, '/wants', bodies[index] ?? {}))).toBe('200');
    }
    const wants = await wantsOf(pair);
    expect(wants).toHaveLength(5);
    for (const want of wants) expect(want).toMatchObject({ wants: 'right', isSaid: true });
  });

  it('a want as typed goes along when nobody can see the card at the moment', async () => {
    const pair = await addPair('private');
    const { old, oldId, rightId } = pair;
    const [who, other] = [await api.addPerson(), await api.addPerson()];
    // Nobody learns that we know such a card.
    expect(codeOf(await post(other, '/wants', { cardId: oldId }))).toBe('404 not_found');
    const typed = { card: { ...old, player: 'Annika Sorenstam' } };
    expect((await post(other, '/wants', typed)).json()).toMatchObject({ ...typed, cardId: null });
    const [answer] = await duringJoin(pair, [() => post(who, '/wants', { card: old })]);
    expect(answer?.json()).toMatchObject({ cardId: rightId });
  });

  it('a card is looked for again when the other one goes to a third one just then', async () => {
    // Between two real joins there is hardly ever time for it: see the last test.
    const third = await addCard(nextCard());
    const [card] = await api.db.select().from(cards).where(eq(cards.id, third));
    const answers = [undefined, undefined, card];
    expect(await againIfJoined(async () => answers.shift())).toBe(card);
  });

  it('an item with the old id gets the other card, alone and in a file', async () => {
    const pair = await addPair();
    const { oldId, rightId } = pair;
    const [one, two] = [await api.addPerson(), await api.addPerson()];
    const sellers = [await api.addSeller(one), await api.addSeller(two)];
    const csv = `Sport,Card ID,Price\ngolf,${rightId},5\ngolf,${oldId},5\n`;
    const [added, imported] = await duringJoin(pair, [
      () => post(one, '/items', { cardId: oldId }),
      () => post(two, '/items/import', csv),
    ]);
    expect(added?.json()).toMatchObject({ card: { id: rightId } });
    expect(imported?.json()).toMatchObject({ imported: 2 });
    const saved = await api.db.select().from(items).where(inArray(items.sellerId, sellers));
    expect(saved.map(({ cardId }) => cardId)).toEqual([rightId, rightId, rightId]);
  });
});

describe('joins next to people who begin to look for the cards', () => {
  const isGood = (code: string) => code === '200' || code === '201';

  it('leave no want for the old card in 100 rounds, and nobody has two for the other one', async () => {
    const [both, byId, typed] = [
      await api.addPerson(),
      await api.addPerson(),
      await api.addPerson(),
    ];
    for (let round = 0; round < 100; round += 1) {
      const pair = await addPair();
      const { old, oldId, rightId } = pair;
      expect(codeOf(await post(both, '/wants', { cardId: oldId }))).toBe('201');
      const [joined, ...added] = await Promise.all([
        join(oldId, rightId),
        post(both, '/wants', { cardId: rightId }), // the other one becomes the same
        post(byId, '/wants', { cardId: oldId }),
        post(typed, '/wants', { card: old }),
      ]);
      expect([round, codeOf(joined)]).toEqual([round, '200']);
      expect(added.map(codeOf).filter((code) => !isGood(code))).toEqual([]);
      const wants = await wantsOf(pair);
      expect(wants.map((want) => want.wants)).toEqual(['right', 'right', 'right']);
      expect(new Set(wants.map(({ userId }) => userId)).size).toBe(3);
    }
    expect(api.reportError).not.toHaveBeenCalled();
  }, 60_000);

  it('leave none either when the other card goes to a third one just then', async () => {
    const people = await times(4, () => api.addPerson());
    for (let round = 0; round < 50; round += 1) {
      const { old, right, oldId, rightId } = await addPair();
      const third = await addCard(nextCard());
      const bodies = [{ cardId: oldId }, { card: old }, { cardId: rightId }, { card: right }];
      const [, second, ...added] = await Promise.all([
        join(oldId, rightId), // or there is nothing left to join it to
        join(rightId, third),
        ...people.map((who, index) => post(who, '/wants', bodies[index] ?? {})),
      ]);
      expect([round, codeOf(second)]).toEqual([round, '200']);
      expect(added.map(codeOf).filter((code) => !isGood(code))).toEqual([]);
    }
    const mine = people.map(({ id }) => id);
    const left = await api.db
      .select()
      .from(wantItems)
      .innerJoin(cardJoins, eq(cardJoins.identityKey, wantItems.productKey))
      .where(inArray(wantItems.userId, mine));
    expect(left).toEqual([]);
    expect(api.reportError).not.toHaveBeenCalled();
  }, 60_000);
});
