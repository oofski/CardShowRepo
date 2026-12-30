import { businessConfig } from '@app/config';
import { countPeople, items, itemWatchers } from '@app/db';
import { cardIdentityKey } from '@app/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { removeAll } from './permission-table.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf } from './test-deals.ts';

// An item that becomes another card, another grade or another slab is not what people have tapped the heart for. So it
// keeps neither their number nor the price that they knew (D76), as it keeps no offer.

Object.assign(businessConfig.watchers, { since: '2020-01-01' });

let api: TestApi;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
beforeEach(async () => {
  await removeAll(api);
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(() => api.close());

const card = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2023',
  setName: 'Chrome',
  cardNumber: '77',
  player: 'Mike Trout',
} as const;
const identity = { ...card, insertName: '', variation: '', parallel: '' };
const other = { ...card, cardNumber: '99', player: 'Shohei Ohtani' };
const slab = { grader: 'PSA', certNumber: '84512277', grade: '10' } as const;

type Body = Record<string, unknown>;
interface Followed {
  firstPriceCents: number | null;
  listing: { id: string; price: { cents: number | null }; card: { player: string } } | null;
}

/** The hearts of yesterday count today. */
async function count() {
  await api.db.execute(sql`update app.follows set created_at = created_at - interval '1 day'`);
  await api.db.transaction((tx) => countPeople(tx));
}
const watchersOf = async (itemId: string) =>
  (await api.call(undefined, 'GET', `/v1/listings/${itemId}`)).json<{ watchers?: number }>()
    .watchers;
async function follow(who: readonly Person[], itemId: string) {
  for (const person of who)
    expect(codeOf(await api.call(person, 'POST', '/v1/follows', { itemId }))).toBe('201');
}

/** Items that a shop has typed in, each at $5.00 and with four hearts that count, and the first of the four people. */
async function createScene(product: Body = { card, slab }, copies = 1) {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  const crowd = await Promise.all([1, 2, 3, 4].map(() => api.addPerson()));
  const [reader] = crowd;
  if (reader === undefined) throw new Error('Nobody');
  const itemIds: string[] = [];
  for (let n = 0; n < copies; n += 1) {
    const body = { ...product, priceCents: 500, ships: false };
    const added = await api.call(owner, 'POST', '/v1/items', body);
    itemIds.push(added.json<{ id: string }>().id);
  }
  const published = { itemIds, visibility: 'live' };
  expect(codeOf(await api.call(owner, 'POST', '/v1/items/bulk', published))).toBe('200');
  for (const itemId of itemIds) await follow(crowd, itemId);
  await count();
  const change = async (itemId: string, body: Body) => {
    const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
    const { version, cardId } = item ?? {};
    const changed = await api.call(owner, 'PATCH', `/v1/items/${itemId}`, { version, ...body });
    expect(codeOf(changed)).toBe('200');
    return cardId ?? '';
  };
  const list = async () =>
    (await api.call(reader, 'GET', '/v1/follows?what=items&sort=moved')).json<{
      follows: Followed[];
    }>().follows;
  /** Of each item: how many watch it, and what it cost at first. */
  const seen = async () => {
    const found = new Map((await list()).map((one) => [one.listing?.id, one.firstPriceCents]));
    return Promise.all(itemIds.map(async (id) => [await watchersOf(id), found.get(id)]));
  };
  const cardIdOf = async (itemId: string) =>
    (await api.db.select().from(items).where(eq(items.id, itemId)))[0]?.cardId ?? '';
  const [itemId = '', second = ''] = itemIds;
  expect(await seen()).toEqual(itemIds.map(() => [4, 500]));
  return { owner, sellerId, crowd, reader, itemId, second, change, list, seen, cardIdOf };
}
const KEPT = [4, 500];
const GONE = [undefined, null];

describe('an item that is something else now', () => {
  it.each<[string, Body]>([
    ['another card', { card: other }],
    ['another grade', { slab: { ...slab, grade: '8' } }],
    ['another grade in another slab', { slab: { ...slab, grade: '8', certNumber: '84512278' } }],
    ['the same card in another slab', { slab: { ...slab, certNumber: '84512278' } }],
    ['another serial number', { serial: '3/10' }],
    ['no slab any more', { slab: null }],
  ])('keeps no hearts, at once and after the next count: %s', async (_name, body) => {
    const { itemId, change, seen } = await createScene();
    await change(itemId, body);
    expect(await seen()).toEqual([GONE]);
    await count();
    expect(await seen()).toEqual([GONE]);
  });

  it.each<[string, Body, Body]>([
    [
      'another spelling',
      { card, slab },
      { card: { ...card, setName: 'CHROME', player: 'Mike Tróut' } },
    ],
    ['the number of the slab', { card, slab: { grader: 'PSA', grade: '10' } }, { slab }],
    ['called a rookie', { card, slab }, { card: { ...card, isRookie: true } }],
    ['another price', { card, slab }, { priceCents: 900 }],
  ])('keeps them when it is only corrected: %s', async (_name, before, body) => {
    const { itemId, change, seen } = await createScene(before);
    await change(itemId, body);
    expect(await seen()).toEqual([KEPT]);
    await count();
    expect(await seen()).toEqual([KEPT]);
  });

  it('is not the largest change of the favorites, however far the new price is', async () => {
    const { owner, sellerId, reader, itemId, change, list } = await createScene();
    const honest = await api.addItem(sellerId, { visibility: 'live', priceCents: 1_000 });
    await follow([reader], honest);
    const { version } = (await api.call(owner, 'GET', `/v1/items/${honest}`)).json<{
      version: number;
    }>();
    await api.call(owner, 'PATCH', `/v1/items/${honest}`, { version, priceCents: 700 });
    await change(itemId, { card: other, priceCents: 90_000 });
    expect(await list()).toMatchObject([
      { firstPriceCents: 1_000, listing: { id: honest, price: { cents: 700 } } },
      { firstPriceCents: null, listing: { id: itemId, card: { player: other.player } } },
    ]);
  });

  it('counts whoever taps the heart for what it is now', async () => {
    const { crowd, itemId, change, seen } = await createScene();
    await change(itemId, { card: other, priceCents: 800 });
    for (const person of crowd.slice(0, 3)) {
      const { follows: mine } = (await api.call(person, 'GET', '/v1/follows/ids')).json<{
        follows: { id: string }[];
      }>();
      expect(codeOf(await api.call(person, 'DELETE', `/v1/follows/${mine[0]?.id}`))).toBe('204');
    }
    await follow(crowd.slice(0, 3), itemId);
    await count();
    expect(await seen()).toEqual([[3, 800]]); // the fourth one still has the old heart
  });

  it('does not tell while it is private that somebody has changed it', async () => {
    const { itemId, change, list, seen } = await createScene();
    await change(itemId, { visibility: 'private' });
    const [before] = await list();
    expect(before).toMatchObject({ listing: null, firstPriceCents: 500 });
    await change(itemId, { card: other });
    expect(await list()).toEqual([before]);
    await change(itemId, { visibility: 'live' });
    expect(await seen()).toEqual([GONE]);
    await count();
    expect(await seen()).toEqual([GONE]);
  });

  it('is each copy, when the seller corrects what all of them are', async () => {
    const { itemId, change, seen } = await createScene({ card }, 2);
    await change(itemId, { card: { ...card, player: 'Shohei Ohtani' } });
    expect(await seen()).toEqual([GONE, GONE]);
  });

  it('is only the one, when the other copy stays what it was', async () => {
    const { itemId, change, seen } = await createScene({ card }, 2);
    await change(itemId, { card: { ...card, parallel: 'Gold' } });
    expect(await seen()).toEqual([GONE, KEPT]);
  });
});

describe('a card that an admin changes', () => {
  const correct = (cardId: string, body: Body) =>
    api.call(admin, 'PATCH', `/v1/admin/cards/${cardId}`, { oldNameExists: false, ...body });

  it('keeps the hearts of its items when only the spelling was wrong, and loses them when the card was', async () => {
    const { itemId, seen, cardIdOf } = await createScene({ card }, 2);
    const cardId = await cardIdOf(itemId);
    expect(codeOf(await correct(cardId, { ...identity, player: 'MIKE Tróut' }))).toBe('200');
    expect(await seen()).toEqual([KEPT, KEPT]);
    expect(codeOf(await correct(cardId, { ...identity, year: '2022' }))).toBe('200');
    expect(await seen()).toEqual([GONE, GONE]);
    await count();
    expect(await seen()).toEqual([GONE, GONE]);
  });

  it.each([
    ['another card', { player: 'Shohei Ohtani' }, GONE],
    ['the same card in another spelling', { player: 'MIKE TROUT' }, KEPT],
  ])('joined to %s', async (_name, values, expected) => {
    const { itemId, seen, cardIdOf } = await createScene();
    const into = { ...identity, ...values };
    // As a list writes it that names the set in another way.
    const intoCardId = await api.addCard({ ...into, identityKey: `${cardIdentityKey(into)}|list` });
    const path = `/v1/admin/cards/${await cardIdOf(itemId)}/join`;
    const joined = await api.call(admin, 'POST', path, { intoCardId, oldNameExists: false });
    expect(codeOf(joined)).toBe('200');
    expect(await cardIdOf(itemId)).toBe(intoCardId);
    expect(await seen()).toEqual([expected]);
    await count();
    expect(await seen()).toEqual([expected]);
  });
});

it('has no number either when somebody changes it while the job counts', async () => {
  const { itemId, change, seen } = await createScene();
  await api.db.delete(itemWatchers); // as on the first day
  const changing = await api.db.transaction(async (tx) => {
    await countPeople(tx);
    const waits = change(itemId, { card: other });
    await expect
      .poll(async () => {
        const isWaiting = sql`datname = current_database() and wait_event_type = 'Lock'`;
        const found = await api.asOwner.execute(
          sql`select from pg_stat_activity where ${isWaiting}`,
        );
        return found.rows.length;
      })
      .toBe(1);
    return { waits };
  });
  await changing.waits;
  expect(await seen()).toEqual([GONE]);
});
