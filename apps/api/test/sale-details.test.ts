import { randomUUID } from 'node:crypto';

import { items, sales, sellerAccounts } from '@app/db';
import { photoKeys } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { AT_BOOTH, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

async function createScene() {
  const [owner, staff, buyer] = [
    await api.addPerson({}, { displayName: 'The Shop' }),
    await api.addPerson({}, { displayName: 'Secret Staff' }),
    await api.addPerson({}, { displayName: 'The Buyer' }),
  ];
  const sellerId = await api.addSeller(owner);
  await api.addStaff(sellerId, staff);
  const cardId = await api.addCard({ player: 'Test Player' });
  const itemId = await api.addItem(sellerId, { cardId, visibility: 'live', costCents: 777_123 });
  return { owner, staff, buyer, sellerId, itemId };
}
const look = async (who: Person, saleId: string) => {
  const response = await api.call(who, 'GET', `/v1/sales/${saleId}`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<Record<string, unknown>>();
};

describe('a sale', () => {
  it('shows each side the other, and only the owner what it costs them', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const { saleId, offerId } = await api.addOnlineSale(itemId, {
      buyerId: buyer.id,
      soldBy: staff.id,
      priceCents: 10_000,
      shippingPaidBy: 'buyer',
      shippingCents: 500,
      processingCents: 335,
      appFeeCents: 65,
    });
    const both = {
      id: saleId,
      offerId,
      item: { id: itemId, title: '2024 Topps Chrome #1 Test Player (base)', photo: null },
      channel: 'online',
      state: 'sold',
      paymentState: 'paid',
      priceCents: 10_000,
      shippingCents: 500,
      chargedCents: 10_500,
    };
    const fees = { processingCents: 335, appFeeCents: 65, sellerCents: 10_100 };
    const [toBuyer, toStaff, toOwner] = [
      await look(buyer, saleId),
      await look(staff, saleId),
      await look(owner, saleId),
    ];
    expect(toBuyer).toMatchObject({ ...both, you: 'buyer', fees: null, soldBy: null });
    expect(toBuyer).toMatchObject({ other: { handle: owner.handle, displayName: 'The Shop' } });
    const seller = { ...both, you: 'seller', other: { handle: buyer.handle } };
    const soldBy = { handle: staff.handle, displayName: 'Secret Staff' };
    expect(toStaff).toMatchObject({ ...seller, soldBy, fees: null });
    expect(toOwner).toMatchObject({ ...seller, soldBy, fees });

    for (const secret of [staff.handle, 'Secret Staff', '777123', '335', '10100']) {
      expect(JSON.stringify(toBuyer)).not.toContain(secret);
    }
    const everything = JSON.stringify([toBuyer, toStaff, toOwner]);
    // Who sees the address and for how long is in shipments.test.ts.
    for (const secret of ['777123', 'pm_test', 'pi_', buyer.id, buyer.email]) {
      expect(everything).not.toContain(secret);
    }
  });

  it('tells only the buyer why a payment failed', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const failed = {
      state: 'reserved',
      paymentState: 'failed',
      paymentProblem: 'confirm',
    } as const;
    const { saleId } = await api.addOnlineSale(itemId, { buyerId: buyer.id, ...failed });
    expect(await look(buyer, saleId)).toMatchObject({ paymentProblem: 'confirm' });
    for (const who of [owner, staff]) {
      expect(await look(who, saleId)).toMatchObject({
        paymentState: 'failed',
        paymentProblem: null,
      });
    }
  });

  it('keeps what the item was, also when it is another card later', async () => {
    const { buyer, itemId } = await createScene();
    const { saleId } = await api.addOnlineSale(itemId, { buyerId: buyer.id, state: 'cancelled' });
    const cardId = await api.addCard({ player: 'Another Player' });
    await api.db.update(items).set({ cardId }).where(eq(items.id, itemId));
    const { item } = await look(buyer, saleId);
    expect(item).toMatchObject({ title: '2024 Topps Chrome #1 Test Player (base)' });
  });

  it("shows the buyer no photo of an item that is the seller's again", async () => {
    const seen: unknown[] = [];
    for (const state of ['completed', 'refunded', 'cancelled'] as const) {
      const { owner, buyer, itemId } = await createScene();
      const { saleId } = await api.addOnlineSale(itemId, { buyerId: buyer.id, state });
      // Perhaps they have taken a new one since, of another card. The item is private.
      const { large, thumbnail } = photoKeys(await api.addPhoto(itemId), 1);
      const file = { body: Buffer.from(''), contentType: 'image/webp', createdAt: new Date() };
      for (const key of [large, thumbnail]) api.storage.files.set(key, file);
      const photoFor = async (who: Person) => {
        const { photo } = (await look(who, saleId))['item'] as { photo: string | null };
        return photo?.includes(thumbnail) ?? null;
      };
      seen.push([state, await photoFor(buyer), await photoFor(owner)]);
    }
    expect(seen).toEqual([
      ['completed', true, true],
      ['refunded', null, true],
      ['cancelled', null, true],
    ]);
  });

  it('at a booth has no other side when nobody knows who bought it', async () => {
    const { owner, sellerId, itemId } = await createScene();
    const id = randomUUID();
    await api.db.insert(sales).values({
      ...AT_BOOTH,
      id,
      itemId,
      sellerId,
      soldBy: owner.id,
      soldAt: new Date(),
      priceCents: 900,
    });
    expect(await look(owner, id)).toMatchObject({
      channel: 'booth',
      state: 'completed',
      paymentState: 'none',
      other: null,
      shippingPaidBy: null,
      fees: { processingCents: 0, appFeeCents: 0, sellerCents: 900 },
    });
  });
});

it('is nothing for the owner of another seller account, also not for one who is staff elsewhere', async () => {
  const { itemId } = await createScene();
  const { saleId } = await api.addOnlineSale(itemId);
  const stranger = await api.addPerson();
  await api.addSeller(stranger);
  const response = await api.call(stranger, 'GET', `/v1/sales/${saleId}`);
  const unknown = await api.call(stranger, 'GET', `/v1/sales/${randomUUID()}`);
  expect([response.statusCode, response.json<{ error: { code: string } }>().error.code]).toEqual([
    404,
    'not_found',
  ]);
  expect(unknown.statusCode).toBe(404);
  expect(await api.db.$count(sellerAccounts)).toBeGreaterThan(1);
});
