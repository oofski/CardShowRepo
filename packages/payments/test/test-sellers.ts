import { randomUUID } from 'node:crypto';

import {
  auditLog,
  createDatabase,
  createJobSender,
  createPool,
  type Database,
  sellerAccounts,
  subscriptions,
  users,
} from '@app/db';
import { createTestDatabase } from '@app/db/testing';
import type { PaidPlan } from '@app/domain';
import { createFakePayments, type FakePayments } from '@app/providers/testing';
import { asc, eq } from 'drizzle-orm';
import { type Mock, vi } from 'vitest';

import type { PaymentDependencies } from '../src/index.ts';

export const DAY = 24 * 60 * 60_000;

export interface TestSellers {
  deps: PaymentDependencies & { reportError: Mock<PaymentDependencies['reportError']> };
  fake: FakePayments;
  db: Database;
  addSeller: (
    values?: Partial<typeof sellerAccounts.$inferInsert>,
    owner?: Partial<typeof users.$inferInsert>,
  ) => Promise<{ sellerId: string; ownerId: string }>;
  /** A seller who began to buy a plan, with the page at the provider. */
  addBuyer: (plan?: PaidPlan) => Promise<{
    sellerId: string;
    ownerId: string;
    customerRef: string;
    subscriptionId: string;
    checkoutRef: string;
  }>;
  sellerOf: (sellerId: string) => Promise<typeof sellerAccounts.$inferSelect>;
  subscriptionsOf: (sellerId: string) => Promise<(typeof subscriptions.$inferSelect)[]>;
  levelOf: (userId: string) => Promise<number | undefined>;
  auditOf: (entityId: string) => Promise<(typeof auditLog.$inferSelect)[]>;
  close: () => Promise<void>;
}

/** A database and a payment provider in memory, for what follows from the provider about a seller. */
export async function startTestSellers(databaseServerUrl: string): Promise<TestSellers> {
  const database = await createTestDatabase(databaseServerUrl);
  const pool = createPool(
    { ...database.config, poolMax: 20 },
    { applicationName: 'test', onConnectionError: () => {} },
  );
  const db = createDatabase(pool);
  const fake = createFakePayments();
  const jobs = createJobSender(database.config, () => {});
  const reportError = vi.fn<PaymentDependencies['reportError']>();

  const addSeller: TestSellers['addSeller'] = async (values, owner) => {
    const [ownerId, sellerId] = [randomUUID(), randomUUID()];
    const now = new Date();
    await db.insert(users).values({
      id: ownerId,
      handle: `u_${ownerId.slice(0, 13).replace('-', '_')}`,
      displayName: 'Seller',
      emailConfirmedAt: now,
      phoneConfirmedAt: now,
      verificationLevel: 1,
      ageConfirmed: 18,
      ageConfirmedAt: now,
      ...owner,
    });
    await db.insert(sellerAccounts).values({ id: sellerId, ownerUserId: ownerId, ...values });
    return { sellerId, ownerId };
  };
  const subscriptionsOf: TestSellers['subscriptionsOf'] = (sellerId) =>
    db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.sellerId, sellerId))
      .orderBy(asc(subscriptions.createdAt));

  return {
    deps: { pool, payments: fake.provider, jobs, reportError },
    fake,
    db,
    addSeller,
    async addBuyer(plan = 'seller') {
      const customer = { sellerId: randomUUID(), email: 'owner@example.com' };
      const { customerRef } = await fake.provider.createBillingCustomer(customer);
      const { sellerId, ownerId } = await addSeller({ billingCustomerId: customerRef });
      const subscriptionId = randomUUID();
      const priceCents = plan === 'seller' ? 3_000 : 10_000;
      const expiresAt = new Date(Date.now() + 60 * 60_000);
      const page = { subscriptionId, customerRef, plan, priceCents, expiresAt };
      const { checkoutRef } = await fake.provider.openCheckout(page);
      await db.insert(subscriptions).values({
        id: subscriptionId,
        sellerId,
        plan,
        priceCents,
        checkoutExpiresAt: expiresAt,
        providerCheckoutId: checkoutRef,
      });
      return { sellerId, ownerId, customerRef, subscriptionId, checkoutRef };
    },
    async sellerOf(sellerId) {
      const [seller] = await db
        .select()
        .from(sellerAccounts)
        .where(eq(sellerAccounts.id, sellerId));
      if (seller === undefined) throw new Error('No seller');
      return seller;
    },
    subscriptionsOf,
    async levelOf(userId) {
      const [user] = await db.select().from(users).where(eq(users.id, userId));
      return user?.verificationLevel;
    },
    auditOf: (entityId) =>
      db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, entityId))
        .orderBy(asc(auditLog.createdAt)),
    async close() {
      await jobs.stop();
      await pool.end();
      await database.drop();
    },
  };
}
