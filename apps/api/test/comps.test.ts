import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { cardJoins, cards, type items, type sales, sealedProducts } from '@app/db';
import { addSampleData } from '@app/db/testing';
import { type CardIdentity, cardIdentityKey, GRADERS, GRADES } from '@app/domain';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

const { days, newestSellers, typicalFromSellers } = businessConfig.comps;

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => api.close());

interface Comps {
  card: { id: string; player: string } | null;
  days: number;
  count: number;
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
async function read<T>(path: string, who?: Person): Promise<T> {
  const response = await api.call(who, 'GET', path);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<T>();
}
const compsOf = (cardId: string, query = '') => read<Comps>(`/v1/cards/${cardId}/comps${query}`);
/** What a seller sees about a card of their own. */
const ownComps = (who: Person, itemId: string, query = '') =>
  read<Comps>(`/v1/items/${itemId}/comps${query}`, who);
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
      count: 3,
      next: null,
    });
    expect(await compsOf(cardId, '?grader=PSA&grade=9')).toMatchObject({ sales: [nine], count: 1 });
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
    expect([first.sales.length, first.count, second.sales.length, second.count]).toEqual([
      5, 7, 2, 7,
    ]);

    // Newer than all of them, so it has everything after it.
    const other = await sell(sellerId, { cardId: await api.addCard() }, 1_000, 0);
    const marks = [other.saleId, randomUUID()];
    for (const after of marks) {
      const nothing = { sales: [], count: 7, next: null };
      expect(await compsOf(cardId, `?after=${after}`)).toMatchObject(nothing);
    }
  });

  it('leave the year at midnight in UTC, and not at the second of the payment', async () => {
    const [cardId, sellerId] = [await api.addCard(), await addSeller()];
    const add = (cents: number, soldAt: string) =>
      sell(sellerId, { cardId }, cents, 0, { soldAt: new Date(soldAt) });
    // Less than a year ago to the second, for most of the day. But its day is over.
    await add(9_000, `${dayOf(daysAgo(days))}T23:59:59Z`);
    await add(1_000, `${dayOf(daysAgo(days - 1))}T00:00:01Z`);
    const { sales: found, count } = await compsOf(cardId);
    expect([found.map((sale) => sale.totalCents), count]).toEqual([[1_000], 1]);
    expect(await salesOf(cardId)).toMatchObject({ count: 1, lastCents: 1_000 });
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

describe('the sales of a card, for whoever has one', () => {
  let numbers = 0;
  /** Another card each time. */
  const nextCard = (values: Partial<CardIdentity> = {}): CardIdentity => ({
    sport: 'golf',
    brand: 'Upper Deck',
    year: '2001',
    setName: 'Golf',
    insertName: '',
    cardNumber: `S${(numbers += 1)}`,
    variation: '',
    parallel: '',
    player: 'Tiger Woods',
    ...values,
  });
  const listed = (card: CardIdentity) =>
    api.addCard({ ...card, identityKey: cardIdentityKey(card) });
  const typedBy = (sellerId: string, card: CardIdentity) =>
    api.addCard({ ...card, identityKey: cardIdentityKey(card), source: 'seller', sellerId });
  async function addShop() {
    const owner = await api.addPerson();
    return { owner, sellerId: await api.addSeller(owner) };
  }
  const centsOf = ({ sales: found }: Comps) => found.map(({ totalCents }) => totalCents);

  it('are there while only they see it, and never say what it cost', async () => {
    const [{ owner, sellerId }, other, staff] = [
      await addShop(),
      await addShop(),
      await api.addPerson(),
    ];
    await api.addStaff(sellerId, staff);
    const cardId = await api.addCard();
    const prices = { priceCents: 77_701, costCents: 66_601 };
    const itemId = await api.addItem(sellerId, { cardId, ...prices, visibility: 'private' });
    const { saleId } = await sell(other.sellerId, { cardId }, 4_200, 3);

    const path = `/v1/items/${itemId}/comps`;
    const own = await ownComps(owner, itemId);
    const { card, ...others } = await compsOf(cardId, '?raw=true');
    expect(own).toEqual({ card, ...others });
    expect(own).toMatchObject({
      card: { id: cardId },
      days,
      sales: [{ source: 'own', slab: null, totalCents: 4_200, soldOn: dayOf(daysAgo(3)) }],
      count: 1,
      next: null,
    });
    expect(own.elsewhere.sites.map(({ site }) => site)).toEqual(['eBay', 'Fanatics Collect']);
    expect(await ownComps(staff, itemId)).toEqual(own);
    const { body } = await api.call(owner, 'GET', path);
    for (const secret of [prices.priceCents, prices.costCents, saleId, itemId, sellerId]) {
      expect(body).not.toContain(String(secret));
    }

    const keeper = await api.addPerson();
    const kept = await api.addItem(await api.addSeller(keeper, { isShop: false }), {
      cardId,
      inCollectionSince: new Date(),
    });
    expect(await ownComps(keeper, kept)).toEqual(own);
    for (const [who, id] of [
      [other.owner, itemId],
      [keeper, itemId],
      [owner, kept],
      [owner, randomUUID()],
    ] as const) {
      const response = await api.call(who, 'GET', `/v1/items/${id}/comps`);
      expect([response.statusCode, response.body]).toEqual([
        404,
        expect.stringContaining('There is no such item'),
      ]);
    }
    for (const who of [undefined, await api.addPerson()]) {
      const response = await api.call(who, 'GET', path);
      expect(response.statusCode).toBe(who === undefined ? 401 : 403);
      expect(response.body).not.toContain('Ohtani');
    }
  });

  it('are those of the same card for everybody, when only they have typed it in', async () => {
    const [{ owner, sellerId }, other] = [await addShop(), await addShop()];
    const card = nextCard();
    const own = await typedBy(sellerId, { ...card, player: 'Tiger  WOODS' });
    const itemId = await api.addItem(sellerId, { cardId: own });
    const names = { card: { id: own, player: 'Tiger  WOODS' } };
    // Nobody else has one yet.
    const before = await ownComps(owner, itemId);
    expect(before).toMatchObject({ ...names, sales: [], count: 0 });

    const everybodys = await listed(card);
    await sell(other.sellerId, { cardId: everybodys }, 5_000, 2);
    const found = await ownComps(owner, itemId);
    expect(found).toMatchObject({ ...names, count: 1, elsewhere: before.elsewhere });
    expect(centsOf(found)).toEqual([5_000]);
    expect(JSON.stringify(found)).not.toContain(everybodys);

    // What another shop has typed in for itself stays with them, also when it was sold.
    const theirs = nextCard();
    await sell(other.sellerId, { cardId: await typedBy(other.sellerId, theirs) }, 6_000, 1);
    const mine = await api.addItem(sellerId, { cardId: await typedBy(sellerId, theirs) });
    expect(await ownComps(owner, mine)).toMatchObject({ sales: [], count: 0 });
  });

  it('are those of the card that it was joined to', async () => {
    const [{ owner, sellerId }, other] = [await addShop(), await addShop()];
    const admin = await api.addPerson({}, { isAdmin: true });
    const [old, right] = [nextCard(), nextCard()];
    const rightId = await listed(right);
    await sell(other.sellerId, { cardId: rightId }, 7_000, 1);
    const join = (card: CardIdentity) =>
      api.db.insert(cardJoins).values({
        id: randomUUID(),
        intoCardId: rightId,
        identityKey: cardIdentityKey(card),
        madeBy: admin.id,
      });
    await join(old);
    const own = await typedBy(sellerId, old);
    const itemId = await api.addItem(sellerId, { cardId: own });
    const found = await ownComps(owner, itemId);
    expect(found).toMatchObject({ card: { id: own }, count: 1 });
    expect(centsOf(found)).toEqual([7_000]);

    // The number of the other one was a mistake, and this is somebody else.
    const wrong = nextCard({ player: 'Jack Nicklaus' });
    await join(wrong);
    const another = await api.addItem(sellerId, { cardId: await typedBy(sellerId, wrong) });
    expect(await ownComps(owner, another)).toMatchObject({ sales: [], count: 0 });

    // Without a number a card is found by its player, and an admin has joined the two names.
    const nickname = nextCard({ cardNumber: '', player: `Tigre ${numbers}` });
    await join(nickname);
    const third = await api.addItem(sellerId, { cardId: await typedBy(sellerId, nickname) });
    expect(centsOf(await ownComps(owner, third))).toEqual([7_000]);
  });

  it('are not those of another player with the same number, and the answer does not tell', async () => {
    const [{ owner, sellerId }, other] = [await addShop(), await addShop()];
    const card = nextCard({ player: 'Jack Nicklaus' });
    const cardId = await listed(card);
    await sell(other.sellerId, { cardId }, 8_000, 1);
    const own = await typedBy(sellerId, { ...card, player: 'Tiger Woods' });
    const found = await ownComps(owner, await api.addItem(sellerId, { cardId: own }));
    expect(found).toMatchObject({ card: { id: own }, sales: [], count: 0 });
    expect(found.elsewhere.sites).toHaveLength(2);
    expect(JSON.stringify(found)).not.toMatch(new RegExp(`Nicklaus|${cardId}`));
  });

  it('are only those of the same copy, and none from a table', async () => {
    const [{ owner, sellerId }, other] = [await addShop(), await addShop()];
    const cardId = await api.addCard();
    const kinds: [copy: Copy, cents: number][] = [
      [{}, 1_000],
      [slab('PSA', '9'), 2_000],
      [slab('PSA', '10'), 3_000],
      [slab('BGS', '9'), 4_000],
    ];
    for (const [copy, cents] of kinds) await sell(other.sellerId, { ...copy, cardId }, cents, 1);
    await sell(other.sellerId, { ...slab('PSA', '9'), cardId }, 2_100, days + 1); // too old
    const atTable = await api.addItem(sellerId, { ...slab('PSA', '9'), cardId });
    const sold = await api.call(owner, 'POST', `/v1/items/${atTable}/mark-sold`, {
      clientId: randomUUID(),
      priceCents: 2_200,
      showId: null,
    });
    expect(sold.statusCode).toBe(201);

    for (const [copy, cents] of kinds) {
      const found = await ownComps(owner, await api.addItem(sellerId, { ...copy, cardId }));
      expect([centsOf(found), found.count]).toEqual([[cents], 1]);
    }
    const nine = await ownComps(owner, atTable); // also one that is gone
    expect([centsOf(nine), nine.count]).toEqual([[2_000], 1]);
    expect(nine.elsewhere.words).toMatch(/ PSA 9$/);
  });

  it('are none as long as nobody knows which one it is, and for a box', async () => {
    const [{ owner, sellerId }, other] = [await addShop(), await addShop()];
    const cardId = await api.addCard();
    await sell(other.sellerId, { cardId }, 1_000, 1);
    await sell(other.sellerId, { ...slab('PSA', '9'), cardId }, 2_000, 1);
    const [box] = await api.db
      .insert(sealedProducts)
      .values({
        upc: '00887521124350',
        sport: 'baseball',
        brand: 'Topps',
        year: '2024',
        name: 'Chrome',
        boxType: 'blaster',
        searchWords: [],
        source: 'test list',
      })
      .returning({ id: sealedProducts.id });
    const sealedProductId = box?.id ?? '';
    await sell(other.sellerId, { cardId: null, sealedProductId }, 9_000, 1);

    const nothing = { currency: 'USD', days, sales: [], count: 0, next: null };
    const noSites = { words: '', sites: [] };
    for (const copy of [
      { cardId: null, sealedProductId },
      { cardId: null, ...slab('PSA', '9') },
      { cardId: null, grader: 'PSA', certNumber: '84512277' },
    ] as const) {
      const itemId = await api.addItem(sellerId, copy);
      expect(await ownComps(owner, itemId)).toEqual({
        card: null,
        ...nothing,
        elsewhere: noSites,
      });
    }
    // The card is known, and others can be looked up by hand. But its grade decides what it is worth.
    const itemId = await api.addItem(sellerId, { cardId, grader: 'PSA', certNumber: '84512277' });
    const found = await ownComps(owner, itemId);
    expect(found).toMatchObject({ card: { id: cardId }, ...nothing });
    expect(found.elsewhere.sites).toHaveLength(2);
    expect(found.elsewhere.words).toMatch(/Ohtani/);
  });

  it('come in pages, and each says how many there are', async () => {
    const [{ owner, sellerId }, other] = [await addShop(), await addShop()];
    const card = nextCard();
    const cardId = await listed(card);
    for (let index = 0; index < 7; index += 1) {
      await sell(other.sellerId, { cardId }, 1_000 + index, 7 - index);
    }
    const itemId = await api.addItem(sellerId, { cardId: await typedBy(sellerId, card) });
    const pages: Comps[] = [];
    for (let next: string | null | undefined = undefined; next !== null;) {
      const after = next === undefined ? '' : `&after=${next}`;
      const page: Comps = await ownComps(owner, itemId, `?limit=3${after}`);
      pages.push(page);
      next = page.next;
    }
    expect(pages.map(centsOf)).toEqual([[1_006, 1_005, 1_004], [1_003, 1_002, 1_001], [1_000]]);
    expect(pages.map(({ count }) => count)).toEqual([7, 7, 7]);
    // The mark of a sale that is none of these gives nothing.
    const { saleId } = await sell(other.sellerId, { cardId: await api.addCard() }, 1_000, 0);
    for (const after of [saleId, randomUUID()]) {
      const page = await ownComps(owner, itemId, `?after=${after}`);
      expect(page).toMatchObject({ sales: [], count: 7, next: null });
    }
    const wrong = await api.call(owner, 'GET', `/v1/items/${itemId}/comps?grade=9`);
    expect(wrong.statusCode).toBe(400); // the grade is that of the item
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
      if (dayOf(daysAgo(ago)) > dayOf(daysAgo(days))) made.push({ key, sellerId, cents, ago });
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
  await addSampleData(api.database.owner, {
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
