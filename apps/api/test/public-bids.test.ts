import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { items, sealedProducts, users } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';

import { loadPublicBids } from '../src/public-bids.ts';
import { waitForRoomInTheHour } from './bids-scene.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());
beforeEach(waitForRoomInTheHour, 30_000);

const named = (person: Person) => ({ handle: person.handle, displayName: 'Test Person' });

it('shows the highest bids of each grade and how many there are, and nothing else', async () => {
  const cardId = await api.addCard();
  const [anna, ben] = [
    await api.addPerson({}, { handle: `anna_${randomUUID().slice(0, 8)}` }),
    await api.addPerson({}, { handle: `ben_${randomUUID().slice(0, 8)}` }),
  ];
  const shown = businessConfig.bids.shownPerGrade;
  for (let count = 1; count <= shown + 2; count += 1) {
    await api.addBid({ cardId, amountCents: count * 1_000 });
  }
  const nine = { cardId, grade: '9', amountCents: 5_000 };
  await api.addBid(nine);
  await api.addBid({ ...nine, buyerId: ben.id, isAnonymous: false });
  await api.addBid({ ...nine, buyerId: anna.id, isAnonymous: false });
  await api.addBid({ cardId, createdAt: new Date() }); // not before the next full hour
  await api.addBid(); // for another card
  expect(await loadPublicBids(api.db, { cardId })).toEqual([
    {
      slab: { grader: 'PSA', grade: '10' },
      count: shown + 2,
      highest: Array.from({ length: shown }, (_, index) => ({
        amountCents: (shown + 2 - index) * 1_000,
        bidder: null,
      })),
    },
    {
      slab: { grader: 'PSA', grade: '9' },
      count: 3,
      highest: [named(anna), named(ben), null].map((bidder) => ({ amountCents: 5_000, bidder })),
    },
  ]);
});

it('drops the name of someone who is suspended at once, and an anonymous bid only with the hour', async () => {
  const cardId = await api.addCard();
  const person = await api.addPerson();
  await api.addBid({ cardId, buyerId: person.id, isAnonymous: false });
  await api.addBid({ cardId, buyerId: person.id, grade: '9' });
  await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, person.id));
  expect(await loadPublicBids(api.db, { cardId })).toEqual([
    {
      slab: { grader: 'PSA', grade: '9' },
      count: 1,
      highest: [{ amountCents: 10_000, bidder: null }],
    },
  ]);
});

it('has one group for a sealed box', async () => {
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
  if (box === undefined) throw new Error('no box');
  await api.addBid({ sealedProductId: box.id });
  expect(await loadPublicBids(api.db, { sealedProductId: box.id })).toEqual([
    { slab: null, count: 1, highest: [{ amountCents: 10_000, bidder: null }] },
  ]);
});

it.each([
  {
    card: {
      sport: 'baseball',
      brand: 'Topps',
      year: '2011',
      setName: 'Update',
      cardNumber: 'US175',
      player: 'Mike Trout',
    },
  },
  {
    sealedProduct: {
      upc: '887521333332',
      sport: 'baseball',
      brand: 'Topps',
      year: '2024',
      name: 'Chrome',
      boxType: 'hobby_box',
    },
  },
])('never makes a new row for someone who types what has an old bid fail: %j', async (product) => {
  const sell = async () => {
    const owner = await api.addPerson({}, { verificationLevel: 2 });
    await api.addSeller(owner);
    const added = await api.call(owner, 'POST', '/v1/items', product);
    expect(added.statusCode).toBe(201);
    const { id } = added.json<{ id: string }>();
    const published = await api.call(owner, 'POST', '/v1/items/bulk', {
      itemIds: [id],
      visibility: 'next_show',
    });
    expect(published.json()).toEqual({ done: [id], refused: [] });
    return { owner, id };
  };
  const { owner, id } = await sell();
  const [item] = await api.db.select().from(items).where(eq(items.id, id));
  const { cardId = null, sealedProductId = null } = item ?? {};
  await api.addBid(cardId === null ? { sealedProductId } : { cardId });
  expect((await api.call(owner, 'DELETE', `/v1/items/${id}`)).statusCode).toBe(204);
  await sell();
});
