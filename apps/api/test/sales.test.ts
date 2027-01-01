import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  auditLog,
  booths,
  items,
  offers,
  reservations,
  sales,
  sealedProducts,
  shows,
} from '@app/db';
import { findWrongListings } from '@app/db/testing';
import { photoKeys, SALE_STATES, VISIBILITIES } from '@app/domain';
import { asc, eq, inArray, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { loadAccount } from '../src/accounts.ts';
import { loadOffers } from '../src/deal-views.ts';
import { loadTitle } from '../src/deals.ts';
import { AT_BOOTH, DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

type Response = Awaited<ReturnType<TestApi['call']>>;
interface SaleBody {
  id: string;
  you: string;
  item: { id: string; title: string | null; photo: string | null };
  other: { handle: string; displayName: string } | null;
  priceCents: number;
  soldAt: string;
  show: { id: string; name: string } | null;
  offerId: string | null;
  heldFor: { handle: string; displayName: string; threadId: string | null } | null;
}
const saleOf = (response: Response) => response.json<SaleBody>();
const errorOf = (response: Response) => {
  const { error } = response.json<{
    error: { code: string; details?: { path: string; issue: string }[] };
  }>();
  return [response.statusCode, error.code, ...(error.details ?? []).map((one) => one.issue)];
};
const ALREADY_SOLD = [409, 'already_sold'];
const NOT_FOUND = [404, 'not_found'];

async function addShop(plan: 'free' | 'team' = 'team') {
  const owner = await api.addPerson({}, { displayName: 'The Shop' });
  const staff = await api.addPerson({}, { displayName: 'Secret Staff' });
  const sellerId = await api.addSeller(owner, { plan });
  await api.addStaff(sellerId, staff);
  return { owner, staff, sellerId };
}
const sell = (who: Person, itemId: string, body: Record<string, unknown> = {}) =>
  api.call(who, 'POST', `/v1/items/${itemId}/mark-sold`, {
    clientId: randomUUID(),
    priceCents: 1_000,
    showId: null,
    ...body,
  });
async function list(who: Person, query: string) {
  const response = await api.call(who, 'GET', `/v1/sales?${query}`);
  expect(response.statusCode).toBe(200);
  return response.json<{ sales: SaleBody[]; next: string | null }>();
}

const itemNow = async (itemId: string) => {
  const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
  if (item === undefined) throw new Error('No item');
  return { saleState: item.saleState, visibility: item.visibility, version: item.version };
};
const salesNow = (itemId: string) => api.db.select().from(sales).where(eq(sales.itemId, itemId));
const auditOf = async (entityId: string) =>
  api.db
    .select({
      actorId: auditLog.actorId,
      action: auditLog.action,
      before: auditLog.before,
      after: auditLog.after,
    })
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(asc(auditLog.createdAt));
async function offerOf(holdId: string): Promise<string> {
  const [hold] = await api.db.select().from(reservations).where(eq(reservations.id, holdId));
  if (hold === undefined) throw new Error('No hold');
  return hold.offerId;
}
async function lookAtOffer(person: Person, offerId: string) {
  const account = await loadAccount(api.db, person.id);
  if (account === undefined) throw new Error('No account');
  const views = { db: api.db, storage: api.photoStorage, onUnavailable: () => {} };
  return (await loadOffers(views, account, [offerId]))[0];
}
/** So that the item has a front to show. */
async function addFront(itemId: string): Promise<void> {
  const keys = photoKeys(await api.addPhoto(itemId), 1);
  const file = { body: Buffer.from(''), contentType: 'image/webp', createdAt: new Date() };
  for (const key of [keys.large, keys.thumbnail]) api.storage.files.set(key, file);
}
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

describe('marking an item as sold', () => {
  it('stores what was paid and tells the seller', async () => {
    const { owner, staff, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId, {
      visibility: 'live',
      priceCents: 5_000,
      costCents: 77_777,
    });
    await addFront(itemId);
    const showId = await api.addShow({ name: 'Dallas Card Show' });
    await api.addBooth(showId, sellerId);
    const before = Date.now();
    const response = await sell(staff, itemId, { priceCents: 4_200, showId });
    expect(response.statusCode).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    const sale = saleOf(response);
    expect(sale).toEqual({
      id: sale.id,
      you: 'seller',
      item: {
        id: itemId,
        title: '2024 Topps Chrome Shohei Ohtani #1',
        photo: expect.stringMatching(/^http/) as string,
        photoCut: null,
      },
      other: null,
      channel: 'booth',
      state: 'completed',
      paymentState: 'none',
      dueAt: null,
      isYourTurn: false,
      dispute: null,
      endedBecause: null,
      priceCents: 4_200,
      currency: 'USD',
      shippingPaidBy: null,
      shippingCents: 0,
      chargedCents: 4_200,
      fees: null, // only the owner sees them
      soldAt: sale.soldAt,
      show: { id: showId, name: 'Dallas Card Show' },
      offerId: null,
      soldBy: { handle: staff.handle, displayName: 'Secret Staff' },
      heldFor: null,
    });
    expect(Date.parse(sale.soldAt)).toBeGreaterThanOrEqual(before);
    expect(await itemNow(itemId)).toEqual({
      saleState: 'completed',
      visibility: 'live',
      version: 2,
    });
    expect(await auditOf(itemId)).toEqual([
      {
        actorId: staff.id,
        action: 'item.sold',
        before: { saleState: 'available' },
        after: { saleState: 'completed', saleId: sale.id, priceCents: 4_200, showId },
      },
    ]);
    // Costs are not in it, also not for the owner.
    expect(await list(owner, 'as=seller')).toMatchObject({ sales: [{ id: sale.id }], next: null });
  });

  it('works for what is available or reserved, and for nothing else', async () => {
    const { owner, sellerId } = await addShop();
    const outcomes: Record<string, unknown> = {};
    for (const saleState of SALE_STATES) {
      const itemId = await api.addItem(sellerId, { saleState });
      const { statusCode } = await sell(owner, itemId);
      const after = await itemNow(itemId);
      outcomes[saleState] = [statusCode, after.saleState, after.version];
      expect(await salesNow(itemId)).toHaveLength(statusCode === 201 ? 1 : 0);
    }
    const refused = SALE_STATES.map((state) => [state, [409, state, 1]] as const);
    const sold = [201, 'completed', 2];
    expect(outcomes).toEqual({
      ...Object.fromEntries(refused),
      available: sold,
      reserved: sold,
    });
  });

  it.each(VISIBILITIES)('works for every visibility, and keeps it: %s', async (visibility) => {
    const { staff, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId, { visibility });
    expect((await sell(staff, itemId)).statusCode).toBe(201);
    expect(await itemNow(itemId)).toEqual({ saleState: 'completed', visibility, version: 2 });
  });

  it('refuses a second sale and names the first', async () => {
    const { owner, staff, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId);
    const { id } = saleOf(await sell(owner, itemId));
    expect(errorOf(await sell(staff, itemId))).toEqual([...ALREADY_SOLD, id]);
  });

  // The founder has decided that a booth sale cannot be taken back (Q35).
  it('is final', async () => {
    const { owner, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live', priceCents: 5_000 });
    const { id } = saleOf(await sell(owner, itemId, { priceCents: 700 }));
    const now = { saleState: 'completed', visibility: 'live', version: 2 };
    const change = { version: 2, priceCents: 100 };
    const item = `/v1/items/${itemId}`;
    const bulk = await api.call(owner, 'POST', '/v1/items/bulk', {
      itemIds: [itemId],
      visibility: 'private',
    });
    expect(bulk.json()).toMatchObject({ refused: [{ itemId, reason: 'not_available' }] });
    expect(errorOf(await api.call(owner, 'PATCH', item, change))).toEqual([409, 'not_available']);
    expect(errorOf(await api.call(owner, 'DELETE', item))).toEqual([409, 'not_available']);
    expect((await api.call(owner, 'DELETE', `/v1/sales/${id}`)).statusCode).toBe(404);
    expect(await itemNow(itemId)).toEqual(now);
    expect(await salesNow(itemId)).toMatchObject([{ id, priceCents: 700 }]);
  });

  it('knows a scanned slab whose card nobody has named', async () => {
    const { owner, sellerId } = await addShop();
    const slab = { cardId: null, grader: 'PSA', certNumber: '84512277' } as const;
    const itemId = await api.addItem(sellerId, slab);
    const response = await sell(owner, itemId);
    expect([response.statusCode, saleOf(response).item.title]).toEqual([201, null]);
    expect(response.body).not.toContain('84512277');
  });

  it('uses the words of an offer or a conversation for the item', async () => {
    const { owner, sellerId } = await addShop();
    const boxId = randomUUID();
    await api.db.insert(sealedProducts).values({
      id: boxId,
      sport: 'baseball',
      brand: 'Topps',
      year: '2024',
      name: 'Series 1',
      boxType: 'hobby_box',
      searchWords: [],
      source: 'test',
    });
    const itemIds = [
      await api.addItem(sellerId, { serial: '12/99' }),
      await api.addItem(sellerId, { grader: 'PSA', grade: '10', certNumber: '1', serial: '/5' }),
      await api.addItem(sellerId, { cardId: null, sealedProductId: boxId }),
    ];
    for (const itemId of itemIds) {
      const { title } = saleOf(await sell(owner, itemId)).item;
      expect(title).toBe(await loadTitle(api.db, itemId));
      expect(title).toMatch(/^2024 Topps/);
    }
  });

  it.each([
    ['without a price', { priceCents: undefined }],
    ['with a price below 0', { priceCents: -1 }],
    ['with half a cent', { priceCents: 0.5 }],
    ['without a show or null', { showId: undefined }],
    ['without an id of the phone', { clientId: undefined }],
    ['with a time that is none', { soldAt: '2026-02-30T10:00:00Z' }],
    ['with a time without a zone', { soldAt: '2026-02-20T10:00:00' }],
    ['with something else', { buyer: 'someone' }],
  ])('is refused %s', async (_name, body) => {
    const { owner, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId);
    expect(errorOf(await sell(owner, itemId, body)).slice(0, 2)).toEqual([400, 'invalid_request']);
    expect(await salesNow(itemId)).toEqual([]);
  });

  it('is possible for 0', async () => {
    const { owner, sellerId } = await addShop();
    const response = await sell(owner, await api.addItem(sellerId), { priceCents: 0 });
    expect([response.statusCode, saleOf(response).priceCents]).toEqual([201, 0]);
  });

  it('is only for the people of this seller', async () => {
    const [{ sellerId }, other] = [await addShop(), await addShop()];
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    expect(errorOf(await sell(other.owner, itemId))).toEqual(NOT_FOUND);
    expect(errorOf(await sell(other.owner, randomUUID()))).toEqual(NOT_FOUND);
    expect(await itemNow(itemId)).toMatchObject({ saleState: 'available', version: 1 });
  });
});

describe('an item that is on hold', () => {
  async function addHeld(values: Partial<typeof reservations.$inferInsert> = {}) {
    const shop = await addShop();
    const [holder, other] = [
      await api.addPerson({}, { displayName: 'The Holder' }),
      await api.addPerson({}, { displayName: 'Another Buyer' }),
    ];
    const itemId = await api.addItem(shop.sellerId, { visibility: 'live', priceCents: 5_000 });
    const holdId = await api.holdItem(itemId, { buyerId: holder.id, ...values });
    return { ...shop, holder, other, itemId, offerId: await offerOf(holdId) };
  }

  it('can be sold to someone else, and the holder learns only that', async () => {
    const { owner, holder, itemId, offerId } = await addHeld();
    const response = await sell(owner, itemId, { priceCents: 6_543 });
    expect(response.statusCode).toBe(201);
    const heldFor = { handle: holder.handle, displayName: 'The Holder', threadId: null };
    expect(saleOf(response)).toMatchObject({ heldFor, other: null, offerId: null });

    const view = await lookAtOffer(holder, offerId);
    expect(view).toMatchObject({
      status: 'accepted',
      hold: { isActive: false, endedBecause: 'sold_to_other' },
      itemId: null,
      photo: null,
    });
    expect(JSON.stringify(view)).not.toContain(':6543'); // not a part of a random id
    expect(await list(holder, 'as=buyer')).toEqual({ sales: [], next: null });
  });

  it('names the conversation with whoever had it on hold, so that the seller can tell them', async () => {
    const { owner, holder, other, itemId } = await addHeld();
    await api.call(other, 'POST', '/v1/threads', { itemId, body: 'Still there?' });
    const thread = await api.call(holder, 'POST', '/v1/threads', { itemId, body: 'On my way' });
    const { id } = thread.json<{ thread: { id: string } }>().thread;
    expect(saleOf(await sell(owner, itemId)).heldFor?.threadId).toBe(id);
  });

  it('is bought by a buyer who came late, whatever became of the hold', async () => {
    const { owner, holder, itemId, offerId } = await addHeld({ expiresAt: daysAgo(1) });
    expect(await lookAtOffer(holder, offerId)).toMatchObject({ sale: null });
    const { id } = saleOf(await sell(owner, itemId, { offerId }));
    for (const who of [owner, holder]) {
      const sale = { id, state: 'completed', paymentState: 'none', payBy: null, problem: null };
      const seen = { sale, hold: { endedBecause: 'expired' } };
      expect(await lookAtOffer(who, offerId)).toMatchObject(seen);
    }
  });

  it('can be sold to a second buyer whose offer was accepted before', async () => {
    const { owner, holder, other, itemId } = await addHeld();
    const old = await api.addOffer(itemId, { buyerId: other.id, status: 'accepted' });
    const response = await sell(owner, itemId, { offerId: old, priceCents: 6_543 });
    expect(saleOf(response)).toMatchObject({
      heldFor: { handle: holder.handle },
      other: { handle: other.handle, displayName: 'Another Buyer' },
    });
    const { sales: bought } = await list(other, 'as=buyer');
    expect(bought).toMatchObject([{ priceCents: 6_543, you: 'buyer' }]);
    expect(await list(holder, 'as=buyer')).toEqual({ sales: [], next: null });
  });

  it.each([
    ['during the hold', {}, 'sold'],
    ['after the hold is over', { expiresAt: daysAgo(0.01) }, 'expired'],
  ])('is sold to the holder %s', async (_name, values, endedBecause) => {
    const { owner, holder, itemId, offerId } = await addHeld(values);
    const response = await sell(owner, itemId, { offerId, priceCents: 900 });
    expect(response.statusCode).toBe(201);
    expect(saleOf(response)).toMatchObject({
      other: { handle: holder.handle, displayName: 'The Holder' },
      offerId,
      heldFor: null,
    });
    expect(await lookAtOffer(holder, offerId)).toMatchObject({
      hold: { isActive: false, endedBecause },
      itemId, // they bought it
    });
  });

  it('is not held any more when nobody has written it down yet', async () => {
    const { owner, itemId } = await addHeld({ expiresAt: daysAgo(0.01) });
    expect(saleOf(await sell(owner, itemId))).toMatchObject({ heldFor: null });
  });

  it('says who held it when the phone sends the sale again', async () => {
    const { owner, holder, itemId } = await addHeld();
    const clientId = randomUUID();
    const [first, second] = [
      await sell(owner, itemId, { clientId }),
      await sell(owner, itemId, { clientId }),
    ];
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(saleOf(second).heldFor?.handle).toBe(holder.handle);
  });

  it('closes the open offers of everyone', async () => {
    const { owner, sellerId } = await addShop();
    const buyer = await api.addPerson();
    const itemId = await api.addItem(sellerId, { visibility: 'live', priceCents: 5_000 });
    const open = [await api.addOffer(itemId, { buyerId: buyer.id }), await api.addOffer(itemId)];
    const declined = await api.addOffer(itemId, { status: 'declined' });
    await sell(owner, itemId);
    const rows = await api.db
      .select({ status: offers.status, because: offers.expiredBecause })
      .from(offers)
      .where(inArray(offers.id, open));
    expect(rows).toEqual(open.map(() => ({ status: 'expired', because: 'sold' })));
    expect(await lookAtOffer(buyer, open[0] ?? '')).toMatchObject({ itemId: null });
    const [kept] = await api.db.select().from(offers).where(eq(offers.id, declined));
    expect(kept?.status).toBe('declined');
  });

  it('needs an accepted offer for this item to name a buyer', async () => {
    const { owner, sellerId, itemId, offerId } = await addHeld();
    const otherItem = await api.addItem(sellerId);
    const open = await api.addOffer(otherItem);
    const NO_OFFER = [409, 'no_such_offer'];
    expect(errorOf(await sell(owner, otherItem, { offerId }))).toEqual(NO_OFFER);
    expect(errorOf(await sell(owner, otherItem, { offerId: open }))).toEqual(NO_OFFER);
    expect(errorOf(await sell(owner, itemId, { offerId: randomUUID() }))).toEqual(NO_OFFER);
    expect(await itemNow(itemId)).toMatchObject({ saleState: 'reserved' });
    expect(await itemNow(otherItem)).toMatchObject({ saleState: 'available' });
  });
});

describe('a sale that reaches us late', () => {
  it('keeps its time and its show, also when the show is over', async () => {
    const { owner, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId);
    const showId = await api.addShow({ startsAt: daysAgo(8), endsAt: daysAgo(6) });
    await api.addBooth(showId, sellerId, { status: 'confirmed' });
    const soldAt = daysAgo(7).toISOString();
    const response = await sell(owner, itemId, { showId, soldAt });
    expect(response.statusCode).toBe(201);
    expect(saleOf(response)).toMatchObject({ soldAt, show: { id: showId } });
  });

  it('can have the zone of the phone in its time', async () => {
    const { owner, sellerId } = await addShop();
    const hour = 60 * 60 * 1_000;
    const time = new Date(Math.floor(daysAgo(10).getTime() / hour) * hour);
    const inUtc = time.toISOString().slice(0, 19);
    const inChicago = new Date(time.getTime() - 5 * hour).toISOString().slice(0, 19);
    for (const soldAt of [`${inUtc}Z`, `${inUtc}.000999Z`, `${inChicago}-05:00`]) {
      const response = await sell(owner, await api.addItem(sellerId), { soldAt });
      expect(saleOf(response).soldAt).toBe(time.toISOString());
    }
  });

  it('counts as now when the clock of the phone is ahead', async () => {
    const { owner, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId);
    const response = await sell(owner, itemId, { soldAt: '9999-12-31T23:59:59Z' });
    expect(Math.abs(Date.parse(saleOf(response).soldAt) - Date.now())).toBeLessThan(60_000);
  });

  it('is refused when it is so old that the year is probably wrong', async () => {
    const { owner, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId);
    const most = businessConfig.boothSaleMostDaysAgo;
    for (const soldAt of [daysAgo(most + 1).toISOString(), '0001-01-01T00:00:00Z']) {
      const refused = await sell(owner, itemId, { soldAt });
      expect(errorOf(refused)).toEqual([400, 'invalid_request', 'too_old']);
    }
    const soldAt = daysAgo(most - 1).toISOString();
    expect((await sell(owner, itemId, { soldAt })).statusCode).toBe(201);
  });

  it('is saved once, whatever happened since', async () => {
    const { staff, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const showId = await api.addShow();
    const boothId = await api.addBooth(showId, sellerId);
    const body = { clientId: randomUUID(), showId };
    const first = saleOf(await sell(staff, itemId, body));
    const again = async (id = itemId, clientId: string = body.clientId) => {
      const response = await sell(staff, id, { ...body, clientId, priceCents: 1 });
      expect(response.statusCode).toBe(200);
      return saleOf(response);
    };
    expect(await again()).toEqual(first);

    await api.db.delete(booths).where(eq(booths.id, boothId));
    await api.db.update(shows).set({ cancelledAt: new Date() }).where(eq(shows.id, showId));
    expect(await again()).toEqual(first);
    expect(await again(itemId.toUpperCase(), body.clientId.toUpperCase())).toMatchObject({
      id: first.id,
    });
    expect(await itemNow(itemId)).toEqual({
      saleState: 'completed',
      visibility: 'live',
      version: 2,
    });
    expect(await salesNow(itemId)).toHaveLength(1);
  });

  it('with the id of another item is another sale', async () => {
    const { owner, sellerId } = await addShop();
    const clientId = randomUUID();
    const ids = [await api.addItem(sellerId), await api.addItem(sellerId)];
    const [one, two] = [
      await sell(owner, ids[0] ?? '', { clientId }),
      await sell(owner, ids[1] ?? '', { clientId }),
    ];
    expect([one.statusCode, two.statusCode]).toEqual([201, 201]);
    expect(saleOf(one).id).not.toBe(saleOf(two).id);
  });
});

describe('the show of a sale', () => {
  it('can be any, also when the seller has left it or it was cancelled before the phone sent this', async () => {
    const { owner, sellerId } = await addShop();
    const showId = await api.addShow({ startsAt: daysAgo(1), endsAt: daysAgo(-1) });
    const boothId = await api.addBooth(showId, sellerId, { status: 'confirmed' });
    expect((await api.call(owner, 'DELETE', `/v1/booths/${boothId}`)).statusCode).toBe(204);
    const cancelled = await api.addShow({ cancelledAt: new Date() });
    for (const id of [showId, cancelled]) {
      const response = await sell(owner, await api.addItem(sellerId), { showId: id });
      expect([response.statusCode, saleOf(response).show?.id]).toEqual([201, id]);
    }
  });

  it('is not one that nobody knows', async () => {
    const { owner, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId);
    const response = await sell(owner, itemId, { showId: randomUUID() });
    expect(errorOf(response)).toEqual([409, 'no_such_show']);
    expect(await itemNow(itemId)).toMatchObject({ saleState: 'available', version: 1 });
  });
});

describe('the list of sales', () => {
  it('shows each side the other one', async () => {
    const { owner, staff, sellerId } = await addShop();
    const buyer = await api.addPerson({}, { displayName: 'The Buyer' });
    const itemId = await api.addItem(sellerId, { visibility: 'private', costCents: 77_777 });
    await addFront(itemId);
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id, status: 'accepted' });
    const { id } = saleOf(await sell(staff, itemId, { offerId, priceCents: 900 }));

    const shared = {
      id,
      priceCents: 900,
      offerId,
      show: null,
      item: { id: itemId, photo: expect.stringMatching(/^http/) as string },
    };
    const bought = await list(buyer, 'as=buyer');
    expect(bought.sales).toMatchObject([
      {
        ...shared,
        you: 'buyer',
        other: { handle: owner.handle, displayName: 'The Shop' },
        soldBy: null,
      },
    ]);
    for (const who of [owner, staff]) {
      const sold = await list(who, 'as=seller');
      expect(sold.sales).toMatchObject([
        {
          ...shared,
          you: 'seller',
          other: { handle: buyer.handle, displayName: 'The Buyer' },
          soldBy: { handle: staff.handle, displayName: 'Secret Staff' },
        },
      ]);
      expect(JSON.stringify(sold)).not.toMatch(/:77777|cost|profit/i);
    }
    const seen = JSON.stringify(bought);
    for (const secret of [':77777', 'cost', staff.id, staff.handle, 'Secret Staff', sellerId]) {
      expect(seen).not.toContain(secret);
    }
    // Nobody else sees it, whatever they ask for.
    const stranger = await addShop();
    expect(await list(stranger.owner, 'as=seller')).toEqual({ sales: [], next: null });
    expect(await list(stranger.owner, 'as=buyer')).toEqual({ sales: [], next: null });
    expect(await list(owner, 'as=buyer')).toEqual({ sales: [], next: null });
    const theirs = `/v1/sales?as=seller&sellerId=${sellerId}`;
    expect(errorOf(await api.call(stranger.owner, 'GET', theirs))).toEqual(NOT_FOUND);
    expect(errorOf(await api.call(buyer, 'GET', '/v1/sales?as=seller'))).toEqual(NOT_FOUND);
  });

  it('comes in pages, the newest first, and none is missing or there twice', async () => {
    const { owner, sellerId } = await addShop();
    const cardId = await api.addCard();
    const [now, later] = [daysAgo(1), daysAgo(0.5)];
    const rows = await api.db
      .insert(items)
      .values(
        Array.from({ length: 7 }, () => ({ sellerId, cardId, saleState: 'completed' as const })),
      )
      .returning({ id: items.id });
    const added = rows.map(({ id: itemId }, index) => ({
      id: randomUUID(),
      ...AT_BOOTH,
      itemId,
      sellerId,
      soldBy: owner.id,
      priceCents: index,
      soldAt: index < 5 ? now : later, // five at the same moment
    }));
    await api.db.insert(sales).values(added);
    const ids: string[] = [];
    let after = '';
    for (let page = 0; page < 4; page += 1) {
      const { sales: found, next } = await list(owner, `as=seller&limit=2${after}`);
      expect(found).toHaveLength(page < 3 ? 2 : 1);
      expect(next === null).toBe(page === 3);
      ids.push(...found.map((sale) => sale.id));
      after = `&after=${next}`;
    }
    const expected = added
      .toSorted((a, b) => b.soldAt.getTime() - a.soldAt.getTime() || (a.id < b.id ? 1 : -1))
      .map((sale) => sale.id);
    expect(ids).toEqual(expected);
  });

  it('can be of one show, and asks which seller when there are several', async () => {
    const [{ owner, sellerId }, other] = [await addShop(), await addShop()];
    await api.addStaff(other.sellerId, owner);
    const showId = await api.addShow();
    await api.addBooth(showId, sellerId);
    const there = saleOf(await sell(owner, await api.addItem(sellerId), { showId }));
    const elsewhere = saleOf(await sell(owner, await api.addItem(sellerId)));
    const theirs = saleOf(await sell(owner, await api.addItem(other.sellerId)));
    const idsOf = async (query: string) =>
      (await list(owner, `as=seller&${query}`)).sales.map((sale) => sale.id);
    expect(await idsOf(`sellerId=${sellerId}`)).toEqual([elsewhere.id, there.id]);
    expect(await idsOf(`sellerId=${sellerId}&showId=${showId}`)).toEqual([there.id]);
    expect(await idsOf(`sellerId=${other.sellerId}`)).toEqual([theirs.id]);
    expect(errorOf(await api.call(owner, 'GET', '/v1/sales?as=seller'))).toEqual([
      400,
      'seller_required',
    ]);
  });

  it.each([
    '',
    'as=admin',
    'as=buyer&sellerId=00000000-0000-4000-8000-000000000000',
    'as=buyer&limit=101',
    'as=buyer&after=x',
    `as=buyer&after=${Buffer.from("1|'; select 1").toString('base64url')}`,
    'as=buyer&cost=1',
  ])('refuses ?%s', async (query) => {
    const person = await api.addPerson();
    const response = await api.call(person, 'GET', `/v1/sales?${query}`);
    expect(errorOf(response).slice(0, 2)).toEqual([400, 'invalid_request']);
  });
});

it('hides an item from everyone once it is sold', async () => {
  const { owner, sellerId } = await addShop();
  const cardId = await api.addCard({ player: 'Quentin Findme' });
  const itemId = await api.addItem(sellerId, { cardId, visibility: 'live', priceCents: 5_000 });
  const showId = await api.addShow();
  const boothId = await api.addBooth(showId, sellerId);
  const seen = async () => {
    const get = async (url: string) => (await api.call(undefined, 'GET', url)).body;
    const searches = await Promise.all(
      ['q=findme', `showId=${showId}`, `boothId=${boothId}`, `seller=${owner.handle}`].map(
        async (query) => (await get(`/v1/listings?${query}`)).includes(itemId),
      ),
    );
    const page = (await api.call(undefined, 'GET', `/v1/listings/${itemId}`)).statusCode === 200;
    const { itemCount } = JSON.parse(await get(`/v1/booths/${boothId}`)) as { itemCount: number };
    return [...searches, page, itemCount === 1];
  };
  const everywhere = Array.from({ length: 6 }, () => true);
  expect(await seen()).toEqual(everywhere);
  await sell(owner, itemId);
  expect(await seen()).toEqual(everywhere.map(() => false));
  expect(await findWrongListings(api.database)).toEqual([]);
});

it('never writes a name into the audit log', async () => {
  const names = ['The Shop', 'Secret Staff', 'The Holder', 'The Buyer', 'Another Buyer'];
  for (const name of names) {
    const found = await api.database.query(
      `select action from app.audit_log where (before::text || after::text) like $1`,
      [`%${name}%`],
    );
    expect(found).toEqual([]);
  }
  expect(await api.db.$count(auditLog, like(auditLog.action, 'item.s%'))).toBeGreaterThan(10);
  expect(api.reportError).not.toHaveBeenCalled();
});
