import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  auditLog,
  blocks,
  booths,
  cards,
  items,
  offers,
  reservations,
  sellerMembers,
  shows,
  threads,
  users,
} from '@app/db';
import type { OfferEvent } from '@app/domain';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import type { OfferView } from '../src/deal-views.ts';
import { giveCard } from './purchase-scene.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const MINUTE = 60_000;
const minutes = (count: number) => new Date(Date.now() + count * MINUTE);
const { windows, openOffersPerBuyer } = businessConfig;

type Body = Record<string, unknown>;
type ItemValues = Partial<typeof items.$inferInsert>;

/** The saved card of each person. */
const cardOf = new Map<string, string>();

/** A seller whose show is on, and who has passed the payout check, with an item for $50. */
async function createScene(item?: ItemValues) {
  const [owner, staff, buyer, stranger] = [
    await api.addPerson({}, { verificationLevel: 2 }),
    await api.addPerson(),
    await api.addPerson(),
    await api.addPerson(),
  ];
  const sellerId = await api.addSeller(owner);
  await api.addStaff(sellerId, staff);
  const showId = await api.addShow({ startsAt: minutes(-60), endsAt: minutes(60) });
  await api.addBooth(showId, sellerId);
  const itemId = await addItem(sellerId, item);
  for (const person of [owner, staff, buyer, stranger]) {
    cardOf.set(person.id, await giveCard(api, person));
  }
  return { owner, staff, buyer, stranger, sellerId, showId, itemId };
}
type Scene = Awaited<ReturnType<typeof createScene>>;
const addItem = (sellerId: string, values?: ItemValues) =>
  api.addItem(sellerId, { visibility: 'live', priceCents: 5_000, ships: true, ...values });

const post = (who: Person | undefined, path: string, body?: Body) =>
  api.call(who, 'POST', `/v1${path}`, body);
/** Online it is paid with the saved card, unless the body names another one. */
const offerFor = (who: Person | undefined, itemId: string, body?: Body) => {
  const card = body?.['channel'] === 'online' && { paymentMethodId: cardOf.get(who?.id ?? '') };
  const offer = { channel: 'booth', amountCents: 1_000, ...card, ...body };
  return post(who, `/items/${itemId}/offers`, offer);
};
const answer = (who: Person | undefined, offerId: string, how: string, body?: Body) =>
  post(who, `/offers/${offerId}/${how}`, body);

/** An offer from an answer, which has to be a good one. */
function view(response: Awaited<ReturnType<TestApi['call']>>, status = 200): OfferView {
  expect(`${response.statusCode} ${response.statusCode < 400 ? '' : response.body}`).toBe(
    `${status} `,
  );
  expect(response.headers['cache-control']).toBe('no-store');
  return response.json<OfferView>();
}
function refusal(response: Awaited<ReturnType<TestApi['call']>>): string {
  const { error } = response.json<{ error?: { code: string } }>();
  return `${response.statusCode} ${error?.code}`;
}
const outcome = (response: Awaited<ReturnType<TestApi['call']>>) =>
  response.statusCode < 400 ? response.statusCode : refusal(response);

const readOffer = async (offerId: string) => {
  const [row] = await api.db.select().from(offers).where(eq(offers.id, offerId));
  if (row === undefined) throw new Error('No offer');
  return row;
};
const readItem = async (itemId: string) => {
  const [row] = await api.db.select().from(items).where(eq(items.id, itemId));
  if (row === undefined) throw new Error('No item');
  return row;
};
const recorded = (...entityIds: string[]) =>
  api.db
    .select({ action: auditLog.action, actorId: auditLog.actorId, after: auditLog.after })
    .from(auditLog)
    .where(inArray(auditLog.entityId, entityIds))
    .orderBy(asc(auditLog.createdAt), asc(auditLog.action));

const setUser = (person: Person, values: Partial<typeof users.$inferInsert>) =>
  api.db.update(users).set(values).where(eq(users.id, person.id));
const block = (blocker: Person, blocked: Person) =>
  api.db.insert(blocks).values({ blockerId: blocker.id, blockedId: blocked.id });
const setOffer = (offerId: string, values: Partial<typeof offers.$inferInsert>) =>
  api.db.update(offers).set(values).where(eq(offers.id, offerId));

describe('making an offer', () => {
  it('at a booth lasts for 30 minutes, holds nothing, and opens the conversation', async () => {
    const { buyer, staff, itemId } = await createScene();
    const made = view(await offerFor(buyer, itemId, { amountCents: 4_000 }), 201);
    expect(made).toMatchObject({
      you: 'buyer',
      itemId,
      channel: 'booth',
      amountCents: 4_000,
      shippingPaidBy: null,
      shippingCents: 0,
      madeBy: 'buyer',
      status: 'open',
      isYourTurn: false,
      parentOfferId: null,
      hold: null,
    });
    const { createdAt, expiresAt } = await readOffer(made.id);
    expect(expiresAt.getTime() - createdAt.getTime()).toBe(windows.boothOfferMinutes * MINUTE);
    const [thread] = await api.db.select().from(threads).where(eq(threads.itemId, itemId));
    expect(thread).toMatchObject({ id: made.threadId, buyerId: buyer.id, messageCount: 0 });
    expect(await readItem(itemId)).toMatchObject({ saleState: 'available', version: 1 });
    expect(view(await api.call(staff, 'GET', `/v1/offers/${made.id}`)).isYourTurn).toBe(true);
    expect(await recorded(made.id)).toMatchObject([
      { action: 'offer.created', actorId: buyer.id, after: { itemId, amountCents: 4_000 } },
    ]);
  });

  it('online lasts for 48 hours, and says who pays for shipping', async () => {
    const { buyer, stranger, itemId } = await createScene();
    const made = view(await offerFor(buyer, itemId, { channel: 'online' }), 201);
    expect(made).toMatchObject({ channel: 'online', shippingPaidBy: 'seller', shippingCents: 0 });
    const { createdAt, expiresAt } = await readOffer(made.id);
    expect(expiresAt.getTime() - createdAt.getTime()).toBe(windows.onlineOfferMinutes * MINUTE);
    const terms = { channel: 'online', shippingPaidBy: 'buyer', shippingCents: 450 };
    expect(view(await offerFor(stranger, itemId, terms), 201)).toMatchObject(terms);
  });

  it.each<[string, Body]>([
    ['nothing', { amountCents: 0 }],
    ['less than nothing', { amountCents: -1 }],
    ['half a cent', { amountCents: 10.5 }],
    ['more than any card costs', { amountCents: 1_000_000_001 }],
    ['no channel', { channel: undefined }],
    ['shipping at a booth', { shippingPaidBy: 'seller' }],
    ['the price of shipping at a booth', { shippingCents: 500 }],
    ['shipping by the buyer, without its price', { channel: 'online', shippingPaidBy: 'buyer' }],
    ['free shipping', { channel: 'online', shippingPaidBy: 'buyer', shippingCents: 0 }],
    ['shipping by the seller, with a price', { channel: 'online', shippingCents: 500 }],
    ['the id of a buyer', { buyerId: randomUUID() }],
  ])('is not possible with %s', async (_name, body) => {
    const { buyer, itemId } = await createScene();
    expect(refusal(await offerFor(buyer, itemId, body))).toBe('400 invalid_request');
    expect(await api.db.$count(offers, eq(offers.itemId, itemId))).toBe(0);
  });

  it('twice with the same id of the phone changes nothing, whatever happened since', async () => {
    const { owner, buyer, stranger, itemId } = await createScene();
    const clientId = randomUUID();
    const first = view(await offerFor(buyer, itemId, { clientId }), 201);
    const again = await offerFor(buyer, itemId, { clientId: clientId.toUpperCase() });
    expect(view(again)).toEqual(first);
    view(await answer(owner, first.id, 'decline'));
    await api.db.update(items).set({ visibility: 'private' }).where(eq(items.id, itemId));
    await block(owner, buyer);
    const late = view(await offerFor(buyer, itemId, { clientId, amountCents: 3_000 }));
    expect(late).toMatchObject({ id: first.id, status: 'declined', amountCents: 1_000 });
    expect(await api.db.$count(offers, eq(offers.itemId, itemId))).toBe(1);
    // The id says nothing to someone else.
    await api.db.update(items).set({ visibility: 'live' }).where(eq(items.id, itemId));
    expect(view(await offerFor(stranger, itemId, { clientId }), 201).id).not.toBe(first.id);
  });

  it('is limited to one for each item, whoever made the last turn', async () => {
    const { owner, buyer, itemId } = await createScene();
    const first = view(await offerFor(buyer, itemId), 201);
    expect(refusal(await offerFor(buyer, itemId))).toBe('409 offer_open');
    view(await answer(owner, first.id, 'counter', { amountCents: 2_000 }), 201);
    expect(refusal(await offerFor(buyer, itemId))).toBe('409 offer_open');
  });

  it('is limited to a number of open ones, without those whose time is up', async () => {
    const { buyer, sellerId, itemId } = await createScene();
    for (let count = 1; count < openOffersPerBuyer; count += 1) {
      await api.addOffer(await addItem(sellerId), { buyerId: buyer.id });
    }
    const last = await api.addOffer(await addItem(sellerId), { buyerId: buyer.id });
    expect(refusal(await offerFor(buyer, itemId))).toBe('409 too_many_offers');
    await setOffer(last, { expiresAt: minutes(-1) });
    view(await offerFor(buyer, itemId), 201);
  });

  it('can be for any amount when there is no price, and up to the price when there is one', async () => {
    const { buyer, stranger, itemId, sellerId } = await createScene();
    expect(refusal(await offerFor(buyer, itemId, { amountCents: 5_001 }))).toBe('409 above_price');
    view(await offerFor(buyer, itemId, { amountCents: 5_000 }), 201);
    const askMe = await addItem(sellerId, { priceCents: null });
    view(await offerFor(stranger, askMe, { amountCents: 1_000_000_000 }), 201);
  });
});

describe('an offer at a booth', () => {
  const setShow = (showId: string, values: Partial<typeof shows.$inferInsert>) =>
    api.db.update(shows).set(values).where(eq(shows.id, showId));
  const setBooth = (showId: string, status: 'invited' | 'refused') =>
    api.db.update(booths).set({ status }).where(eq(booths.showId, showId));

  it.each<[string, (scene: Scene) => Promise<unknown>]>([
    ['has not begun', ({ showId }) => setShow(showId, { startsAt: minutes(1) })],
    ['is over', ({ showId }) => setShow(showId, { startsAt: minutes(-9), endsAt: minutes(-1) })],
    ['is cancelled', ({ showId }) => setShow(showId, { cancelledAt: new Date() })],
    ['has only invited the seller', ({ showId }) => setBooth(showId, 'invited')],
    ['has refused the seller', ({ showId }) => setBooth(showId, 'refused')],
  ])('is not possible when the show %s', async (_name, change) => {
    const scene = await createScene();
    await change(scene);
    expect(refusal(await offerFor(scene.buyer, scene.itemId))).toBe('409 show_not_on');
  });

  it('is possible for what the seller keeps for the next show, once that one is on', async () => {
    const { buyer, stranger, itemId, showId, sellerId } = await createScene({
      visibility: 'next_show',
    });
    view(await offerFor(buyer, itemId), 201);
    // A second show at the same time is not "the next show" for an item when it begins after the first ends.
    await setShow(showId, { startsAt: minutes(-60), endsAt: minutes(-1) });
    expect(refusal(await offerFor(stranger, itemId))).toBe('409 show_not_on');
    const later = await api.addShow({ startsAt: minutes(60), endsAt: minutes(120) });
    await api.addBooth(later, sellerId);
    expect(refusal(await offerFor(stranger, itemId))).toBe('409 show_not_on');
    await setShow(later, { startsAt: minutes(-1) });
    view(await offerFor(stranger, itemId), 201);
  });

  it('can still be answered when the show is over', async () => {
    const { owner, buyer, itemId, showId } = await createScene();
    const { id } = view(await offerFor(buyer, itemId), 201);
    await setShow(showId, { startsAt: minutes(-60), endsAt: minutes(-1) });
    const { id: counter } = view(await answer(owner, id, 'counter', { amountCents: 2_000 }), 201);
    expect(view(await answer(buyer, counter, 'accept')).hold?.isActive).toBe(true);
  });
});

describe('an online offer', () => {
  it.each<[string, ItemValues]>([
    ['is only sold at the booth', { ships: false }],
    ['is kept for the next show', { visibility: 'next_show' }],
  ])('is not possible when the item %s', async (_name, values) => {
    const { buyer, itemId } = await createScene(values);
    expect(refusal(await offerFor(buyer, itemId, { channel: 'online' }))).toBe(
      '409 not_sold_online',
    );
  });

  it('needs the payout check of the seller, also when someone accepts or counters', async () => {
    const { owner, buyer, stranger, itemId } = await createScene();
    const { id } = view(await offerFor(buyer, itemId, { channel: 'online' }), 201);
    const atBooth = view(await offerFor(stranger, itemId), 201);
    await setUser(owner, { verificationLevel: 1 });
    const other = await createScene();
    await setUser(other.owner, { verificationLevel: 1 });
    expect(refusal(await offerFor(buyer, other.itemId, { channel: 'online' }))).toBe(
      '409 not_sold_online',
    );
    expect(refusal(await answer(owner, id, 'accept'))).toBe('409 not_sold_online');
    expect(refusal(await answer(owner, id, 'counter', { amountCents: 2_000 }))).toBe(
      '409 not_sold_online',
    );
    view(await answer(owner, id, 'decline'));
    view(await answer(owner, atBooth.id, 'accept'));
  });

  it('is countered with terms of its own, and nothing is taken over', async () => {
    const { owner, buyer, itemId } = await createScene();
    const paid = { channel: 'online', shippingPaidBy: 'buyer', shippingCents: 450 };
    const { id } = view(await offerFor(buyer, itemId, paid), 201);
    const counter = (body: Body) => answer(owner, id, 'counter', { amountCents: 2_000, ...body });
    expect(refusal(await counter({ shippingPaidBy: 'buyer' }))).toBe('400 invalid_request');
    expect(refusal(await counter({ shippingCents: 450 }))).toBe('400 invalid_request');
    const back = view(await counter({}), 201);
    expect(back).toMatchObject({ channel: 'online', shippingPaidBy: 'seller', shippingCents: 0 });
    expect((await readOffer(back.id)).expiresAt.getTime()).toBeGreaterThan(
      minutes(windows.onlineOfferMinutes - 1).getTime(),
    );
  });
});

describe('who cannot make an offer, and what they learn', () => {
  const tooMuch = { channel: 'booth', amountCents: 9_999 };

  it('says the same about an item that is private, sold, of a suspended seller or unknown', async () => {
    const { buyer, owner, staff, itemId } = await createScene({ visibility: 'private' });
    const sold = await createScene({ saleState: 'completed' });
    const gone = await createScene();
    await setUser(gone.owner, { status: 'suspended' });
    await block(owner, buyer);
    // Also with the id of an offer that was saved, or it would find out which of them exist.
    const clientId = randomUUID();
    view(await offerFor(buyer, (await createScene()).itemId, { clientId }), 201);
    const answers = await Promise.all(
      [{}, { clientId }].flatMap((body) =>
        [itemId, sold.itemId, gone.itemId, randomUUID()].map((id) => offerFor(buyer, id, body)),
      ),
    );
    const bodies = answers.map((one) => one.json<{ error: Body }>().error);
    for (const { requestId: _requestId, ...error } of bodies) {
      expect(error).toEqual({ code: 'not_found', message: 'There is no such listing' });
    }
    for (const member of [owner, staff]) {
      expect(refusal(await offerFor(member, itemId))).toBe('404 not_found');
    }
  });

  it('says first what everyone can see, and never that there is a price', async () => {
    // Everything is wrong with this one: who asks, the amount, the show and the item itself.
    const scene = await createScene({ visibility: 'teaser' });
    const { owner, staff, buyer, stranger, itemId, showId, sellerId } = scene;
    await api.db
      .update(shows)
      .set({ startsAt: minutes(1) })
      .where(eq(shows.id, showId));
    await block(buyer, owner);
    const tryAll = async (id: string, who: Person) => {
      const online = { ...tooMuch, channel: 'online' };
      const answers = [await offerFor(who, id, tooMuch), await offerFor(who, id, online)];
      return answers.map(refusal);
    };
    for (const member of [owner, staff]) {
      expect(new Set(await tryAll(itemId, member))).toEqual(new Set(['409 own_item']));
    }
    expect(new Set(await tryAll(itemId, buyer))).toEqual(new Set(['409 contact_closed']));
    const noPrice = await addItem(sellerId, { visibility: 'teaser', priceCents: null });
    for (const teaser of [itemId, noPrice]) {
      expect(new Set(await tryAll(teaser, stranger))).toEqual(new Set(['409 coming_soon']));
    }
    const held = await addItem(sellerId, { ships: false });
    await api.holdItem(held);
    expect(new Set(await tryAll(held, stranger))).toEqual(new Set(['409 on_hold']));
    const atHome = await addItem(sellerId, { ships: false });
    expect(await tryAll(atHome, stranger)).toEqual(['409 show_not_on', '409 not_sold_online']);
  });

  it('is the same for a block from either side', async () => {
    const { owner, buyer, stranger, itemId } = await createScene();
    await block(owner, buyer);
    await block(stranger, owner);
    const answers = [await offerFor(buyer, itemId), await offerFor(stranger, itemId)];
    expect(answers.map(refusal)).toEqual(['409 contact_closed', '409 contact_closed']);
  });

  it('is refused to someone who has the item on hold already', async () => {
    const { buyer, itemId } = await createScene();
    await api.holdItem(itemId, { buyerId: buyer.id });
    expect(refusal(await offerFor(buyer, itemId))).toBe('409 on_hold');
  });
});

describe('a negotiation', () => {
  it('goes back and forth, and only the last turn counts', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const first = view(await offerFor(buyer, itemId), 201);
    await setOffer(first.id, { expiresAt: minutes(1) });
    const second = view(await answer(staff, first.id, 'counter', { amountCents: 4_500 }), 201);
    expect(second).toMatchObject({
      you: 'seller',
      madeBy: 'seller',
      parentOfferId: first.id,
      title: first.title,
      channel: 'booth',
      amountCents: 4_500,
      status: 'open',
      isYourTurn: false,
      threadId: first.threadId,
    });
    expect((await readOffer(second.id)).expiresAt.getTime()).toBeGreaterThan(minutes(29).getTime());
    const third = view(await answer(buyer, second.id, 'counter', { amountCents: 2_000 }), 201);
    for (const old of [first.id, second.id]) {
      for (const [who, how] of [
        [buyer, 'accept'],
        [owner, 'accept'],
        [buyer, 'withdraw'],
        [owner, 'withdraw'],
        [buyer, 'decline'],
        [owner, 'decline'],
      ] as const) {
        expect(refusal(await answer(who, old, how))).toBe('409 offer_closed');
      }
      const late = await answer(owner, old, 'counter', { amountCents: 1_500 });
      expect(refusal(late)).toBe('409 offer_closed');
    }
    view(await answer(owner, third.id, 'decline'));
    // Nothing comes back, and the buyer can begin again.
    const states = await api.db
      .select({ status: offers.status })
      .from(offers)
      .where(eq(offers.itemId, itemId))
      .orderBy(asc(offers.createdAt));
    expect(states.map(({ status }) => status)).toEqual(['countered', 'countered', 'declined']);
    view(await offerFor(buyer, itemId), 201);

    expect(await recorded(first.id, second.id, third.id)).toMatchObject([
      { action: 'offer.created', actorId: buyer.id },
      { action: 'offer.countered', actorId: staff.id },
      { action: 'offer.created', actorId: staff.id, after: { parentOfferId: first.id } },
      { action: 'offer.countered', actorId: buyer.id },
      { action: 'offer.created', actorId: buyer.id, after: { amountCents: 2_000 } },
      { action: 'offer.declined', actorId: owner.id },
    ]);
  });

  it('shows all its turns, the first one first, whichever was asked for', async () => {
    const { owner, buyer, stranger, itemId } = await createScene();
    await offerFor(stranger, itemId);
    const old = await api.addOffer(itemId, { buyerId: buyer.id, status: 'declined' });
    const ids = [view(await offerFor(buyer, itemId), 201).id];
    for (const who of [owner, buyer, owner]) {
      const last = ids.at(-1) ?? '';
      ids.push(view(await answer(who, last, 'counter', { amountCents: 100 }), 201).id);
    }
    const show = async (who: Person, id: string) => {
      const { turns, ...offer } = (
        await api.call(who, 'GET', `/v1/offers/${id.toUpperCase()}`)
      ).json<OfferView & { turns: OfferView[] }>();
      expect(turns.find((turn) => turn.id === offer.id)).toEqual(offer);
      return { id: offer.id, turns: turns.map((turn) => turn.id) };
    };
    for (const id of ids) expect(await show(buyer, id)).toEqual({ id, turns: ids });
    expect(await show(owner, old)).toEqual({ id: old, turns: [old] });
  });

  it('can only be answered by the other side, and withdrawn by the one who made the turn', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const made = view(await offerFor(buyer, itemId), 201);
    const counter = { amountCents: 2_000 };
    const refused = '409 not_your_turn';
    expect(refusal(await answer(buyer, made.id, 'accept'))).toBe(refused);
    expect(refusal(await answer(buyer, made.id, 'decline'))).toBe(refused);
    expect(refusal(await answer(buyer, made.id, 'counter', counter))).toBe(refused);
    expect(refusal(await answer(owner, made.id, 'withdraw'))).toBe(refused);
    const back = view(await answer(owner, made.id, 'counter', counter), 201);
    // Everyone who works for the seller is one side.
    expect(refusal(await answer(staff, back.id, 'accept'))).toBe(refused);
    expect(refusal(await answer(staff, back.id, 'decline'))).toBe(refused);
    expect(refusal(await answer(staff, back.id, 'counter', counter))).toBe(refused);
    expect(refusal(await answer(buyer, back.id, 'withdraw'))).toBe(refused);
    expect(view(await answer(staff, back.id, 'withdraw')).status).toBe('withdrawn');
  });

  it('can be answered again by the same side, and nothing changes', async () => {
    const { owner, staff, buyer, sellerId } = await createScene();
    const cases = [
      { how: 'accept', event: 'accepted', by: [owner, staff], other: buyer },
      { how: 'decline', event: 'declined', by: [owner, staff], other: buyer },
      { how: 'withdraw', event: 'withdrawn', by: [buyer, buyer], other: owner },
    ] as const;
    for (const { how, event, by, other } of cases) {
      const itemId = await addItem(sellerId);
      const id = await api.addOffer(itemId, { buyerId: buyer.id });
      const first = view(await answer(by[0], id, how));
      expect(first.status).toBe(event);
      const { updatedAt } = await readOffer(id);
      const entries = await recorded(id, itemId);
      // Only the owner sees what they get.
      expect({ ...view(await answer(by[1], id, how)), youGetCents: null }).toEqual({
        ...first,
        youGetCents: null,
      });
      expect((await readOffer(id)).updatedAt).toEqual(updatedAt);
      expect(await recorded(id, itemId)).toEqual(entries);
      expect(refusal(await answer(other, id, how))).toBe('409 offer_closed');
    }
  });

  it('stays closed once it is', async () => {
    const { owner, buyer, sellerId } = await createScene();
    const states: OfferEvent[] = ['accepted', 'countered', 'declined', 'withdrawn', 'expired'];
    for (const status of states) {
      const itemId = await addItem(sellerId);
      const expiredBecause = status === 'expired' ? 'price_lowered' : null;
      const values = { buyerId: buyer.id, status, expiredBecause } as const;
      const id = await api.addOffer(itemId, values);
      const before = await readOffer(id);
      for (const [how, event] of [
        ['accept', 'accepted'],
        ['decline', 'declined'],
        ['counter', undefined],
      ] as const) {
        const body = how === 'counter' ? { amountCents: 900 } : undefined;
        const expected = event === status ? 200 : '409 offer_closed';
        expect({ status, how, is: outcome(await answer(owner, id, how, body)) }).toEqual({
          status,
          how,
          is: expected,
        });
      }
      expect(await readOffer(id)).toEqual(before);
      expect(await readItem(itemId)).toMatchObject({ saleState: 'available' });
    }
  });

  it('is countered once with the same id of the phone', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const { id } = view(await offerFor(buyer, itemId), 201);
    const body = { clientId: randomUUID(), amountCents: 2_000 };
    const first = view(await answer(owner, id, 'counter', body), 201);
    expect(view(await answer(owner, id, 'counter', body))).toEqual(first);
    view(await answer(buyer, first.id, 'decline'));
    expect(view(await answer(owner, id, 'counter', body)).status).toBe('declined');
    // Another phone is another answer.
    expect(refusal(await answer(staff, id, 'counter', body))).toBe('409 offer_closed');
    expect(await api.db.$count(offers, eq(offers.itemId, itemId))).toBe(2);
  });

  it('is countered up to the price, by both sides', async () => {
    const { owner, buyer, itemId } = await createScene();
    const { id } = view(await offerFor(buyer, itemId), 201);
    const counter = (who: Person, offerId: string, body: Body) =>
      answer(who, offerId, 'counter', body);
    expect(refusal(await counter(owner, id, { amountCents: 5_001 }))).toBe('409 above_price');
    expect(refusal(await counter(owner, id, { amountCents: 0 }))).toBe('400 invalid_request');
    const shipping = { amountCents: 5_000, shippingPaidBy: 'seller' };
    expect(refusal(await counter(owner, id, shipping))).toBe('400 invalid_request');
    const back = view(await counter(owner, id, { amountCents: 5_000 }), 201);
    expect(refusal(await counter(buyer, back.id, { amountCents: 5_001 }))).toBe('409 above_price');
  });
});

describe('two people who may not deal any more', () => {
  it('because the buyer joined the staff can only end the offer', async () => {
    const { owner, buyer, itemId, sellerId } = await createScene();
    const { id } = view(await offerFor(buyer, itemId), 201);
    await api.addStaff(sellerId, buyer);
    expect(refusal(await answer(owner, id, 'accept'))).toBe('409 own_item');
    expect(refusal(await answer(owner, id, 'counter', { amountCents: 900 }))).toBe('409 own_item');
    // They stay the buyer of their own offer, and cannot accept it for the seller.
    expect(refusal(await answer(buyer, id, 'accept'))).toBe('409 not_your_turn');
    expect(view(await answer(buyer, id, 'withdraw')).status).toBe('withdrawn');
    const counter = await api.addOffer(itemId, {
      buyerId: buyer.id,
      madeBy: 'seller',
      parentOfferId: id,
    });
    expect(refusal(await answer(buyer, counter, 'accept'))).toBe('409 own_item');
    await api.db.delete(sellerMembers).where(eq(sellerMembers.userId, buyer.id));
    view(await answer(buyer, counter, 'accept'));
  });

  it('because one is suspended or blocked can only end the offer', async () => {
    const changes: ((scene: Scene) => Promise<unknown>)[] = [
      ({ buyer }) => setUser(buyer, { status: 'suspended' }),
      ({ owner, buyer }) => block(owner, buyer),
      ({ owner, buyer }) => block(buyer, owner),
    ];
    for (const change of changes) {
      const scene = await createScene();
      const { id } = view(await offerFor(scene.buyer, scene.itemId), 201);
      await change(scene);
      const counter = await answer(scene.owner, id, 'counter', { amountCents: 900 });
      expect(refusal(counter)).toBe('409 contact_closed');
      expect(refusal(await answer(scene.owner, id, 'accept'))).toBe('409 contact_closed');
      view(await answer(scene.owner, id, 'decline'));
    }
    const { owner, staff, buyer, itemId } = await createScene();
    const { id } = view(await offerFor(buyer, itemId), 201);
    const counter = view(await answer(owner, id, 'counter', { amountCents: 2_000 }), 201);
    await setUser(owner, { status: 'suspended' });
    expect(refusal(await answer(buyer, counter.id, 'accept'))).toBe('409 contact_closed');
    expect(refusal(await answer(staff, counter.id, 'withdraw'))).toBe('404 not_found');
    view(await answer(buyer, counter.id, 'decline'));
  });
});

describe('an accepted offer', () => {
  it('holds the item for 30 minutes and closes all others', async () => {
    const { staff, buyer, stranger, itemId } = await createScene();
    const mine = view(await offerFor(buyer, itemId), 201);
    const theirs = view(await offerFor(stranger, itemId, { amountCents: 3_000 }), 201);
    const { hold, ...accepted } = view(await answer(staff, mine.id, 'accept'));
    expect(accepted).toMatchObject({ status: 'accepted', isYourTurn: false, itemId });
    expect(hold).toMatchObject({ isActive: true, endedBecause: null });
    const [row] = await api.db.select().from(reservations).where(eq(reservations.itemId, itemId));
    expect(row).toMatchObject({ id: hold?.id, buyerId: buyer.id, offerId: mine.id });
    expect((row?.expiresAt?.getTime() ?? 0) - (row?.createdAt.getTime() ?? 0)).toBe(
      windows.boothHoldMinutes * MINUTE,
    );
    expect(await readOffer(theirs.id)).toMatchObject({
      status: 'expired',
      expiredBecause: 'other_accepted',
    });
    expect(await readItem(itemId)).toMatchObject({ saleState: 'reserved', version: 1 });
    const listed = await api.call(undefined, 'GET', `/v1/listings/${itemId}`);
    expect(listed.json()).toMatchObject({ isOnHold: true });
    expect(refusal(await offerFor(stranger, itemId))).toBe('409 on_hold');
    expect(await recorded(mine.id, theirs.id, itemId)).toMatchObject([
      { action: 'offer.created' },
      { action: 'offer.created' },
      { action: 'offer.accepted', actorId: staff.id },
      { action: 'offer.expired', actorId: staff.id },
      {
        action: 'item.reserved',
        actorId: staff.id,
        after: { reservationId: hold?.id, offerId: mine.id, buyerId: buyer.id, amountCents: 1_000 },
      },
    ]);
  });

  it('online has no end by the clock, and both sides can end it', async () => {
    for (const side of ['buyer', 'owner'] as const) {
      const scene = await createScene();
      const online = { channel: 'online' };
      const { id } = view(await offerFor(scene.buyer, scene.itemId, online), 201);
      const { hold } = view(await answer(scene.owner, id, 'accept'));
      expect(hold).toMatchObject({ isActive: true, expiresAt: null });
      const ended = view(await post(scene[side], `/reservations/${hold?.id}/cancel`));
      expect(ended.hold?.isActive).toBe(false);
    }
  });
});

describe('ending a hold', () => {
  it.each(['buyer', 'staff'] as const)('early by the %s frees the item at once', async (role) => {
    const scene = await createScene();
    const { buyer, owner, stranger, itemId } = scene;
    const waiting = view(await offerFor(stranger, itemId), 201);
    const { id } = view(await offerFor(buyer, itemId), 201);
    const { hold } = view(await answer(owner, id, 'accept'));
    const cancel = (who: Person) => post(who, `/reservations/${hold?.id}/cancel`);
    expect(refusal(await cancel(stranger))).toBe('404 not_found');

    const ended = view(await cancel(scene[role]));
    const endedBecause = role === 'buyer' ? 'cancelled_by_buyer' : 'cancelled_by_seller';
    expect(ended).toMatchObject({
      id,
      status: 'accepted',
      hold: { isActive: false, endedBecause },
    });
    expect(await readItem(itemId)).toMatchObject({ saleState: 'available', version: 1 });
    expect((await recorded(itemId)).at(-1)).toMatchObject({
      action: 'item.released',
      actorId: scene[role].id,
      after: { saleState: 'available', reservationId: hold?.id, reason: endedBecause },
    });
    const entries = await recorded(itemId);
    expect(view(await cancel(scene[role]))).toEqual(ended);
    expect(await recorded(itemId)).toEqual(entries);
    expect(refusal(await cancel(role === 'buyer' ? owner : buyer))).toBe('409 hold_over');

    // Nobody gets their old offer back, and accepting it once more holds nothing.
    expect((await readOffer(waiting.id)).status).toBe('expired');
    expect(view(await answer(owner, id, 'accept')).hold?.isActive).toBe(false);
    const again = view(await offerFor(stranger, itemId), 201);
    expect(view(await answer(owner, again.id, 'accept')).hold?.isActive).toBe(true);
    // A late copy of the old request leaves the new hold alone.
    view(await cancel(scene[role]));
    expect(await readItem(itemId)).toMatchObject({ saleState: 'reserved' });
  });
});

describe('by the clock, without the job', () => {
  it('an offer that is over cannot be answered, and does not count', async () => {
    const { owner, buyer, itemId } = await createScene();
    const { id } = view(await offerFor(buyer, itemId), 201);
    await setOffer(id, { expiresAt: minutes(-1) });
    for (const [who, how, body] of [
      [owner, 'accept', undefined],
      [owner, 'decline', undefined],
      [owner, 'counter', { amountCents: 900 }],
      [buyer, 'withdraw', undefined],
    ] as const) {
      expect(refusal(await answer(who, id, how, body))).toBe('409 offer_closed');
    }
    expect(view(await api.call(owner, 'GET', `/v1/offers/${id}`))).toMatchObject({
      status: 'expired',
      expiredBecause: 'time',
      isYourTurn: false,
    });
    expect((await readOffer(id)).status).toBe('open'); // nothing has written it down yet
    view(await offerFor(buyer, itemId), 201);
    expect(await readOffer(id)).toMatchObject({ status: 'expired', expiredBecause: 'time' });
  });

  it('an item whose hold is over is free: for an offer, a change and a bulk change', async () => {
    const { owner, stranger, sellerId } = await createScene();
    const overdue = async () => {
      const itemId = await addItem(sellerId, { ships: false });
      const holdId = await api.holdItem(itemId, { expiresAt: minutes(-1) });
      return { itemId, holdId };
    };
    const [offered, changed, bulk] = [await overdue(), await overdue(), await overdue()];
    const { items: mine } = (await api.call(owner, 'GET', '/v1/items')).json<{ items: Body[] }>();
    expect(new Set(mine.map((item) => item['saleState']))).toEqual(new Set(['available']));
    const one = await api.call(owner, 'GET', `/v1/items/${offered.itemId}`);
    expect(one.json()).toMatchObject({ saleState: 'available' });
    const again = view(await offerFor(stranger, offered.itemId), 201);
    expect(view(await answer(owner, again.id, 'accept')).hold?.isActive).toBe(true);
    // With the version that the seller saw: a hold is not a change of theirs.
    const patch = { version: 1, priceCents: 700 };
    const response = await api.call(owner, 'PATCH', `/v1/items/${changed.itemId}`, patch);
    expect(response.json()).toMatchObject({ saleState: 'available', priceCents: 700, version: 2 });
    const down = { itemIds: [bulk.itemId], visibility: 'private' };
    expect((await post(owner, '/items/bulk', down)).json()).toMatchObject({ refused: [] });
    expect(refusal(await post(owner, `/reservations/${changed.holdId}/cancel`))).toBe(
      '409 hold_over',
    );
    // It had an offer, so it stays (D23). Taking it down is possible.
    const deleted = await api.call(owner, 'DELETE', `/v1/items/${changed.itemId}`);
    expect(refusal(deleted)).toBe('409 has_offers');
    const holds = and(eq(reservations.itemId, changed.itemId), isNull(reservations.releasedAt));
    expect(await api.db.$count(reservations, holds)).toBe(0);
  });
});

describe('who of the seller acted', () => {
  it('is what the seller sees, and never the buyer', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const first = view(await offerFor(buyer, itemId, { amountCents: 1_000 }), 201);
    expect(view(await api.call(owner, 'GET', `/v1/offers/${first.id}`)).handledBy).toBeNull();
    const second = view(await answer(staff, first.id, 'counter', { amountCents: 3_000 }), 201);
    const third = view(await answer(buyer, second.id, 'counter', { amountCents: 2_000 }), 201);
    view(await answer(owner, third.id, 'accept'));

    const turnsFor = async (who: Person) =>
      (await api.call(who, 'GET', `/v1/offers/${third.id}`)).json<{ turns: OfferView[] }>().turns;
    expect((await turnsFor(owner)).map((turn) => turn.handledBy?.handle)).toEqual([
      staff.handle,
      staff.handle,
      owner.handle,
    ]);
    const seen = await turnsFor(buyer);
    expect(seen.map((turn) => turn.handledBy)).toEqual([null, null, null]);
    expect(JSON.stringify(seen)).not.toContain(staff.handle);
  });
});

it('shows the seller what the item costs now, and tells the buyer nothing about it', async () => {
  const { owner, buyer, itemId } = await createScene({ priceCents: 5_000, ships: false });
  const { id } = view(await offerFor(buyer, itemId), 201);
  await api.call(owner, 'PATCH', `/v1/items/${itemId}`, { version: 1, priceCents: 7_654_321 });
  const seen = async (who: Person) => view(await api.call(who, 'GET', `/v1/offers/${id}`));
  expect((await seen(owner)).askingPriceCents).toBe(7_654_321);
  expect((await seen(buyer)).askingPriceCents).toBeNull();
});

describe('a change of the item', () => {
  /** What becomes of an offer of $10 at the booth and one of $40 online. */
  const open = { booth: 'open', online: 'open' };
  const both = (because: string) => ({ booth: because, online: because });
  const changes: [string, Body, { booth: string; online: string }][] = [
    ['a higher price', { priceCents: 6_000 }, open],
    ['no price any more', { priceCents: null }, open],
    ['another cost', { costCents: 1 }, open],
    ['a lower price', { priceCents: 3_999 }, { booth: 'open', online: 'price_lowered' }],
    ['the price of an offer', { priceCents: 4_000 }, open],
    ['taken down', { visibility: 'private' }, both('unavailable')],
    ['a teaser again', { visibility: 'teaser' }, both('unavailable')],
    [
      'kept for the next show',
      { visibility: 'next_show' },
      { booth: 'open', online: 'unavailable' },
    ],
    ['not shipped any more', { ships: false }, { booth: 'open', online: 'unavailable' }],
    ['another serial number', { serial: '3/10' }, both('item_changed')],
    [
      'another grade',
      { slab: { grader: 'PSA', certNumber: '84512277', grade: '9' } },
      both('item_changed'),
    ],
    [
      'the same card in another slab',
      { slab: { grader: 'PSA', certNumber: '84512278', grade: '10' } },
      both('item_changed'),
    ],
    [
      'another card',
      {
        card: {
          sport: 'baseball',
          brand: 'Topps',
          year: '2024',
          setName: 'Chrome',
          cardNumber: '99',
          player: 'Mike Trout',
        },
      },
      both('item_changed'),
    ],
  ];
  const slab = { grader: 'PSA', certNumber: '84512277', grade: '10' } as const;

  async function addBoth(item?: ItemValues) {
    const scene = await createScene({ ...slab, ...item });
    await api.addPhoto(scene.itemId);
    const { buyer, stranger, itemId } = scene;
    const online = { channel: 'online', amountCents: 4_000 };
    const made = [
      view(await offerFor(buyer, itemId), 201),
      view(await offerFor(stranger, itemId, online), 201),
    ];
    const states = async () => {
      const [booth, sent] = await Promise.all(made.map(({ id }) => readOffer(id)));
      return {
        booth: booth?.expiredBecause ?? booth?.status,
        online: sent?.expiredBecause ?? sent?.status,
      };
    };
    return { ...scene, states };
  }

  it.each(changes)('%s', async (_name, change, expected) => {
    const { owner, itemId, states } = await addBoth();
    const response = await api.call(owner, 'PATCH', `/v1/items/${itemId}`, {
      version: 1,
      ...change,
    });
    expect(outcome(response)).toBe(200);
    expect(await states()).toEqual(expected);
  });

  it('stay when only the number of the slab is added', async () => {
    const { owner, itemId, states } = await addBoth({ certNumber: null });
    const change = { version: 1, slab };
    expect(outcome(await api.call(owner, 'PATCH', `/v1/items/${itemId}`, change))).toBe(200);
    expect(await states()).toEqual(open);
  });

  it.each([
    ['private', both('unavailable')],
    ['teaser', both('unavailable')],
    ['next_show', { booth: 'open', online: 'unavailable' }],
    ['live', open],
  ] as const)('many at once to %s', async (visibility, expected) => {
    const { owner, sellerId, itemId, states } = await addBoth();
    const other = await addItem(sellerId);
    const otherOffer = await api.addOffer(other);
    const body = { itemIds: [itemId], visibility };
    expect(outcome(await post(owner, '/items/bulk', body))).toBe(200);
    expect(await states()).toEqual(expected);
    expect((await readOffer(otherOffer)).status).toBe('open');
  });

  it('asks the database as often for many items as for one', async () => {
    const { owner, sellerId } = await createScene();
    const takeDown = async (count: number) => {
      const itemIds = await Promise.all(Array.from({ length: count }, () => addItem(sellerId)));
      const made = await Promise.all(itemIds.map((itemId) => api.addOffer(itemId)));
      const query = vi.spyOn(Client.prototype, 'query');
      expect(outcome(await post(owner, '/items/bulk', { itemIds, visibility: 'private' }))).toBe(
        200,
      );
      const texts = query.mock.calls.map(([sent]) => JSON.stringify(sent));
      query.mockRestore();
      const open = and(inArray(offers.id, made), eq(offers.status, 'open'));
      expect(await api.db.$count(offers, open)).toBe(0);
      return texts.filter((text) => text.includes('offers')).length;
    };
    const forOne = await takeDown(1);
    expect(forOne).toBeGreaterThan(0);
    expect(await takeDown(12)).toBe(forOne);
  });

  it('is not possible while it is on hold', async () => {
    const { owner, itemId } = await createScene();
    await api.holdItem(itemId);
    const lower = await api.call(owner, 'PATCH', `/v1/items/${itemId}`, {
      version: 1,
      priceCents: 1,
    });
    expect(refusal(lower)).toBe('409 not_available');
    const down = await post(owner, '/items/bulk', { itemIds: [itemId], visibility: 'private' });
    expect(down.json()).toEqual({ done: [], refused: [{ itemId, reason: 'not_available' }] });
  });
});

describe('a correction of what several copies are', () => {
  const card = {
    sport: 'baseball',
    brand: 'Topps',
    year: '2023',
    setName: 'Chrome',
    cardNumber: '77',
    player: 'Mike Trout',
  };
  const box = {
    sport: 'baseball',
    brand: 'Topps',
    year: '2023',
    name: 'Chrome',
    boxType: 'hobby_box',
    upc: '00887521123452',
  };

  /** Two copies of something that the seller has typed in, with an offer for each. */
  async function addCopies(product: Body) {
    const { owner, buyer } = await createScene();
    const itemIds: string[] = [];
    for (const priceCents of [5_000, 5_000]) {
      const added = await post(owner, '/items', { ...product, priceCents, ships: false });
      itemIds.push(added.json<{ id: string }>().id);
    }
    const published = await post(owner, '/items/bulk', { itemIds, visibility: 'live' });
    expect(published.json()).toEqual({ done: itemIds, refused: [] });
    const [first = '', second = ''] = itemIds;
    const made = [
      view(await offerFor(buyer, first), 201).id,
      view(await offerFor(buyer, second), 201).id,
    ];
    const change = async (itemId: string, body: Body) => {
      const { version } = await readItem(itemId);
      const response = await api.call(owner, 'PATCH', `/v1/items/${itemId}`, { version, ...body });
      expect(outcome(response)).toBe(200);
    };
    const states = async () =>
      (await Promise.all(made.map(readOffer))).map((row) => row.expiredBecause ?? row.status);
    return { owner, first, second, made, change, states };
  }

  it.each<[string, Body, Body]>([
    ['card', { card }, { card: { ...card, player: 'Shohei Ohtani' } }],
    ['box', { sealedProduct: box }, { sealedProduct: { ...box, boxType: 'blaster' } }],
    [
      'box with the same title, of another sport',
      { sealedProduct: { ...box, upc: '00887521123469' } },
      { sealedProduct: { ...box, upc: '00887521123469', sport: 'football' } },
    ],
  ])('closes the offers for all of them when it is another %s', async (_name, before, after) => {
    const { owner, first, second, made, change, states } = await addCopies(before);
    await change(first, after);
    const listed = await api.call(undefined, 'GET', `/v1/listings/${second}`);
    expect(listed.json()).toMatchObject(after);
    expect(await states()).toEqual(['item_changed', 'item_changed']);
    expect(refusal(await answer(owner, made[1] ?? '', 'accept'))).toBe('409 offer_closed');
  });

  it('closes nothing when it is only another spelling, and neither does the next change', async () => {
    const typed = { ...card, cardNumber: '78' };
    const { first, second, change, states } = await addCopies({ card: typed });
    await change(first, { card: { ...typed, setName: 'CHROME', player: 'Mike Tróut' } });
    expect(await states()).toEqual(['open', 'open']);
    // A checklist writes it in its own way, without anyone who changes the item.
    const { cardId } = await readItem(second);
    const isThis = eq(cards.id, cardId ?? '');
    await api.db.update(cards).set({ player: 'Trout, Mike' }).where(isThis);
    await change(second, { priceCents: 9_000 });
    expect(await states()).toEqual(['open', 'open']);
  });

  it('closes nothing that has the words of before, or whose card is called a rookie since then', async () => {
    const { first, second, made, change, states } = await addCopies({
      card: { ...card, cardNumber: '79' },
    });
    const before = '2023 Topps Chrome #79 Mike Trout (base)';
    await api.db.update(offers).set({ itemTitle: before }).where(inArray(offers.id, made));
    await change(first, { priceCents: 9_000 });
    const { cardId } = await readItem(second);
    await change(first, { card: { ...card, cardNumber: '79', isRookie: true } });
    const [now] = await api.db
      .select()
      .from(cards)
      .where(eq(cards.id, cardId ?? ''));
    expect(now?.isRookie).toBe(true); // or this test says nothing
    expect(await states()).toEqual(['open', 'open']);
    expect((await readOffer(made[0] ?? '')).itemTitle).toBe(before); // and nobody writes it anew
  });

  it.each([
    ['with a number', '80'],
    ['without one', ''],
  ])('closes the offer for a base card that is a parallel now, %s', async (_name, cardNumber) => {
    const typed = { ...card, player: 'Zebedee Quokka', cardNumber };
    const { first, change, states } = await addCopies({ card: typed });
    await change(first, { card: { ...typed, parallel: 'Gold' } });
    expect(await states()).toEqual(['item_changed', 'open']); // the other copy is still the base card
  });
});

describe('what the other side and strangers see', () => {
  it('is never more than the deal between the two', async () => {
    const { owner, staff, buyer, stranger, sellerId, itemId } = await createScene({
      costCents: 777_123,
      grader: 'PSA',
      certNumber: '99887766',
      grade: '10',
    });
    await setUser(staff, { displayName: 'Secret Staff' });
    await setUser(stranger, { displayName: 'Secret Rival' });
    const rival = view(await offerFor(stranger, itemId, { amountCents: 4_321 }), 201);
    const mine = view(await offerFor(buyer, itemId, { amountCents: 1_234 }), 201);
    const back = view(await answer(staff, mine.id, 'counter', { amountCents: 4_444 }), 201);

    const never = (people: Person[]) =>
      people.flatMap((person) => [person.id, person.email, person.phone]);
    const secrets = [...never([owner, staff, buyer, stranger]), sellerId, ':777123', '99887766'];
    const fromRival = [stranger.handle, 'Secret Rival', ':4321', rival.id];
    const read = async (who: Person) => {
      const paths = [`/offers/${mine.id}`, `/offers/${back.id}`, '/deals?tab=pending'];
      const all = [...paths, '/deals?tab=closed'];
      return Promise.all(all.map(async (path) => (await api.call(who, 'GET', `/v1${path}`)).body));
    };
    const [toBuyer, toSeller] = [await read(buyer), await read(owner)];
    toBuyer.push((await answer(buyer, back.id, 'accept')).body, ...(await read(buyer)));
    for (const body of toBuyer) {
      for (const secret of [...secrets, ...fromRival, staff.handle, 'Secret Staff']) {
        expect(body).not.toContain(secret);
      }
    }
    for (const body of [...toSeller, ...(await read(owner))]) {
      for (const secret of secrets) expect(body).not.toContain(secret);
    }
    // Whose offer was turned down learns that, and not for whom or for how much.
    const lost = await api.call(stranger, 'GET', `/v1/offers/${rival.id}`);
    expect(lost.json()).toMatchObject({ status: 'expired', expiredBecause: 'other_accepted' });
    for (const secret of [...secrets, buyer.handle, ':1234', ':4444', mine.id, back.id]) {
      expect(lost.body).not.toContain(secret);
    }
    // The public page only says that it is on hold.
    const listed = await api.call(undefined, 'GET', `/v1/listings/${itemId}`);
    for (const secret of [':4321', ':4444', ':1234', buyer.handle, stranger.handle]) {
      expect(listed.body).not.toContain(secret);
    }
  });

  it('is nothing at all for a stranger: like an offer or a hold that does not exist', async () => {
    const { buyer, owner, stranger, itemId } = await createScene();
    const otherOwner = await api.addPerson();
    await api.addSeller(otherOwner);
    const { id } = view(await offerFor(buyer, itemId), 201);
    const held = await createScene();
    const holdId = await api.holdItem(held.itemId);
    const strip = (response: Awaited<ReturnType<TestApi['call']>>) => {
      const { requestId: _requestId, ...error } = response.json<{ error: Body }>().error;
      return { ...error, status: response.statusCode };
    };
    const tryAll = async (who: Person, offerId: string, reservationId: string) => [
      strip(await api.call(who, 'GET', `/v1/offers/${offerId}`)),
      strip(await answer(who, offerId, 'accept')),
      strip(await answer(who, offerId, 'decline')),
      strip(await answer(who, offerId, 'withdraw')),
      strip(await answer(who, offerId, 'counter', { amountCents: 900 })),
      strip(await answer(who, offerId, 'counter', { amountCents: 900, shippingCents: 5 })),
      strip(await post(who, `/reservations/${reservationId}/cancel`)),
    ];
    const unknown = await tryAll(stranger, randomUUID(), randomUUID());
    expect(new Set(unknown.map(({ status }) => status))).toEqual(new Set([404]));
    for (const who of [stranger, otherOwner])
      expect(await tryAll(who, id, holdId)).toEqual(unknown);
    const list = await api.call(otherOwner, 'GET', '/v1/deals?tab=pending');
    expect(list.json()).toEqual({
      deals: [],
      waiting: 0,
      paymentProblems: 0,
      waitingSales: 0,
      next: null,
    });
    expect(view(await answer(owner, id, 'decline')).status).toBe('declined');
  });

  it('is only the old title once the item is private or something else', async () => {
    const { owner, buyer, itemId } = await createScene();
    const made = view(await offerFor(buyer, itemId), 201);
    const patch = { version: 1, visibility: 'private', serial: '7/77', priceCents: 123_456 };
    expect(outcome(await api.call(owner, 'PATCH', `/v1/items/${itemId}`, patch))).toBe(200);
    const after = await api.call(buyer, 'GET', `/v1/offers/${made.id}`);
    expect(after.json()).toMatchObject({ itemId: null, photo: null, title: made.title });
    for (const secret of [itemId, '7/77', ':123456']) expect(after.body).not.toContain(secret);
  });
});

describe('GET /v1/deals', () => {
  interface Page {
    deals: OfferView[];
    waiting: number;
    next: string | null;
  }
  const list = async (who: Person, query: string) => {
    const response = await api.call(who, 'GET', `/v1/deals?${query}`);
    expect(outcome(response)).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    return response.json<Page>();
  };
  const ids = ({ deals }: Page) => deals.map((deal) => deal.id);

  it('has what still runs in one tab, and everything else in the other', async () => {
    const { owner, staff, buyer, itemId, sellerId } = await createScene();
    const add = async (values: Partial<typeof offers.$inferInsert>) =>
      api.addOffer(await addItem(sellerId), { buyerId: buyer.id, ...values });
    const held = async (values: Partial<typeof reservations.$inferInsert>) => {
      const holdId = await api.holdItem(await addItem(sellerId), { buyerId: buyer.id, ...values });
      const [row] = await api.db.select().from(reservations).where(eq(reservations.id, holdId));
      return row?.offerId ?? '';
    };
    const closed = [
      await add({ status: 'declined' }),
      await add({ status: 'withdrawn' }),
      await add({ status: 'expired', expiredBecause: 'sold' }),
      await add({ expiresAt: minutes(-1) }),
      await held({ expiresAt: minutes(-1) }),
      await held({ releasedAt: new Date(), releaseReason: 'sold' }),
    ];
    const pending = [
      await add({}),
      await held({}),
      await held({ expiresAt: null }),
      view(await offerFor(buyer, itemId), 201).id,
    ];
    const first = pending.pop() ?? '';
    pending.push(view(await answer(owner, first, 'counter', { amountCents: 2_000 }), 201).id);

    for (const who of [buyer, owner, staff]) {
      expect(ids(await list(who, 'tab=pending'))).toEqual(pending.toReversed());
      expect(ids(await list(who, 'tab=closed'))).toEqual(closed.toReversed());
    }
    // Of the open ones the buyer waits for the seller once, and the seller for the buyer once.
    for (const tab of ['pending', 'closed']) {
      expect((await list(buyer, `tab=${tab}`)).waiting).toBe(1);
      expect((await list(owner, `tab=${tab}&limit=1`)).waiting).toBe(1);
    }
  });

  it('has pages without gaps or doubles, also while new offers arrive', async () => {
    const { owner, sellerId } = await createScene();
    const second = await api.addSeller(await api.addPerson());
    await api.addStaff(second, owner);
    const elsewhere = await createScene();
    const at = new Date();
    const made: string[] = [];
    for (let count = 0; count < 9; count += 1) {
      // Three at each moment, and in turns as the seller, as staff of another one, and as a buyer.
      const createdAt = new Date(at.getTime() + Math.floor(count / 3));
      const [seller, more] = [
        [sellerId, {}],
        [second, {}],
        [elsewhere.sellerId, { buyerId: owner.id }],
      ][count % 3] as [string, { buyerId?: string }];
      made.push(await api.addOffer(await addItem(seller), { createdAt, ...more }));
    }
    const all = await list(owner, 'tab=pending');
    expect(new Set(ids(all))).toEqual(new Set(made));
    expect(all.next).toBeNull();
    const seen: string[] = [];
    let after = '';
    for (;;) {
      const page = await list(owner, `tab=pending&limit=2${after}`);
      seen.push(...ids(page));
      if (page.next === null) break;
      expect(page.deals).toHaveLength(2);
      after = `&after=${page.next}`;
      await api.addOffer(await addItem(sellerId)); // newer than all of them, so on no later page
    }
    expect(seen).toEqual(ids(all));
  });

  it('can be only one side, or only one of several sellers', async () => {
    const { owner, staff, sellerId, itemId } = await createScene();
    const second = await api.addSeller(staff);
    const elsewhere = await createScene();
    const [bought, sold, soldBySecond] = [
      await api.addOffer(elsewhere.itemId, { buyerId: staff.id }),
      await api.addOffer(itemId),
      await api.addOffer(await addItem(second)),
    ];
    // Their own offer to the seller that they work for now is something that they buy.
    const own = await api.addOffer(await addItem(sellerId), { buyerId: staff.id });
    expect(ids(await list(staff, 'tab=pending&as=buyer'))).toEqual([own, bought]);
    expect(ids(await list(staff, 'tab=pending&as=seller'))).toEqual([soldBySecond, sold]);
    expect(ids(await list(staff, `tab=pending&sellerId=${sellerId}`))).toEqual([sold]);
    const both = `tab=pending&as=seller&sellerId=${second.toUpperCase()}`;
    expect(await list(staff, both)).toMatchObject({ waiting: 1, deals: [{ id: soldBySecond }] });
    expect(ids(await list(owner, 'tab=pending'))).toEqual([own, sold]);

    const get = async (query: string) =>
      outcome(await api.call(owner, 'GET', `/v1/deals?${query}`));
    expect(await get(`tab=pending&sellerId=${second}`)).toBe('404 not_found');
    expect(await get(`tab=pending&as=buyer&sellerId=${sellerId}`)).toBe('400 invalid_request');
    expect(await get('tab=pending&after=nonsense')).toBe('400 invalid_request');
    expect(await get('tab=all')).toBe('400 invalid_request');
    expect(await get('tab=pending&limit=101')).toBe('400 invalid_request');
  });
});
