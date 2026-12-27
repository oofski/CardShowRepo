import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';

import { findWrongListings } from '@app/db/testing';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { psa } from './market-scene.ts';
import { type MarketTools, marketTools, type Somebody } from './market-tools.ts';
import { type QuickWorker, startQuickWorker } from './quick-worker.ts';
import { startTestClock, type TestClock } from './test-clock.ts';

// Milestone M6, all that writes at once: people, sellers, admins and the jobs, over HTTP and on a few cards. Nobody
// asserts what one request gets, only that none fails, that the tables are right afterwards, and that nobody who reads
// meanwhile learns who is behind an anonymous bid or sale.

let api: TestApi;
let clock: TestClock;
let worker: QuickWorker;
let tools: MarketTools;
let url: string;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { connections: 15 });
  clock = await startTestClock(api.database);
  await clock.goTo(30);
  worker = await startQuickWorker(api, [], 8);
  tools = marketTools(api, worker);
  url = await api.app.listen({ host: '127.0.0.1', port: 0 });
});
afterAll(async () => {
  await worker.stop();
  await api.close();
});

const ROUNDS = 10;
const GRADES = ['10', '9'];
const HOUR = 60;

/** What must be true whenever nobody is in the middle of a change. */
const RULES: Record<string, string> = {
  'a bid is accepted exactly when it has one sale, to whoever has made it': `
    select b.id from app.bids b left join app.offers o on o.bid_id = b.id
      left join app.sales s on s.offer_id = o.id and s.buyer_id = b.buyer_id and s.channel = 'online'
    where (b.status = 'accepted') <> (s.id is not null)`,
  'an accepted bid is for the item that was sold': `
    select b.id from app.bids b join app.offers o on o.bid_id = b.id join app.items i on i.id = o.item_id
    where (b.card_id, b.grader, b.grade) is distinct from (i.card_id, i.grader, i.grade)`,
  'an item is held exactly when it has one hold': `
    select i.id from app.items i where (i.sale_state = 'reserved') <>
      ((select count(*) from app.reservations r where r.item_id = i.id and r.released_at is null) = 1)`,
  'nobody has open bids with and without a name, or more than they may': `
    select buyer_id from app.bids where status = 'open' group by 1
    having bool_or(is_anonymous) and not bool_and(is_anonymous)
      or count(*) > 25 or sum(amount_cents) > 1000000`,
  'nobody who is suspended has an open bid': `
    select b.id from app.bids b join app.users u on u.id = b.buyer_id
    where b.status = 'open' and u.status = 'suspended'`,
  'someone is suspended exactly when they have one notice about it': `
    select u.id from app.users u where (u.status = 'suspended') <> ((select count(*) from app.notices n
      where n.user_id = u.id and n.kind = 'suspended' and n.status <> 'withdrawn') = 1)`,
  'an item is taken down exactly when it has one notice about it, and then nobody can see or buy it': `
    select i.id from app.items i where (i.removed_at is not null) <> ((select count(*) from app.notices n
      where n.item_id = i.id and n.kind = 'item_removed' and n.status <> 'withdrawn') = 1)
      or i.removed_at is not null and (i.visibility <> 'private' or exists (
        select from app.offers o where o.item_id = i.id and o.status = 'open'))`,
  'nobody can accept an offer for an item that is held, sold or not public': `
    select o.id from app.offers o join app.items i on i.id = o.item_id
    where o.status = 'open' and (i.sale_state <> 'available' or i.visibility in ('private', 'teaser'))`,
  'nothing uses a card that was joined to another one': `
    select j.id from app.card_joins j where exists (select from app.cards where id = j.id)
      or exists (select from app.items where card_id = j.id) or exists (select from app.bids where card_id = j.id)`,
  'nobody looks for a card under the name that it had before it was joined': `
    select w.id from app.want_items w join app.card_joins j on j.identity_key = w.product_key`,
  'the name of a joined card leads to the other one exactly when no other card has that name': `
    select l.entity_id from app.audit_log l left join app.card_joins j on j.id = l.entity_id
      and j.identity_key = l.before ->> 'identityKey'
    where l.action = 'card.joined' and (j.id is null) is distinct from (l.after -> 'oldNameExists')::boolean`,
  'whoever looks for a name that another card has too still does after a join': `
    select l.entity_id from app.audit_log l
    where l.action = 'card.joined' and (l.after -> 'oldNameExists')::boolean
      and not exists (select from app.want_items where product_key = l.before ->> 'identityKey')`,
  'the sellers were told of every open bid that shows': `
    select id from app.bids where status = 'open' and told_at is null and expires_at > now()
      and created_at <= date_bin('1 hour', now(), 'epoch')`,
};

/** How often a request had which answer. */
const answers = new Map<string, number>();
/** What anyone could read, and the sellers about bids. */
const read: string[] = [];

/** @returns the answer, or nothing when it was a refusal. */
async function ask(
  who: Person | undefined,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  const response = await fetch(`${url}/v1${path}`, {
    method,
    headers: {
      ...(who && { authorization: `Bearer ${await api.auth.tokenFor(who)}` }),
      ...(body && { 'content-type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (who === undefined || path === '/seller/bids') read.push(text);
  const answer = (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>;
  const { error } = answer as { error?: { code: string } };
  const what = `${method} ${path.replace(/\?.*/, '').replaceAll(/[\da-f-]{36}|(?<=users\/)\w+/g, ':id')}`;
  const outcome = `${what} ${error?.code ?? 'done'}`;
  answers.set(outcome, (answers.get(outcome) ?? 0) + 1);
  return error === undefined ? answer : undefined;
}

const pick = <T>(list: readonly T[]): T => {
  const one = list[Math.floor(Math.random() * list.length)];
  if (one === undefined) throw new Error('Nothing to pick from');
  return one;
};
const mix = <T>(list: readonly T[]): T[] =>
  list
    .map((one) => ({ one, place: Math.random() }))
    .toSorted((a, b) => a.place - b.place)
    .map(({ one }) => one);
const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));
type Row = Record<string, unknown>;
/** With connections that are there already, because many ask at once. */
const list = async (query: string, values: unknown[] = []): Promise<Row[]> =>
  (await worker.pool.query<Row>(query, values)).rows;
/** One row that a query finds, or an id that does not exist. */
const find = async (query: string, values: unknown[] = []): Promise<Row> => {
  const [row] = await list(`${query} order by random() limit 1`, values);
  return { id: randomUUID(), ...row };
};

const SUSPEND = { status: 'suspended', reason: 'scam', note: 'You have sold fakes' };

/** Does something while someone else holds the rows that this query locks, and gives them back. */
async function whileLocked(
  lock: string,
  values: unknown[],
  work: () => Promise<unknown>,
): Promise<Row[]> {
  const other = await worker.pool.connect();
  try {
    await other.query('begin');
    const { rows } = await other.query<Row>(lock, values);
    await work();
    return rows;
  } finally {
    await other.query('commit');
    other.release();
  }
}

/** Someone holds these rows until every request waits, one after the other. Then all go at the same moment. */
async function atOnce<T>(
  [lock, values]: [lock: string, values: unknown[]],
  requests: readonly (() => Promise<T>)[],
): Promise<T[]> {
  const running: Promise<T>[] = [];
  const isWaiting = `select from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'`;
  await whileLocked(lock, values, async () => {
    for (const request of requests) {
      running.push(request());
      await expect
        .poll(async () => (await api.database.query(isWaiting)).length, {
          timeout: 5_000,
          interval: 5,
        })
        .toBe(running.length);
    }
  });
  return Promise.all(running);
}

it('leaves one of two admins who suspend each other at the same moment', async () => {
  const [one, two] = [await tools.addAdmin(), await tools.addAdmin()];
  const answered = await atOnce(
    ['select from app.users where id = $1 for no key update', [two.id]],
    [
      () => ask(two, 'PATCH', `/admin/users/${one.handle}`, SUSPEND),
      () => ask(one, 'PATCH', `/admin/users/${two.handle}`, SUSPEND),
    ],
  );
  expect(answered.filter((answer) => answer !== undefined)).toHaveLength(1);
  expect(api.reportError.mock.calls).toMatchObject([[{ code: 'admin_suspended' }, {}]]);
});

it('marks news as read without waiting for whoever writes some of it', async () => {
  const person = await tools.addPerson();
  await api.database.query(
    `insert into app.notifications (user_id, kind, group_id, ref_id)
     select $1, 'bid_ended', id, id from unnest($2::uuid[]) as id`,
    [person.id, [randomUUID(), randomUUID()]],
  );
  const isTheirs = 'select id from app.notifications where user_id = $1';
  const held = await whileLocked(`${isTheirs} limit 1 for update`, [person.id], async () => {
    expect(await ask(person, 'POST', '/notifications/read', { all: true })).toEqual({});
  });
  expect(await list(`${isTheirs} and read_at is null`, [person.id])).toEqual(held);
});

it.each(['accept', 'suspend'])(
  'either sells to a bidder or ends the bid, when both come at once: %s first',
  async (isFirst) => {
    const { addShop, addBuyer, addAdmin, addCopy, mustBid, settle } = tools;
    const [shop, bidder, admin] = [await addShop(), await addBuyer(), await addAdmin()];
    await settle();
    const card = { sport: 'golf', brand: 'Topps', year: '2024', setName: 'Race' };
    const typed = { card: { ...card, cardNumber: isFirst, player: 'Someone' } };
    const { cardId, itemId } = await addCopy(shop, typed, { grade: '10', priceCents: null });
    const terms = { cardId, ...psa('10'), amountCents: 1_000, isAnonymous: true };
    const bidId = await mustBid(bidder, terms);
    const accept = () => ask(shop.owner, 'POST', `/bids/${bidId}/accept`, { itemId });
    const suspend = () => ask(admin, 'PATCH', `/admin/users/${bidder.handle}`, SUSPEND);
    const isSold = isFirst === 'accept';
    await atOnce(
      ['select from app.bids where id = $1 for update', [bidId]],
      isSold ? [accept, suspend] : [suspend, accept],
    );
    expect(await list('select status from app.bids where id = $1', [bidId])).toEqual([
      { status: isSold ? 'accepted' : 'expired' },
    ]);
    expect(await list('select id from app.sales where item_id = $1', [itemId])).toHaveLength(
      isSold ? 1 : 0,
    );
    expect(api.reportError.mock.calls.map((call) => inspect(call))).toEqual([]);
  },
);

it('ends the same bids from two sides at once: all for a card, and all of a person', async () => {
  const { addShop, addBuyer, addAdmin, addCopy, mustBid, settle } = tools;
  const shop = await addShop();
  await settle();
  // An admin does one thing after the other, so there is one for each person.
  const admins = await Promise.all(times(11, addAdmin));
  const buyers = await Promise.all(times(10, () => addBuyer()));
  for (const cardNumber of ['X1', 'X2', 'X3']) {
    const card = { sport: 'golf', brand: 'Topps', year: '2024', setName: 'Race', cardNumber };
    const typed = { ...card, player: 'Someone' };
    const { cardId } = await addCopy(shop, { card: typed }, { grade: '10', priceCents: null });
    const terms = { cardId, amountCents: 1_000, isAnonymous: true };
    await Promise.all(
      buyers.flatMap((buyer) =>
        times(6, (index) => mustBid(buyer, { ...terms, ...psa(String(index + 1)) })),
      ),
    );
    const answered = await atOnce(
      ['select from app.bids where card_id = $1 for update', [cardId]],
      admins.map((admin, index) => {
        const person = buyers[index];
        const right = { ...typed, player: 'Someone Else' };
        return person === undefined
          ? () => ask(admin, 'PATCH', `/admin/cards/${cardId}`, right)
          : () => ask(admin, 'PATCH', `/admin/users/${person.handle}`, SUSPEND);
      }),
    );
    expect(answered).not.toContain(undefined);
    expect(await list(`select id from app.bids where status = 'open'`)).toEqual([]);
    for (const { handle } of buyers) {
      await ask(admins[0], 'PATCH', `/admin/users/${handle}`, { status: 'active' });
    }
  }
  expect(api.reportError.mock.calls.map((call) => inspect(call))).toEqual([]);
});

it('keeps every rule while everyone writes at once', { timeout: 240_000 }, async () => {
  const { addShop, addBuyer, addAdmin, addCopy, settle } = tools;
  const [first, ...others] = [await addShop(), await addShop(), await addShop()];
  const shops = [first, ...others];
  await api.database.query(`update app.seller_accounts set plan = 'team'`); // to publish more than 50
  const admins = [await addAdmin(), await addAdmin()];
  /** Every third one bids with a name. */
  const isAnonymous = new Map<Somebody, boolean>();
  for (let count = 0; count < 12; count += 1) {
    isAnonymous.set(await addBuyer(count % 3 === 0), count % 3 !== 0);
  }
  const buyers = [...isAnonymous.keys()];
  await settle();
  const byId = (id: unknown) => buyers.find((buyer) => buyer.id === id) ?? pick(buyers);

  for (let round = 0; round < ROUNDS; round += 1) {
    const cards = ['A', 'B', 'C', 'D'].map((letter) => ({
      sport: 'golf',
      brand: 'Topps',
      year: '2024',
      setName: 'Race',
      cardNumber: `${letter}${round}`,
      player: 'Someone',
    }));
    const added = await Promise.all(
      cards.map((card) => addCopy(first, { card }, { grade: '10', priceCents: null })),
    );
    const cardIds = added.map(({ cardId }) => cardId);
    const [joined = '', into = '', corrected = '', alsoJoined = ''] = cardIds;
    const copies = await Promise.all(
      shops.flatMap((shop) =>
        cardIds.flatMap((cardId) =>
          GRADES.map(async (grade) => {
            const { itemId } = await addCopy(shop, { cardId }, { grade, priceCents: null });
            return { itemId, shop };
          }),
        ),
      ),
    );
    const itemIds = copies.map(({ itemId }) => itemId);
    /** Of each shop, one of each card. Nobody can see them yet. */
    const unseen = await Promise.all(
      shops.map((shop) =>
        Promise.all(
          cardIds.map(async (cardId) => {
            const how = { grade: '8', priceCents: null, visibility: 'private' };
            return (await addCopy(shop, { cardId }, how)).itemId;
          }),
        ),
      ),
    );

    const place = (more: Record<string, unknown> = {}, buyer = pick(buyers)) =>
      ask(buyer, 'POST', '/bids', {
        cardId: pick(cardIds),
        ...psa(pick(GRADES)),
        amountCents: 1_000 + Math.floor(Math.random() * 1_000),
        // Those with a name try it without now and then, which is refused while they have open bids.
        isAnonymous: isAnonymous.get(buyer) || Math.random() < 0.3,
        paymentMethodId: buyer.cardRef,
        ...more,
      });
    /** An open bid, and an item that it fits. */
    const openBid = () =>
      find(
        `select b.*, i.id as item_id, i.seller_id
         from app.bids b join app.items i on i.card_id = b.card_id and i.grade = b.grade
         where b.status = 'open' and b.card_id = any($1)`,
        [cardIds],
      );
    const change = async (values: Record<string, unknown>) => {
      const { id, buyer_id, card_id, grade, amount_cents, is_anonymous } = await openBid();
      const terms = { amountCents: amount_cents, isAnonymous: is_anonymous, ...values };
      const same = { cardId: card_id, ...psa(String(grade)), replacesBidId: id };
      await place({ ...same, ...terms }, byId(buyer_id));
    };
    const want = (buyer: Person, cardId: string) =>
      ask(buyer, 'POST', '/wants', { cardId, copy: 'any' });
    /** By its name, that a card can lose or get at the moment. */
    const wantTyped = () => ask(pick(buyers), 'POST', '/wants', { card: pick(cards), copy: 'any' });
    const follow = (buyer: Person) => ask(buyer, 'POST', '/follows', { itemId: pick(itemIds) });
    await Promise.all([
      ...times(30, () => place()),
      // So that whoever ends all bids for this card, and whoever ends all of a person, meet at several.
      ...buyers.flatMap((buyer) =>
        ['7', '6', '5', '4'].map((grade) =>
          place({ cardId: corrected, ...psa(grade), isAnonymous: isAnonymous.get(buyer) }, buyer),
        ),
      ),
      ...buyers.flatMap((buyer) => cardIds.map((cardId) => want(buyer, cardId))),
      ...buyers.map((buyer) => follow(buyer)),
    ]);

    const people: (() => Promise<unknown>)[] = [
      ...times(12, () => async () => {
        const { id, item_id, seller_id } = await openBid();
        const { owner } = shops.find(({ sellerId }) => sellerId === seller_id) ?? first;
        const body = { itemId: item_id };
        const offer = await ask(owner, 'POST', `/bids/${String(id)}/accept`, body);
        if (offer === undefined || Math.random() < 0.5) return;
        // One of the two does not go through with it.
        const { sale } = offer as { sale: { id: string } };
        const [buyer] = await list('select buyer_id from app.sales where id = $1', [sale.id]);
        const who = pick([owner, byId(buyer?.['buyer_id'])]);
        await ask(who, 'POST', `/sales/${sale.id}/cancel`);
      }),
      ...times(10, () => () => place()),
      ...times(4, () => () => change({ amountCents: 2_500 })),
      ...times(3, () => () => change({})), // the same terms, for more time
      ...times(3, () => async () => {
        const { id, buyer_id } = await openBid();
        await ask(byId(buyer_id), 'POST', `/bids/${String(id)}/withdraw`);
      }),
      ...times(4, () => async () => {
        const [buyer, { itemId, shop }] = [pick(buyers), pick(copies)];
        const terms = { channel: 'online', amountCents: 900, paymentMethodId: buyer.cardRef };
        const offer = await ask(buyer, 'POST', `/items/${itemId}/offers`, terms);
        if (offer) await ask(shop.owner, 'POST', `/offers/${String(offer['id'])}/accept`);
      }),
      ...times(4, () => async () => {
        const { id, buyer_id } = await find(`select id, buyer_id from app.sales`);
        const change = { isAnonymous: Math.random() < 0.5 || isAnonymous.get(byId(buyer_id)) };
        await ask(byId(buyer_id), 'PATCH', `/sales/${String(id)}`, change);
      }),
      ...times(2, () => async () => {
        const buyer = pick(buyers);
        const { thread } =
          (await ask(buyer, 'POST', '/threads', { itemId: pick(itemIds), body: 'Hello' })) ?? {};
        const threadId = (thread as { id: string } | undefined)?.id;
        const block = threadId && (await ask(buyer, 'POST', '/blocks', { threadId }));
        if (block) await ask(buyer, 'DELETE', `/blocks/${String(block['id'])}`);
      }),
      ...times(3, () => () => want(pick(buyers), pick(cardIds))),
      ...times(3, () => wantTyped),
      ...times(3, () => async () => {
        const buyer = pick(buyers);
        const isTheirs = 'select id from app.want_items where user_id = $1';
        const path = `/wants/${String((await find(isTheirs, [buyer.id]))['id'])}`;
        if (Math.random() < 0.5) await ask(buyer, 'PATCH', path, { maxPriceCents: 3_500 });
        else await ask(buyer, 'DELETE', path);
      }),
      ...times(2, () => async () => {
        const buyer = pick(buyers);
        const { id } = await find('select id from app.follows where user_id = $1', [buyer.id]);
        await ask(buyer, 'DELETE', `/follows/${String(id)}`);
        await follow(buyer);
      }),
      ...times(6, () => () => {
        const who = pick([...buyers, ...shops.map(({ owner }) => owner)]);
        return ask(who, 'POST', '/notifications/read', { all: true });
      }),
    ];
    const sellers: (() => Promise<unknown>)[] = [
      // Everyone looks for these. The job can run twice, and those of several shops at once.
      ...shops.map(({ owner }, index) => async () => {
        const its = unseen[index] ?? [];
        await ask(owner, 'POST', '/items/bulk', { itemIds: its, visibility: 'live' });
        await Promise.all(times(2, () => worker.run('listings.changed', { itemIds: its })));
      }),
      ...times(3, () => async () => {
        const shop = pick(shops);
        const theirs = mix(copies.filter((copy) => copy.shop === shop)).map((copy) => copy.itemId);
        for (const visibility of [pick(['private', 'teaser']), 'live']) {
          await ask(shop.owner, 'POST', '/items/bulk', { itemIds: theirs, visibility });
        }
      }),
      ...times(3, () => async () => {
        const { itemId, shop } = pick(copies);
        const item = await ask(shop.owner, 'GET', `/items/${itemId}`);
        const priceCents = 3_000 + Math.floor(Math.random() * 1_000);
        const change = { version: item?.['version'], priceCents };
        await ask(shop.owner, 'PATCH', `/items/${itemId}`, change);
      }),
    ];
    const byAdmins: (() => Promise<unknown>)[] = [
      ...times(4, () => async () => {
        const [admin, path] = [pick(admins), `/admin/users/${pick(buyers).handle}`];
        await ask(admin, 'PATCH', path, SUSPEND);
        if (Math.random() < 0.5) await ask(admin, 'PATCH', path, { status: 'active' });
      }),
      ...times(2, () => async () => {
        const path = `/admin/items/${pick(itemIds)}/removal`;
        await ask(pick(admins), 'POST', path, { reason: 'fake', note: 'The label is not real' });
        if (Math.random() < 0.5) await ask(pick(admins), 'DELETE', path, { note: 'It is real' });
      }),
      // One of the two old names was a mistake, and there is a card with the other one too.
      ...mix([joined, alsoJoined]).map((cardId, index) => () => {
        const answer = { intoCardId: into, oldNameExists: index === 0 };
        return ask(pick(admins), 'POST', `/admin/cards/${cardId}/join`, answer);
      }),
      () => {
        const change = { player: 'Someone Else', oldNameExists: pick([true, false]) };
        return ask(pick(admins), 'PATCH', `/admin/cards/${corrected}`, { ...cards[2], ...change });
      },
    ];
    const jobs: (() => Promise<unknown>)[] = [
      async () => {
        await clock.goTo(HOUR + 30); // so that the sellers hear of the bids in the middle of it
        await Promise.all(times(2, () => worker.run('bids.tell', {})));
      },
      ...times(2, () => () => worker.run('deals.expire', {})),
      ...times(2, () => () => worker.run('sales.advance', {})),
      ...times(2, () => () => worker.run('listings.changed', { itemIds })),
      ...times(2, () => () => worker.run('news.send', {})),
      () => worker.run('follows.tell', {}),
      () => worker.run('reports.find', {}),
      ...times(2, () => () => worker.runAll()),
    ];
    const readers: (() => Promise<unknown>)[] = [
      ...times(
        6,
        (index) => () => ask(undefined, 'GET', `/cards/${cardIds[index % 4] ?? ''}/market`),
      ),
      ...times(3, (index) => () => ask(shops[index]?.owner, 'GET', '/seller/bids')),
      ...times(3, () => () => ask(undefined, 'GET', '/feed')),
      () => ask(undefined, 'GET', '/listings?q=race'),
    ];
    const all = mix([...people, ...sellers, ...byAdmins, ...jobs, ...readers]);
    const results = await Promise.allSettled(all.map(async (work) => work()));
    const failed = results.filter((result) => result.status === 'rejected');
    expect(failed.map(({ reason }) => inspect(reason))).toEqual([]); // such as a job in a deadlock

    await settle();
    await worker.run('bids.tell', {});
    for (const [rule, query] of Object.entries(RULES)) {
      expect({ round, rule, broken: await list(query) }).toEqual({ round, rule, broken: [] });
    }
    for (const { handle } of await list(
      `select handle from app.users where status = 'suspended'`,
    )) {
      await ask(admins[0], 'PATCH', `/admin/users/${String(handle)}`, { status: 'active' });
    }
    // What was paid arrives, and is over in the middle of the next round.
    const paid = await list(
      `select s.id, s.buyer_id, a.owner_user_id as owner from app.sales s
       join app.seller_accounts a on a.id = s.seller_id where s.state = 'sold'`,
    );
    for (const { id, buyer_id, owner } of paid) {
      const shop = shops.find((one) => one.owner.id === owner);
      const parcel = { carrier: 'ups', trackingNumber: '1Z5R89390357567127' };
      await ask(shop?.owner, 'POST', `/sales/${String(id)}/shipment`, parcel);
      await ask(byId(buyer_id), 'POST', `/sales/${String(id)}/received`);
    }
    await clock.goTo(49 * HOUR + 30);
    // Whoever gives up twice in a month cannot go on, so here a month is over in a moment.
    await api.database.query(
      `update app.sales set created_at = created_at - interval '31 days' where ended_because is not null`,
    );
  }

  expect(api.reportError.mock.calls.map((call) => inspect(call))).toEqual([]); // the same in a request
  expect(await findWrongListings(api.database)).toEqual([]);
  expect(tools.findSecrets(read.join())).toEqual([]);

  // It only proves something when each of these has really happened.
  const wanted = [
    'POST /bids done',
    'POST /bids mixed_names',
    'POST /bids bid_closed',
    'POST /bids/:id/accept done',
    'POST /bids/:id/accept bid_closed',
    'POST /bids/:id/accept bidder_not_ready',
    'POST /bids/:id/withdraw done',
    'POST /items/:id/offers done',
    'POST /items/bulk done',
    'PATCH /sales/:id done',
    'POST /sales/:id/received done',
    'POST /admin/cards/:id/join done',
    'PATCH /admin/cards/:id done',
    'PATCH /admin/users/:id done',
    'POST /admin/items/:id/removal done',
    'POST /notifications/read done',
    'POST /blocks done',
  ];
  expect(wanted.filter((what) => !answers.has(what))).toEqual([]);
});
