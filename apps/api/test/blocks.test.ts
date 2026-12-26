import { randomUUID } from 'node:crypto';

import {
  auditLog,
  blocks,
  items,
  lockItem,
  messages,
  offers,
  reservations,
  threads,
  type Transaction,
  users,
} from '@app/db';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { openThread, refuseIfClosed } from '../src/contacts.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

interface Block {
  id: string;
  person: { handle: string; displayName: string };
  createdAt: string;
}
interface Shop {
  owner: Person;
  staff: Person;
  sellerId: string;
}

async function createShop(): Promise<Shop> {
  const [owner, staff] = [await api.addPerson(), await api.addPerson()];
  const sellerId = await api.addSeller(owner);
  await api.addStaff(sellerId, staff);
  return { owner, staff, sellerId };
}
/** A buyer who has written about an item. */
async function createScene() {
  const shop = await createShop();
  const buyer = await api.addPerson();
  const itemId = await api.addItem(shop.sellerId, { visibility: 'live' });
  return { ...shop, buyer, itemId, threadId: await talk(buyer, itemId) };
}

const begin = (who: Person, itemId: string) =>
  api.call(who, 'POST', '/v1/threads', { itemId, body: 'Hello' });
const answer = (who: Person, threadId: string) =>
  api.call(who, 'POST', `/v1/threads/${threadId}/messages`, { body: 'Hello' });
const block = (who: Person, threadId: string) => api.call(who, 'POST', '/v1/blocks', { threadId });
const unblock = (who: Person, blockId: string) => api.call(who, 'DELETE', `/v1/blocks/${blockId}`);
const read = (who: Person, threadId: string) =>
  api.call(who, 'GET', `/v1/threads/${threadId}/messages`);
const list = (who: Person, side: string) => api.call(who, 'GET', `/v1/threads?side=${side}`);

async function talk(buyer: Person, itemId: string): Promise<string> {
  const response = await begin(buyer, itemId);
  expect(response.statusCode).toBe(201);
  return response.json<{ thread: { id: string } }>().thread.id;
}
async function blockNow(who: Person, threadId: string): Promise<Block> {
  const response = await block(who, threadId);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([201, 'no-store']);
  return response.json<Block>();
}
async function blocksOf(who: Person): Promise<Block[]> {
  const response = await api.call(who, 'GET', '/v1/blocks');
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<{ blocks: Block[] }>().blocks;
}
const stateOf = async (who: Person, threadId: string) =>
  (await read(who, threadId)).json<{ thread: { canWrite: boolean; isBlockedByYou: boolean } }>()
    .thread;

type Response = Awaited<ReturnType<TestApi['call']>>;
/** An answer without the id of its request and without when things were made. */
const withoutChance = ({ statusCode, body }: Response) =>
  `${statusCode} ${body}`.replaceAll(/"requestId":"[^"]+"/g, '');
const outcome = (response: Response) =>
  response.statusCode < 400
    ? response.statusCode
    : response.json<{ error: { code: string } }>().error.code;

/** What the route for offers does. It is built next to this one. */
async function offer(tx: Transaction, buyer: Person, itemId: string, sellerId: string) {
  await refuseIfClosed(tx, buyer.id, sellerId);
  if ((await lockItem(tx, itemId)) === undefined) throw new Error('No item');
  await openThread(tx, { itemId, sellerId, buyerId: buyer.id, about: 'A card' });
  const expiresAt = new Date(Date.now() + 60_000);
  const terms = { madeBy: 'buyer', channel: 'booth', amountCents: 100, itemTitle: 'A' } as const;
  await tx.insert(offers).values({ itemId, sellerId, buyerId: buyer.id, expiresAt, ...terms });
}
const statusOf = async (offerId: string) => {
  const [found] = await api.db.select().from(offers).where(eq(offers.id, offerId));
  return found?.status;
};
const openOffersOf = (buyer: Person) =>
  api.db.$count(offers, and(eq(offers.buyerId, buyer.id), eq(offers.status, 'open')));

describe('a block', () => {
  it.each(['buyer', 'owner'] as const)('from the %s stops both sides', async (side) => {
    const scene = await createScene();
    const { buyer, owner, staff, sellerId, threadId } = scene;
    const other = side === 'buyer' ? owner : buyer;
    const made = await blockNow(scene[side], threadId);
    expect(made).toEqual({
      id: made.id,
      person: { handle: other.handle, displayName: 'Test Person' },
      createdAt: made.createdAt,
    });
    for (const person of [buyer, owner, staff]) {
      expect(outcome(await answer(person, threadId))).toBe('contact_closed');
      expect((await stateOf(person, threadId)).canWrite).toBe(false);
    }
    const another = await api.addItem(sellerId, { visibility: 'live' });
    expect(outcome(await begin(buyer, another))).toBe('contact_closed');
    await expect(
      api.db.transaction((tx) => offer(tx, buyer, another, sellerId)),
    ).rejects.toMatchObject({ code: 'contact_closed' });
    expect(await api.db.$count(threads, eq(threads.itemId, another))).toBe(0);

    // Only the side that did it sees that there is a block.
    const isBlockedByYou = await Promise.all(
      [buyer, owner, staff].map(async (person) => (await stateOf(person, threadId)).isBlockedByYou),
    );
    expect(isBlockedByYou).toEqual(side === 'buyer' ? [true, false, false] : [false, true, true]);
    expect(await blocksOf(scene[side])).toEqual([made]);
    expect(await blocksOf(other)).toEqual([]);
  });

  it('is between two people, so it works in their other roles too', async () => {
    const { buyer, owner, threadId } = await createScene();
    const sellerId = await api.addSeller(buyer);
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const reverse = await talk(owner, itemId);
    await blockNow(buyer, threadId);
    expect(outcome(await answer(owner, reverse))).toBe('contact_closed');
    expect(outcome(await answer(buyer, reverse))).toBe('contact_closed');
    expect(await stateOf(buyer, reverse)).toMatchObject({ canWrite: false, isBlockedByYou: true });
    expect(await stateOf(owner, reverse)).toMatchObject({ isBlockedByYou: false });
  });

  it('touches nobody else, and hides nothing that is public', async () => {
    const { buyer, owner, itemId, threadId } = await createScene();
    const [other, shop] = [await api.addPerson(), await createShop()];
    const theirs = await talk(other, itemId);
    const elsewhere = await talk(buyer, await api.addItem(shop.sellerId, { visibility: 'live' }));
    await blockNow(owner, threadId);
    expect(outcome(await answer(other, theirs))).toBe(201);
    expect(outcome(await answer(buyer, elsewhere))).toBe(201);
    expect((await api.call(buyer, 'GET', `/v1/listings/${itemId}`)).statusCode).toBe(200);
  });

  it('gives the same answers as someone who is suspended', async () => {
    const { buyer, owner, itemId, threadId } = await createScene();
    const look = async (who: Person, other: Person, side: string) => [
      withoutChance(await answer(who, threadId)),
      withoutChance(await read(who, threadId)),
      withoutChance(await list(who, side)),
      withoutChance(await api.call(who, 'GET', `/v1/threads?side=${side}&itemId=${itemId}`)),
      (await api.call(who, 'POST', '/v1/reports', { handle: other.handle, reason: 'spam' }))
        .statusCode < 300,
    ];
    const setStatus = (person: Person, status: 'active' | 'suspended') =>
      api.db.update(users).set({ status }).where(eq(users.id, person.id));

    const byOwner = await blockNow(owner, threadId);
    const blockedBuyer = await look(buyer, owner, 'buying');
    await unblock(owner, byOwner.id);
    await setStatus(owner, 'suspended');
    expect(blockedBuyer).toEqual(await look(buyer, owner, 'buying'));
    await setStatus(owner, 'active');

    const byBuyer = await blockNow(buyer, threadId);
    const blockedOwner = await look(owner, buyer, 'selling');
    await unblock(buyer, byBuyer.id);
    await setStatus(buyer, 'suspended');
    expect(blockedOwner).toEqual(await look(owner, buyer, 'selling'));
    expect(blockedOwner[0]).toContain('409');
    expect(blockedBuyer[1]).toContain('"itemId":null');
  });

  it('that staff make belongs to the owner', async () => {
    const { buyer, owner, staff, sellerId, threadId } = await createScene();
    const colleague = await api.addPerson();
    await api.addStaff(sellerId, colleague);
    const { id } = await blockNow(staff, threadId);
    expect(outcome(await answer(colleague, threadId))).toBe('contact_closed');
    expect(await blocksOf(staff)).toEqual([]);
    expect(await blocksOf(owner)).toMatchObject([{ id, person: { handle: buyer.handle } }]);
    expect(outcome(await unblock(staff, id))).toBe('not_found');
    expect((await unblock(owner, id)).statusCode).toBe(204);

    const entries = await api.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    const people = { blockerId: owner.id, blockedId: buyer.id };
    expect(entries).toMatchObject([
      { action: 'block.added', entity: 'block', actorId: staff.id, before: null, after: people },
      { action: 'block.removed', entity: 'block', actorId: owner.id, before: people, after: null },
    ]);
    // The staff member did it for the seller. As a private person they can still write to the buyer.
    const own = await api.addItem(await api.addSeller(buyer), { visibility: 'live' });
    expect(outcome(await begin(staff, own))).toBe(201);
  });

  it('is there once, whoever presses again', async () => {
    const { owner, staff, threadId } = await createScene();
    const made = await blockNow(owner, threadId);
    for (const person of [owner, staff]) {
      const again = await block(person, threadId);
      expect([again.statusCode, again.json()]).toEqual([200, made]);
    }
    expect(await api.db.$count(auditLog, eq(auditLog.entityId, made.id))).toBe(1);
  });

  it('can be taken back by whom it belongs to, and leaves the one of the other side', async () => {
    const { buyer, owner, threadId } = await createScene();
    const [mine, theirs] = [await blockNow(buyer, threadId), await blockNow(owner, threadId)];
    const unknown = await unblock(buyer, randomUUID());
    expect(withoutChance(await unblock(buyer, theirs.id))).toBe(withoutChance(unknown));
    expect(outcome(unknown)).toBe('not_found');
    expect((await unblock(buyer, mine.id)).statusCode).toBe(204);
    expect(outcome(await unblock(buyer, mine.id))).toBe('not_found');
    expect(await stateOf(buyer, threadId)).toMatchObject({
      canWrite: false,
      isBlockedByYou: false,
    });
    expect(outcome(await answer(buyer, threadId))).toBe('contact_closed');
    await unblock(owner, theirs.id);
    expect(outcome(await answer(buyer, threadId))).toBe(201);
    expect(await stateOf(buyer, threadId)).toMatchObject({ canWrite: true });
  });
});

describe('the open offers between two people', () => {
  /** Offers in both directions, one of each side in each shop, and what a block must not touch. */
  async function createOffers() {
    const { buyer, owner, staff, sellerId, threadId } = await createScene();
    const reverseSellerId = await api.addSeller(buyer);
    async function make(ofSeller: string, by: Person, madeBy: 'buyer' | 'seller') {
      const itemId = await api.addItem(ofSeller, { visibility: 'live' });
      const first = await api.addOffer(itemId, {
        buyerId: by.id,
        status: madeBy === 'buyer' ? 'open' : 'countered',
      });
      if (madeBy === 'buyer') return first;
      return api.addOffer(itemId, { buyerId: by.id, madeBy, parentOfferId: first });
    }
    const between = {
      ofBuyer: await make(sellerId, buyer, 'buyer'),
      ofSeller: await make(sellerId, buyer, 'seller'),
      reverseOfBuyer: await make(reverseSellerId, owner, 'buyer'),
      reverseOfSeller: await make(reverseSellerId, owner, 'seller'),
    };
    const other = await api.addPerson();
    const others = [
      await make(sellerId, other, 'buyer'),
      await make((await createShop()).sellerId, buyer, 'buyer'),
      await make(reverseSellerId, staff, 'buyer'), // for themselves, and not for the seller
    ];
    return { buyer, owner, staff, sellerId, threadId, between, others };
  }

  it.each([
    [
      'buyer',
      {
        ofBuyer: 'withdrawn',
        ofSeller: 'declined',
        reverseOfBuyer: 'declined',
        reverseOfSeller: 'withdrawn',
      },
    ],
    [
      'staff',
      {
        ofBuyer: 'declined',
        ofSeller: 'withdrawn',
        reverseOfBuyer: 'withdrawn',
        reverseOfSeller: 'declined',
      },
    ],
  ] as const)('are closed when the %s blocks, in both directions', async (side, expected) => {
    const scene = await createOffers();
    const { id } = await blockNow(scene[side], scene.threadId);
    for (const name of ['ofBuyer', 'ofSeller', 'reverseOfBuyer', 'reverseOfSeller'] as const) {
      const offerId = scene.between[name];
      expect([name, await statusOf(offerId)]).toEqual([name, expected[name]]);
      expect(
        await api.db.select().from(auditLog).where(eq(auditLog.entityId, offerId)),
      ).toMatchObject([
        { action: `offer.${expected[name]}`, actorId: scene[side].id, before: { status: 'open' } },
      ]);
    }
    for (const offerId of scene.others) expect(await statusOf(offerId)).toBe('open');

    const owner = side === 'buyer' ? scene.buyer : scene.owner;
    await unblock(owner, id);
    expect(await statusOf(scene.between.ofBuyer)).toBe(expected.ofBuyer);
  });

  it('that are over by the clock have expired, and a hold stays', async () => {
    const { buyer, owner, sellerId, threadId } = await createScene();
    const [late, held] = [await api.addItem(sellerId), await api.addItem(sellerId)];
    const expiresAt = new Date(Date.now() - 1_000);
    const offerId = await api.addOffer(late, { buyerId: buyer.id, expiresAt });
    const holdId = await api.holdItem(held, { buyerId: buyer.id });
    await blockNow(owner, threadId);
    expect(await statusOf(offerId)).toBe('expired');
    const [hold] = await api.db.select().from(reservations).where(eq(reservations.id, holdId));
    expect(hold).toMatchObject({ releasedAt: null, offerId: expect.any(String) as string });
    expect(await statusOf(hold?.offerId ?? '')).toBe('accepted');
    const [item] = await api.db.select().from(items).where(eq(items.id, held));
    expect(item?.saleState).toBe('reserved');
  });
});

describe('at the same moment', () => {
  const pause = (milliseconds = 150) =>
    new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    });

  it('a block waits for an offer that is being made, and closes it', async () => {
    const { buyer, owner, sellerId, itemId, threadId } = await createScene();
    let isDone = false;
    let blocking: Promise<void> | undefined;
    await api.db.transaction(async (tx) => {
      await offer(tx, buyer, itemId, sellerId);
      blocking = blockNow(owner, threadId).then(() => {
        isDone = true;
      });
      await pause();
      expect(isDone).toBe(false);
    });
    await blocking;
    expect(await openOffersOf(buyer)).toBe(0);
  });

  it('a new offer and a block leave no open offer', async () => {
    const { owner, sellerId } = await createShop();
    const [startsAt, endsAt] = [new Date(Date.now() - DAY), new Date(Date.now() + DAY)];
    await api.addBooth(await api.addShow({ startsAt, endsAt }), sellerId);
    const seen = new Set<unknown>();
    for (let round = 0; round < 60; round += 1) {
      const buyer = await api.addPerson();
      const add = () => api.addItem(sellerId, { visibility: 'live' });
      const threadId = await talk(buyer, await add());
      const itemIds = [await add(), await add(), await add()];
      const [blocked, ...made] = await Promise.all([
        block(round % 2 === 0 ? buyer : owner, threadId),
        ...itemIds.map((itemId, index) =>
          pause((round % 5) * 2 * index) // the request for the block needs some time until it locks
            .then(() =>
              api.call(buyer, 'POST', `/v1/items/${itemId}/offers`, {
                channel: 'booth',
                amountCents: 1_000,
              }),
            )
            .then(outcome),
        ),
      ]);
      expect(blocked.statusCode).toBe(201);
      for (const one of made) seen.add(one);
      expect(await openOffersOf(buyer)).toBe(0);
    }
    expect(seen).toEqual(new Set([201, 'contact_closed']));
  });

  it('a counteroffer that is being made is closed too', async () => {
    const { buyer, owner, sellerId, itemId, threadId } = await createScene();
    const first = await api.addOffer(itemId, { buyerId: buyer.id });
    let blocking: Promise<Block> | undefined;
    const counter = randomUUID();
    await api.db.transaction(async (tx) => {
      await lockItem(tx, itemId);
      blocking = blockNow(buyer, threadId);
      await pause();
      await tx.update(offers).set({ status: 'countered' }).where(eq(offers.id, first));
      await tx.insert(offers).values({
        id: counter,
        itemId,
        sellerId,
        buyerId: buyer.id,
        parentOfferId: first,
        madeBy: 'seller',
        channel: 'booth',
        amountCents: 200,
        itemTitle: 'A',
        expiresAt: new Date(Date.now() + 60_000),
      });
    });
    await blocking;
    expect([await statusOf(first), await statusOf(counter)]).toEqual(['countered', 'declined']);
    expect(await blocksOf(owner)).toEqual([]);
  });

  it('messages and a block: nothing is written after it', async () => {
    const seen = new Set<unknown>();
    for (let round = 0; round < 25; round += 1) {
      const { buyer, owner, staff, sellerId, threadId } = await createScene();
      const another = await api.addItem(sellerId, { visibility: 'live' });
      const writing = [
        ...[buyer, owner, staff, buyer, owner].map((person) => answer(person, threadId)),
        begin(buyer, another),
      ];
      const blocked = await block(round % 2 === 0 ? buyer : owner, threadId);
      const late = [await answer(buyer, threadId), await answer(staff, threadId)];
      const results = (await Promise.all(writing)).map(outcome);
      expect([blocked.statusCode, ...late.map(outcome)]).toEqual([
        201,
        'contact_closed',
        'contact_closed',
      ]);
      for (const result of results) seen.add(result);
      const threadIds = api.db
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.sellerId, sellerId));
      const saved = await api.db.$count(messages, inArray(messages.threadId, threadIds));
      expect(saved).toBe(1 + results.filter((result) => result === 201).length);
    }
    expect([...seen].filter((one) => one !== 201 && one !== 'contact_closed')).toEqual([]);
  });

  it('two people who block each other, several times each, make two blocks', async () => {
    for (let round = 0; round < 10; round += 1) {
      const { buyer, owner, staff, itemId, threadId } = await createScene();
      await api.addOffer(itemId, { buyerId: buyer.id });
      const pressed = await Promise.all(
        [buyer, owner, staff, buyer, owner, staff].map((person) => block(person, threadId)),
      );
      const made = pressed.map(({ statusCode }) => statusCode);
      expect(made.filter((status) => status === 201)).toHaveLength(2);
      expect(made.filter((status) => status === 200)).toHaveLength(4);
      expect(await api.db.$count(blocks, eq(blocks.blockerId, buyer.id))).toBe(1);
      expect(await api.db.$count(blocks, eq(blocks.blockerId, owner.id))).toBe(1);
      expect(await openOffersOf(buyer)).toBe(0);
    }
  });

  it('blocking and taking it back never fail', async () => {
    const { owner, staff, threadId } = await createScene();
    const seen = new Set<unknown>();
    for (let round = 0; round < 40; round += 1) {
      const { id } = (await block(owner, threadId)).json<Block>();
      const both = await Promise.all([
        unblock(owner, id),
        block(staff, threadId),
        block(owner, threadId),
      ]);
      for (const response of both) seen.add(outcome(response));
    }
    expect([...seen].filter((one) => ![200, 201, 204].includes(Number(one)))).toEqual([]);
  });
});
