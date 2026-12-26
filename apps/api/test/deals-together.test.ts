import { randomUUID } from 'node:crypto';

import { blocks, offers, sales, settleDue } from '@app/db';
import { findWrongListings } from '@app/db/testing';
import { eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const SECONDS = 12;
const PEOPLE_AT_ONCE = 24;

/** What must be true whenever nobody is in the middle of a change. */
const RULES: Record<string, string> = {
  'an item is held exactly when it has one hold': `
    select i.id from app.items i where (i.sale_state = 'reserved') <>
      ((select count(*) from app.reservations r where r.item_id = i.id and r.released_at is null) = 1)`,
  'an item is sold exactly when it has one sale': `
    select i.id from app.items i where (i.sale_state = 'completed') <>
      ((select count(*) from app.sales s where s.item_id = i.id and s.undone_at is null) = 1)`,
  'nobody can accept an offer for an item that is held, sold or not public': `
    select o.id from app.offers o join app.items i on i.id = o.item_id
    where o.status = 'open' and (i.sale_state <> 'available' or i.visibility in ('private', 'teaser'))`,
  'no open offer is higher than the price': `
    select o.id from app.offers o join app.items i on i.id = o.item_id
    where o.status = 'open' and o.amount_cents > i.price_cents`,
  'no open offer is between two people of whom one has blocked the other': `
    select o.id from app.offers o join app.seller_accounts a on a.id = o.seller_id
    join app.blocks b on (b.blocker_id, b.blocked_id) in
      ((o.buyer_id, a.owner_user_id), (a.owner_user_id, o.buyer_id))
    where o.status = 'open'`,
  'a hold is of an accepted offer, and a sale to someone too': `
    select r.id from app.reservations r join app.offers o on o.id = r.offer_id
    where o.status <> 'accepted' or o.item_id <> r.item_id or o.buyer_id <> r.buyer_id
    union all
    select s.id from app.sales s join app.offers o on o.id = s.offer_id
    where o.status <> 'accepted' or o.item_id <> s.item_id or o.buyer_id <> s.buyer_id`,
  'the messages of a conversation are numbered without gaps': `
    select t.id from app.threads t where t.message_count <>
      (select count(*) from app.messages m where m.thread_id = t.id)`,
  'a free seller has no more items published than the plan allows': `
    select seller_id from app.items join app.seller_accounts a on a.id = seller_id
    where a.plan = 'free' and visibility <> 'private' and sale_state in ('available', 'reserved')
    group by 1 having count(*) > 50`,
};

/**
 * Everything of a busy day at once, through the real API: many people and few items. Nobody asserts what each
 * request gets, only that none fails and that the tables are right afterwards.
 */
it('keeps every rule while everyone does everything at once', { timeout: 60_000 }, async () => {
  const pick = <T>(list: readonly T[]): T => {
    const one = list[Math.floor(Math.random() * list.length)];
    if (one === undefined) throw new Error('Nothing to pick from');
    return one;
  };
  const [owner, staff] = [await api.addPerson(), await api.addPerson()];
  const sellerId = await api.addSeller(owner, { plan: 'free' });
  await api.addStaff(sellerId, staff);
  const [startsAt, endsAt] = [new Date(Date.now() - DAY), new Date(Date.now() + DAY)];
  const showId = await api.addShow({ startsAt, endsAt });
  await api.addBooth(showId, sellerId);
  const buyers: Person[] = [];
  for (let count = 0; count < 8; count += 1) buyers.push(await api.addPerson());
  const itemIds: string[] = [];
  const addItem = async () => {
    const cardId = await api.addCard({ player: `Player ${itemIds.length}` });
    itemIds.push(await api.addItem(sellerId, { cardId, visibility: 'live', priceCents: 5_000 }));
  };
  for (let count = 0; count < 6; count += 1) await addItem();
  // 48 places of the plan are taken, so publishing and taking back a sale compete for the last ones.
  for (let count = 0; count < 42; count += 1) await api.addItem(sellerId, { visibility: 'live' });

  const known = {
    offers: [] as string[],
    holds: [] as string[],

    threads: [] as string[],
  };
  const recent = (list: readonly string[]) =>
    list.length === 0 ? randomUUID() : pick(list.slice(-12));
  const answers = new Map<string, number>();
  const member = () => pick([owner, staff]);
  /** Someone who can probably answer or withdraw an offer that is open, and its id. */
  const openOffer = async (answers: boolean) => {
    const [found] = await api.db
      .select({ id: offers.id, buyerId: offers.buyerId, madeBy: offers.madeBy })
      .from(offers)
      .where(eq(offers.status, 'open'))
      .orderBy(sql`random()`)
      .limit(1);
    const buyer = buyers.find(({ id }) => id === found?.buyerId);
    const isForBuyer = (found?.madeBy === 'buyer') !== answers;
    return { id: found?.id ?? randomUUID(), who: (isForBuyer && buyer) || member() };
  };
  const anyone = () => pick([owner, staff, ...buyers]);

  async function send(
    who: Person,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ) {
    const response = await api.call(who, method, `/v1${path}`, body as Record<string, unknown>);
    const { statusCode } = response;
    const what = `${method} ${path.replaceAll(/[0-9a-f-]{36}/g, ':id').replace(/\?.*/, '')}`;
    const key = `${what} ${statusCode < 400 ? 'done' : statusCode}`;
    answers.set(key, (answers.get(key) ?? 0) + 1);
    return statusCode < 400 && statusCode !== 204
      ? response.json<Record<string, never>>()
      : undefined;
  }
  const remember = (list: string[], found: { id?: string } | undefined | null) => {
    if (found?.id !== undefined) list.push(found.id);
  };

  const actions: (() => Promise<unknown>)[] = [
    ...Array.from({ length: 5 }, () => async () => {
      const amountCents = 100 * Math.ceil(Math.random() * 45);
      const body = { channel: 'booth', amountCents };
      remember(
        known.offers,
        await send(pick(buyers), 'POST', `/items/${pick(itemIds)}/offers`, body),
      );
    }),
    ...Array.from({ length: 3 }, () => async () => {
      const offer = await send(member(), 'POST', `/offers/${recent(known.offers)}/accept`);
      remember(known.holds, offer?.['hold']);
    }),
    async () => {
      const { id, who } = await openOffer(true);
      const body = { amountCents: 100 * Math.ceil(Math.random() * 40) };
      remember(known.offers, await send(who, 'POST', `/offers/${id}/counter`, body));
    },
    async () => {
      const { id, who } = await openOffer(true);
      await send(who, 'POST', `/offers/${id}/${pick(['accept', 'decline'])}`);
    },
    async () => {
      const { id, who } = await openOffer(false);
      await send(who, 'POST', `/offers/${id}/withdraw`);
    },
    () => send(anyone(), 'POST', `/reservations/${recent(known.holds)}/cancel`),
    async () => {
      const offerId = Math.random() < 0.3 ? { offerId: recent(known.offers) } : {};
      const body = { clientId: randomUUID(), priceCents: 900, showId, ...offerId };
      await send(member(), 'POST', `/items/${pick(itemIds)}/mark-sold`, body);
    },
    async () => {
      const [sale] = await api.db
        .select({ id: sales.id })
        .from(sales)
        .where(isNull(sales.undoneAt))
        .orderBy(sql`random()`)
        .limit(1);
      if (sale !== undefined) await send(member(), 'POST', `/sales/${sale.id}/undo`);
    },
    async () => {
      const itemId = pick(itemIds);
      const item = await send(owner, 'GET', `/items/${itemId}`);
      const change = pick([
        { priceCents: pick([2_000, 5_000, null]) },
        { visibility: pick(['private', 'teaser', 'live', 'live', 'live']) },
        { costCents: 700 },
      ]);
      await send(member(), 'PATCH', `/items/${itemId}`, { version: item?.['version'], ...change });
    },
    () =>
      send(owner, 'POST', '/items/bulk', {
        itemIds,
        visibility: pick(['live', 'live', 'next_show']),
      }),
    async () => {
      const made = await send(pick(buyers), 'POST', '/threads', {
        itemId: pick(itemIds),
        body: 'Hello',
      });
      remember(known.threads, made?.['thread']);
    },
    () => send(anyone(), 'POST', `/threads/${recent(known.threads)}/messages`, { body: 'Yes' }),
    async () => {
      if (Math.random() < 0.3) {
        const threadId = recent(known.threads);
        await send(pick([owner, ...buyers]), 'POST', '/blocks', { threadId });
      }
    },
    async () => {
      const [found] = await api.db.select().from(blocks).limit(1);
      const who = [owner, ...buyers].find(({ id }) => id === found?.blockerId) ?? owner;
      await send(who, 'DELETE', `/blocks/${found?.id ?? randomUUID()}`);
    },
    () => send(anyone(), 'GET', `/deals?tab=${pick(['pending', 'closed'])}`),
    () => send(owner, 'GET', '/seller/pnl'),
    () => send(member(), 'GET', '/sales?as=seller'),
    // The clock and the job.
    () =>
      api.database.query(
        `update app.offers set expires_at = now() where status = 'open' and random() < 0.05
         and id in (select id from app.offers where status = 'open' for update skip locked)`,
      ),
    () => api.db.transaction((tx) => settleDue(tx, 50)),
  ];

  const end = Date.now() + SECONDS * 1_000;
  await Promise.all(
    Array.from({ length: PEOPLE_AT_ONCE }, async () => {
      while (Date.now() < end) await pick(actions)();
    }),
  );
  await api.db.transaction((tx) => settleDue(tx, 500));

  expect(api.reportError.mock.calls).toEqual([]); // a 500, for example a deadlock
  for (const [rule, query] of Object.entries(RULES)) {
    expect({ rule, broken: await api.database.query(query) }).toEqual({ rule, broken: [] });
  }
  expect(await findWrongListings(api.database)).toEqual([]);
  // It only proves something when each of these really happened.
  for (const what of [
    'POST /items/:id/offers',
    'POST /offers/:id/accept',
    'POST /offers/:id/counter',
    'POST /offers/:id/decline',
    'POST /offers/:id/withdraw',
    'POST /reservations/:id/cancel',
    'POST /items/:id/mark-sold',
    'POST /sales/:id/undo',
    'PATCH /items/:id',
    'POST /threads/:id/messages',
    'POST /blocks',
    'DELETE /blocks/:id',
  ]) {
    expect({ what, done: (answers.get(`${what} done`) ?? 0) > 0 }).toEqual({ what, done: true });
  }
});
