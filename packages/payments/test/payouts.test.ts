import { randomUUID } from 'node:crypto';

import { sellerAccounts, updateVerificationLevel, users, withTransaction } from '@app/db';
import { ProviderUnavailableError } from '@app/providers';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';

import { syncPayouts } from '../src/index.ts';
import { untilWritten } from '../src/payouts.ts';
import { startTestSellers, type TestSellers } from './test-sellers.ts';

let test: TestSellers;
beforeAll(async () => {
  test = await startTestSellers(inject('databaseServerUrl'));
});
afterAll(() => test.close());

const WORKS = { enabled: true, need: null } as const;
const BLOCKED = { enabled: false, need: 'support' } as const;

async function addSellerWithAccount(owner?: Partial<typeof users.$inferInsert>) {
  const words = { sellerId: randomUUID(), email: 'owner@example.com', handle: 'owner' };
  const { accountRef } = await test.fake.provider.createSellerAccount(words);
  return { accountRef, ...(await test.addSeller({ providerAccountId: accountRef }, owner)) };
}
const payoutsOf = async (sellerId: string) => {
  const { payoutsEnabled, payoutsNeed } = await test.sellerOf(sellerId);
  return [payoutsEnabled, payoutsNeed];
};

it('copies what the provider says, and the level follows both ways', async () => {
  const { accountRef, sellerId, ownerId } = await addSellerWithAccount();
  await syncPayouts(test.deps, sellerId);
  expect([await payoutsOf(sellerId), await test.levelOf(ownerId)]).toEqual([[false, 'details'], 1]);

  test.fake.changeSeller(accountRef, WORKS);
  await syncPayouts(test.deps, sellerId);
  expect([await payoutsOf(sellerId), await test.levelOf(ownerId)]).toEqual([[true, null], 2]);

  // A warning, while they still work.
  test.fake.changeSeller(accountRef, { enabled: true, need: 'details' });
  await syncPayouts(test.deps, sellerId);
  expect([await payoutsOf(sellerId), await test.levelOf(ownerId)]).toEqual([[true, 'details'], 2]);

  test.fake.closeSeller(accountRef);
  await syncPayouts(test.deps, sellerId);
  expect([await payoutsOf(sellerId), await test.levelOf(ownerId)]).toEqual([[false, 'support'], 1]);
  expect((await test.auditOf(sellerId)).map((entry) => [entry.action, entry.after])).toEqual([
    ['seller.payouts_changed', { payoutsEnabled: false, payoutsNeed: 'details' }],
    ['seller.payouts_changed', { payoutsEnabled: true, payoutsNeed: null }],
    ['seller.payouts_changed', { payoutsEnabled: true, payoutsNeed: 'details' }],
    ['seller.payouts_changed', { payoutsEnabled: false, payoutsNeed: 'support' }],
  ]);
});

it('gives someone whom an admin trusts their level back', async () => {
  const trusted = { trustedAt: new Date() };
  const { accountRef, sellerId, ownerId } = await addSellerWithAccount(trusted);
  const levels: (number | undefined)[] = [];
  for (const state of [WORKS, BLOCKED, WORKS]) {
    test.fake.changeSeller(accountRef, state);
    await syncPayouts(test.deps, sellerId);
    levels.push(await test.levelOf(ownerId));
  }
  expect(levels).toEqual([3, 1, 3]);
});

it('writes no history when nothing is new', async () => {
  const { accountRef, sellerId, ownerId } = await addSellerWithAccount();
  test.fake.changeSeller(accountRef, WORKS);
  await Promise.all(Array.from({ length: 10 }, () => syncPayouts(test.deps, sellerId)));
  expect(
    [await test.auditOf(sellerId), await test.auditOf(ownerId)].map((list) => list.length),
  ).toEqual([1, 1]);
  const { providerVersion, providerCheckedAt } = await test.sellerOf(sellerId);
  expect([providerVersion, providerCheckedAt instanceof Date]).toEqual([10, true]);
});

it('does nothing for a seller without an account there', async () => {
  const { sellerId } = await test.addSeller();
  await syncPayouts(test.deps, sellerId);
  expect((await test.sellerOf(sellerId)).providerCheckedAt).toBeNull();
});

it('leaves everything as it is when nobody answers', async () => {
  const { accountRef, sellerId } = await addSellerWithAccount();
  test.fake.changeSeller(accountRef, WORKS);
  await syncPayouts(test.deps, sellerId);
  test.fake.disturbNext('readSellerAccount', 'answer_lost');
  await expect(syncPayouts(test.deps, sellerId)).rejects.toThrow(ProviderUnavailableError);
  expect(await payoutsOf(sellerId)).toEqual([true, null]);
});

it('never lets an old answer replace a newer one', async () => {
  const { accountRef, sellerId, ownerId } = await addSellerWithAccount();
  const arrives = Promise.withResolvers<void>();
  test.fake.changeSeller(accountRef, WORKS);
  test.fake.disturbNext('readSellerAccount', arrives.promise);
  const asked = vi.spyOn(test.fake.provider, 'readSellerAccount');
  const slow = syncPayouts(test.deps, sellerId); // is told that all is well
  await expect.poll(() => asked.mock.calls.length).toBe(1);
  test.fake.changeSeller(accountRef, BLOCKED);
  await syncPayouts(test.deps, sellerId);
  arrives.resolve();
  await slow;
  expect([await payoutsOf(sellerId), await test.levelOf(ownerId)]).toEqual([[false, 'support'], 1]);
});

it('says that the provider cannot be asked now when too many ask about one seller at once', async () => {
  const { accountRef, sellerId } = await addSellerWithAccount();
  const { pool } = test.deps;
  let tries = 0;
  const never = untilWritten(pool, sellerId, async () => (tries += 1) < 0);
  await expect(never).rejects.toThrow(ProviderUnavailableError);
  expect(tries).toBe(20);

  test.fake.changeSeller(accountRef, WORKS);
  const crowd = Array.from({ length: 60 }, () => syncPayouts(test.deps, sellerId));
  const failures = (await Promise.allSettled(crowd)).flatMap((one) =>
    one.status === 'rejected' ? [one.reason as unknown] : [],
  );
  for (const failure of failures) expect(failure).toBeInstanceOf(ProviderUnavailableError);
  expect(failures.length).toBeLessThan(crowd.length);
  expect(await payoutsOf(sellerId)).toEqual([true, null]);
});

it('never waits for an admin who waits for it: 60 rounds', async () => {
  const { accountRef, sellerId, ownerId } = await addSellerWithAccount();
  const { pool } = test.deps;
  for (let round = 0; round < 60; round += 1) {
    test.fake.changeSeller(accountRef, round % 2 === 0 ? WORKS : BLOCKED);
    await Promise.all([
      syncPayouts(test.deps, sellerId),
      syncPayouts(test.deps, sellerId),
      // An admin decides about the owner: the user first, and then something of the seller.
      withTransaction(pool, async (tx) => {
        const status = round % 3 === 0 ? 'suspended' : 'active';
        await tx.update(users).set({ status }).where(eq(users.id, ownerId));
        await updateVerificationLevel(tx, ownerId, null);
        await tx.select().from(sellerAccounts).where(eq(sellerAccounts.id, sellerId)).for('update');
      }),
      // Someone publishes: only the seller.
      withTransaction(pool, async (tx) => {
        const isThis = eq(sellerAccounts.id, sellerId);
        await tx.select().from(sellerAccounts).where(isThis).for('no key update');
        await tx.select().from(users).where(eq(users.id, ownerId));
      }),
    ]);
    const level = round % 2 === 0 ? 2 : 1;
    expect([round, await payoutsOf(sellerId), await test.levelOf(ownerId)]).toEqual([
      round,
      [level === 2, level === 2 ? null : 'support'],
      level,
    ]);
  }
});
