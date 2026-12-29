import { blocks, sales, sealedProducts, users } from '@app/db';
import { findSecrets } from '@app/db/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const PSA_10 = { grader: 'PSA', grade: '10' } as const;

async function addBox(upc: string | null = '00887521124350'): Promise<string> {
  const [box] = await api.db
    .insert(sealedProducts)
    .values({
      upc,
      sport: 'baseball',
      brand: 'Topps',
      year: '2024',
      name: 'Chrome',
      boxType: 'blaster',
      searchWords: [],
      source: 'test list',
    })
    .returning({ id: sealedProducts.id });
  if (box === undefined) throw new Error('no box');
  return box.id;
}

/** A card and a box with everything that the public can see, some of it of people who want no name. */
async function createMarket() {
  const [cardId, sealedProductId] = [await api.addCard(), await addBox()];
  const owners: Person[] = [];
  const hidden: Person[] = [];
  const addHidden = async () => {
    const person = await api.addPerson({}, { displayName: 'Hidden Person' });
    hidden.push(person);
    return person.id;
  };
  const named = await api.addPerson({}, { displayName: 'Open Person' });
  for (let index = 0; index < 6; index += 1) {
    const owner = await api.addPerson({}, { verificationLevel: 2, displayName: 'Hidden Seller' });
    owners.push(owner);
    const sellerId = await api.addSeller(owner);
    const slab = { cardId, ...PSA_10, certNumber: `8451227${index}` };
    await api.addItem(sellerId, { ...slab, visibility: 'live', priceCents: 20_000 + index });
    for (const isAnonymous of [true, false]) {
      const itemId = await api.addItem(sellerId, { ...slab, visibility: 'live' });
      const buyerId = isAnonymous ? await addHidden() : named.id;
      await api.addPublicSale(itemId, { buyerId, isAnonymous, priceCents: 10_000 + index });
    }
    await api.addBid({ cardId, buyerId: await addHidden(), amountCents: 9_000 + (index % 2) });
  }
  await api.addBid({ cardId, buyerId: named.id, isAnonymous: false, amountCents: 9_000 });
  const boxOf = async (person: Person) => {
    const sellerId = await api.addSeller(person);
    const box = { cardId: null, sealedProductId, visibility: 'live' } as const;
    await api.addItem(sellerId, { ...box, priceCents: 30_000 });
    return api.addItem(sellerId, box);
  };
  await api.addPublicSale(await boxOf(await api.addPerson()), { buyerId: await addHidden() });
  await api.addBid({ sealedProductId, buyerId: await addHidden() });
  return { cardId, sealedProductId, owners, hidden, named };
}

const urlsOf = ({ cardId, sealedProductId }: Awaited<ReturnType<typeof createMarket>>) => [
  `/v1/cards/${cardId}/market`,
  `/v1/boxes/${sealedProductId}/market`,
  `/v1/cards/${cardId}/comps`,
  `/v1/cards/${cardId}/comps?grader=PSA&grade=10&limit=3`,
  `/v1/cards/${cardId}/sales-history?range=30d&grader=PSA&grade=10`,
  `/v1/boxes/${sealedProductId}/sales-history?range=1y`,
  '/v1/feed',
  '/v1/feed?limit=4',
  `/v1/listings?cardId=${cardId}`,
  `/v1/listings?cardId=${cardId}&grader=PSA&grade=10&limit=2`,
  `/v1/listings?sealedProductId=${sealedProductId}`,
  `/v1/cards/${cardId}`,
];

/** Every answer with all its pages, as it was sent. */
async function read(who: Person | undefined, urls: string[]): Promise<string[]> {
  const bodies: string[] = [];
  for (const url of urls) {
    for (let after: string | null | undefined = ''; typeof after === 'string';) {
      const page = after === '' ? url : `${url}${url.includes('?') ? '&' : '?'}after=${after}`;
      const response = await api.call(who, 'GET', page);
      expect([page, response.statusCode]).toEqual([page, 200]);
      // The full hour of the bids can pass between two readings.
      bodies.push(response.body.replace(/"bidsShownAt":"[^"]+"/, ''));
      after = response.json<{ next?: string | null }>().next;
    }
  }
  return bodies;
}

/** Another person behind each anonymous bid, and behind each anonymous sale. */
async function replaceHidden(newPerson: (index: number) => Promise<string>): Promise<void> {
  let index = 0;
  for (const table of ['bids', 'sales']) {
    const rows = await api.database.query(`select id from app.${table} where is_anonymous`);
    expect(rows.length).toBeGreaterThan(5);
    for (const { id } of rows) {
      const buyerId = await newPerson((index += 1));
      const set = sql`update ${sql.raw(`app.${table}`)} set buyer_id = ${buyerId} where id = ${id}`;
      await api.db.execute(set);
    }
  }
}

it('gives everyone the same bytes, whoever is behind the anonymous bids and sales', async () => {
  const market = await createMarket();
  const { owners, hidden, named } = market;
  const urls = urlsOf(market);
  const before = await read(undefined, urls);
  for (const person of hidden) {
    for (const secret of [person.id, person.handle, person.email]) {
      expect(before.join()).not.toContain(secret);
    }
  }
  expect(before.join()).not.toContain('Hidden Person');
  expect(before.join()).toContain(named.handle);
  // Both are about sales of people who want no name too.
  expect(before.join()).toContain('"showBar":true');
  expect(before.join()).toMatch(/"earlierCents":1000\d/);

  const [owner, buyer] = [owners[0], hidden[0]];
  if (owner === undefined || buyer === undefined) throw new Error('nobody');
  const admin = await api.addPerson({}, { isAdmin: true });
  // Someone who has blocked them could compare what they see with what everyone sees.
  const blocker = await api.addPerson();
  for (const { id } of [...hidden, named, ...owners]) {
    await api.db.insert(blocks).values({ blockerId: blocker.id, blockedId: id });
  }
  for (const who of [owner, buyer, named, admin, blocker]) {
    expect(await read(who, urls)).toEqual(before);
  }

  await replaceHidden(async () => (await api.addPerson()).id);
  expect(await read(undefined, urls)).toEqual(before);

  // People about whom something is different: suspended, blocked, without a level, or a seller of the card.
  await replaceHidden(async (index) => {
    const kinds = [{ status: 'suspended' }, { verificationLevel: 0 }, {}] as const;
    const person = await api.addPerson({}, kinds[index % 3]);
    await api.db.insert(blocks).values({ blockerId: owner.id, blockedId: person.id });
    return person.id;
  });
  expect(await read(undefined, urls)).toEqual(before);

  // The same person again and again, who also buys under a name, and the seller themselves.
  for (const { id } of [named, owner]) {
    await api.db.update(sales).set({ buyerId: id }).where(eq(sales.isAnonymous, true));
    expect(await read(undefined, urls)).toEqual(before);
  }
});

it('tells nothing of a sale but the card, the grade, what was paid and the day', async () => {
  const people = [
    await api.addPerson({}, { displayName: 'Hidden Seller' }),
    await api.addPerson({}, { displayName: 'Hidden Staff' }),
    await api.addPerson({}, { displayName: 'Hidden Buyer' }),
  ] as const;
  const [owner, staff, buyer] = people;
  const sellerId = await api.addSeller(owner);
  const cardId = await api.addCard({
    identityKey: 'hidden|identity',
    makerCode: 'CMP987654',
    source: 'hidden source',
    createdBy: staff.id,
  });
  const slab = { ...PSA_10, certNumber: '98765432', serial: '12/777' };
  const copy = { visibility: 'live', priceCents: 7_654_321, costCents: 6_543_210 } as const;
  const itemId = await api.addItem(sellerId, { cardId, ...slab, ...copy });
  const sealedProductId = await addBox(null);
  const boxItemId = await api.addItem(sellerId, { cardId: null, sealedProductId, ...copy });
  const dayAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  const [paidOn, completedOn] = [dayAgo(5), dayAgo(3)];
  const values = {
    state: 'completed',
    paymentState: 'paid_out',
    buyerId: buyer.id,
    soldBy: staff.id,
    soldAt: new Date(`${paidOn}T23:59:58.765Z`),
    completedAt: new Date(`${completedOn}T13:14:15.678Z`),
    priceCents: 5_432_109,
    shippingPaidBy: 'buyer',
    shippingCents: 1_234_321,
    processingCents: 157_567,
    appFeeCents: 217_284,
  } as const;
  const { saleId, offerId } = await api.addOnlineSale(itemId, values);
  const ofBox = await api.addOnlineSale(boxItemId, values);
  const urls = [
    `/v1/cards/${cardId}/market`,
    `/v1/cards/${cardId}/comps`,
    `/v1/cards/${cardId}/sales-history?range=30d&grader=PSA&grade=10`,
    `/v1/boxes/${sealedProductId}/market`,
    `/v1/boxes/${sealedProductId}/sales-history?range=30d`,
  ];
  const pages = await read(undefined, urls);
  const answers = pages.join();
  const feed = await api.call(undefined, 'GET', '/v1/feed');
  const all = answers + feed.body;
  // What was paid with shipping: as the only sale it is also the highest, the lowest and the last one.
  expect([...pages, feed.body].map((page) => page.split('6666430').length - 1)).toEqual([
    1, 1, 4, 1, 4, 2,
  ]);
  const secrets = [
    ...people.flatMap(({ id, handle, email }) => [id, handle, email]),
    sellerId,
    itemId,
    boxItemId,
    saleId,
    offerId,
    ofBox.saleId,
    ofBox.offerId,
    'idden',
    'CMP987654',
    slab.certNumber,
    '/777',
    '7654321', // the price
    '6543210', // the cost
    '5432109', // what was paid without the shipping, and the shipping
    '1234321',
    '157567', // the fees
    '217284',
    '23:59:58',
    completedOn,
  ];
  expect(findSecrets(all, secrets.map(String))).toEqual([]);
  expect(all).toContain(paidOn);

  // Under a name only the feed says who it was, and nobody else.
  await api.db.update(sales).set({ isAnonymous: false }).where(eq(sales.id, saleId));
  expect((await read(undefined, urls)).join()).toBe(answers);
  const named = (await api.call(undefined, 'GET', '/v1/feed')).body;
  const bought = `"buyer":{"handle":"${buyer.handle}","displayName":"Hidden Buyer"}`;
  expect(named).toContain(bought);
  expect(named.replace(bought, '"buyer":null')).toBe(feed.body);
  // Someone who is suspended has no name any more.
  await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, buyer.id));
  expect((await api.call(undefined, 'GET', '/v1/feed')).body).toBe(feed.body);
});

it('gives the id of a sale only as the mark of a page, where it stands next to no person', async () => {
  const owner = await api.addPerson({}, { verificationLevel: 2 });
  const [buyer, named] = [
    await api.addPerson({}, { displayName: 'Hidden Buyer' }),
    await api.addPerson({}, { displayName: 'Open Buyer' }),
  ];
  const [sellerId, cardId, showId, boxId] = [
    await api.addSeller(owner),
    await api.addCard(),
    await api.addShow(),
    await addBox(null),
  ];
  const boothId = await api.addBooth(showId, sellerId);
  const addItem = () => api.addItem(sellerId, { cardId, visibility: 'live', priceCents: 900 });
  const listingId = await addItem();
  const { saleId } = await api.addPublicSale(await addItem(), { buyerId: buyer.id });
  const before = new Date(Date.now() - DAY);
  const older = { buyerId: named.id, isAnonymous: false, soldAt: before, completedAt: before };
  await api.addPublicSale(await addItem(), older);
  const box = { cardId: null, sealedProductId: boxId, visibility: 'live' } as const;
  const ofBox = await api.addPublicSale(await api.addItem(sellerId, box), {
    buyerId: buyer.id,
    completedAt: new Date(Date.now() - 2 * DAY), // the last one in the feed
  });
  // Everyone reads the rating of the buyer once both have rated.
  for (const who of [buyer, owner]) {
    const rated = await api.call(who, 'POST', `/v1/sales/${saleId}/rating`, { stars: 5 });
    expect(rated.statusCode).toBe(201);
  }

  const marked = [];
  for (const url of [
    '/shows',
    `/shows/${showId}`,
    `/shows/${showId}/booths`,
    `/booths/${boothId}`,
    `/sellers/${owner.handle}/ratings`,
    '/listings',
    `/listings/${listingId}`,
    '/cards',
    `/cards/${cardId}`,
    `/cards/${cardId}/market`,
    `/cards/${cardId}/comps?limit=1`,
    `/cards/${cardId}/sales-history?range=30d&raw=true`,
    `/boxes/${boxId}/market`,
    `/boxes/${boxId}/sales-history?range=30d`,
    '/feed?limit=1',
  ]) {
    const response = await api.call(undefined, 'GET', `/v1${url}`);
    expect([url, response.statusCode]).toEqual([url, 200]);
    const { next, ...page } = response.json<{ next?: string | null }>();
    const text = JSON.stringify(page);
    for (const secret of [saleId, ofBox.saleId, buyer.id, buyer.handle, 'Hidden Buyer']) {
      expect(text).not.toContain(secret);
    }
    if (next === saleId) marked.push({ url, hasPerson: text.includes('"handle"') });
  }
  expect(marked).toEqual([
    { url: `/cards/${cardId}/comps?limit=1`, hasPerson: false },
    { url: '/feed?limit=1', hasPerson: false },
  ]);
  // And it opens nothing for others.
  expect((await api.call(named, 'GET', `/v1/sales/${saleId}`)).statusCode).toBe(404);
});
