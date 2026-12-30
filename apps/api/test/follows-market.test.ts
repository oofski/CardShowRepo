import { randomUUID } from 'node:crypto';

import { blocks, follows, items, sealedProducts, users } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';

import { removeAll } from './permission-table.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

// What the first page of the app shows of the favorites: how far each has moved, and what else there is of the same card
// (D76).

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
beforeEach(() => removeAll(api));
afterAll(() => api.close());

interface Followed {
  itemTitle: string;
  firstPriceCents: number | null;
  listing: { id: string; price: { cents: number | null } } | null;
  market?: { copies: number; lowestCents: number | null; highestBidCents: number | null } | null;
}
async function list(who: Person, query: string) {
  const response = await api.call(who, 'GET', `/v1/follows?${query}`);
  expect(response.statusCode).toBe(200);
  return response.json<{ follows: Followed[]; next: string | null }>();
}
async function addShop() {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner) };
}
type ItemValues = Partial<typeof items.$inferInsert>;
let time = 0;
/** As a heart saves it, one after the other. */
async function follow(who: Person, itemId: string, firstPriceCents: number | null) {
  const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
  await api.db.insert(follows).values({
    userId: who.id,
    itemId,
    itemTitle: 'A card',
    itemSellerId: item?.sellerId ?? '',
    lowPriceCents: firstPriceCents,
    firstPriceCents,
    createdAt: new Date(Date.now() - DAY + (time += 1_000)),
  });
}

it('comes with what somebody can buy now of the same card in the same grade', async () => {
  const [{ sellerId }, reader] = [await addShop(), await api.addPerson()];
  const cardId = await api.addCard();
  const add = (values: ItemValues) =>
    api.addItem(sellerId, { cardId, visibility: 'live', ...values });
  let certNumber = 1;
  const ten = (values: ItemValues) =>
    add({ grader: 'PSA', grade: '10', certNumber: String((certNumber += 1)), ...values });
  const [mine, , , held] = [
    await ten({ priceCents: 9_000 }),
    await ten({ priceCents: 8_000 }),
    await ten({ priceCents: null }),
    await ten({ priceCents: 100 }),
    await ten({ visibility: 'teaser', priceCents: 200 }),
    await ten({ visibility: 'private', priceCents: 300 }),
    await ten({ saleState: 'completed', priceCents: 400 }),
    await add({ grader: 'PSA', grade: '9', certNumber: '90', priceCents: 500 }),
    await add({ grader: 'SGC', grade: '10', certNumber: '91', priceCents: 600 }),
  ];
  await api.holdItem(held ?? '');
  const out = await addShop();
  await api.addItem(out.sellerId, {
    cardId,
    visibility: 'live',
    grader: 'PSA',
    grade: '10',
    certNumber: '92',
    priceCents: 700,
  });
  await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, out.owner.id));
  const [raw] = [await add({ priceCents: 1_000 }), await add({ priceCents: 50 })];
  await api.addBid({ cardId, amountCents: 7_000 });
  await api.addBid({ cardId, amountCents: 7_500, createdAt: new Date() }); // shows from the next hour on
  await api.addBid({ cardId, grade: '9', amountCents: 9_999 });

  const boxId = randomUUID();
  const box = {
    sport: 'baseball',
    brand: 'Topps',
    year: '2024',
    name: 'Chrome',
    boxType: 'blaster',
  } as const;
  await api.db
    .insert(sealedProducts)
    .values({ id: boxId, ...box, searchWords: [], source: 'test list' });
  const boxes = { cardId: null, sealedProductId: boxId, visibility: 'live' } as const;
  const sealed = await api.addItem(sellerId, { ...boxes, priceCents: 2_500 });
  await api.addItem(sellerId, { ...boxes, priceCents: 2_000 });
  await api.addBid({ sealedProductId: boxId, amountCents: 1_500 });
  const gone = await ten({ visibility: 'private', priceCents: 1 });

  for (const itemId of [mine, raw, sealed, gone]) await follow(reader, itemId ?? '', 1);
  const { follows: found } = await list(reader, 'what=items&market=true');
  expect(found.map(({ listing, market }) => [listing?.id, market]).toReversed()).toEqual([
    [mine, { copies: 2, lowestCents: 8_000, highestBidCents: 7_000 }],
    // Nobody knows the condition of the others.
    [raw, { copies: 2, lowestCents: null, highestBidCents: null }],
    [sealed, { copies: 2, lowestCents: 2_000, highestBidCents: 1_500 }],
    [undefined, null], // not even which card it is by now
  ]);
  const without = await list(reader, 'what=items');
  expect(without.follows.map((one) => 'market' in one)).toEqual([false, false, false, false]);
});

it('is in the order of the largest change, up or down, and what has none comes after that', async () => {
  const [{ sellerId, owner }, reader] = [await addShop(), await api.addPerson()];
  const add = async (name: string, first: number | null, now: ItemValues) => {
    const cardId = await api.addCard({ player: name });
    const itemId = await api.addItem(sellerId, { cardId, visibility: 'live', ...now });
    await follow(reader, itemId, first);
    await api.db.update(follows).set({ itemTitle: name }).where(eq(follows.itemId, itemId));
  };
  await add('up 5%', 10_000, { priceCents: 10_500 });
  await add('down 50%', 100, { priceCents: 50 });
  await add('the same', 700, { priceCents: 700 });
  await add('nobody knows', null, { priceCents: 700 });
  await add('a teaser now', 700, { visibility: 'teaser', priceCents: 1 });
  await add('taken down', 700, { visibility: 'private', priceCents: 1 });
  await add('up 100%', 40, { priceCents: 80 });
  await add('was free', 0, { priceCents: 5 });
  await add('Ask me now', 700, { priceCents: null });
  const names = async (query: string) =>
    (await list(reader, `what=items&${query}`)).follows.map((one) => one.itemTitle);
  const first = ['was free', 'up 100%', 'down 50%', 'up 5%', 'the same'];
  // Its place would tell the price of a teaser, and that somebody has changed what nobody sees.
  const rest = ['Ask me now', 'taken down', 'a teaser now', 'nobody knows'];
  expect(await names('sort=moved')).toEqual([...first, ...rest]);
  expect(await list(reader, 'what=items&sort=moved&limit=2')).toMatchObject({
    follows: [{ itemTitle: 'was free' }, { itemTitle: 'up 100%', firstPriceCents: 40 }],
    next: null,
  });
  expect(await names('sort=newest&limit=2')).toEqual(['Ask me now', 'was free']);
  await api.db.insert(blocks).values({ blockerId: reader.id, blockedId: owner.id });
  expect(await names('sort=moved')).toEqual([]);
});

it.each([
  'what=items&sort=moved&after=MTIz',
  'what=sellers&sort=moved',
  'what=shows&market=true',
  'what=items&market=false',
  'what=items&sort=largest',
])('refuses %s', async (query) => {
  const response = await api.call(await api.addPerson(), 'GET', `/v1/follows?${query}`);
  expect(response.statusCode).toBe(400);
});
