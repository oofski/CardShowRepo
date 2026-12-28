import { setTimeout } from 'node:timers/promises';

import { businessConfig } from '@app/config';
import { blocks, cards, items, notifications, users, wantItems, withTransaction } from '@app/db';
import { cardIdentityKey } from '@app/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DAY, type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { type QuickWorker, startQuickWorker } from './quick-worker.ts';

// Want lists: who is told what, through the real routes and the real job.

let api: TestApi;
let worker: QuickWorker;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  worker = await startQuickWorker(api, [], 30);
});
afterAll(async () => {
  await worker.stop();
  await api.close();
});

type ItemValues = Partial<typeof items.$inferInsert>;
type Body = Record<string, unknown>;
interface Want {
  id: string;
  title: string;
  cardId: string | null;
  maxPriceCents: number | null;
  offered: { count: number; lowestPriceCents: number | null };
}
interface Match {
  wantIds: string[];
  since: string;
  listing: { id: string; photo: unknown; price: { cents: number | null } };
}

async function send<T>(
  who: Person,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: Body,
  status?: number,
) {
  const response = await api.call(who, method, `/v1${path}`, body);
  const isGood = status === undefined ? response.statusCode < 300 : response.statusCode === status;
  if (!isGood) {
    const [report] = api.reportError.mock.calls.at(-1) ?? [];
    throw new Error(`${method} ${path}: ${response.body}`, { cause: report });
  }
  return (response.body === '' ? undefined : response.json()) as T;
}
const want = (who: Person, body: Body, status?: number) =>
  send<Want>(who, 'POST', '/wants', body, status);
const matchesOf = async (who: Person, query = '') =>
  send<{ matches: Match[]; next: string | null }>(who, 'GET', `/wants/matches${query}`);
const itemsOf = async (who: Person) =>
  (await matchesOf(who)).matches.map(({ listing }) => listing.id);
const newsOf = (who: Person) =>
  api.db
    .select({ kind: notifications.kind, count: notifications.count, refId: notifications.refId })
    .from(notifications)
    .where(eq(notifications.userId, who.id));

let number = 0;
/** A card of its own for each test. */
const newCard = () => {
  number += 1;
  const names = { sport: 'baseball', brand: 'Topps', year: '2011', setName: 'Update' } as const;
  const base = { insertName: '', variation: '', parallel: '' };
  return { ...names, ...base, cardNumber: `US${number}`, player: 'Mike Trout' };
};
const addCard = (card = newCard()) => api.addCard({ ...card, identityKey: cardIdentityKey(card) });
const addSeller = async () => {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner) };
};
const change = (itemId: string, values: ItemValues) =>
  api.db.update(items).set(values).where(eq(items.id, itemId));
const tell = (...itemIds: string[]) => worker.run('listings.changed', { itemIds });

/** Someone looks for a card, and a seller has it at home. */
async function createScene(wanted: Body = {}, values: ItemValues = {}) {
  const { owner, sellerId } = await addSeller();
  const reader = await api.addPerson();
  const cardId = await addCard();
  const itemId = await api.addItem(sellerId, { cardId, priceCents: 500, ...values });
  const mine = await want(reader, { cardId, ...wanted }, 201);
  expect(mine.offered).toEqual({ count: 0, lowestPriceCents: null });
  return { owner, sellerId, reader, cardId, itemId, want: mine };
}
type Scene = Awaited<ReturnType<typeof createScene>>;

const PSA_9 = { grader: 'PSA', grade: '9', certNumber: '84512277' } as const;
const block = (blockerId: string, blockedId: string) =>
  api.db.insert(blocks).values({ blockerId, blockedId });
const suspend = ({ id }: Person) =>
  api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, id));

describe('whoever looks for a card is told, and finds it in the list', () => {
  const live = { visibility: 'live' } as const;
  const teaser = { visibility: 'teaser' } as const;
  interface Case {
    item?: ItemValues;
    wanted?: Body;
    before?: (scene: Scene) => Promise<unknown>;
    fits: boolean;
  }
  const cases: [string, Case][] = [
    ['at any price', { fits: true }],
    ['at the price that they would pay', { wanted: { maxPriceCents: 500 }, fits: true }],
    ['for a cent more', { wanted: { maxPriceCents: 499 }, fits: false }],
    ['coming soon, at any price', { item: teaser, fits: true }],
    [
      'coming soon with a hidden price',
      { item: teaser, wanted: { maxPriceCents: 500 }, fits: false },
    ],
    ['Ask me, at any price', { item: { ...live, priceCents: null }, fits: true }],
    [
      'Ask me',
      { item: { ...live, priceCents: null }, wanted: { maxPriceCents: 500 }, fits: false },
    ],
    ['private', { item: { visibility: 'private' }, fits: false }],
    [
      'on hold',
      { item: { ...live, saleState: 'reserved' }, fits: false, before: (scene) => hold(scene) },
    ],
    [
      'on hold until a minute ago, and nobody has written that down yet',
      { item: { ...live, saleState: 'reserved' }, fits: true, before: (scene) => hold(scene, -1) },
    ],
    ['sold', { item: { ...live, saleState: 'completed' }, fits: false }],
    [
      'a slab for someone who wants a raw one',
      { item: { ...live, ...PSA_9 }, wanted: { copy: 'raw' }, fits: false },
    ],
    ['a raw one for someone who wants a slab', { wanted: { copy: 'slab' }, fits: false }],
    [
      'in any grade of a grader',
      { item: { ...live, ...PSA_9 }, wanted: { copy: 'slab', grader: 'PSA' }, fits: true },
    ],
    [
      'in another grade',
      {
        item: { ...live, ...PSA_9 },
        wanted: { copy: 'slab', grader: 'PSA', grade: '10' },
        fits: false,
      },
    ],
    [
      'of another grader',
      { item: { ...live, ...PSA_9 }, wanted: { copy: 'slab', grader: 'SGC' }, fits: false },
    ],
    [
      'another player under this number',
      {
        fits: false,
        before: ({ cardId }) =>
          api.db.update(cards).set({ player: 'Aaron Judge' }).where(eq(cards.id, cardId)),
      },
    ],
    [
      'of their own shop',
      { fits: false, before: ({ sellerId, reader }) => api.addStaff(sellerId, reader) },
    ],
    [
      'of a seller who has blocked them, as if there was no block',
      { fits: true, before: ({ owner, reader }) => block(owner.id, reader.id) },
    ],
    [
      'of a seller whom they have blocked',
      { fits: false, before: ({ owner, reader }) => block(reader.id, owner.id) },
    ],
    ['of a suspended seller', { fits: false, before: ({ owner }) => suspend(owner) }],
  ];
  const hold = ({ itemId }: Scene, minutes = 30) =>
    api.holdItem(itemId, { expiresAt: new Date(Date.now() + minutes * 60_000) });

  it.each(cases)('%s', async (_name, { item = live, wanted, before, fits }) => {
    const scene = await createScene(wanted);
    const { reader, itemId } = scene;
    await before?.(scene);
    await change(itemId, item);
    await tell(itemId);
    const news = fits ? [{ kind: 'want_offered', count: 1, refId: itemId }] : [];
    expect(await newsOf(reader)).toEqual(news);
    expect(await itemsOf(reader)).toEqual(fits ? [itemId] : []);
    const { wants } = await send<{ wants: Want[] }>(reader, 'GET', '/wants');
    expect(wants.map(({ offered }) => offered.count)).toEqual([fits ? 1 : 0]);
  });
});

describe('news about the want list', () => {
  it('is one row for each person, whatever fits, and says each item once', async () => {
    const { reader, cardId, itemId, sellerId } = await createScene();
    await want(reader, { cardId, copy: 'raw' }, 201);
    const other = await api.addItem(sellerId, { cardId });
    await change(itemId, { visibility: 'live' });
    await tell(itemId); // it fits both wants
    expect(await newsOf(reader)).toEqual([{ kind: 'want_offered', count: 1, refId: itemId }]);
    const open = async () => {
      const list = await send<{ notifications: { title: string; opens: object }[] }>(
        reader,
        'GET',
        '/notifications',
      );
      return list.notifications.map(({ title, opens }) => [title, opens]);
    };
    const title = expect.stringMatching(/^2011 Topps Update #US\d+ Mike Trout \(base\)$/) as string;
    expect(await open()).toEqual([[title, { what: 'listing', id: itemId }]]);

    await change(other, { visibility: 'live' });
    await tell(itemId, other, itemId);
    expect(await newsOf(reader)).toMatchObject([{ kind: 'want_offered', count: 2 }]);
    expect(await open()).toEqual([[null, { what: 'want_matches', id: null }]]);
    expect((await matchesOf(reader)).matches[0]?.wantIds).toHaveLength(2);
  });

  it('stays when someone opens one of the cards in another way', async () => {
    const { reader, cardId, itemId, sellerId } = await createScene();
    const other = await api.addItem(sellerId, { cardId });
    const itemIds = [itemId, other];
    for (const id of itemIds) await change(id, { visibility: 'live' });
    await tell(...itemIds);
    const unread = async () =>
      (await send<{ unread: number }>(reader, 'GET', '/notifications/count')).unread;
    for (const about of itemIds) {
      await send(reader, 'POST', '/notifications/read', { about });
      expect(await unread()).toBe(1);
    }
    await tell(...itemIds);
    const [news] = (
      await send<{ notifications: { id: string; count: number }[] }>(
        reader,
        'GET',
        '/notifications',
      )
    ).notifications;
    expect(news?.count).toBe(2);
    const seen = [{ id: news?.id, count: 2 }];
    await send(reader, 'POST', '/notifications/read', { seen });
    expect(await unread()).toBe(0);
  });

  it('comes once for each item, and also when it gets cheap enough', async () => {
    const { reader, itemId } = await createScene({ maxPriceCents: 400 });
    const steps: [ItemValues, number][] = [
      [{ visibility: 'live' }, 0],
      [{ priceCents: 400 }, 1],
      [{ priceCents: 900 }, 1],
      [{ priceCents: 100 }, 1],
      [{ visibility: 'private' }, 1],
      [{ visibility: 'live' }, 1],
    ];
    for (const [values, count] of steps) {
      await change(itemId, values);
      await tell(itemId);
      expect((await newsOf(reader)).map((news) => news.count)).toEqual(count === 0 ? [] : [count]);
    }
  });

  it('never comes for what was in the answer already', async () => {
    const { sellerId, reader, cardId, itemId, want: mine } = await createScene({ copy: 'slab' });
    const cheap = await api.addItem(sellerId, { cardId, priceCents: 100 });
    await api.db.update(items).set({ visibility: 'live' }).where(eq(items.sellerId, sellerId));
    const raw = await want(reader, { cardId, copy: 'raw', maxPriceCents: 200 }, 201);
    expect(raw.offered).toEqual({ count: 1, lowestPriceCents: 100 });
    await tell(itemId, cheap);
    expect(await newsOf(reader)).toEqual([]);

    const more = await send<Want>(reader, 'PATCH', `/wants/${raw.id}`, { maxPriceCents: null });
    expect(more).toMatchObject({ offered: { count: 2 }, maxPriceCents: null });
    await tell(itemId, cheap);
    expect(await newsOf(reader)).toEqual([]);
    expect(mine.offered.count).toBe(0);
  });

  it('comes for a card that nobody had yet, however the seller writes it', async () => {
    const reader = await api.addPerson();
    const { insertName: _, variation: __, parallel: ___, ...card } = newCard();
    const mine = await want(reader, { card, copy: 'raw' }, 201);
    expect(mine).toMatchObject({ cardId: null, offered: { count: 0 } });

    const { owner } = await addSeller();
    const typed = { ...card, brand: 'TOPPS', setName: '2011 Topps Update', player: 'Trout, Mike' };
    const { id } = await send<{ id: string }>(owner, 'POST', '/items', {
      card: typed,
      ships: false,
    });
    await worker.runAll();
    expect(await newsOf(reader)).toEqual([]); // it is private
    await send(owner, 'POST', '/items/bulk', { itemIds: [id], visibility: 'next_show' });
    await worker.runAll();
    expect(await newsOf(reader)).toEqual([{ kind: 'want_offered', count: 1, refId: id }]);
    const { wants } = await send<{ wants: Want[] }>(reader, 'GET', '/wants');
    expect(wants).toMatchObject([{ title: mine.title, cardId: expect.any(String) as string }]);
  });

  it('does not keep a card in the catalog that nobody sells any more', async () => {
    const [reader, { owner }] = [await api.addPerson(), await addSeller()];
    const { insertName: _, variation: __, parallel: ___, ...card } = newCard();
    const add = () => send<{ id: string }>(owner, 'POST', '/items', { card, ships: false });
    const { id } = await add();
    await send(owner, 'POST', '/items/bulk', { itemIds: [id], visibility: 'next_show' });
    const [row] = await api.db.select({ cardId: items.cardId }).from(items).where(eq(items.id, id));
    await want(reader, { cardId: row?.cardId }, 201);
    await send(owner, 'DELETE', `/items/${id}`);
    await add(); // forgets the old card, and would fail if something pointed to it
    expect(await api.db.$count(cards, eq(cards.id, row?.cardId ?? ''))).toBe(0);
  });
});

describe('the want list', () => {
  const field = (path: string, issue: string) => ({ error: { details: [{ path, issue }] } });

  it('knows a card again, and then it only gets the new price', async () => {
    const { reader, cardId, want: mine } = await createScene({ maxPriceCents: 300 });
    const again = await want(reader, { cardId, maxPriceCents: 700 }, 200);
    expect(again).toMatchObject({ id: mine.id, maxPriceCents: 700 });
    const contents = () => api.db.select().from(wantItems).where(eq(wantItems.id, mine.id));
    const before = await contents();
    expect(await want(reader, { cardId, maxPriceCents: 700 }, 200)).toEqual(again);
    expect(await contents()).toEqual(before);
    const slab = { cardId, copy: 'slab', grader: 'PSA', grade: 'GEM MT 10' };
    const graded = await want(reader, slab, 201);
    expect(graded).toMatchObject({ grade: '10', title: `${mine.title} PSA 10` });
    expect((await want(reader, { ...slab, grade: '10' }, 200)).id).toBe(graded.id);
    await want(reader, { ...slab, grade: undefined }, 201);

    const people = await Promise.all(Array.from({ length: 5 }, () => api.addPerson()));
    for (const person of people) {
      const at = await Promise.all(Array.from({ length: 6 }, () => want(person, { cardId })));
      expect(new Set(at.map(({ id }) => id)).size).toBe(1);
    }
  });

  it.each(['cardId', 'card'])('has the player that is named last, here by %s', async (by) => {
    const [{ sellerId }, reader, card] = [await addSeller(), await api.addPerson(), newCard()];
    const mistake = { ...card, player: 'Mike Truot' };
    const mine = await want(reader, { card: mistake, maxPriceCents: 400 }, 201);
    const cardId = await addCard(card);
    const first = await api.addItem(sellerId, { cardId, visibility: 'live' });
    const right = await want(reader, by === 'card' ? { card } : { cardId }, 200);
    const title = mine.title.replace('Truot', 'Trout');
    expect(right).toMatchObject({ id: mine.id, title, cardId, offered: { count: 1 } });

    const second = await api.addItem(sellerId, { cardId, visibility: 'live' });
    await tell(first, second); // the first one was in the answer
    expect(await newsOf(reader)).toEqual([{ kind: 'want_offered', count: 1, refId: second }]);
  });

  it('refuses what makes no sense, before the database sees it', async () => {
    const { reader, cardId } = await createScene();
    const card = { ...newCard(), year: 'last year' };
    for (const [body, error] of [
      [{ cardId, grader: 'PSA' }, field('/grader', 'only_for_a_slab')],
      [{ cardId, copy: 'raw', grader: 'PSA', grade: '9' }, field('/grader', 'only_for_a_slab')],
      [{ cardId, copy: 'slab', grade: '9' }, field('/grader', 'required')],
      [{ cardId, copy: 'slab', grader: 'PSA', grade: '9.5' }, field('/grade', 'not_a_grade')],
      [{ card }, field('/card/year', 'not_a_year')],
    ] as const) {
      expect(await want(reader, body, 400)).toMatchObject(error);
    }
    for (const body of [{}, { cardId, card: newCard() }, { cardId, maxPriceCents: 0 }]) {
      await want(reader, body, 400);
    }
    await want(reader, { cardId: crypto.randomUUID() }, 404);
  });

  it('asks about another player, but never tells what a seller has at home', async () => {
    const [reader, { sellerId }] = [await api.addPerson(), await addSeller()];
    const card = newCard();
    const cardId = await addCard(card);
    const { insertName: _, variation: __, parallel: ___, ...typed } = card;
    expect(await want(reader, { card: { ...typed, player: 'Aaron Judge' } }, 409)).toMatchObject({
      error: {
        code: 'other_player',
        details: [
          { path: '/card/player', issue: 'other_player', known: 'Mike Trout' },
          { path: '/cardId', issue: cardId },
        ],
      },
    });
    await api.db.update(cards).set({ sellerId, source: 'seller' }).where(eq(cards.id, cardId));
    const mine = await want(reader, { card: { ...typed, player: 'Aaron Judge' } }, 201);
    expect(mine.cardId).toBeNull();
    await want(reader, { cardId }, 404);
  });

  it('never says that a seller has the same card at home', async () => {
    const [reader, { owner }] = [await api.addPerson(), await addSeller()];
    const card = newCard();
    await send(owner, 'POST', '/items', { card, ships: false });
    expect((await want(reader, { card }, 201)).cardId).toBeNull();
    const { wants } = await send<{ wants: Want[] }>(reader, 'GET', '/wants');
    expect(wants.map(({ cardId }) => cardId)).toEqual([null]);
  });

  it('is full at some point, also for ten requests at once', async () => {
    const { reader } = await createScene();
    const { perPerson } = businessConfig.wants;
    const [first] = await api.db.select().from(wantItems).where(eq(wantItems.userId, reader.id));
    if (first === undefined) throw new Error('No want');
    const { id: _id, ...values } = first;
    const rows = Array.from({ length: perPerson - 2 }, (_, index) => ({
      ...values,
      productKey: `another card ${index}`,
    }));
    await api.db.insert(wantItems).values(rows);
    const tries = await Promise.all(
      Array.from({ length: 10 }, () => {
        const { insertName: _, variation: __, parallel: ___, ...card } = newCard();
        return api.call(reader, 'POST', '/v1/wants', { card });
      }),
    );
    const refused = tries.filter(({ statusCode }) => statusCode !== 201);
    expect(refused).toHaveLength(9);
    for (const response of refused) {
      expect(response.json()).toMatchObject({ error: { code: 'too_many_wants' } });
    }
    const list = await send<{ count: number; limit: number; wants: Want[]; next: string }>(
      reader,
      'GET',
      '/wants?limit=100',
    );
    expect(list).toMatchObject({ count: perPerson, limit: perPerson });
    let [seen, next] = [list.wants.map(({ id }) => id), list.next as string | null];
    while (next !== null) {
      const page: typeof list = await send(reader, 'GET', `/wants?limit=100&after=${next}`);
      seen = [...seen, ...page.wants.map(({ id }) => id)];
      ({ next } = page);
    }
    expect(new Set(seen).size).toBe(perPerson);
  });

  it('is as empty for someone else as if it was not there', async () => {
    const { reader, want: mine, itemId } = await createScene();
    const { headers } = await api.call(reader, 'GET', '/v1/wants');
    expect(headers['cache-control']).toBe('no-store');
    await change(itemId, { visibility: 'live' });
    const stranger = await api.addPerson();
    const missing = crypto.randomUUID();
    for (const id of [mine.id, missing]) {
      await send(stranger, 'PATCH', `/wants/${id}`, { maxPriceCents: 1 }, 404);
      await send(stranger, 'DELETE', `/wants/${id}`, undefined, 404);
      await send(stranger, 'GET', `/wants/matches?wantId=${id}`, undefined, 404);
    }
    expect(await itemsOf(stranger)).toEqual([]);
    expect((await matchesOf(reader, `?wantId=${mine.id}`)).matches).toHaveLength(1);
    await send(reader, 'DELETE', `/wants/${mine.id}`, undefined, 204);
    await send(reader, 'DELETE', `/wants/${mine.id}`, undefined, 404);
    expect(await itemsOf(reader)).toEqual([]);
  });

  it('shows what is offered page by page, what came last first', async () => {
    const { reader, sellerId, cardId, itemId } = await createScene();
    const itemIds = [itemId];
    for (let count = 1; count < 7; count += 1)
      itemIds.push(await api.addItem(sellerId, { cardId }));
    for (const id of itemIds) {
      await change(id, { visibility: 'live' });
      await tell(id);
    }
    const seen: string[] = [];
    let query = '?limit=2';
    for (;;) {
      const { matches, next } = await matchesOf(reader, query);
      seen.push(...matches.map(({ listing }) => listing.id));
      if (next === null) break;
      query = `?limit=2&after=${next}`;
    }
    expect(seen).toEqual(itemIds.toReversed());
    await send(reader, 'GET', '/wants/matches?after=nonsense', undefined, 400);
  });

  it('never says how long an item has been listed before someone looked for it', async () => {
    const long = new Date(Date.now() - 200 * DAY);
    const start = Date.now();
    const [showId, wanted] = [await api.addShow(), await api.addPerson()];
    const [{ owner, sellerId }, cardId] = [await addSeller(), await addCard()];
    await api.addBooth(showId, sellerId);
    const listed = { cardId, visibility: 'live', firstListedAt: long } as const;
    const [free, held] = [await api.addItem(sellerId, listed), await api.addItem(sellerId, listed)];
    await api.holdItem(held);
    // Two ways to have an item in the list that nobody was told about: a hold that ends, and a block.
    const blocker = await api.addPerson();
    await block(blocker.id, owner.id);
    for (const who of [wanted, blocker]) await want(who, { cardId }, 201);
    // A want that is older than the listing, but only at a price that nobody would ask.
    const { id } = await want(blocker, { cardId, copy: 'raw', maxPriceCents: 1 }, 201);
    const older = { createdAt: new Date(0), updatedAt: new Date(0) };
    await api.db.update(wantItems).set(older).where(eq(wantItems.id, id));
    await send(blocker, 'PATCH', `/wants/${id}`, { maxPriceCents: null });
    await api.db.delete(blocks).where(eq(blocks.blockerId, blocker.id));
    await change(held, { saleState: 'available' });
    for (const who of [wanted, blocker]) {
      const wants = who === blocker ? [`?wantId=${id}`] : [];
      for (const query of ['', `?showId=${showId}`, ...wants]) {
        const { matches } = await matchesOf(who, query);
        expect(matches.map(({ listing }) => listing.id).toSorted()).toEqual(
          [free, held].toSorted(),
        );
        for (const { since } of matches) expect(Date.parse(since)).toBeGreaterThan(start - 1_000);
      }
      const { next } = await matchesOf(who, '?limit=1');
      const [microseconds] = Buffer.from(String(next), 'base64url').toString().split('|');
      expect(Number(microseconds) / 1_000).toBeGreaterThan(start - 1_000);
    }
  });

  it('is a list to walk along at a show', async () => {
    const { reader, cardId } = await createScene();
    const showId = await api.addShow();
    const soon = await api.addShow({ startsAt: new Date(Date.now() + DAY) });
    const atTable = async (tableNumber: string | null, values: ItemValues = {}, isBusy = false) => {
      const { sellerId } = await addSeller();
      await api.addBooth(showId, sellerId, { tableNumber });
      if (isBusy) await api.addBooth(soon, sellerId);
      return api.addItem(sellerId, { cardId, visibility: 'next_show', ...values });
    };
    const tables = ['A12', '22', null, '3', 'A2'];
    const found = new Map<string | null, string>();
    for (const table of tables) found.set(table, await atTable(table));
    await atTable('5', { visibility: 'private' });
    await atTable('6', {}, true); // for their next show, which is an earlier one
    found.set('B1', await atTable('B1', { visibility: 'live' }, true));
    const elsewhere = await addSeller();
    await api.addItem(elsewhere.sellerId, { cardId, visibility: 'live' });

    const { matches, next } = await matchesOf(reader, `?showId=${showId}`);
    const inOrder = ['3', '22', 'A2', 'A12', 'B1', null].map((table) => found.get(table));
    expect(matches.map(({ listing }) => listing.id)).toEqual(inOrder);
    expect(next).toBeNull();
    await send(reader, 'GET', `/wants/matches?showId=${showId}&after=x`, undefined, 400);
    await send(reader, 'GET', `/wants/matches?showId=${crypto.randomUUID()}`, undefined, 404);
  });

  it('is in no log of ours, no job and no answer of a seller', async () => {
    const {
      owner,
      reader,
      cardId,
      itemId,
      want: mine,
    } = await createScene({ maxPriceCents: 77_777 });
    await send(owner, 'POST', '/items/bulk', { itemIds: [itemId], visibility: 'next_show' });
    await worker.runAll();
    await send(reader, 'PATCH', `/wants/${mine.id}`, { maxPriceCents: 88_888 });
    await send(reader, 'DELETE', `/wants/${mine.id}`);
    expect(await newsOf(owner)).toEqual([]);
    // As a value, and not as a part of a random id.
    const secrets = [mine.id, reader.id, /[\s:]77777\b/, /[\s:]88888\b/];
    const kept = await api.database.query(
      `select to_jsonb(a)::text as text from app.audit_log a union all select data::text from pgboss.job`,
    );
    const answers = [`/items/${itemId}`, '/items', '/notifications'].map((path) =>
      api.call(owner, 'GET', `/v1${path}`),
    );
    const texts = [
      ...kept.map(({ text }) => String(text)),
      ...(await Promise.all(answers)).map(({ body }) => body),
      (await api.call(undefined, 'GET', `/v1/listings/${itemId}`)).body,
      (await api.call(undefined, 'GET', `/v1/cards/${cardId}`)).body,
    ];
    expect(texts.length).toBeGreaterThan(5);
    for (const secret of secrets) {
      expect(texts.filter((text) => text.search(secret) >= 0)).toEqual([]);
    }
  });
});

/** The same again and again, a few at the same moment. */
const inTurns = async (count: number, atOnce: number, work: (index: number) => Promise<void>) => {
  let next = 0;
  const one = async () => {
    while (next < count) await work(next++);
  };
  await Promise.all(Array.from({ length: atOnce }, one));
};

describe('at the same moment', () => {
  it('a card is published and someone puts it on their list: it is in the answer or told, never neither', async () => {
    const { sellerId } = await addSeller();
    const seen = { inAnswer: 0, told: 0, neither: 0 };
    let requestTook = 50;
    await inTurns(300, 10, async () => {
      const reader = await api.addPerson();
      const cardId = await addCard();
      const itemId = await api.addItem(sellerId, { cardId });
      const publish = async () => {
        await setTimeout(Math.random() * requestTook * 1.5);
        await change(itemId, { visibility: 'live' });
        await tell(itemId);
      };
      const add = async () => {
        const start = performance.now();
        const mine = await want(reader, { cardId }, 201);
        requestTook = performance.now() - start;
        return mine;
      };
      const [mine] = await Promise.all([add(), publish()]);
      const isTold = (await newsOf(reader)).length > 0;
      if (mine.offered.count > 0) seen.inAnswer += 1;
      else seen[isTold ? 'told' : 'neither'] += 1;
    });
    expect(seen.neither).toBe(0);
    // Both have happened, so the two were really at the same moment.
    expect(seen.inAnswer).toBeGreaterThan(10);
    expect(seen.told).toBeGreaterThan(10);
  });

  it('a want is saved before anyone looks for what fits, so the job of a listing finds it', async () => {
    const [reader, cardId] = [await api.addPerson(), await addCard()];
    let request: Promise<Want> | undefined;
    await withTransaction(worker.pool, async (tx) => {
      await tx.execute(sql`lock table app.listings in access exclusive mode`); // now nobody can look
      request = want(reader, { cardId }, 201);
      await expect
        .poll(() => api.db.$count(wantItems, eq(wantItems.userId, reader.id)), { timeout: 5_000 })
        .toBe(1);
    });
    expect((await request)?.offered.count).toBe(0);
  });

  it('wants are deleted while the job runs, and nothing fails', async () => {
    const { sellerId } = await addSeller();
    const cardId = await addCard();
    const itemIds = await Promise.all(
      Array.from({ length: 40 }, () => api.addItem(sellerId, { cardId, visibility: 'live' })),
    );
    const { productKey, card } = await wantOf(cardId);
    await inTurns(12, 1, async () => {
      const people = await addPeople(60);
      const wantIds = people.map(() => crypto.randomUUID());
      await api.db.insert(wantItems).values(
        people.map((userId, index) => ({
          id: wantIds[index] ?? '',
          userId,
          productKey,
          card,
          copy: 'any' as const,
        })),
      );
      const remove = inTurns(wantIds.length, 5, async (index) => {
        await api.db.delete(wantItems).where(eq(wantItems.id, wantIds[index] ?? ''));
      });
      await Promise.all([tell(...itemIds), tell(...itemIds), remove]);
    });
    expect(await api.db.$count(wantItems, eq(wantItems.productKey, productKey))).toBe(0);
  });

  it('thirty jobs and a seller who changes everything: no deadlock, and each item is told once', async () => {
    const { owner, sellerId } = await addSeller();
    await api.db.execute(sql`update app.seller_accounts set plan = 'team', granted_plan = 'team'
      where id = ${sellerId}`);
    const cardIds = await Promise.all(Array.from({ length: 10 }, () => addCard()));
    const people = await addPeople(40);
    for (const cardId of cardIds) {
      const { productKey, card } = await wantOf(cardId);
      const row = { productKey, card, copy: 'any' as const };
      await api.db.insert(wantItems).values(people.map((userId) => ({ ...row, userId })));
    }
    const itemIds = await Promise.all(
      Array.from({ length: 200 }, (_, index) =>
        api.addItem(sellerId, { cardId: cardIds[index % 10] ?? '', visibility: 'live' }),
      ),
    );
    const some = (count: number) => itemIds.toSorted(() => Math.random() - 0.5).slice(0, count);
    const jobs = Array.from({ length: 30 }, () => tell(...some(150)));
    const changes = inTurns(16, 4, async (index) => {
      const visibility = index % 2 === 0 ? 'next_show' : 'live';
      await send(owner, 'POST', '/items/bulk', { itemIds: some(100), visibility });
    });
    await Promise.all([...jobs, changes]);
    await tell(...itemIds);
    const rows = await api.db.execute<{ user_id: string; rows: number; count: number }>(sql`
      select user_id, count(*)::int as rows, sum(count)::int as count from app.notifications
      where user_id = any(${sql.param(people)}::uuid[]) group by user_id`);
    expect(rows.rows).toHaveLength(people.length);
    expect(new Set(rows.rows.map((row) => `${row.rows} ${row.count}`))).toEqual(new Set(['1 200']));
  });

  it.each([
    [500, 1_000],
    [100, 5_000],
  ])(
    '%i items that %i people want, and an offer for one of them',
    { timeout: 240_000 },
    async (copies, readers) => {
      const { sellerId } = await addSeller();
      const cardId = await addCard();
      const people = await addPeople(readers);
      const { productKey, card } = await wantOf(cardId);
      const row = { productKey, card, copy: 'any' as const };
      await api.db.insert(wantItems).values(people.map((userId) => ({ ...row, userId })));
      const itemIds = Array.from({ length: copies }, () => crypto.randomUUID());
      const copy = { sellerId, cardId, ships: false, visibility: 'live' } as const;
      await api.db.insert(items).values(itemIds.map((id) => ({ id, ...copy })));
      const [startsAt, endsAt] = [new Date(Date.now() - 60_000), new Date(Date.now() + 600_000)];
      await api.addBooth(await api.addShow({ startsAt, endsAt }), sellerId);

      const start = performance.now();
      const job = tell(...itemIds);
      const waits: number[] = [];
      await inTurns(40, 1, async () => {
        const buyer = await api.addPerson();
        const itemId = itemIds[Math.floor(Math.random() * itemIds.length)] ?? '';
        const offer = { channel: 'booth', amountCents: 100 };
        const from = performance.now();
        await send(buyer, 'POST', `/items/${itemId}/offers`, offer, 201);
        waits.push(performance.now() - from);
        await setTimeout(50);
      });
      await job;
      const took = performance.now() - start;
      const [sum] = await api.database.query(
        `select count(*)::int as people, min(count)::int as least, max(count)::int as most
       from app.notifications where user_id = any($1)`,
        [people],
      );
      expect(sum).toEqual({ people: readers, least: copies, most: copies });
      expect(Math.max(...waits)).toBeLessThan(took / 10);
      // What one transaction has written has the same xmin. With all of it at once the job went over the time
      // that a statement may take, and did so again each time.
      const steps = await api.database.query(
        `select count(*)::int as rows from app.want_matches where item_id = any($1) group by xmin::text`,
        [itemIds],
      );
      expect(steps.map(({ rows }) => rows)).toEqual(Array.from({ length: 25 }, () => 20_000));
    },
  );
});

/** Without a request for each, because there are many. */
async function addPeople(count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, () => crypto.randomUUID());
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  await api.db.insert(users).values(
    ids.map((id) => ({
      id,
      handle: `m_${id.slice(0, 13).replace('-', '_')}`,
      displayName: 'M',
      ...age,
    })),
  );
  return ids;
}
async function wantOf(cardId: string) {
  const [row] = await api.db.select().from(cards).where(eq(cards.id, cardId));
  if (row === undefined) throw new Error('No card');
  return { productKey: row.identityKey, card: row };
}

it('a match that was rolled back is told by the next try', async () => {
  const { reader, itemId } = await createScene();
  await change(itemId, { visibility: 'live' });
  const failed = withTransaction(worker.pool, async (tx) => {
    await tx.execute(sql`lock table app.notifications in access exclusive mode`);
    throw new Error('no');
  });
  await expect(failed).rejects.toThrow('no');
  await tell(itemId);
  expect(await newsOf(reader)).toHaveLength(1);
});

it('has made no mistake that someone would have to look at', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
