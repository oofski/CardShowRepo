import { businessConfig } from '@app/config';
import {
  blocks,
  follows,
  items,
  listings,
  lockItem,
  notifications,
  users,
  withTransaction,
} from '@app/db';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { type QuickWorker, startQuickWorker } from './quick-worker.ts';

// What people follow, through the real routes and the real jobs.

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
interface Follow {
  id: string;
  itemId: string | null;
  sellerHandle: string | null;
  showId: string | null;
}
interface Followed {
  id: string;
  since: string;
  itemTitle: string | null;
  firstPriceCents: number | null;
  listing: { id: string; price: { cents: number | null } } | null;
  seller: { handle: string } | null;
  show: { id: string; boothCount: number; days: unknown[] } | null;
}

async function send<T>(
  who: Person,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: Body,
  status = 200,
) {
  const response = await api.call(who, method, `/v1${path}`, body);
  expect(`${response.statusCode} ${response.statusCode === status ? '' : response.body}`).toBe(
    `${status} `,
  );
  expect(response.headers['cache-control']).toBe('no-store');
  return (response.body === '' ? undefined : response.json()) as T;
}
const follow = (who: Person, body: Body, status = 201) =>
  send<Follow>(who, 'POST', '/follows', body, status);
const list = async (who: Person, what: string, query = '') =>
  send<{ follows: Followed[]; next: string | null }>(who, 'GET', `/follows?what=${what}${query}`);
const newsOf = async (who: Person) => {
  const rows = await api.db.select().from(notifications).where(eq(notifications.userId, who.id));
  return rows.map(({ kind, count, refId }) => ({ kind, count, refId }));
};
const change = (itemId: string, values: ItemValues) =>
  api.db.update(items).set(values).where(eq(items.id, itemId));
const tell = (...itemIds: string[]) => worker.run('listings.changed', { itemIds });

async function createScene(values: ItemValues = {}) {
  const [owner, reader] = [await api.addPerson(), await api.addPerson()];
  const sellerId = await api.addSeller(owner);
  const item = { visibility: 'live', priceCents: 500, ...values } as const;
  const itemId = await api.addItem(sellerId, item);
  return { owner, sellerId, reader, itemId };
}
const suspend = (who: Person) =>
  api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, who.id));
const block = (who: Person, whom: Person) =>
  api.db.insert(blocks).values({ blockerId: who.id, blockedId: whom.id });

/** Of the requests and jobs that wait for a lock. */
const countWaiting = async () => {
  const [row] = await api.database.query(
    `select count(*)::int as count from pg_stat_activity
     where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return row?.['count'];
};

describe('an item', () => {
  /** 'item_cheaper 2, item_for_sale 1' */
  const heard = async (reader: Person) =>
    (await newsOf(reader))
      .map(({ kind, count }) => `${kind} ${count}`)
      .toSorted()
      .join(', ');

  it('is news when it costs less than ever, and only then', async () => {
    const { reader, itemId } = await createScene();
    await follow(reader, { itemId });
    const steps: [ItemValues, string][] = [
      [{ priceCents: 500 }, ''],
      [{ priceCents: 700 }, ''],
      [{ priceCents: 500 }, ''],
      [{ priceCents: 499 }, 'item_cheaper 1'],
      [{ priceCents: 600 }, 'item_cheaper 1'],
      [{ priceCents: 499 }, 'item_cheaper 1'],
      [{ visibility: 'teaser', priceCents: 100 }, 'item_cheaper 1'], // nobody may learn this price
      [{ visibility: 'live', priceCents: null }, 'item_cheaper 1'],
      [{ priceCents: 900 }, 'item_cheaper 1'],
      [{ visibility: 'teaser' }, 'item_cheaper 1'],
      [{ visibility: 'next_show', priceCents: 600 }, 'item_cheaper 1'], // less than last time, and not than ever
      [{ priceCents: 400 }, 'item_cheaper 2'],
      [{ visibility: 'private', priceCents: 300 }, 'item_cheaper 2'],
    ];
    for (const [values, news] of steps) {
      await change(itemId, values);
      await tell(itemId);
      await tell(itemId);
      expect([values, await heard(reader)]).toEqual([values, news]);
    }
  });

  it('is news with its first price, when it had none', async () => {
    const { reader, itemId } = await createScene({ priceCents: null });
    await follow(reader, { itemId });
    const [saved] = await api.db.select().from(follows).where(eq(follows.itemId, itemId));
    expect(saved?.lowPriceCents).toBeNull();
    await change(itemId, { priceCents: 900 });
    await tell(itemId);
    expect(await newsOf(reader)).toEqual([{ kind: 'item_cheaper', count: 1, refId: itemId }]);
  });

  it.each<[string, ItemValues]>([
    ['with its price', {}],
    ['with "Ask me"', { priceCents: null }],
    ['at the next show', { visibility: 'next_show' }],
  ])('that somebody follows as a teaser is news when it is for sale: %s', async (_name, then) => {
    const { reader, itemId } = await createScene({ visibility: 'teaser', priceCents: 200 });
    await follow(reader, { itemId });
    for (const visibility of ['private', 'teaser'] as const) {
      await change(itemId, { visibility });
      await tell(itemId);
    }
    expect(await heard(reader)).toBe('');
    await change(itemId, { visibility: 'live', ...then });
    await tell(itemId);
    await tell(itemId);
    expect(await newsOf(reader)).toEqual([{ kind: 'item_for_sale', count: 1, refId: itemId }]);
    const { notifications: shown } = await send<{ notifications: object[] }>(
      reader,
      'GET',
      '/notifications',
    );
    const text = 'A card that you follow is for sale now';
    // An app of the first version knows no other kind for it.
    expect(shown).toMatchObject([
      { text, kind: 'item_cheaper', opens: { what: 'listing', id: itemId } },
    ]);
    // Now they know this price, and only a lower one is news. The first one after "Ask me" is lower than none.
    const known = then.priceCents === null ? 1 : 0;
    for (const [priceCents, cheaper] of [
      [200, known],
      [300, known],
      [100, known + 1],
      [150, known + 1],
    ] as const) {
      await change(itemId, { priceCents });
      await tell(itemId);
      const found = (await newsOf(reader)).find(({ kind }) => kind === 'item_cheaper');
      expect([priceCents, found?.count ?? 0]).toEqual([priceCents, cheaper]);
    }
  });

  it('that goes back and forth between "Coming soon" and "For sale" is news once for each follow', async () => {
    const { reader: waiting, itemId } = await createScene({ visibility: 'teaser' });
    const early = await api.addPerson(); // knows it for sale before it is a teaser again
    const goBackAndForth = async () => {
      for (const visibility of ['teaser', 'live', 'teaser', 'next_show', 'live'] as const) {
        await change(itemId, { visibility });
        await tell(itemId);
        // After that the next one would come at once, and not after a day.
        for (const who of [waiting, early]) {
          await send(who, 'POST', '/notifications/read', { all: true }, 204);
        }
      }
    };
    await follow(waiting, { itemId });
    await change(itemId, { visibility: 'live' });
    await tell(itemId);
    await follow(early, { itemId });
    await goBackAndForth();
    await goBackAndForth();
    expect(await newsOf(waiting)).toEqual([{ kind: 'item_for_sale', count: 1, refId: itemId }]);
    expect(await newsOf(early)).toEqual([]);
    // Somebody who starts again while it is a teaser waits for it again.
    await change(itemId, { visibility: 'teaser' });
    const { follows: mine } = await send<{ follows: Follow[] }>(early, 'GET', '/follows/ids');
    await send(early, 'DELETE', `/follows/${mine[0]?.id}`, undefined, 204);
    await follow(early, { itemId });
    await goBackAndForth();
    expect(await newsOf(early)).toEqual([{ kind: 'item_for_sale', count: 1, refId: itemId }]);
  });

  it('keeps the first price that somebody has known, whatever comes after it', async () => {
    /** What they follow it with, what happens to it, and what stays. */
    const cases: [string, ItemValues, ItemValues[], number | null][] = [
      ['for sale', {}, [{ priceCents: 700 }, { priceCents: 300 }, { priceCents: 400 }], 500],
      ['a teaser', { visibility: 'teaser' }, [{ visibility: 'live' }, { priceCents: 300 }], 500],
      ['a teaser for ever', { visibility: 'teaser' }, [{ priceCents: 300 }], null],
      [
        'a teaser, then Ask me',
        { visibility: 'teaser' },
        [{ visibility: 'live', priceCents: null }, { priceCents: 800 }, { priceCents: 700 }],
        800,
      ],
      ['Ask me', { priceCents: null }, [{ priceCents: 900 }, { priceCents: 100 }], 900],
      ['Ask me, always', { priceCents: null }, [{ visibility: 'next_show' }], null],
      ['taken down', {}, [{ visibility: 'private', priceCents: 1 }], 500],
    ];
    for (const [name, before, changes, first] of cases) {
      const { reader, itemId } = await createScene(before);
      await follow(reader, { itemId });
      for (const values of changes) {
        await change(itemId, values);
        await tell(itemId);
        await tell(itemId);
      }
      const [mine] = (await list(reader, 'items')).follows;
      expect([name, mine?.firstPriceCents]).toEqual([name, first]);
    }
  });

  it('never makes up a first price for somebody who has followed it since before we kept that', async () => {
    const { reader, itemId } = await createScene();
    await follow(reader, { itemId });
    // As 0023 leaves one that has had news of another price.
    await api.db.update(follows).set({ firstPriceCents: null }).where(eq(follows.itemId, itemId));
    await change(itemId, { priceCents: 200 });
    await tell(itemId);
    expect(await newsOf(reader)).toHaveLength(1);
    expect((await list(reader, 'items')).follows).toMatchObject([{ firstPriceCents: null }]);
  });

  it('never gets the first price of another card that the item has become', async () => {
    const { owner, reader, itemId } = await createScene({ visibility: 'teaser' });
    await follow(reader, { itemId });
    const identity = { sport: 'golf', brand: 'Upper Deck', year: '2001', setName: 'Tour' } as const;
    const card = { ...identity, cardNumber: '1', player: 'Tiger Woods' };
    const patch = { version: 1, card, visibility: 'live', priceCents: 90_000, ships: false };
    const changed = await api.call(owner, 'PATCH', `/v1/items/${itemId}`, patch);
    expect(changed.statusCode).toBe(200);
    await tell(itemId);
    expect(await heard(reader)).toBe('item_for_sale 1');
    const [now] = (await list(reader, 'items')).follows;
    expect(now).toMatchObject({ firstPriceCents: null, listing: { price: { cents: 90_000 } } });
    await change(itemId, { visibility: 'private' });
    const [gone] = (await list(reader, 'items')).follows;
    expect(gone).toMatchObject({ firstPriceCents: null, listing: null }); // they have never known one
  });

  it('is looked at once more by a job that had to wait, because it can have changed since', async () => {
    const { reader, itemId } = await createScene({ visibility: 'teaser' });
    await follow(reader, { itemId });
    await change(itemId, { visibility: 'live' });
    let job: Promise<void> | undefined;
    await withTransaction(worker.pool, async (tx) => {
      await tx.select().from(follows).where(eq(follows.itemId, itemId)).for('update');
      job = tell(itemId);
      await expect.poll(countWaiting, { timeout: 5_000 }).toBe(1);
      await change(itemId, { visibility: 'teaser' });
    });
    await job;
    expect(await newsOf(reader)).toEqual([]);
    await change(itemId, { visibility: 'live' });
    await tell(itemId);
    expect(await newsOf(reader)).toEqual([{ kind: 'item_for_sale', count: 1, refId: itemId }]);
  });

  it('is none for someone who has blocked the seller, works there now or is suspended', async () => {
    const [blocker, blocked, staff, out] = [
      await createScene(),
      await createScene(),
      await createScene(),
      await createScene(),
    ];
    for (const { reader, itemId } of [blocker, blocked, staff, out])
      await follow(reader, { itemId });
    await block(blocker.reader, blocker.owner);
    await block(blocked.owner, blocked.reader);
    await api.addStaff(staff.sellerId, staff.reader);
    await suspend(out.reader);
    for (const { itemId } of [blocker, blocked, staff, out]) {
      await change(itemId, { priceCents: 100 });
      await tell(itemId);
    }
    const counts = [blocker, blocked, staff, out].map(({ reader }) => newsOf(reader));
    // Whoever is blocked hears of it like everyone else, or the silence would tell them.
    expect((await Promise.all(counts)).map((news) => news.length)).toEqual([0, 1, 0, 0]);
  });

  it('gets cheaper at the moment when someone follows it: they know the price, or are told', async () => {
    const { sellerId } = await createScene();
    await Promise.all(
      Array.from({ length: 100 }, async (_, index) => {
        const reader = await api.addPerson();
        const itemId = await api.addItem(sellerId, { visibility: 'live', priceCents: 500 });
        const lower = async () => {
          await change(itemId, { priceCents: 400 });
          await tell(itemId);
        };
        const both = [follow(reader, { itemId }), lower()];
        await Promise.all(index % 2 === 0 ? both : both.toReversed());
        const [saved] = await api.db.select().from(follows).where(eq(follows.itemId, itemId));
        expect(saved?.lowPriceCents).toBe(400);
      }),
    );
  });

  it('has the price that a seller is changing at this moment, and not the old one', async () => {
    const { reader, itemId } = await createScene();
    let request: Promise<Follow> | undefined;
    await withTransaction(worker.pool, async (tx) => {
      await lockItem(tx, itemId); // as everyone who changes one
      await tx.update(items).set({ priceCents: 400 }).where(eq(items.id, itemId));
      request = follow(reader, { itemId });
      await expect.poll(countWaiting, { timeout: 5_000 }).toBe(1);
    });
    await request;
    const [saved] = await api.db.select().from(follows).where(eq(follows.itemId, itemId));
    expect(saved?.lowPriceCents).toBe(400);
  });

  it('that thousands follow is told to all of them, in steps that are not too big', async () => {
    const { sellerId } = await createScene();
    const values = { visibility: 'live', priceCents: 500 } as const;
    const all = await Promise.all([1, 2, 3].map(() => api.addItem(sellerId, values)));
    await api.db.execute(sql`
      insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
      select md5('many' || n)::uuid, 'many_' || n, 'Many', 18, now() from generate_series(1, 8000) n`);
    await api.db.execute(sql`
      insert into app.follows (user_id, item_id, item_title, item_seller_id, low_price_cents)
      select users.id, items.id, 'A card', seller_id, 501 from app.users, app.items
      where handle like 'many\\_%' and items.id = any(${sql.param(all)}::uuid[])`);
    await tell(...all);
    const steps = await api.database.query(
      `select count(*)::int as rows from app.notifications where group_id = any($1) group by xmin::text`,
      [all],
    );
    expect(new Set(steps.map(({ rows }) => rows))).toEqual(new Set([16_000, 8_000]));
  });

  it('is told once, also by twenty jobs at once', async () => {
    const { sellerId } = await createScene();
    const itemIds = await Promise.all(
      Array.from({ length: 20 }, () =>
        api.addItem(sellerId, { visibility: 'live', priceCents: 500 }),
      ),
    );
    const people = await Promise.all(Array.from({ length: 5 }, () => api.addPerson()));
    for (const reader of people) for (const itemId of itemIds) await follow(reader, { itemId });
    await api.db.update(items).set({ priceCents: 300 }).where(eq(items.sellerId, sellerId));
    await Promise.all(
      Array.from({ length: 20 }, () => tell(...itemIds.toSorted(() => Math.random() - 0.5))),
    );
    for (const reader of people) {
      const news = await newsOf(reader);
      expect(news).toHaveLength(itemIds.length);
      expect(new Set(news.map(({ count }) => count))).toEqual(new Set([1]));
    }
  });
});

describe('how many people watch an item', () => {
  it('is counted by the first job of the day, which writes everything anew', async () => {
    Object.assign(businessConfig.watchers, { since: '2020-01-01' });
    const { itemId } = await createScene();
    const crowd = await Promise.all([1, 2, 3, 4].map(() => api.addPerson()));
    for (const who of crowd) await follow(who, { itemId });
    const read = async () => {
      const page = await api.call(undefined, 'GET', `/v1/listings/${itemId}`);
      return page.json<{ watchers?: number }>().watchers;
    };
    const passDay = async () => {
      await api.db.execute(sql`update app.item_watchers set counted_on = counted_on - 1`);
      await api.db.execute(sql`update app.follows set created_at = created_at - interval '1 day'`);
    };
    await worker.run('people.count', {});
    expect(await read()).toBeUndefined();
    await passDay();
    await worker.run('people.count', {});
    await worker.run('people.count', {});
    expect(await read()).toBe(4);
    const [first, second] = crowd;
    await suspend(first ?? (await api.addPerson()));
    await suspend(second ?? (await api.addPerson()));
    await worker.run('people.count', {});
    expect(await read()).toBe(4);
    await passDay();
    await worker.run('people.count', {});
    expect(await read()).toBeUndefined();
  });
});

describe('a seller', () => {
  const published = (itemId: string, minutesAgo: number) =>
    api.db
      .update(listings)
      .set({ listedAt: sql`now() - make_interval(mins => ${minutesAgo})` })
      .where(eq(listings.itemId, itemId));
  const followedSince = (sellerId: string, hoursAgo: number) =>
    api.db
      .update(follows)
      .set({ toldUntil: sql`now() - make_interval(hours => ${hoursAgo})` })
      .where(eq(follows.sellerId, sellerId));
  const run = () => worker.run('follows.tell', {});

  it('is news once an hour, with the number of new cards', async () => {
    const { owner, sellerId, reader, itemId } = await createScene();
    await published(itemId, 60);
    const { handle: sellerHandle } = owner;
    expect(await follow(reader, { sellerHandle })).toMatchObject({ sellerHandle, itemId: null });
    await run();
    expect(await newsOf(reader)).toEqual([]); // it was there before

    await followedSince(sellerId, 2);
    const fresh = [await api.addItem(sellerId, { visibility: 'live' }), itemId];
    for (const id of fresh) await published(id, 30);
    const last = await api.addItem(sellerId, { visibility: 'teaser' });
    await published(last, 3); // someone could still be publishing with this time
    await Promise.all([run(), run()]);
    const news = { kind: 'seller_listed', refId: sellerId };
    expect(await newsOf(reader)).toEqual([{ ...news, count: 2 }]);
    await run();
    expect(await newsOf(reader)).toEqual([{ ...news, count: 2 }]);

    await published(last, 5);
    await run();
    expect(await newsOf(reader)).toEqual([{ ...news, count: 3 }]);
    const { notifications: shown } = await send<{ notifications: object[] }>(
      reader,
      'GET',
      '/notifications',
    );
    expect(shown).toMatchObject([
      {
        text: 'A seller that you follow has new cards',
        title: 'Test Person',
        opens: { what: 'seller', id: owner.handle },
        as: null,
        sellerId: null,
      },
    ]);
  });

  it('tells nothing old after a worker was away, and nothing about whom they have blocked', async () => {
    const [old, blocked, more] = [await createScene(), await createScene(), await createScene()];
    for (const { owner, sellerId, reader, itemId } of [old, blocked, more]) {
      await follow(reader, { sellerHandle: owner.handle });
      await followedSince(sellerId, 24 * 9);
      await published(itemId, 60 * 40);
    }
    await published(old.itemId, 60 * 49);
    await block(blocked.reader, blocked.owner);
    await run();
    const counts = [old, blocked, more].map(async ({ reader }) => (await newsOf(reader)).length);
    expect(await Promise.all(counts)).toEqual([0, 0, 1]);
  });

  it('with more followers than one step takes is told to all of them', async () => {
    const { sellerId, itemId } = await createScene();
    await api.db.execute(sql`
      insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
      select md5('fan' || n)::uuid, 'fan_' || n, 'Fan', 18, now() from generate_series(1, 2500) n`);
    await api.db.execute(sql`
      insert into app.follows (user_id, seller_id, told_until)
      select id, ${sellerId}, now() - interval '1 hour' from app.users where handle like 'fan\\_%'`);
    await published(itemId, 10);
    await run();
    const isIt = and(eq(notifications.groupId, sellerId), eq(notifications.count, 1));
    expect(await api.db.$count(notifications, isIt)).toBe(2_500);
  });
});

describe('what someone follows', () => {
  it('is a list for each kind, and one of all ids', async () => {
    const { owner, reader, itemId } = await createScene();
    const showId = await api.addShow();
    const mine = [
      await follow(reader, { itemId }),
      await follow(reader, { sellerHandle: owner.handle }),
      await follow(reader, { showId }),
    ];
    for (const { id: _id, ...body } of mine) {
      const [[field, value]] = Object.entries(body).filter(([, one]) => one !== null) as [
        [string, string],
      ];
      const again = await follow(reader, { [field]: value }, 200);
      expect(mine).toContainEqual(again);
    }
    const { follows: ids } = await send<{ follows: Follow[] }>(reader, 'GET', '/follows/ids');
    expect(ids).toEqual(mine.toReversed());

    const [cards, sellers, shows] = [
      await list(reader, 'items'),
      await list(reader, 'sellers'),
      await list(reader, 'shows'),
    ];
    const nothing = { itemTitle: null, listing: null, seller: null, show: null };
    expect(cards.follows).toMatchObject([
      {
        ...nothing,
        itemTitle: '2024 Topps Chrome Shohei Ohtani #1',
        listing: { id: itemId },
      },
    ]);
    expect(sellers.follows).toMatchObject([{ ...nothing, seller: { handle: owner.handle } }]);
    expect(shows.follows).toMatchObject([{ ...nothing, show: { id: showId, boothCount: 0 } }]);

    await change(itemId, { visibility: 'private', priceCents: 1 });
    expect((await list(reader, 'items')).follows).toMatchObject([
      { itemTitle: '2024 Topps Chrome Shohei Ohtani #1', listing: null },
    ]);
    for (const { id } of mine) {
      await send(await api.addPerson(), 'DELETE', `/follows/${id}`, undefined, 404);
      await send(reader, 'DELETE', `/follows/${id}`, undefined, 204);
      await send(reader, 'DELETE', `/follows/${id}`, undefined, 404);
    }
    expect((await send<{ follows: Follow[] }>(reader, 'GET', '/follows/ids')).follows).toEqual([]);
  });

  it('has nothing of a seller who is blocked or suspended', async () => {
    const [blocked, blocking, out] = [
      await createScene(),
      await createScene(),
      await createScene(),
    ];
    const reader = await api.addPerson();
    for (const { owner, itemId } of [blocked, blocking, out]) {
      await follow(reader, { itemId });
      await follow(reader, { sellerHandle: owner.handle });
    }
    await block(reader, blocked.owner);
    await block(blocking.owner, reader);
    await suspend(out.owner);
    const { follows: sellers } = await list(reader, 'sellers');
    expect(sellers.map(({ seller }) => seller?.handle)).toEqual([blocking.owner.handle]);
    const { follows: found } = await list(reader, 'items');
    // The item of a suspended seller looks like one that was taken down.
    expect(found.map(({ listing }) => listing?.id ?? null)).toEqual([null, blocking.itemId]);
    const { follows: ids } = await send<{ follows: Follow[] }>(reader, 'GET', '/follows/ids');
    const handles = ids.flatMap(({ sellerHandle }) => sellerHandle ?? []);
    expect(handles.toSorted()).toEqual([blocked.owner.handle, blocking.owner.handle].toSorted());
    expect(ids.filter((one) => Object.values(one).filter(Boolean).length !== 2)).toEqual([]);
  });

  it('is refused when it is their own, or when it is not there for everyone', async () => {
    const { owner, sellerId, reader } = await createScene();
    const staff = await api.addPerson();
    await api.addStaff(sellerId, staff);
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const own = { error: { code: 'own_item' } };
    for (const person of [owner, staff]) {
      expect(await follow(person, { itemId }, 409)).toMatchObject(own);
      expect(await follow(person, { sellerHandle: owner.handle }, 409)).toMatchObject(own);
    }
    const hidden = await api.addItem(sellerId);
    const sold = await api.addItem(sellerId, { visibility: 'live', saleState: 'completed' });
    const missing = crypto.randomUUID();
    const answers = [
      await follow(reader, { itemId: hidden }, 404),
      await follow(owner, { itemId: hidden }, 404),
      await follow(reader, { itemId: sold }, 404),
      await follow(reader, { itemId: missing }, 404),
    ].map((answer) => JSON.stringify(answer).replace(/"requestId":"[^"]*"/, ''));
    expect(new Set(answers).size).toBe(1);
    await follow(owner, { sellerHandle: reader.handle }, 404); // they do not sell
    await follow(reader, { showId: missing }, 404);
    await suspend(owner);
    await follow(reader, { sellerHandle: owner.handle }, 404);
    await follow(reader, { itemId }, 404);
    for (const body of [{}, { itemId, showId: missing }]) await follow(reader, body, 400);
  });

  it('is refused at once for a private item, also while the seller changes it', async () => {
    const { reader, sellerId } = await createScene();
    const itemId = await api.addItem(sellerId);
    await withTransaction(worker.pool, async (tx) => {
      await lockItem(tx, itemId);
      // Whoever waits for the item waits for the end of this, which waits for them.
      expect(await follow(reader, { itemId }, 404)).toMatchObject({ error: { code: 'not_found' } });
    });
  });

  it('is limited, also for ten requests at once', async () => {
    const { reader, sellerId } = await createScene();
    const { perPerson } = businessConfig.follows;
    const [known] = await api.db.select().from(items).where(eq(items.sellerId, sellerId));
    const itemIds = Array.from({ length: perPerson + 9 }, () => crypto.randomUUID());
    const values = { sellerId, cardId: known?.cardId ?? null, visibility: 'live' } as const;
    await api.db.insert(items).values(itemIds.map((id) => ({ id, ...values })));
    const followed = itemIds.slice(0, perPerson - 1);
    const mine = { userId: reader.id, itemTitle: 'A card', itemSellerId: sellerId };
    await api.db.insert(follows).values(followed.map((itemId) => ({ ...mine, itemId })));
    const tries = await Promise.all(
      itemIds
        .slice(perPerson - 1)
        .map((itemId) => api.call(reader, 'POST', '/v1/follows', { itemId })),
    );
    const refused = tries.filter(({ statusCode }) => statusCode !== 201);
    expect(refused).toHaveLength(9);
    for (const answer of refused) {
      expect(answer.json()).toMatchObject({ error: { code: 'too_many_follows' } });
    }
    let [seen, next] = [0, '' as string | null];
    while (next !== null) {
      const after = next === '' ? '' : `&after=${next}`;
      const page = await list(reader, 'items', `&limit=100${after}`);
      seen += page.follows.length;
      ({ next } = page);
    }
    expect(seen).toBe(perPerson);
  });

  it('looks the same for an item that was taken down and one that was deleted', async () => {
    const { owner, sellerId, reader } = await createScene();
    const live = { visibility: 'live' } as const;
    const taken = await api.addItem(sellerId, live);
    const deleted = await api.addItem(sellerId, live);
    const both = [taken, deleted];
    for (const itemId of both) await follow(reader, { itemId });
    const down = { itemIds: [taken], visibility: 'private' };
    expect((await api.call(owner, 'POST', '/v1/items/bulk', down)).statusCode).toBe(200);
    expect((await api.call(owner, 'DELETE', `/v1/items/${deleted}`)).statusCode).toBe(204);
    await tell(...both);

    const idsOf = async () =>
      (await send<{ follows: Follow[] }>(reader, 'GET', '/follows/ids')).follows;
    const seen = async (itemId: string) => {
      const mine = (await idsOf()).find((one) => one.itemId === itemId);
      const { follows: found } = await list(reader, 'items');
      const { statusCode } = await api.call(reader, 'POST', '/v1/follows', { itemId });
      return { ...found.find(({ id }) => id === mine?.id), id: mine?.id !== undefined, statusCode };
    };
    const without = async () =>
      (await Promise.all(both.map(seen))).map(({ since: _since, ...rest }) => rest);
    const itemTitle = '2024 Topps Chrome Shohei Ohtani #1';
    const nothing = { firstPriceCents: null, listing: null, seller: null, show: null };
    const gone = { id: true, itemTitle, ...nothing, statusCode: 404 };
    expect(await without()).toEqual([gone, gone]);
    expect(await newsOf(reader)).toEqual([]);
    // What belongs to someone whom they have blocked is missing, and that may not tell them either.
    await block(reader, owner);
    expect(await without()).toEqual([
      { id: true, statusCode: 404 },
      { id: true, statusCode: 404 },
    ]);
    for (const { id } of await idsOf()) {
      await send(reader, 'DELETE', `/follows/${id}`, undefined, 204);
    }
    expect(await idsOf()).toEqual([]);
  });

  it('is saved or refused while the seller deletes the item', async () => {
    const { owner, sellerId } = await createScene();
    const people = await Promise.all(Array.from({ length: 20 }, () => api.addPerson()));
    await Promise.all(
      people.map(async (reader) => {
        const itemId = await api.addItem(sellerId, { visibility: 'live' });
        const [followed, deleted] = await Promise.all([
          api.call(reader, 'POST', '/v1/follows', { itemId }),
          api.call(owner, 'DELETE', `/v1/items/${itemId}`),
        ]);
        expect(deleted.statusCode).toBe(204);
        expect([201, 404]).toContain(followed.statusCode);
        const isKept = followed.statusCode === 201;
        expect(await api.db.$count(follows, eq(follows.itemId, itemId))).toBe(isKept ? 1 : 0);
      }),
    );
  });
});

it('has made no mistake that someone would have to look at', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
