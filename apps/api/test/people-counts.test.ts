import { type BusinessConfig, businessConfig } from '@app/config';
import {
  blocks,
  cards,
  countPeople,
  follows,
  itemWatchers,
  items,
  sellerMembers,
  users,
  wantedCards,
  wantItems,
} from '@app/db';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { removeAll } from './permission-table.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

// How many people want a card, and how many watch an item (D76). Never who, never a small number, and never what they
// added while the app still said that nobody sees it.

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
beforeEach(() => removeAll(api));
afterAll(() => api.close());

const dayBefore = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
const NOON_OF = (day: string) => new Date(`${day}T12:00:00Z`);
const SINCE = dayBefore(10);
const wantedSince = (since: string | null): Pick<BusinessConfig, 'wanted' | 'watchers'> => ({
  ...businessConfig,
  wanted: { ...businessConfig.wanted, since },
});
/** The job of the full hour. */
const count = (rules = wantedSince(SINCE)) => api.db.transaction((tx) => countPeople(tx, rules));

interface Wanted {
  wantedBy: number;
  lowestCents: number;
  highestBidCents: number | null;
  soldIn30Days?: number;
  priceChangeBps?: number;
  listing: {
    id: string;
    card: { id: string; player: string };
    slab: { grader: string; grade: string } | null;
    price: { cents: number };
    photo: { thumbnail: string } | null;
  };
}
async function wanted(query = ''): Promise<Wanted[]> {
  const response = await api.call(undefined, 'GET', `/v1/cards/wanted${query}`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<{ cards: Wanted[] }>().cards;
}
/** By the name of the player, for a test with several cards. */
const numbers = async (query = '') =>
  Object.fromEntries((await wanted(query)).map((one) => [one.listing.card.player, one.wantedBy]));

const people = (count: number, ...rest: Parameters<TestApi['addPerson']>) =>
  Promise.all(Array.from({ length: count }, () => api.addPerson(...rest)));
async function addShop(plan: 'free' | 'team' = 'team') {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner, { plan }) };
}
type Copy = Partial<Pick<typeof wantItems.$inferInsert, 'copy' | 'grader' | 'grade'>>;
/** As if they had put it on their list, without a request for each. */
async function want(
  cardId: string,
  who: readonly Pick<Person, 'id'>[],
  values: Copy & Partial<typeof wantItems.$inferInsert> = {},
) {
  const [card] = await api.db.select().from(cards).where(eq(cards.id, cardId));
  if (card === undefined) throw new Error('No card');
  const { sport, brand, year, setName, insertName, cardNumber, variation, parallel } = card;
  const identity = { sport, brand, year, setName, insertName, cardNumber, variation, parallel };
  await api.db.insert(wantItems).values(
    who.map(({ id: userId }) => ({
      userId,
      productKey: card.identityKey,
      card: { ...identity, player: card.player },
      copy: 'any' as const,
      ...values,
    })),
  );
}
/** Cards with a copy for sale, that ten people want, so that there is a list. The names begin with "Other". */
async function addOthers(count: number, sport: 'baseball' | 'golf' = 'baseball') {
  const { sellerId } = await addShop();
  const crowd = await people(10);
  for (let n = 0; n < count; n += 1) {
    const cardId = await api.addCard({ player: `Other ${n}`, sport });
    await api.addItem(sellerId, { cardId, visibility: 'live', priceCents: 700 + n });
    await want(cardId, crowd);
  }
}
/** A card with a copy for sale in a list that has enough others. */
async function addTrout(values: Partial<typeof items.$inferInsert> = {}) {
  await addOthers(5);
  const shop = await addShop();
  const cardId = await api.addCard({ player: 'Mike Trout' });
  const item = { cardId, visibility: 'live', priceCents: 5_000, ...values } as const;
  return { ...shop, cardId, itemId: await api.addItem(shop.sellerId, item) };
}
const trout = async () => (await numbers())['Mike Trout'];

describe('what people want', () => {
  it('is empty as long as the app has not said that we count, and nothing is kept', async () => {
    const { cardId } = await addTrout();
    await want(cardId, await people(20));
    await count(businessConfig);
    expect(businessConfig.wanted.since).toBeNull();
    expect([await wanted(), await api.db.select().from(wantedCards)]).toEqual([[], []]);
  });

  it('never counts what somebody added before that day was over', async () => {
    const { cardId } = await addTrout();
    const crowd = await people(12);
    const [early, late] = [crowd.slice(0, 3), crowd.slice(3)];
    await want(cardId, early, { createdAt: NOON_OF(SINCE), updatedAt: new Date() });
    await want(cardId, late, { createdAt: NOON_OF(dayBefore(9)) });
    await count();
    expect(await trout()).toBeUndefined(); // 9 of 12
    await want(cardId, await people(1));
    await count();
    expect(await trout()).toBe(10);
  });

  it('says a number from ten people on, and only in steps', async () => {
    const { cardId } = await addTrout();
    const seen: (number | undefined)[] = [];
    for (const more of [9, 1, 4, 1, 14, 1]) {
      await want(cardId, await people(more));
      await count();
      seen.push(await trout());
    }
    expect(seen).toEqual([undefined, 10, 10, 15, 20, 30]);
    const kept = await api.db.select().from(wantedCards);
    expect(kept.map((row) => row.people).toSorted((a, b) => b - a)).toEqual([
      30, 10, 10, 10, 10, 10,
    ]);
  });

  it('changes only when the job counts again, so nobody sees somebody come or go', async () => {
    const { cardId } = await addTrout();
    const crowd = await people(10);
    await want(cardId, crowd);
    expect(await trout()).toBeUndefined();
    await count();
    await api.db.delete(wantItems).where(eq(wantItems.userId, crowd[0]?.id ?? ''));
    expect(await trout()).toBe(10);
    await count();
    expect(await trout()).toBeUndefined();
  });

  it('counts a person once, with all their entries for one card', async () => {
    const { cardId } = await addTrout({ grader: 'PSA', grade: '10', certNumber: '1' });
    const crowd = await people(9);
    await want(cardId, crowd);
    await want(cardId, crowd, { copy: 'slab' });
    await want(cardId, crowd, { copy: 'slab', grader: 'PSA', grade: '10' });
    await count();
    expect(await trout()).toBeUndefined();
  });

  it('leaves out whoever is not confirmed, locked out, on our team or in a shop that sells the card', async () => {
    const { cardId, sellerId, owner } = await addTrout();
    const helper = await api.addPerson();
    await api.addStaff(sellerId, helper);
    const others = [
      ...(await people(1, { phone: null, phoneConfirmed: false })),
      ...(await people(1, { email: null, emailConfirmed: false })),
      ...(await people(1, {}, { status: 'suspended' })),
      ...(await people(1, {}, { isAdmin: true })),
      owner,
      helper,
    ];
    await want(cardId, [...others, ...(await people(9))]);
    await count();
    expect(await trout()).toBeUndefined();
    await want(cardId, await people(1));
    await count();
    expect(await trout()).toBe(10);
  });

  it('counts the people behind one shop as one, also over several shops', async () => {
    const { cardId } = await addTrout();
    const [first, second] = [await addShop(), await addShop()];
    const [both, third] = await people(2);
    if (both === undefined || third === undefined) throw new Error('No people');
    await api.addStaff(first.sellerId, both);
    await api.addStaff(second.sellerId, both);
    await api.addStaff(second.sellerId, third);
    // first.owner - both - second.owner - third: one, with nine others.
    await want(cardId, [first.owner, second.owner, both, third, ...(await people(8))]);
    await count();
    expect(await trout()).toBeUndefined();
    await want(cardId, await people(1));
    await count();
    expect(await trout()).toBe(10);
    await api.db.delete(sellerMembers).where(eq(sellerMembers.userId, both.id));
    await want(cardId, await people(3));
    await count();
    expect(await trout()).toBe(15); // twelve strangers, both of them, and the second shop
  });

  it('does not count who looks for another player under the same number', async () => {
    const { cardId } = await addTrout();
    const crowd = await people(10);
    await want(cardId, crowd);
    const wrong = sql`jsonb_set(card, '{player}', '"Shohei Ohtani"')`;
    const isOne = eq(wantItems.userId, crowd[0]?.id ?? '');
    await api.db.update(wantItems).set({ card: wrong }).where(isOne);
    await count();
    expect(await trout()).toBeUndefined();
    await api.db
      .update(wantItems)
      .set({ card: sql`jsonb_set(card, '{player}', '"Trout, Mike"')` })
      .where(isOne);
    await count();
    expect(await trout()).toBe(10);
  });

  it('takes the grade that the most people look for, and never adds up two', async () => {
    const { cardId, sellerId, itemId } = await addTrout({ priceCents: 100 }); // raw, the cheapest
    const slab = { cardId, visibility: 'live', grader: 'PSA' } as const;
    await api.addItem(sellerId, { ...slab, grade: '9', certNumber: '1', priceCents: 900 });
    const ten = await api.addItem(sellerId, {
      ...slab,
      grade: '10',
      certNumber: '2',
      priceCents: 950,
    });
    await want(cardId, await people(8), { copy: 'raw' });
    await want(cardId, await people(9), { copy: 'slab', grader: 'PSA', grade: '9' });
    await want(cardId, await people(1), { copy: 'slab', grader: 'SGC' });
    await count();
    expect(await trout()).toBeUndefined();
    await want(cardId, await people(2)); // any copy: ten raw, eleven for a 9
    await count();
    expect(await trout()).toBe(10);
    await want(cardId, await people(13), { copy: 'slab', grader: 'PSA', grade: '10' });
    await count();
    const found = (await wanted()).find(({ listing }) => listing.card.id === cardId);
    expect(found).toMatchObject({
      wantedBy: 15,
      lowestCents: 950,
      listing: { id: ten, slab: { grader: 'PSA', grade: '10' }, price: { cents: 950 } },
    });
    expect(itemId).not.toBe(ten);
  });

  it('is no list with fewer than five cards, for all and for one sport', async () => {
    await addOthers(4);
    await addOthers(4, 'golf');
    await count();
    expect([(await wanted()).length, await wanted('?sport=golf')]).toEqual([8, []]);
    await addOthers(1, 'golf');
    await count();
    const golf = await wanted('?sport=golf');
    expect(golf.map(({ listing }) => listing.card)).toHaveLength(5);
    expect(await wanted('?sport=baseball')).toEqual([]);
  });

  it('has at most 24 cards, those that the most people want first', async () => {
    await addOthers(26);
    const { cardId } = await addTrout();
    await want(cardId, await people(15));
    await count();
    const list = await wanted();
    expect(list).toHaveLength(24);
    expect([list[0]?.listing.card.id, list[0]?.wantedBy, list[1]?.wantedBy]).toEqual([
      cardId,
      15,
      10,
    ]);
  });

  it('shows the cheapest copy that somebody can buy now, and nothing that is gone', async () => {
    const { cardId, sellerId, itemId, owner } = await addTrout();
    await want(cardId, await people(10));
    const add = (values: Partial<typeof items.$inferInsert>) =>
      api.addItem(sellerId, { cardId, visibility: 'live', ...values });
    await add({ priceCents: null });
    await add({ visibility: 'teaser', priceCents: 1 });
    await add({ visibility: 'private', priceCents: 2 });
    await api.holdItem(await add({ priceCents: 3 }));
    const cheap = await add({ priceCents: 4_000 });
    await api.addPhoto(cheap);
    await count();
    const find = async () => (await wanted()).find(({ listing }) => listing.card.id === cardId);
    expect(await find()).toMatchObject({
      lowestCents: 4_000,
      highestBidCents: null,
      listing: { id: cheap },
    });
    await api.db.update(items).set({ visibility: 'private' }).where(eq(items.id, cheap));
    expect(await find()).toMatchObject({ lowestCents: 5_000, listing: { id: itemId } });
    // Another card by now: whoever wanted the old one does not want this one.
    await api.db.update(cards).set({ identityKey: 'another card' }).where(eq(cards.id, cardId));
    expect(await find()).toBeUndefined();
    await api.db.update(cards).set({ identityKey: cardId }).where(eq(cards.id, cardId));
    expect(await find()).toBeDefined();
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, owner.id));
    expect(await find()).toBeUndefined();
  });

  it('has the highest bid, the sales and the change of the price only when there is enough of it', async () => {
    const slab = { grader: 'PSA', grade: '10' } as const;
    const { cardId } = await addTrout({ ...slab, certNumber: '1' });
    await want(cardId, await people(10));
    const find = async () => (await wanted()).find(({ listing }) => listing.card.id === cardId);
    const shops = await Promise.all(Array.from({ length: 5 }, () => addShop()));
    let certNumber = 100;
    const sell = async (shop: number, daysAgo: number, priceCents: number) => {
      const { sellerId } = shops[shop] ?? (await addShop());
      const cert = String((certNumber += 1));
      const itemId = await api.addItem(sellerId, {
        cardId,
        visibility: 'live',
        ...slab,
        certNumber: cert,
      });
      const soldAt = new Date(Date.now() - daysAgo * DAY);
      await api.addPublicSale(itemId, { priceCents, soldAt });
    };
    // The month before: 80 in the middle, from five shops.
    for (const [shop, cents] of [6_000, 7_000, 8_000, 9_000, 10_000].entries())
      await sell(shop, 40, cents);
    // This month four shops, and one of them sells most of all.
    for (let n = 0; n < 6; n += 1) await sell(0, 20 - n, 50_000);
    for (const shop of [0, 1, 2]) await sell(shop, 2, 9_000);
    await count();
    expect(await find()).toEqual(
      expect.not.objectContaining({ soldIn30Days: 9, priceChangeBps: 0 }),
    );
    expect(Object.keys((await find()) ?? {})).not.toContain('soldIn30Days');
    await sell(3, 2, 8_400);
    await count();
    expect(await find()).toMatchObject({ soldIn30Days: 10 });
    expect(Object.keys((await find()) ?? {})).not.toContain('priceChangeBps'); // four shops
    await sell(4, 2, 8_800);
    await api.addBid({ cardId, amountCents: 4_200 });
    await api.addBid({ cardId, amountCents: 9_900, createdAt: new Date() }); // not shown before the full hour
    await count();
    // The newest of each shop: 90, 90, 90, 84 and 88. In the middle 90, after 80: 12.5% more.
    expect(await find()).toMatchObject({
      soldIn30Days: 11,
      priceChangeBps: 1_250,
      highestBidCents: 4_200,
    });
  });

  it('gives the same bytes to everybody, and nothing about the people', async () => {
    const { cardId } = await addTrout();
    const crowd = await people(13);
    await want(cardId, crowd, { maxPriceCents: 87_654_321 });
    await count();
    const read = async (who?: Person) => (await api.call(who, 'GET', '/v1/cards/wanted')).body;
    const answer = await read();
    expect(await read(crowd[0])).toBe(answer);
    const [first] = (await wanted()).filter(({ listing }) => listing.card.id === cardId);
    const { listing, ...rest } = first ?? {};
    expect(rest).toEqual({ wantedBy: 10, lowestCents: 5_000, highestBidCents: null });
    // The same as everybody finds it anywhere else, and nothing more.
    const found = await api.call(undefined, 'GET', `/v1/listings?cardId=${cardId}`);
    expect(found.json()).toMatchObject({ listings: [listing] });
    for (const secret of [
      '87654321',
      '13,',
      ...crowd.flatMap(({ id, handle, email }) => [id, handle, email ?? 'nobody']),
    ])
      expect(answer).not.toContain(secret);
  });
});

describe('who watches an item', () => {
  /** With the check of the request, so that it is the way of a heart. */
  const follow = async (who: readonly Person[], itemId: string) => {
    for (const person of who) {
      const response = await api.call(person, 'POST', '/v1/follows', { itemId });
      expect(response.statusCode).toBe(201);
    }
  };
  const read = async (path: string, who?: Person) =>
    (await api.call(who, 'GET', `/v1${path}`)).json<Record<string, unknown>>();
  const watchersOf = async (itemId: string) => (await read(`/listings/${itemId}`))['watchers'];

  async function addWatched() {
    const shop = await addShop();
    const item = { visibility: 'live', priceCents: 500 } as const;
    return { ...shop, itemId: await api.addItem(shop.sellerId, item) };
  }

  it('shows from three people on, everywhere where the item stands', async () => {
    const { itemId, owner, sellerId } = await addWatched();
    const crowd = await people(3);
    await follow(crowd.slice(0, 2), itemId);
    await count();
    expect(Object.keys(await read(`/listings/${itemId}`))).not.toContain('watchers');
    expect(await api.db.select().from(itemWatchers)).toEqual([]); // not even we know that there are two
    await follow(crowd.slice(2), itemId);
    expect(await watchersOf(itemId)).toBeUndefined(); // not before the full hour
    await count();
    const watched = [{ id: itemId, watchers: 3 }];
    expect(await read(`/listings/${itemId}`)).toMatchObject({ watchers: 3 });
    expect(await read('/listings')).toMatchObject({ listings: watched });
    expect(await read('/follows?what=items', crowd[0])).toMatchObject({
      follows: [{ listing: watched[0] }],
    });
    expect(await read(`/items/${itemId}`, owner)).toMatchObject({ watchers: 3 });
    expect(await read(`/items?sellerId=${sellerId}`, owner)).toMatchObject({ items: watched });
  });

  it('does not say when one of them has gone, and says nothing below three', async () => {
    const { itemId } = await addWatched();
    const crowd = await people(3);
    await follow(crowd, itemId);
    await count();
    const mine = await read('/follows/ids', crowd[0]);
    const [heart] = mine['follows'] as { id: string }[];
    expect((await api.call(crowd[0], 'DELETE', `/v1/follows/${heart?.id}`)).statusCode).toBe(204);
    expect(await watchersOf(itemId)).toBe(3);
    await count();
    expect(await watchersOf(itemId)).toBeUndefined();
  });

  it('leaves out the shop, its team, whoever is not confirmed, locked out or on our team', async () => {
    const { itemId, owner, sellerId } = await addWatched();
    const later = await api.addPerson();
    const crowd = [
      ...(await people(2)),
      later,
      ...(await people(1, { phone: null, phoneConfirmed: false })),
      ...(await people(1, {}, { isAdmin: true })),
    ];
    const gone = await people(1);
    await follow([...crowd, ...gone], itemId);
    await api.addStaff(sellerId, later); // they joined after the heart
    await api.db
      .update(users)
      .set({ status: 'suspended' })
      .where(
        inArray(
          users.id,
          gone.map(({ id }) => id),
        ),
      );
    const own = { userId: owner.id, itemId, itemTitle: 'A card', itemSellerId: sellerId };
    await api.db.insert(follows).values(own); // no request can do this
    await count();
    expect(await watchersOf(itemId)).toBeUndefined();
    await follow(await people(1), itemId);
    await count();
    expect(await watchersOf(itemId)).toBe(3);
  });

  it('still counts who has blocked the shop, or the number would tell the shop of it', async () => {
    const { itemId, owner } = await addWatched();
    const crowd = await people(3);
    await follow(crowd, itemId);
    await api.db.insert(blocks).values({ blockerId: crowd[0]?.id ?? '', blockedId: owner.id });
    await count();
    expect(await watchersOf(itemId)).toBe(3);
  });
});
