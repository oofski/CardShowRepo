import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { auditLog, chargebacks, disputes, users } from '@app/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, dealTools, errorOf, MINUTE, NUMBER } from './test-deals.ts';

const { windows } = businessConfig;
let api: TestApi;
let deals: ReturnType<typeof dealTools>;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  deals = dealTools(api);
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(() => api.close());

const get = (who: Person, path = '') => api.call(who, 'GET', `/v1/admin/disputes${path}`);
const decide = (disputeId: string, decision: string, who = admin, note = 'We have looked at it') =>
  deals.post(who, `/admin/disputes/${disputeId}/decision`, { decision, note });
interface Listed {
  disputes: { id: string }[];
  next: string | null;
}

describe('the disputes that wait for an admin', () => {
  it('are listed with the oldest first, in pages, and nothing private is in the list', async () => {
    const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes));
    const ids: string[] = [];
    for (const minutes of [3, 1, 2, 2]) {
      const createdAt = at(minutes);
      const { disputeId } = await deals.addDisputed({
        status: 'admin',
        answer: 'contest',
        note: 'hidden note',
        answerNote: 'hidden answer',
        createdAt,
      });
      ids.push(disputeId);
    }
    await deals.addDisputed(); // waits for the seller
    const found: string[] = [];
    const pages: string[] = [];
    for (let after = ''; ;) {
      const response = await get(admin, `?limit=3${after}`);
      expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
      const page = response.json<Listed>();
      pages.push(response.body);
      found.push(...page.disputes.map(({ id }) => id));
      if (page.next === null) break;
      after = `&after=${page.next}`;
    }
    const [newest = '', oldest = '', ...both] = ids;
    expect(found).toEqual([oldest, ...both.toSorted(), newest]);
    for (const secret of ['hidden', NUMBER, 'Main St', '"75201"']) {
      expect(pages.join()).not.toContain(secret);
    }
    for (const id of ids) await decide(id, 'complete');
    expect((await get(admin)).json<Listed>().disputes).toEqual([]);
  });

  it('can be opened with all that helps to decide, and it is written down who did', async () => {
    const shipToId = await api.addAddress((await api.addPerson()).id, {
      line1: '77 Hidden Ln',
      name: 'Hidden Name',
      city: 'Plano',
      postalCode: '75023',
    });
    const deal = await deals.addDisputed(
      { status: 'admin', answer: 'contest', answerNote: 'It is real' },
      { shipToId },
    );
    await deals.suspend(deal.owner);
    await deals.addPhotoOf(deal, deal.buyer);
    await deals.addPhotoOf(deal, deal.owner, {
      side: 'seller',
      status: 'rejected',
      problem: 'heic',
    });
    await api.db.insert(chargebacks).values({
      saleId: deal.saleId,
      providerRef: 'du_1',
      status: 'open',
      isRefundable: true,
      amountCents: 10_000,
      reason: 'product_not_received',
    });
    const response = await get(admin, `/${deal.disputeId}`);
    expect(response.json()).toMatchObject({
      id: deal.disputeId,
      reason: 'fake',
      note: 'The label is wrong',
      answerNote: 'It is real',
      canReturn: true,
      sale: {
        id: deal.saleId,
        state: 'disputed',
        priceCents: 10_000,
        itemId: deal.itemId,
        itemRemovedAt: null,
      },
      buyer: { handle: deal.buyer.handle, status: 'active' },
      seller: { handle: deal.owner.handle, status: 'suspended' },
      sentTo: { city: 'Plano', region: 'TX', postalCode: '75023' },
      shipments: [{ direction: 'to_buyer', trackingNumber: NUMBER }],
      photos: [
        { from: 'buyer', status: 'ready' },
        { from: 'seller', status: 'rejected' },
      ],
      bankCases: [{ status: 'open', reason: 'product_not_received', amountCents: 10_000 }],
    });
    expect(response.body).not.toContain('Hidden');
    const read = and(eq(auditLog.entityId, deal.disputeId), eq(auditLog.action, 'dispute.read'));
    const [entry] = await api.db.select().from(auditLog).where(read);
    expect(entry).toMatchObject({ actorId: admin.id, before: null, after: null });
  });
});

it('shows an admin a number that was corrected, and when', async () => {
  const deal = await deals.addDisputed({ reason: 'not_received', status: 'admin' });
  const corrected = { carrier: 'ups', trackingNumber: '1Z410E7W0392751591' };
  await deals.post(deal.owner, `/sales/${deal.saleId}/shipment`, corrected);
  const { shipments } = (await get(admin, `/${deal.disputeId}`)).json<{ shipments: object[] }>();
  expect(shipments).toMatchObject([
    { trackingNumber: NUMBER, replacedAt: expect.any(String) as string },
    { ...corrected, replacedAt: null },
  ]);
});

it('says when we have taken the item down, which is why most checks are opened', async () => {
  const deal = await deals.addDisputed({ reason: 'check', note: null, status: 'admin' });
  const words = { reason: 'fake', note: 'The label is not real' };
  await deals.post(admin, `/admin/items/${deal.itemId}/removal`, words);
  const saleOf = async () =>
    (await get(admin, `/${deal.disputeId}`)).json<{ sale: { itemRemovedAt: string } }>().sale;
  const { itemRemovedAt } = await saleOf();
  expect(Date.now() - Date.parse(itemRemovedAt)).toBeLessThan(MINUTE);
  const url = `/v1/admin/items/${deal.itemId}/removal`;
  await api.call(admin, 'DELETE', url, { note: 'It is real' });
  expect(await saleOf()).toMatchObject({ itemId: deal.itemId, itemRemovedAt: null });
});

describe('a decision', () => {
  it.each([
    [
      'refund',
      {
        sale: 'refunded/refund_pending',
        item: 'refunded',
        dispute: ['closed', 'none', 'refunded'],
        hoursLeft: null,
        money: ['charge', 'refund'],
      },
    ],
    [
      'complete',
      {
        sale: 'completed/payout_pending',
        item: 'completed',
        dispute: ['closed', 'none', 'rejected'],
        hoursLeft: null,
        money: ['charge', 'transfer'],
      },
    ],
    [
      'return',
      {
        sale: 'disputed/paid',
        item: 'disputed',
        dispute: ['return', 'none', null],
        hoursLeft: windows.returnMinutes / 60,
        money: ['charge'],
      },
    ],
  ])('counts once: %s', async (decision, state) => {
    const deal = await deals.addDisputed({ status: 'admin', answer: 'none' });
    await api.addAddress(deal.owner.id);
    expect(codeOf(await decide(deal.disputeId, decision))).toBe('200');
    expect(await deals.stateOf(deal.saleId)).toEqual(state);
    for (const who of [deal.buyer, deal.owner]) {
      const { dispute } = await deals.look(who, deal.saleId);
      expect(dispute).toMatchObject({ decisionNote: 'We have looked at it' });
      expect(JSON.stringify(dispute)).not.toContain(admin.handle);
    }

    const isLook = and(eq(auditLog.action, 'dispute.read'), eq(auditLog.entityId, deal.disputeId));
    const looks = await api.db.$count(auditLog, isLook);
    // It shows the whole case again, so it is written down like any other look at it.
    expect(codeOf(await decide(deal.disputeId, decision, admin, 'Again'))).toBe('200');
    expect(await api.db.$count(auditLog, isLook)).toBe(looks + 1);
    const [entries, rows] = [await api.db.$count(auditLog), await api.db.select().from(disputes)];
    const other = await api.addPerson({}, { isAdmin: true });
    for (const [who, what] of [
      [other, decision],
      [admin, decision === 'refund' ? 'complete' : 'refund'],
    ] as const) {
      const refused = await decide(deal.disputeId, what, who);
      expect(codeOf(refused)).toBe('409 already_decided');
      expect(errorOf(refused).details).toEqual([
        { path: '/decision', issue: 'already_decided', known: decision },
      ]);
    }
    expect([await api.db.$count(auditLog), await api.db.select().from(disputes)]).toEqual([
      entries,
      rows,
    ]);
  });

  it('is only possible while it waits for an admin', async () => {
    for (const status of ['seller', 'return', 'returning'] as const) {
      const { disputeId } = await deals.addDisputed({ status });
      expect(codeOf(await decide(disputeId, 'refund'))).toBe('409 not_your_turn');
    }
    const withdrawn = await deals.addDisputed();
    await deals.post(withdrawn.buyer, `/disputes/${withdrawn.disputeId}/withdraw`);
    const late = await decide(withdrawn.disputeId, 'refund');
    expect([codeOf(late), errorOf(late).details?.[0]?.known]).toEqual([
      '409 already_decided',
      'withdrawn',
    ]);
    expect(codeOf(await decide(randomUUID(), 'refund'))).toBe('404 not_found');
  });

  it('can be a return only once, only of a card that is there, and only to an address', async () => {
    const deal = await deals.addDisputed({ status: 'admin' });
    expect(codeOf(await decide(deal.disputeId, 'return'))).toBe('409 address_required');
    await api.addAddress(deal.owner.id);
    expect(codeOf(await decide(deal.disputeId, 'return'))).toBe('200');
    const parcel = { carrier: 'ups', trackingNumber: NUMBER };
    await deals.post(deal.buyer, `/sales/${deal.saleId}/shipment`, parcel);
    const body = { answer: 'contest', note: 'Another card came back' };
    expect(codeOf(await deals.post(deal.owner, `/disputes/${deal.disputeId}/answer`, body))).toBe(
      '200',
    );
    expect(codeOf(await decide(deal.disputeId, 'return'))).toBe('409 not_returnable');
    expect((await get(admin, `/${deal.disputeId}`)).json()).toMatchObject({ canReturn: false });
    // Another admin can decide this time.
    const other = await api.addPerson({}, { isAdmin: true });
    expect(codeOf(await decide(deal.disputeId, 'complete', other))).toBe('200');

    for (const values of [{ reason: 'not_received' }, { reason: 'check', note: null }] as const) {
      const never = await deals.addDisputed({ ...values, status: 'admin' });
      await api.addAddress(never.owner.id);
      expect(codeOf(await decide(never.disputeId, 'return'))).toBe('409 not_returnable');
      expect(codeOf(await decide(never.disputeId, 'refund'))).toBe('200');
    }
  });

  it('needs a note for both sides', async () => {
    const { disputeId } = await deals.addDisputed({ status: 'admin' });
    expect(codeOf(await decide(disputeId, 'refund', admin, '  '))).toBe('400 invalid_request');
  });

  it('is never made by someone who is a part of the deal', async () => {
    const deal = await deals.addDisputed({ status: 'admin' });
    const people = [deal.buyer, deal.owner, deal.staff];
    for (const who of people) {
      await api.asOwner.update(users).set({ isAdmin: true }).where(eq(users.id, who.id));
    }
    const refused = async (who: Person) => {
      expect(codeOf(await get(who, `/${deal.disputeId}`))).toBe('409 own_deal');
      expect(codeOf(await decide(deal.disputeId, 'complete', who))).toBe('409 own_deal');
    };
    for (const who of people) await refused(who);
    // Staff of a suspended seller have no rights there any more, but they are still not neutral.
    await deals.suspend(deal.owner);
    await refused(deal.staff);
    expect((await deals.stateOf(deal.saleId)).sale).toBe('disputed/paid');
  });

  it('is never made by the one who sold the card, also not after they left the seller', async () => {
    const seller = await api.addPerson({}, { isAdmin: true });
    const deal = await deals.addDisputed({ status: 'admin' }, { soldBy: seller.id });
    expect(codeOf(await get(seller, `/${deal.disputeId}`))).toBe('409 own_deal');
    expect(codeOf(await decide(deal.disputeId, 'complete', seller))).toBe('409 own_deal');
    expect((await deals.stateOf(deal.saleId)).sale).toBe('disputed/paid');
  });
});
