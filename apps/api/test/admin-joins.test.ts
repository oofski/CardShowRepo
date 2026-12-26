import { setTimeout } from 'node:timers/promises';

import {
  cardJoins,
  cards,
  createPool,
  items,
  rememberMatches,
  type Transaction,
  wantItems,
  withTransaction,
} from '@app/db';
import { type CardIdentity, cardIdentityKey } from '@app/domain';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { againIfJoined } from '../src/catalog.ts';
import { LOCAL, type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, times } from './test-deals.ts';

// What others ask for at the moment when an admin joins a card to another one, or when a card gets another name or
// another key.

let api: TestApi;
let admin: Person;
let pool: Pool;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), {
    connections: 20,
    // As with several processes: one of them runs only one import at a time.
    limits: {
      ...LOCAL.limits,
      importsAtOnce: { ...LOCAL.limits.importsAtOnce, places: 4, placesEach: 4 },
    },
  });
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
/** The old name was a mistake, unless oldNameExists says that there is a card with that name too. */
const join = (cardId: string, intoCardId: string, oldNameExists = false) =>
  post(admin, `/admin/cards/${cardId}/join`, { intoCardId, oldNameExists });
const correct = (cardId: string, card: CardIdentity, oldNameExists = false) =>
  api.call(admin, 'PATCH', `/v1/admin/cards/${cardId}`, { ...card, oldNameExists });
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
const wantsBy = ({ id }: Person) =>
  api.db
    .select({ productKey: wantItems.productKey, card: wantItems.card })
    .from(wantItems)
    .where(eq(wantItems.userId, id));

const isWaiting = sql`datname = current_database() and wait_event_type = 'Lock'`;
const waitFor = (waiting: number) =>
  expect
    .poll(
      async () =>
        (await api.asOwner.execute(sql`select from pg_stat_activity where ${isWaiting}`)).rows
          .length,
      { interval: 5, timeout: 5_000 },
    )
    .toBe(waiting);

type Request = () => ReturnType<typeof post>;
/** Sends requests, one after the other, that all have to wait for this transaction or for each other. */
async function inOrder(hold: (tx: Transaction) => Promise<unknown>, requests: Request[]) {
  const answers = await withTransaction(pool, async (tx) => {
    await hold(tx);
    const waiting: ReturnType<typeof post>[] = [];
    for (const send of requests) {
      waiting.push(send());
      await waitFor(waiting.length);
    }
    return { waiting }; // and not the promises alone, which would be awaited in here
  });
  return Promise.all(answers.waiting);
}
/**
 * Sends requests while a change of a card is being saved: it has the card, and waits for somebody who holds the
 * listings and a want for it at this moment. All of them have to wait for the change.
 */
async function during(old: CardIdentity, change: Request, requests: Request[]) {
  const { id: userId } = await api.addPerson();
  const want = { userId, card: old, productKey: cardIdentityKey(old), copy: 'any' as const };
  await api.db.insert(wantItems).values(want);
  const isTheirs = eq(wantItems.userId, userId);
  const [changed, ...answers] = await inOrder(
    async (tx) => {
      await tx.execute(sql`lock table app.listings in share mode`);
      await tx.select().from(wantItems).where(isTheirs).for('update');
    },
    [change, ...requests],
  );
  expect(changed && codeOf(changed)).toBe('200');
  return answers;
}
const duringJoin = ({ old, oldId, rightId }: Pair, requests: Request[]) =>
  during(old, () => join(oldId, rightId), requests);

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

  it('the old name is that of another card, and the old id is not, when there are two', async () => {
    const pair = await addPair();
    const { old, right, oldId, rightId } = pair;
    const [byId, typed, seller] = await times(3, () => api.addPerson());
    if (byId === undefined || typed === undefined || seller === undefined) throw new Error('None');
    await api.addSeller(seller);
    const [known, unknown, item] = await during(old, () => join(oldId, rightId, true), [
      () => post(byId, '/wants', { cardId: oldId }),
      () => post(typed, '/wants', { card: old }),
      () => post(seller, '/items', { card: old, ships: false }),
    ]);
    expect(known?.json()).toMatchObject({ card: right, cardId: rightId });
    expect(unknown?.json()).toMatchObject({ card: old, cardId: null });
    const { id: itemId, card } = item?.json<{ id: string; card: { id: string } }>() ?? {};
    expect([oldId, rightId, undefined]).not.toContain(card?.id);
    await post(seller, '/items/bulk', { itemIds: [itemId], visibility: 'live' });
    const again = await post(typed, '/wants', { card: old });
    expect(again.json()).toMatchObject({ card: old, cardId: card?.id });
    expect(await wantsBy(byId)).toEqual([{ productKey: cardIdentityKey(right), card: right }]);
    const left = (await wantsOf(pair)).filter((want) => want.userId !== byId.id);
    expect(left.map((want) => want.wants)).toEqual(['old', 'old']); // one was there before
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

it.each(['joins it to', 'gives it the name of'])(
  'a want that is saved while an admin %s another card of the list is that one',
  async (change) => {
    const { right, oldId, rightId } = await addPair();
    const isJoin = change === 'joins it to';
    const card = isJoin ? right : nextCard();
    const who = await api.addPerson();
    const { id } = (await post(who, '/wants', { card })).json<{ id: string }>();
    const { adding } = await withTransaction(pool, async (tx) => {
      // What fits is looked up in there, after the want was saved and before the answer is read.
      await tx.execute(sql`lock table app.blocks in access exclusive mode`);
      const request = post(who, '/wants', { cardId: oldId, maxPriceCents: 700 });
      await waitFor(1);
      expect(codeOf(await (isJoin ? join(oldId, rightId) : correct(oldId, card)))).toBe('200');
      return { adding: request }; // and not the promise alone, which would be awaited in here
    });
    const answer = await adding;
    expect(codeOf(answer)).toBe('200');
    expect(answer.json()).toMatchObject({ id, card, maxPriceCents: 700 });
    expect(await wantsBy(who)).toEqual([{ productKey: cardIdentityKey(card), card }]);
  },
);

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

  it('leave every want where it is in 50 rounds when there are two cards', async () => {
    const people = await times(3, () => api.addPerson());
    const [both, byId, typed] = people;
    if (both === undefined || byId === undefined || typed === undefined) throw new Error('None');
    /** Each of them is the first one now and then. */
    const soon = (request: Request) => setTimeout(Math.random() * 40).then(request);
    const seen = new Set<string | undefined>();
    for (let round = 0; round < 50; round += 1) {
      const pair = await addPair();
      const { old, oldId, rightId } = pair;
      expect(codeOf(await post(both, '/wants', { cardId: oldId }))).toBe('201');
      const answers = await Promise.all([
        soon(() => join(oldId, rightId, true)),
        post(both, '/wants', { cardId: rightId }),
        soon(() => post(byId, '/wants', { cardId: oldId })),
        soon(() => post(typed, '/wants', { card: old })),
      ]);
      expect([round, ...answers.map(codeOf)]).toEqual([round, '200', '201', '201', '201']);
      const wants = await wantsOf(pair);
      expect(wants).toHaveLength(4);
      const of = ({ id }: Person) =>
        wants.filter(({ userId }) => userId === id).map((want) => want.wants);
      expect([new Set(of(both)), of(typed)]).toEqual([new Set(['old', 'right']), ['old']]);
      // Whoever came first looks for the card as it was called then.
      seen.add(of(byId)[0]);
    }
    expect(seen).toEqual(new Set(['old', 'right']));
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

it('an item gets the old name of a card that an admin corrects twice, and none of the three fails', async () => {
  const [old, owner] = [nextCard(), await api.addPerson()];
  const [cardId, other] = [await addCard(old), await addCard(nextCard())];
  const sellerId = await api.addSeller(owner);
  const itemId = await api.addItem(sellerId, { cardId: other, visibility: 'live' });
  const change = () => correct(cardId, nextCard());
  const answers = await during(old, change, [
    () => api.call(owner, 'PATCH', `/v1/items/${itemId}`, { version: 1, card: old }),
    change,
  ]);
  expect(answers.map(codeOf)).toEqual(['200', '200']);
});

/** A card that a seller has typed in and shows, and somebody who looks for it. */
async function addTyped() {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  const old = nextCard();
  const cardId = await addCard(old, 'seller');
  const itemId = await api.addItem(sellerId, { cardId, visibility: 'live' });
  const fan = await api.addPerson();
  expect(codeOf(await post(fan, '/wants', { cardId }))).toBe('201');
  return { owner, sellerId, old, cardId, itemId, fan };
}
type Typed = Awaited<ReturnType<typeof addTyped>>;

type SavedCard = Pick<typeof wantItems.$inferSelect, 'productKey' | 'card'>;
interface Change {
  send: Request;
  /** What another person types who knows better. */
  right: CardIdentity;
  /** The card as a new want has it from then on, and what the wants that are there have. */
  is: SavedCard;
  becomes: SavedCard;
  /** What is said after it to somebody who types the right name, and to one who types the old one. */
  codes: string[];
}
/** The ways in which a card gets another name or key and is still there. */
const CHANGES: Record<string, (typed: Typed) => Change> = {
  'an admin corrects it': ({ cardId }) => {
    const right = { ...nextCard(), player: 'Eldrick Woods' };
    const is = { productKey: cardIdentityKey(right), card: right };
    return {
      send: () => correct(cardId, right),
      right,
      is,
      becomes: is,
      codes: ['200', '201'], // no card has the old name
    };
  },
  'an admin corrects it, and there is a card with the old name too': ({ old, cardId }) => {
    const right = { ...old, parallel: 'Gold' };
    return {
      send: () => correct(cardId, right, true),
      right,
      is: { productKey: cardIdentityKey(right), card: right },
      becomes: { productKey: cardIdentityKey(old), card: old },
      codes: ['201', '201'], // whoever looked for the old one looks for both now
    };
  },
  'its seller corrects it': ({ owner, old, itemId }) => {
    const right = { ...old, player: 'Eldrick Woods' };
    return {
      send: () => api.call(owner, 'PATCH', `/v1/items/${itemId}`, { version: 1, card: right }),
      right,
      is: { productKey: cardIdentityKey(old), card: right },
      // A seller changes no list of somebody else.
      becomes: { productKey: cardIdentityKey(old), card: old },
      codes: ['200', '409 other_player'],
    };
  },
  'a checklist takes its number': ({ old, cardId }) => {
    const right = { ...old, player: 'Annika Sorenstam' };
    const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${old.setName},1,${right.player}`;
    const is = { productKey: `${cardIdentityKey(old)}|${cardId}`, card: old };
    return {
      send: () => post(admin, '/admin/cards/import?source=List', csv),
      right,
      is,
      becomes: is,
      codes: ['201', '409 other_player'], // the new card of the list is another one
    };
  },
};

describe.each(Object.entries(CHANGES))('when %s', (_name, changeOf) => {
  const begin = async () => {
    const typed = await addTyped();
    return { ...typed, ...changeOf(typed) };
  };

  it.each(['cardId', 'card'])('a want by its %s that is being saved comes first', async (by) => {
    const { send, cardId, old, becomes } = await begin();
    const who = await api.addPerson();
    const body = by === 'cardId' ? { cardId } : { card: old };
    // It has the card, and nobody can save a want now.
    const hold = (tx: Transaction) => tx.execute(sql`lock table app.want_items in share mode`);
    const answers = await inOrder(hold, [() => post(who, '/wants', body), send]);
    expect(answers.map(codeOf)).toEqual(['201', '200']);
    expect(await wantsBy(who)).toEqual([becomes]);
  });

  it('a want that has to wait is for the card as it is then', async () => {
    const { send, cardId, old, right, is, codes, fan } = await begin();
    const [byId, typed] = [await api.addPerson(), await api.addPerson()];
    const answers = await during(old, send, [
      () => post(byId, '/wants', { cardId }),
      () => post(fan, '/wants', { card: right }),
      () => post(typed, '/wants', { card: old }),
    ]);
    expect(answers[0]?.json()).toMatchObject({ card: is.card, cardId });
    expect(await wantsBy(byId)).toEqual([is]);
    expect(await wantsBy(fan)).toContainEqual(is);
    expect(answers.slice(1).map(codeOf)).toEqual(codes);
  });

  const compete = async () => {
    const { send, cardId, itemId, old, right, is, becomes, fan } = await begin();
    const [byId, typed, changing] = [
      await api.addPerson(),
      await api.addPerson(),
      await api.addPerson(),
    ];
    const { id: wantId } = (await post(changing, '/wants', { cardId })).json<{ id: string }>();
    const [changed, added, cheaper, better, mistyped] = await Promise.all([
      send(),
      post(byId, '/wants', { cardId }),
      api.call(changing, 'PATCH', `/v1/wants/${wantId}`, { maxPriceCents: 100 }),
      post(fan, '/wants', { card: right }),
      post(typed, '/wants', { card: old }),
      // As the job of a listing does.
      withTransaction(pool, (tx) => rememberMatches(tx, eq(items.id, itemId))),
    ]);
    expect([changed, added, cheaper].map(codeOf)).toEqual(['200', '201', '200']);
    for (const code of [better, mistyped].map(codeOf)) {
      expect(['200', '201', '409 other_player']).toContain(code);
    }
    expect(await wantsBy(changing)).toEqual([becomes]);
    for (const who of [byId, fan]) {
      const keys = [is.productKey, becomes.productKey];
      const kept = (await wantsBy(who)).filter(({ productKey }) => keys.includes(productKey));
      expect(kept.length).toBeGreaterThan(0);
      for (const want of kept) expect([is, becomes]).toContainEqual(want); // the second one when they were first
    }
    // Whoever typed the old name after the change was asked, or named a card that is not in the catalog.
    const isKnown = mistyped.json<{ cardId?: string | null }>().cardId !== null;
    const key = isKnown ? becomes.productKey : cardIdentityKey(old);
    const keys = (await wantsBy(typed)).map(({ productKey }) => productKey);
    expect(keys).toEqual(codeOf(mistyped) === '201' ? [key] : []);
  };

  it('no want is for a card that is not there in 60 rounds, and nothing fails', async () => {
    for (let round = 0; round < 60; round += 4) await times(4, compete);
    expect(api.reportError).not.toHaveBeenCalled();
  }, 60_000);
});

describe('when a card next to the one of a list becomes the gold one, and there is a base card too', () => {
  const begin = async () => {
    const typed = await addTyped();
    const { old, cardId } = typed;
    const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${old.setName},1,Annika Sorenstam`;
    await post(admin, '/admin/cards/import?source=List', csv);
    const isListed = and(eq(cards.identityKey, cardIdentityKey(old)), isNull(cards.sellerId));
    const [listed] = await api.db.select().from(cards).where(isListed);
    return {
      ...typed,
      listed,
      turnGold: () => correct(cardId, { ...old, parallel: 'Gold' }, true),
    };
  };

  it('a want of the same person for the one of the list that is being saved comes first', async () => {
    const { old, fan, listed, turnGold } = await begin();
    // It has the card of the list, and nobody can save a want now.
    const hold = (tx: Transaction) => tx.execute(sql`lock table app.want_items in share mode`);
    const answers = await inOrder(hold, [
      () => post(fan, '/wants', { cardId: listed?.id }),
      turnGold,
    ]);
    expect(answers.map(codeOf)).toEqual(['201', '200']);
    const players = (await wantsBy(fan)).map(({ card }) => card.player);
    expect(players.toSorted()).toEqual(['Annika Sorenstam', old.player]);
    expect(api.reportError).not.toHaveBeenCalled();
  });

  it('nobody waits for a seller who corrects one with this number that only they see', async () => {
    const { old, fan, turnGold } = await begin();
    const sellerId = await api.addSeller(await api.addPerson());
    const own = await api.addCard({ ...old, identityKey: cardIdentityKey(old), sellerId });
    // To publish it, they wait for the catalog next, which the admin has.
    const answer = await withTransaction(pool, async (tx) => {
      await tx.select().from(cards).where(eq(cards.id, own)).for('update');
      return turnGold();
    });
    expect(codeOf(answer)).toBe('200');
    expect(await wantsBy(fan)).toEqual([{ productKey: cardIdentityKey(old), card: old }]);
  });
});

it('a checklist takes the wants for its cards in the order of the job, which has some of them already', async () => {
  const typed = [await addTyped(), await addTyped()];
  const wants = await api.db
    .select({ id: wantItems.id, card: wantItems.card })
    .from(wantItems)
    .where(
      inArray(
        wantItems.userId,
        typed.map(({ fan }) => fan.id),
      ),
    )
    .orderBy(wantItems.id);
  // The card of the last want comes first in the list.
  const rows = wants
    .toReversed()
    .map(({ card }) => `Golf,Upper Deck,2001,${card.setName},1,Annika Sorenstam`);
  const csv = ['Sport,Brand,Year,Set,Card #,Player', ...rows].join('\n');
  const { importing } = await withTransaction(pool, async (tx) => {
    const take = (id: string | undefined) =>
      tx
        .select()
        .from(wantItems)
        .where(eq(wantItems.id, id ?? ''))
        .for('key share');
    await take(wants[0]?.id);
    const request = { importing: post(admin, '/admin/cards/import?source=List', csv) };
    await waitFor(1);
    await take(wants[1]?.id);
    return request;
  });
  expect((await importing).json()).toMatchObject({ added: 2 });
});
