import { chargebacks, disputes, notices, ratings, reports, sellerAccounts } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, dealTools } from './test-deals.ts';

let api: TestApi;
let deals: ReturnType<typeof dealTools>;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  deals = dealTools(api);
});
beforeEach(async () => {
  await api.database.query('truncate app.users cascade');
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(() => api.close());

const get = async (path: string, who = admin) => {
  const response = await api.call(who, 'GET', `/v1/admin${path}`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response;
};
const addReport = (reporter: Person, person: Person, values: object = {}) =>
  api.db.insert(reports).values({
    reporterId: reporter.id,
    subject: 'person',
    subjectId: person.id,
    reportedUserId: person.id,
    reason: 'scam',
    ...values,
  });

describe('the page of a person', () => {
  it('has what runs, what we told them and what level 3 is decided on', async () => {
    const deal = await deals.addDeal('sold', { dueIn: 60 });
    const { owner, buyer, sellerId } = deal;
    const values = { visibility: 'live' } as const;
    const ids = [await api.addItem(sellerId, values), await api.addItem(sellerId, values)];
    await api.addItem(sellerId);
    // They buy something too, and nobody but an admin and the two sides knows who the buyer is.
    const other = await deals.addDeal('shipped', {
      buyerId: owner.id,
      dueIn: 30,
      isAnonymous: true,
    });
    const lost = await deals.addDisputed({
      status: 'closed',
      decision: 'refunded',
      closedAt: new Date(),
    });
    await api.db
      .update(sellerAccounts)
      .set({ plan: 'team' })
      .where(eq(sellerAccounts.id, sellerId));
    await api.database.query(
      `update app.sales set seller_id = '${sellerId}', state = 'refunded', payment_state = 'refunded',
        due_at = null, ended_because = 'dispute' where id = '${lost.saleId}'`,
    );
    const { saleId: done } = await api.addPublicSale(ids[0] ?? '');
    await api.db.insert(chargebacks).values({
      saleId: done,
      providerRef: 'du_1',
      status: 'won',
      isRefundable: false,
      amountCents: 100,
      reason: 'fraudulent',
    });
    const [sold] = await api.database.query(`select buyer_id from app.sales where id = '${done}'`);
    const rating = { saleId: done, side: 'buyer', raterId: String(sold?.['buyer_id']) } as const;
    await api.db
      .insert(ratings)
      .values({ ...rating, rateeId: owner.id, stars: 4, visibleAt: new Date() });
    await addReport(buyer, owner);
    await addReport(buyer, owner, { closedAt: new Date(), decision: 'none' });
    await api.db.insert(notices).values({
      userId: owner.id,
      kind: 'warning',
      reason: 'spam',
      note: 'Please stop',
      madeBy: admin.id,
    });

    const response = await get(`/users/${owner.handle}`);
    const title = '2024 Topps Chrome #1 Shohei Ohtani (base)';
    const text = expect.any(String) as string;
    expect(response.json()).toEqual({
      id: owner.id,
      handle: owner.handle,
      displayName: 'The Shop',
      status: 'active',
      verificationLevel: 1,
      trusted: false,
      email: owner.email,
      emailConfirmed: true,
      phone: owner.phone,
      phoneConfirmed: true,
      createdAt: text,
      notices: [
        expect.objectContaining({ kind: 'warning', note: 'Please stop', status: 'sent' }) as object,
      ],
      openReports: 1,
      sales: [
        {
          id: other.saleId,
          side: 'buyer',
          title,
          state: 'shipped',
          dueAt: text,
          amountCents: 10_000,
        },
        { id: deal.saleId, side: 'seller', title, state: 'sold', dueAt: text, amountCents: 10_000 },
      ],
      seller: {
        plan: 'team',
        payouts: { enabled: false, need: null, checkedAt: null },
        published: 1, // the other one is sold
        completedOnlineSales: 1,
        disputesLost: 1,
        bankCases: 1,
        rating: { average: 4, count: 1 },
      },
      collection: null,
    });
    for (const secret of [buyer.email, buyer.phone, buyer.handle, 'Main St']) {
      expect(response.body).not.toContain(secret);
    }
    // A buyer has no seller account.
    expect((await get(`/users/${buyer.handle}`)).json()).toMatchObject({
      sales: [{ id: deal.saleId, side: 'buyer' }],
      seller: null,
    });
    expect(codeOf(await api.call(admin, 'GET', '/v1/admin/users/nobody_here'))).toBe(
      '404 not_found',
    );
  });

  it('does not tell an admin that they or their colleagues were reported', async () => {
    const [owner, staff, reporter] = [
      await api.addPerson(),
      await api.addPerson({}, { isAdmin: true }),
      await api.addPerson(),
    ];
    await api.addStaff(await api.addSeller(owner), staff);
    await addReport(reporter, owner);
    await addReport(reporter, staff);
    for (const handle of [owner.handle, staff.handle]) {
      expect((await get(`/users/${handle}`, staff)).json()).toMatchObject({ openReports: null });
      expect((await get(`/users/${handle}`)).json()).toMatchObject({ openReports: 1 });
    }
  });

  it('an admin sees only the disputes that a seller has lost', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner);
    for (const [decision, state] of [
      ['refunded', 'refunded'],
      ['rejected', 'completed'],
      ['withdrawn', 'completed'],
    ] as const) {
      const { saleId } = await api.addOnlineSale(await api.addItem(sellerId), { state });
      const closed = { status: 'closed', decision, closedAt: new Date() } as const;
      await api.db.insert(disputes).values({ saleId, reason: 'fake', note: 'x', ...closed });
    }
    expect((await get(`/users/${owner.handle}`)).json()).toMatchObject({
      seller: { disputesLost: 1 },
    });
  });
});

describe('the review of sellers', () => {
  it('has those who need us, those who are trusted, and all, the newest first', async () => {
    const add = async (seller: object, account: object, day: number) => {
      const owner = await api.addPerson({}, account);
      const createdAt = new Date(Date.UTC(2026, 0, day));
      await api.addSeller(owner, { createdAt, ...seller });
      return owner.handle;
    };
    const closed = { providerAccountId: 'acct_1', payoutsNeed: 'support', payoutsEnabled: false };
    const handles = {
      needs: await add(closed, { status: 'suspended' }, 1),
      // Its closed account was taken away, so it can begin again.
      takenAway: await add({ payoutsNeed: 'support' }, {}, 2),
      trusted: await add(
        { payoutsEnabled: true },
        { trustedAt: new Date(), verificationLevel: 3 },
        3,
      ),
      other: await add({}, {}, 4),
    };
    const list = async (show: string, query = '') =>
      (await get(`/sellers?show=${show}${query}`)).json<{
        sellers: { handle: string }[];
        next: string | null;
      }>();
    const handlesIn = async (show: string) =>
      (await list(show)).sellers.map(({ handle }) => handle);
    expect(await handlesIn('needs_us')).toEqual([handles.needs]);
    expect(await handlesIn('trusted')).toEqual([handles.trusted]);
    expect(await handlesIn('all')).toEqual([
      handles.other,
      handles.trusted,
      handles.takenAway,
      handles.needs,
    ]);
    expect((await list('needs_us')).sellers[0]).toEqual({
      handle: handles.needs,
      displayName: 'Test Person',
      status: 'suspended',
      verificationLevel: 1,
      plan: 'free',
      payouts: { enabled: false, need: 'support', checkedAt: null },
      published: 0,
      completedOnlineSales: 0,
      openedAt: '2026-01-01T00:00:00.000Z',
    });
    const first = await list('all', '&limit=3');
    expect(await list('all', `&limit=3&after=${first.next}`)).toMatchObject({
      sellers: [{ handle: handles.needs }],
      next: null,
    });
    expect(codeOf(await api.call(admin, 'GET', '/v1/admin/sellers?show=some'))).toBe(
      '400 invalid_request',
    );
  });
});

describe('the overview', () => {
  it('counts what waits, and since when', async () => {
    const nothing = { count: 0, oldestAt: null };
    expect((await get('/overview')).json()).toEqual({
      waiting: { reports: nothing, answers: nothing, disputes: nothing, sellers: nothing },
      total: 0,
      typedCards: 0,
      yourNetwork: '127.0.0.1',
    });
    const [one, two, three] = [await api.addPerson(), await api.addPerson(), await api.addPerson()];
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));
    // Two about the same person are one case.
    await addReport(one, two, { createdAt: at(5) });
    await addReport(three, two, { createdAt: at(4) });
    await addReport(three, one, { createdAt: at(6) });
    await addReport(one, three, { createdAt: at(1), closedAt: at(2), decision: 'none' });
    for (const [person, answeredAt] of [
      [one, at(8)],
      [two, null],
    ] as const) {
      await api.db.insert(notices).values({
        userId: person.id,
        kind: 'warning',
        reason: 'spam',
        note: 'x',
        madeBy: admin.id,
        ...(answeredAt !== null && { status: 'answered', answer: 'y', answeredAt }),
      });
    }
    await deals.addDisputed({ status: 'admin', createdAt: at(9) });
    await deals.addDisputed({ status: 'seller', createdAt: at(3) });
    await api.addSeller(one, { providerAccountId: 'acct_1', payoutsNeed: 'support' });
    await api.addCard({ source: 'seller' });
    await api.addCard({ source: 'seller', sellerId: await api.addSeller(two) });
    await api.addCard();
    const since = (day: number) => at(day).toISOString();
    expect((await get('/overview')).json()).toEqual({
      waiting: {
        reports: { count: 2, oldestAt: since(4) },
        answers: { count: 1, oldestAt: since(8) },
        disputes: { count: 1, oldestAt: since(9) },
        sellers: { count: 1, oldestAt: null },
      },
      total: 5,
      typedCards: 1,
      yourNetwork: '127.0.0.1',
    });
  });
});
