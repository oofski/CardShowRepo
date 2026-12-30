import { businessConfig } from '@app/config';
import {
  blocks,
  items,
  notifications,
  offers,
  reservations,
  type sales,
  sellerMembers,
  shows,
  users,
} from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import type { OfferView } from '../src/deal-views.ts';
import { removeAll } from './permission-table.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

// The first page of the app: what waits for somebody (D76). It leads to other pages, and has nothing that they have not.

const MINUTE = 60_000;
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * MINUTE);

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
beforeEach(() => removeAll(api));
afterAll(() => api.close());

interface Waiting {
  count: number;
  offers: OfferView[];
  sales: { id: string; isYourTurn: boolean }[];
  threads: { id: string; unread: number; you: string; lastMessage: { body: string } | null }[];
  theirs: { count: number; offers: OfferView[] };
  inShop: number;
  shows: { id: string; isOn: boolean; days: unknown[] }[];
}
async function get<T>(who: Person | undefined, path: string, status = 200): Promise<T> {
  const response = await api.call(who, 'GET', `/v1${path}`);
  expect([path, response.statusCode]).toEqual([path, status]);
  return response.json<T>();
}
const waitingFor = (who: Person) => get<Waiting>(who, '/me/waiting');
const idsOf = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);

async function addShop(plan: 'free' | 'team' = 'team') {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner, { plan }) };
}
/** A shop at a show that is on, with an item that somebody can make an offer for. */
async function addShopAtShow() {
  const shop = await addShop();
  const showId = await api.addShow({ startsAt: inMinutes(-60), endsAt: inMinutes(600) });
  const boothId = await api.addBooth(showId, shop.sellerId, { tableNumber: '214' });
  const add = () => api.addItem(shop.sellerId, { visibility: 'live', priceCents: 5_000 });
  return { ...shop, showId, boothId, add, itemId: await add() };
}
/** Somebody without a shop who shows a card. */
async function addCollector() {
  const owner = await api.addPerson({}, { collectionShownAt: new Date() });
  const sellerId = await api.addSeller(owner, { isShop: false });
  const add = () => api.addItem(sellerId, { inCollectionSince: new Date() });
  return { owner, sellerId, add };
}
const inCollection = { inCollection: true };
/** An offer that the seller has countered: it waits for the buyer. */
async function addCounter(itemId: string, values: Partial<typeof offers.$inferInsert> = {}) {
  const buyerId = values.buyerId ?? (await api.addPerson()).id;
  const first = { ...values, buyerId, status: 'countered' } as const;
  const parentOfferId = await api.addOffer(itemId, first);
  return api.addOffer(itemId, { ...values, buyerId, parentOfferId, madeBy: 'seller' });
}
/** Through the routes, so that there is news of it. */
async function write(who: Person, itemId: string, ...bodies: string[]): Promise<string> {
  const first = await api.call(who, 'POST', '/v1/threads', { itemId, body: bodies[0] });
  expect(first.statusCode).toBe(201);
  const { id } = first.json<{ thread: { id: string } }>().thread;
  for (const body of bodies.slice(1)) await answer(who, id, body);
  return id;
}
async function answer(who: Person, threadId: string, body: string): Promise<void> {
  const response = await api.call(who, 'POST', `/v1/threads/${threadId}/messages`, { body });
  expect(response.statusCode).toBe(201);
}

describe('what waits for somebody', () => {
  it('is nothing for somebody new', async () => {
    expect(await waitingFor(await api.addPerson())).toEqual({
      count: 0,
      offers: [],
      sales: [],
      threads: [],
      theirs: { count: 0, offers: [] },
      inShop: 0,
      shows: [],
    });
  });

  it('has what a buyer has to do, the one that ends first on top, and apart from it what others have to do', async () => {
    const { add } = await addShopAtShow();
    const buyer = await api.addPerson();
    const mine = { buyerId: buyer.id };
    const [a, b, c, d, e] = [await add(), await add(), await add(), await add(), await add()];
    const late = await addCounter(a, { ...mine, expiresAt: inMinutes(25) });
    await api.holdItem(b, { ...mine, expiresAt: inMinutes(10) });
    const soon = await addCounter(c, { ...mine, expiresAt: inMinutes(5) });
    const open = await api.addOffer(d, { ...mine, expiresAt: inMinutes(20) });
    await addCounter(e, { ...mine, expiresAt: inMinutes(-1) }); // over by the clock
    await api.addOffer(e); // of somebody else
    const { offers: found, theirs, count, inShop } = await waitingFor(buyer);
    expect(
      found.map(({ id, hold, isYourTurn }) => [
        id === soon,
        id === late,
        hold !== null,
        isYourTurn,
      ]),
    ).toEqual([
      [true, false, false, true],
      [false, false, true, false],
      [false, true, false, true],
    ]);
    expect([count, idsOf(theirs.offers), theirs.count, inShop]).toEqual([3, [open], 1, 0]);
  });

  it('says how much there is, also when the lists are cut', async () => {
    const { add } = await addShopAtShow();
    const buyer = await api.addPerson();
    const { offers: most, theirs: mostTheirs } = businessConfig.home;
    for (let n = 0; n < most + 3; n += 1) {
      await addCounter(await add(), { buyerId: buyer.id });
    }
    for (let n = 0; n < mostTheirs + 2; n += 1)
      await api.addOffer(await add(), { buyerId: buyer.id });
    const found = await waitingFor(buyer);
    expect([found.count, found.offers.length]).toEqual([most + 3, most]);
    expect([found.theirs.count, found.theirs.offers.length]).toEqual([mostTheirs + 2, mostTheirs]);
  });

  it('has the offers and holds of the own collection, with and without a shop', async () => {
    const [collector, shop] = [await addCollector(), await addShop()];
    const shown = { inCollectionSince: new Date() };
    const ofShop = { ...shop, add: () => api.addItem(shop.sellerId, shown) };
    for (const { owner, add } of [collector, ofShop]) {
      const [asked, countered, held] = [await add(), await add(), await add()];
      const offer = await api.addOffer(asked, inCollection);
      const own = await addCounter(countered, { ...inCollection });
      const buyer = await api.addPerson();
      await api.holdItem(held, { buyerId: buyer.id, expiresAt: inMinutes(5) });
      await api.db.update(offers).set(inCollection).where(eq(offers.itemId, held));
      const found = await waitingFor(owner);
      expect([found.count, found.theirs.count, found.inShop]).toEqual([2, 1, 0]);
      expect(
        found.offers.map(({ id, canBeDone, booth }) => [id === offer, canBeDone, booth]),
      ).toEqual([
        [false, true, null],
        [true, false, null],
      ]);
      expect(idsOf(found.theirs.offers)).toEqual([own]);
      const other = await waitingFor(buyer);
      expect([other.count, other.offers.map(({ hold }) => hold?.isActive)]).toEqual([1, [true]]);
    }
  });

  it('has only a number of what waits in the shops of somebody, and never what it is', async () => {
    const { owner, sellerId, add, itemId } = await addShopAtShow();
    const staff = await api.addPerson();
    await api.addStaff(sellerId, staff);
    const offerId = await api.addOffer(itemId);
    await addCounter(await add(), {}); // waits for the buyer
    await api.holdItem(await add());
    await api.addOffer(
      await api.addItem(sellerId, { inCollectionSince: new Date() }),
      inCollection,
    );
    await write(await api.addPerson(), itemId, 'Is it still there?');
    const sold = await api.addItem(sellerId, { visibility: 'live' });
    await api.addOnlineSale(sold, { state: 'sold' }); // has to be sent
    const [ofOwner, ofStaff] = [await waitingFor(owner), await waitingFor(staff)];
    expect([ofOwner.inShop, ofOwner.count, ofOwner.offers.map((one) => one.inCollection)]).toEqual([
      3,
      1,
      [true],
    ]);
    // For staff the collection of the owner is a part of the shop.
    expect([ofStaff.inShop, ofStaff.count, ofStaff.threads]).toEqual([4, 0, []]);
    expect(JSON.stringify(ofStaff)).not.toContain(offerId);
    // Together it is every offer that the page of the deals counts, and nothing twice.
    for (const [who, own] of [
      [owner, 1],
      [staff, 0],
    ] as const) {
      const { waiting, waitingSales } = await get<{ waiting: number; waitingSales: number }>(
        who,
        '/deals?tab=pending',
      );
      expect(waiting + waitingSales + 1).toBe((await waitingFor(who)).inShop + own); // 1: the conversation
    }
    await api.db.delete(sellerMembers).where(eq(sellerMembers.userId, staff.id));
    expect((await waitingFor(staff)).inShop).toBe(0);
  });

  it('has conversations with what they have not read, how many and the last words', async () => {
    const { owner, itemId, add } = await addShopAtShow();
    const [buyer, collector] = [await api.addPerson(), await addCollector()];
    const [first, second] = [
      await write(buyer, itemId, 'Hello'),
      await write(buyer, await add(), 'And this one?'),
    ];
    expect((await waitingFor(buyer)).count).toBe(0); // they have only written themselves
    await answer(owner, first, 'It is');
    await answer(owner, first, 'Come to 214');
    await answer(owner, second, 'Yes');
    const found = await waitingFor(buyer);
    expect(found.threads).toMatchObject([
      { id: second, unread: 1, you: 'buyer', lastMessage: { body: 'Yes' } },
      { id: first, unread: 2, you: 'buyer', lastMessage: { body: 'Come to 214' } },
    ]);
    expect(found.count).toBe(2);
    await api.call(buyer, 'POST', '/v1/notifications/read', { about: first });
    expect(idsOf((await waitingFor(buyer)).threads)).toEqual([second]);

    // About a card that is only shown: a conversation begins with an offer.
    const cardId = await collector.add();
    const sent = await api.call(buyer, 'POST', `/v1/items/${cardId}/offers`, {
      channel: 'booth',
      amountCents: 900,
      inCollection: true,
    });
    const { threadId } = sent.json<OfferView>();
    await answer(buyer, threadId ?? '', 'Can we meet?');
    const theirs = await waitingFor(collector.owner);
    expect(theirs.threads).toMatchObject([{ id: threadId, unread: 1, you: 'seller' }]);
    expect([theirs.count, theirs.inShop]).toEqual([2, 0]);
  });

  it('has a purchase only while the buyer has to do something', async () => {
    const { sellerId } = await addShop();
    const buyer = await api.addPerson();
    const buy = async (values: Partial<typeof sales.$inferInsert>) => {
      const itemId = await api.addItem(sellerId, { visibility: 'live', ships: true });
      return api.addOnlineSale(itemId, { buyerId: buyer.id, ...values });
    };
    await buy({ state: 'reserved' }); // it is being paid
    await buy({ state: 'shipped' });
    expect(await waitingFor(buyer)).toMatchObject({ count: 0, offers: [], sales: [] });
    const { offerId } = await buy({ state: 'reserved', paymentState: 'failed' });
    const found = await waitingFor(buyer);
    expect(found).toMatchObject({
      count: 1,
      offers: [{ id: offerId, booth: null, sale: { problem: 'declined' } }],
      sales: [],
    });
  });

  it('has nothing of what nobody may see', async () => {
    const { owner, itemId } = await addShopAtShow();
    const buyer = await api.addPerson();
    const offerId = await addCounter(itemId, { buyerId: buyer.id });
    await api.db.insert(notifications).values({
      userId: buyer.id,
      kind: 'message_received',
      groupId: offerId, // of a conversation that is not theirs
      refId: offerId,
    });
    await api.db.update(users).set({ email: 'hidden@example.com' }).where(eq(users.id, owner.id));
    const { threads, offers: found, count } = await waitingFor(buyer);
    expect([threads, count]).toEqual([[], 1]);
    expect(found[0]?.other).toEqual({
      handle: owner.handle,
      displayName: 'Test Person',
      rating: null,
    });
    expect(JSON.stringify(found)).not.toMatch(/hidden|cost/i);
  });
});

describe('the shows on the first page', () => {
  it('are all that are on, and else only the next one', async () => {
    const who = await api.addPerson();
    const day = (days: number) => new Date(Date.now() + days * DAY);
    const add = (from: number, to: number, values: Partial<typeof shows.$inferInsert> = {}) =>
      api.addShow({ startsAt: day(from), endsAt: day(to), ...values });
    await add(-3, -2);
    await add(0.5, 1, { cancelledAt: new Date() });
    const [next, later] = [await add(2, 3), await add(5, 6)];
    expect(idsOf((await waitingFor(who)).shows)).toEqual([next]);
    const [first, second] = [await add(-1, 1), await add(-0.5, 1)];
    await add(-0.5, 1, { cancelledAt: new Date() });
    const { shows: found } = await waitingFor(who);
    expect(idsOf(found)).toEqual([first, second]);
    expect(found.every(({ isOn, days }) => isOn && days.length === 1)).toBe(true);
    expect(idsOf(found)).not.toContain(later);
  });
});

describe('the booth of an offer', () => {
  const boothOf = async (who: Person, offerId: string) =>
    (await get<OfferView>(who, `/offers/${offerId}`)).booth;

  it('says where the two meet, to both of them and in every answer', async () => {
    const { owner, itemId, showId, boothId } = await addShopAtShow();
    const buyer = await api.addPerson();
    const booth = { id: boothId, tableNumber: '214', isConfirmed: false, show: { id: showId } };
    const sent = await api.call(buyer, 'POST', `/v1/items/${itemId}/offers`, {
      channel: 'booth',
      amountCents: 4_000,
    });
    const { id } = sent.json<OfferView>();
    expect(sent.json()).toMatchObject({ booth });
    for (const who of [buyer, owner]) {
      expect(await get(who, `/offers/${id}`)).toMatchObject({ booth, turns: [{ booth }] });
      expect(await get(who, '/deals?tab=pending')).toMatchObject({ deals: [{ booth }] });
    }
    const accepted = await api.call(owner, 'POST', `/v1/offers/${id}/accept`);
    expect(accepted.json()).toMatchObject({ hold: { isActive: true }, booth });
    expect(await waitingFor(buyer)).toMatchObject({ count: 1, offers: [{ id, booth }] });
    const { hold } = accepted.json<OfferView>();
    const ended = await api.call(buyer, 'POST', `/v1/reservations/${hold?.id}/cancel`);
    expect(ended.json()).toMatchObject({ hold: { isActive: false }, booth: null });
  });

  it('is gone when the offer, the hold or the show is over', async () => {
    const { itemId, showId, add } = await addShopAtShow();
    const buyer = await api.addPerson();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id });
    const held = await add();
    await api.holdItem(held, { buyerId: buyer.id });
    const [hold] = await api.db.select().from(reservations).where(eq(reservations.itemId, held));
    const holdId = hold?.offerId ?? '';
    expect(await boothOf(buyer, offerId)).not.toBeNull();
    expect(await boothOf(buyer, holdId)).not.toBeNull();
    const over = { expiresAt: inMinutes(-1) };
    await api.db.update(reservations).set(over).where(eq(reservations.itemId, held));
    expect(await boothOf(buyer, holdId)).toBeNull();
    await api.db
      .update(shows)
      .set({ endsAt: inMinutes(-1) })
      .where(eq(shows.id, showId));
    expect(await boothOf(buyer, offerId)).toBeNull();
    await api.db
      .update(shows)
      .set({ endsAt: inMinutes(60) })
      .where(eq(shows.id, showId));
    await api.db.update(offers).set(over).where(eq(offers.id, offerId));
    expect(await boothOf(buyer, offerId)).toBeNull();
  });

  it('is the one of the show that is on, and none when only the seller knows which one', async () => {
    const { itemId, sellerId, boothId } = await addShopAtShow();
    const buyer = await api.addPerson();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id });
    await api.addBooth(await api.addShow(), sellerId); // next week
    expect(await boothOf(buyer, offerId)).toMatchObject({ id: boothId });
    const other = await api.addShow({ startsAt: inMinutes(-5), endsAt: inMinutes(300) });
    await api.addBooth(other, sellerId, { tableNumber: '9' });
    expect(await boothOf(buyer, offerId)).toBeNull();
  });

  it('is not there for what is sent, and not of a seller who is suspended', async () => {
    const { owner, itemId, add } = await addShopAtShow();
    const buyer = await api.addPerson();
    const online = await api.addOffer(itemId, {
      buyerId: buyer.id,
      channel: 'online',
      shippingPaidBy: 'seller',
      paymentMethodRef: 'pm_test',
    });
    expect(await boothOf(buyer, online)).toBeNull();
    const offerId = await api.addOffer(await add(), { buyerId: buyer.id });
    expect(await boothOf(buyer, offerId)).not.toBeNull();
    await api.db.insert(blocks).values({ blockerId: owner.id, blockedId: buyer.id });
    expect(await boothOf(buyer, offerId)).toBeNull(); // as itemId, so nobody can tell a block from the rest
    await api.db.delete(blocks);
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, owner.id));
    expect(await boothOf(buyer, offerId)).toBeNull();
    expect(await api.db.$count(items)).toBe(2);
  });
});
