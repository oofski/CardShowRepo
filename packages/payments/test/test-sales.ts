import { randomUUID } from 'node:crypto';

import {
  addresses,
  cards,
  createDatabase,
  createJobSender,
  createPool,
  type Database,
  items,
  lockSale,
  moneyMoves,
  moveSale,
  offers,
  reservations,
  type SaleRow,
  sales,
  sellerAccounts,
  users,
  withTransaction,
} from '@app/db';
import { createTestDatabase, type TestDatabase } from '@app/db/testing';
import type { MoneyMove, SaleChange } from '@app/domain';
import type { Payment } from '@app/providers';
import { createFakePayments, type FakeCard, type FakePayments } from '@app/providers/testing';
import { and, eq } from 'drizzle-orm';
import { type Mock, vi } from 'vitest';

import type { PaymentDependencies } from '../src/index.ts';

type MoneyRow = typeof moneyMoves.$inferSelect;

export interface TestSales {
  deps: PaymentDependencies;
  db: Database;
  database: TestDatabase;
  payments: FakePayments;
  reportError: Mock<PaymentDependencies['reportError']>;
  seller: { sellerId: string; accountRef: string };
  customerRef: string;
  /** A sale of $100 with $5 shipping whose offer was just accepted: nobody has paid yet. */
  addSale: (card?: FakeCard) => Promise<string>;
  /** Does these one after the other, as a person or the clock would. */
  move: (saleId: string, ...changes: SaleChange[]) => Promise<void>;
  read: (saleId: string) => Promise<SaleRow>;
  /** The state of the deal, of the money and of the item. */
  stateOf: (saleId: string) => Promise<string>;
  rowOf: (saleId: string, kind: MoneyMove) => Promise<MoneyRow | undefined>;
  setRow: (
    saleId: string,
    kind: MoneyMove,
    values: Partial<typeof moneyMoves.$inferInsert>,
  ) => Promise<void>;
  /** The time of its present state is over. */
  endTime: (saleId: string) => Promise<void>;
  /** All payments that were ever made for it. */
  paymentsOf: (saleId: string) => Payment[];
  close: () => Promise<void>;
}

/** A database with one seller, who can be paid, and one buyer. */
export async function startTestSales(databaseServerUrl: string): Promise<TestSales> {
  const database = await createTestDatabase(databaseServerUrl);
  const pool = createPool(database.config, {
    applicationName: 'test',
    onConnectionError: () => {},
  });
  const db = createDatabase(pool);
  const jobs = createJobSender(database.config, () => {});
  const payments = createFakePayments();
  const reportError = vi.fn<PaymentDependencies['reportError']>();

  const [ownerId, buyerId, sellerId] = [randomUUID(), randomUUID(), randomUUID()];
  const [cardId, shipToId] = [randomUUID(), randomUUID()];
  const { customerRef } = await payments.provider.createCustomer({ userId: buyerId });
  const { accountRef } = await payments.provider.createSellerAccount({
    sellerId,
    email: 'seller@example.com',
    handle: 'the_seller',
  });
  payments.changeSeller(accountRef, { enabled: true, need: null });
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  await db.insert(users).values([
    { id: ownerId, handle: 'the_seller', displayName: 'Seller', ...age },
    { id: buyerId, handle: 'the_buyer', displayName: 'Buyer', ...age },
  ]);
  await db.update(users).set({ providerCustomerId: customerRef }).where(eq(users.id, buyerId));
  await db.insert(sellerAccounts).values({
    id: sellerId,
    ownerUserId: ownerId,
    providerAccountId: accountRef,
    payoutsEnabled: true,
  });
  const place = { line1: 'B', city: 'C', region: 'TX', postalCode: '75201' };
  await db.insert(addresses).values({ id: shipToId, userId: buyerId, name: 'A', ...place });
  await db.insert(cards).values({
    id: cardId,
    sport: 'baseball',
    brand: 'Topps',
    year: '2024',
    setName: 'Chrome',
    insertName: '',
    cardNumber: '1',
    variation: '',
    parallel: '',
    player: 'Someone',
    identityKey: 'a card',
    searchWords: ['topps'],
    extraWords: 0,
    source: 'a list',
  });

  const read = async (saleId: string) => {
    const [sale] = await db.select().from(sales).where(eq(sales.id, saleId));
    if (sale === undefined) throw new Error('No sale');
    return sale;
  };
  const isRow = (saleId: string, kind: MoneyMove) =>
    and(eq(moneyMoves.saleId, saleId), eq(moneyMoves.kind, kind));

  return {
    deps: { pool, jobs, payments: payments.provider, reportError },
    db,
    database,
    payments,
    reportError,
    seller: { sellerId, accountRef },
    customerRef,
    addSale: async (card = 'works') => {
      const [saleId, itemId, offerId] = [randomUUID(), randomUUID(), randomUUID()];
      const paymentMethodRef = payments.addCard(customerRef, card);
      const two = { itemId, sellerId, buyerId };
      const shipping = { shippingPaidBy: 'buyer', shippingCents: 500 } as const;
      await db
        .insert(items)
        .values({ id: itemId, sellerId, cardId, visibility: 'live', saleState: 'reserved' });
      await db.insert(offers).values({
        ...two,
        id: offerId,
        madeBy: 'buyer',
        itemTitle: 'A card',
        channel: 'online',
        amountCents: 10_000,
        ...shipping,
        paymentMethodRef,
        status: 'accepted',
        expiresAt: new Date(),
      });
      await db.insert(reservations).values({ itemId, buyerId, offerId });
      await db.insert(sales).values({
        ...two,
        id: saleId,
        soldBy: ownerId,
        offerId,
        channel: 'online',
        state: 'reserved',
        paymentState: 'processing',
        dueAt: new Date(Date.now() + 24 * 3_600_000),
        priceCents: 10_000,
        ...shipping,
        processingCents: 335,
        appFeeCents: 65,
        shipToId,
      });
      await db
        .insert(moneyMoves)
        .values({ saleId, kind: 'charge', amountCents: 10_500, paymentMethodRef });
      return saleId;
    },
    move: async (saleId, ...changes) => {
      for (const change of changes) {
        const moved = await withTransaction(pool, async (tx) => {
          const locked = await lockSale(tx, saleId);
          if (locked === undefined) throw new Error('No sale');
          return moveSale(tx, jobs, { ...locked, change, actorId: null });
        });
        if (moved === undefined) throw new Error(`Not possible: ${change}`);
      }
    },
    read,
    stateOf: async (saleId) => {
      const { state, paymentState, itemId } = await read(saleId);
      const [item] = await db.select().from(items).where(eq(items.id, itemId));
      return `${state}/${paymentState}, item ${item?.saleState}`;
    },
    rowOf: async (saleId, kind) =>
      (await db.select().from(moneyMoves).where(isRow(saleId, kind)))[0],
    setRow: async (saleId, kind, values) => {
      await db.update(moneyMoves).set(values).where(isRow(saleId, kind));
    },
    endTime: async (saleId) => {
      await db
        .update(sales)
        .set({ dueAt: new Date(0) })
        .where(eq(sales.id, saleId));
    },
    paymentsOf: (saleId) => payments.payments().filter((payment) => payment.saleId === saleId),
    close: async () => {
      await jobs.stop();
      await pool.end();
      await database.drop();
    },
  };
}
