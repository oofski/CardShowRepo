import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import {
  bids,
  items,
  lockItem,
  moneyMoves,
  offers,
  reservations,
  sales,
  sealedProducts,
  settleBids,
  users,
  withTransaction,
} from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth } from '@app/providers';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { buildApp } from '../src/app.ts';
import {
  type Bidder,
  bidTools,
  type Shop,
  SLAB,
  SUSPEND,
  waitForRoomInTheHour,
} from './bids-scene.ts';
import { createSteps, type Steps } from './purchase-scene.ts';
import { LOCAL, type Person, startTestApi, type TestApi } from './test-api.ts';
import { times } from './test-deals.ts';

const CONNECTIONS = 30;
let api: TestApi;
let steps: Steps;
let server: FastifyInstance;
let url: string;
let tools: ReturnType<typeof bidTools>;
let shops: Shop[];
let admin: Person;
/** The same API once more, over real HTTP and with more connections to the database. */
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  steps = createSteps(api, CONNECTIONS, { lockTimeoutMs: 14_000 });
  tools = bidTools(api);
  server = await buildApp({
    ...LOCAL,
    ...steps.deps,
    logger: createLogger({ service: 'api', level: 'silent', rawErrorMessages: false }),
    isDatabaseReady: () => Promise.resolve(true),
    serveDocs: false,
    auth: createSupabaseAuth({ url: api.auth.url, publishableKey: 'test' }),
    storage: api.photoStorage,
    adminsNeedSecondFactor: false,
  });
  url = await server.listen({ host: '127.0.0.1', port: 0 });
  shops = await times(50, () => tools.addShop());
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(async () => {
  await server.close();
  await steps.close();
  await api.close();
});
// Until the full hour nobody hears that a bid is over: the answer is bidder_not_ready.
beforeEach(waitForRoomInTheHour, 30_000);
afterEach(() => tools.throwReported());

interface Answer {
  code: string;
  id: string | undefined;
}
async function send(
  who: Person,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
): Promise<Answer> {
  const response = await fetch(`${url}/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await api.auth.tokenFor(who)}`,
      ...(body && { 'content-type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const answer = (text === '' ? {} : JSON.parse(text)) as { id?: string; error?: { code: string } };
  return { code: answer.error?.code ?? String(response.status), id: answer.id };
}
const accept = (who: Person, bidId: string, itemId: string) =>
  send(who, 'POST', `/bids/${bidId}/accept`, { itemId });
const place = ({ person, card }: Bidder, cardId: string, more: Record<string, unknown> = {}) =>
  send(person, 'POST', '/bids', {
    cardId,
    slab: SLAB,
    amountCents: 10_000,
    isAnonymous: true,
    paymentMethodId: card,
    ...more,
  });
const codes = (answers: Answer[]) => answers.map(({ code }) => code);
const tally = (answers: Answer[]) =>
  Object.fromEntries(
    [...Map.groupBy(codes(answers), String)].map(([code, all]) => [code, all.length]),
  );
const shopAt = (index: number): Shop => {
  const shop = shops[index % shops.length];
  if (shop === undefined) throw new Error('No shop');
  return shop;
};

/** An open bid, of someone new unless values say who. Without the checks of a request. */
async function addBid(cardId: string, bidder?: Bidder): Promise<{ bidId: string; bidder: Bidder }> {
  const who = bidder ?? (await tools.addBidder());
  const values = { buyerId: who.person.id, paymentMethodRef: who.card };
  return { bidId: await api.addBid({ cardId, ...values }), bidder: who };
}

/** Everybody waits for a row, in this order as far as there are connections. Then all go at once. */
async function atOnce<T>(
  [table, id]: [table: 'bids' | 'items' | 'users' | 'offers', id: string],
  requests: (() => Promise<T>)[],
): Promise<T[]> {
  const running: Promise<T>[] = [];
  await api.db.transaction(async (tx) => {
    // As USER_LOCK, because every row that points to a user waits for a stronger one.
    await tx.execute(
      sql`select from ${sql.identifier('app')}.${sql.identifier(table)} where id = ${id} for no key update`,
    );
    for (const request of requests) {
      running.push(request());
      await waitFor(Math.min(running.length, CONNECTIONS));
    }
  });
  return Promise.all(running);
}
/** Until so many requests wait for a lock. */
async function waitFor(count: number): Promise<void> {
  const isWaiting = sql`datname = current_database() and wait_event_type = 'Lock'`;
  const look = () => api.asOwner.execute(sql`select from pg_stat_activity where ${isWaiting}`);
  const options = { interval: 5, timeout: 5_000 };
  await expect.poll(async () => (await look()).rows.length, options).toBeGreaterThanOrEqual(count);
}

/** What the tables say, however it went: each accepted bid has one deal, one hold, one sale and one charge. */
async function look(bidIds: string[]) {
  const all = await api.db.select().from(bids).where(inArray(bids.id, bidIds));
  const deals = await api.db.select().from(offers).where(inArray(offers.bidId, bidIds));
  const isOfThese = inArray(
    sales.offerId,
    deals.map(({ id }) => id),
  );
  const sold = await api.db.select().from(sales).where(isOfThese);
  const soldIds = sold.map(({ id }) => id);
  const itemIds = deals.map(({ itemId }) => itemId);
  const isHeld = and(inArray(reservations.itemId, itemIds), isNull(reservations.releasedAt));
  const count = (status: string) => all.filter((bid) => bid.status === status).length;
  const accepted = count('accepted');
  expect({
    deals: deals.length,
    items: new Set(itemIds).size,
    sales: sold.length,
    holds: await api.db.$count(reservations, isHeld),
    charges: await api.db.$count(moneyMoves, inArray(moneyMoves.saleId, soldIds)),
  }).toEqual({
    deals: accepted,
    items: accepted,
    sales: accepted,
    holds: accepted,
    charges: accepted,
  });
  return { accepted, open: count('open') };
}

describe('one bid is one sale', () => {
  // With the gate they all wait for the bid before the first one goes. Without it they arrive as they do.
  it.each([{ gate: true }, { gate: false }])(
    'when 50 sellers accept it (gate: $gate)',
    async ({ gate }) => {
      const cardId = await api.addCard();
      const itemIds = await times(50, (index) => tools.addCopy(shopAt(index).sellerId, cardId));
      const { bidId, bidder } = await addBid(cardId);
      const requests = itemIds.map((id, index) => () => accept(shopAt(index).owner, bidId, id));
      const answers = gate
        ? await atOnce(['bids', bidId], requests)
        : await Promise.all(requests.map((request) => request()));
      expect(tally(answers)).toEqual({ 200: 1, bidder_not_ready: 49 });
      expect(await look([bidId])).toEqual({ accepted: 1, open: 0 });
      const isFree = and(inArray(items.id, itemIds), eq(items.saleState, 'available'));
      expect(await api.db.$count(items, isFree)).toBe(49);
      // The bidder pays once.
      while (await steps.work({ times: 2 }));
      const [user] = await api.db.select().from(users).where(eq(users.id, bidder.person.id));
      const paid = api.payments.money().buyers[user?.providerCustomerId ?? ''];
      expect([paid, steps.failures]).toEqual([10_000, []]);
    },
  );

  it('when it is accepted 20 times with the same item, and each gets the same answer', async () => {
    const [{ owner, sellerId }, cardId] = [shopAt(0), await api.addCard()];
    const itemId = await tools.addCopy(sellerId, cardId);
    const { bidId } = await addBid(cardId);
    const answers = await times(20, () => accept(owner, bidId, itemId));
    expect(tally(answers)).toEqual({ 200: 20 });
    expect(new Set(answers.map(({ id }) => id)).size).toBe(1);
    expect(await look([bidId])).toEqual({ accepted: 1, open: 0 });
  });

  it.each([{ gate: true }, { gate: false }])(
    'and one item is, when a seller accepts 20 bids with it (gate: $gate)',
    async ({ gate }) => {
      const [{ owner, sellerId }, cardId] = [shopAt(1), await api.addCard()];
      const itemId = await tools.addCopy(sellerId, cardId);
      const bidIds = (await times(20, () => addBid(cardId))).map((one) => one.bidId);
      const requests = bidIds.map((bidId) => () => accept(owner, bidId, itemId));
      const answers = gate
        ? await atOnce(['items', itemId], requests)
        : await Promise.all(requests.map((request) => request()));
      expect(tally(answers)).toEqual({ 200: 1, on_hold: 19 });
      expect(await look(bidIds)).toEqual({ accepted: 1, open: 19 });
    },
  );

  it('when 10 sellers with 2 copies each accept all of 10 bids at once', async () => {
    const cardId = await api.addCard();
    const stock = await times(20, async (index) => {
      const { owner, sellerId } = shopAt(index % 10);
      return { owner, itemId: await tools.addCopy(sellerId, cardId) };
    });
    const bidIds = (await times(10, () => addBid(cardId))).map((one) => one.bidId);
    const pairs = stock
      .flatMap((one) => bidIds.map((bidId) => ({ ...one, bidId, order: Math.random() })))
      .toSorted((a, b) => a.order - b.order);
    const answers = await Promise.all(
      pairs.map(({ owner, itemId, bidId }) => accept(owner, bidId, itemId)),
    );
    const { 200: sold, bidder_not_ready: over = 0, on_hold: held = 0, ...others } = tally(answers);
    expect([sold, over + held, others]).toEqual([10, 190, {}]);
    expect(await look(bidIds)).toEqual({ accepted: 10, open: 0 });
  });
});

describe('whoever comes first wins, when a seller accepts while', () => {
  interface Scene extends Shop {
    cardId: string;
    itemId: string;
    bidId: string;
    bidder: Bidder;
  }
  const replaces = ({ cardId, bidder, bidId }: Scene, amountCents: number, more = {}) =>
    place(bidder, cardId, { replacesBidId: bidId, amountCents, ...more });
  /** The other one, its answer when it is late and when it is early, and what the seller hears then. */
  const others: [string, (scene: Scene) => Promise<Answer>, string, string, string][] = [
    [
      'the bidder withdraws',
      ({ bidder, bidId }) => send(bidder.person, 'POST', `/bids/${bidId}/withdraw`),
      'bid_closed',
      '200',
      'bidder_not_ready',
    ],
    [
      'the bidder bids less',
      (scene) => replaces(scene, 5_000),
      'bid_closed',
      '201',
      'bidder_not_ready',
    ],
    ['the bidder renews', (scene) => replaces(scene, 10_000), 'bid_closed', '200', '200'],
    [
      'an admin suspends the bidder',
      ({ bidder }) => send(admin, 'PATCH', `/admin/users/${bidder.person.handle}`, SUSPEND),
      '200',
      '200',
      'bidder_not_ready',
    ],
  ];
  it.each(others)('%s', async (_name, other, whenLate, whenEarly, tooLate) => {
    for (const acceptsFirst of [true, false]) {
      const cardId = await api.addCard();
      const shop = await tools.addShop();
      const itemId = await tools.addCopy(shop.sellerId, cardId);
      const { bidId, bidder } = await addBid(cardId);
      const scene = { ...shop, cardId, itemId, bidId, bidder };
      const both = [() => accept(shop.owner, bidId, itemId), () => other(scene)] as const;
      const answers = await atOnce(['bids', bidId], acceptsFirst ? [...both] : both.toReversed());
      expect(codes(answers)).toEqual(acceptsFirst ? ['200', whenLate] : [whenEarly, tooLate]);
      // Whoever wanted one card has promised at most one.
      const theirs = await api.db.select().from(bids).where(eq(bids.buyerId, bidder.person.id));
      const promised = theirs.filter(({ status }) => status === 'open' || status === 'accepted');
      expect(promised.length).toBeLessThanOrEqual(1);
      const isSold = acceptsFirst || tooLate === '200';
      expect((await look([bidId])).accepted).toBe(isSold ? 1 : 0);
      const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
      expect(item?.saleState).toBe(isSold ? 'reserved' : 'available');
    }
  });

  it('the bidder names another payment method: that one is charged', async () => {
    const [{ owner, sellerId }, cardId] = [await tools.addShop(), await api.addCard()];
    const itemId = await tools.addCopy(sellerId, cardId);
    const { bidId, bidder } = await addBid(cardId);
    const [user] = await api.db.select().from(users).where(eq(users.id, bidder.person.id));
    const other = api.payments.addCard(user?.providerCustomerId ?? '');
    const same = { replacesBidId: bidId, paymentMethodId: other };
    const answers = await atOnce(
      ['bids', bidId],
      [() => place(bidder, cardId, same), () => accept(owner, bidId, itemId)],
    );
    expect(codes(answers)).toEqual(['200', '200']);
    const [charge] = await api.db
      .select({ cardRef: moneyMoves.paymentMethodRef })
      .from(moneyMoves)
      .innerJoin(sales, eq(sales.id, moneyMoves.saleId))
      .where(eq(sales.itemId, itemId));
    expect(charge?.cardRef).toBe(other);
  });

  it('a colleague takes the item down, or makes it cost less', async () => {
    for (const [change, tooLate] of [
      [{ visibility: 'private' }, 'not_sold_online'],
      [{ priceCents: 9_000 }, 'above_price'],
    ] as const) {
      for (const acceptsFirst of [true, false]) {
        const [{ owner, sellerId }, cardId] = [shopAt(2), await api.addCard()];
        const itemId = await tools.addCopy(sellerId, cardId);
        const { bidId } = await addBid(cardId);
        const both = [
          () => accept(owner, bidId, itemId),
          () => send(owner, 'PATCH', `/items/${itemId}`, { version: 1, ...change }),
        ] as const;
        const answers = await atOnce(
          ['items', itemId],
          acceptsFirst ? [...both] : both.toReversed(),
        );
        expect(codes(answers)).toEqual(acceptsFirst ? ['200', 'not_available'] : ['200', tooLate]);
        expect(await look([bidId])).toEqual(
          acceptsFirst ? { accepted: 1, open: 0 } : { accepted: 0, open: 1 },
        );
      }
    }
  });

  it('we take the item down: a sale that has begun goes on, and no other can begin', async () => {
    // All that this needs is the lock of the item and these columns.
    const removeItem = (itemId: string): Promise<Answer> =>
      withTransaction(steps.deps.pool, async (tx) => {
        await lockItem(tx, itemId);
        const removed = { removedAt: new Date(), visibility: 'private' } as const;
        await tx.update(items).set(removed).where(eq(items.id, itemId));
        return { code: '200', id: itemId };
      });
    for (const acceptsFirst of [true, false]) {
      const [{ owner, sellerId }, cardId] = [shopAt(5), await api.addCard()];
      const itemId = await tools.addCopy(sellerId, cardId);
      const { bidId } = await addBid(cardId);
      const both = [() => accept(owner, bidId, itemId), () => removeItem(itemId)] as const;
      const answers = await atOnce(['items', itemId], acceptsFirst ? [...both] : both.toReversed());
      expect(codes(answers)).toEqual(acceptsFirst ? ['200', '200'] : ['200', 'removed']);
      expect((await look([bidId])).accepted).toBe(acceptsFirst ? 1 : 0);
    }
  });

  it('an admin suspends the owner: the item is not sold online any more', async () => {
    const [{ owner, sellerId }, cardId] = [
      await tools.addShop({ payoutsEnabled: true }),
      await api.addCard(),
    ];
    const itemId = await tools.addCopy(sellerId, cardId);
    const { bidId } = await addBid(cardId);
    let answer: Promise<Answer> | undefined;
    await api.db.transaction(async (tx) => {
      await tx.select().from(items).where(eq(items.id, itemId)).for('update');
      answer = accept(owner, bidId, itemId);
      await waitFor(1);
      const suspended = await send(admin, 'PATCH', `/admin/users/${owner.handle}`, SUSPEND);
      expect(suspended.code).toBe('200');
    });
    expect((await answer)?.code).toBe('not_sold_online');
    expect(await look([bidId])).toEqual({ accepted: 0, open: 1 });
    // Their level alone would not have stopped it.
    const [user] = await api.db.select().from(users).where(eq(users.id, owner.id));
    expect(user).toMatchObject({ status: 'suspended', verificationLevel: 2 });
  });

  it('a colleague deletes the item', async () => {
    for (const acceptsFirst of [true, false]) {
      const [{ owner, sellerId }, cardId] = [shopAt(3), await api.addCard()];
      const itemId = await tools.addCopy(sellerId, cardId);
      const { bidId } = await addBid(cardId);
      const both = [
        () => accept(owner, bidId, itemId),
        () => send(owner, 'DELETE', `/items/${itemId}`),
      ] as const;
      const answers = await atOnce(['items', itemId], acceptsFirst ? [...both] : both.toReversed());
      expect(codes(answers)).toEqual(
        acceptsFirst ? ['200', 'not_available'] : ['204', 'not_found'],
      );
    }
  });

  /** What the two have to write to each other before one of them can block the other. */
  async function openThread(bidder: Bidder, itemId: string): Promise<string> {
    const opened = await tools.post(bidder.person, '/threads', { itemId, body: 'Hello' });
    return opened.json<{ thread: { id: string } }>().thread.id;
  }
  it('one of the two blocks the other', async () => {
    for (let round = 0; round < 30; round += 1) {
      const [{ owner, sellerId }, cardId] = [await tools.addShop(), await api.addCard()];
      const itemId = await tools.addCopy(sellerId, cardId);
      const { bidId, bidder } = await addBid(cardId);
      const threadId = await openThread(bidder, itemId);
      const isBySeller = round % 2 === 0;
      const blocker = isBySeller ? owner : bidder.person;
      const soon = () => setTimeout(Math.random() * 10);
      const [answer, block] = await Promise.all([
        soon().then(() => accept(owner, bidId, itemId)),
        soon().then(() => send(blocker, 'POST', '/blocks', { threadId })),
      ]);
      expect(block.code).toBe('201');
      expect(isBySeller ? ['200'] : ['200', 'bidder_not_ready']).toContain(answer.code);
    }
  });

  it('the bidder blocks the seller at the last moment: the block waits for the sale', async () => {
    const [{ owner, sellerId }, cardId] = [await tools.addShop(), await api.addCard()];
    const itemId = await tools.addCopy(sellerId, cardId);
    const { bidId, bidder } = await addBid(cardId);
    const threadId = await openThread(bidder, itemId);
    // The sale closes this one after it has looked for a block.
    const offerId = await api.addOffer(itemId);
    const answers = await atOnce(
      ['offers', offerId],
      [
        () => accept(owner, bidId, itemId),
        () => send(bidder.person, 'POST', '/blocks', { threadId }),
      ],
    );
    expect(codes(answers)).toEqual(['200', '201']);
  });

  it('the seller makes the card another one, others bid on it, and the clock runs', async () => {
    const seen = new Set<string>();
    for (let round = 0; round < 25; round += 1) {
      const { owner, sellerId } = shopAt(round);
      const typed = { sport: 'baseball', brand: 'Topps', year: '2021', setName: 'Heritage' };
      const card = { ...typed, cardNumber: `R${round}`, player: 'Mike Truot' };
      const itemId =
        (
          await send(owner, 'POST', '/items', {
            sellerId,
            card,
            slab: { ...SLAB, certNumber: String(20_000_000 + round) },
          })
        ).id ?? '';
      await api.addPhoto(itemId);
      const bulk = { itemIds: [itemId], visibility: 'live' };
      expect((await send(owner, 'POST', '/items/bulk', bulk)).code).toBe('200');
      const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
      const cardId = item?.cardId ?? '';
      const { bidId } = await addBid(cardId);
      const crowd = await times(6, () => tools.addBidder());
      const soon = () => setTimeout(Math.random() * 15);
      const [correction, sold, ...placed] = await Promise.all([
        soon().then(() =>
          send(owner, 'PATCH', `/items/${itemId}`, {
            version: item?.version,
            card: { ...card, player: 'Mike Trout' },
          }),
        ),
        soon().then(() => accept(owner, bidId, itemId)),
        ...crowd.map((bidder) => soon().then(() => place(bidder, cardId, { amountCents: 2_000 }))),
        ...[1, 2].map(() =>
          soon()
            .then(() => withTransaction(steps.deps.pool, (tx) => settleBids(tx, 100)))
            .then(() => ({ code: '201', id: undefined })),
        ),
      ]);
      expect(tally(placed)).toEqual({ 201: 8 });
      const isSold = sold.code === '200';
      expect(sold.code).toBe(isSold ? '200' : 'bidder_not_ready');
      expect(correction.code).toBe(isSold ? 'not_available' : '200');
      // An open bid is for the card as it is called now.
      const isOpen = and(eq(bids.cardId, cardId), eq(bids.status, 'open'));
      for (const { title } of await api.db.select().from(bids).where(isOpen)) {
        expect(title).toContain(isSold ? 'Mike Truot' : 'Mike Trout');
      }
      seen.add(isSold ? 'sold' : 'corrected');
    }
    expect(seen.size).toBe(2);
  });
});

it('a bid for a box waits for a correction that is being saved, and is for the right one', async () => {
  const box = { sport: 'baseball', brand: 'Topps', year: '2024', boxType: 'hobby_box' } as const;
  const id = randomUUID();
  const typed = { id, name: 'Chrome', upc: '00887521999999', searchWords: [], source: 'test list' };
  await api.db.insert(sealedProducts).values({ ...box, ...typed });
  const bidder = await tools.addBidder();
  let answer: Promise<Answer> | undefined;
  await api.db.transaction(async (tx) => {
    const isThis = eq(sealedProducts.id, id);
    await tx.select().from(sealedProducts).where(isThis).for('update'); // as whoever corrects one
    await tx.update(sealedProducts).set({ name: 'Heritage' }).where(isThis);
    answer = place(bidder, '', { cardId: undefined, slab: undefined, sealedProductId: id });
    await waitFor(1);
  });
  expect((await answer)?.code).toBe('201');
  const [bid] = await api.db.select().from(bids).where(eq(bids.sealedProductId, id));
  expect(bid?.title).toBe('2024 Topps Heritage (hobby_box)');
});

describe('a bid with the old id of a card that was joined to another one', () => {
  /** Whether there is a card with the old name too makes no difference for a bid. */
  const join = (cardId: string, intoCardId: string, oldNameExists = false) =>
    send(admin, 'POST', `/admin/cards/${cardId}/join`, { intoCardId, oldNameExists });
  const rowOf = async (bidId: string | undefined) =>
    (
      await api.db
        .select()
        .from(bids)
        .where(eq(bids.id, bidId ?? ''))
    )[0];

  it.each([false, true])('is for the other card, and an own bid is found: %s', async (exists) => {
    const [old, into] = [await api.addCard(), await api.addCard({ player: 'Mike Trout' })];
    const bidder = await tools.addBidder();
    const before = await place(bidder, old);
    expect(codes([before, await join(old, into, exists)])).toEqual(['201', '200']);
    expect(await rowOf(before.id)).toMatchObject({ endedBecause: 'card_corrected', cardId: into });
    const made = await place(bidder, old);
    expect(made.code).toBe('201');
    const row = await rowOf(made.id);
    expect([row?.cardId, row?.title]).toEqual([into, expect.stringContaining('Mike Trout')]);
    expect((await place(bidder, into)).code).toBe('bid_open');
    const change = { amountCents: 9_000, replacesBidId: made.id };
    expect((await place(bidder, old, change)).code).toBe('201');
  });

  it('is for the other card too when it waits for the join', async () => {
    const [old, into] = [await api.addCard(), await api.addCard()];
    // The join holds both cards when it comes to this bid.
    const { bidId } = await addBid(old);
    const bidder = await tools.addBidder();
    const answers = await atOnce(
      ['bids', bidId],
      [() => join(old, into), () => place(bidder, old)],
    );
    expect(codes(answers)).toEqual(['200', '201']);
    expect(await rowOf(answers[1]?.id)).toMatchObject({ status: 'open', cardId: into });
  });

  it('never stays with the old one, whoever is first', async () => {
    const seen = new Set<string>();
    for (let round = 0; round < 40; round += 1) {
      const [old, into] = [await api.addCard(), await api.addCard()];
      const bidder = await tools.addBidder();
      const soon = () => setTimeout(Math.random() * 20);
      const [placed, joined] = await Promise.all([
        soon().then(() => place(bidder, old)),
        soon().then(() => join(old, into, round % 2 === 0)),
      ]);
      expect(codes([placed, joined])).toEqual(['201', '200']);
      const row = await rowOf(placed.id);
      expect(row?.cardId).toBe(into);
      seen.add(row?.endedBecause ?? 'open');
    }
    expect(seen).toEqual(new Set(['open', 'card_corrected']));
  });
});

describe('one person at many places', () => {
  it('has one bid, however often they send it, and never more than they may have', async () => {
    const [bidder, cardId] = [await tools.addBidder(), await api.addCard()];
    const low = { amountCents: 1_000 };
    const clientId = randomUUID();
    const same = await times(10, () => place(bidder, cardId, { ...low, clientId }));
    expect(tally(same)).toEqual({ 200: 9, 201: 1 });
    expect(new Set(same.map(({ id }) => id)).size).toBe(1);
    expect(tally(await times(10, () => place(bidder, cardId, low)))).toEqual({ bid_open: 10 });
    const cards = await times(40, () => api.addCard());
    const many = await times(40, (index) => place(bidder, cards[index] ?? '', low));
    expect(tally(many)).toEqual({ 201: 24, too_many_bids: 16 });
    const rich = await tools.addBidder();
    const high = { amountCents: 300_000 };
    const all = await times(20, (index) => place(rich, cards[index] ?? '', high));
    expect(tally(all)).toEqual({ 201: 3, bids_too_high: 17 });
  });

  it('has only bids with a name or only bids without, also when both come at once', async () => {
    const bidder = await tools.addBidder();
    const cards = await times(20, () => api.addCard());
    const answers = await times(20, (index) =>
      place(bidder, cards[index] ?? '', { isAnonymous: index % 2 === 0, amountCents: 1_000 }),
    );
    expect(tally(answers)).toEqual({ 201: 10, mixed_names: 10 });
  });

  it('changes a bid ten times at once: one change works, and one bid is open', async () => {
    const [bidder, cardId] = [await tools.addBidder(), await api.addCard()];
    const { bidId } = await addBid(cardId, bidder);
    const answers = await times(10, (index) =>
      place(bidder, cardId, { replacesBidId: bidId, amountCents: 1_000 + index }),
    );
    expect(tally(answers)).toEqual({ 201: 1, bid_closed: 9 });
    const isOpen = and(eq(bids.buyerId, bidder.person.id), eq(bids.status, 'open'));
    expect(await api.db.$count(bids, isOpen)).toBe(1);
  });

  it('is suspended while a bid is on its way: it is refused, or ends with the others', async () => {
    for (const bidsFirst of [true, false]) {
      const [bidder, cardId] = [await tools.addBidder(), await api.addCard()];
      const path = `/admin/users/${bidder.person.handle}`;
      const both = [
        () => place(bidder, cardId),
        () => send(admin, 'PATCH', path, SUSPEND),
      ] as const;
      const answers = await atOnce(
        ['users', bidder.person.id],
        bidsFirst ? [...both] : both.toReversed(),
      );
      expect(codes(answers)).toEqual(bidsFirst ? ['201', '200'] : ['200', 'account_suspended']);
      const mine = await api.db.select().from(bids).where(eq(bids.buyerId, bidder.person.id));
      expect(mine.map(({ endedBecause }) => endedBecause)).toEqual(bidsFirst ? ['suspended'] : []);
    }
  });

  it('loses the level while a bid is on its way', async () => {
    const [bidder, cardId] = [await tools.addBidder(), await api.addCard()];
    const isTheirs = eq(users.id, bidder.person.id);
    let answer: Promise<Answer> | undefined;
    await api.db.transaction(async (tx) => {
      await tx.update(users).set({ verificationLevel: 0 }).where(isTheirs);
      answer = place(bidder, cardId);
      await waitFor(1);
    });
    expect((await answer)?.code).toBe('verification_required');
  });
});

it('a bid whose time runs out while the seller waits counts, because the seller came in time', async () => {
  const [{ owner, sellerId }, cardId] = [shopAt(4), await api.addCard()];
  const itemId = await tools.addCopy(sellerId, cardId);
  const { bidId } = await addBid(cardId);
  const isThis = eq(bids.id, bidId);
  await api.db
    .update(bids)
    .set({ expiresAt: new Date(Date.now() + 500) })
    .where(isThis);
  let answer: Promise<Answer> | undefined;
  await api.db.transaction(async (tx) => {
    await tx.select().from(items).where(eq(items.id, itemId)).for('update');
    answer = accept(owner, bidId, itemId);
    await setTimeout(700);
  });
  expect((await answer)?.code).toBe('200');
  const late = await addBid(cardId);
  await api.db.update(bids).set({ expiresAt: new Date() }).where(eq(bids.id, late.bidId));
  const other = await tools.addCopy(sellerId, cardId);
  expect((await accept(owner, late.bidId, other)).code).toBe('bidder_not_ready');
});
