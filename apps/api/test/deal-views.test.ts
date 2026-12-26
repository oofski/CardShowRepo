import { randomUUID } from 'node:crypto';

import {
  blocks,
  items,
  ratings,
  reservations,
  sales,
  sellerMembers,
  threads,
  users,
} from '@app/db';
import { photoKeys } from '@app/domain';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { loadAccount } from '../src/accounts.ts';
import { loadOffers, type OfferView } from '../src/deal-views.ts';
import { AT_BOOTH, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const aLink = expect.stringMatching(/^http/) as string;
const minutes = (count: number) => new Date(Date.now() + count * 60_000);

async function createScene() {
  const owner = await api.addPerson({}, { displayName: 'The Shop' });
  const sellerId = await api.addSeller(owner);
  const [staff, buyer, stranger] = [
    await api.addPerson({}, { displayName: 'Secret Staff' }),
    await api.addPerson({}, { displayName: 'The Buyer' }),
    await api.addPerson(),
  ];
  await api.addStaff(sellerId, staff);
  const cardId = await api.addCard({ player: 'Test Player' });
  const itemId = await api.addItem(sellerId, { cardId, visibility: 'live', priceCents: 5_000 });
  const keys = photoKeys(await api.addPhoto(itemId), 1);
  const file = { body: Buffer.from(''), contentType: 'image/webp', createdAt: new Date() };
  for (const key of [keys.large, keys.thumbnail]) api.storage.files.set(key, file);
  return { owner, sellerId, staff, buyer, stranger, itemId };
}

async function look(person: Person, offerIds: string[]): Promise<OfferView[]> {
  const account = await loadAccount(api.db, person.id);
  if (account === undefined) throw new Error('No account');
  const { db, photoStorage: storage } = api;
  return loadOffers({ db, storage, onUnavailable: () => {} }, account, offerIds);
}
const lookOne = async (person: Person, offerId: string) => (await look(person, [offerId]))[0];

describe('an offer', () => {
  it('shows each side the other one, and whose turn it is', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id });
    const both = {
      itemId,
      status: 'open',
      madeBy: 'buyer',
      hold: null,
      title: '2024 Topps Chrome #1 Test Player (base)',
    };
    expect(await lookOne(buyer, offerId)).toMatchObject({
      ...both,
      you: 'buyer',
      other: { handle: owner.handle, displayName: 'The Shop' },
      isYourTurn: false,
      photo: aLink,
    });
    for (const member of [owner, staff]) {
      expect(await lookOne(member, offerId)).toMatchObject({
        ...both,
        you: 'seller',
        other: { handle: buyer.handle, displayName: 'The Buyer' },
        isYourTurn: true,
      });
    }
  });

  it('shows how others have rated the other side, in the part that they have here', async () => {
    const { owner, staff, buyer, stranger, sellerId, itemId } = await createScene();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id });
    const other = async (person: Person) => (await lookOne(person, offerId))?.other;
    expect(await other(buyer)).toEqual({
      handle: owner.handle,
      displayName: 'The Shop',
      rating: null,
    });

    /** From a sale of its own. Each side of it is somebody else in the end. */
    const rate = async (values: Partial<typeof ratings.$inferInsert>) => {
      const sold = await api.addItem(sellerId, { visibility: 'live' });
      const { saleId } = await api.addOnlineSale(sold, { buyerId: stranger.id });
      const row = { saleId, side: 'buyer', raterId: stranger.id, rateeId: owner.id } as const;
      await api.db.insert(ratings).values({ ...row, stars: 5, visibleAt: new Date(), ...values });
    };
    await rate({ stars: 5 });
    await rate({ stars: 4 });
    // As a buyer the owner was awful. That is nothing for someone who buys from them.
    await rate({ side: 'seller', stars: 1 });
    await rate({ stars: 1, visibleAt: minutes(60) });
    await rate({ stars: 1, removedAt: new Date() });
    await rate({ side: 'seller', rateeId: buyer.id, stars: 3 });
    await rate({ side: 'buyer', rateeId: buyer.id, stars: 1 }); // when they sold something
    expect(await other(buyer)).toMatchObject({ rating: { average: 4.5, count: 2 } });
    for (const member of [owner, staff]) {
      expect(await other(member)).toMatchObject({
        handle: buyer.handle,
        rating: { average: 3, count: 1 },
      });
    }
  });

  it('is missing for everyone else, and the order stays', async () => {
    const { buyer, stranger, owner, itemId } = await createScene();
    const mine = await api.addOffer(itemId, { buyerId: buyer.id });
    const theirs = await api.addOffer(itemId, { buyerId: stranger.id });
    expect((await look(buyer, [theirs, mine, randomUUID()])).map(({ id }) => id)).toEqual([mine]);
    expect((await look(owner, [theirs, mine])).map(({ id }) => id)).toEqual([theirs, mine]);
    expect((await look(owner, [mine, theirs])).map(({ id }) => id)).toEqual([mine, theirs]);
  });

  it('of someone who works for the seller now stays the offer of a buyer', async () => {
    const { buyer, sellerId, itemId } = await createScene();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id });
    await api.addStaff(sellerId, buyer);
    expect(await lookOne(buyer, offerId)).toMatchObject({ you: 'buyer', isYourTurn: false });
    await api.db.delete(sellerMembers).where(eq(sellerMembers.userId, buyer.id));
  });

  it('is over by the clock, although nothing has written it down', async () => {
    const { buyer, itemId } = await createScene();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id, expiresAt: minutes(-1) });
    expect(await lookOne(buyer, offerId)).toMatchObject({
      status: 'expired',
      expiredBecause: 'time',
      isYourTurn: false,
    });
  });

  it('says why something else ended it', async () => {
    const { buyer, itemId } = await createScene();
    const end = { status: 'expired', expiredBecause: 'other_accepted' } as const;
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id, ...end });
    expect(await lookOne(buyer, offerId)).toMatchObject(end);
  });
});

describe('what a buyer sees of an item', () => {
  const privately = (itemId: string) =>
    api.db.update(items).set({ visibility: 'private' }).where(eq(items.id, itemId));

  it('is only its old title once it is private', async () => {
    const { buyer, owner, itemId } = await createScene();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id });
    await privately(itemId);
    expect(await lookOne(buyer, offerId)).toMatchObject({ itemId: null, photo: null });
    expect(await lookOne(owner, offerId)).toMatchObject({ itemId, photo: aLink });
  });

  it('is only its old title once someone else has bought it, or its seller is suspended', async () => {
    const { buyer, stranger, owner, sellerId, itemId } = await createScene();
    const [mine, theirs] = [
      await api.addOffer(itemId, { buyerId: buyer.id, status: 'declined' }),
      await api.addOffer(itemId, { buyerId: stranger.id, status: 'accepted' }),
    ];
    const sale = {
      ...AT_BOOTH,
      itemId,
      sellerId,
      soldBy: owner.id,
      buyerId: stranger.id,
      offerId: theirs,
      priceCents: 100,
    };
    await api.db.insert(sales).values({ ...sale, id: randomUUID(), soldAt: new Date() });
    await api.db.update(items).set({ saleState: 'completed' }).where(eq(items.id, itemId));
    expect(await lookOne(buyer, mine)).toMatchObject({ itemId: null, photo: null });
    expect(await lookOne(stranger, theirs)).toMatchObject({ itemId, photo: aLink });

    const other = await createScene();
    const offerId = await api.addOffer(other.itemId, { buyerId: buyer.id });
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, other.owner.id));
    expect(await lookOne(buyer, offerId)).toMatchObject({ itemId: null, photo: null });
    expect(owner.id).not.toBe(other.owner.id);
  });

  it('stays the item for whoever bought it, also in the turns before the last one', async () => {
    const { owner, buyer, sellerId, itemId } = await createScene();
    const mine = { buyerId: buyer.id };
    const first = await api.addOffer(itemId, { ...mine, status: 'countered' });
    const last = await api.addOffer(itemId, {
      ...mine,
      madeBy: 'seller',
      parentOfferId: first,
      status: 'accepted',
    });
    const saleId = randomUUID();
    await api.db.insert(sales).values({
      ...AT_BOOTH,
      id: saleId,
      itemId,
      sellerId,
      soldBy: owner.id,
      buyerId: buyer.id,
      offerId: last,
      priceCents: 100,
      soldAt: new Date(),
    });
    await api.db.update(items).set({ saleState: 'completed' }).where(eq(items.id, itemId));
    const seen = { itemId, photo: aLink };
    expect(await look(buyer, [first, last])).toMatchObject([
      { ...seen, sale: null },
      { ...seen, sale: { id: saleId, state: 'completed' } },
    ]);
  });

  it('is the same after a block as with a suspended seller, unless they hold it', async () => {
    const { buyer, stranger, owner, sellerId, itemId } = await createScene();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id, status: 'declined' });
    const theirs = await api.addOffer(itemId, { buyerId: stranger.id, status: 'declined' });
    const setStatus = (status: 'active' | 'suspended') =>
      api.db.update(users).set({ status }).where(eq(users.id, owner.id));
    await setStatus('suspended');
    const suspended = await lookOne(buyer, offerId);
    expect(suspended).toMatchObject({ itemId: null, photo: null });
    await setStatus('active');

    const held = await api.addItem(sellerId, { visibility: 'live' });
    await api.holdItem(held, { buyerId: buyer.id });
    const [hold] = await api.db.select().from(reservations).where(eq(reservations.itemId, held));
    if (hold === undefined) throw new Error('No hold');
    for (const people of [
      { blockerId: owner.id, blockedId: buyer.id },
      { blockerId: buyer.id, blockedId: owner.id },
    ]) {
      await api.db.insert(blocks).values(people);
      expect(await lookOne(buyer, offerId)).toEqual(suspended);
      expect(await lookOne(buyer, hold.offerId)).toMatchObject({ itemId: held });
      expect(await lookOne(owner, offerId)).toMatchObject({ itemId, photo: aLink });
      expect(await lookOne(stranger, theirs)).toMatchObject({ itemId, photo: aLink });
      await api.db.delete(blocks).where(eq(blocks.blockerId, people.blockerId));
      expect(await lookOne(buyer, offerId)).toMatchObject({ itemId, photo: aLink });
    }
  });
});

it('shows the hold of an accepted offer, until the clock or a person ends it', async () => {
  const { buyer, itemId } = await createScene();
  const holdId = await api.holdItem(itemId, { buyerId: buyer.id });
  const [hold] = await api.db.select().from(reservations).where(eq(reservations.id, holdId));
  if (hold === undefined) throw new Error('No hold');
  const active = { id: holdId, isActive: true, expiresAt: hold.expiresAt, endedBecause: null };
  expect(await lookOne(buyer, hold.offerId)).toMatchObject({
    status: 'accepted',
    hold: active,
    itemId,
  });

  const change = (values: Partial<typeof reservations.$inferInsert>) =>
    api.db.update(reservations).set(values).where(eq(reservations.id, holdId));
  await change({ expiresAt: minutes(-1) });
  const over = { isActive: false, endedBecause: 'expired' };
  expect(await lookOne(buyer, hold.offerId)).toMatchObject({ status: 'accepted', hold: over });
  await change({
    expiresAt: minutes(5),
    releasedAt: new Date(),
    releaseReason: 'cancelled_by_seller',
  });
  const cancelled = { isActive: false, endedBecause: 'cancelled_by_seller' };
  expect(await lookOne(buyer, hold.offerId)).toMatchObject({ hold: cancelled });
});

it('names the conversation of this buyer about this item', async () => {
  const { buyer, stranger, sellerId, itemId } = await createScene();
  const offerId = await api.addOffer(itemId, { buyerId: buyer.id });
  await api.db.insert(threads).values({ itemId, sellerId, buyerId: stranger.id, about: 'x' });
  expect((await lookOne(buyer, offerId))?.threadId).toBeNull();
  await api.db.insert(threads).values({ itemId, sellerId, buyerId: buyer.id, about: 'x' });
  const [mine] = await api.db
    .select()
    .from(threads)
    .where(and(eq(threads.itemId, itemId), eq(threads.buyerId, buyer.id)));
  expect((await lookOne(buyer, offerId))?.threadId).toBe(mine?.id);
});
