import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  auditLog,
  blocks,
  items,
  moneyMoves,
  offers,
  reservations,
  sales,
  sellerMembers,
  threads,
  users,
} from '@app/db';
import { findSecrets } from '@app/db/testing';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import type { OfferView } from '../src/deal-views.ts';
import { giveCard } from './purchase-scene.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

// Offers for a card that its owner only shows in their collection (D57). For what is for sale see offers.test.ts.

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const MINUTE = 60_000;
const { windows, openOffersPerBuyer } = businessConfig;
const inMinutes = (from: Date, to: Date | null | undefined) =>
  ((to?.getTime() ?? 0) - from.getTime()) / MINUTE;

type Body = Record<string, unknown>;
type Response = Awaited<ReturnType<TestApi['call']>>;
type ItemValues = Partial<typeof items.$inferInsert>;
interface Item {
  id: string;
  sellerId: string;
  version: number;
  saleState: string;
  inCollection: boolean;
  isShownInCollection: boolean;
  takesCollectionOffers: boolean;
}

/** The status, and why it was refused. */
const outcome = (response: Response) =>
  response.statusCode < 400
    ? response.statusCode
    : `${response.statusCode} ${response.json<{ error: { code: string } }>().error.code}`;
function good<T>(response: Response, status = 200): T {
  expect([response.statusCode, response.body]).toEqual([status, expect.any(String)]);
  return response.json<T>();
}
const view = (response: Response, status = 200) => good<OfferView>(response, status);

const post = (who: Person | undefined, path: string, body?: Body) =>
  api.call(who, 'POST', `/v1${path}`, body);
const patch = (who: Person | undefined, path: string, body: Body) =>
  api.call(who, 'PATCH', `/v1${path}`, body);
const get = (who: Person | undefined, path: string) => api.call(who, 'GET', `/v1${path}`);
const offerFor = (who: Person | undefined, itemId: string, body?: Body) =>
  post(who, `/items/${itemId}/offers`, {
    channel: 'booth',
    inCollection: true,
    amountCents: 12_000,
    ...body,
  });
const answer = (who: Person, offerId: string, how: string, body?: Body) =>
  post(who, `/offers/${offerId}/${how}`, body);
const readOffer = async (who: Person, offerId: string) =>
  view(await get(who, `/offers/${offerId}`));
const done = (who: Person, reservationId: string | undefined) =>
  post(who, `/reservations/${reservationId}/done`);

const inCollection = (values?: ItemValues) => ({ inCollectionSince: new Date(), ...values });
const setUser = (person: Person, values: Partial<typeof users.$inferInsert>) =>
  api.db.update(users).set(values).where(eq(users.id, person.id));
const itemOf = async (itemId: string) => {
  const [row] = await api.db.select().from(items).where(eq(items.id, itemId));
  if (row === undefined) throw new Error('No item');
  return row;
};
const statusOf = async (offerId: string) => {
  const [row] = await api.db.select().from(offers).where(eq(offers.id, offerId));
  return [row?.status, row?.expiredBecause];
};

/** Somebody without a shop, whose collection everybody sees, with one card in it. And somebody who wants it. */
async function addScene(values?: ItemValues) {
  const owner = await api.addPerson(
    {},
    { displayName: 'Casey Fox', collectionShownAt: new Date() },
  );
  const sellerId = await api.addSeller(owner, { isShop: false });
  const itemId = await api.addItem(sellerId, inCollection(values));
  const buyer = await api.addPerson({}, { displayName: 'Robin Vale' });
  return { owner, sellerId, itemId, buyer };
}
/** The same in a shop, with somebody who works there. */
async function addShop(values?: ItemValues) {
  const shown = { displayName: 'Fox Cards', collectionShownAt: new Date() };
  const owner = await api.addPerson({}, { verificationLevel: 2, ...shown });
  const sellerId = await api.addSeller(owner, { plan: 'team' });
  const staff = await api.addPerson();
  await api.addStaff(sellerId, staff);
  const itemId = await api.addItem(sellerId, inCollection(values));
  const buyer = await api.addPerson({}, { displayName: 'Robin Vale' });
  return { owner, staff, sellerId, itemId, buyer };
}
type Scene = Awaited<ReturnType<typeof addScene>>;
/** The owner has said yes. */
async function addHeld(scene?: Scene) {
  const all = scene ?? (await addScene());
  const { id: offerId } = view(await offerFor(all.buyer, all.itemId), 201);
  const { hold } = view(await answer(all.owner, offerId, 'accept'));
  if (hold === null) throw new Error('No hold');
  return { ...all, offerId, holdId: hold.id };
}
const addHeldInShop = async () => {
  const shop = await addShop();
  return { ...shop, ...(await addHeld(shop)) };
};
/** The seven days are over. */
const runOut = (holdId: string) =>
  api.db
    .update(reservations)
    .set({ expiresAt: new Date(Date.now() - MINUTE) })
    .where(eq(reservations.id, holdId));
/** Whether the page has the button. undefined = the card is not on it. */
async function takesOffers(owner: Person, itemId: string): Promise<boolean | undefined> {
  const { cards } = good<{ cards: { id: string; takesOffers: boolean }[] }>(
    await get(undefined, `/collections/${owner.handle}`),
  );
  return cards.find(({ id }) => id === itemId)?.takesOffers;
}
const newsOf = async (who: Person) =>
  good<{
    notifications: { kind: string; as: string; opens: { what: string; id: string | null } }[];
  }>(await get(who, '/notifications')).notifications.map(({ kind, as, opens }) => [
    kind,
    as,
    opens.what,
    opens.id,
  ]);

describe('an offer for a card that is only shown', () => {
  it('reaches its owner, who has no shop and two days to answer', async () => {
    const { owner, sellerId, itemId, buyer } = await addScene();
    const made = view(await offerFor(buyer, itemId), 201);
    expect(made).toMatchObject({
      you: 'buyer',
      other: { handle: owner.handle, displayName: 'Casey Fox' },
      itemId: null, // there is no page of a listing for it
      inCollection: true,
      channel: 'booth',
      amountCents: 12_000,
      shippingPaidBy: null,
      shippingCents: 0,
      status: 'open',
      isYourTurn: false,
      hold: null,
      sale: null,
      askingPriceCents: null,
      youGetCents: null,
    });
    const [row] = await api.db.select().from(offers).where(eq(offers.id, made.id));
    if (row === undefined) throw new Error('No offer');
    expect(inMinutes(row.createdAt, row.expiresAt)).toBe(windows.collectionOfferMinutes);
    expect(windows.collectionOfferMinutes).toBe(2 * 24 * 60);
    expect(await itemOf(itemId)).toMatchObject({ saleState: 'available', version: 1 });

    expect(await newsOf(owner)).toEqual([['offer_received', 'seller', 'offer', made.id]]);
    expect(good(await get(owner, '/notifications/count'))).toMatchObject({ unread: 1 });
    for (const query of ['', '&as=seller', `&sellerId=${sellerId}`]) {
      expect(good(await get(owner, `/deals?tab=pending${query}`))).toMatchObject({
        waiting: 1,
        deals: [{ id: made.id, you: 'seller', isYourTurn: true, itemId, inCollection: true }],
      });
    }
    expect(outcome(await get(buyer, `/deals?tab=pending&sellerId=${sellerId}`))).toBe(
      '404 not_found',
    );
    expect(await readOffer(owner, made.id)).toMatchObject({
      other: { handle: buyer.handle },
      itemId,
      youGetCents: null,
      askingPriceCents: null,
    });
    const stranger = await api.addPerson();
    expect(outcome(await get(stranger, `/offers/${made.id}`))).toBe('404 not_found');
    expect(outcome(await answer(stranger, made.id, 'accept'))).toBe('404 not_found');
  });

  it('is there once when a phone sends it twice', async () => {
    const { itemId, buyer } = await addScene();
    const body = { clientId: randomUUID() };
    const first = view(await offerFor(buyer, itemId, body), 201);
    expect(view(await offerFor(buyer, itemId, body)).id).toBe(first.id);
    expect(outcome(await offerFor(buyer, itemId))).toBe('409 offer_open');
  });

  it('is answered with another price as often as they like, each time with two days', async () => {
    const { owner, itemId, buyer } = await addScene();
    const { id } = view(await offerFor(buyer, itemId), 201);
    const asked = view(await answer(owner, id, 'counter', { amountCents: 20_000 }), 201);
    expect(asked).toMatchObject({ madeBy: 'seller', inCollection: true, isYourTurn: false });
    const again = view(await answer(buyer, asked.id, 'counter', { amountCents: 15_000 }), 201);
    expect(again).toMatchObject({ madeBy: 'buyer', inCollection: true, itemId: null });
    const [row] = await api.db.select().from(offers).where(eq(offers.id, again.id));
    expect(inMinutes(row?.createdAt ?? new Date(), row?.expiresAt)).toBe(2 * 24 * 60);
    expect(outcome(await answer(buyer, again.id, 'accept'))).toBe('409 not_your_turn');
    expect(view(await answer(owner, again.id, 'accept')).hold?.isActive).toBe(true);
    expect((await newsOf(buyer)).map(([kind]) => kind)).toEqual([
      'offer_accepted',
      'offer_countered',
    ]);
  });

  it('can be declined and taken back, and then another one is possible', async () => {
    const { owner, itemId, buyer } = await addScene();
    const first = view(await offerFor(buyer, itemId), 201);
    expect(view(await answer(owner, first.id, 'decline')).status).toBe('declined');
    const second = view(await offerFor(buyer, itemId), 201);
    expect(view(await answer(buyer, second.id, 'withdraw')).status).toBe('withdrawn');
    expect(outcome(await offerFor(buyer, itemId))).toBe(201);
    expect(good(await get(owner, '/deals?tab=closed'))).toMatchObject({
      deals: [{ id: second.id }, { id: first.id }],
    });
  });

  it('is only for whoever may make offers elsewhere, and never for the own cards', async () => {
    const { owner, staff, itemId } = await addShop();
    const newcomer = await api.addPerson({ phoneConfirmed: false }, { verificationLevel: 0 });
    expect(outcome(await offerFor(undefined, itemId))).toBe('401 sign_in_required');
    expect(outcome(await offerFor(newcomer, itemId))).toBe('403 verification_required');
    expect(outcome(await offerFor(owner, itemId))).toBe('409 own_item');
    expect(outcome(await offerFor(staff, itemId))).toBe('409 own_item');
    const alone = await addScene();
    expect(outcome(await offerFor(alone.owner, alone.itemId))).toBe('409 own_item');
  });

  it('is impossible between two people when one has blocked the other, which ends an open one', async () => {
    const { owner, itemId, buyer } = await addScene();
    const { id, threadId } = view(await offerFor(buyer, itemId), 201);
    expect((await post(owner, '/blocks', { threadId })).statusCode).toBe(201);
    expect(await statusOf(id)).toEqual(['declined', null]);
    expect(outcome(await offerFor(buyer, itemId))).toBe('409 contact_closed');
    const [block] = await api.db.select().from(blocks).where(eq(blocks.blockerId, owner.id));
    expect(block?.blockedId).toBe(buyer.id);
  });

  it('counts for the limit of open offers', async () => {
    const { itemId, sellerId, buyer } = await addScene();
    for (let count = 0; count < openOffersPerBuyer; count += 1) {
      await api.addOffer(await api.addItem(sellerId), { buyerId: buyer.id });
    }
    expect(outcome(await offerFor(buyer, itemId))).toBe('409 too_many_offers');
  });

  it('names no table, no shipping and no payment card', async () => {
    const { itemId, buyer } = await addScene();
    const wrong = [
      { channel: 'online' },
      { shippingPaidBy: 'buyer', shippingCents: 500 },
      { paymentMethodId: await giveCard(api, buyer) },
      { amountCents: 0 },
    ];
    for (const body of wrong) {
      expect(outcome(await offerFor(buyer, itemId, body))).toBe('400 invalid_request');
    }
  });
});

describe('whether a card takes offers', () => {
  const cases: [string, ItemValues, string | number, boolean | undefined][] = [
    ['only shown', {}, 201, true],
    ['only shown, by a shop that has a price for it', { priceCents: 5_000 }, 201, true],
    ['for sale: that is another page', { visibility: 'live' }, '409 for_sale', false],
    ['at the next show', { visibility: 'next_show' }, '409 for_sale', false],
    ['coming soon', { visibility: 'teaser' }, '409 no_offers', false],
    ['switched off', { collectionOffersOffAt: new Date() }, '409 no_offers', false],
    ['not in the collection', { inCollectionSince: null }, '404 not_found', undefined],
    ['taken down by us', { removedAt: new Date() }, '404 not_found', undefined],
    ['sold', { saleState: 'completed' }, '404 not_found', undefined],
  ];
  it.each(cases)('%s', async (_name, values, expected, isThere) => {
    const { owner, itemId, buyer } = await addShop(values);
    expect(await takesOffers(owner, itemId)).toBe(isThere);
    expect(outcome(await offerFor(buyer, itemId))).toBe(expected);
  });

  it('is the same 404 for a hidden card as for one that does not exist', async () => {
    const { owner, itemId, buyer } = await addScene();
    await setUser(owner, { collectionShownAt: null });
    const plain = ({ body }: Response) => body.replace(/"requestId":"[^"]+"/, '');
    const [hidden, unknown] = [await offerFor(buyer, itemId), await offerFor(buyer, randomUUID())];
    expect([hidden.statusCode, plain(hidden)]).toEqual([404, plain(unknown)]);
    await setUser(owner, { collectionShownAt: new Date(), status: 'suspended' });
    expect(plain(await offerFor(buyer, itemId))).toBe(plain(unknown));
  });

  it('needs the word that the person knows it: without it the card is not for sale', async () => {
    const { itemId, buyer } = await addScene();
    const plain = await post(buyer, `/items/${itemId}/offers`, {
      channel: 'booth',
      amountCents: 500,
    });
    expect(outcome(plain)).toBe('404 not_found');
  });

  it('never tells the price that a shop has for a card that is not for sale', async () => {
    const { owner, itemId, buyer } = await addShop({ priceCents: 5_000 });
    const made = view(await offerFor(buyer, itemId, { amountCents: 9_000 }), 201);
    const asked = view(await answer(owner, made.id, 'counter', { amountCents: 8_000 }), 201);
    expect(asked.askingPriceCents).toBeNull();
    const higher = await answer(buyer, asked.id, 'counter', { amountCents: 7_000 });
    expect(view(higher, 201)).toMatchObject({ askingPriceCents: null, inCollection: true });
    expect(findSecrets(higher.body, ['5000'])).toEqual([]);
  });
});

describe('when the two agree', () => {
  it('the card is held for this buyer for seven days, and nobody else can make an offer', async () => {
    const scene = await addScene();
    const { owner, itemId, buyer } = scene;
    const other = await api.addPerson();
    const lost = view(await offerFor(other, itemId), 201);
    const { offerId, holdId } = await addHeld(scene);
    const [hold] = await api.db.select().from(reservations).where(eq(reservations.id, holdId));
    expect(hold?.buyerId).toBe(buyer.id);
    expect(inMinutes(hold?.createdAt ?? new Date(), hold?.expiresAt)).toBe(
      windows.collectionHoldMinutes,
    );
    expect(windows.collectionHoldMinutes).toBe(7 * 24 * 60);
    expect(await itemOf(itemId)).toMatchObject({ saleState: 'reserved', version: 1 });
    expect(await statusOf(lost.id)).toEqual(['expired', 'other_accepted']);

    expect(outcome(await offerFor(other, itemId))).toBe('409 no_offers');
    // As if it were switched off, so that nobody learns that somebody has it.
    expect(await takesOffers(owner, itemId)).toBe(false);
    for (const who of [owner, buyer]) {
      expect(await readOffer(who, offerId)).toMatchObject({
        status: 'accepted',
        hold: { id: holdId, isActive: true },
        sale: null,
      });
      expect(good(await get(who, '/deals?tab=pending'))).toMatchObject({
        deals: [{ id: offerId }],
      });
    }
    expect(await newsOf(buyer)).toEqual([['offer_accepted', 'buyer', 'offer', offerId]]);
  });

  it('they write to each other, and nobody else reads it', async () => {
    const { owner, sellerId, itemId, buyer, offerId } = await addHeld();
    const { threadId } = await readOffer(buyer, offerId);
    const messages = `/threads/${threadId}/messages`;
    expect(outcome(await post(buyer, messages, { body: 'How do you want to be paid?' }))).toBe(201);
    expect(outcome(await post(owner, messages, { body: 'Cash is fine' }))).toBe(201);
    const talk = good<{ messages: { body: string }[] }>(await get(owner, messages));
    expect(talk.messages.map(({ body }) => body)).toEqual([
      'How do you want to be paid?',
      'Cash is fine',
    ]);
    for (const query of ['', `&sellerId=${sellerId}`, `&itemId=${itemId}`]) {
      expect(good(await get(owner, `/threads?side=selling${query}`))).toMatchObject({
        threads: [{ id: threadId, you: 'seller', itemId, other: { handle: buyer.handle } }],
      });
    }
    expect(good(await get(buyer, '/threads?side=buying'))).toMatchObject({
      threads: [{ id: threadId, you: 'buyer', itemId: null, canWrite: true }],
    });
    expect(await newsOf(owner)).toContainEqual(['message_received', 'seller', 'thread', threadId]);
    const stranger = await api.addPerson();
    expect(outcome(await get(stranger, messages))).toBe('404 not_found');
    expect(outcome(await get(stranger, `/threads?side=selling&sellerId=${sellerId}`))).toBe(
      '404 not_found',
    );
    // What the other side has written can be reported.
    const [first] = good<{ messages: { id: string }[] }>(await get(owner, messages)).messages;
    const report = await post(owner, '/reports', { messageId: first?.id, reason: 'scam' });
    expect(outcome(report)).toBe(201);
  });

  it('somebody who works for a shop still finds the conversations of that shop', async () => {
    const { staff, sellerId } = await addShop();
    const own = await addScene();
    const theirs = await api.addSeller(staff, { isShop: false });
    await api.addItem(theirs, inCollection());
    expect(outcome(await get(staff, '/threads?side=selling'))).toBe(200);
    expect(outcome(await get(staff, `/threads?side=selling&sellerId=${sellerId}`))).toBe(200);
    expect(outcome(await get(staff, `/threads?side=selling&sellerId=${theirs}`))).toBe(200);
    expect(outcome(await get(staff, `/threads?side=selling&sellerId=${own.sellerId}`))).toBe(
      '404 not_found',
    );
  });

  it.each(['owner', 'buyer'] as const)('the %s can end it, and it is free again', async (side) => {
    const held = await addHeld();
    const { itemId, owner, offerId, holdId } = held;
    const ended = view(await post(held[side], `/reservations/${holdId}/cancel`));
    const by = side === 'owner' ? 'seller' : 'buyer';
    expect(ended.hold).toMatchObject({ isActive: false, endedBecause: `cancelled_by_${by}` });
    expect(await itemOf(itemId)).toMatchObject({ saleState: 'available' });
    expect(await takesOffers(owner, itemId)).toBe(true);
    expect(outcome(await offerFor(await api.addPerson(), itemId))).toBe(201);
    expect(outcome(await done(owner, holdId))).toBe('409 hold_over');
    expect(await statusOf(offerId)).toEqual(['accepted', null]);
  });

  it('the card is free again when the time is over', async () => {
    const { owner, itemId, holdId, offerId } = await addHeld();
    await runOut(holdId);
    expect(await takesOffers(owner, itemId)).toBe(true);
    expect((await readOffer(owner, offerId)).hold).toMatchObject({ endedBecause: 'expired' });
    expect(outcome(await offerFor(await api.addPerson(), itemId))).toBe(201);
    expect(await itemOf(itemId)).toMatchObject({ saleState: 'available' });
  });

  it('its owner can still say that it is done when the two needed longer', async () => {
    const { owner, itemId, buyer, offerId, holdId } = await addHeld();
    expect(await readOffer(owner, offerId)).toMatchObject({ canBeDone: true });
    expect(await readOffer(buyer, offerId)).toMatchObject({ canBeDone: false });
    await runOut(holdId);
    // Others have made an offer meanwhile, and the buyer another one, because the page has the button again.
    const other = await api.addPerson();
    const lost = view(await offerFor(other, itemId), 201);
    const again = view(await offerFor(buyer, itemId), 201);
    expect(await readOffer(owner, offerId)).toMatchObject({ canBeDone: true });
    expect(await readOffer(owner, lost.id)).toMatchObject({ canBeDone: false });

    expect(outcome(await done(buyer, holdId))).toBe('409 not_your_turn');
    const over = view(await done(owner, holdId));
    expect(over).toMatchObject({
      canBeDone: false,
      hold: { isActive: false, endedBecause: 'sold' },
    });
    expect(view(await done(owner, holdId)).hold).toEqual(over.hold); // a phone that sends it again
    expect(await itemOf(itemId)).toMatchObject({ saleState: 'completed', version: 2 });
    for (const { id } of [lost, again]) {
      expect(await statusOf(id)).toEqual(['expired', 'other_accepted']);
    }
    expect(await newsOf(other)).toEqual([['offer_ended', 'buyer', 'offer', lost.id]]);
    const [first] = await newsOf(buyer);
    expect(first).toEqual(['hold_ended', 'buyer', 'offer', offerId]);
    expect(await takesOffers(owner, itemId)).toBeUndefined();
    expect(await api.db.$count(sales, eq(sales.itemId, itemId))).toBe(0);
  });

  const inTheWay: [
    string,
    (scene: Awaited<ReturnType<typeof addHeldInShop>>) => Promise<unknown>,
  ][] = [
    [
      'somebody else has it on hold by now',
      async ({ owner, itemId }) => {
        const { id } = view(await offerFor(await api.addPerson(), itemId), 201);
        return good(await answer(owner, id, 'accept'));
      },
    ],
    [
      'it is for sale by now',
      async ({ owner, itemId }) =>
        good(await patch(owner, `/items/${itemId}`, { version: 1, visibility: 'live' })),
    ],
    [
      'it is sold by now',
      async ({ owner, itemId }) =>
        good(
          await post(owner, `/items/${itemId}/mark-sold`, {
            clientId: randomUUID(),
            priceCents: 9_000,
            showId: null,
          }),
          201,
        ),
    ],
  ];
  it.each(inTheWay)('but not when %s', async (_name, change) => {
    const scene = await addHeldInShop();
    await runOut(scene.holdId);
    await change(scene);
    const { saleState } = await itemOf(scene.itemId);
    expect(await readOffer(scene.owner, scene.offerId)).toMatchObject({ canBeDone: false });
    expect(outcome(await done(scene.owner, scene.holdId))).toBe('409 hold_over');
    expect((await itemOf(scene.itemId)).saleState).toBe(saleState);
  });

  it('both read whether they can still write to each other', async () => {
    const { owner, buyer, offerId } = await addHeld();
    const { threadId } = await readOffer(buyer, offerId);
    for (const who of [owner, buyer]) {
      expect(await readOffer(who, offerId)).toMatchObject({ canWrite: true });
    }
    expect((await post(buyer, '/blocks', { threadId })).statusCode).toBe(201);
    // The same for both, so nobody learns who has blocked whom. The hold goes on.
    for (const who of [owner, buyer]) {
      expect(await readOffer(who, offerId)).toMatchObject({
        canWrite: false,
        hold: { isActive: true },
      });
    }
  });

  it('the page of the card then says with which offer it went, and only when there was no sale', async () => {
    const wentWith = async ({ owner, itemId }: { owner: Person; itemId: string }) =>
      good<{ handedOverOfferId: string | null }>(await get(owner, `/items/${itemId}`))
        .handedOverOfferId;
    const handed = await addHeldInShop();
    expect(await wentWith(handed)).toBeNull();
    view(await done(handed.owner, handed.holdId));
    expect(await wentWith(handed)).toBe(handed.offerId);
    expect(good(await get(handed.staff, `/items/${handed.itemId}`))).toMatchObject({
      saleState: 'completed',
      handedOverOfferId: handed.offerId,
    });

    const sold = await addHeldInShop();
    const sale = { clientId: randomUUID(), priceCents: 12_000, showId: null };
    good(
      await post(sold.owner, `/items/${sold.itemId}/mark-sold`, { ...sale, offerId: sold.offerId }),
      201,
    );
    expect(await wentWith(sold)).toBeNull();
  });

  it('people can report the card while it is shown, and the other person at any time', async () => {
    const { owner, itemId, buyer, holdId } = await addHeld();
    const report = async (about: Body) =>
      outcome(await post(buyer, '/reports', { ...about, reason: 'fake' }));
    expect(await report({ itemId })).toBe(201);
    view(await done(owner, holdId));
    expect(await report({ itemId })).toBe('404 not_found');
    expect(await report({ handle: owner.handle })).toBe(201);
  });

  it('its owner says when it is done, and the card leaves the collection', async () => {
    const { owner, itemId, buyer, offerId, holdId } = await addHeld();
    const stranger = await api.addPerson();
    expect(outcome(await done(stranger, holdId))).toBe('404 not_found');
    expect(outcome(await done(owner, randomUUID()))).toBe('404 not_found');
    expect(outcome(await done(buyer, holdId))).toBe('409 not_your_turn');
    const over = view(await done(owner, holdId));
    expect(over).toMatchObject({
      id: offerId,
      status: 'accepted',
      sale: null,
      hold: { isActive: false, endedBecause: 'sold' },
    });
    expect(view(await done(owner, holdId)).hold).toEqual(over.hold); // a phone that sends it again
    expect(await itemOf(itemId)).toMatchObject({ saleState: 'completed', version: 2 });
    expect(await takesOffers(owner, itemId)).toBeUndefined();
    expect(good(await get(owner, '/me/collection'))).toMatchObject({ count: 0, cards: [] });
    expect(await newsOf(buyer)).toContainEqual(['hold_ended', 'buyer', 'offer', offerId]);
    // The buyer still finds what they have agreed on, with its picture.
    expect(good(await get(buyer, '/deals?tab=closed'))).toMatchObject({
      deals: [{ id: offerId, hold: { endedBecause: 'sold' } }],
    });
    expect(outcome(await post(owner, `/reservations/${holdId}/cancel`))).toBe('409 hold_over');

    // What the two have agreed on is no proof that anybody has paid: no sale, no price, no number of sales.
    expect(await api.db.$count(sales, eq(sales.itemId, itemId))).toBe(0);
    const recorded = await api.db
      .select({ action: auditLog.action, after: auditLog.after })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, itemId), eq(auditLog.actorId, owner.id)));
    expect(recorded).toContainEqual({
      action: 'item.handed_over',
      after: { saleState: 'completed', reservationId: holdId, offerId, buyerId: buyer.id },
    });
  });

  it('that is not the way for a card that was for sale', async () => {
    const { owner, sellerId } = await addShop();
    const listed = await api.addItem(sellerId, inCollection({ visibility: 'live' }));
    const holdId = await api.holdItem(listed);
    expect(outcome(await done(owner, holdId))).toBe('404 not_found');
    expect(await itemOf(listed)).toMatchObject({ saleState: 'reserved' });
  });

  it('staff of a shop see and answer it as every other offer of the shop', async () => {
    const { owner, staff, itemId, buyer } = await addShop();
    const { id } = view(await offerFor(buyer, itemId), 201);
    expect(await newsOf(staff)).toEqual([['offer_received', 'seller', 'offer', id]]);
    const { hold } = view(await answer(staff, id, 'accept'));
    expect(await readOffer(owner, id)).toMatchObject({ handledBy: { handle: staff.handle } });
    expect(await readOffer(buyer, id)).toMatchObject({ handledBy: null });
    expect(view(await done(staff, hold?.id)).hold?.endedBecause).toBe('sold');
  });
});

describe('an open offer ends', () => {
  let admin: Person;
  beforeAll(async () => {
    admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
  });
  type Shop = Awaited<ReturnType<typeof addShop>>;
  const removal = { reason: 'stolen', note: 'Its owner has written to us' };
  const changes: [string, (scene: Shop) => Promise<Response>, string][] = [
    [
      'when its owner hides the collection',
      ({ owner }) => post(owner, '/me/collection/hide'),
      'unavailable',
    ],
    [
      'when they take no offers any more',
      ({ owner }) => patch(owner, '/me/collection', { takesOffers: false }),
      'unavailable',
    ],
    [
      'when they take none for this card',
      ({ owner, itemId }) => patch(owner, `/me/collection/cards/${itemId}`, { takesOffers: false }),
      'unavailable',
    ],
    [
      'when they take it out of the collection',
      ({ owner, itemId }) => patch(owner, `/items/${itemId}`, { version: 1, inCollection: false }),
      'unavailable',
    ],
    [
      'when they put it up for sale',
      ({ staff, itemId }) => patch(staff, `/items/${itemId}`, { version: 1, visibility: 'live' }),
      'unavailable',
    ],
    [
      'when many are put up for sale at once',
      ({ staff, itemId }) =>
        post(staff, '/items/bulk', { itemIds: [itemId], visibility: 'next_show' }),
      'unavailable',
    ],
    [
      'when we take the card down',
      ({ itemId }) => post(admin, `/admin/items/${itemId}/removal`, removal),
      'unavailable',
    ],
    [
      'when it is another card now',
      ({ owner, itemId }) =>
        patch(owner, `/items/${itemId}`, {
          version: 1,
          card: {
            sport: 'golf',
            brand: 'Upper Deck',
            year: '2001',
            setName: 'Golf',
            player: 'Tiger Woods',
          },
        }),
      'item_changed',
    ],
  ];
  it.each(changes)('%s, and a hold goes on', async (_name, change, because) => {
    const [open, held] = [await addShop({ ships: false }), await addShop({ ships: false })];
    const { id } = view(await offerFor(open.buyer, open.itemId), 201);
    const { offerId, holdId } = await addHeld(held);
    expect((await change(open)).statusCode).toBeLessThan(300);
    expect(await statusOf(id)).toEqual(['expired', because]);
    expect(await newsOf(open.buyer)).toEqual([['offer_ended', 'buyer', 'offer', id]]);

    await change(held); // some of it is refused for a card on hold
    expect((await readOffer(held.buyer, offerId)).hold).toMatchObject({ isActive: true });
    expect(view(await done(held.owner, holdId)).hold?.endedBecause).toBe('sold');
  });

  it('not when something else about the card changes', async () => {
    const { owner, staff, itemId, buyer } = await addShop({ ships: true });
    const { id } = view(await offerFor(buyer, itemId), 201);
    const same: [Person, Body][] = [
      [owner, { costCents: 700 }],
      [staff, { priceCents: 100 }], // less than the offer, which nobody may learn
      [staff, { ships: false }],
      [owner, { inCollection: true }],
      [staff, { visibility: 'private' }],
    ];
    for (const [index, [who, body]] of same.entries()) {
      const changed = await patch(who, `/items/${itemId}`, { version: index + 1, ...body });
      expect([body, changed.statusCode]).toEqual([body, 200]);
      expect([body, ...(await statusOf(id))]).toEqual([body, 'open', null]);
    }
  });

  it('not when something is done to another card', async () => {
    const { owner, sellerId, itemId, buyer } = await addShop();
    const other = await api.addItem(sellerId, inCollection());
    const { id } = view(await offerFor(buyer, itemId), 201);
    good(await patch(owner, `/me/collection/cards/${other}`, { takesOffers: false }));
    good(await patch(owner, `/items/${other}`, { version: 1, inCollection: false }));
    expect(await statusOf(id)).toEqual(['open', null]);
  });

  it('by the clock, and is refused before anybody has written that down', async () => {
    const { owner, itemId, buyer } = await addScene();
    const { id } = view(await offerFor(buyer, itemId), 201);
    await api.db
      .update(offers)
      .set({ expiresAt: new Date(0) })
      .where(eq(offers.id, id));
    expect(await readOffer(owner, id)).toMatchObject({ status: 'expired', expiredBecause: 'time' });
    expect(outcome(await answer(owner, id, 'accept'))).toBe('409 offer_closed');
  });

  it('for a second card with the number of one that we take down, and for no other card', async () => {
    const slab = { grader: 'PSA', certNumber: '84512401', grade: '9' } as const;
    const { sellerId, itemId, buyer } = await addShop(slab);
    const twin = await api.addItem(sellerId, { ...slab, visibility: 'live' });
    const free = await api.addItem(sellerId, inCollection());
    const other = await addShop(slab); // the same number at somebody else
    const lost = view(await offerFor(buyer, itemId), 201);
    const kept = [
      view(await offerFor(buyer, free), 201),
      view(await offerFor(buyer, other.itemId), 201),
    ];
    good(await post(admin, `/admin/items/${twin}/removal`, removal), 201);
    expect(await statusOf(lost.id)).toEqual(['expired', 'unavailable']);
    for (const { id } of kept) expect(await statusOf(id)).toEqual(['open', null]);
  });

  it('or can only be declined, when the one that is down gets its number later', async () => {
    const slab = { grader: 'PSA', certNumber: '84512402', grade: '9' } as const;
    const { owner, sellerId, itemId, buyer } = await addShop(slab);
    const down = await api.addItem(sellerId, { ...slab, certNumber: '1', visibility: 'live' });
    good(await post(admin, `/admin/items/${down}/removal`, removal), 201);
    const { id } = view(await offerFor(buyer, itemId), 201);
    good(await patch(owner, `/items/${down}`, { version: 2, slab }));
    expect(outcome(await answer(owner, id, 'accept'))).toBe('409 offer_closed');
    expect(outcome(await answer(owner, id, 'counter', { amountCents: 500 }))).toBe(
      '409 offer_closed',
    );
    expect(view(await answer(owner, id, 'decline')).status).toBe('declined');
  });

  it('nobody can accept one of somebody who is locked out', async () => {
    const { owner, itemId, buyer } = await addScene();
    const { id } = view(await offerFor(buyer, itemId), 201);
    await setUser(buyer, { status: 'suspended' });
    expect(outcome(await answer(owner, id, 'accept'))).toBe('409 contact_closed');
  });
});

describe('the switches', () => {
  it('are on from the start, and only the owner has them', async () => {
    const { owner, staff, sellerId, itemId } = await addShop();
    const collection = async (who: Person) =>
      good<{ collection: { takesOffers: boolean } | null }>(await get(who, '/me')).collection;
    const isOn = async () => [
      (await collection(owner))?.takesOffers,
      good<{ takesOffers: boolean }>(await get(owner, '/me/collection')).takesOffers,
      good<Item>(await get(owner, `/items/${itemId}`)).takesCollectionOffers,
      await takesOffers(owner, itemId),
    ];
    expect(await isOn()).toEqual([true, true, true, true]);

    const off = { takesOffers: false };
    const card = `/me/collection/cards/${itemId}`;
    expect(outcome(await patch(staff, card, off))).toBe('404 not_found');
    expect(outcome(await patch(await api.addPerson(), card, off))).toBe('404 not_found');
    good(await patch(staff, '/me/collection', off)); // their own, which has not begun
    expect(await isOn()).toEqual([true, true, true, true]);

    const answered = good<Item>(await patch(owner, card, off));
    expect(answered).toMatchObject({ id: itemId, takesCollectionOffers: false, version: 1 });
    expect(answered).not.toHaveProperty('collectionOffersOffAt');
    expect(await isOn()).toEqual([true, true, false, false]);
    good(await patch(owner, card, { takesOffers: true }));
    expect(good(await patch(owner, '/me/collection', off))).toEqual({
      sellerId,
      isShown: true,
      count: 1,
      takesOffers: false,
    });
    expect(await isOn()).toEqual([false, false, true, false]);
    good(await patch(owner, '/me/collection', { takesOffers: true }));
    expect(await isOn()).toEqual([true, true, true, true]);
  });

  it('change nothing when they are sent again, and write down each change', async () => {
    const { owner, itemId } = await addScene();
    for (const takes of [true, false, false, true]) {
      good(await patch(owner, '/me/collection', { takesOffers: takes }));
      good(await patch(owner, `/me/collection/cards/${itemId}`, { takesOffers: takes }));
    }
    const recorded = await api.db
      .select({ action: auditLog.action, entity: auditLog.entity })
      .from(auditLog)
      .where(inArray(auditLog.entityId, [owner.id, itemId]))
      .orderBy(auditLog.createdAt);
    expect(recorded).toEqual([
      { action: 'collection.offers_off', entity: 'user' },
      { action: 'item.collection_offers_off', entity: 'item' },
      { action: 'collection.offers_on', entity: 'user' },
      { action: 'item.collection_offers_on', entity: 'item' },
    ]);
  });

  it('can be used before the first card, and while nobody sees the collection', async () => {
    const person = await api.addPerson();
    expect(good(await patch(person, '/me/collection', { takesOffers: false }))).toBeNull();
    const card = { sport: 'golf', brand: 'Topps', year: '2020', setName: 'Golf', player: 'A' };
    good(await post(person, '/me/collection', { card }), 201);
    good(await post(person, '/me/collection/show'));
    const { cards } = good<{ cards: { takesOffers: boolean }[] }>(
      await get(undefined, `/collections/${person.handle}`),
    );
    expect(cards.map((one) => one.takesOffers)).toEqual([false]);
  });

  it('are not for a card that is not in the own collection', async () => {
    const { owner, sellerId } = await addShop();
    const outside = await api.addItem(sellerId);
    const theirs = await addScene();
    for (const itemId of [outside, theirs.itemId, randomUUID()]) {
      const refused = await patch(owner, `/me/collection/cards/${itemId}`, { takesOffers: false });
      expect(outcome(refused)).toBe('404 not_found');
    }
  });
});

describe('a card with an offer, whose owner has no shop', () => {
  it('cannot be deleted, but it can be taken out', async () => {
    const { owner, itemId, buyer } = await addScene();
    const out = { version: 1, inCollection: false };
    expect(outcome(await patch(owner, `/items/${itemId}`, out))).toBe('409 not_a_shop');
    const { id } = view(await offerFor(buyer, itemId), 201);
    expect(outcome(await api.call(owner, 'DELETE', `/v1/items/${itemId}`))).toBe('409 has_offers');
    good(await patch(owner, `/items/${itemId}`, out));
    expect(await statusOf(id)).toEqual(['expired', 'unavailable']);
    expect(good(await get(owner, '/me/collection'))).toMatchObject({ count: 0 });
    expect(await itemOf(itemId)).toMatchObject({ visibility: 'private', inCollectionSince: null });
    // Both still find what was said.
    expect(await readOffer(buyer, id)).toMatchObject({ itemId: null, photo: null });
    expect(await readOffer(owner, id)).toMatchObject({ itemId });
  });

  it('can be added again after it was taken out, without a warning about a card that they cannot find', async () => {
    const { owner, buyer } = await addScene();
    const card = { sport: 'golf', brand: 'Topps', year: '2020', setName: 'Golf', player: 'Al Cut' };
    const slab = { grader: 'PSA', certNumber: '84512409', grade: '9' };
    type Added = Item & { flags: string[] };
    const add = async () => good<Added>(await post(owner, '/me/collection', { card, slab }), 201);
    const first = await add();
    const { id } = view(await offerFor(buyer, first.id), 201);
    view(await answer(owner, id, 'decline'));
    good(await patch(owner, `/items/${first.id}`, { version: 1, inCollection: false }));
    const second = await add();
    expect(second.flags).toEqual([]);
    // One that is there too is still worth a look.
    const third = await add();
    expect(third.flags).toEqual(['duplicate_cert']);
    expect((await api.call(owner, 'DELETE', `/v1/items/${third.id}`)).statusCode).toBe(204);
    // And so is the first one, once they have a shop: then it is in their inventory.
    expect((await post(owner, '/seller')).statusCode).toBe(201);
    expect(good<Added>(await get(owner, `/items/${second.id}`)).flags).toEqual(['duplicate_cert']);
  });

  it('keeps its offers and its hold when they open a shop', async () => {
    const { owner, buyer, sellerId, holdId } = await addHeld();
    const second = await api.addItem(sellerId, inCollection());
    const { id } = view(await offerFor(buyer, second), 201);
    expect((await post(owner, '/seller')).statusCode).toBe(201);
    expect(good(await get(owner, `/deals?tab=pending&sellerId=${sellerId}`))).toMatchObject({
      deals: [{ id }, { hold: { id: holdId, isActive: true } }],
    });
    expect(view(await done(owner, holdId)).hold?.endedBecause).toBe('sold');
    expect(view(await answer(owner, id, 'accept')).hold?.isActive).toBe(true);
  });
});

describe('nobody decides about a card that they have agreed on themselves', () => {
  const removal = { reason: 'stolen', note: 'Its owner has written to us' };
  const makeAdmin = (who: Person) =>
    api.asOwner.update(users).set({ isAdmin: true }).where(eq(users.id, who.id));
  const outcomesFor = async (admin: Person, reportId: string, itemId: string) => [
    outcome(await get(admin, `/admin/reports/${reportId}`)),
    outcome(
      await post(admin, `/admin/reports/${reportId}/decision`, {
        reportIds: [reportId],
        decision: 'none',
      }),
    ),
    outcome(await post(admin, `/admin/items/${itemId}/removal`, removal)),
  ];
  /** Reported by somebody else before the two agreed. */
  async function addReported() {
    const scene = await addShop();
    const reporter = await api.addPerson();
    const { itemId } = scene;
    const { id: reportId } = good<{ id: string }>(
      await post(reporter, '/reports', { itemId, reason: 'fake' }),
      201,
    );
    return { ...scene, reportId };
  }
  const OWN = ['409 own_case', '409 own_case', '409 own_case'];

  it.each(['held', 'done', 'over'] as const)('as its buyer, while it is %s', async (state) => {
    const scene = await addReported();
    const { owner, buyer, itemId, reportId } = scene;
    await makeAdmin(buyer);
    const { holdId } = await addHeld(scene);
    if (state === 'done') view(await done(owner, holdId));
    if (state === 'over') await runOut(holdId);
    const { cases } = good<{ cases: { reportId: string; isYours: boolean }[] }>(
      await get(buyer, '/admin/reports?limit=100'),
    );
    expect(cases.find((one) => one.reportId === reportId)?.isYours).toBe(true);
    expect(await outcomesFor(buyer, reportId, itemId)).toEqual(OWN);
  });

  it('as whoever of the shop has said yes, also when they have left it', async () => {
    const scene = await addReported();
    const { staff, buyer, sellerId, itemId, reportId } = scene;
    const { id } = view(await offerFor(buyer, itemId), 201);
    view(await answer(staff, id, 'accept'));
    const isStaff = and(eq(sellerMembers.sellerId, sellerId), eq(sellerMembers.userId, staff.id));
    await api.asOwner.delete(sellerMembers).where(isStaff);
    await makeAdmin(staff);
    expect(await outcomesFor(staff, reportId, itemId)).toEqual(OWN);
  });

  it('and whoever has nothing to do with it can', async () => {
    const scene = await addReported();
    await addHeld(scene);
    const { itemId, reportId } = scene;
    const admin = await api.addPerson({}, { isAdmin: true });
    // Somebody whose offer came to nothing has no deal about it.
    const other = await addScene();
    view(await offerFor(admin, other.itemId), 201);
    expect(await outcomesFor(admin, reportId, itemId)).toEqual([200, 200, 201]);
  });
});

it('takes no money and no fee, also while people can pay online', async () => {
  expect(api.payments.isOn).toBe(true);
  const { owner, itemId, buyer } = await addShop({ ships: true });
  await giveCard(api, buyer);
  // Nothing asks the provider for it, not even whether somebody has a card.
  const { provider } = api.payments;
  const asked = Object.entries(provider).flatMap(([name, method]) =>
    typeof method === 'function' ? [vi.spyOn(provider, name as 'listCards')] : [],
  );
  expect(asked.length).toBeGreaterThan(5);
  const made = view(await offerFor(buyer, itemId), 201);
  const { hold } = view(await answer(owner, made.id, 'accept'));
  view(await done(owner, hold?.id));
  for (const one of asked) expect(one).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  const [row] = await api.db.select().from(offers).where(eq(offers.id, made.id));
  expect(row).toMatchObject({ paymentMethodRef: null, shippingPaidBy: null, shippingCents: 0 });
  expect(await api.db.$count(sales, eq(sales.itemId, itemId))).toBe(0);
  expect(await api.db.$count(moneyMoves)).toBe(0);
});

it('tells nobody that there was an offer, how high, how many or from whom', async () => {
  const { owner, sellerId, itemId, buyer } = await addShop({ priceCents: 7_654_321 });
  const amountCents = 4_321_987;
  const held = await api.addItem(sellerId, inCollection());
  view(await offerFor(buyer, itemId, { amountCents }), 201);
  await addHeld({ owner, sellerId, itemId: held, buyer });
  const over = await addHeld({
    owner,
    sellerId,
    itemId: await api.addItem(sellerId, inCollection()),
    buyer,
  });
  view(await done(owner, over.holdId));
  const [row] = await api.db.select().from(items).where(eq(items.id, itemId));
  const listed = await api.addItem(sellerId, { cardId: row?.cardId ?? null, visibility: 'live' });
  const secrets = [
    '4321987',
    '12000',
    '7654321',
    buyer.id,
    buyer.handle,
    'Robin Vale',
    'reserved',
    'offers"',
    'count"',
    'collectionOffersOffAt',
  ];
  const stranger = await api.addPerson();
  for (const path of [`/collections/${owner.handle}`, `/collections/${owner.handle}?limit=1`]) {
    for (const who of [undefined, stranger]) {
      const { body } = await get(who, path);
      expect([path, findSecrets(body, secrets)]).toEqual([path, []]);
    }
  }
  for (const path of [
    `/listings/${listed}`,
    `/listings?seller=${owner.handle}`,
    `/cards/${row?.cardId}/market`,
    `/cards/${row?.cardId}/comps`,
    '/feed',
    `/sellers/${owner.handle}/ratings`,
  ]) {
    const response = await get(undefined, path);
    expect([path, response.statusCode]).toEqual([path, 200]);
    const only = secrets.filter((one) => !one.includes('"'));
    expect([path, findSecrets(response.body, only)]).toEqual([path, []]);
  }
  expect(await api.db.$count(threads, eq(threads.sellerId, sellerId))).toBe(3);
});
