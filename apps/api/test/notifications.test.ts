import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { booths, items, notifications, sellerAccounts, sellerMembers, users } from '@app/db';
import { findSecrets } from '@app/db/testing';
import { NEWS_KINDS, NEWS_TARGETS } from '@app/domain';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

interface Notification {
  id: string;
  kind: string;
  text: string;
  title: string | null;
  count: number;
  as: string | null;
  sellerId: string | null;
  opens: { what: string; id: string | null };
  isRead: boolean;
}

/** Without the change that it is about. */
async function add(who: Person, values: Partial<typeof notifications.$inferInsert> = {}) {
  const id = randomUUID();
  const row = { kind: 'offer_ended', groupId: randomUUID(), refId: randomUUID() } as const;
  await api.db.insert(notifications).values({ id, userId: who.id, ...row, ...values });
  return id;
}
async function page(who: Person, query = '') {
  const response = await api.call(who, 'GET', `/v1/notifications${query}`);
  expect(`${response.statusCode} ${response.statusCode === 200 ? '' : response.body}`).toBe('200 ');
  expect(response.headers['cache-control']).toBe('no-store');
  return response.json<{ notifications: Notification[]; next: string | null }>();
}
const list = async (who: Person, query = '') => (await page(who, query)).notifications;
const count = async (who: Person) =>
  (await api.call(who, 'GET', '/v1/notifications/count')).json<Record<string, unknown>>();
const read = async (who: Person, body: Record<string, unknown>, status = 204) => {
  const response = await api.call(who, 'POST', '/v1/notifications/read', body);
  expect(response.statusCode).toBe(status);
};

async function createShop() {
  const [owner, staff, buyer] = [
    await api.addPerson({}, { displayName: 'The Shop' }),
    await api.addPerson(),
    await api.addPerson(),
  ];
  const sellerId = await api.addSeller(owner);
  await api.addStaff(sellerId, staff);
  const itemId = await api.addItem(sellerId, { visibility: 'live' });
  return { owner, staff, buyer, sellerId, itemId };
}
const TITLE = '2024 Topps Chrome #1 Shohei Ohtani (base)';

describe('what news is about', () => {
  it('follows the page that opens: a buyer never learns what a private item is now', async () => {
    const { owner, buyer, sellerId, itemId } = await createShop();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id });
    const { saleId } = await api.addOnlineSale(await api.addItem(sellerId), { buyerId: buyer.id });
    await add(buyer, { kind: 'offer_countered', groupId: itemId, refId: offerId });
    await add(buyer, { kind: 'item_cheaper', groupId: itemId, refId: itemId });
    await add(buyer, { kind: 'want_offered', groupId: buyer.id, refId: itemId });
    await add(buyer, { kind: 'sale_paid', groupId: saleId, refId: saleId });
    const seen = async () =>
      (await list(buyer)).map(({ kind, title, opens }) => [kind, title, opens.what, opens.id]);
    const ofDeals = [
      ['sale_paid', TITLE, 'sale', saleId],
      ['offer_countered', TITLE, 'offer', offerId],
    ];
    expect(await seen()).toEqual([
      ofDeals[0],
      ['want_offered', TITLE, 'listing', itemId],
      ['item_cheaper', TITLE, 'listing', itemId],
      ofDeals[1],
    ]);

    const cardId = await api.addCard({ player: 'Somebody Secret' });
    const change = (values: Partial<typeof items.$inferInsert>) =>
      api.db.update(items).set(values).where(eq(items.id, itemId));
    await change({ cardId, visibility: 'private' });
    const gone = [
      ofDeals[0],
      ['want_offered', null, 'listing', null],
      ['item_cheaper', null, 'listing', null],
      ofDeals[1],
    ];
    expect(await seen()).toEqual(gone);
    await change({ visibility: 'teaser' });
    expect((await seen())[1]?.[1]).toContain('Somebody Secret'); // everyone can read it now
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, owner.id));
    expect(await seen()).toEqual(gone);
  });

  it('is a show, a seller, a conversation, or nothing', async () => {
    const { owner, buyer, sellerId, itemId } = await createShop();
    const showId = await api.addShow({ name: 'The Big Show' });
    const boothId = await api.addBooth(showId, sellerId);
    const about = (refId: string) => ({ groupId: refId, refId });
    const thread = await api.call(buyer, 'POST', '/v1/threads', { itemId, body: 'Hello' });
    const threadId = thread.json<{ thread: { id: string } }>().thread.id;
    const bidId = await api.addBid({ buyerId: owner.id, title: 'My bid' });
    const ofShop = { sellerId, ...about(sellerId) };
    await add(owner, { kind: 'booth_changed', sellerId, ...about(boothId) });
    await add(owner, { kind: 'bid_received', ...ofShop });
    await add(owner, { kind: 'bid_ended', ...about(bidId) });
    await add(owner, { kind: 'show_changed', ...about(showId) });
    await add(owner, { kind: 'seller_listed', ...about(sellerId) });
    await add(owner, { kind: 'staff_invited' });
    await add(owner, { kind: 'want_offered', count: 2 });
    const noticeId = randomUUID();
    await add(owner, { kind: 'notice', ...about(noticeId) });
    const seen = (await list(owner)).map(({ title, as, opens }) => [
      title,
      as,
      opens.what,
      opens.id,
    ]);
    expect(seen).toEqual([
      [null, null, 'notice', noticeId],
      [null, null, 'want_matches', null],
      [null, null, 'invites', null],
      ['The Shop', null, 'seller', owner.handle],
      ['The Big Show', null, 'show', showId],
      ['My bid', 'buyer', 'bids', bidId],
      [null, 'seller', 'seller_bids', null],
      ['The Big Show', 'seller', 'booth', boothId],
      [TITLE, 'seller', 'thread', threadId],
    ]);
    await api.db.delete(booths).where(eq(booths.id, boothId));
    expect((await list(owner)).at(-2)).toMatchObject({ title: null, opens: { id: null } });
  });

  it('has no name of a seller who is suspended', async () => {
    const { owner, buyer, sellerId } = await createShop();
    await add(buyer, { kind: 'seller_listed', groupId: sellerId, refId: sellerId });
    const opens = { what: 'seller', id: owner.handle };
    expect(await list(buyer)).toMatchObject([{ title: 'The Shop', opens }]);
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, owner.id));
    const after = await list(buyer);
    expect(after).toMatchObject([{ title: null }]);
    expect(JSON.stringify(after)).not.toContain(owner.handle);
  });

  it('is the same sentence for everyone, apart from the side', async () => {
    const { owner, sellerId } = await createShop();
    await add(owner, { kind: 'sale_paid' });
    await add(owner, { kind: 'sale_paid', sellerId });
    expect((await list(owner)).map(({ text, as }) => [text, as])).toEqual([
      ['A sale is paid. Send it now', 'seller'],
      ['A purchase is paid', 'buyer'],
    ]);
  });
});

it('opens only pages that openapi.json has, because the app is built from it', async () => {
  interface Spec {
    paths: Record<string, { get?: { parameters?: { name: string }[] } }>;
    components: { schemas: { Notification: { properties: { opens: OpensSchema } } } };
  }
  interface OpensSchema {
    properties: { what: { description: string } };
  }
  const file = await readFile(new URL('../openapi.json', import.meta.url), 'utf8');
  const { paths, components } = JSON.parse(file) as Spec;
  const { description } = components.schemas.Notification.properties.opens.properties.what;
  const pages = description.split('. ').map((page) => page.split(': GET /'));
  expect(pages.map(([what]) => what)).toEqual([...NEWS_TARGETS]);
  const known = Object.entries(paths).map(
    ([path, { get }]) => [path.replaceAll(/\{\w+\}/g, '{id}'), get] as const,
  );
  for (const [, page = ''] of pages) {
    const [path, parameter] = page.split(/[?=]/);
    const get = known.find(([route]) => route === `/v1/${path}`)?.[1];
    expect([page, get !== undefined]).toEqual([page, true]);
    if (parameter === undefined) continue;
    expect(get?.parameters?.map(({ name }) => name)).toContain(parameter);
  }
});

describe('who reads news', () => {
  it('is whoever still works there, and not for a suspended seller', async () => {
    const { owner, staff, sellerId } = await createShop();
    await add(staff, { kind: 'offer_received', sellerId });
    const own = await add(staff);
    const ids = async () => (await list(staff)).map(({ id }) => id);
    expect(await ids()).toHaveLength(2);
    expect(await count(staff)).toEqual({ unread: 2, isMore: false });

    const suspend = (status: 'active' | 'suspended') =>
      api.db.update(users).set({ status }).where(eq(users.id, owner.id));
    await suspend('suspended');
    expect(await ids()).toEqual([own]);
    await read(staff, { all: true }); // only what they can see
    await suspend('active');
    expect((await list(staff)).map(({ isRead }) => isRead)).toEqual([true, false]);

    const isStaff = and(eq(sellerMembers.sellerId, sellerId), eq(sellerMembers.userId, staff.id));
    await api.db.delete(sellerMembers).where(isStaff);
    expect([await ids(), await count(staff)]).toEqual([[own], { unread: 0, isMore: false }]);
  });

  it('is nobody else, whatever they send', async () => {
    const [mine, theirs] = [await api.addPerson(), await api.addPerson()];
    const groupId = randomUUID();
    const id = await add(theirs, { groupId });
    await read(mine, { seen: [{ id, count: 1 }] });
    await read(mine, { about: groupId });
    await read(mine, { all: true });
    expect(await list(mine)).toEqual([]);
    expect(await list(theirs)).toMatchObject([{ id, isRead: false }]);
  });
});

describe('marking as read', () => {
  it('leaves what has grown since', async () => {
    const who = await api.addPerson();
    const [grown, same] = [await add(who, { count: 3 }), await add(who)];
    await read(who, {
      seen: [
        { id: grown, count: 2 },
        { id: same, count: 1 },
      ],
    });
    expect((await list(who)).map(({ id, isRead }) => [id, isRead])).toEqual([
      [same, true],
      [grown, false],
    ]);
    expect((await list(who, '?unread=true')).map(({ id }) => id)).toEqual([grown]);
  });

  it('is possible for one thing, by what it is about or what it opens, and for all', async () => {
    const who = await api.addPerson();
    const [itemId, offerId] = [randomUUID(), randomUUID()];
    const addAll = async () => {
      await add(who, { groupId: itemId, refId: offerId });
      await add(who, { kind: 'item_cheaper', groupId: itemId, refId: itemId });
      await add(who, { sendAt: new Date() });
    };
    for (const [body, left] of [
      [{ about: offerId }, 2],
      [{ about: itemId }, 1],
      [{ all: true }, 0],
      [{ all: true }, 0],
    ] as const) {
      if (left === 2) await addAll();
      await read(who, body);
      expect(await count(who)).toEqual({ unread: left, isMore: false });
    }
    // What was read goes to no phone any more.
    const waiting = and(eq(notifications.userId, who.id), sql`${notifications.sendAt} is not null`);
    expect(await api.db.$count(notifications, waiting)).toBe(0);
  });

  it('leaves news of several things, when only the last of them was opened', async () => {
    const { owner, sellerId, itemId } = await createShop();
    const [startsAt, endsAt] = [new Date(Date.now() - 60_000), new Date(Date.now() + 600_000)];
    await api.addBooth(await api.addShow({ startsAt, endsAt }), sellerId);
    const offer = async () => {
      const who = await api.addPerson();
      const body = { channel: 'booth', amountCents: 100 };
      const response = await api.call(who, 'POST', `/v1/items/${itemId}/offers`, body);
      return response.json<{ id: string }>().id;
    };
    const [first, last] = [await offer(), await offer()];
    const unread = async () => (await list(owner, '?unread=true')).map(({ count: many }) => many);
    for (const about of [first, last]) {
      await read(owner, { about });
      expect(await unread()).toEqual([2]);
    }
    await read(owner, { about: itemId }); // the page with all offers for it
    expect(await unread()).toEqual([]);
    const next = await offer();
    await read(owner, { about: next });
    expect(await unread()).toEqual([]);
  });

  it('refuses a request that says nothing, or two things', async () => {
    const who = await api.addPerson();
    const id = await add(who, { count: 2 });
    for (const body of [
      {},
      { all: false },
      { seen: [] },
      { all: true, about: id },
      { seen: Array.from({ length: 101 }, () => ({ id, count: 2 })) },
    ]) {
      await read(who, body, 400);
    }
    expect(await count(who)).toEqual({ unread: 1, isMore: false });
  });
});

it('comes in pages, the last thing first, also for news of one moment', async () => {
  const who = await api.addPerson();
  const at = [new Date(Date.now() - DAY), new Date(Date.now() - DAY / 2)];
  const ids: string[] = [];
  for (let index = 0; index < 7; index += 1) {
    ids.push(await add(who, { happenedAt: at[index % 2] ?? new Date() }));
  }
  const seen: string[] = [];
  let next: string | null = null;
  do {
    const found = await page(who, `?limit=3${next === null ? '' : `&after=${next}`}`);
    seen.push(...found.notifications.map(({ id }) => id));
    ({ next } = found);
  } while (next !== null);
  expect(seen.toSorted()).toEqual(ids.toSorted());
  expect(new Set(seen.slice(0, 3))).toEqual(new Set(ids.filter((_, index) => index % 2 === 1)));
  expect((await api.call(who, 'GET', '/v1/notifications?after=x')).statusCode).toBe(400);
});

it('counts up to a hundred', async () => {
  const who = await api.addPerson();
  const addMany = async (many: number) => {
    const rows = Array.from({ length: many }, () => ({
      userId: who.id,
      kind: 'offer_ended' as const,
      groupId: randomUUID(),
      refId: randomUUID(),
    }));
    await api.db.insert(notifications).values(rows);
  };
  await addMany(100);
  expect(await count(who)).toEqual({ unread: 100, isMore: false });
  await addMany(5);
  expect(await count(who)).toEqual({ unread: 100, isMore: true });
});

it('loses nothing when someone reads while others write', async () => {
  const { owner, staff, buyer, itemId } = await createShop();
  const write = (who: Person, path: string, body: object) =>
    api.call(who, 'POST', `/v1/threads${path}`, { body: 'Hello', ...body });
  const { thread } = (await write(buyer, '', { itemId })).json<{ thread: { id: string } }>();
  const all = Array.from({ length: 120 }, async (_, index) => {
    const turn = index % 3;
    if (turn === 0) return read([owner, staff, buyer][(index / 3) % 3] ?? owner, { all: true });
    const response = await write(turn === 1 ? buyer : staff, `/${thread.id}/messages`, {});
    expect(response.statusCode).toBe(201);
  });
  await Promise.all(all);
  for (const [who, told] of [
    [owner, 41],
    [staff, 41],
    [buyer, 40],
  ] as const) {
    const news = await list(who, '?limit=50');
    expect(news.reduce((sum, one) => sum + one.count, 0)).toBe(told);
    expect(news.filter((one) => !one.isRead).length).toBeLessThanOrEqual(1);
  }
});

it('says nothing that belongs to someone else', async () => {
  const { owner, buyer, sellerId, itemId } = await createShop();
  const secrets = {
    email: 'hidden@secret.example',
    phone: '+15550009999',
    costCents: 987_654_321,
    askingCents: 876_543_210,
    amountCents: 765_432_100,
  };
  await api.db
    .update(users)
    .set({ email: secrets.email, phone: secrets.phone })
    .where(eq(users.id, owner.id));
  await api.db
    .update(items)
    .set({ costCents: secrets.costCents, priceCents: secrets.askingCents, visibility: 'teaser' })
    .where(eq(items.id, itemId));
  await api.db
    .update(sellerAccounts)
    .set({ providerAccountId: 'acct_secret' })
    .where(eq(sellerAccounts.id, sellerId));
  const offerId = await api.addOffer(itemId, {
    buyerId: buyer.id,
    amountCents: secrets.amountCents,
  });
  for (const kind of NEWS_KINDS) await add(buyer, { kind, groupId: itemId, refId: offerId });
  for (const kind of ['item_cheaper', 'want_offered'] as const) {
    await add(buyer, { kind, refId: itemId });
  }
  await add(buyer, { kind: 'seller_listed', refId: sellerId });
  const { body } = await api.call(buyer, 'GET', '/v1/notifications?limit=50');
  expect(body).toContain(TITLE);
  const hidden = [...Object.values(secrets).map(String), 'acct_secret', owner.id, sellerId];
  expect(findSecrets(body, hidden)).toEqual([]);
  const unread = and(eq(notifications.userId, buyer.id), isNull(notifications.readAt));
  expect(await api.db.$count(notifications, unread)).toBe(NEWS_KINDS.length + 3);
});
