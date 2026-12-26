import { randomUUID } from 'node:crypto';

import {
  auditLog,
  createJobSender,
  createPool,
  type JobSender,
  items,
  lockSale,
  moveSale,
  offers,
  sales,
  sellerAccounts,
  withTransaction,
} from '@app/db';
import { DEAL_STATES, photoKeys } from '@app/domain';
import { and, eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { beginSale } from '../src/sales.ts';
import { giveCard } from './purchase-scene.ts';
import { AT_BOOTH, type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, times } from './test-deals.ts';

let api: TestApi;
let pool: Pool;
let jobs: JobSender;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  const { config } = api.database;
  pool = createPool(config, { applicationName: 'clock', onConnectionError: () => {} });
  jobs = createJobSender(config, () => {});
});
afterAll(async () => {
  await jobs.stop();
  await pool.end();
  await api.close();
});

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

describe('the name of a buyer', () => {
  const choose = (who: Person, saleId: string, isAnonymous: boolean) =>
    api.call(who, 'PATCH', `/v1/sales/${saleId}`, { isAnonymous });
  const isHidden = async (saleId: string) => {
    const [sale] = await api.db.select().from(sales).where(eq(sales.id, saleId));
    return sale?.isAnonymous;
  };
  const changesOf = async (saleId: string) => {
    const isChange = eq(auditLog.action, 'sale.anonymous_changed');
    const rows = await api.db
      .select()
      .from(auditLog)
      .where(and(isChange, eq(auditLog.entityId, saleId)))
      .orderBy(auditLog.createdAt);
    return rows.map(({ actorId, before, after }) => ({ actorId, before, after }));
  };

  it('is for the buyer to show or hide in every state, and both sides read which it is', async () => {
    for (const state of DEAL_STATES) {
      const { owner, staff, buyer, itemId } = await createScene();
      const { saleId } = await api.addOnlineSale(itemId, { state, buyerId: buyer.id });
      expect(await look(buyer, saleId)).toMatchObject({ isAnonymous: true });
      const shown = await choose(buyer, saleId, false);
      expect([shown.statusCode, shown.headers['cache-control']]).toEqual([200, 'no-store']);
      expect(shown.json()).toEqual(await look(buyer, saleId));
      for (const who of [buyer, owner, staff]) {
        expect(await look(who, saleId)).toMatchObject({ state, isAnonymous: false });
      }
      expect(codeOf(await choose(buyer, saleId, false))).toBe('200'); // the same again
      expect((await choose(buyer, saleId, true)).json()).toMatchObject({ isAnonymous: true });
      const [hidden, named] = [{ isAnonymous: true }, { isAnonymous: false }];
      expect(await changesOf(saleId)).toEqual([
        { actorId: buyer.id, before: hidden, after: named },
        { actorId: buyer.id, before: named, after: hidden },
      ]);
    }
  });

  it('is nothing that the seller, an admin or anyone else can change', async () => {
    const { owner, staff, buyer, itemId } = await createScene();
    const { saleId } = await api.addOnlineSale(itemId, { buyerId: buyer.id });
    const admin = await api.addPerson({}, { isAdmin: true });
    const unknown = await choose(buyer, randomUUID(), false);
    const withoutId = (body: string) => body.replace(/"requestId":"[^"]+"/, '');
    for (const who of [owner, staff, admin, await api.addPerson()]) {
      const refused = await choose(who, saleId, false);
      expect([refused.statusCode, withoutId(refused.body)]).toEqual([404, withoutId(unknown.body)]);
    }
    expect([await isHidden(saleId), await changesOf(saleId)]).toEqual([true, []]);
    const body = { isAnonymous: 'no' };
    const wrong = await api.call(buyer, 'PATCH', `/v1/sales/${saleId}`, body);
    expect(codeOf(wrong)).toBe('400 invalid_request');
  });

  it('is never public for a sale at a booth', async () => {
    const { owner, buyer, sellerId, itemId } = await createScene();
    const offerId = await api.addOffer(itemId, { buyerId: buyer.id, status: 'accepted' });
    const [id, soldAt] = [randomUUID(), new Date()];
    const sale = { id, itemId, sellerId, soldBy: owner.id, buyerId: buyer.id, offerId };
    await api.db.insert(sales).values({ ...AT_BOOTH, ...sale, soldAt, priceCents: 900 });
    expect(codeOf(await choose(buyer, id, false))).toBe('409 not_online');
    expect(codeOf(await choose(owner, id, false))).toBe('404 not_found');
    expect(await isHidden(id)).toBe(true);
  });

  it('is hidden at first after an offer, and after a bid as the bid was', async () => {
    const shop = await api.addPerson({}, { verificationLevel: 2 });
    const sellerId = await api.addSeller(shop);
    const buyer = await api.addPerson();
    const paymentMethodId = await giveCard(api, buyer);
    const addItem = () => api.addItem(sellerId, { visibility: 'live', ships: true });
    const terms = { channel: 'online', amountCents: 10_000, paymentMethodId };
    const made = await api.call(buyer, 'POST', `/v1/items/${await addItem()}/offers`, terms);
    const accept = `/v1/offers/${made.json<{ id: string }>().id}/accept`;
    const { sale } = (await api.call(shop, 'POST', accept)).json<{ sale: { id: string } }>();
    expect(await isHidden(sale.id)).toBe(true);

    const shipToId = await api.addAddress(buyer.id, { replacedAt: new Date() });
    for (const isAnonymous of [true, false]) {
      const offerId = await api.addOffer(await addItem(), {
        buyerId: buyer.id,
        channel: 'online',
        status: 'accepted',
        shippingPaidBy: 'seller',
        paymentMethodRef: paymentMethodId,
      });
      const [offer] = await api.db.select().from(offers).where(eq(offers.id, offerId));
      if (offer === undefined) throw new Error('no offer');
      const fromBid = { offer, soldBy: shop.id, shipToId, cardRef: paymentMethodId, isAnonymous };
      await withTransaction(pool, (tx) => beginSale(tx, jobs, fromBid, shop.id));
      const [begun] = await api.db.select().from(sales).where(eq(sales.offerId, offerId));
      expect(begun?.isAnonymous).toBe(isAnonymous);
    }
  });

  it('stays as chosen when the sale is completed at the same moment, 200 times', async () => {
    const complete = (saleId: string) =>
      withTransaction(pool, async (tx) => {
        const locked = await lockSale(tx, saleId);
        if (locked === undefined) throw new Error('No sale');
        return moveSale(tx, jobs, { ...locked, change: 'inspection_over', actorId: null });
      });
    for (let round = 0; round < 20; round += 1) {
      const deals = await times(10, async () => {
        const { buyer, itemId } = await createScene();
        const state = { state: 'delivered', buyerId: buyer.id } as const;
        return { buyer, ...(await api.addOnlineSale(itemId, state)) };
      });
      const results = await Promise.all(
        deals.flatMap(({ buyer, saleId }, index) => {
          const chosen = choose(buyer, saleId, false).then(codeOf);
          const done = complete(saleId).then((sale) => sale?.state);
          return index % 2 === 0 ? [chosen, done] : [done, chosen];
        }),
      );
      expect(new Set(results)).toEqual(new Set(['200', 'completed']));
      for (const { saleId } of deals) {
        const [sale] = await api.db.select().from(sales).where(eq(sales.id, saleId));
        expect(sale).toMatchObject({ state: 'completed', isAnonymous: false });
      }
    }
    expect(api.reportError).not.toHaveBeenCalled();
  });
});
