import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  auditLog,
  bids,
  items,
  notices,
  notifications,
  offers,
  ratings,
  reports,
  sales,
  users,
} from '@app/db';
import { findWrongListings } from '@app/db/testing';
import { and, eq, or, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { lockSeller } from '../src/items.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, dealTools, errorOf, NUMBER, times } from './test-deals.ts';

const { moderation } = businessConfig;
let api: TestApi;
let deals: ReturnType<typeof dealTools>;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { connections: 12 });
  deals = dealTools(api);
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(() => api.close());

const WORDS = { reason: 'fake', note: 'The label is not real' };
const SLAB = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;
const removal = (itemId: string) => `/v1/admin/items/${itemId}/removal`;
const remove = (itemId: string, body: Record<string, unknown> = WORDS, who = admin) =>
  api.call(who, 'POST', removal(itemId), body);
const putBack = (itemId: string, note = 'It is real', who = admin) =>
  api.call(who, 'DELETE', removal(itemId), { note });
const change = (who: Person, itemId: string, body: Record<string, unknown>) =>
  api.call(who, 'PATCH', `/v1/items/${itemId}`, body);
const answer = (who: Person, noticeId: string, text = 'It is real, I have the receipt') =>
  api.call(who, 'POST', `/v1/me/notices/${noticeId}/answer`, { text });
const decide = (noticeId: string, decision: string, note = 'We have looked again', who = admin) =>
  api.call(who, 'POST', `/v1/admin/notices/${noticeId}/decision`, { decision, note });

interface NoticeBody {
  id: string;
  kind: string;
  canAnswer: boolean;
  item: { id: string; title: string } | null;
  outcome: { kept: boolean; note: string | null } | null;
}
const noticesOf = async (who: Person) =>
  (await api.call(who, 'GET', '/v1/me/notices')).json<{ notices: NoticeBody[] }>().notices;
interface ItemBody {
  version: number;
  visibility: string;
  saleState: string;
  removal: { noticeId: string; canAnswer: boolean } | null;
}
const itemOf = async (who: Person, itemId: string) =>
  (await api.call(who, 'GET', `/v1/items/${itemId}`)).json<ItemBody>();
const rowOf = async (itemId: string) => {
  const [row] = await api.db.select().from(items).where(eq(items.id, itemId));
  if (row === undefined) throw new Error('No item');
  return row;
};
/** How often the person was told about a notice since they have read their news. */
const newsAbout = async (noticeId: string) => {
  const isIt = and(eq(notifications.kind, 'notice'), eq(notifications.refId, noticeId));
  return (await api.db.select().from(notifications).where(isIt)).map(({ count }) => count);
};
const offerOf = async (offerId: string) => {
  const [offer] = await api.db.select().from(offers).where(eq(offers.id, offerId));
  return [offer?.status, offer?.expiredBecause];
};

async function createShop() {
  const [owner, staff] = [await api.addPerson(), await api.addPerson()];
  const sellerId = await api.addSeller(owner, { plan: 'team' });
  await api.addStaff(sellerId, staff);
  return { owner, staff, sellerId };
}
/** Whose items are at a show that is on. */
async function createStand() {
  const shop = await createShop();
  const [startsAt, endsAt] = [new Date(Date.now() - DAY / 24), new Date(Date.now() + DAY / 24)];
  const showId = await api.addShow({ startsAt, endsAt });
  return { ...shop, showId, boothId: await api.addBooth(showId, shop.sellerId) };
}

describe('an item that is taken down', () => {
  it('is in no public answer from that moment on, and its offers are closed', async () => {
    const { owner, sellerId, showId, boothId } = await createStand();
    const cardId = await api.addCard({ source: 'seller', player: 'Zebedee Quokka' });
    const values = { visibility: 'live', priceCents: 5_000, cardId, ...SLAB } as const;
    const itemId = await api.addItem(sellerId, values);
    await api.addPhoto(itemId);
    const offerId = await api.addOffer(itemId);
    const places = [
      `/v1/listings/${itemId}`,
      '/v1/listings?limit=100',
      '/v1/listings?q=zebedee',
      `/v1/listings?seller=${owner.handle}`,
      `/v1/listings?showId=${showId}`,
      `/v1/listings?boothId=${boothId}`,
      `/v1/cards/${cardId}`,
      '/v1/cards?q=zebedee',
    ];
    const isIn = async (url: string) =>
      (await api.call(undefined, 'GET', url)).body.includes('Zebedee Quokka');
    for (const url of places) expect([url, await isIn(url)]).toEqual([url, true]);

    const removed = await remove(itemId);
    expect([codeOf(removed), removed.headers['cache-control']]).toEqual(['201', 'no-store']);
    expect(removed.json()).toMatchObject({ visibility: 'private', removal: WORDS });
    for (const url of places) expect([url, await isIn(url)]).toEqual([url, false]);
    expect(await offerOf(offerId)).toEqual(['expired', 'unavailable']);
    const count = await api.call(undefined, 'GET', `/v1/listings?seller=${owner.handle}`);
    expect(count.json()).toMatchObject({ total: { count: 0 } });
    expect(
      codeOf(
        await deals.post(admin, `/items/${itemId}/offers`, {
          channel: 'booth',
          amountCents: 100,
        }),
      ),
    ).toBe('404 not_found');
  });

  it('stays with the seller, who can correct it and neither publish nor delete it', async () => {
    const { owner, staff, sellerId } = await createShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const other = await api.addItem(sellerId);
    await remove(itemId);
    const { noticeId = '' } = (await itemOf(owner, itemId)).removal ?? {};
    const at = expect.any(String) as string;
    expect((await itemOf(owner, itemId)).removal).toEqual({
      ...WORDS,
      noticeId,
      at,
      canAnswer: true,
    });
    // Only the owner answers. The staff read why.
    expect((await itemOf(staff, itemId)).removal).toMatchObject({ ...WORDS, canAnswer: false });
    const list = (await api.call(owner, 'GET', '/v1/items')).json<{ items: ItemBody[] }>().items;
    expect(list.filter((item) => item.removal !== null)).toHaveLength(1);

    for (const who of [owner, staff]) {
      const { version } = await itemOf(who, itemId);
      for (const visibility of ['teaser', 'next_show', 'live']) {
        const body = { version, visibility };
        expect(codeOf(await change(who, itemId, body))).toBe('409 removed');
        const bulk = { itemIds: [itemId, other], visibility };
        expect((await api.call(who, 'POST', '/v1/items/bulk', bulk)).json()).toEqual({
          done: [other],
          refused: [{ itemId, reason: 'removed' }],
        });
      }
      expect(codeOf(await api.call(who, 'DELETE', `/v1/items/${itemId}`))).toBe('409 removed');
      expect(codeOf(await change(who, itemId, { version, priceCents: 700 }))).toBe('200');
    }
    // The form that was open while it was taken down is out of date.
    expect(codeOf(await change(owner, itemId, { version: 1, priceCents: 1 }))).toBe(
      '409 version_conflict',
    );
  });

  it('cannot come back as another item of the seller with the same certificate', async () => {
    const { owner, sellerId } = await createShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live', ...SLAB });
    await remove(itemId);
    const csv =
      'Sport,Brand,Year,Set,Player,Grader,Cert,Grade\n' +
      'Golf,Upper Deck,2001,Golf,Tiger Woods,PSA,84512277,9';
    expect(codeOf(await api.call(owner, 'POST', '/v1/items/import', csv))).toBe('200');
    const twin = (await api.db.select().from(items).where(eq(items.sellerId, sellerId))).find(
      ({ id }) => id !== itemId,
    );
    const twinId = twin?.id ?? '';
    expect(twin).toMatchObject({ removedAt: null, ...SLAB });
    const publish = () =>
      api.call(owner, 'POST', '/v1/items/bulk', { itemIds: [twinId], visibility: 'next_show' });
    // The answer names the one that is down, because this one has no removal to show.
    const refused = { itemId: twinId, reason: 'removed', removedItemId: itemId };
    const REFUSED = { done: [], refused: [refused] };
    expect((await publish()).json()).toEqual(REFUSED);
    const one = { version: 1, visibility: 'next_show' };
    const becauseOf = async (id: string, body: Record<string, unknown>) => {
      const response = await change(owner, id, body);
      expect(codeOf(response)).toBe('409 removed');
      return errorOf(response).details;
    };
    const OTHER = [{ path: '/itemId', issue: itemId }];
    expect(await becauseOf(twinId, one)).toEqual(OTHER);
    expect(await itemOf(owner, twinId)).toMatchObject({ removal: null });
    expect(await itemOf(owner, itemId)).toMatchObject({ removal: WORDS });
    expect(await becauseOf(itemId, { ...one, version: 2 })).toBeUndefined();
    // Nor in one request with the number, when the item had another one before.
    const third = await api.addItem(sellerId, { ...SLAB, certNumber: '11111111' });
    const slab = { grader: 'PSA', certNumber: '84512277', grade: '9' };
    expect(await becauseOf(third, { ...one, slab })).toEqual(OTHER);
    expect(codeOf(await change(owner, third, one))).toBe('200');
    // The one that is down can be corrected, but that does not free the number.
    const corrected = { ...slab, certNumber: '22222222' };
    expect(codeOf(await change(owner, itemId, { version: 2, slab: corrected }))).toBe('200');
    expect((await publish()).json()).toEqual(REFUSED);
    const fourth = await api.addItem(sellerId, { ...SLAB, certNumber: '22222222' });
    expect(await becauseOf(fourth, one)).toEqual(OTHER);
    // Another seller can have the real one.
    const other = await createShop();
    const real = await api.addItem(other.sellerId, SLAB);
    expect(codeOf(await change(other.owner, real, one))).toBe('200');

    await putBack(itemId);
    expect((await publish()).json()).toEqual({ done: [twinId], refused: [] });
  });

  it('is taken down once, with one notice, and the first words stay', async () => {
    const { owner, sellerId } = await createShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const answers = await times(10, () => remove(itemId));
    expect(answers.map(codeOf).toSorted()).toEqual([...Array<string>(9).fill('200'), '201']);
    expect(codeOf(await remove(itemId, { reason: 'stolen', note: 'Something else' }))).toBe('200');
    expect(await noticesOf(owner)).toMatchObject([{ kind: 'item_removed', ...WORDS }]);
    expect((await rowOf(itemId)).version).toBe(2);
    const isItem = and(eq(auditLog.entityId, itemId), eq(auditLog.action, 'item.removed'));
    expect(await api.db.select().from(auditLog).where(isItem)).toMatchObject([
      { actorId: admin.id, before: { visibility: 'live' }, after: { reason: 'fake' } },
    ]);
    const [news] = await api.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, owner.id));
    expect(news).toMatchObject({ kind: 'notice', refId: (await noticesOf(owner))[0]?.id });
  });

  it('needs a reason and a note, and what was never public is unknown', async () => {
    const { sellerId } = await createShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    for (const body of [
      {},
      { reason: 'fake' },
      { note: 'Hello' },
      { reason: 'same_cert', note: 'Hello' }, // only our own check says that
      { reason: 'fake', note: ' \n' },
      { reason: 'fake', note: 'x'.repeat(moderation.noteLength + 1) },
      { ...WORDS, itemId },
    ]) {
      expect([body, codeOf(await remove(itemId, body))]).toEqual([body, '400 invalid_request']);
    }
    for (const unknown of [await api.addItem(sellerId), randomUUID()]) {
      for (const response of [
        await remove(unknown),
        await putBack(unknown),
        await api.call(admin, 'GET', `/v1/admin/items/${unknown}`),
      ]) {
        expect(codeOf(response)).toBe('404 not_found');
      }
    }
    expect((await rowOf(itemId)).removedAt).toBeNull();
  });

  it('can be put back, and then only the seller publishes it', async () => {
    const { owner, sellerId } = await createShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const { firstListedAt } = await rowOf(itemId);
    expect(codeOf(await putBack(itemId))).toBe('409 not_removed');
    await remove(itemId);
    const back = await putBack(itemId, 'Sorry, you were right');
    expect(back.json()).toMatchObject({ visibility: 'private', removal: null });
    expect(codeOf(await putBack(itemId))).toBe('409 not_removed');
    expect(await noticesOf(owner)).toMatchObject([
      { canAnswer: false, outcome: { kept: false, note: 'Sorry, you were right' } },
    ]);
    const { version, removal: present } = await itemOf(owner, itemId);
    expect([version, present]).toEqual([3, null]);
    expect(codeOf(await change(owner, itemId, { version, visibility: 'live' }))).toBe('200');
    expect((await rowOf(itemId)).firstListedAt).toEqual(firstListedAt);
    // It can be taken down again, with a notice of its own.
    expect(codeOf(await remove(itemId))).toBe('201');
    expect(await noticesOf(owner)).toHaveLength(2);
    await putBack(itemId);
    expect(codeOf(await api.call(owner, 'DELETE', `/v1/items/${itemId}`))).toBe('204');
    const [first] = await noticesOf(owner);
    expect(first?.item).toBeNull();
  });

  it('is nothing for an admin who has a part in it', async () => {
    const { owner, staff, sellerId } = await createShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const [reporter, seller] = [await api.addPerson(), await api.addPerson()];
    const buyer = await api.addPerson();
    await api.call(reporter, 'POST', '/v1/reports', { itemId, reason: 'fake' });
    const sold = await api.addItem(sellerId, { visibility: 'live' });
    await api.addOnlineSale(sold, { buyerId: buyer.id, soldBy: seller.id });
    const parts: [Person, string][] = [
      [owner, itemId],
      [staff, itemId],
      [reporter, itemId],
      [buyer, sold],
      [seller, sold], // who has sold it, and never worked there or has left since
    ];
    await api.asOwner.update(users).set({ isAdmin: true });
    // The staff of someone who is suspended have no membership any more, but they are not neutral.
    for (const status of ['active', 'suspended'] as const) {
      await api.db.update(users).set({ status }).where(eq(users.id, owner.id));
      for (const [who, id] of status === 'active' ? parts : parts.slice(1)) {
        expect(codeOf(await remove(id, WORDS, who))).toBe('409 own_case');
        expect(codeOf(await putBack(id, 'Mine', who))).toBe('409 own_case');
        const page = await api.call(who, 'GET', `/v1/admin/items/${id}`);
        expect(codeOf(page)).toBe('409 own_case');
      }
    }
    expect((await rowOf(itemId)).removedAt).toBeNull();
    await api.db.update(users).set({ isAdmin: false });
    await api.asOwner.update(users).set({ isAdmin: true }).where(eq(users.id, admin.id));
  });
});

describe('taking an item down leaves its sale alone', () => {
  it('at a booth: the hold stays, and it can still be sold there', async () => {
    const { owner, sellerId } = await createStand();
    const [held, free] = [
      await api.addItem(sellerId, { visibility: 'live' }),
      await api.addItem(sellerId, { visibility: 'live' }),
    ];
    const buyer = await api.addPerson();
    const reservationId = await api.holdItem(held, { buyerId: buyer.id });
    const before = (await api.call(buyer, 'GET', '/v1/deals?tab=pending')).body;
    for (const itemId of [held, free]) expect(codeOf(await remove(itemId))).toBe('201');
    expect(await itemOf(owner, held)).toMatchObject({
      saleState: 'reserved',
      visibility: 'private',
    });
    expect((await api.call(buyer, 'GET', '/v1/deals?tab=pending')).body).toBe(before);
    for (const itemId of [held, free]) {
      const sale = { clientId: randomUUID(), priceCents: 500, showId: null };
      expect(codeOf(await deals.post(owner, `/items/${itemId}/mark-sold`, sale))).toBe('201');
      expect((await rowOf(itemId)).saleState).toBe('completed');
    }
    // A hold that comes to nothing leaves it private and taken down.
    const third = await api.addItem(sellerId, { visibility: 'live' });
    const second = await api.holdItem(third, { buyerId: buyer.id });
    await remove(third);
    expect(codeOf(await deals.post(owner, `/reservations/${second}/cancel`))).toBe('200');
    expect(await rowOf(third)).toMatchObject({ saleState: 'available', visibility: 'private' });
    expect(codeOf(await change(owner, third, { version: 2, visibility: 'live' }))).toBe(
      '409 removed',
    );
    expect(reservationId).not.toBe(second);
  });

  it.each([
    'reserved',
    'sold',
    'shipped',
    'delivered',
    'disputed',
    'completed',
    'refunded',
  ] as const)('online: %s stays as it is', async (state) => {
    const deal = await deals.addDeal(state);
    const before = await deals.stateOf(deal.saleId);
    const pages = await Promise.all(
      [deal.buyer, deal.owner].map((who) => deals.look(who, deal.saleId)),
    );
    expect(codeOf(await remove(deal.itemId))).toBe('201');
    expect(await deals.stateOf(deal.saleId)).toEqual(before);
    expect(await rowOf(deal.itemId)).toMatchObject({ visibility: 'private', version: 2 });
    // Neither side can tell from the sale, until the buyer wants to take a dispute back. The seller has the notice.
    const after = await Promise.all(
      [deal.buyer, deal.owner].map((who) => deals.look(who, deal.saleId)),
    );
    expect(after).toEqual(pages);
  });

  it('online: the seller can still send it, and it comes back private when they do not', async () => {
    const [sent, cancelled] = [await deals.addDeal('sold'), await deals.addDeal('sold')];
    await remove(sent.itemId);
    await remove(cancelled.itemId);
    const parcel = { carrier: 'ups', trackingNumber: NUMBER };
    const ship = await deals.post(sent.owner, `/sales/${sent.saleId}/shipment`, parcel);
    expect(codeOf(ship)).toBe('201');
    expect(codeOf(await deals.post(sent.buyer, `/sales/${sent.saleId}/received`))).toBe('200');
    expect((await deals.stateOf(sent.saleId)).sale).toBe('delivered/paid');
    const end = await deals.post(cancelled.owner, `/sales/${cancelled.saleId}/cancel`);
    expect(codeOf(end)).toBe('200');
    const row = await rowOf(cancelled.itemId);
    expect(row).toMatchObject({ saleState: 'available', visibility: 'private' });
    expect(row.removedAt).not.toBeNull();
    const publish = { version: row.version, visibility: 'next_show' };
    expect(codeOf(await change(cancelled.owner, cancelled.itemId, publish))).toBe('409 removed');
  });
});

it('never leaves an item public that is taken down while others publish, offer and accept', async () => {
  for (let round = 0; round < 40; round += 1) {
    const { owner, sellerId } = await createStand();
    const itemId = await api.addItem(sellerId, { visibility: 'live', ...SLAB });
    const twinId = await api.addItem(sellerId, SLAB);
    const buyer = await api.addPerson();
    const offerId = await api.addOffer(itemId);
    const bulk = (visibility: string, itemIds = [itemId]) =>
      api.call(owner, 'POST', '/v1/items/bulk', { itemIds, visibility });
    const responses = await Promise.all([
      remove(itemId),
      bulk('private').then(() => bulk('live')),
      bulk('live', [twinId, itemId]),
      deals.post(buyer, `/items/${itemId}/offers`, { channel: 'booth', amountCents: 500 }),
      deals.post(owner, `/offers/${offerId}/accept`),
    ]);
    for (const { statusCode } of responses) expect(statusCode).toBeLessThan(500);
    const row = await rowOf(itemId);
    expect([row.visibility, row.removedAt === null]).toEqual(['private', false]);
    const isOpen = and(eq(offers.itemId, itemId), eq(offers.status, 'open'));
    expect(await api.db.$count(offers, isOpen)).toBe(0);
    // The same slab under another item was published before that, or not at all.
    const happened = await api.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(
        or(
          and(eq(auditLog.entityId, itemId), eq(auditLog.action, 'item.removed')),
          and(eq(auditLog.entityId, twinId), eq(auditLog.action, 'item.visibility_changed')),
        ),
      )
      .orderBy(auditLog.createdAt);
    expect(happened.at(-1)?.action).toBe('item.removed');
  }
  expect(await findWrongListings(api.database)).toEqual([]);
  expect(api.reportError).not.toHaveBeenCalled();
});

it('waits for a seller who is publishing something at this moment', async () => {
  const { sellerId } = await createShop();
  const itemId = await api.addItem(sellerId, { visibility: 'live', ...SLAB });
  const isWaiting = sql`datname = current_database() and wait_event_type = 'Lock'`;
  // It could be the same slab under another item, and nobody has seen the removal yet.
  const removed = await api.db.transaction(async (tx) => {
    await lockSeller(tx, sellerId);
    const waits = remove(itemId);
    const look = () => api.asOwner.execute(sql`select from pg_stat_activity where ${isWaiting}`);
    await expect.poll(async () => (await look()).rows.length, { interval: 5 }).toBe(1);
    return { waits };
  });
  expect(codeOf(await removed.waits)).toBe('201');
});

describe('a notice', () => {
  /** An item that was taken down, and the notice about it. */
  async function addNotice() {
    const shop = await createShop();
    const itemId = await api.addItem(shop.sellerId, { visibility: 'live' });
    await remove(itemId);
    const [notice] = await noticesOf(shop.owner);
    if (notice === undefined) throw new Error('No notice');
    return { ...shop, itemId, noticeId: notice.id };
  }

  it('says what, why and about which item, and never who decided or that someone reported', async () => {
    const { owner, sellerId } = await createShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live', ...SLAB });
    const reporter = await api.addPerson({}, { displayName: 'Rita Reporter' });
    const report = { itemId, reason: 'fake', note: 'a secret of Rita' };
    await api.call(reporter, 'POST', '/v1/reports', report);
    await remove(itemId);
    const response = await api.call(owner, 'GET', '/v1/me/notices');
    expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
    const text = expect.any(String) as string;
    expect(response.json()).toEqual({
      notices: [
        {
          id: text,
          kind: 'item_removed',
          ...WORDS,
          item: { id: itemId, title: '2024 Topps Chrome #1 Shohei Ohtani (base) PSA 9' },
          rating: null,
          createdAt: text,
          canAnswer: true,
          answer: null,
          outcome: null,
        },
      ],
      next: null,
    });
    for (const secret of [admin.id, admin.handle, reporter.handle, 'Rita', 'eport']) {
      expect(response.body).not.toContain(secret);
    }
  });

  it('comes in pages, the newest first, and nobody reads those of someone else', async () => {
    const { owner, staff, sellerId } = await createShop();
    const ids: string[] = [];
    for (let count = 0; count < 5; count += 1) {
      const itemId = await api.addItem(sellerId, { visibility: 'live' });
      await remove(itemId);
      ids.unshift(itemId);
    }
    const found: (string | undefined)[] = [];
    for (let after = ''; ;) {
      const response = await api.call(owner, 'GET', `/v1/me/notices?limit=2${after}`);
      const page = response.json<{ notices: NoticeBody[]; next: string | null }>();
      found.push(...page.notices.map(({ item }) => item?.id));
      if (page.next === null) break;
      after = `&after=${page.next}`;
    }
    expect(found).toEqual(ids);
    expect(await noticesOf(staff)).toEqual([]);
    const [{ id: noticeId } = { id: '' }] = await noticesOf(owner);
    for (const who of [staff, admin]) {
      expect(codeOf(await answer(who, noticeId))).toBe('404 not_found');
    }
    expect(codeOf(await answer(owner, randomUUID()))).toBe('404 not_found');
  });

  it('can be answered once, and the same answer again changes nothing', async () => {
    const { owner, itemId, noticeId } = await addNotice();
    for (const text of ['', ' ', 'x'.repeat(moderation.answerLength + 1)]) {
      expect(codeOf(await answer(owner, noticeId, text))).toBe('400 invalid_request');
    }
    const texts = ['One', 'Two', 'One', 'Two', 'One'];
    const answers = await Promise.all(texts.map((text) => answer(owner, noticeId, text)));
    const [notice] = await api.db.select().from(notices).where(eq(notices.id, noticeId));
    const given = notice?.answer ?? '';
    expect(texts).toContain(given);
    expect(answers.map(codeOf)).toEqual(
      texts.map((text) => (text === given ? '200' : '409 already_answered')),
    );
    expect((await itemOf(owner, itemId)).removal).toMatchObject({ canAnswer: false });
    const isAnswer = and(eq(auditLog.action, 'notice.answered'), eq(auditLog.entityId, noticeId));
    expect(await api.db.select().from(auditLog).where(isAnswer)).toMatchObject([
      { actorId: owner.id, before: null, after: null },
    ]);
  });

  it('stays when an admin keeps it, and the person reads why', async () => {
    const { owner, itemId, noticeId } = await addNotice();
    expect(await newsAbout(noticeId)).toEqual([1]);
    expect(codeOf(await decide(noticeId, 'keep'))).toBe('409 not_answered');
    await answer(owner, noticeId);
    const waiting = await api.call(admin, 'GET', '/v1/admin/notices?status=answered&limit=100');
    const list = waiting.json<{ notices: { id: string }[] }>().notices;
    expect(list.find(({ id }) => id === noticeId)).toMatchObject({
      person: { handle: owner.handle, status: 'active' },
      sentBy: { handle: admin.handle },
      answer: { text: 'It is real, I have the receipt' },
      status: 'answered',
      isYours: false,
    });
    const kept = await decide(noticeId, 'keep');
    expect(kept.json()).toMatchObject({ status: 'kept', outcome: { kept: true } });
    expect(await newsAbout(noticeId)).toEqual([2]);
    const entries = await api.db.$count(auditLog);
    expect(codeOf(await decide(noticeId, 'keep', 'Other words'))).toBe('200');
    expect(await api.db.$count(auditLog)).toBe(entries);
    const other = await api.addPerson({}, { isAdmin: true });
    expect(codeOf(await decide(noticeId, 'keep', 'Me too', other))).toBe('409 already_decided');
    expect(await noticesOf(owner)).toMatchObject([
      { canAnswer: false, outcome: { kept: true, note: 'We have looked again' } },
    ]);
    expect(codeOf(await answer(owner, noticeId, 'But'))).toBe('409 already_answered');
    expect((await rowOf(itemId)).removedAt).not.toBeNull();
    // Someone can change their mind for the good of the person, and only for that.
    expect(codeOf(await decide(noticeId, 'withdraw', 'You were right', other))).toBe('200');
    expect((await rowOf(itemId)).removedAt).toBeNull();
    expect(await newsAbout(noticeId)).toEqual([3]);
    expect(codeOf(await decide(noticeId, 'withdraw', 'Again', other))).toBe('200');
    expect(codeOf(await decide(noticeId, 'withdraw'))).toBe('409 already_decided');
    expect(codeOf(await decide(noticeId, 'keep', 'No', other))).toBe('409 already_decided');
    expect(await newsAbout(noticeId)).toEqual([3]);
    expect(codeOf(await decide(randomUUID(), 'keep'))).toBe('404 not_found');
  });

  it('that is taken back needs no answer, also when the answer comes at that moment', async () => {
    const outcomes = new Set<string>();
    for (let round = 0; round < 25; round += 1) {
      const { owner, itemId, noticeId } = await addNotice();
      const [given, back] = await Promise.all([answer(owner, noticeId), putBack(itemId)]);
      expect(codeOf(back)).toBe('200');
      outcomes.add(codeOf(given));
      const [notice] = await api.db.select().from(notices).where(eq(notices.id, noticeId));
      expect([notice?.status, notice?.answer !== null]).toEqual([
        'withdrawn',
        given.statusCode === 200,
      ]);
      expect(codeOf(await answer(owner, noticeId, 'Too late'))).toBe('409 notice_over');
    }
    for (const outcome of outcomes) expect(['200', '409 notice_over']).toContain(outcome);
  });

  it('is decided once when two admins do it at the same moment', async () => {
    const other = await api.addPerson({}, { isAdmin: true });
    for (let round = 0; round < 25; round += 1) {
      const { owner, itemId, noticeId } = await addNotice();
      await answer(owner, noticeId);
      const both = await Promise.all([
        decide(noticeId, 'withdraw', 'One'),
        round % 2 === 0
          ? decide(noticeId, 'withdraw', 'Two', other)
          : putBack(itemId, 'Two', other),
      ]);
      const codes = both.map(codeOf);
      expect(codes.filter((code) => code === '200')).toHaveLength(1);
      expect(['409 already_decided', '409 not_removed']).toContain(
        codes.find((code) => code !== '200'),
      );
      expect((await rowOf(itemId)).version).toBe(3); // put back once
    }
    expect(api.reportError).not.toHaveBeenCalled();
  });

  it('is nothing to decide for whoever works with the person, and they do not see what it says', async () => {
    const { owner, staff, noticeId } = await addNotice();
    await answer(owner, noticeId, 'My staff must not decide');
    await api.asOwner.update(users).set({ isAdmin: true }).where(eq(users.id, staff.id));
    const list = await api.call(staff, 'GET', '/v1/admin/notices?limit=100');
    const found = list.json<{ notices: { id: string }[] }>().notices;
    expect(found.find(({ id }) => id === noticeId)).toMatchObject({
      isYours: true,
      note: null,
      answer: null,
    });
    expect(list.body).not.toContain('My staff must not decide');
    for (const decision of ['keep', 'withdraw']) {
      expect(codeOf(await decide(noticeId, decision, 'Mine', staff))).toBe('409 own_case');
    }
    // Nor why it was decided, which can repeat what the person has answered.
    await decide(noticeId, 'keep', 'We have asked your staff');
    const page = await api.call(staff, 'GET', `/v1/admin/users/${owner.handle}`);
    expect(page.json()).toMatchObject({
      notices: [{ id: noticeId, isYours: true, note: null, answer: null, outcome: { note: null } }],
    });
    for (const text of [WORDS.note, 'My staff', 'your staff']) {
      expect(page.body).not.toContain(text);
    }
    await api.db.update(users).set({ isAdmin: false }).where(eq(users.id, staff.id));
  });
});

describe('a rating', () => {
  const INSULT = { reason: 'abuse', note: 'It has a phone number' };
  const takeDown = (ratingId: string, who = admin, words = INSULT) =>
    api.call(who, 'POST', `/v1/admin/ratings/${ratingId}/removal`, words);
  async function addRated() {
    const deal = await deals.addDeal('completed');
    await deals.post(deal.owner, `/sales/${deal.saleId}/rating`, { stars: 5 });
    const comment = 'Call him at home';
    await deals.post(deal.buyer, `/sales/${deal.saleId}/rating`, { stars: 1, comment });
    const isTheirs = and(eq(ratings.saleId, deal.saleId), eq(ratings.side, 'buyer'));
    const [rating] = await api.db.select().from(ratings).where(isTheirs);
    return { ...deal, ratingId: rating?.id ?? '' };
  }

  it('can be taken down and put back, and whoever wrote it reads why', async () => {
    const { owner, buyer, saleId, ratingId } = await addRated();
    const url = `/v1/sellers/${owner.handle}/ratings`;
    const read = async () => (await api.call(undefined, 'GET', url)).json<object>();
    expect(await read()).toMatchObject({ average: 1, ratings: [{ id: ratingId }] });
    expect((await deals.look(owner, saleId)).ratings).toMatchObject({ theirs: { id: ratingId } });
    const removed = await takeDown(ratingId);
    expect([codeOf(removed), removed.headers['cache-control']]).toEqual(['201', 'no-store']);
    const { reason, note } = INSULT;
    expect(removed.json()).toEqual({
      id: ratingId,
      from: 'buyer',
      about: { handle: owner.handle, displayName: 'The Shop', status: 'active' },
      stars: 1,
      comment: 'Call him at home',
      visibleAt: expect.any(String) as string,
      removal: {
        noticeId: expect.any(String) as string,
        reason,
        note,
        at: expect.any(String) as string,
      },
    });
    const { noticeId = '' } = removed.json<{ removal: { noticeId?: string } }>().removal;
    const again = await takeDown(ratingId, admin, { reason: 'spam', note: 'Other words' });
    expect([codeOf(again), again.json()]).toEqual(['200', removed.json()]);
    expect(await read()).toMatchObject({ average: null, count: 0, ratings: [] });
    const rating = {
      stars: 1,
      comment: 'Call him at home',
      itemTitle: '2024 Topps Chrome #1 Shohei Ohtani (base)',
    };
    const mine = [{ id: noticeId, kind: 'rating_removed', item: null, rating }];
    expect(await noticesOf(buyer)).toMatchObject(mine);
    expect(await noticesOf(owner)).toEqual([]);
    // They cannot write another one instead.
    const second = await deals.post(buyer, `/sales/${saleId}/rating`, { stars: 1 });
    expect(codeOf(second)).toBe('409 already_rated');
    // It was a mistake, and nobody has to wait for an answer.
    const back = await decide(noticeId, 'withdraw', 'It was only a number of the card');
    expect(back.json()).toMatchObject({ rating: { id: ratingId, removal: null } });
    expect(await read()).toMatchObject({ average: 1, count: 1 });
    expect(await noticesOf(buyer)).toMatchObject(mine);
    // The next time it has a notice of its own, and the old one is over, also when it is the last in the table.
    expect(codeOf(await takeDown(ratingId))).toBe('201');
    await api.db.update(notices).set({ decisionNote: 'x' }).where(eq(notices.id, noticeId));
    const next = (await takeDown(ratingId)).json<{ removal: { noticeId: string } }>();
    expect(next.removal.noticeId).not.toBe(noticeId);
    expect(codeOf(await takeDown(randomUUID()))).toBe('404 not_found');
  });

  it('is nothing to decide for the two sides of the sale', async () => {
    const { owner, staff, buyer, saleId, ratingId } = await addRated();
    const seller = await api.addPerson(); // who has sold it, and has left since
    await api.db.update(sales).set({ soldBy: seller.id }).where(eq(sales.id, saleId));
    for (const who of [owner, staff, buyer, seller]) {
      await api.asOwner.update(users).set({ isAdmin: true }).where(eq(users.id, who.id));
      expect(codeOf(await takeDown(ratingId, who))).toBe('409 own_case');
    }
  });
});

describe('a suspended person', () => {
  const SUSPEND = { status: 'suspended', reason: 'scam', note: 'You have sold two fakes' };
  const moderate = (who: Person, body: Record<string, unknown>, by = admin) =>
    api.call(by, 'PATCH', `/v1/admin/users/${who.handle}`, body);

  it('can read why, and answer once, and an admin can let them in again', async () => {
    const { owner } = await createShop();
    expect(codeOf(await moderate(owner, SUSPEND))).toBe('200');
    expect(codeOf(await api.call(owner, 'GET', '/v1/me'))).toBe('403 account_suspended');
    const [notice, ...others] = await noticesOf(owner);
    const { reason, note } = SUSPEND;
    expect(notice).toMatchObject({ kind: 'suspended', reason, note, item: null, canAnswer: true });
    expect(others).toEqual([]);
    expect(codeOf(await answer(owner, notice?.id ?? '', 'They were real'))).toBe('200');
    // Again, with other words: nothing changes.
    expect(codeOf(await moderate(owner, { ...SUSPEND, note: 'Other words' }))).toBe('200');
    expect(await noticesOf(owner)).toMatchObject([{ note }]);

    expect(codeOf(await decide(notice?.id ?? '', 'withdraw', 'You were right'))).toBe('200');
    expect(codeOf(await api.call(owner, 'GET', '/v1/me'))).toBe('200');
    expect(await noticesOf(owner)).toMatchObject([
      { outcome: { kept: false, note: 'You were right' } },
    ]);
    // An old notice does not let someone in who is suspended again since.
    expect(codeOf(await moderate(owner, SUSPEND))).toBe('200');
    expect(codeOf(await decide(notice?.id ?? '', 'withdraw', 'Again'))).toBe('200');
    expect(codeOf(await api.call(owner, 'GET', '/v1/me'))).toBe('403 account_suspended');
  });

  it('has no open bid from that moment on, and gets none back', async () => {
    const [person, other] = [await api.addPerson(), await api.addPerson()];
    const isTheirs = eq(bids.buyerId, person.id);
    const stateOf = async () =>
      (await api.db.select().from(bids).where(isTheirs)).map(
        ({ status, endedBecause }) => `${status} ${endedBecause}`,
      );
    await api.addBid({ buyerId: person.id });
    await api.addBid({ buyerId: person.id, isAnonymous: false });
    const bidOfOther = await api.addBid({ buyerId: other.id });
    const report = { handle: person.handle, reason: 'scam' };
    for (const way of ['on their page', 'as the decision about a report']) {
      if (way === 'on their page') await moderate(person, SUSPEND);
      else {
        await api.addBid({ buyerId: person.id });
        const { id } = (await api.call(other, 'POST', '/v1/reports', report)).json<{
          id: string;
        }>();
        const { status: _status, ...words } = SUSPEND;
        const decision = { reportIds: [id], decision: 'suspend', ...words };
        await api.call(admin, 'POST', `/v1/admin/reports/${id}/decision`, decision);
      }
      expect([way, new Set(await stateOf())]).toEqual([way, new Set(['expired suspended'])]);
      expect(codeOf(await moderate(person, { status: 'active' }))).toBe('200');
      expect(new Set(await stateOf())).toEqual(new Set(['expired suspended']));
    }
    expect(await stateOf()).toHaveLength(3);
    const [untouched] = await api.db.select().from(bids).where(eq(bids.id, bidOfOther));
    expect(untouched?.status).toBe('open');
    // They hear why they were suspended, and nothing about each bid.
    const news = await api.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, person.id));
    expect(new Set(news.map(({ kind }) => kind))).toEqual(new Set(['notice']));
  });

  it('is told when an admin lets them in on their page', async () => {
    const person = await api.addPerson();
    await moderate(person, SUSPEND);
    expect(codeOf(await moderate(person, { status: 'active', note: 'Our mistake' }))).toBe('200');
    expect(await noticesOf(person)).toMatchObject([
      { canAnswer: false, outcome: { kept: false, note: 'Our mistake' } },
    ]);
    // Suspended before there were notices.
    const old = await api.addPerson({}, { status: 'suspended' });
    expect(codeOf(await moderate(old, { status: 'active' }))).toBe('200');
    expect(await noticesOf(old)).toEqual([]);
  });

  it('is not let in by someone who works for them, or who has reported them', async () => {
    const { owner, staff } = await createShop();
    const reporter = await api.addPerson();
    await api.call(reporter, 'POST', '/v1/reports', { handle: owner.handle, reason: 'scam' });
    await moderate(owner, SUSPEND);
    for (const who of [staff, reporter]) {
      await api.asOwner.update(users).set({ isAdmin: true }).where(eq(users.id, who.id));
      expect(codeOf(await moderate(owner, { status: 'active' }, who))).toBe('409 own_case');
      expect(codeOf(await moderate(owner, { trusted: true }, who))).toBe('409 own_case');
      expect(codeOf(await moderate(who, { trusted: true }, who))).toBe('409 own_account');
    }
    expect(codeOf(await api.call(owner, 'GET', '/v1/me'))).toBe('403 account_suspended');
  });

  it('is never suspended without words, and words alone are nothing', async () => {
    const person = await api.addPerson();
    for (const body of [
      { status: 'suspended' },
      { status: 'suspended', reason: 'scam' },
      { status: 'suspended', note: 'Why' },
      { status: 'active', reason: 'scam' },
      { reason: 'scam', note: 'Why' },
      { trusted: true, note: 'Why' },
    ]) {
      expect([body, codeOf(await moderate(person, body))]).toEqual([body, '400 invalid_request']);
    }
    expect(await noticesOf(person)).toEqual([]);
  });
});

it('writes down what admins do, without a word of what was said', async () => {
  const entries = JSON.stringify(await api.db.select().from(auditLog));
  const said = [
    ...(await api.db.select().from(notices)).flatMap((one) => [
      one.note,
      one.answer,
      one.decisionNote,
    ]),
    ...(await api.db.select().from(reports)).map(({ note }) => note),
  ].filter((text) => text !== null && text.length > 5);
  expect(said.length).toBeGreaterThan(50);
  for (const text of new Set(said)) expect(entries).not.toContain(text);
  const jobs = JSON.stringify(await api.database.query('select name, data from pgboss.job'));
  for (const text of new Set(said)) expect(jobs).not.toContain(text);
});
