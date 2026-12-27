import { randomUUID } from 'node:crypto';

import { bids, blocks, items, offers, sales, settleBids, settleDue, threads } from '@app/db';
import { findWrongListings } from '@app/db/testing';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

// oxlint-disable-next-line no-restricted-imports -- the real job has to run against real requests
import { tellSellers } from '../../worker/src/bids.ts';
import { SLAB, SUSPEND } from './bids-scene.ts';
import { createSteps, giveCard, type Steps } from './purchase-scene.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let steps: Steps;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  steps = createSteps(api);
});
afterAll(async () => {
  await steps.close();
  await api.close();
});

const SECONDS = 12;
const PEOPLE_AT_ONCE = 24;

/** What must be true whenever nobody is in the middle of a change. */
const RULES: Record<string, string> = {
  'an item is held exactly when it has one hold': `
    select i.id from app.items i where (i.sale_state = 'reserved') <>
      ((select count(*) from app.reservations r where r.item_id = i.id and r.released_at is null) = 1)`,
  'an item is where its sale is, when that has not come to nothing': `
    select i.id from app.items i left join app.sales s
      on s.item_id = i.id and s.state not in ('refunded', 'cancelled')
    where i.sale_state <> coalesce(s.state, i.sale_state)
      or s.id is null and i.sale_state not in ('available', 'reserved')`,
  'an online sale that waits for money has a hold without an end': `
    select s.id from app.sales s where (s.state = 'reserved') <> exists (
      select from app.reservations r where r.offer_id = s.offer_id and r.released_at is null
        and r.expires_at is null) and s.channel = 'online'`,
  'no money waits when all jobs are done, unless the buyer has to pay': `
    select s.id from app.sales s join app.money_moves m on m.sale_id = s.id
    where m.status in ('waiting', 'sending') and s.payment_state <> 'failed'`,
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
  'a bid is accepted exactly when it has a sale': `
    select b.id from app.bids b left join app.offers o on o.bid_id = b.id
      left join app.sales s on s.offer_id = o.id and s.channel = 'online'
    where (b.status = 'accepted') <> (s.id is not null)`,
  'nobody has open bids with and without a name, or more than they may': `
    select buyer_id from app.bids where status = 'open' group by 1
    having bool_or(is_anonymous) and not bool_and(is_anonymous)
      or count(*) > 25 or sum(amount_cents) > 1000000`,
  'nobody who is suspended has an open bid': `
    select b.id from app.bids b join app.users u on u.id = b.buyer_id
    where b.status = 'open' and u.status = 'suspended'`,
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
it('keeps every rule while everyone does everything at once', { timeout: 240_000 }, async () => {
  const pick = <T>(list: readonly T[]): T => {
    const one = list[Math.floor(Math.random() * list.length)];
    if (one === undefined) throw new Error('Nothing to pick from');
    return one;
  };
  const [owner, staff] = [await api.addPerson({}, { verificationLevel: 2 }), await api.addPerson()];
  const sellerId = await api.addSeller(owner, { plan: 'free' });
  await api.addStaff(sellerId, staff);
  const admin = await api.addPerson({}, { isAdmin: true });
  const [startsAt, endsAt] = [new Date(Date.now() - DAY), new Date(Date.now() + DAY)];
  const showId = await api.addShow({ startsAt, endsAt });
  await api.addBooth(showId, sellerId);
  const buyers: Person[] = [];
  const cardOf = new Map<Person, string>();
  for (let count = 0; count < 8; count += 1) {
    const person = await api.addPerson();
    buyers.push(person);
    cardOf.set(person, await giveCard(api, person, count % 3 === 0 ? 'declined' : 'works'));
  }
  const itemIds: string[] = [];
  // Slabs, so that people can bid on them too.
  const newSlab = () => ({ ...SLAB, certNumber: String(10_000_000 + itemIds.length) });
  const addItem = async () => {
    const cardId = await api.addCard({ player: `Player ${itemIds.length}` });
    const terms = { visibility: 'live', priceCents: 5_000, ships: true } as const;
    const values = { cardId, ...newSlab(), ...terms };
    const itemId = await api.addItem(sellerId, values);
    await api.addPhoto(itemId); // or it could not be published again
    itemIds.push(itemId);
  };
  for (let count = 0; count < 6; count += 1) await addItem();
  // 48 places of the plan are taken, so those who publish compete for the last ones.
  for (let count = 0; count < 42; count += 1) await api.addItem(sellerId, { visibility: 'live' });

  const known = {
    offers: [] as string[],
    holds: [] as string[],
    threads: [] as string[],
  };
  const anItem = () => pick(itemIds.slice(-8));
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
  /** Something that was bought online and is not sent, and who bought it. */
  const openPurchase = async () => {
    const [found] = await api.db
      .select({ id: sales.id, buyerId: sales.buyerId })
      .from(sales)
      .where(inArray(sales.state, ['reserved', 'sold']))
      .orderBy(sql`random()`)
      .limit(1);
    const buyer = buyers.find(({ id }) => id === found?.buyerId) ?? pick(buyers);
    return { id: found?.id ?? randomUUID(), buyer };
  };
  const anyone = () => pick([owner, staff, ...buyers]);
  /** An open bid, who made it, and an item that it fits. */
  const openBid = async () => {
    const [found] = await api.db
      .select({ id: bids.id, buyerId: bids.buyerId, cardId: bids.cardId, itemId: items.id })
      .from(bids)
      .innerJoin(items, eq(items.cardId, bids.cardId))
      .where(eq(bids.status, 'open'))
      .orderBy(sql`random()`)
      .limit(1);
    const bidder = buyers.find(({ id }) => id === found?.buyerId) ?? pick(buyers);
    const { id = randomUUID(), itemId = randomUUID(), cardId = randomUUID() } = found ?? {};
    return { id, itemId, cardId, bidder };
  };
  const bidOn = (bidder: Person, cardId: unknown, more: Record<string, unknown> = {}) =>
    send(bidder, 'POST', '/bids', {
      cardId,
      slab: SLAB,
      amountCents: 100 * Math.ceil(Math.random() * 45),
      isAnonymous: buyers.indexOf(bidder) % 2 === 0 || Math.random() < 0.1,
      paymentMethodId: cardOf.get(bidder),
      ...more,
    });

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
      const buyer = pick(buyers);
      const online = { channel: 'online', paymentMethodId: cardOf.get(buyer) };
      const body = { amountCents, ...pick([{ channel: 'booth' }, online, online]) };
      remember(known.offers, await send(buyer, 'POST', `/items/${anItem()}/offers`, body));
    }),
    ...Array.from({ length: 3 }, () => async () => {
      const offer = await send(member(), 'POST', `/offers/${recent(known.offers)}/accept`);
      remember(known.holds, offer?.['hold']);
    }),
    ...Array.from({ length: 2 }, () => () => steps.work({ times: 2 })),
    ...Array.from({ length: 3 }, () => async () => {
      const { id, buyer } = await openPurchase();
      const { clientSecret = null } = (await send(buyer, 'POST', `/sales/${id}/pay`)) ?? {};
      const [paymentRef] = String(clientSecret).split('_secret');
      if (clientSecret !== null) await api.payments.finishAsBuyer(paymentRef ?? '');
    }),
    async () => {
      const { id, buyer } = await openPurchase();
      await send(pick([buyer, member()]), 'POST', `/sales/${id}/cancel`);
    },
    async () => {
      const { id, who } = await openOffer(true);
      const body = { amountCents: 100 * Math.ceil(Math.random() * 40) };
      remember(known.offers, await send(who, 'POST', `/offers/${id}/counter`, body));
    },
    ...Array.from({ length: 3 }, () => async () => {
      const { id, who } = await openOffer(true);
      await send(who, 'POST', `/offers/${id}/${pick(['accept', 'accept', 'decline'])}`);
    }),
    async () => {
      const { id, who } = await openOffer(false);
      await send(who, 'POST', `/offers/${id}/withdraw`);
    },
    () => send(anyone(), 'POST', `/reservations/${recent(known.holds)}/cancel`),
    async () => {
      const offerId = Math.random() < 0.3 ? { offerId: recent(known.offers) } : {};
      const cancelsOnlineSale = Math.random() < 0.5;
      const body = {
        clientId: randomUUID(),
        priceCents: 900,
        showId,
        cancelsOnlineSale,
        ...offerId,
      };
      const sale = await send(member(), 'POST', `/items/${anItem()}/mark-sold`, body);
      if (sale === undefined) return;
      const cardId = await api.addCard({ player: `Player ${itemIds.length}` });
      const added = { cardId, slab: newSlab(), priceCents: 5_000 };
      const item = await send(member(), 'POST', '/items', added);
      if (item !== undefined) await api.addPhoto(String(item['id']));
      remember(itemIds, item);
    },
    async () => {
      const itemId = anItem();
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
        itemIds: itemIds.slice(-10),
        visibility: pick(['live', 'live', 'next_show']),
      }),
    async () => {
      const made = await send(pick(buyers), 'POST', '/threads', {
        itemId: anItem(),
        body: 'Hello',
      });
      remember(known.threads, made?.['thread']);
    },
    () => send(anyone(), 'POST', `/threads/${recent(known.threads)}/messages`, { body: 'Yes' }),
    async () => {
      if (Math.random() < 0.7) return; // or everyone would be blocked soon
      const who = pick([owner, ...buyers]);
      const isTheirs = who === owner ? undefined : eq(threads.buyerId, who.id);
      const [thread] = await api.db.select().from(threads).where(isTheirs).limit(1);
      if (thread !== undefined) await send(who, 'POST', '/blocks', { threadId: thread.id });
    },
    async () => {
      const [found] = await api.db.select().from(blocks).limit(1);
      const who = [owner, ...buyers].find(({ id }) => id === found?.blockerId) ?? owner;
      await send(who, 'DELETE', `/blocks/${found?.id ?? randomUUID()}`);
    },
    ...Array.from({ length: 4 }, () => async () => {
      const [item] = await api.db.select().from(items).where(eq(items.id, anItem()));
      await bidOn(pick(buyers), item?.cardId);
    }),
    async () => {
      const { id, cardId, bidder } = await openBid();
      await bidOn(bidder, cardId, { replacesBidId: id });
    },
    ...Array.from({ length: 3 }, () => async () => {
      const { id, itemId } = await openBid();
      const offer = await send(member(), 'POST', `/bids/${id}/accept`, { itemId });
      remember(known.holds, offer?.['hold']);
    }),
    async () => {
      const { id, bidder } = await openBid();
      await send(bidder, 'POST', `/bids/${id}/withdraw`);
    },
    async () => {
      if (Math.random() < 0.8) return;
      const path = `/admin/users/${pick(buyers).handle}`;
      await send(admin, 'PATCH', path, SUSPEND);
      await send(admin, 'PATCH', path, { status: 'active' });
    },
    () => send(member(), 'GET', '/seller/bids'),
    () => send(pick(buyers), 'GET', `/bids?tab=${pick(['open', 'closed'])}`),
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
    () =>
      api.database.query(
        `update app.bids set expires_at = now() where status = 'open' and random() < 0.05
         and id in (select id from app.bids where status = 'open' for update skip locked)`,
      ),
    () => api.db.transaction((tx) => settleBids(tx, 50)),
    () => tellSellers(steps.deps.pool, new AbortController().signal),
    // Whoever gives up twice in a month cannot go on, so here a month is over in a moment.
    () =>
      api.database.query(
        `update app.sales set created_at = created_at - interval '31 days'
         where ended_because is not null and created_at > now() - interval '30 days'`,
      ),
  ];

  // The day only proves something when each of these has really happened. On a slow computer it is longer.
  const wanted = [
    'POST /items/:id/offers done',
    'POST /offers/:id/accept done',
    'POST /offers/:id/counter done',
    'POST /offers/:id/decline done',
    'POST /offers/:id/withdraw done',
    'POST /reservations/:id/cancel done',
    'POST /items/:id/mark-sold done',
    'POST /items/:id/mark-sold 409',
    'POST /sales/:id/pay done',
    'POST /sales/:id/cancel done',
    'PATCH /items/:id done',
    'POST /threads/:id/messages done',
    'POST /blocks done',
    'DELETE /blocks/:id done',
    'POST /bids done',
    'POST /bids 409',
    'POST /bids/:id/accept done',
    'POST /bids/:id/accept 409',
    'POST /bids/:id/withdraw done',
  ];
  const missing = () => wanted.filter((what) => !answers.has(what));
  const start = Date.now();
  const isOver = () => {
    const seconds = (Date.now() - start) / 1_000;
    return seconds > 3 * SECONDS || (seconds > SECONDS && missing().length === 0);
  };
  await Promise.all(
    Array.from({ length: PEOPLE_AT_ONCE }, async () => {
      while (!isOver()) await pick(actions)();
    }),
  );
  await api.db.transaction((tx) => settleDue(tx, 500));
  await api.db.transaction((tx) => settleBids(tx, 500));
  while (await steps.work());
  // The provider tells us when a buyer has paid. Nobody does that here, so we ask about each sale once more.
  const waiting = await api.database.query(`select id from app.sales where state = 'reserved'`);
  for (const { id } of waiting) await steps.step(String(id));
  while (await steps.work());

  expect(missing()).toEqual([]);
  expect(steps.failures).toEqual([]);
  // Whatever the buyers have paid is for something that they get.
  const running = await api.database.query(
    `select coalesce(sum(charged_cents), 0)::int as cents from app.sales where state = 'sold'`,
  );
  const { buyers: paid } = api.payments.money();
  expect(Object.values(paid).reduce((sum, cents) => sum + cents, 0)).toBe(running[0]?.['cents']);
  expect(api.reportError.mock.calls).toEqual([]); // a 500, for example a deadlock
  for (const [rule, query] of Object.entries(RULES)) {
    expect({ rule, broken: await api.database.query(query) }).toEqual({ rule, broken: [] });
  }
  expect(await findWrongListings(api.database)).toEqual([]);
});
