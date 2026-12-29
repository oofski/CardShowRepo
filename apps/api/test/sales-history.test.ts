import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { cardJoins, type items, type sales, sealedProducts } from '@app/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { startTestClock } from '../../../test/test-clock.ts';
import { loadSalesHistory } from '../src/sales-history.ts';
import { DAY, startTestApi, type TestApi } from './test-api.ts';

const { historyPoints } = businessConfig.comps;

let api: TestApi;
let sellerId: string;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  await startTestClock(api.database);
  sellerId = await api.addSeller(await api.addPerson());
});
/** Noon, so that no day ends in the middle of a test. */
beforeEach(() => goTo(at(0)));
afterAll(() => api.close());

const TODAY = Date.parse(new Date().toISOString().slice(0, 10));
const dayOf = (ago: number) => new Date(TODAY - ago * DAY).toISOString().slice(0, 10);
const at = (ago: number, time = '12:00:00') => new Date(`${dayOf(ago)}T${time}Z`);
/** What Postgres takes for now. That of the clock itself only knows minutes after the last hour. */
const goTo = (now: Date) =>
  api.database.query(`update clock.ahead set by = $1::timestamptz - pg_catalog.now()`, [now]);

interface History {
  card: { id: string } | null;
  sealedProduct: { id: string } | null;
  currency: string;
  range: string;
  from: string;
  to: string;
  count: number;
  highCents: number | null;
  lowCents: number | null;
  last: { totalCents: number; soldOn: string } | null;
  points: { soldOn: string; totalCents: number; source: string }[];
  leftOut: number;
}
async function read(path: string): Promise<History> {
  const response = await api.call(undefined, 'GET', `/v1${path}`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<History>();
}
const ofCard = (cardId: string, query = 'range=30d&raw=true') =>
  read(`/cards/${cardId}/sales-history?${query}`);
const ofBox = (boxId: string, range = '30d') =>
  read(`/boxes/${boxId}/sales-history?range=${range}`);
const centsOf = ({ points }: History) => points.map(({ totalCents }) => totalCents);
const point = (totalCents: number, ago: number) => ({
  soldOn: dayOf(ago),
  totalCents,
  source: 'own',
});

/** Without a grade it is a card without a slab. */
async function sell(
  copy: Partial<typeof items.$inferInsert>,
  priceCents: number,
  soldAt: Date,
  values: Partial<typeof sales.$inferInsert> = {},
) {
  const itemId = await api.addItem(sellerId, { ...copy, visibility: 'live' });
  await api.addPublicSale(itemId, { priceCents, soldAt, ...values });
}
const slab = (grader: 'PSA' | 'BGS', grade: string) => ({ grader, grade, certNumber: '84512277' });

async function addBox(values: Partial<typeof sealedProducts.$inferInsert> = {}): Promise<string> {
  const id = randomUUID();
  await api.db.insert(sealedProducts).values({
    id,
    sport: 'baseball',
    brand: 'Topps',
    year: '2024',
    name: 'Chrome',
    boxType: 'blaster',
    searchWords: [],
    source: 'test list',
    ...values,
  });
  return id;
}

describe('the days that count', () => {
  it.each([
    ['30d', 30],
    ['90d', 90],
    ['1y', 365],
  ])('%s are today and the days before, from midnight to midnight in UTC', async (range, days) => {
    const cardId = await api.addCard();
    const first = days - 1;
    await sell({ cardId }, 900_000, at(first + 1, '23:59:59'));
    await sell({ cardId }, 1_000, at(first, '00:00:01'));
    await sell({ cardId }, 3_000, at(first - 1, '00:00:00'));
    await sell({ cardId }, 2_000, at(0, '11:59:59'), {
      shippingPaidBy: 'buyer',
      shippingCents: 450,
    });
    const { card, ...others } = await ofCard(cardId, `raw=true&range=${range}`);
    expect(card).toMatchObject({ id: cardId });
    // All that is there, so nothing of who, which copy or at what time.
    expect(others).toEqual({
      sealedProduct: null,
      currency: 'USD',
      range,
      from: dayOf(first),
      to: dayOf(0),
      count: 3,
      highCents: 3_000,
      lowCents: 1_000,
      last: { totalCents: 2_450, soldOn: dayOf(0) },
      points: [point(2_450, 0), point(3_000, first - 1), point(1_000, first)],
      leftOut: 0,
    });
  });

  it('take a sale out at midnight, and not at the second of its payment', async () => {
    const cardId = await api.addCard();
    await sell({ cardId }, 1_000, at(29, '12:30:00'));
    for (const [now, count] of [
      [at(0, '12:29:00'), 1],
      [at(0, '12:31:00'), 1],
      [at(0, '23:59:00'), 1],
      [at(-1, '00:00:00'), 0],
    ] as const) {
      await goTo(now);
      const found = await ofCard(cardId);
      expect({ now, count: found.count, to: found.to }).toEqual({
        now,
        count,
        to: now.toISOString().slice(0, 10),
      });
    }
  });

  it('are those of UTC, whatever the time zone of the database is', async () => {
    const cardId = await api.addCard();
    await sell({ cardId }, 1_000, at(364, '00:00:01'));
    await sell({ cardId }, 9_000, at(365, '23:59:59'));
    for (const zone of ['America/Chicago', 'Pacific/Kiritimati']) {
      const found = await api.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('timezone', ${zone}, true)`);
        return loadSalesHistory(tx, { cardId, slab: null }, '1y');
      });
      expect({ zone, ...found }).toMatchObject({
        zone,
        from: dayOf(364),
        to: dayOf(0),
        points: [point(1_000, 364)],
      });
    }
  });
});

describe('the sales of a card', () => {
  it('are only those of one grade, or only those without a slab', async () => {
    const cardId = await api.addCard();
    for (const [copy, cents] of [
      [{}, 1_000],
      [slab('PSA', '9'), 2_000],
      [slab('PSA', '9 OC'), 3_000],
      [slab('PSA', '10'), 4_000],
      [slab('BGS', '9'), 5_000],
    ] as const) {
      await sell({ ...copy, cardId }, cents, at(1));
    }
    await sell({ cardId: await api.addCard() }, 6_000, at(1));
    for (const [query, cents] of [
      ['raw=true', 1_000],
      ['grader=PSA&grade=9', 2_000],
      ['grader=PSA&grade=mint%209%20(oc)', 3_000],
      ['grader=PSA&grade=10', 4_000],
      ['grader=BGS&grade=9', 5_000],
    ] as const) {
      expect({ query, ...(await ofCard(cardId, `range=90d&${query}`)) }).toMatchObject({
        query,
        count: 1,
        highCents: cents,
        lowCents: cents,
        last: { totalCents: cents, soldOn: dayOf(1) },
        points: [point(cents, 1)],
      });
    }
  });

  it('are not there without a grade, a range, or with a word that nobody knows', async () => {
    const [card, box] = [`/cards/${await api.addCard()}`, `/boxes/${await addBox()}`];
    const answerTo = async (path: string) => {
      const response = await api.call(undefined, 'GET', `/v1${path}`);
      const [detail] =
        response.json<{ error: { details?: { path: string; issue: string }[] } }>().error.details ??
        [];
      return `${response.statusCode} ${detail?.path} ${detail?.issue}`;
    };
    const both = 'grader=PSA&grade=9';
    expect([
      await answerTo(`${card}/sales-history?range=30d`),
      await answerTo(`${card}/sales-history?range=30d&grader=PSA`),
      await answerTo(`${card}/sales-history?range=30d&grade=9`),
      await answerTo(`${card}/sales-history?range=30d&${both}&raw=true`),
      await answerTo(`${card}/sales-history?range=30d&grader=PSA&grade=11`),
    ]).toEqual([
      '400 /grader required',
      '400 /grade required',
      '400 /grader required',
      '400 /raw not_with_a_grade',
      '400 /grade not_a_grade',
    ]);
    for (const path of [
      `${card}/sales-history?${both}`,
      `${card}/sales-history?${both}&range=7d`,
      `${card}/sales-history?${both}&range=30d&limit=5`,
      `${box}/sales-history`,
      `${box}/sales-history?range=all`,
      `${box}/sales-history?range=30d&raw=true`,
    ]) {
      expect([path, await answerTo(path)]).toEqual([path, expect.stringMatching(/^400 /)]);
    }
  });

  it('come by price within one day, and not by time', async () => {
    const cardId = await api.addCard();
    for (const [cents, ago, time] of [
      [2_000, 2, '08:00:00'],
      [4_000, 2, '09:00:00'],
      [1_000, 2, '10:00:00'],
      [3_000, 2, '11:00:00'],
      [1_500, 3, '23:00:00'],
      [500, 1, '05:00:00'],
      [700, 1, '04:00:00'],
    ] as const) {
      await sell({ cardId }, cents, at(ago, time));
    }
    const found = await ofCard(cardId);
    expect(centsOf(found)).toEqual([700, 500, 4_000, 3_000, 2_000, 1_000, 1_500]);
    // The last one by day. That of 500 was paid later, and nothing here says so.
    expect(found.last).toEqual({ totalCents: 700, soldOn: dayOf(1) });
  });

  it(`are the newest ${historyPoints}, and the numbers are about all of them`, async () => {
    const cardId = await api.addCard();
    const buyerId = (await api.addPerson()).id;
    const add = (cents: number, ago: number) => sell({ cardId }, cents, at(ago), { buyerId });
    // The highest and the lowest are the oldest, so they are not among the points.
    await add(99_000, 20);
    await add(500, 19);
    expect(await ofCard(cardId)).toMatchObject({ count: 2, leftOut: 0 });
    for (let index = 0; index < historyPoints; index += 1) await add(1_000 + index, index % 10);
    const found = await ofCard(cardId);
    expect(found).toMatchObject({
      count: historyPoints + 2,
      highCents: 99_000,
      lowCents: 500,
      last: { totalCents: 1_000 + historyPoints - 10, soldOn: dayOf(0) },
      leftOut: 2,
    });
    expect(found.points).toHaveLength(historyPoints);
    expect(found.points.at(-1)).toEqual(point(1_009, 9));

    // One more of today. The oldest day in the points then loses its lowest price, and keeps the others.
    await add(1_005, 0);
    const after = await ofCard(cardId);
    expect(after).toMatchObject({ count: historyPoints + 3, lowCents: 500, leftOut: 3 });
    expect(after.points).toHaveLength(historyPoints);
    expect(after.points.at(-1)).toEqual(point(1_019, 9));
  });

  it('are those of the card that an old link was joined to', async () => {
    const [cardId, oldId] = [await api.addCard(), randomUUID()];
    const admin = await api.addPerson({}, { isAdmin: true });
    await api.db
      .insert(cardJoins)
      .values({ id: oldId, intoCardId: cardId, identityKey: 'an|old|name', madeBy: admin.id });
    await sell({ cardId }, 7_000, at(1));
    const found = await ofCard(oldId);
    expect(found).toMatchObject({ card: { id: cardId }, count: 1 });
    expect(found).toEqual(await ofCard(cardId));
  });
});

it('has the sales of a sealed box', async () => {
  const [sealedProductId, other] = [await addBox(), await addBox()];
  const sellBox = (id: string, cents: number, soldAt: Date) =>
    sell({ cardId: null, sealedProductId: id }, cents, soldAt);
  await sellBox(sealedProductId, 12_000, at(3));
  await sellBox(sealedProductId, 9_000, at(40));
  await sellBox(other, 1_000, at(1));
  const { sealedProduct, ...others } = await ofBox(sealedProductId, '90d');
  expect(sealedProduct).toMatchObject({ id: sealedProductId });
  expect(others).toEqual({
    card: null,
    currency: 'USD',
    range: '90d',
    from: dayOf(89),
    to: dayOf(0),
    count: 2,
    highCents: 12_000,
    lowCents: 9_000,
    last: { totalCents: 12_000, soldOn: dayOf(3) },
    points: [point(12_000, 3), point(9_000, 40)],
    leftOut: 0,
  });
  expect(centsOf(await ofBox(sealedProductId))).toEqual([12_000]);
});

it('says so when there is no sale', async () => {
  const nothing = {
    currency: 'USD',
    range: '30d',
    from: dayOf(29),
    to: dayOf(0),
    count: 0,
    highCents: null,
    lowCents: null,
    last: null,
    points: [],
    leftOut: 0,
  };
  const [cardId, boxId] = [await api.addCard(), await addBox()];
  await sell({ ...slab('PSA', '10'), cardId }, 5_000, at(1)); // another grade
  expect(await ofCard(cardId)).toMatchObject({ ...nothing, sealedProduct: null });
  expect(await ofBox(boxId)).toMatchObject({ ...nothing, card: null });
});

it('has nothing for a card or a box that is not public', async () => {
  const typed = { source: 'seller' };
  const privateCard = await api.addCard(typed);
  await api.addItem(sellerId, { cardId: privateCard });
  const privateBox = await addBox(typed);
  await api.addItem(sellerId, { cardId: null, sealedProductId: privateBox });
  for (const [path, says] of [
    [`/cards/${privateCard}`, 'There is no such card'],
    [`/cards/${await api.addCard({ ...typed, sellerId })}`, 'There is no such card'],
    [`/cards/${randomUUID()}`, 'There is no such card'],
    [`/boxes/${privateBox}`, 'There is no such box'],
    [`/boxes/${randomUUID()}`, 'There is no such box'],
  ] as const) {
    const query = path.startsWith('/cards') ? '&raw=true' : '';
    const response = await api.call(undefined, 'GET', `/v1${path}/sales-history?range=30d${query}`);
    expect([response.statusCode, response.body]).toEqual([404, expect.stringContaining(says)]);
  }
});
