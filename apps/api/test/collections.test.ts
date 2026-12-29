import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { auditLog, cards, items, sellerAccounts, sellerMembers, users } from '@app/db';
import { findSecrets } from '@app/db/testing';
import { photoKeys } from '@app/domain';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

interface CollectionCard {
  id: string;
  card: { player: string } | null;
  slab: { grader: string; grade: string | null } | null;
  serial: string | null;
  photos: { kind: string; large: string; thumbnail: string }[];
  listingId: string | null;
}
interface Collection {
  owner: { handle: string; displayName: string };
  total: number;
  cards: CollectionCard[];
  next: string | null;
}
interface Me {
  sellers: { sellerId: string }[];
  collection: { sellerId: string; isShown: boolean; count: number } | null;
}
interface Item {
  id: string;
  sellerId: string;
  version: number;
  visibility: string;
  inCollection: boolean;
  isShownInCollection: boolean;
  priceCents: number | null;
}

type Response = Awaited<ReturnType<TestApi['call']>>;
const errorOf = (response: Response) => [
  response.statusCode,
  response.json<{ error: { code: string } }>().error.code,
];
const CARD = {
  sport: 'basketball',
  brand: 'Panini',
  year: '2023-24',
  setName: 'Prizm',
  player: 'Theo Marsh',
};
let numbers = 0;
/** Another card each time. */
const typed = (values: object = {}) => ({
  card: { ...CARD, cardNumber: String((numbers += 1)) },
  ...values,
});

const add = (who: Person, body: object = typed()) =>
  api.call(who, 'POST', '/v1/me/collection', { ...body });
async function added(who: Person, body?: object): Promise<Item> {
  const response = await add(who, body);
  expect([response.statusCode, response.body]).toEqual([201, expect.any(String)]);
  return response.json();
}
const show = (who: Person) => api.call(who, 'POST', '/v1/me/collection/show');
const hide = (who: Person) => api.call(who, 'POST', '/v1/me/collection/hide');
const look = (handle: string, who?: Person, query = '') =>
  api.call(who, 'GET', `/v1/collections/${handle}${query}`);
const read = async (handle: string, who?: Person): Promise<Collection> => {
  const response = await look(handle, who);
  expect(response.statusCode).toBe(200);
  return response.json();
};
const meOf = async (who: Person): Promise<Me> => (await api.call(who, 'GET', '/v1/me')).json();
const change = (who: Person, id: string, body: object) =>
  api.call(who, 'PATCH', `/v1/items/${id}`, { ...body });
const setUser = (person: Person, values: Partial<typeof users.$inferInsert>) =>
  api.db.update(users).set(values).where(eq(users.id, person.id));

/** A finished photo, with its files. */
async function addPhoto(itemId: string, values?: Parameters<TestApi['addPhoto']>[1]) {
  const photoId = await api.addPhoto(itemId, values);
  const { large, thumbnail, original } = photoKeys(photoId, 1);
  const file = { body: Buffer.from('x'), contentType: 'image/webp', createdAt: new Date() };
  for (const key of [large, thumbnail, original]) api.storage.files.set(key, file);
  return photoId;
}

/** Somebody without a shop whose collection everybody sees. */
async function addCollector(count = 1) {
  const person = await api.addPerson({}, { displayName: 'Casey Fox' });
  const made: Item[] = [];
  for (let index = 0; index < count; index += 1) made.push(await added(person));
  expect((await show(person)).statusCode).toBe(200);
  const [card] = made;
  if (card === undefined) throw new Error('No card');
  return { person, card, cards: made };
}

describe('the collection of somebody without a shop', () => {
  it('begins with its first card, is private, and is no shop', async () => {
    const person = await api.addPerson();
    expect(await meOf(person)).toMatchObject({ sellers: [], collection: null });
    const card = await added(
      person,
      typed({ slab: { grader: 'PSA', grade: '9' }, serial: '4/25' }),
    );
    expect(card).toMatchObject({ visibility: 'private', inCollection: true, priceCents: null });
    expect(await meOf(person)).toMatchObject({
      sellers: [],
      collection: { sellerId: card.sellerId, isShown: false, count: 1 },
    });
    expect(errorOf(await look(person.handle))).toEqual([404, 'not_found']);

    const list = await api.call(person, 'GET', '/v1/me/collection');
    expect(list.json()).toMatchObject({ isShown: false, count: 1, cards: [{ id: card.id }] });
    // Nothing for sellers opens for them.
    for (const url of ['/v1/items', '/v1/seller/booths', '/v1/seller/pnl', '/v1/subscriptions']) {
      expect([url, ...errorOf(await api.call(person, 'GET', url))]).toEqual([
        url,
        403,
        'forbidden',
      ]);
    }
    const booth = { clientId: randomUUID(), priceCents: 500, showId: null };
    const sold = await api.call(person, 'POST', `/v1/items/${card.id}/mark-sold`, booth);
    expect(errorOf(sold)).toEqual([403, 'forbidden']);
  });

  it('takes the same request twice, and the first two at one moment, and makes one account', async () => {
    const person = await api.addPerson();
    const body = typed({ clientId: randomUUID() });
    const both = await Promise.all([add(person, body), add(person, body), add(person)]);
    expect(both.map(({ statusCode }) => statusCode).toSorted((a, b) => a - b)).toEqual([
      200, 201, 201,
    ]);
    const again = await add(person, body);
    expect(again.statusCode).toBe(200);
    expect(again.json<Item>().id).toBe(both[0]?.json<Item>().id);
    const accounts = await api.db
      .select()
      .from(sellerAccounts)
      .where(eq(sellerAccounts.ownerUserId, person.id));
    expect(accounts).toMatchObject([{ isShop: false }]);
    expect((await meOf(person)).collection?.count).toBe(2);
  });

  it('has no price, no cost and no other word about selling', async () => {
    const person = await api.addPerson();
    for (const more of [{ priceCents: 100 }, { costCents: 100 }, { visibility: 'live' }]) {
      expect(errorOf(await add(person, typed(more)))).toEqual([400, 'invalid_request']);
    }
    expect((await meOf(person)).collection).toBeNull();
  });

  it('can be corrected, photographed and deleted by its owner, and by nobody else', async () => {
    const [person, stranger] = [await api.addPerson(), await api.addPerson()];
    const card = await added(person);
    await added(stranger);
    const url = `/v1/items/${card.id}`;
    const photo = { kind: 'front', contentType: 'image/jpeg', bytes: 1_000 };
    expect(errorOf(await api.call(stranger, 'GET', url))).toEqual([404, 'not_found']);
    expect(errorOf(await change(stranger, card.id, { version: 1, serial: '1/5' }))[0]).toBe(404);
    expect(errorOf(await api.call(stranger, 'POST', `${url}/photos`, photo))[0]).toBe(404);
    expect(errorOf(await api.call(stranger, 'DELETE', url))[0]).toBe(404);

    expect((await change(person, card.id, { version: 1, serial: '1/5' })).statusCode).toBe(200);
    const place = await api.call(person, 'POST', `${url}/photos`, photo);
    expect(place.statusCode).toBe(201);
    const { id: photoId } = place.json<{ photo: { id: string } }>().photo;
    const files = `${url}/photos/${photoId}`;
    expect((await api.call(person, 'POST', `${files}/uploaded`, {})).statusCode).toBe(200);
    expect((await api.call(person, 'DELETE', files)).statusCode).toBe(204);
    expect((await api.call(person, 'DELETE', url)).statusCode).toBe(204);
    expect((await meOf(person)).collection?.count).toBe(0);
  });

  it('cannot be left without its cards: nobody would find them anywhere', async () => {
    const { person, card } = await addCollector();
    const out = await change(person, card.id, { version: 1, inCollection: false });
    expect(errorOf(out)).toEqual([409, 'not_a_shop']);
    expect((await read(person.handle)).total).toBe(1);
    expect((await meOf(person)).collection?.count).toBe(1);
  });

  it('cannot be put up for sale before there is a shop', async () => {
    const person = await api.addPerson();
    const { id } = await added(person);
    for (const visibility of ['live', 'next_show', 'teaser']) {
      const refused = await change(person, id, { version: 1, visibility });
      expect(errorOf(refused)).toEqual([409, 'not_a_shop']);
    }
    const body = { itemIds: [id], visibility: 'live' };
    expect(errorOf(await api.call(person, 'POST', '/v1/items/bulk', body))[0]).toBe(403);
    const [row] = await api.db.select().from(items).where(eq(items.id, id));
    expect(row).toMatchObject({ visibility: 'private', version: 1, firstListedAt: null });
  });

  it('keeps its cards when its owner opens a shop, once and at one moment', async () => {
    const { person, card } = await addCollector(2);
    const long = new Date('2026-01-05T10:00:00Z');
    const isTheirs = eq(sellerAccounts.ownerUserId, person.id);
    await api.db.update(sellerAccounts).set({ createdAt: long }).where(isTheirs);
    const opened = await Promise.all([1, 2, 3].map(() => api.call(person, 'POST', '/v1/seller')));
    expect(opened.map(({ statusCode }) => statusCode).toSorted((a, b) => a - b)).toEqual([
      201, 409, 409,
    ]);
    const { sellers, collection } = await meOf(person);
    expect(sellers).toMatchObject([{ sellerId: card.sellerId, role: 'owner', plan: 'free' }]);
    const takesOffers = true;
    expect(collection).toEqual({ sellerId: card.sellerId, isShown: true, count: 2, takesOffers });
    // It counts as a new shop of today, and not of the day of its first card.
    const [account] = await api.db.select().from(sellerAccounts).where(isTheirs);
    expect(account?.createdAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    const members = await api.db.$count(sellerMembers, eq(sellerMembers.userId, person.id));
    expect(members).toBe(1);

    const body = { version: 1, visibility: 'live', ships: false };
    expect((await change(person, card.id, body)).statusCode).toBe(200);
    const shown = await read(person.handle);
    const listingOf = (id: string) => shown.cards.find((one) => one.id === id)?.listingId;
    expect(listingOf(card.id)).toBe(card.id);
    expect(shown.cards.filter(({ listingId }) => listingId === null)).toHaveLength(1);
  });

  it('holds so many cards and no more', async () => {
    const { person, card } = await addCollector();
    const { cards: most } = businessConfig.collections;
    const row = {
      sellerId: card.sellerId,
      inCollectionSince: new Date(),
      cardId: await api.addCard(),
    };
    await api.db
      .insert(items)
      .values(Array.from({ length: most - 1 }, () => ({ ...row, ships: false })));
    expect(errorOf(await add(person))).toEqual([409, 'collection_full']);
    // Whoever has a shop can take one out and has room again, and the switch of an own card counts as well.
    expect((await api.call(person, 'POST', '/v1/seller')).statusCode).toBe(201);
    const out = await change(person, card.id, { version: 1, inCollection: false });
    expect(out.json()).toMatchObject({ inCollection: false });
    await added(person);
    const back = await change(person, card.id, { version: 2, inCollection: true });
    expect(errorOf(back)).toEqual([409, 'collection_full']);
  });
});

describe('to show it', () => {
  it('is for its owner alone, needs a card, and can be said twice', async () => {
    const person = await api.addPerson();
    expect(errorOf(await show(person))).toEqual([409, 'collection_empty']);
    expect((await hide(person)).json()).toBeNull();
    const card = await added(person);
    const isShown = { sellerId: card.sellerId, isShown: true, count: 1, takesOffers: true };
    expect((await show(person)).json()).toEqual(isShown);
    expect((await show(person)).json()).toEqual(isShown);
    expect((await read(person.handle)).total).toBe(1);
    expect((await hide(person)).json()).toEqual({ ...isShown, isShown: false });
    expect((await hide(person)).statusCode).toBe(200);
    // At once, for everybody, and like somebody who does not exist.
    const gone = await look(person.handle);
    const nobody = await look('nobody_here');
    const plain = ({ body }: Response) => body.replace(/"requestId":"[^"]+"/, '');
    expect([gone.statusCode, plain(gone)]).toEqual([404, plain(nobody)]);
    const actions = await api.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, card.sellerId), eq(auditLog.actorId, person.id)))
      .orderBy(auditLog.createdAt);
    expect(actions.map(({ action }) => action)).toEqual([
      'collection.begun',
      'collection.shown',
      'collection.hidden',
    ]);
  });

  it('has only the cards that are in it, known, there and not sold', async () => {
    const { person, card } = await addCollector();
    const { sellerId } = card;
    const inCollectionSince = new Date();
    const kept = await api.addItem(sellerId, { inCollectionSince, saleState: 'reserved' });
    const removed = { inCollectionSince, removedAt: new Date() };
    await api.addItem(sellerId, removed);
    await api.addItem(sellerId, {});
    for (const saleState of ['sold', 'completed', 'refunded'] as const) {
      await api.addItem(sellerId, { inCollectionSince, saleState });
    }
    const slab = { cardId: null, grader: 'PSA', certNumber: '84512277' } as const;
    await api.addItem(sellerId, { inCollectionSince, ...slab });
    const { total, cards: found } = await read(person.handle);
    expect([total, new Set(found.map(({ id }) => id))]).toEqual([2, new Set([card.id, kept])]);
    // The owner still sees the two that nobody else does, and what is wrong with them.
    const list = await api.call(person, 'GET', '/v1/me/collection');
    expect(list.json()).toMatchObject({ count: 4 });
  });

  it('comes in pages, the newest first, and a page never says when a card was added', async () => {
    const { person, cards: made } = await addCollector(5);
    const ids: string[] = [];
    for (let after = '', page = 0; page < 4; page += 1) {
      const query = `?limit=2${after && `&after=${after}`}`;
      const {
        cards: found,
        next,
        total,
      } = (await look(person.handle, undefined, query)).json<Collection>();
      expect(total).toBe(5);
      ids.push(...found.map(({ id }) => id));
      if (next === null) break;
      expect(next).toBe(ids.at(-1)); // an id, and no time
      after = next;
    }
    expect(ids).toEqual(made.map(({ id }) => id).toReversed());
    // The place of somebody else says nothing about which is older.
    const other = await addCollector();
    const strange = await look(person.handle, undefined, `?after=${other.card.id}`);
    expect(strange.json()).toMatchObject({ total: 5, cards: [], next: null });
  });

  it('is gone while its owner is suspended', async () => {
    const { person } = await addCollector();
    await setUser(person, { status: 'suspended' });
    expect(errorOf(await look(person.handle))).toEqual([404, 'not_found']);
    expect(errorOf(await show(person))).toEqual([403, 'account_suspended']);
    await setUser(person, { status: 'active' });
    expect((await look(person.handle)).statusCode).toBe(200);
  });
});

describe('what everybody sees of a collection', () => {
  it('never has a number, a price, a cost, a time, or a way to its owner', async () => {
    const owner = await api.addPerson({}, { displayName: 'Casey Fox', verificationLevel: 2 });
    const sellerId = await api.addSeller(owner, { plan: 'team' });
    const staff = await api.addPerson();
    await api.addStaff(sellerId, staff);
    const slab = { grader: 'PSA', certNumber: '84512277', grade: '9', serial: '4/25' } as const;
    const money = { priceCents: 7_654_321, costCents: 1_234_567 };
    const inCollectionSince = new Date('2026-03-05T12:34:56Z');
    const itemId = await api.addItem(sellerId, { ...slab, ...money, inCollectionSince });
    const forSale = { ...money, inCollectionSince, visibility: 'live' } as const;
    const listingId = await api.addItem(sellerId, forSale);
    const soon = await api.addItem(sellerId, { ...forSale, visibility: 'teaser' });
    const hidden = await api.addItem(sellerId, { ...money, visibility: 'private' });
    const originalType = 'image/jpeg';
    const front = await addPhoto(itemId, { originalType });
    await addPhoto(itemId, { kind: 'back', originalType });
    const other = await addPhoto(itemId, { kind: 'other' });
    // The card is one that only this seller has typed in.
    const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
    const cardId = item?.cardId ?? '';
    await api.db.update(cards).set({ source: 'seller', sellerId }).where(eq(cards.id, cardId));
    expect((await show(owner)).statusCode).toBe(200);

    const bystander = await api.addPerson();
    const secrets = [
      ...[owner, staff].flatMap(({ id, email, phone }) => [id, email ?? '', phone ?? '']),
      staff.handle,
      sellerId,
      cardId,
      hidden,
      other,
      '7654321',
      '1234567',
      '84512277',
      '12:34:56',
      'certNumber',
      'priceCents',
      'costCents',
      'createdAt',
      'original',
      'version',
    ];
    for (const who of [undefined, bystander, staff, owner]) {
      const { body } = await look(owner.handle, who);
      expect(findSecrets(body, secrets)).toEqual([]);
    }
    const { owner: seen, total, cards: found } = await read(owner.handle);
    expect(seen).toEqual({ handle: owner.handle, displayName: 'Casey Fox' });
    expect(total).toBe(3);
    const card = found.find(({ id }) => id === itemId);
    expect(Object.keys(card ?? {}).toSorted()).toEqual(
      'card id listingId photos sealedProduct serial slab takesOffers'.split(' '),
    );
    expect(card).toMatchObject({
      slab: { grader: 'PSA', grade: '9' },
      serial: '4/25',
      listingId: null,
    });
    expect(card?.photos.map(({ kind }) => kind)).toEqual(['front', 'back']);
    expect(card?.photos[0]?.large).toContain(front);
    expect(found.find(({ id }) => id === listingId)?.listingId).toBe(listingId);
    // Coming soon is not for sale yet.
    expect(found.find(({ id }) => id === soon)?.listingId).toBeNull();
  });

  it('does not open anything else about a card that is not for sale', async () => {
    const { person, card } = await addCollector();
    const [row] = await api.db.select().from(items).where(eq(items.id, card.id));
    for (const url of [
      `/v1/listings/${card.id}`,
      `/v1/cards/${row?.cardId}`,
      `/v1/cards/${row?.cardId}/market`,
      `/v1/sellers/${person.handle}/ratings`,
    ]) {
      expect([url, (await api.call(undefined, 'GET', url)).statusCode]).toEqual([url, 404]);
    }
    const buyer = await api.addPerson();
    const offer = { channel: 'booth', amountCents: 1_000 };
    const made = await api.call(buyer, 'POST', `/v1/items/${card.id}/offers`, offer);
    expect(errorOf(made)[0]).toBe(404);
    const thread = await api.call(buyer, 'POST', '/v1/threads', { itemId: card.id, body: 'Hi' });
    expect(errorOf(thread)[0]).toBe(404);
    const search = await api.call(undefined, 'GET', `/v1/listings?seller=${person.handle}`);
    expect(search.json()).toMatchObject({ listings: [], total: { count: 0 } });
    const follow = await api.call(buyer, 'POST', '/v1/follows', { sellerHandle: person.handle });
    expect(errorOf(follow)[0]).toBe(404);
  });

  it('is named on the page of a shop and of a card, while there is something to see', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner);
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const has = async () => [
      (await api.call(undefined, 'GET', `/v1/listings/${itemId}`)).json<{
        seller: { hasCollection: boolean };
      }>().seller.hasCollection,
      (await api.call(undefined, 'GET', `/v1/sellers/${owner.handle}/ratings`)).json<{
        hasCollection: boolean;
      }>().hasCollection,
    ];
    expect(await has()).toEqual([false, false]);
    await added(owner);
    expect(await has()).toEqual([false, false]);
    await show(owner);
    expect(await has()).toEqual([true, true]);
    await hide(owner);
    expect(await has()).toEqual([false, false]);
  });
});

describe('the collection of a shop', () => {
  it('is that of its owner: staff cannot change what is in it, or show it', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner, { plan: 'team' });
    const staff = await api.addPerson();
    await api.addStaff(sellerId, staff);
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const body = { version: 1, inCollection: true };
    expect(errorOf(await change(staff, itemId, body))).toEqual([403, 'owner_only']);
    expect((await change(owner, itemId, body)).json()).toMatchObject({ inCollection: true });
    expect((await show(owner)).statusCode).toBe(200);
    // What staff add there is in a collection of their own.
    const own = await added(staff);
    expect(own.sellerId).not.toBe(sellerId);
    expect((await read(owner.handle)).total).toBe(1);
    expect((await meOf(staff)).collection).toMatchObject({ sellerId: own.sellerId, count: 1 });
    expect((await meOf(staff)).sellers).toMatchObject([{ sellerId }]);
    expect(errorOf(await api.call(owner, 'GET', `/v1/items/${own.id}`))[0]).toBe(404);
    // Whoever works for a shop sells its cards, and not those of their own collection.
    const booth = { clientId: randomUUID(), priceCents: 500, showId: null };
    const sold = await api.call(staff, 'POST', `/v1/items/${own.id}/mark-sold`, booth);
    expect(errorOf(sold)[0]).toBe(404);
  });

  it('stays the same for a card on hold, whose owner can still take it out', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner);
    const itemId = await api.addItem(sellerId, {
      visibility: 'live',
      inCollectionSince: new Date(),
    });
    await api.holdItem(itemId);
    const out = await change(owner, itemId, { version: 1, inCollection: false });
    expect(out.json()).toMatchObject({ inCollection: false, saleState: 'reserved' });
  });

  it('counts nowhere as a shop when there is none', async () => {
    const { person } = await addCollector();
    const admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
    const ask = async <T>(url: string) => (await api.call(admin, 'GET', url)).json<T>();
    const { sellers } = await ask<{ sellers: { handle: string }[] }>('/v1/admin/sellers?show=all');
    expect(sellers.map(({ handle }) => handle)).not.toContain(person.handle);
    const user = await ask<object>(`/v1/admin/users/${person.handle}`);
    expect(user).toMatchObject({ seller: null, collection: { cards: 1 } });
    const plan = { grantedPlan: 'team' };
    const grant = await api.call(admin, 'PATCH', `/v1/admin/sellers/${person.handle}`, plan);
    expect(errorOf(grant)[0]).toBe(404);
    const showId = await api.addShow({ organizerUserId: admin.id });
    const guest = { sellerHandle: person.handle };
    const invited = await api.call(admin, 'POST', `/v1/shows/${showId}/invitations`, guest);
    expect(errorOf(invited)[0]).toBe(404);

    interface Business {
      now: { shops: number };
      period: { newShops: number };
    }
    const url = '/v1/admin/business?days=7&zone=America/Chicago';
    const before = await ask<Business>(url);
    const shops = await api.db.$count(sellerAccounts, eq(sellerAccounts.isShop, true));
    expect(before.now.shops).toBe(shops);
    await api.call(person, 'POST', '/v1/seller');
    const after = await ask<Business>(url);
    expect(after.now.shops).toBe(before.now.shops + 1);
    expect(after.period.newShops).toBe(before.period.newShops + 1);
  });
});

describe('whether everybody sees an own card in the collection', () => {
  const seen = async (who: Person, id: string) => {
    const { inCollection, isShownInCollection } = (
      await api.call(who, 'GET', `/v1/items/${id}`)
    ).json<Item>();
    return [inCollection, isShownInCollection];
  };

  it('is told to its owner and to staff, also when nobody can buy it', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner, { plan: 'team' });
    const staff = await api.addPerson();
    await api.addStaff(sellerId, staff);
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const inside = await change(owner, itemId, { version: 1, inCollection: true });
    expect(inside.json()).toMatchObject({ inCollection: true, isShownInCollection: false });
    expect(await seen(staff, itemId)).toEqual([true, false]);
    await show(owner);
    const down = await change(staff, itemId, { version: 2, visibility: 'private' });
    expect(down.json()).toMatchObject({ visibility: 'private', isShownInCollection: true });
    expect((await read(owner.handle)).total).toBe(1);
    const list = await api.call(staff, 'GET', '/v1/items');
    expect(list.json()).toMatchObject({ items: [{ id: itemId, isShownInCollection: true }] });
    const out = await change(owner, itemId, { version: 3, inCollection: false });
    expect(out.json()).toMatchObject({ inCollection: false, isShownInCollection: false });
    await change(owner, itemId, { version: 4, inCollection: true });
    await hide(owner);
    expect(await seen(owner, itemId)).toEqual([true, false]);
  });

  it('is said about each card of its own list too', async () => {
    const { person, card } = await addCollector();
    const slab = { cardId: null, grader: 'PSA', certNumber: '84512278' } as const;
    const inCollectionSince = new Date();
    const unnamed = await api.addItem(card.sellerId, { inCollectionSince, ...slab });
    const list = await api.call(person, 'GET', '/v1/me/collection');
    const shown = list
      .json<{ cards: Item[] }>()
      .cards.map(({ id, isShownInCollection }) => [id, isShownInCollection]);
    expect(Object.fromEntries(shown)).toEqual({ [card.id]: true, [unnamed]: false });
  });
});

describe('a slab that we have taken down', () => {
  let admin: Person;
  beforeAll(async () => {
    admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
  });
  const urlOf = (itemId: string) => `/v1/admin/items/${itemId}/removal`;
  async function takeDown(itemId: string): Promise<void> {
    const words = { reason: 'stolen', note: 'Its owner has written to us' };
    const removed = await api.call(admin, 'POST', urlOf(itemId), words);
    expect([removed.statusCode, removed.body]).toEqual([201, expect.any(String)]);
  }
  /** With the id of the card that is down, so that the app can say why. */
  const problemOf = (response: Response) => {
    const { error } = response.json<{ error: { code: string; details?: object[] } }>();
    return [response.statusCode, error.code, error.details];
  };
  const because = (issue: string) => [409, 'removed', [{ path: '/itemId', issue }]];
  const slabOf = (certNumber: string) => ({ slab: { grader: 'PSA', grade: '9', certNumber } });

  it('cannot come back into a collection as another card, in no way', async () => {
    const person = await api.addPerson({}, { displayName: 'Casey Fox' });
    const body = typed(slabOf('84512301'));
    const card = await added(person, body);
    const other = await added(person);
    await show(person);
    await takeDown(card.id);
    expect((await read(person.handle)).total).toBe(1);

    expect(problemOf(await add(person, body))).toEqual(because(card.id));
    const renamed = await change(person, other.id, { version: 1, ...slabOf('84512301') });
    expect(problemOf(renamed)).toEqual(because(card.id));
    // Also not after the first one got another number.
    const next = { version: 2, ...slabOf('84512302') };
    expect((await change(person, card.id, next)).statusCode).toBe(200);
    expect(problemOf(await add(person, body))).toEqual(because(card.id));
    expect(problemOf(await add(person, typed(slabOf('84512302'))))).toEqual(because(card.id));
    expect((await read(person.handle)).total).toBe(1);
    expect((await meOf(person)).collection?.count).toBe(2);
    // Everything else goes on.
    expect((await change(person, other.id, { version: 1, serial: '4/25' })).statusCode).toBe(200);
    await added(person, typed(slabOf('84512303')));
    expect((await read(person.handle)).total).toBe(2);
  });

  it('cannot be switched on in a shop, for a card that is still private there', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner);
    const slab = { grader: 'PSA', grade: '9', certNumber: '84512304' } as const;
    const itemId = await api.addItem(sellerId, { ...slab, visibility: 'live' });
    const again = await api.addItem(sellerId, slab);
    await takeDown(itemId);
    const refused = await change(owner, again, { version: 1, inCollection: true });
    expect(problemOf(refused)).toEqual(because(itemId));
    // Nobody sees it, so its owner can still correct it, as for a sale.
    const free = { version: 1, ...slabOf('84512305'), inCollection: true };
    expect((await change(owner, again, free)).statusCode).toBe(200);
  });

  it('takes a second card with its number out of what others see, until it is put back', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner);
    const inCollectionSince = new Date();
    const slab = { grader: 'PSA', grade: '9', certNumber: '84512306' } as const;
    const itemId = await api.addItem(sellerId, { ...slab, visibility: 'live' });
    const twin = await api.addItem(sellerId, { ...slab, inCollectionSince });
    const free = await api.addItem(sellerId, { inCollectionSince });
    const stranger = await api.addPerson();
    const strangers = await api.addSeller(stranger);
    await api.addItem(strangers, { ...slab, inCollectionSince });
    await show(owner);
    await show(stranger);
    const idsOf = async () => (await read(owner.handle)).cards.map(({ id }) => id);
    expect(new Set(await idsOf())).toEqual(new Set([twin, free]));

    await takeDown(itemId);
    expect(await idsOf()).toEqual([free]);
    expect((await read(stranger.handle)).total).toBe(1); // of somebody else, as for a sale
    const mine = (await api.call(owner, 'GET', `/v1/items/${twin}`)).json<Item>();
    expect(mine).toMatchObject({ inCollection: true, isShownInCollection: false });
    // Also when the one that is down gets another number.
    const next = { version: 2, ...slabOf('84512307') };
    expect((await change(owner, itemId, next)).statusCode).toBe(200);
    expect(await idsOf()).toEqual([free]);

    const back = await api.call(admin, 'DELETE', urlOf(itemId), { note: 'A mistake of ours' });
    expect([back.statusCode, back.body]).toEqual([200, expect.any(String)]);
    expect(new Set(await idsOf())).toEqual(new Set([twin, free]));
  });
});

describe('a report about a collection', () => {
  const report = (who: Person, body: object) => api.call(who, 'POST', '/v1/reports', { ...body });
  interface Case {
    now: {
      title: string | null;
      slab: { certNumber: string | null } | null;
      photos: { kind: string }[];
      priceCents: number | null;
    } | null;
    reports: { listing: Record<string, unknown> | null }[];
    decisions: string[];
  }

  it('is possible for a card and for its owner, and an admin sees what everybody saw', async () => {
    const owner = await api.addPerson();
    const certNumber = '84512299';
    const slab = { grader: 'PSA', certNumber, grade: '9' };
    const card = await added(owner, typed({ slab }));
    await addPhoto(card.id);
    await addPhoto(card.id, { kind: 'other' });
    const [reader, admin] = [
      await api.addPerson(),
      await api.addPerson({ hasSecondFactor: true }, { isAdmin: true }),
    ];
    const about = { itemId: card.id, reason: 'stolen' };
    expect(errorOf(await report(reader, about))).toEqual([404, 'not_found']); // nobody sees it yet
    expect(errorOf(await api.call(admin, 'GET', `/v1/admin/items/${card.id}`))[0]).toBe(404);
    await show(owner);
    expect(errorOf(await report(owner, about))).toEqual([409, 'own_content']);
    const sent = await report(reader, about);
    expect(sent.statusCode).toBe(201);
    const person = { handle: owner.handle, reason: 'impersonation' };
    expect((await report(reader, person)).statusCode).toBe(201);

    const open = async () => {
      const answer = await api.call(
        admin,
        'GET',
        `/v1/admin/reports/${sent.json<{ id: string }>().id}`,
      );
      expect([answer.statusCode, findSecrets(answer.body, [certNumber])]).toEqual([200, []]);
      return answer.json<Case>();
    };
    const seen = await open();
    expect(seen.now).toMatchObject({ slab: { certNumber: null }, priceCents: null });
    expect(seen.now?.title).toContain('Theo Marsh');
    expect(seen.now?.photos.map(({ kind }) => kind)).toEqual(['front']);
    expect(seen.reports[0]?.listing).toMatchObject({ card: { player: 'Theo Marsh' } });
    expect(seen.decisions).toContain('remove');
    const { cases } = (await api.call(admin, 'GET', '/v1/admin/reports')).json<{
      cases: { subject: string; title: string | null }[];
    }>();
    const titled = cases.filter(({ title }) => title?.includes('Theo Marsh'));
    expect(titled).toMatchObject([{ subject: 'item' }]);

    const look = async () => {
      const item = await api.call(admin, 'GET', `/v1/admin/items/${card.id}`);
      const user = await api.call(admin, 'GET', `/v1/admin/users/${owner.handle}`);
      const { isInCollection } = item.json<{ isInCollection?: boolean }>();
      return [isInCollection, user.json<{ collection: object | null }>().collection];
    };
    expect(await look()).toEqual([true, { cards: 1 }]);

    // They hide it before anybody has looked. The report says what it was, and the card is private again.
    await hide(owner);
    const private_ = await open();
    expect(private_.now).toMatchObject({ title: null, photos: [] });
    expect(private_.reports[0]?.listing).toMatchObject({ card: { player: 'Theo Marsh' } });
    await show(owner);

    const words = { reason: 'stolen', note: 'The owner of this card has written to us' };
    const removed = await api.call(admin, 'POST', `/v1/admin/items/${card.id}/removal`, words);
    expect([removed.statusCode, removed.body]).toEqual([201, expect.any(String)]);
    expect((await read(owner.handle)).total).toBe(0);
    expect((await look())[0]).toBe(false);
    const down = await api.call(admin, 'GET', `/v1/admin/items/${card.id}`);
    expect(down.json()).toMatchObject({
      slab: { certNumber: null },
      removal: { reason: 'stolen' },
    });
    expect(findSecrets(down.body, [certNumber])).toEqual([]);
    const mine = await api.call(owner, 'GET', `/v1/items/${card.id}`);
    expect(mine.json()).toMatchObject({ inCollection: true, removal: { canAnswer: true } });
    // Taking it back shows it again, because its owner still wants that.
    const url = `/v1/admin/items/${card.id}/removal`;
    const back = await api.call(admin, 'DELETE', url, { note: 'A mistake of ours' });
    expect([back.statusCode, back.body]).toEqual([200, expect.any(String)]);
    expect((await read(owner.handle)).total).toBe(1);
  });
});

it('puts the collections into the list for search engines, and none that is hidden', async () => {
  const [{ person }, other] = [await addCollector(), await addCollector()];
  await hide(other.person);
  const { rows } = await api.db.execute<{ handles: string[] }>(
    sql`select array(select handle from app.users where collection_shown_at is not null) as handles`,
  );
  expect(rows[0]?.handles).toContain(person.handle);
  const list = await api.call(undefined, 'GET', '/v1/sitemap');
  const { collections } = list.json<{ collections: string[] }>();
  expect(collections).toContain(person.handle);
  expect(collections).not.toContain(other.person.handle);
});
