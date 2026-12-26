import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { cards, type items, type sales } from '@app/db';
import { addSampleData } from '@app/db/testing';
import { GRADERS, GRADES } from '@app/domain';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { DAY, startTestApi, type TestApi } from './test-api.ts';

const { days, newestSellers, typicalFromSellers } = businessConfig.comps;

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => api.close());

interface Comps {
  days: number;
  sales: {
    source: string;
    slab: { grader: string; grade: string } | null;
    totalCents: number;
    soldOn: string;
  }[];
  next: string | null;
  elsewhere: { words: string; sites: { site: string; url: string; hasSearch: boolean }[] };
}
interface Typical {
  lowCents: number;
  medianCents: number;
  highCents: number;
  sellers: number;
  since: string;
}
interface Sales {
  count: number;
  lastCents: number | null;
  lastSoldOn: string | null;
  typical: Typical | null;
}
async function read<T>(path: string): Promise<T> {
  const response = await api.call(undefined, 'GET', path);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<T>();
}
const compsOf = (cardId: string, query = '') => read<Comps>(`/v1/cards/${cardId}/comps${query}`);
/** What the page of a card with one grade says about its sales. */
const salesOf = async (cardId: string) => {
  const { grades } = await read<{ grades: { sales: Sales }[] }>(`/v1/cards/${cardId}/market`);
  expect(grades).toHaveLength(1);
  return grades[0]?.sales;
};

const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const NOW = Date.now(); // one for the whole file, so that no day ends in the middle of a test
const daysAgo = (count: number) => new Date(NOW - count * DAY);
const addSeller = async () => api.addSeller(await api.addPerson());
type Copy = Partial<typeof items.$inferInsert>;
/** A sale so many days ago, of a card without a slab unless the copy says otherwise. */
async function sell(
  sellerId: string,
  copy: Copy,
  priceCents: number,
  ago: number,
  values: Partial<typeof sales.$inferInsert> = {},
) {
  const itemId = await api.addItem(sellerId, { ...copy, visibility: 'live' });
  return api.addPublicSale(itemId, { priceCents, soldAt: daysAgo(ago), ...values });
}
const slab = (grader: 'PSA' | 'BGS', grade: string) => ({ grader, grade, certNumber: '84512277' });

describe('the sales of a card', () => {
  it('are there with the grade, what was paid with shipping, and the day, the newest first', async () => {
    const [cardId, sellerId] = [await api.addCard(), await addSeller()];
    const add = (copy: Copy, cents: number, ago: number, shippingCents = 0) =>
      sell(sellerId, { ...copy, cardId }, cents, ago, {
        shippingPaidBy: shippingCents > 0 ? 'buyer' : 'seller',
        shippingCents,
      });
    await add(slab('PSA', '9'), 9_000, 3);
    await add(slab('PSA', '9 OC'), 5_000, 1);
    await add({}, 1_000, 2, 450);
    await add(slab('PSA', '10'), 30_000, days + 1); // too old
    await sell(sellerId, { cardId: await api.addCard() }, 700, 0); // another card

    const sale = (grade: string | null, totalCents: number, ago: number) => ({
      source: 'own',
      slab: grade === null ? null : { grader: 'PSA', grade },
      totalCents,
      soldOn: dayOf(daysAgo(ago)),
    });
    const [offCentre, raw, nine] = [
      sale('9 OC', 5_000, 1),
      sale(null, 1_450, 2),
      sale('9', 9_000, 3),
    ];
    expect(await compsOf(cardId)).toMatchObject({
      card: { id: cardId },
      currency: 'USD',
      days,
      sales: [offCentre, raw, nine],
      next: null,
    });
    expect((await compsOf(cardId, '?grader=PSA&grade=9')).sales).toEqual([nine]);
    expect((await compsOf(cardId, '?grader=PSA&grade=mint%209%20(oc)')).sales).toEqual([offCentre]);
    expect((await compsOf(cardId, '?raw=true')).sales).toEqual([raw]);
    expect((await compsOf(cardId, '?grader=BGS&grade=9')).sales).toEqual([]);
  });

  it('come in pages, and end with a mark that is not one of them', async () => {
    const [cardId, sellerId] = [await api.addCard(), await addSeller()];
    const soldAt = daysAgo(4);
    for (let index = 0; index < 7; index += 1) {
      // The first three at the same moment.
      const moment = { soldAt: index < 3 ? soldAt : daysAgo(3 - index / 10) };
      await sell(sellerId, { cardId }, 1_000 + index, 0, moment);
    }
    const all = (await compsOf(cardId)).sales.map((sale) => sale.totalCents);
    expect(all.slice(0, 4)).toEqual([1_006, 1_005, 1_004, 1_003]);
    const first = await compsOf(cardId, '?limit=5');
    const second = await compsOf(cardId, `?limit=5&after=${first.next}`);
    expect([...first.sales, ...second.sales].map((sale) => sale.totalCents)).toEqual(all);
    expect(second.next).toBeNull();

    // Newer than all of them, so it has everything after it.
    const other = await sell(sellerId, { cardId: await api.addCard() }, 1_000, 0);
    const marks = [other.saleId, randomUUID()];
    for (const after of marks) {
      expect(await compsOf(cardId, `?after=${after}`)).toMatchObject({ sales: [], next: null });
    }
  });

  it('are asked for with a whole grade or none', async () => {
    const cardId = await api.addCard();
    const issueOf = async (query: string) => {
      const response = await api.call(undefined, 'GET', `/v1/cards/${cardId}/comps?${query}`);
      const [detail] = response.json<{ error: { details: { path: string; issue: string }[] } }>()
        .error.details;
      return `${response.statusCode} ${detail?.path} ${detail?.issue}`;
    };
    expect([
      await issueOf('grader=PSA'),
      await issueOf('grade=9'),
      await issueOf('grader=PSA&grade=9&raw=true'),
      await issueOf('grader=PSA&grade=11'),
    ]).toEqual([
      '400 /grade required',
      '400 /grader required',
      '400 /raw not_with_a_grade',
      '400 /grade not_a_grade',
    ]);
    for (const grader of GRADERS) {
      for (const grade of GRADES[grader]) {
        const query = new URLSearchParams({ grader, grade }).toString();
        expect((await compsOf(cardId, `?${query}`)).elsewhere.words).toContain(
          `${grader} ${grade}`,
        );
      }
    }
  });

  it('are nothing for a card that is not public', async () => {
    const sellerId = await addSeller();
    const typed = { source: 'seller', player: 'Typed Player' };
    const privateId = await api.addCard(typed);
    await api.addItem(sellerId, { cardId: privateId });
    for (const cardId of [privateId, await api.addCard({ ...typed, sellerId }), randomUUID()]) {
      for (const page of ['comps', 'market']) {
        const response = await api.call(undefined, 'GET', `/v1/cards/${cardId}/${page}`);
        expect([response.statusCode, response.body]).toEqual([
          404,
          expect.stringContaining('There is no such card'),
        ]);
      }
    }
    await api.addItem(sellerId, { cardId: privateId, visibility: 'live' });
    expect((await compsOf(privateId)).sales).toEqual([]);
  });
});

describe('the typical price', () => {
  it(`needs ${typicalFromSellers} sellers`, async () => {
    const cardId = await api.addCard();
    const prices = [5_000, 1_000, 3_000, 2_000];
    for (const [index, cents] of prices.entries()) {
      await sell(await addSeller(), { cardId }, cents, index + 1);
    }
    const few = { count: 4, lastCents: 5_000, lastSoldOn: dayOf(daysAgo(1)), typical: null };
    expect(await salesOf(cardId)).toEqual(few);
    await sell(await addSeller(), { cardId }, 4_000, 9);
    expect(await salesOf(cardId)).toEqual({
      ...few,
      count: 5,
      typical: {
        lowCents: 2_000,
        medianCents: 3_000,
        highCents: 4_000,
        sellers: 5,
        since: dayOf(daysAgo(9)),
      },
    });
  });

  it('is none while too few sellers have sold, however many sales they have', async () => {
    const cardId = await api.addCard();
    const count = typicalFromSellers * 2;
    for (let seller = 1; seller < typicalFromSellers; seller += 1) {
      const sellerId = await addSeller();
      for (let index = 0; index < count; index += 1) {
        await sell(sellerId, { cardId }, 900_000, index);
      }
      expect(await salesOf(cardId)).toMatchObject({ count: seller * count, typical: null });
    }
  });

  it(`is that of the ${newestSellers} sellers who sold last`, async () => {
    const cardId = await api.addCard();
    for (let index = 0; index < newestSellers + 5; index += 1) {
      const cents = index < newestSellers ? 2_000 : 90_000;
      await sell(await addSeller(), { cardId }, cents, index);
    }
    const found = await salesOf(cardId);
    expect(found).toMatchObject({
      count: newestSellers + 5,
      typical: {
        highCents: 2_000,
        sellers: newestSellers,
        since: dayOf(daysAgo(newestSellers - 1)),
      },
    });
  });

  it('counts each seller once, however much they say to have sold', async () => {
    const cardId = await api.addCard();
    const cheat = await addSeller();
    for (const [index, cents] of [1_000, 2_000, 3_000, 4_000].entries()) {
      await sell(await addSeller(), { cardId }, cents, index + 1);
    }
    // All to the same person, who could be a friend. Nothing says so, or it would show who buys.
    const friend = await api.addPerson();
    for (let index = 0; index < 50; index += 1) {
      await sell(cheat, { cardId }, 900_000, index / 100, { buyerId: friend.id });
    }
    const found = await salesOf(cardId);
    expect(found).toMatchObject({ count: 54, lastCents: 900_000 });
    expect(found?.typical).toMatchObject({
      lowCents: 2_000,
      medianCents: 3_000,
      highCents: 4_000,
      sellers: 5,
    });
  });
});

it('counts the sales of each grade as a plain count over them does', async () => {
  // The same numbers each time, so that a failure can be repeated.
  let seed = 11;
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const sellerIds: string[] = [];
  for (let index = 0; index < newestSellers + 6; index += 1) sellerIds.push(await addSeller());
  const copies: [key: string, copy: Copy][] = [
    ['raw', {}],
    ['PSA 10', slab('PSA', '10')],
    ['PSA 9', slab('PSA', '9')],
    ['BGS 10 Black Label', slab('BGS', '10 Black Label')],
  ];
  let withTypical = 0;
  for (let round = 0; round < 8; round += 1) {
    const cardId = await api.addCard();
    const made: { key: string; sellerId: string; cents: number; ago: number }[] = [];
    const [size, kinds] = [10 + random(70), 1 + random(copies.length)];
    for (let index = 0; index < size; index += 1) {
      const [key, copy] = copies[random(kinds)] ?? ['raw', {}];
      const sellerId = sellerIds[random(sellerIds.length)] ?? '';
      const cents = 1_000 + random(9_000);
      const ago = random(days * 100) / 90 + index / 1_000_000; // never two at the same moment
      await sell(sellerId, { ...copy, cardId }, cents, ago);
      if (ago < days) made.push({ key, sellerId, cents, ago });
    }
    const expected = Object.fromEntries(
      [...Map.groupBy(made, (sale) => sale.key)].map(([key, group]) => {
        const newest = group.toSorted((a, b) => a.ago - b.ago);
        const counted = newest
          .filter((sale, at) => newest.findIndex((one) => one.sellerId === sale.sellerId) === at)
          .slice(0, newestSellers);
        const cents = counted.map((sale) => sale.cents).toSorted((a, b) => a - b);
        const at = (part: number) => cents[Math.ceil(part * cents.length) - 1];
        const hasTypical = counted.length >= typicalFromSellers;
        if (hasTypical) withTypical += 1;
        const typical = {
          lowCents: at(0.25),
          medianCents: at(0.5),
          highCents: at(0.75),
          sellers: counted.length,
          since: dayOf(daysAgo(counted.at(-1)?.ago ?? 0)),
        };
        return [
          key,
          {
            count: group.length,
            lastCents: newest[0]?.cents,
            lastSoldOn: dayOf(daysAgo(newest[0]?.ago ?? 0)),
            typical: hasTypical ? typical : null,
          },
        ];
      }),
    );
    const { grades } = await read<{
      grades: { slab: { grader: string; grade: string } | null; sales: Sales }[];
    }>(`/v1/cards/${cardId}/market`);
    const found = grades.map(({ slab: one, sales: ofGrade }) => [
      one === null ? 'raw' : `${one.grader} ${one.grade}`,
      ofGrade,
    ]);
    expect({ round, ...Object.fromEntries(found) }).toEqual({ round, ...expected });
  }
  expect(withTypical).toBeGreaterThan(8);
});

it('links to two other sites for every card, and opens neither', async () => {
  const asked = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Nothing may be loaded'));
  await addSampleData(api.database.config, {
    sellers: 10,
    cards: 400,
    boxes: 0,
    listings: 400,
    privateItems: 0,
    shows: 0,
    boothsPerShow: 0,
  });
  const names = ['A & B #1', '100% "Kid"', "O'Neal -Rookie", 'x=1&LH_Sold=0', '//evil.example/'];
  for (const name of names) await api.addCard({ player: name, parallel: name, cardNumber: '-10' });
  const known = await api.db.select({ id: cards.id, player: cards.player }).from(cards);
  expect(known.length).toBeGreaterThan(400);
  let checked = 0;
  for (const { id, player } of known) {
    const response = await api.call(undefined, 'GET', `/v1/cards/${id}/comps?grader=PSA&grade=10`);
    if (response.statusCode === 404) continue; // typed in, and nobody has published it
    checked += 1;
    const { words, sites } = response.json<Comps>().elsewhere;
    expect(words).toContain(player.split(' ')[0]);
    expect(words).toMatch(/ PSA 10$/);
    expect(words).not.toMatch(/["()*+@,]|(?:^| )-/);
    expect(sites.map(({ site, hasSearch }) => [site, hasSearch])).toEqual([
      ['eBay', true],
      ['Fanatics Collect', false],
    ]);
    const [search, history] = sites.map(({ url }) => new URL(url));
    expect([search?.origin, history?.href]).toEqual([
      'https://www.ebay.com',
      'https://sales-history.fanaticscollect.com/',
    ]);
    expect([...(search?.searchParams ?? [])]).toEqual([
      ['_nkw', words],
      ['LH_Sold', '1'],
      ['LH_Complete', '1'],
    ]);
  }
  expect(checked).toBeGreaterThan(300);
  expect(asked).not.toHaveBeenCalled();
});
