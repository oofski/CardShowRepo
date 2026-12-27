import { randomUUID } from 'node:crypto';

import {
  addresses,
  createJobSender,
  items,
  moneyMoves,
  offers,
  sales,
  sellerAccounts,
  users,
  webhookEvents,
} from '@app/db';
import type { DealState, PaymentState } from '@app/domain';
import { createSupabaseStorage, type ProviderEvent } from '@app/providers';
import { createFakePayments, type FakePayments } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import { type Mock, vi } from 'vitest';

import type { MoneyJobDependencies } from '../src/worker.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

export interface TestMoney extends TestInventory {
  deps: MoneyJobDependencies & { reportError: Mock<MoneyJobDependencies['reportError']> };
  fake: FakePayments;
  addPerson: () => Promise<string>;
  addSeller: (values?: Partial<typeof sellerAccounts.$inferInsert>) => Promise<string>;
  /** An online sale of $100 with its payment at the provider. */
  addSale: (
    state?: DealState,
    payment?: PaymentState,
  ) => Promise<{
    saleId: string;
    paymentRef: string;
  }>;
  /** What the webhook route writes down. */
  addEvent: (event: Pick<ProviderEvent, 'about' | 'ref'>) => Promise<string>;
  /** The payloads of a queue that wait. */
  jobsIn: (queue: string) => Promise<unknown[]>;
}

/** A seller, some buyers and a payment provider in memory, for the jobs that hear or ask what is true there. */
export async function startTestMoney(databaseServerUrl: string): Promise<TestMoney> {
  const inventory = await startTestInventory(databaseServerUrl);
  const { database, pool, db, addItem } = inventory;
  const fake = createFakePayments();
  const jobs = createJobSender(database.config, () => {});
  const reportError = vi.fn<MoneyJobDependencies['reportError']>();
  const storage = createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 });

  const addPerson: TestMoney['addPerson'] = async () => {
    const id = randomUUID();
    const now = new Date();
    await db.insert(users).values({
      id,
      handle: `u_${id.slice(0, 13).replace('-', '_')}`,
      displayName: 'Someone',
      emailConfirmedAt: now,
      phoneConfirmedAt: now,
      verificationLevel: 1,
      ageConfirmed: 18,
      ageConfirmedAt: now,
    });
    return id;
  };

  return {
    ...inventory,
    deps: { pool, jobs, storage, payments: fake.provider, reportError, logger: { warn: () => {} } },
    fake,
    addPerson,
    async addSeller(values) {
      const id = randomUUID();
      await db.insert(sellerAccounts).values({ id, ownerUserId: await addPerson(), ...values });
      return id;
    },
    async addSale(state = 'sold', paymentState = 'paid') {
      const [buyerId, saleId, shipToId, offerId] = [
        await addPerson(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      const itemId = await addItem({ saleState: state === 'cancelled' ? 'available' : state });
      const [item] = await db.select().from(items).where(eq(items.id, itemId));
      if (item === undefined) throw new Error('No item');
      const { sellerId } = item;
      const { customerRef } = await fake.provider.createCustomer({ userId: buyerId });
      const amountCents = 10_000;
      const payment = { key: saleId, saleId, customerRef, amountCents };
      const { paymentRef } = await fake.provider.createPayment(payment);
      const cardRef = fake.addCard(customerRef);
      if (paymentState !== 'processing') {
        await fake.provider.confirmPayment({ key: `${saleId}:confirm`, paymentRef, cardRef });
      }
      const place = { line1: '1 Main St', city: 'Dallas', region: 'TX', postalCode: '75201' };
      await db.insert(addresses).values({ id: shipToId, userId: buyerId, name: 'A', ...place });
      await db.insert(offers).values({
        id: offerId,
        itemId,
        sellerId,
        buyerId,
        madeBy: 'buyer',
        itemTitle: 'A card',
        channel: 'online',
        status: 'accepted',
        amountCents,
        shippingPaidBy: 'seller',
        paymentMethodRef: cardRef,
        expiresAt: new Date(),
      });
      const [owner] = await db.select().from(sellerAccounts).where(eq(sellerAccounts.id, sellerId));
      const isOver = ['completed', 'refunded', 'cancelled'].includes(state);
      const soldAt = state === 'reserved' || state === 'cancelled' ? null : new Date();
      await db.insert(sales).values({
        id: saleId,
        itemId,
        sellerId,
        soldBy: owner?.ownerUserId ?? '',
        buyerId,
        offerId,
        channel: 'online',
        state,
        paymentState,
        paymentProblem: paymentState === 'failed' ? 'declined' : null,
        dueAt: isOver ? null : new Date(Date.now() + 60 * 60_000),
        soldAt,
        completedAt: state === 'completed' ? new Date() : null,
        endedBecause: state === 'refunded' || state === 'cancelled' ? 'not_shipped' : null,
        priceCents: amountCents,
        shippingPaidBy: 'seller',
        shipToId,
      });
      await db.insert(moneyMoves).values({
        saleId,
        kind: 'charge',
        amountCents,
        paymentMethodRef: cardRef,
        providerRef: paymentRef,
        status: soldAt === null ? 'waiting' : 'done',
      });
      return { saleId, paymentRef };
    },
    async addEvent({ about, ref }) {
      const values = { provider: 'stripe', eventId: randomUUID(), type: 'test' } as const;
      const [event] = await db
        .insert(webhookEvents)
        .values({ ...values, about, objectRef: ref })
        .returning();
      if (event === undefined) throw new Error('No event');
      return event.id;
    },
    async jobsIn(queue) {
      const found = await database.query(
        `select data from pgboss.job where name = $1 and state = 'created' order by created_on`,
        [queue],
      );
      return found.map((job) => job['data']);
    },
    async close() {
      await jobs.stop();
      await inventory.close();
    },
  };
}
