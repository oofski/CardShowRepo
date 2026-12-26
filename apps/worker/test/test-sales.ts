import { randomUUID } from 'node:crypto';

import {
  addresses,
  disputes,
  items,
  moneyMoves,
  offers,
  reservations,
  sales,
  sellerAccounts,
  shipments,
  users,
} from '@app/db';
import { type DealState, isRunning, type PaymentState } from '@app/domain';
import { eq } from 'drizzle-orm';

import type { TestInventory } from './test-worker.ts';

const RAW = { grader: null, grade: null };
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000);

export async function addBuyer({ db }: TestInventory): Promise<string> {
  const id = randomUUID();
  const handle = `b_${id.slice(0, 13).replace('-', '_')}`;
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  await db.insert(users).values({ id, handle, displayName: 'Buyer', ...age });
  return id;
}

/** An online sale whose present wait ends in so many minutes, with what belongs to its state. */
export async function addSale(
  inventory: TestInventory,
  {
    state,
    dueIn,
    paymentState = state === 'reserved' ? 'failed' : 'paid',
    dispute,
  }: {
    state: Exclude<DealState, 'cancelled'>;
    dueIn: number;
    paymentState?: PaymentState;
    dispute?: Partial<typeof disputes.$inferInsert>;
  },
) {
  const { db } = inventory;
  const buyerId = await addBuyer(inventory);
  const itemId = await inventory.addItem({ ...RAW, visibility: 'live', saleState: state });
  const [seller] = await db
    .select({ sellerId: items.sellerId, ownerId: sellerAccounts.ownerUserId })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .where(eq(items.id, itemId));
  if (seller === undefined) throw new Error('No seller');
  const { sellerId, ownerId } = seller;
  const [offerId, saleId, addressId] = [randomUUID(), randomUUID(), randomUUID()];
  const place = { line1: '1 Main St', city: 'Dallas', region: 'TX', postalCode: '75201' };
  await db
    .insert(addresses)
    .values({ id: addressId, userId: buyerId, name: 'Someone', ...place, replacedAt: new Date() });
  const both = { itemId, sellerId, buyerId, channel: 'online' } as const;
  await db.insert(offers).values({
    ...both,
    id: offerId,
    madeBy: 'buyer',
    itemTitle: 'A card',
    amountCents: 10_000,
    shippingPaidBy: 'seller',
    paymentMethodRef: 'pm_1',
    status: 'accepted',
    expiresAt: new Date(),
  });
  await db.insert(sales).values({
    ...both,
    id: saleId,
    soldBy: ownerId,
    offerId,
    state,
    paymentState,
    paymentProblem: paymentState === 'failed' ? 'declined' : null,
    dueAt: isRunning(state) ? minutesFromNow(dueIn) : null,
    soldAt: state === 'reserved' ? null : new Date(),
    completedAt: state === 'completed' ? new Date() : null,
    endedBecause: state === 'refunded' ? 'dispute' : null,
    priceCents: 10_000,
    shippingPaidBy: 'seller',
    processingCents: 320,
    appFeeCents: 80,
    shipToId: addressId,
  });
  await db.insert(moneyMoves).values({
    saleId,
    kind: 'charge',
    amountCents: 10_000,
    paymentMethodRef: 'pm_1',
    providerRef: `pi_${saleId}`,
    status: state === 'reserved' ? 'waiting' : 'done',
  });
  if (state === 'reserved') await db.insert(reservations).values({ itemId, buyerId, offerId });
  if (['shipped', 'delivered', 'disputed'].includes(state)) {
    await db.insert(shipments).values({
      saleId,
      direction: 'to_buyer',
      carrier: 'ups',
      trackingNumber: '1Z5R89390357567127',
      signatureRequired: false,
      shippedAt: new Date(),
    });
  }
  if (dispute !== undefined) {
    const values = { reason: 'fake', note: 'It is fake', status: 'seller', ...dispute } as const;
    const isReturn = values.status === 'return' || values.status === 'returning';
    await db
      .insert(disputes)
      .values({ saleId, ...values, ...(isReturn && { returnToId: addressId }) });
  }
  return { saleId, itemId, buyerId, ownerId };
}
