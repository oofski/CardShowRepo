import { businessConfig } from '@app/config';
import {
  auditLog,
  blocks,
  createJobSender,
  createPool,
  endOffers,
  items,
  lockItem,
  offers,
  offerStatus,
  reservations,
  settleDue,
  withTransaction,
} from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { buildApp } from '../src/app.ts';
import { lockPair } from '../src/contacts.ts';
import { lockOffersOf } from '../src/offers.ts';
import { LOCAL, type Person, startTestApi, type TestApi } from './test-api.ts';

const CONNECTIONS = 20;

let api: TestApi;
let server: FastifyInstance;
let url: string;
let pool: Pool;
let buyer: Person;
let buyers: Person[];
/** The same API once more, over real HTTP and with more connections to the database. */
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  const { config } = api.database;
  pool = createPool(
    { ...config, poolMax: CONNECTIONS },
    { applicationName: 'races', onConnectionError: () => {}, lockTimeoutMs: 14_000 },
  );
  const jobs = createJobSender(config, () => {});
  server = await buildApp({
    ...LOCAL,
    logger: createLogger({ service: 'api', level: 'silent', rawErrorMessages: false }),
    reportError: api.reportError,
    isDatabaseReady: () => Promise.resolve(true),
    serveDocs: false,
    adminsNeedSecondFactor: false,
    pool,
    auth: createSupabaseAuth({ url: api.auth.url, publishableKey: 'test' }),
    payments: createFakePayments().provider,
    storage: api.photoStorage,
    jobs,
  });
  server.addHook('onClose', () => jobs.stop());
  url = await server.listen({ host: '127.0.0.1', port: 0 });
  buyer = await api.addPerson();
  buyers = await Promise.all(Array.from({ length: 50 }, () => api.addPerson()));
});
afterAll(async () => {
  await server.close();
  await pool.end();
  await api.close();
});

interface Answer {
  status: number;
  /** Of a refusal. */
  code: string | undefined;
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
  return { status: response.status, code: answer.error?.code, id: answer.id };
}
const accept = (who: Person, offerId: string) => send(who, 'POST', `/offers/${offerId}/accept`);
const offer = (who: Person, itemId: string, more?: Record<string, unknown>) =>
  send(who, 'POST', `/items/${itemId}/offers`, { channel: 'booth', amountCents: 500, ...more });

/** A seller whose show is on, and an item there. */
async function createScene() {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  const hour = 60 * 60_000;
  const [startsAt, endsAt] = [new Date(Date.now() - hour), new Date(Date.now() + hour)];
  await api.addBooth(await api.addShow({ startsAt, endsAt }), sellerId);
  const itemId = await addItem(sellerId);
  return { owner, sellerId, itemId };
}
const addItem = (sellerId: string) =>
  api.addItem(sellerId, { visibility: 'live', priceCents: 5_000 });

/** An open offer of the seller, who has countered the one of the buyer. */
async function addCounter(itemId: string, buyerId: string): Promise<string> {
  const parentOfferId = await api.addOffer(itemId, { buyerId, status: 'countered' });
  return api.addOffer(itemId, { buyerId, madeBy: 'seller', parentOfferId });
}

/** Everybody waits for the item, in this order as far as there are connections. Then all go at once. */
async function atOnce<T>(itemId: string, requests: (() => Promise<T>)[]): Promise<T[]> {
  const running: Promise<T>[] = [];
  await api.db.transaction(async (tx) => {
    await tx.select().from(items).where(eq(items.id, itemId)).for('update');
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

const statuses = (answers: Answer[]) => answers.map(({ status, code }) => code ?? status);
const tally = (answers: Answer[]) =>
  Object.fromEntries(
    Map.groupBy(statuses(answers), String)
      .entries()
      .map(([status, all]) => [status, all.length]),
  );

/** What is left of all of it. */
async function look(itemId: string) {
  const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
  const rows = await api.db.select().from(offers).where(eq(offers.itemId, itemId));
  const holds = and(eq(reservations.itemId, itemId), isNull(reservations.releasedAt));
  const reserved = and(eq(auditLog.entityId, itemId), eq(auditLog.action, 'item.reserved'));
  return {
    saleState: item?.saleState,
    holds: await api.db.$count(reservations, holds),
    everHeld: await api.db.$count(reservations, eq(reservations.itemId, itemId)),
    recorded: await api.db.$count(auditLog, reserved),
    accepted: rows.filter((row) => row.status === 'accepted').length,
    open: rows.filter((row) => row.status === 'open').length,
    closedByIt: rows.filter((row) => row.expiredBecause === 'other_accepted').length,
  };
}
const oneHold = { saleState: 'reserved', holds: 1, everHeld: 1, recorded: 1, accepted: 1, open: 0 };

describe('50 simultaneous accepts on one item give exactly one reservation', () => {
  // With the gate they all wait for the item before the first one goes. Without it they arrive as they do.
  const rounds = [{ gate: true }, { gate: false }, { gate: true }, { gate: false }];
  const race = (itemId: string, gate: boolean, requests: (() => Promise<Answer>)[]) =>
    gate ? atOnce(itemId, requests) : Promise.all(requests.map((request) => request()));

  it.each(rounds)('of 50 offers, all by the seller (gate: $gate)', async ({ gate }) => {
    const { owner, itemId } = await createScene();
    const made = await Promise.all(buyers.map(({ id }) => api.addOffer(itemId, { buyerId: id })));
    const answers = await race(
      itemId,
      gate,
      made.map((id) => () => accept(owner, id)),
    );
    expect(tally(answers)).toEqual({ 200: 1, offer_closed: 49 });
    expect(await look(itemId)).toEqual({ ...oneHold, closedByIt: 49 });
  });

  it.each(rounds)('of the same offer, 50 times (gate: $gate)', async ({ gate }) => {
    const { owner, itemId } = await createScene();
    const id = await api.addOffer(itemId);
    const answers = await race(
      itemId,
      gate,
      buyers.map(() => () => accept(owner, id)),
    );
    expect(tally(answers)).toEqual({ 200: 50 });
    expect(await look(itemId)).toEqual({ ...oneHold, closedByIt: 0 });
  });

  it.each(rounds)('by the seller and by buyers (gate: $gate)', async ({ gate }) => {
    const { owner, itemId } = await createScene();
    const requests = await Promise.all(
      buyers.map(async (person, index) => {
        if (index % 2 === 0) {
          const id = await api.addOffer(itemId, { buyerId: person.id });
          return () => accept(owner, id);
        }
        const id = await addCounter(itemId, person.id);
        return () => accept(person, id);
      }),
    );
    const answers = await race(itemId, gate, requests);
    expect(tally(answers)).toEqual({ 200: 1, offer_closed: 49 });
    expect(await look(itemId)).toEqual({ ...oneHold, closedByIt: 49 });
  });
});

describe('whoever comes first wins, when the seller accepts while', () => {
  type Scene = Awaited<ReturnType<typeof createScene>> & { offerId: string };
  const others: [string, (scene: Scene) => Promise<Answer>, string | number, string | number][] = [
    [
      'the buyer withdraws',
      ({ offerId }) => send(buyer, 'POST', `/offers/${offerId}/withdraw`),
      'offer_closed',
      200,
    ],
    [
      'a colleague counters',
      ({ owner, offerId }) =>
        send(owner, 'POST', `/offers/${offerId}/counter`, { amountCents: 2_000 }),
      'offer_closed',
      201,
    ],
    [
      'a colleague lowers the price',
      ({ owner, itemId }) =>
        send(owner, 'PATCH', `/items/${itemId}`, { version: 1, priceCents: 900 }),
      'not_available',
      200,
    ],
    [
      'a colleague takes the item down',
      ({ owner, itemId }) =>
        send(owner, 'PATCH', `/items/${itemId}`, { version: 1, visibility: 'private' }),
      'not_available',
      200,
    ],
  ];

  it.each(others)('%s', async (_name, other, whenLate, whenEarly) => {
    for (const acceptsFirst of [true, false]) {
      const scene = await createScene();
      const offerId = await api.addOffer(scene.itemId, { buyerId: buyer.id });
      const both = [
        () => accept(scene.owner, offerId),
        () => other({ ...scene, offerId }),
      ] as const;
      const answers = await atOnce(scene.itemId, acceptsFirst ? [...both] : both.toReversed());
      expect(statuses(answers)).toEqual(
        acceptsFirst ? [200, whenLate] : [whenEarly, 'offer_closed'],
      );
      const { saleState, holds, accepted } = await look(scene.itemId);
      expect({ saleState, holds, accepted }).toEqual(
        acceptsFirst
          ? { saleState: 'reserved', holds: 1, accepted: 1 }
          : { saleState: 'available', holds: 0, accepted: 0 },
      );
    }
  });

  it('a colleague makes it another card, by correcting another copy', async () => {
    const { owner } = await createScene();
    const card = { sport: 'baseball', brand: 'Topps', year: '2022', setName: 'Chrome' };
    for (const acceptsFirst of [true, false]) {
      const trout = { ...card, cardNumber: acceptsFirst ? '1' : '2', player: 'Mike Trout' };
      const typed = { card: trout, priceCents: 5_000, ships: false };
      const [first = '', second = ''] = [
        (await send(owner, 'POST', '/items', typed)).id,
        (await send(owner, 'POST', '/items', typed)).id,
      ];
      await send(owner, 'POST', '/items/bulk', { itemIds: [first, second], visibility: 'live' });
      const offerId = await api.addOffer(second);
      const both = [
        () => accept(owner, offerId),
        () =>
          send(owner, 'PATCH', `/items/${first}`, {
            version: 2,
            card: { ...trout, player: 'Shohei Ohtani' },
          }),
      ] as const;
      const answers = await atOnce(second, acceptsFirst ? [...both] : both.toReversed());
      // Nobody can correct what someone else has on hold.
      expect(statuses(answers)).toEqual(
        acceptsFirst ? [200, 'catalog_conflict'] : [200, 'offer_closed'],
      );
      expect((await look(second)).holds).toBe(acceptsFirst ? 1 : 0);
    }
  });

  it('the item is deleted: that never works any more', async () => {
    const { owner, itemId } = await createScene();
    const offerId = await api.addOffer(itemId);
    const answers = await atOnce(itemId, [
      () => send(owner, 'DELETE', `/items/${itemId}`),
      () => accept(owner, offerId),
      () => send(owner, 'DELETE', `/items/${itemId}`),
    ]);
    expect(statuses(answers)).toEqual(['has_offers', 200, 'not_available']);
  });
});

describe('a new offer', () => {
  it('and deleting the item: one of them is too late', async () => {
    for (const offersFirst of [true, false]) {
      const { owner, itemId } = await createScene();
      const both = [
        () => offer(buyer, itemId),
        () => send(owner, 'DELETE', `/items/${itemId}`),
      ] as const;
      const answers = await atOnce(itemId, offersFirst ? [...both] : both.toReversed());
      expect(statuses(answers)).toEqual(offersFirst ? [201, 'has_offers'] : [204, 'not_found']);
    }
  });

  it('is there once, however often the buyer sends it', async () => {
    const { itemId } = await createScene();
    const answers = await atOnce(
      itemId,
      Array.from({ length: 5 }, () => () => offer(buyer, itemId)),
    );
    expect(tally(answers)).toEqual({ 201: 1, offer_open: 4 });

    const { itemId: other } = await createScene();
    const clientId = crypto.randomUUID();
    const same = await atOnce(
      other,
      Array.from({ length: 5 }, () => () => offer(buyer, other, { clientId })),
    );
    expect(tally(same)).toEqual({ 200: 4, 201: 1 });
    expect(new Set(same.map(({ id }) => id)).size).toBe(1);
  });

  it('is refused above the limit of the buyer, also for 50 items at once', async () => {
    const { owner, sellerId } = await createScene();
    const keen = await api.addPerson();
    const itemIds = await Promise.all(buyers.map(() => addItem(sellerId)));
    const running: Promise<Answer>[] = [];
    await api.db.transaction(async (tx) => {
      // They wait for a block that does not come, and are then all counted at the same moment.
      await lockPair(tx, owner.id, keen.id, 'exclusive');
      running.push(...itemIds.map((itemId) => offer(keen, itemId)));
      await waitFor(CONNECTIONS);
    });
    const most = businessConfig.openOffersPerBuyer;
    const refused = itemIds.length - most;
    expect(tally(await Promise.all(running))).toEqual({ 201: most, too_many_offers: refused });
    expect(await api.db.$count(offers, eq(offers.buyerId, keen.id))).toBe(most);
  });

  it('can take the place of one that ran out while a counteroffer to it waited', async () => {
    const { owner, sellerId } = await createScene();
    const keen = await api.addPerson();
    const most = businessConfig.openOffersPerBuyer;
    const itemIds = await Promise.all(Array.from({ length: most }, () => addItem(sellerId)));
    const made = await Promise.all(itemIds.map((id) => api.addOffer(id, { buyerId: keen.id })));
    const [first = ''] = made;
    const another = await addItem(sellerId);
    const running: Promise<Answer>[] = [];
    await withTransaction(pool, async (tx) => {
      await lockOffersOf(tx, keen.id);
      running.push(send(owner, 'POST', `/offers/${first}/counter`, { amountCents: 2_000 }));
      await waitFor(1);
      const justNow = sql`clock_timestamp()`;
      await api.db.update(offers).set({ expiresAt: justNow }).where(eq(offers.id, first));
      running.push(offer(keen, another));
      await waitFor(2);
    });
    expect(statuses(await Promise.all(running))).toEqual(['offer_closed', 201]);
    const isOpen = and(eq(offers.buyerId, keen.id), eq(offerStatus, 'open'));
    expect(await api.db.$count(offers, isOpen)).toBe(most);
  });

  it('for two items with one id of the phone is two offers', async () => {
    const { sellerId } = await createScene();
    const clientId = crypto.randomUUID();
    const two = [await addItem(sellerId), await addItem(sellerId)];
    const answers = await Promise.all(two.map((id) => offer(buyer, id, { clientId })));
    expect(statuses(answers)).toEqual([201, 201]);
    expect(new Set(answers.map(({ id }) => id)).size).toBe(2);
  });

  it('never stays open on an item that is being held for someone else', async () => {
    const { owner, sellerId } = await createScene();
    for (let round = 0; round < 6; round += 1) {
      const itemId = await addItem(sellerId);
      const wanted = await api.addOffer(itemId);
      const requests = buyers.slice(0, 30).map((person) => () => offer(person, itemId));
      requests.splice(10, 0, () => accept(owner, wanted));
      const answers =
        round % 2 === 0
          ? await atOnce(itemId, requests)
          : await Promise.all(requests.map((request) => request()));
      expect([200, 201, 'on_hold']).toEqual(expect.arrayContaining(statuses(answers)));
      expect(await look(itemId)).toMatchObject(oneHold);
    }
  });

  it('waits for a block between the two, and the other way around', async () => {
    const { owner, itemId } = await createScene();
    const running: Promise<Answer>[] = [];
    await withTransaction(pool, async (tx) => {
      await lockPair(tx, owner.id, buyer.id, 'exclusive');
      running.push(offer(buyer, itemId));
      await waitFor(1);
      await tx.insert(blocks).values({ blockerId: owner.id, blockedId: buyer.id });
    });
    expect(statuses(await Promise.all(running))).toEqual(['contact_closed']);

    await api.db.delete(blocks);
    const [made] = await atOnce<unknown>(itemId, [
      () => offer(buyer, itemId),
      () => withTransaction(pool, (tx) => lockPair(tx, buyer.id, owner.id, 'exclusive')),
    ]);
    expect(made).toMatchObject({ status: 201 });
  });
});

it.each([
  ['accept', undefined, 200],
  ['counter', { amountCents: 2_000 }, 201],
] as const)('waits for a block of the other side before the item: %s', async (how, body, good) => {
  for (const answersFirst of [true, false]) {
    const { owner, itemId } = await createScene();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id });
    // What a block does. It has to find the counteroffer too.
    const block = () =>
      withTransaction(pool, async (tx) => {
        await lockPair(tx, buyer.id, owner.id, 'exclusive');
        await tx.insert(blocks).values({ blockerId: buyer.id, blockedId: owner.id });
        await lockItem(tx, itemId);
        await endOffers(tx, buyer.id, eq(offers.itemId, itemId), { status: 'withdrawn' });
      });
    const both = [() => send(owner, 'POST', `/offers/${offerId}/${how}`, body), block] as const;
    const answers = await atOnce<unknown>(itemId, answersFirst ? [...both] : both.toReversed());
    expect(answers[answersFirst ? 0 : 1]).toMatchObject(
      answersFirst ? { status: good } : { status: 409, code: 'offer_closed' },
    );
    expect((await look(itemId)).open).toBe(0);
  }
});

it('ends a hold once, also when both sides end it', async () => {
  const { owner, itemId } = await createScene();
  const path = `/reservations/${await api.holdItem(itemId, { buyerId: buyer.id })}/cancel`;
  const answers = await atOnce(itemId, [
    () => send(buyer, 'POST', path),
    () => send(owner, 'POST', path),
    () => send(buyer, 'POST', path),
  ]);
  expect(statuses(answers)).toEqual([200, 'hold_over', 200]);
  const released = and(eq(auditLog.entityId, itemId), eq(auditLog.action, 'item.released'));
  expect(await api.db.$count(auditLog, released)).toBe(1);
});

it('counts a request that arrived in time, although the time ran out while it waited', async () => {
  const { owner, itemId } = await createScene();
  const offerId = await api.addOffer(itemId);
  let running: Promise<Answer> | undefined;
  await api.db.transaction(async (tx) => {
    await tx.select().from(items).where(eq(items.id, itemId)).for('update');
    running = accept(owner, offerId);
    await waitFor(1);
    const justNow = sql`clock_timestamp()`;
    await tx.update(offers).set({ expiresAt: justNow }).where(eq(offers.id, offerId));
  });
  expect(await running).toMatchObject({ status: 200 });
  expect(await look(itemId)).toMatchObject(oneHold);
});

it('works while the job writes down what is over', async () => {
  const { owner, sellerId } = await createScene();
  let isDone = false;
  const job = async () => {
    while (!isDone) await withTransaction(pool, (tx) => settleDue(tx, 3));
  };
  const jobs = [job(), job()];
  for (let round = 0; round < 10; round += 1) {
    const itemId = await addItem(sellerId);
    const made = await Promise.all(
      buyers.slice(0, 20).map(({ id: buyerId }, index) => {
        const isOver = index % 2 === 0;
        const expiresAt = new Date(Date.now() + (isOver ? -1_000 : 60_000));
        return api.addOffer(itemId, { buyerId, expiresAt });
      }),
    );
    const answers = await Promise.all(made.map((id) => accept(owner, id)));
    expect(tally(answers)).toEqual({ 200: 1, offer_closed: 19 });
    expect(await look(itemId)).toEqual({ ...oneHold, closedByIt: 9 });
  }
  isDone = true;
  await Promise.all(jobs);
  const ends = await api.db
    .select({ count: sql<number>`count(*)::int` })
    .from(auditLog)
    .where(eq(auditLog.action, 'offer.expired'))
    .groupBy(auditLog.entityId);
  expect(new Set(ends.map(({ count }) => count))).toEqual(new Set([1]));
});

describe('a card that is only shown in a collection', () => {
  /** In a shop, because only there it can be put up for sale. */
  async function createCollection() {
    const owner = await api.addPerson({}, { collectionShownAt: new Date() });
    const sellerId = await api.addSeller(owner);
    const addShown = () => api.addItem(sellerId, { inCollectionSince: new Date() });
    return { owner, sellerId, itemId: await addShown(), addShown };
  }
  type Scene = Awaited<ReturnType<typeof createCollection>>;
  const offerThere = (who: Person, itemId: string) => offer(who, itemId, { inCollection: true });

  it('is held once, also when 50 offers are accepted at once', async () => {
    const { owner, itemId } = await createCollection();
    const made = await Promise.all(
      buyers.map(({ id }) => api.addOffer(itemId, { buyerId: id, inCollection: true })),
    );
    const answers = await atOnce(
      itemId,
      made.map((id) => () => accept(owner, id)),
    );
    expect(tally(answers)).toEqual({ 200: 1, offer_closed: 49 });
    expect(await look(itemId)).toEqual({ ...oneHold, closedByIt: 49 });
  });

  const off = { takesOffers: false };
  const ends: [string, (scene: Scene) => Promise<Answer>, string][] = [
    ['hides it', ({ owner }) => send(owner, 'POST', '/me/collection/hide'), 'not_found'],
    [
      'takes no offers any more',
      ({ owner }) => send(owner, 'PATCH', '/me/collection', off),
      'no_offers',
    ],
    [
      'takes none for the card',
      ({ owner, itemId }) => send(owner, 'PATCH', `/me/collection/cards/${itemId}`, off),
      'no_offers',
    ],
    [
      'puts it up for sale',
      ({ owner, itemId }) =>
        send(owner, 'PATCH', `/items/${itemId}`, { version: 1, visibility: 'live' }),
      'for_sale',
    ],
    [
      'takes it out',
      ({ owner, itemId }) =>
        send(owner, 'PATCH', `/items/${itemId}`, { version: 1, inCollection: false }),
      'not_found',
    ],
  ];
  it.each(ends)('has no open offer once its owner %s', async (_name, change, refusal) => {
    for (const offersFirst of [true, false]) {
      const scene = await createCollection();
      await scene.addShown(); // the switch is for all of them, in whatever order they are
      const both = [() => offerThere(buyer, scene.itemId), () => change(scene)] as const;
      const answers = await atOnce(scene.itemId, offersFirst ? [...both] : both.toReversed());
      expect(statuses(answers)).toEqual(offersFirst ? [201, 200] : [200, refusal]);
      expect((await look(scene.itemId)).open).toBe(0);
    }
    // And as they come, with several people at once.
    for (let round = 0; round < 15; round += 1) {
      const scene = await createCollection();
      const requests = buyers.slice(0, 6).map((one) => () => offerThere(one, scene.itemId));
      requests.splice(round % 7, 0, () => change(scene));
      const answers = await Promise.all(requests.map((request) => request()));
      expect([200, 201, refusal]).toEqual(expect.arrayContaining(statuses(answers)));
      expect((await look(scene.itemId)).open).toBe(0);
    }
  });

  it('is done or free again, and never both', async () => {
    for (const isDoneFirst of [true, false]) {
      const { owner, itemId } = await createCollection();
      const offerId = await api.addOffer(itemId, { buyerId: buyer.id, inCollection: true });
      await accept(owner, offerId);
      const [hold] = await api.db
        .select()
        .from(reservations)
        .where(eq(reservations.itemId, itemId));
      const path = `/reservations/${hold?.id}`;
      const both = [
        () => send(owner, 'POST', `${path}/done`),
        () => send(buyer, 'POST', `${path}/cancel`),
      ] as const;
      const answers = await atOnce(itemId, isDoneFirst ? [...both] : both.toReversed());
      expect(statuses(answers)).toEqual([200, 'hold_over']);
      expect((await look(itemId)).saleState).toBe(isDoneFirst ? 'completed' : 'available');
    }
  });

  it('is done late or held for somebody else, and never both', async () => {
    for (const isDoneFirst of [true, false]) {
      const { owner, itemId } = await createCollection();
      const lateId = await api.addOffer(itemId, { buyerId: buyer.id, inCollection: true });
      await accept(owner, lateId);
      const [hold] = await api.db
        .update(reservations)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(reservations.itemId, itemId))
        .returning();
      const { id: otherId = '' } = await offerThere(await api.addPerson(), itemId);
      const both = [
        () => send(owner, 'POST', `/reservations/${hold?.id}/done`),
        () => accept(owner, otherId),
      ] as const;
      const answers = await atOnce(itemId, isDoneFirst ? [...both] : both.toReversed());
      expect(statuses(answers)).toEqual([200, isDoneFirst ? 'offer_closed' : 'hold_over']);
      expect(await look(itemId)).toMatchObject({
        saleState: isDoneFirst ? 'completed' : 'reserved',
        holds: isDoneFirst ? 0 : 1,
        open: 0,
      });
    }
  });
});

it('never answered any of this with an error of our own', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
