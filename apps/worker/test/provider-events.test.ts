import { randomUUID } from 'node:crypto';

import { moneyMoves, sellerAccounts, subscriptions, users, webhookEvents } from '@app/db';
import { sendTestJob } from '@app/db/testing';
import { copyChargeback, stepSale } from '@app/payments';
import { createLogger } from '@app/observability';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { handleEvent } from '../src/provider-events.ts';
import { startWorker } from '../src/worker.ts';
import { startTestMoney, type TestMoney } from './test-money.ts';

// What they do has its own tests. Here it only matters that they are asked about the right sale.
vi.mock(import('@app/payments'), async (original) => ({
  ...(await original()),
  stepSale: vi.fn<typeof stepSale>(),
  copyChargeback: vi.fn<typeof copyChargeback>(),
}));

let money: TestMoney;
beforeAll(async () => {
  money = await startTestMoney(inject('databaseServerUrl'));
});
afterAll(() => money.close());
beforeEach(() => {
  vi.mocked(stepSale).mockReset();
  vi.mocked(copyChargeback).mockReset();
});

const steppedSales = () => vi.mocked(stepSale).mock.calls.map(([, saleId]) => saleId);
async function tell(about: Parameters<TestMoney['addEvent']>[0]['about'], ref: string) {
  const eventId = await money.addEvent({ about, ref });
  await handleEvent(money.deps, eventId);
  return eventId;
}
const isDone = async (eventId: string) => {
  const [event] = await money.db.select().from(webhookEvents).where(eq(webhookEvents.id, eventId));
  return event?.processedAt instanceof Date;
};
const planOf = async (sellerId: string) => {
  const isThis = eq(sellerAccounts.id, sellerId);
  const [seller] = await money.db.select().from(sellerAccounts).where(isThis);
  return seller?.plan;
};

/** A seller who has begun to buy a plan. */
async function addBuyer() {
  const { provider } = money.fake;
  const [id, seller] = [randomUUID(), randomUUID()];
  const words = { sellerId: seller, email: 'owner@example.com' };
  const { customerRef } = await provider.createBillingCustomer(words);
  const sellerId = await money.addSeller({ billingCustomerId: customerRef });
  const expiresAt = new Date(Date.now() + 60 * 60_000);
  const [plan, priceCents] = ['seller', 3_000] as const;
  const page = { subscriptionId: id, customerRef, plan, priceCents, expiresAt };
  const { checkoutRef } = await provider.openCheckout(page);
  await money.db.insert(subscriptions).values({
    id,
    sellerId,
    plan,
    priceCents,
    checkoutExpiresAt: expiresAt,
    providerCheckoutId: checkoutRef,
  });
  return { sellerId, checkoutRef };
}

describe('an event about money', () => {
  it.each(['charge', 'refund', 'transfer'] as const)('finds the sale by its %s', async (kind) => {
    const { saleId, paymentRef } = await money.addSale();
    const ref = kind === 'charge' ? paymentRef : `${kind}_${saleId}`;
    if (kind !== 'charge') {
      const values = { saleId, kind, amountCents: 100, providerRef: ref } as const;
      await money.db.insert(moneyMoves).values(values);
    }
    const eventId = await tell(kind === 'charge' ? 'payment' : kind, ref);
    expect([steppedSales(), await isDone(eventId)]).toEqual([[saleId], true]);
  });

  it('finds the sale of a refund that someone made by hand', async () => {
    const { saleId, paymentRef } = await money.addSale();
    const eventId = await tell('refund', money.fake.refundByHand(paymentRef));
    expect([steppedSales(), await isDone(eventId)]).toEqual([[saleId], true]);
  });

  it('finds it also when that refund is old and has failed now', async () => {
    const { saleId, paymentRef } = await money.addSale('refunded', 'refunded');
    vi.setSystemTime(Date.now() - 45 * 24 * 60 * 60_000);
    const refundRef = money.fake.refundByHand(paymentRef);
    vi.useRealTimers();
    money.fake.finishRefund(refundRef, 'failed');
    const eventId = await tell('refund', refundRef);
    expect([steppedSales(), await isDone(eventId)]).toEqual([[saleId], true]);
  });

  it('leaves a refund of something else alone', async () => {
    const { customerRef } = await money.fake.provider.createCustomer({ userId: randomUUID() });
    money.fake.addSubscription({ customerRef, plan: 'seller', priceCents: 3_000 });
    const refundRef = money.fake.refundByHand(money.fake.payments().at(-1)?.ref ?? '');
    const eventId = await tell('refund', refundRef);
    expect([steppedSales(), await isDone(eventId)]).toEqual([[], true]);
  });

  it('hands a chargeback over as it is', async () => {
    const eventId = await tell('chargeback', 'du_1');
    expect(vi.mocked(copyChargeback).mock.calls.map(([, ref]) => ref)).toEqual(['du_1']);
    expect(await isDone(eventId)).toBe(true);
  });
});

describe('an event about a seller', () => {
  it('copies the payouts, and the level with them', async () => {
    const words = { sellerId: randomUUID(), email: 'owner@example.com', handle: 'owner' };
    const { accountRef } = await money.fake.provider.createSellerAccount(words);
    const sellerId = await money.addSeller({ providerAccountId: accountRef });
    money.fake.changeSeller(accountRef, { enabled: true, need: null });
    await tell('seller_account', accountRef);
    const [found] = await money.db
      .select({ enabled: sellerAccounts.payoutsEnabled, level: users.verificationLevel })
      .from(sellerAccounts)
      .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
      .where(eq(sellerAccounts.id, sellerId));
    expect(found).toEqual({ enabled: true, level: 2 });
  });

  it('starts a plan by its page, and follows it by its own id', async () => {
    const { sellerId, checkoutRef } = await addBuyer();
    const subscriptionRef = await money.fake.payCheckout(checkoutRef);
    if (subscriptionRef === undefined) throw new Error('Not paid');
    // The first one can be about a subscription that we have never heard of. The second one names the page.
    expect(await isDone(await tell('subscription', subscriptionRef))).toBe(true);
    expect(await planOf(sellerId)).toBe('free');
    await tell('subscription', checkoutRef);
    expect(await planOf(sellerId)).toBe('seller');
    await money.fake.provider.cancelSubscription({ subscriptionRef, when: 'now' });
    await tell('subscription', subscriptionRef);
    expect(await planOf(sellerId)).toBe('free');
  });
});

describe('an event', () => {
  it.each(['payment', 'refund', 'transfer', 'seller_account', 'subscription'] as const)(
    'about a %s that is not ours is done, and changes nothing',
    async (about) => {
      const count = async () =>
        money.database.query(`select (select count(*) from app.audit_log) as entries,
          (select max(updated_at) from app.sales) as sales`);
      const before = await count();
      expect(await isDone(await tell(about, 'of_someone_else'))).toBe(true);
      expect([steppedSales(), await count()]).toEqual([[], before]);
    },
  );

  it('that was done already is left alone', async () => {
    const { paymentRef } = await money.addSale();
    const eventId = await tell('payment', paymentRef);
    await handleEvent(money.deps, eventId);
    await handleEvent(money.deps, randomUUID()); // one that is gone
    expect(steppedSales()).toHaveLength(1);
  });

  it('stays open when it fails, and is done the next time', async () => {
    const { paymentRef } = await money.addSale();
    const eventId = await money.addEvent({ about: 'payment', ref: paymentRef });
    vi.mocked(stepSale).mockRejectedValueOnce(new Error('away'));
    await expect(handleEvent(money.deps, eventId)).rejects.toThrow('away');
    expect(await isDone(eventId)).toBe(false);
    await handleEvent(money.deps, eventId);
    expect(await isDone(eventId)).toBe(true);
  });
});

it('events that come swapped, twice and all at once end with what is true, 20 rounds', async () => {
  const { sellerId, checkoutRef } = await addBuyer();
  const ref = await money.fake.payCheckout(checkoutRef);
  if (ref === undefined) throw new Error('Not paid');
  await tell('subscription', checkoutRef);
  for (let round = 0; round < 20; round += 1) {
    const plan = round % 2 === 0 ? 'team' : 'seller';
    const events = Array.from({ length: 6 }, () => money.addEvent({ about: 'subscription', ref }));
    money.fake.changeSubscription(ref, { plan });
    const eventIds = (await Promise.all(events)).toReversed();
    await Promise.all([...eventIds, ...eventIds].map((id) => handleEvent(money.deps, id)));
    expect([round, await planOf(sellerId)]).toEqual([round, plan]);
  }
  const history = await money.database.query(
    `select 1 from app.audit_log where action = 'seller.plan_changed' and entity_id = $1`,
    [sellerId],
  );
  expect(history).toHaveLength(21); // one for each change, and none for a repeated event
});

it('runs as a job, and so do the copies of a seller and the level', async () => {
  const { database, db, deps, addSeller } = money;
  const { sellerId, checkoutRef } = await addBuyer();
  await money.fake.payCheckout(checkoutRef);
  const eventId = await money.addEvent({ about: 'subscription', ref: checkoutRef });
  const words = { sellerId: randomUUID(), email: 'owner@example.com', handle: 'owner' };
  const { accountRef } = await money.fake.provider.createSellerAccount(words);
  const other = await addSeller({ providerAccountId: accountRef });
  const third = await addSeller({ payoutsEnabled: true });

  const worker = await startWorker({
    database: database.config,
    logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: false }),
    reportError: deps.reportError,
    graders: [],
    notifiers: [],
    payments: deps.payments,
    storage: deps.storage,
  });
  const ownerOf = async (id: string) => {
    const [seller] = await db.select().from(sellerAccounts).where(eq(sellerAccounts.id, id));
    return seller?.ownerUserId ?? '';
  };
  await sendTestJob(database, 'provider.event', { eventId });
  await sendTestJob(database, 'sellers.sync', { sellerId: other, what: 'payouts' });
  await sendTestJob(database, 'users.level', { userId: await ownerOf(third) });
  const state = async () => {
    const [seller] = await db.select().from(sellerAccounts).where(eq(sellerAccounts.id, other));
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, await ownerOf(third)));
    return [await planOf(sellerId), seller?.payoutsNeed, user?.verificationLevel];
  };
  await expect.poll(state, { timeout: 10_000 }).toEqual(['seller', 'details', 2]);
  await worker.stop(1_000);
  expect(deps.reportError).not.toHaveBeenCalled();
}, 20_000);
