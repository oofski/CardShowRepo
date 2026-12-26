import { randomUUID } from 'node:crypto';

import { chargebacks, disputes } from '@app/db';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { dealTools } from './test-deals.ts';

let api: TestApi;
let deals: ReturnType<typeof dealTools>;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  deals = dealTools(api);
});
afterAll(() => api.close());

interface Row {
  id: string;
  isYourTurn: boolean;
  dispute: { id: string; reason: string; status: string } | null;
}
const list = async (who: Person, query: string) =>
  (await api.call(who, 'GET', `/v1/sales?${query}`)).json<{ sales: Row[]; next: string | null }>();
const countFor = async (who: Person, query = '') =>
  (await api.call(who, 'GET', `/v1/deals?tab=pending${query}`)).json<{ waitingSales: number }>()
    .waitingSales;

const openCase = (saleId: string, isRefundable: boolean) =>
  api.db.insert(chargebacks).values({
    saleId,
    providerRef: randomUUID(),
    status: 'open',
    isRefundable,
    amountCents: 100,
    reason: 'fraudulent',
  });

it('says for each sale whether it is your turn, and counts the same ones', async () => {
  const [owner, staff, buyer] = [
    await api.addPerson(),
    await api.addPerson(),
    await api.addPerson(),
  ];
  const sellerId = await api.addSeller(owner);
  await api.addStaff(sellerId, staff);
  const names = new Map<string, string>();
  const add = async (name: string, values: Parameters<TestApi['addOnlineSale']>[1]) => {
    const { saleId } = await api.addOnlineSale(await api.addItem(sellerId), {
      buyerId: buyer.id,
      ...values,
    });
    names.set(saleId, name);
    return saleId;
  };
  for (const state of ['sold', 'shipped', 'delivered', 'completed', 'refunded'] as const) {
    await add(state, { state });
  }
  await openCase(await add('bank has the money', { state: 'sold' }), false);
  await openCase(await add('bank only asks', { state: 'sold' }), true);
  const returnToId = await api.addAddress(owner.id);
  for (const status of ['seller', 'admin', 'return', 'returning'] as const) {
    const saleId = await add(`dispute ${status}`, { state: 'disputed' });
    await api.db.insert(disputes).values({ saleId, reason: 'fake', note: 'x', status, returnToId });
  }

  const seenBy = async (who: Person, query: string) => {
    const { sales } = await list(who, `${query}&limit=100`);
    const mine = sales.filter((sale) => sale.isYourTurn);
    return mine.map(({ id }) => names.get(id) ?? id).toSorted();
  };
  const forSeller = ['bank only asks', 'dispute returning', 'dispute seller', 'sold'];
  for (const who of [owner, staff]) {
    expect(await seenBy(who, 'as=seller')).toEqual(forSeller);
    expect(await seenBy(who, 'as=seller&open=true')).toEqual(forSeller);
    expect(await countFor(who)).toBe(4);
    expect(await countFor(who, `&sellerId=${sellerId}`)).toBe(4);
  }
  expect(await seenBy(buyer, 'as=buyer')).toEqual(['dispute return']);
  expect(await countFor(buyer)).toBe(1);
  // The number is about you, and not about what you asked for.
  expect(await countFor(owner, '&as=buyer')).toBe(4);
  expect(await countFor(await api.addPerson())).toBe(0);
});

it('is not your turn as the seller of something that you have bought yourself', async () => {
  // They bought it, and joined the staff later. For this deal they stay the buyer.
  const [deal, mine] = [await deals.addDeal('sold'), await deals.addDisputed({ status: 'seller' })];
  for (const { sellerId, buyer, owner, saleId } of [deal, mine]) {
    await api.addStaff(sellerId, buyer);
    expect(await countFor(buyer)).toBe(0);
    expect((await list(buyer, `as=seller&sellerId=${sellerId}`)).sales).toMatchObject([
      { id: saleId, isYourTurn: false },
    ]);
    expect(await countFor(owner)).toBe(1);
  }
});

it('can leave out what is over, so that an old deal does not hide behind a busy weekend', async () => {
  const deal = await deals.addDisputed({ status: 'seller' });
  const { owner, buyer, sellerId, saleId, disputeId } = deal;
  for (let count = 0; count < 3; count += 1) {
    const over = { state: 'completed', buyerId: buyer.id } as const;
    await api.addOnlineSale(await api.addItem(sellerId), over);
  }
  const unpaid = { state: 'reserved', buyerId: buyer.id } as const;
  await api.addOnlineSale(await api.addItem(sellerId), unpaid);
  for (const [who, as] of [
    [owner, 'seller'],
    [buyer, 'buyer'],
  ] as const) {
    expect(await list(who, `as=${as}&open=true&limit=1`)).toMatchObject({
      sales: [{ id: saleId, dispute: { id: disputeId, reason: 'fake', status: 'seller' } }],
      next: null,
    });
    const all = await list(who, `as=${as}`);
    expect(all.sales).toHaveLength(4);
    expect(all.sales.filter((sale) => sale.dispute !== null)).toHaveLength(1);
  }
  expect((await api.call(owner, 'GET', '/v1/sales?as=seller&open=false')).statusCode).toBe(400);
});
