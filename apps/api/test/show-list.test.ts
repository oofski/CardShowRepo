import { businessConfig } from '@app/config';
import { blocks, cards, follows, items, shows, wantItems } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { removeAll } from './permission-table.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

// The own list for a walk through a show (D76).

const HOUR = 60 * 60_000;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
beforeEach(() => removeAll(api));
afterAll(() => api.close());

interface Walk {
  cards: {
    followId: string | null;
    wantIds: string[];
    maxPriceCents: number | null;
    listing: { id: string; booths: { tableNumber: string | null; show: { id: string } }[] };
  }[];
  holds: { id: string; booth: { show: { id: string } } | null }[];
}
async function walk(who: Person, showId: string): Promise<Walk> {
  const response = await api.call(who, 'GET', `/v1/shows/${showId}/mine`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<Walk>();
}
const idsIn = async (who: Person, showId: string) =>
  (await walk(who, showId)).cards.map(({ listing }) => listing.id);

type ItemValues = Partial<typeof items.$inferInsert>;
const addShow = () => api.addShow({ startsAt: inHours(-1), endsAt: inHours(8) });
async function addShop(showId: string, tableNumber: string | null) {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  await api.addBooth(showId, sellerId, { tableNumber });
  const add = (values: ItemValues = {}) =>
    api.addItem(sellerId, { visibility: 'live', priceCents: 1_000, ...values });
  return { owner, sellerId, add };
}
async function follow(who: Person, itemId: string): Promise<string> {
  const response = await api.call(who, 'POST', '/v1/follows', { itemId });
  expect(response.statusCode).toBe(201);
  return response.json<{ id: string }>().id;
}
async function want(who: Person, itemId: string, maxPriceCents: number | null = null) {
  const [found] = await api.db
    .select({ card: cards })
    .from(items)
    .innerJoin(cards, eq(cards.id, items.cardId))
    .where(eq(items.id, itemId));
  if (found === undefined) throw new Error('No card');
  const [added] = await api.db
    .insert(wantItems)
    .values({
      userId: who.id,
      productKey: found.card.identityKey,
      card: found.card,
      copy: maxPriceCents === null ? 'any' : 'raw',
      maxPriceCents,
    })
    .returning({ id: wantItems.id });
  return added?.id ?? '';
}

describe('the own list at a show', () => {
  it('has each item once, by the number of the booth, with why it is there', async () => {
    const [showId, who] = [await addShow(), await api.addPerson()];
    const [far, near, nowhere] = [
      await addShop(showId, '214'),
      await addShop(showId, '14'),
      await addShop(showId, null),
    ];
    const [watched, both, wanted, unknown] = [
      await far.add(),
      await near.add(),
      await near.add(),
      await nowhere.add({ visibility: 'next_show' }),
    ];
    await far.add(); // nobody asked for it
    const followIds = [
      await follow(who, watched),
      await follow(who, both),
      await follow(who, unknown),
    ];
    const [cheap, any] = [await want(who, both, 2_000), await want(who, both)];
    const only = await want(who, wanted, 1_500);
    await want(who, watched, 999); // it costs more
    const found = await walk(who, showId);
    const entries = found.cards.map(({ listing, ...entry }) => [listing.id, entry]);
    const ofBoth = {
      followId: followIds[1],
      wantIds: [cheap, any].toSorted(),
      maxPriceCents: null,
    };
    const atNear: [string, object][] = [
      [both, ofBoth],
      [wanted, { followId: null, wantIds: [only], maxPriceCents: 1_500 }],
    ];
    expect(entries).toEqual([
      ...atNear.toSorted(([a], [b]) => (a < b ? -1 : 1)),
      [watched, { followId: followIds[0], wantIds: [], maxPriceCents: null }],
      [unknown, { followId: followIds[2], wantIds: [], maxPriceCents: null }],
    ]);
    expect(found.cards.at(2)?.listing.booths).toMatchObject([
      { tableNumber: '214', show: { id: showId } },
    ]);
    expect(found.holds).toEqual([]);
  });

  it('has what is on hold for somebody there, and no item that is on hold', async () => {
    const [showId, otherId] = [await addShow(), await addShow()];
    const who = await api.addPerson();
    const [here, there] = [await addShop(showId, '7'), await addShop(otherId, '8')];
    const [mine, theirs, elsewhere] = [await here.add(), await here.add(), await there.add()];
    for (const itemId of [mine, theirs, elsewhere]) await follow(who, itemId);
    await api.holdItem(mine, { buyerId: who.id });
    await api.holdItem(theirs);
    await api.holdItem(elsewhere, { buyerId: who.id });
    const found = await walk(who, showId);
    expect(found.cards).toEqual([]);
    expect(found.holds).toMatchObject([
      { booth: { show: { id: showId } }, hold: { isActive: true } },
    ]);
    expect((await walk(who, otherId)).holds).toHaveLength(1);
  });

  it('leaves out what is gone, elsewhere, of a shop that they have blocked or work for, or of others', async () => {
    const [showId, otherId] = [await addShow(), await addShow()];
    const [who, stranger] = [await api.addPerson(), await api.addPerson()];
    const [shop, blocked, own, away] = [
      await addShop(showId, '1'),
      await addShop(showId, '2'),
      await addShop(showId, '3'),
      await addShop(otherId, '4'),
    ];
    const kept = await shop.add();
    const hidden = [
      await shop.add(),
      await shop.add(),
      await blocked.add(),
      await own.add(),
      await away.add(),
    ];
    for (const itemId of [kept, ...hidden]) {
      await follow(who, itemId);
      await want(who, itemId);
    }
    await follow(stranger, await shop.add());
    const [taken = '', sold = ''] = hidden;
    await api.db.update(items).set({ visibility: 'private' }).where(eq(items.id, taken));
    await api.db.update(items).set({ saleState: 'completed' }).where(eq(items.id, sold));
    await api.db.insert(blocks).values({ blockerId: who.id, blockedId: blocked.owner.id });
    await api.addStaff(own.sellerId, who);
    expect(await idsIn(who, showId)).toEqual([kept]);
    expect(await idsIn(await api.addPerson(), showId)).toEqual([]);
    await api.db
      .update(shows)
      .set({ endsAt: inHours(-0.1) })
      .where(eq(shows.id, showId));
    expect(await walk(who, showId)).toEqual({ cards: [], holds: [] });
  });

  it('has only the item for the next show at that one, as everywhere', async () => {
    const [showId, laterId] = [await addShow(), await api.addShow()];
    const { sellerId, add } = await addShop(showId, '1');
    await api.addBooth(laterId, sellerId, { tableNumber: '2' });
    const who = await api.addPerson();
    const [next, live] = [await add({ visibility: 'next_show' }), await add()];
    await follow(who, next);
    await follow(who, live);
    expect((await idsIn(who, showId)).toSorted()).toEqual([next, live].toSorted());
    expect(await idsIn(who, laterId)).toEqual([live]);
  });

  it('is cut after as many as somebody walks to, and never by who comes first in our tables', async () => {
    vi.spyOn(businessConfig.shows, 'cardsToWalkTo', 'get').mockReturnValue(2);
    const [showId, who] = [await addShow(), await api.addPerson()];
    const found: string[] = [];
    for (const table of ['30', '20', '10']) {
      const itemId = await (await addShop(showId, table)).add();
      await follow(who, itemId);
      found.unshift(itemId);
    }
    expect(await idsIn(who, showId)).toEqual(found.slice(0, 2));
    vi.restoreAllMocks();
  });

  it('is refused for a show that does not exist, and to whoever is not signed in', async () => {
    const path = `/v1/shows/${crypto.randomUUID()}/mine`;
    expect((await api.call(await api.addPerson(), 'GET', path)).statusCode).toBe(404);
    expect((await api.call(undefined, 'GET', path)).statusCode).toBe(401);
    expect(await api.db.$count(follows)).toBe(0);
  });
});
