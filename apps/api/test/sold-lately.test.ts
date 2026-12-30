import { randomUUID } from 'node:crypto';

import { sales, sellerAccounts } from '@app/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { loadSoldLately } from '../src/sold-lately.ts';
import { AT_BOOTH, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const ZONE = 'America/Chicago';
const URL = '/v1/seller/sold-lately';
interface Lately {
  currency: string;
  timeZone: string;
  days: { date: string; count: number; revenueCents: number }[];
}

async function addShop(plan: 'free' | 'team' = 'team') {
  const [owner, staff] = [await api.addPerson(), await api.addPerson()];
  const sellerId = await api.addSeller(owner, { plan });
  await api.addStaff(sellerId, staff);
  return { owner, staff, sellerId };
}
async function addSale(sellerId: string, priceCents: number, at: string | Date): Promise<void> {
  const itemId = await api.addItem(sellerId, { costCents: 76_543, saleState: 'completed' });
  const isThis = eq(sellerAccounts.id, sellerId);
  const [seller] = await api.db.select().from(sellerAccounts).where(isThis);
  await api.db.insert(sales).values({
    ...AT_BOOTH,
    id: randomUUID(),
    itemId,
    sellerId,
    soldBy: seller?.ownerUserId ?? '',
    priceCents,
    soldAt: new Date(at),
  });
}
async function lately(who: Person, query = `timeZone=${ZONE}`): Promise<Lately> {
  const response = await api.call(who, 'GET', `${URL}?${query}`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<Lately>();
}
/** At a fixed time, which no request can choose. */
const at = async (now: string, sellerId: string, timeZone = ZONE) => {
  const { days } = await loadSoldLately(api.db, sellerId, timeZone, new Date(now));
  return days.map(({ date, count, revenueCents }) => `${date.slice(5)} ${count} ${revenueCents}`);
};
const NOTHING = { count: 0, revenueCents: 0 };

describe('what was sold in the last 7 days', () => {
  it('is nothing for a new shop, and each day is there all the same', async () => {
    const { owner } = await addShop();
    const { days, ...rest } = await lately(owner);
    expect(rest).toEqual({ currency: 'USD', timeZone: ZONE });
    expect(days).toHaveLength(7);
    expect(days.every(({ count, revenueCents }) => count === 0 && revenueCents === 0)).toBe(true);
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: ZONE }).format(new Date());
    expect(days.at(-1)).toEqual({ date: today, ...NOTHING });
    expect(days.map(({ date }) => date)).toEqual(days.map(({ date }) => date).toSorted());
  });

  it('adds up as by hand, each day on the clock of the seller', async () => {
    const { sellerId } = await addShop();
    const other = await addShop();
    for (const [moment, cents] of [
      ['2026-12-24T05:59:59.999Z', 1], // the evening of the day before the first one
      ['2026-12-24T06:00:00.000Z', 20],
      ['2026-12-25T05:59:59.999Z', 300],
      ['2026-12-28T18:00:00.000Z', 4_000],
      ['2026-12-30T06:00:00.000Z', 50_000],
      ['2026-12-30T21:00:00.000Z', 0], // given away
    ] as const) {
      await addSale(sellerId, cents, moment);
    }
    await addSale(other.sellerId, 999_999, '2026-12-30T21:00:00.000Z');
    // 22:30 in Chicago, and the next day in UTC.
    expect(await at('2026-12-31T04:30:00Z', sellerId)).toEqual([
      '12-24 2 320',
      '12-25 0 0',
      '12-26 0 0',
      '12-27 0 0',
      '12-28 1 4000',
      '12-29 0 0',
      '12-30 2 50000',
    ]);
    // For somebody in London it is another day, and other days.
    const there = await at('2026-12-31T04:30:00Z', sellerId, 'Europe/London');
    expect([there[0], there.at(-2), there.at(-1)]).toEqual([
      '12-25 1 300',
      '12-30 2 50000',
      '12-31 0 0',
    ]);
  });

  it('is right on the days when the clock changes', async () => {
    const { sellerId } = await addShop();
    for (const [moment, cents] of [
      ['2026-03-08T05:59:59.999Z', 1],
      ['2026-03-08T06:00:00.000Z', 10], // the day with 23 hours
      ['2026-03-09T04:59:59.999Z', 100],
      ['2026-03-09T05:00:00.000Z', 1_000],
      ['2026-11-01T05:00:00.000Z', 10], // the one with 25
      ['2026-11-02T05:59:59.999Z', 100],
      ['2026-11-02T06:00:00.000Z', 1_000],
    ] as const) {
      await addSale(sellerId, cents, moment);
    }
    expect((await at('2026-03-09T12:00:00Z', sellerId)).slice(-3)).toEqual([
      '03-07 1 1',
      '03-08 2 110',
      '03-09 1 1000',
    ]);
    expect((await at('2026-11-02T12:00:00Z', sellerId)).slice(-3)).toEqual([
      '10-31 0 0',
      '11-01 2 110',
      '11-02 1 1000',
    ]);
  });

  it('counts a sale online from the payment on, with its postage, and none that went back', async () => {
    const { owner, sellerId } = await addShop();
    const sell = async (values: Parameters<TestApi['addOnlineSale']>[1]) =>
      api.addOnlineSale(await api.addItem(sellerId), values);
    const states = ['sold', 'shipped', 'delivered', 'disputed', 'completed'] as const;
    for (const state of states) await sell({ state, priceCents: 1_000 });
    await sell({ priceCents: 2_000, shippingPaidBy: 'buyer', shippingCents: 500 });
    for (const state of ['reserved', 'cancelled', 'refunded'] as const) {
      await sell({ state, priceCents: 90_000 });
    }
    await addSale(sellerId, 700, new Date());
    const { days } = await lately(owner);
    expect(days.at(-1)).toMatchObject({ count: 7, revenueCents: 8_200 });
    expect(days.slice(0, -1)).toEqual(days.slice(0, -1).map(({ date }) => ({ date, ...NOTHING })));
    // The same as in the report of this day.
    const day = days.at(-1)?.date;
    const query = `from=${day}&to=${day}&timeZone=${ZONE}`;
    const report = await api.call(owner, 'GET', `/v1/seller/pnl?${query}`);
    expect(report.json<{ sales: unknown }>().sales).toMatchObject({
      count: 7,
      revenueCents: 8_200,
    });
  });

  it('can be more than fits in 32 bits', async () => {
    const { owner, sellerId } = await addShop();
    for (let count = 0; count < 4; count += 1) await addSale(sellerId, 1_000_000_000, new Date());
    expect((await lately(owner)).days.at(-1)).toMatchObject({ revenueCents: 4_000_000_000 });
  });

  it('follows a sale, also one that a phone sends hours later', async () => {
    const { owner, staff, sellerId } = await addShop();
    const itemId = await api.addItem(sellerId);
    const soldAt = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const body = { clientId: randomUUID(), priceCents: 1_000, showId: null, soldAt };
    await api.call(staff, 'POST', `/v1/items/${itemId}/mark-sold`, body);
    const { days } = await lately(owner);
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: ZONE }).format(new Date(soldAt));
    expect(days.filter(({ count }) => count > 0)).toEqual([
      { date: day, count: 1, revenueCents: 1_000 },
    ]);
  });
});

describe('who sees it', () => {
  it('is whoever sees the sales of the shop, in every plan, and never what a card cost', async () => {
    for (const plan of ['free', 'team'] as const) {
      const { owner, staff, sellerId } = await addShop(plan);
      await addSale(sellerId, 4_500, new Date());
      const [first, second] = [await lately(owner), await lately(staff)];
      expect(first.days.at(-1)).toMatchObject({ count: 1, revenueCents: 4_500 });
      expect(second).toEqual(first);
      expect(JSON.stringify(first)).not.toMatch(/cost|profit|fee|76543/i);
    }
  });

  it('is nobody else, not even that there is such a shop', async () => {
    const { sellerId } = await addShop();
    const [other, buyer] = [await addShop(), await api.addPerson()];
    const ask = async (who: Person, id: string) => {
      const response = await api.call(who, 'GET', `${URL}?timeZone=${ZONE}&sellerId=${id}`);
      return `${response.statusCode} ${response.json<{ error: { code: string } }>().error.code}`;
    };
    expect(await ask(other.owner, sellerId)).toBe('404 not_found');
    expect(await ask(other.owner, randomUUID())).toBe('404 not_found');
    expect(await ask(buyer, sellerId)).toBe('403 forbidden');
  });

  it('is about the shop that somebody names, who works for two', async () => {
    const [first, second] = [await addShop(), await addShop()];
    await api.addStaff(second.sellerId, first.owner);
    await addSale(second.sellerId, 800, new Date());
    const refused = await api.call(first.owner, 'GET', `${URL}?timeZone=${ZONE}`);
    expect(refused.statusCode).toBe(400);
    const of = (id: string) => lately(first.owner, `timeZone=${ZONE}&sellerId=${id}`);
    expect((await of(second.sellerId)).days.at(-1)).toMatchObject({ revenueCents: 800 });
    expect((await of(first.sellerId)).days.at(-1)).toMatchObject({ revenueCents: 0 });
  });

  it.each([
    ['', '/timeZone invalid_type'],
    ['timeZone=EST', '/timeZone not_a_time_zone'],
    ['timeZone=Mars/Base', '/timeZone not_a_time_zone'],
    [`timeZone=${'x/'.repeat(40)}`, '/timeZone too_big'],
    [`timeZone=${ZONE}&days=400`, '/ unrecognized_keys'],
  ])('and with a request that is wrong nobody: %s', async (query, detail) => {
    const { owner } = await addShop();
    const response = await api.call(owner, 'GET', `${URL}?${query}`);
    const { error } = response.json<{
      error: { code: string; details: { path: string; issue: string }[] };
    }>();
    expect([response.statusCode, error.code]).toEqual([400, 'invalid_request']);
    expect(error.details.map(({ path, issue }) => `${path} ${issue}`)).toEqual([detail]);
  });

  it('knows a zone however somebody writes it', async () => {
    const { owner } = await addShop();
    expect((await lately(owner, 'timeZone=america/chicago')).timeZone).toBe(ZONE);
  });
});

it('is quick for a shop with 10,000 sales, and reads only those of these days', async () => {
  const { owner, sellerId } = await addShop();
  const cardId = await api.addCard();
  await api.db.execute(sql`
    with made as (
      insert into app.items (seller_id, card_id, sale_state) select ${sellerId}, ${cardId}, 'completed'
      from generate_series(1, 10000) returning id
    ), counted as (select id, row_number() over () as n from made)
    insert into app.sales (id, item_id, seller_id, sold_by, channel, state, payment_state, price_cents, sold_at, completed_at)
    select gen_random_uuid(), id, ${sellerId}, ${owner.id}, 'booth', 'completed', 'none', 100,
      now() - n * interval '30 minutes', now() from counted`);
  await api.db.execute(sql`analyze app.sales`);
  let slowest = 0;
  for (let run = 0; run < 3; run += 1) {
    const start = performance.now();
    const { days } = await lately(owner);
    slowest = Math.max(slowest, performance.now() - start);
    expect(days.reduce((sum, { count }) => sum + count, 0)).toBeGreaterThan(280);
  }
  expect(slowest).toBeLessThan(1_000);
});
