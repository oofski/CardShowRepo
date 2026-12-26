import { randomUUID } from 'node:crypto';

import { auditLog, expenses, sales } from '@app/db';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

type Response = Awaited<ReturnType<TestApi['call']>>;
interface Report {
  sales: { count: number; revenueCents: number };
  ofKnownCost: { count: number; revenueCents: number; costCents: number };
  withoutCost: { count: number; revenueCents: number };
  expensesCents: number;
  profitCents: number;
}
interface Expense {
  id: string;
  show: { id: string; name: string } | null;
  spentOn: string;
  amountCents: number;
  note: string;
}
const errorOf = (response: Response) => {
  const { error } = response.json<{
    error: { code: string; details?: { path: string; issue: string }[] };
  }>();
  const details = (error.details ?? []).map(({ path, issue }) => `${path} ${issue}`);
  return [response.statusCode, error.code, ...details];
};

async function addShop() {
  const [owner, staff] = [await api.addPerson(), await api.addPerson()];
  const sellerId = await api.addSeller(owner, { plan: 'team' });
  await api.addStaff(sellerId, staff);
  return { owner, staff, sellerId };
}
/** A sale of any day. A request can only send one of the last 400 days. */
async function addSale(
  sellerId: string,
  sale: { price: number; cost: number | null; at?: string; showId?: string; undone?: boolean },
): Promise<{ id: string; itemId: string }> {
  const undone = sale.undone ?? false;
  const itemId = await api.addItem(sellerId, {
    costCents: sale.cost,
    saleState: undone ? 'available' : 'completed',
  });
  const id = randomUUID();
  await api.db.insert(sales).values({
    id,
    itemId,
    sellerId,
    showId: sale.showId ?? null,
    priceCents: sale.price,
    soldAt: new Date(sale.at ?? '2026-03-07T18:00:00Z'),
    undoneAt: undone ? new Date() : null,
  });
  return { id, itemId };
}
const spend = (who: Person, body: Record<string, unknown> = {}) =>
  api.call(who, 'POST', '/v1/seller/expenses', {
    showId: null,
    spentOn: '2026-03-07',
    amountCents: 1_000,
    note: 'Gas',
    ...body,
  });
async function get<T>(who: Person, path: string): Promise<T> {
  const response = await api.call(who, 'GET', `/v1/seller/${path}`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<T>();
}
const totals = (who: Person, query = '') =>
  get<Report & { onHand: unknown; currency: string }>(who, `pnl?${query}`);
const byShow = (who: Person, query = '') =>
  get<{
    shows: (Report & { show: { id: string; name: string } })[];
    withoutShow: Report;
    next: string | null;
  }>(who, `pnl/shows?${query}`);
const bySale = (who: Person, query = '') =>
  get<{
    sales: {
      id: string;
      item: { id: string; title: string | null };
      priceCents: number;
      costCents: number | null;
      profitCents: number | null;
      show: { id: string; name: string } | null;
      soldAt: string;
    }[];
    next: string | null;
  }>(who, `pnl/items?${query}`);

/** Two shows and the rest, with numbers that were added up by hand. */
async function addBooks() {
  const shop = await addShop();
  const { owner, sellerId } = shop;
  const at = (day: string) => ({
    startsAt: new Date(`${day}T15:00:00Z`),
    endsAt: new Date(`${day}T23:00:00Z`),
  });
  const march = await api.addShow({ name: 'March Show', ...at('2026-03-07') });
  const april = await api.addShow({ name: 'April Show', ...at('2026-04-11') });
  await api.addBooth(march, sellerId);
  await api.addBooth(april, sellerId);
  const there = { showId: march };
  await addSale(sellerId, { price: 12_000, cost: 7_000, ...there });
  await addSale(sellerId, { price: 4_500, cost: 6_000, ...there }); // for less than it cost
  const noCost = await addSale(sellerId, { price: 2_000, cost: null, ...there });
  await addSale(sellerId, { price: 10_000, cost: 5_500, ...there });
  await addSale(sellerId, { price: 50_000, cost: 1_000, ...there, undone: true });
  const later = { showId: april, at: '2026-04-11T18:00:00Z' };
  await addSale(sellerId, { price: 900, cost: 100, ...later });
  await addSale(sellerId, { price: 300, cost: 0, at: '2026-05-01T18:00:00Z' });
  await spend(owner, { ...there, amountCents: 15_000, spentOn: '2026-01-10', note: 'Table' });
  await spend(owner, { ...there, amountCents: 3_250 });
  await spend(owner, { amountCents: 1_999, spentOn: '2026-03-20', note: 'Sleeves' });
  await api.addItem(sellerId, { costCents: 4_000 });
  await api.addItem(sellerId, { costCents: 700, saleState: 'reserved', visibility: 'live' });
  await api.addItem(sellerId);
  // None of this may show up.
  const other = await addShop();
  await api.addBooth(march, other.sellerId);
  await addSale(other.sellerId, { price: 999_999, cost: 1, ...there });
  await spend(other.owner, { ...there, amountCents: 888_888 });
  return { ...shop, march, april, noCost, other };
}
const report = (
  known: [count: number, revenue: number, cost: number],
  without: [count: number, revenue: number],
  expensesCents: number,
  profitCents: number,
): Report => ({
  sales: { count: known[0] + without[0], revenueCents: known[1] + without[1] },
  ofKnownCost: { count: known[0], revenueCents: known[1], costCents: known[2] },
  withoutCost: { count: without[0], revenueCents: without[1] },
  expensesCents,
  profitCents,
});

describe('profit and loss', () => {
  it('adds up as by hand, in all, for each show and for each sale', async () => {
    const { owner, march, april, noCost } = await addBooks();
    // The sale that was taken back left its item behind, with a cost of 1,000.
    const onHand = { count: 4, costCents: 5_700, withoutCostCount: 1 };
    const marchReport = report([3, 26_500, 18_500], [1, 2_000], 18_250, -10_250);
    const aprilReport = report([1, 900, 100], [0, 0], 0, 800);
    const rest = report([1, 300, 0], [0, 0], 1_999, -1_699);

    expect(await totals(owner)).toEqual({
      currency: 'USD',
      ...report([5, 27_700, 18_600], [1, 2_000], 20_249, -11_149),
      onHand,
    });
    expect(await totals(owner, `showId=${march}`)).toEqual({
      currency: 'USD',
      ...marchReport,
      onHand,
    });
    const onDay = (date: string) => ({
      startsAt: `${date}T15:00:00.000Z`,
      endsAt: `${date}T23:00:00.000Z`,
      timeZone: 'America/Chicago',
    });
    expect(await byShow(owner)).toEqual({
      currency: 'USD',
      shows: [
        { show: { id: april, name: 'April Show', ...onDay('2026-04-11') }, ...aprilReport },
        { show: { id: march, name: 'March Show', ...onDay('2026-03-07') }, ...marchReport },
      ],
      withoutShow: rest,
      next: null,
    });

    const { sales: rows } = await bySale(owner);
    expect(rows.map((row) => [row.priceCents, row.costCents, row.profitCents])).toEqual(
      expect.arrayContaining([
        [12_000, 7_000, 5_000],
        [4_500, 6_000, -1_500],
        [2_000, null, null],
        [10_000, 5_500, 4_500],
        [900, 100, 800],
        [300, 0, 300],
      ]),
    );
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ priceCents: 300, show: null });
    expect(rows.find((row) => row.id === noCost.id)).toMatchObject({
      item: { id: noCost.itemId, title: '2024 Topps Chrome #1 Shohei Ohtani (base)' },
      show: { id: march, name: 'March Show' },
      soldAt: '2026-03-07T18:00:00.000Z',
    });
    expect((await bySale(owner, `showId=${april}`)).sales.map((row) => row.priceCents)).toEqual([
      900,
    ]);
  });

  it('is nothing for a new seller', async () => {
    const { owner } = await addShop();
    const nothing = report([0, 0, 0], [0, 0], 0, 0);
    const onHand = { count: 0, costCents: 0, withoutCostCount: 0 };
    expect(await totals(owner)).toEqual({ currency: 'USD', ...nothing, onHand });
    expect(await byShow(owner)).toMatchObject({ shows: [], withoutShow: nothing, next: null });
    expect(await bySale(owner)).toEqual({ sales: [], next: null });
  });

  it('changes when the owner fills in a cost after the sale', async () => {
    const { owner, march, noCost } = await addBooks();
    const url = `/v1/items/${noCost.itemId}`;
    const changed = await api.call(owner, 'PATCH', url, { version: 1, costCents: 500 });
    expect(changed.statusCode).toBe(200);
    expect(await totals(owner)).toMatchObject(report([6, 29_700, 19_100], [0, 0], 20_249, -9_649));
    const { sales: rows } = await bySale(owner, `showId=${march}`);
    expect(rows.find((row) => row.id === noCost.id)).toMatchObject({ profitCents: 1_500 });
  });

  it('follows a sale, and the same sale when it is taken back', async () => {
    const { owner, staff, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId, { costCents: 600 });
    const body = { clientId: randomUUID(), priceCents: 1_000, showId: null };
    const sold = await api.call(staff, 'POST', `/v1/items/${itemId}/mark-sold`, body);
    expect(await totals(owner)).toMatchObject({
      ...report([1, 1_000, 600], [0, 0], 0, 400),
      onHand: { count: 0, costCents: 0 },
    });
    await api.call(staff, 'POST', `/v1/sales/${sold.json<{ id: string }>().id}/undo`);
    expect(await totals(owner)).toMatchObject({
      ...report([0, 0, 0], [0, 0], 0, 0),
      onHand: { count: 1, costCents: 600 },
    });
    expect((await bySale(owner)).sales).toEqual([]);
  });

  it('can be more than fits in 32 bits', async () => {
    const { owner, sellerId } = await addShop();
    const most = 1_000_000_000;
    for (const cost of [most, 0, 0, 0, null, null, null]) {
      await addSale(sellerId, { price: most, cost });
    }
    for (let count = 0; count < 3; count += 1) await spend(owner, { amountCents: most });
    for (let count = 0; count < 3; count += 1) await api.addItem(sellerId, { costCents: most });
    expect(await totals(owner)).toMatchObject({
      ...report([4, 4 * most, most], [3, 3 * most], 3 * most, 0),
      onHand: { costCents: 3 * most },
    });
  });
});

describe('the days of a report', () => {
  it('are those of the seller, and both are included', async () => {
    const { owner, sellerId } = await addShop();
    const moments = [
      ['2026-03-07T04:59:59.999Z', 1], // the evening of March 6 in New York
      ['2026-03-07T05:00:00.000Z', 10],
      ['2026-03-08T04:59:59.999Z', 100],
      ['2026-03-08T05:00:00.000Z', 1_000], // the day when the clock changes, with 23 hours
      ['2026-03-09T03:59:59.999Z', 10_000],
      ['2026-03-09T04:00:00.000Z', 100_000],
    ] as const;
    for (const [at, price] of moments) await addSale(sellerId, { price, cost: 0, at });
    for (const [spentOn, amountCents] of [
      ['2026-03-06', 1],
      ['2026-03-07', 20],
      ['2026-03-08', 300],
      ['2026-03-09', 4_000],
    ]) {
      await spend(owner, { spentOn, amountCents });
    }
    const of = async (days: { from?: string; to?: string }, timeZone: string) => {
      const query = new URLSearchParams({ ...days, timeZone }).toString();
      const { sales: sold, expensesCents } = await totals(owner, query);
      const { sales: rows } = await bySale(owner, query);
      expect(rows.reduce((sum, row) => sum + row.priceCents, 0)).toBe(sold.revenueCents);
      return [sold.revenueCents, expensesCents];
    };
    const zone = 'America/New_York';
    const [saturday, sunday] = ['2026-03-07', '2026-03-08'];
    expect(await of({ from: saturday, to: saturday }, zone)).toEqual([110, 20]);
    expect(await of({ from: sunday, to: sunday }, zone)).toEqual([11_000, 300]);
    expect(await of({ from: saturday, to: sunday }, zone)).toEqual([11_110, 320]);
    expect(await of({ from: sunday }, zone)).toEqual([111_000, 4_300]);
    expect(await of({ to: saturday }, zone)).toEqual([111, 21]);
    expect(await of({ from: saturday, to: saturday }, 'america/new_york')).toEqual([110, 20]);
    // In London the evening in New York is the next day already.
    expect(await of({ from: saturday, to: saturday }, 'Europe/London')).toEqual([11, 20]);
  });

  it.each([
    ['from=2026-03-07', '/timeZone required'],
    ['to=2026-03-07', '/timeZone required'],
    ['from=2026-03-07&timeZone=EST', '/timeZone not_a_time_zone'],
    ['timeZone=Mars/Base', '/timeZone not_a_time_zone'],
    ['from=2026-03-08&to=2026-03-07&timeZone=America/Chicago', '/to before_from'],
    ['from=2026-02-30&timeZone=America/Chicago', '/from invalid_format'],
    ['from=0000-01-01&timeZone=America/Chicago', '/from invalid_format'],
    ['to=9999-12-31&timeZone=America/Chicago', '/to invalid_format'],
    ['showId=x', '/showId invalid_format'],
    ['sellerId=00000000-0000-4000-8000-000000000000', '/ unrecognized_keys'],
  ])('are refused: %s', async (query, detail) => {
    const { owner } = await addShop();
    for (const path of ['pnl', 'pnl/items']) {
      const response = await api.call(owner, 'GET', `/v1/seller/${path}?${query}`);
      expect(errorOf(response)).toEqual([400, 'invalid_request', detail]);
    }
  });

  it('can be the first and the last that exist', async () => {
    const { owner } = await addShop();
    const zone = 'timeZone=Pacific/Kiritimati';
    expect(await totals(owner, `from=2000-01-01&to=2099-12-31&${zone}`)).toMatchObject({
      profitCents: 0,
    });
  });
});

it('shows sales and shows in pages', async () => {
  const { owner, sellerId } = await addShop();
  const showIds: string[] = [];
  const saleIds: string[] = [];
  for (let index = 0; index < 5; index += 1) {
    const startsAt = new Date(Date.UTC(2026, 0, index < 2 ? 1 : index)); // two at the same moment
    const showId = await api.addShow({ startsAt });
    showIds.push(showId);
    const at = new Date(Date.UTC(2026, 5, index < 2 ? 1 : index)).toISOString();
    saleIds.push((await addSale(sellerId, { price: index, cost: 0, showId, at })).id);
  }
  const expected = (ids: string[]) => [
    ...ids.slice(2).toReversed(),
    ...ids.slice(0, 2).toSorted().toReversed(),
  ];
  const walk = async (page: (query: string) => Promise<{ ids: string[]; next: string | null }>) => {
    const pages: string[][] = [];
    let query = 'limit=2';
    for (;;) {
      const { ids, next } = await page(query);
      pages.push(ids);
      if (next === null) return pages;
      query = `limit=2&after=${next}`;
    }
  };
  const sold = await walk(async (query) => {
    const { sales: rows, next } = await bySale(owner, query);
    return { ids: rows.map((row) => row.id), next };
  });
  const there = await walk(async (query) => {
    const { shows, next, withoutShow } = await byShow(owner, query);
    expect(withoutShow.sales.count).toBe(0);
    return { ids: shows.map((row) => row.show.id), next };
  });
  expect([sold.flat(), sold.length]).toEqual([expected(saleIds), 3]);
  expect([there.flat(), there.length]).toEqual([expected(showIds), 3]);
  for (const path of ['pnl/items', 'pnl/shows', 'expenses']) {
    const response = await api.call(owner, 'GET', `/v1/seller/${path}?after=nonsense`);
    expect(errorOf(response)).toEqual([400, 'invalid_request', '/after not_a_cursor']);
  }
});

describe('an expense', () => {
  const NOTE = 'Table for Secretname';
  const list = (who: Person, query = '') =>
    get<{ expenses: Expense[]; next: string | null }>(who, `expenses?${query}`);
  const remove = (who: Person, id: string) => api.call(who, 'DELETE', `/v1/seller/expenses/${id}`);

  it('is added, listed and deleted, and its note stays out of the audit log', async () => {
    const { owner, sellerId } = await addShop();
    const showId = await api.addShow({ name: 'March Show' });
    await api.addBooth(showId, sellerId);
    const added = await spend(owner, { showId, amountCents: 15_000, note: ` ${NOTE} ` });
    expect([added.statusCode, added.headers['cache-control']]).toEqual([201, 'no-store']);
    const expense = added.json<Expense>();
    expect(expense).toEqual({
      id: expense.id,
      show: { id: showId, name: 'March Show' },
      spentOn: '2026-03-07',
      amountCents: 15_000,
      currency: 'USD',
      note: NOTE,
    });
    expect(await list(owner)).toEqual({ expenses: [expense], next: null });
    expect((await remove(owner, expense.id)).statusCode).toBe(204);
    expect(await list(owner)).toEqual({ expenses: [], next: null });
    expect(errorOf(await remove(owner, expense.id))).toEqual([404, 'not_found']);

    const entries = await api.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, expense.id))
      .orderBy(asc(auditLog.createdAt));
    const facts = { sellerId, showId, spentOn: '2026-03-07', amountCents: 15_000 };
    expect(entries).toMatchObject([
      { actorId: owner.id, entity: 'expense', action: 'expense.added', after: facts },
      { actorId: owner.id, entity: 'expense', action: 'expense.deleted', before: facts },
    ]);
    expect(JSON.stringify(entries)).not.toContain('Secretname');
  });

  it('that is sent twice is saved once', async () => {
    const { owner, sellerId } = await addShop();
    const body = { clientId: randomUUID() };
    const first = await spend(owner, body);
    const again = await spend(owner, { ...body, amountCents: 5, showId: randomUUID() });
    expect([first.statusCode, again.statusCode]).toEqual([201, 200]);
    expect(again.json()).toEqual(first.json());
    expect(await api.db.$count(expenses, eq(expenses.sellerId, sellerId))).toBe(1);
    // The same id from another seller is another expense.
    const other = await addShop();
    expect((await spend(other.owner, body)).statusCode).toBe(201);
  });

  it('that is sent several times at the same moment is saved once', async () => {
    const { owner, sellerId } = await addShop();
    // Many rounds, because the requests of one do not always meet.
    for (let round = 1; round <= 10; round += 1) {
      const body = { clientId: randomUUID() };
      const sent = await Promise.all(Array.from({ length: 6 }, () => spend(owner, body)));
      expect(sent.filter((response) => response.statusCode === 201)).toHaveLength(1);
      expect(sent.filter((response) => response.statusCode === 200)).toHaveLength(5);
      expect(new Set(sent.map((response) => response.json<Expense>().id)).size).toBe(1);
      expect(await api.db.$count(expenses, eq(expenses.sellerId, sellerId))).toBe(round);
    }
  });

  it('belongs to a show of the seller or to none', async () => {
    const [{ owner }, other] = [await addShop(), await addShop()];
    const showId = await api.addShow({
      startsAt: new Date(Date.now() - 9 * DAY),
      endsAt: new Date(Date.now() - 8 * DAY),
    });
    await api.addBooth(showId, other.sellerId);
    expect(errorOf(await spend(owner, { showId }))).toEqual([409, 'not_at_show']);
    expect((await spend(other.owner, { showId })).statusCode).toBe(201);
  });

  it.each([
    ['an amount of 0', { amountCents: 0 }],
    ['an amount below 0', { amountCents: -5 }],
    ['too much', { amountCents: 1_000_000_001 }],
    ['no show or null', { showId: undefined }],
    ['no note', { note: '  ' }],
    ['a long note', { note: 'x'.repeat(201) }],
    ['a note with two lines', { note: 'one\ntwo' }],
    ['a note that Postgres cannot store', { note: 'a\u0000b' }],
    ['a day that is none', { spentOn: '2026-02-30' }],
    ['a day before Postgres can count', { spentOn: '0000-01-01' }],
    ['a time', { spentOn: '2026-02-20T10:00:00Z' }],
  ])('is refused with %s', async (_name, body) => {
    const { owner, sellerId } = await addShop();
    const response = await spend(owner, body);
    expect(errorOf(response).slice(0, 2)).toEqual([400, 'invalid_request']);
    expect(await api.db.$count(expenses, eq(expenses.sellerId, sellerId))).toBe(0);
  });

  it('comes in pages, the newest day first', async () => {
    const { owner, sellerId } = await addShop();
    const showId = await api.addShow();
    await api.addBooth(showId, sellerId);
    const days = ['2026-03-07', '2026-03-07', '2026-03-07', '2026-03-09', '2024-02-29'];
    const added: Expense[] = [];
    for (const [index, spentOn] of days.entries()) {
      const where = index === 3 ? { showId } : {};
      added.push((await spend(owner, { spentOn, ...where })).json<Expense>());
    }
    const found: Expense[] = [];
    let query = 'limit=2';
    for (let page = 0; page < 3; page += 1) {
      const { expenses: rows, next } = await list(owner, query);
      found.push(...rows);
      query = `limit=2&after=${next}`;
      expect(next === null).toBe(page === 2);
    }
    const key = (expense: Expense) => `${expense.spentOn} ${expense.id}`;
    expect(found.map(key)).toEqual(added.map(key).toSorted().toReversed());
    const atShow = await list(owner, `showId=${showId}`);
    expect(atShow.expenses.map((expense) => expense.spentOn)).toEqual(['2026-03-09']);
  });
});

describe('costs, profit and expenses', () => {
  const COST = 76_543;
  const SPENT = 65_432;
  const PRICE = 87_654;

  it('are only for the owner', async () => {
    const { owner, staff, sellerId } = await addShop();
    const buyer = await api.addPerson();
    const itemId = await api.addItem(sellerId, { costCents: COST, visibility: 'live' });
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id, status: 'accepted' });
    const added = (await spend(owner, { amountCents: SPENT, note: 'Hotel' })).json<Expense>();
    const body = { clientId: randomUUID(), priceCents: PRICE, showId: null, offerId };
    const sell = (who: Person) => api.call(who, 'POST', `/v1/items/${itemId}/mark-sold`, body);
    const sold = await sell(staff);
    const saleId = sold.json<{ id: string }>().id;

    const seen = [
      sold,
      await sell(owner),
      await api.call(staff, 'GET', '/v1/sales?as=seller'),
      await api.call(owner, 'GET', '/v1/sales?as=seller'),
      await api.call(buyer, 'GET', '/v1/sales?as=buyer'),
      await api.call(staff, 'GET', `/v1/items/${itemId}`),
      await api.call(staff, 'GET', '/v1/items'),
    ];
    const other = await addShop();
    const refused: [string, 'GET' | 'POST' | 'DELETE', string, Record<string, unknown>?][] = [
      ['totals', 'GET', '/v1/seller/pnl'],
      ['shows', 'GET', '/v1/seller/pnl/shows'],
      ['items', 'GET', '/v1/seller/pnl/items'],
      ['expenses', 'GET', '/v1/seller/expenses'],
      ['delete', 'DELETE', `/v1/seller/expenses/${added.id}`],
    ];
    for (const [name, method, url] of refused) {
      for (const who of [staff, buyer]) {
        expect([name, errorOf(await api.call(who, method, url))]).toEqual([
          name,
          [403, 'forbidden'],
        ]);
      }
      seen.push(await api.call(other.owner, method, url));
    }
    expect(errorOf(await spend(staff))).toEqual([403, 'forbidden']);
    seen.push(await api.call(staff, 'POST', `/v1/sales/${saleId}/undo`));

    const text = seen.map((response) => response.body).join('\n');
    const secrets = [COST, SPENT, PRICE - COST, PRICE - COST - SPENT].map(String);
    expect(text).toContain(String(PRICE));
    expect([...secrets, 'Hotel', added.id].filter((secret) => text.includes(secret))).toEqual([]);
    const theirs = seen.slice(7, -1).map((response) => response.body);
    expect(theirs.filter((one) => one.includes(String(PRICE)) || one.includes(saleId))).toEqual([]);
    expect(await list(owner)).toEqual([added.id]);
  });

  const list = async (who: Person) =>
    (await get<{ expenses: Expense[] }>(who, 'expenses')).expenses.map((expense) => expense.id);

  it('of the own account never mix with those of an employer', async () => {
    const [mine, employer] = [await addShop(), await addShop()];
    await api.addStaff(employer.sellerId, mine.owner);
    await addSale(employer.sellerId, { price: PRICE, cost: COST });
    await spend(employer.owner, { amountCents: SPENT });
    await addSale(mine.sellerId, { price: 500, cost: 200 });
    expect(await totals(mine.owner)).toMatchObject(report([1, 500, 200], [0, 0], 0, 300));
    expect((await bySale(mine.owner)).sales).toHaveLength(1);
    expect(await list(mine.owner)).toEqual([]);
  });
});

it('never fails', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
