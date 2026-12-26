import { sellerAccounts, subscriptions, users, withTransaction } from '@app/db';
import { ProviderUnavailableError } from '@app/providers';
import { eq } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from 'vitest';

import { endCheckout, syncPlan, updatePlan } from '../src/index.ts';
import { DAY, startTestSellers, type TestSellers } from './test-sellers.ts';

let test: TestSellers;
beforeAll(async () => {
  test = await startTestSellers(inject('databaseServerUrl'));
});
afterAll(() => test.close());
beforeEach(() => {
  test.deps.reportError.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const sync = (sellerId: string) => syncPlan(test.deps, sellerId);
const planOf = async (sellerId: string) => (await test.sellerOf(sellerId)).plan;
const stateOf = async (sellerId: string) => (await test.subscriptionsOf(sellerId)).at(-1)?.state;
/** What was reported, without the reference at the end. */
const reported = () =>
  test.deps.reportError.mock.calls.map(([error]) => {
    const { name, code } = error as Error & { code: string };
    return [name, code.split('.')[0]];
  });

/** A seller who has paid for a plan. */
async function addPayer(plan: 'seller' | 'team' = 'seller') {
  const buyer = await test.addBuyer(plan);
  const ref = await test.fake.payCheckout(buyer.checkoutRef);
  if (ref === undefined) throw new Error('Not paid');
  await sync(buyer.sellerId);
  return { ...buyer, ref };
}
/** As if the renewal had failed so many days ago. */
const failedAgo = (subscriptionId: string, days: number) =>
  test.db
    .update(subscriptions)
    .set({ pastDueSince: new Date(Date.now() - days * DAY) })
    .where(eq(subscriptions.id, subscriptionId));

describe('a plan', () => {
  it('begins when it is paid, and not before', async () => {
    const { sellerId, checkoutRef, subscriptionId } = await test.addBuyer('team');
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['free', 'checkout']);

    const ref = await test.fake.payCheckout(checkoutRef);
    if (ref === undefined) throw new Error('Not paid');
    test.fake.changeSubscription(ref, { status: 'incomplete' }); // the bank has not answered yet
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['free', 'checkout']);

    test.fake.changeSubscription(ref, { status: 'active' });
    await sync(sellerId);
    expect(await planOf(sellerId)).toBe('team');
    const [row] = await test.subscriptionsOf(sellerId);
    expect(row).toMatchObject({ state: 'active', providerSubscriptionId: ref, endsAt: null });
    expect(row?.periodEndsAt?.getTime()).toBeGreaterThan(Date.now() + 27 * DAY);

    expect(await test.auditOf(sellerId)).toMatchObject([
      {
        action: 'seller.plan_changed',
        actorId: null,
        before: { plan: 'free' },
        after: { plan: 'team' },
      },
    ]);
    expect(await test.auditOf(subscriptionId)).toMatchObject([
      {
        action: 'subscription.changed',
        before: { state: 'checkout' },
        after: { state: 'active', plan: 'team', endsAt: null },
      },
    ]);
  });

  it('changes nothing and writes no history when the same comes again', async () => {
    const { sellerId, subscriptionId } = await addPayer();
    const before = await test.subscriptionsOf(sellerId);
    await Promise.all(Array.from({ length: 10 }, () => sync(sellerId)));
    expect(await test.subscriptionsOf(sellerId)).toEqual(before);
    expect(await test.auditOf(subscriptionId)).toHaveLength(1);
    expect(await test.auditOf(sellerId)).toHaveLength(1);
  });

  it('goes on for another month without a word in the history', async () => {
    const { sellerId, subscriptionId, ref } = await addPayer();
    const [before] = await test.subscriptionsOf(sellerId);
    test.fake.endPeriod(ref);
    await sync(sellerId);
    const [after] = await test.subscriptionsOf(sellerId);
    expect(after?.periodEndsAt?.getTime()).toBeGreaterThan(before?.periodEndsAt?.getTime() ?? 0);
    expect(await test.auditOf(subscriptionId)).toHaveLength(1);
  });

  it('changes in the portal, with the price', async () => {
    const { sellerId, ref } = await addPayer('team');
    test.fake.changeSubscription(ref, { plan: 'seller' });
    await sync(sellerId);
    expect(await planOf(sellerId)).toBe('seller');
    expect(await test.subscriptionsOf(sellerId)).toMatchObject([
      { state: 'active', plan: 'seller', priceCents: 3_000 },
    ]);
  });

  it('keeps an old price', async () => {
    const { sellerId, subscriptionId } = await addPayer();
    const ofThis = eq(subscriptions.id, subscriptionId);
    await test.db.update(subscriptions).set({ priceCents: 2_500 }).where(ofThis);
    await sync(sellerId);
    expect(await test.subscriptionsOf(sellerId)).toMatchObject([{ priceCents: 2_500 }]);
  });

  it('stays until the end of the month when the owner cancels it', async () => {
    const { sellerId, ownerId, subscriptionId, ref } = await addPayer();
    await syncPlan(test.deps, sellerId, ownerId);
    const [row] = await test.subscriptionsOf(sellerId);
    expect([await planOf(sellerId), row?.state, row?.endsAt]).toEqual([
      'seller',
      'active',
      row?.periodEndsAt,
    ]);
    const history = await test.auditOf(subscriptionId);
    expect(history.at(-1)).toMatchObject({
      actorId: ownerId,
      before: { endsAt: null },
      after: { state: 'active', endsAt: row?.endsAt?.toISOString() },
    });
    await syncPlan(test.deps, sellerId, ownerId); // again
    expect(await test.auditOf(subscriptionId)).toHaveLength(history.length);

    test.fake.endPeriod(ref);
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['free', 'ended']);
  });

  it('goes on when the owner changes their mind in the portal', async () => {
    const { sellerId, ownerId, ref } = await addPayer();
    await syncPlan(test.deps, sellerId, ownerId);
    test.fake.changeSubscription(ref, { endsAt: null });
    await sync(sellerId);
    expect(await test.subscriptionsOf(sellerId)).toMatchObject([{ state: 'active', endsAt: null }]);
  });

  it('can be bought again after it is over', async () => {
    const { sellerId, customerRef, ref } = await addPayer();
    await test.fake.provider.cancelSubscription({ subscriptionRef: ref, when: 'now' });
    await sync(sellerId);
    const checkoutExpiresAt = new Date(Date.now() + DAY / 24);
    const values = { sellerId, plan: 'team', priceCents: 10_000, checkoutExpiresAt } as const;
    const [row] = await test.db.insert(subscriptions).values(values).returning();
    const page = { subscriptionId: row?.id ?? '', customerRef, plan: 'team' as const };
    const terms = { priceCents: 10_000, expiresAt: checkoutExpiresAt };
    const { checkoutRef } = await test.fake.provider.openCheckout({ ...page, ...terms });
    await test.fake.payCheckout(checkoutRef);
    await sync(sellerId);
    expect(await planOf(sellerId)).toBe('team');
    const states = (await test.subscriptionsOf(sellerId)).map(({ state }) => state);
    expect(states).toEqual(['ended', 'active']);
  });
});

describe('a renewal that fails', () => {
  it('keeps the plan for 14 days, and then ends it', async () => {
    const { sellerId, subscriptionId, ref } = await addPayer();
    test.fake.endPeriod(ref, 'declined');
    await sync(sellerId);
    const [row] = await test.subscriptionsOf(sellerId);
    expect([await planOf(sellerId), row?.state]).toEqual(['seller', 'past_due']);
    await sync(sellerId);
    expect((await test.subscriptionsOf(sellerId))[0]?.pastDueSince).toEqual(row?.pastDueSince);

    await failedAgo(subscriptionId, 13.99);
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['seller', 'past_due']);

    await failedAgo(subscriptionId, 14);
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['free', 'ended']);
    expect(reported()).toEqual([]);
  });

  it('is forgotten when it is paid on day 13, and the next one counts from its own day', async () => {
    const { sellerId, subscriptionId, ref } = await addPayer();
    test.fake.endPeriod(ref, 'declined');
    await sync(sellerId);
    await failedAgo(subscriptionId, 13);
    test.fake.retryRenewal(ref);
    await sync(sellerId);
    expect(await test.subscriptionsOf(sellerId)).toMatchObject([
      { state: 'active', pastDueSince: null },
    ]);
    test.fake.endPeriod(ref, 'declined');
    await sync(sellerId);
    const [row] = await test.subscriptionsOf(sellerId);
    expect(row?.pastDueSince?.getTime()).toBeGreaterThan(Date.now() - DAY);
  });

  it('that was paid at the last moment is not cancelled', async () => {
    const { sellerId, subscriptionId, ref } = await addPayer();
    test.fake.endPeriod(ref, 'declined');
    await sync(sellerId);
    await failedAgo(subscriptionId, 20);
    test.fake.retryRenewal(ref); // and its webhook was lost
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['seller', 'active']);
  });

  it.each(['arrives', 'is lost'])(
    'that is paid while we cancel ends, and a person hears of it: the answer %s',
    async (answer) => {
      const { sellerId, customerRef, subscriptionId, ref } = await addPayer();
      test.fake.endPeriod(ref, 'declined');
      await sync(sellerId);
      await failedAgo(subscriptionId, 14);
      const { provider } = test.fake;
      const read = provider.readSubscriptions;
      vi.spyOn(provider, 'readSubscriptions').mockImplementationOnce(async (customer) => {
        const found = await read(customer);
        test.fake.retryRenewal(ref);
        return found;
      });
      if (answer === 'is lost') test.fake.disturbNext('cancelSubscription', 'answer_lost');
      const [first] = await Promise.allSettled([sync(sellerId)]);
      expect(first.status).toBe(answer === 'is lost' ? 'rejected' : 'fulfilled');
      await sync(sellerId);
      expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['free', 'ended']);
      expect(test.fake.money().buyers[customerRef]).toBe(6_000);
      expect(reported()).toEqual([['PlanProblem', 'paid_and_ended']]);
    },
  );

  it('ends at once when the owner cancels', async () => {
    const { sellerId, ownerId, ref } = await addPayer();
    test.fake.endPeriod(ref, 'declined');
    await sync(sellerId);
    await syncPlan(test.deps, sellerId, ownerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['free', 'ended']);
  });
});

describe('a plan that nobody wants any more', () => {
  const suspend = async (ownerId: string) => {
    await test.db.update(users).set({ status: 'suspended' }).where(eq(users.id, ownerId));
  };
  const grant = async (sellerId: string) => {
    const isThis = eq(sellerAccounts.id, sellerId);
    await test.db.update(sellerAccounts).set({ grantedPlan: 'corporate' }).where(isThis);
  };

  it.each(['is suspended', 'has one from an admin', 'cancels'])(
    'cannot be bought on a page from before by someone who %s',
    async (what) => {
      const { sellerId, ownerId, customerRef, subscriptionId, checkoutRef } = await test.addBuyer();
      if (what === 'is suspended') await suspend(ownerId);
      if (what === 'has one from an admin') await grant(sellerId);
      const cancelledBy = what === 'cancels' ? ownerId : null;
      await syncPlan(test.deps, sellerId, cancelledBy);
      expect(await test.fake.payCheckout(checkoutRef)).toBeUndefined();
      expect([await stateOf(sellerId), test.fake.money().buyers[customerRef]]).toEqual([
        'ended',
        0,
      ]);
      expect(await test.auditOf(subscriptionId)).toMatchObject([
        { actorId: cancelledBy, after: { state: 'ended' } },
      ]);
    },
  );

  it('ends with the month when its page was paid a moment before we could close it', async () => {
    const { sellerId, checkoutRef } = await test.addBuyer();
    await grant(sellerId);
    await test.fake.payCheckout(checkoutRef);
    await sync(sellerId);
    const [row] = await test.subscriptionsOf(sellerId);
    expect([row?.state, row?.endsAt]).toEqual(['active', row?.periodEndsAt]);
  });

  it('has its page closed too when that was made while we looked', async () => {
    const { sellerId, subscriptionId, checkoutRef } = await test.addBuyer();
    const savePage = (providerCheckoutId: string | null) =>
      test.db
        .update(subscriptions)
        .set({ providerCheckoutId })
        .where(eq(subscriptions.id, subscriptionId));
    await savePage(null); // the provider has made it, and its answer is on the way
    await grant(sellerId);
    const arrives = Promise.withResolvers<void>();
    test.fake.disturbNext('readSubscriptions', arrives.promise);
    const asked = vi.spyOn(test.fake.provider, 'readSubscriptions');
    const slow = sync(sellerId);
    await expect.poll(() => asked.mock.calls.length).toBe(1);
    await savePage(checkoutRef);
    arrives.resolve();
    await slow;
    expect(await test.fake.payCheckout(checkoutRef)).toBeUndefined();
    expect(await stateOf(sellerId)).toBe('ended');
  });

  it('of someone who is suspended ends with the paid month', async () => {
    const { sellerId, ownerId } = await addPayer();
    await suspend(ownerId);
    await sync(sellerId);
    const [row] = await test.subscriptionsOf(sellerId);
    expect([await planOf(sellerId), row?.endsAt]).toEqual(['seller', row?.periodEndsAt]);
  });

  it('next to one from an admin ends with the paid month, and the larger one counts', async () => {
    const { sellerId, ref } = await addPayer();
    await grant(sellerId);
    await sync(sellerId);
    const [row] = await test.subscriptionsOf(sellerId);
    expect([await planOf(sellerId), row?.endsAt]).toEqual(['corporate', row?.periodEndsAt]);
    test.fake.endPeriod(ref);
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['corporate', 'ended']);
  });
});

describe('a page to buy a plan', () => {
  const makeOld = (subscriptionId: string, values = {}) =>
    test.db
      .update(subscriptions)
      .set({ checkoutExpiresAt: new Date(Date.now() - 1_000), ...values })
      .where(eq(subscriptions.id, subscriptionId));

  it('that nobody has paid in time is over', async () => {
    const [closed, neverMade] = [await test.addBuyer(), await test.addBuyer()];
    await makeOld(closed.subscriptionId);
    await makeOld(neverMade.subscriptionId, { providerCheckoutId: null });
    for (const { sellerId } of [closed, neverMade]) {
      await sync(sellerId);
      expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['free', 'ended']);
    }
    expect(await test.fake.payCheckout(closed.checkoutRef)).toBeUndefined();
  });

  it('that somebody has opened since is not over', async () => {
    const { sellerId, subscriptionId, checkoutRef } = await test.addBuyer();
    const end = (closedPage: string | null) =>
      withTransaction(test.deps.pool, (tx) => endCheckout(tx, subscriptionId, closedPage, null));
    await end(null); // there was no page when somebody looked
    await end('cs_before');
    expect(await stateOf(sellerId)).toBe('checkout');
    await end(checkoutRef);
    expect(await stateOf(sellerId)).toBe('ended');
  });

  it('that is paid goes on after its time while the bank has not answered', async () => {
    const { sellerId, subscriptionId, checkoutRef } = await test.addBuyer();
    const ref = (await test.fake.payCheckout(checkoutRef)) ?? '';
    test.fake.changeSubscription(ref, { status: 'incomplete' });
    await makeOld(subscriptionId);
    await sync(sellerId);
    expect(await stateOf(sellerId)).toBe('checkout');
    test.fake.changeSubscription(ref, { status: 'active' });
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['seller', 'active']);
    expect(reported()).toEqual([]);
  });

  it('that was paid at the last moment counts', async () => {
    const { sellerId, subscriptionId, checkoutRef } = await test.addBuyer();
    await makeOld(subscriptionId);
    // While we ask for the subscriptions, the buyer pays.
    await test.fake.payCheckout(checkoutRef);
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['seller', 'active']);
  });
});

describe('what we do not know', () => {
  it.each([
    ['a subscription that someone made by hand', 'no_row'],
    ['one of a purchase that was over', 'came_back'],
  ])('%s changes nothing and is reported', async (_name, problem) => {
    const { sellerId, customerRef, subscriptionId, checkoutRef } = await test.addBuyer();
    await test.db
      .update(subscriptions)
      .set({ state: 'ended' })
      .where(eq(subscriptions.id, subscriptionId));
    if (problem === 'no_row') {
      test.fake.addSubscription({ customerRef, plan: 'team', priceCents: 10_000 });
    } else await test.fake.payCheckout(checkoutRef);
    await sync(sellerId);
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['free', 'ended']);
    expect(reported()).toEqual([['PlanProblem', problem]]);
  });

  it('a price that we do not know keeps the plan, is reported, and can still end', async () => {
    const { sellerId, ref } = await addPayer('team');
    test.fake.changeSubscription(ref, { plan: null });
    await sync(sellerId);
    expect(await planOf(sellerId)).toBe('team');
    expect(reported()).toEqual([['PlanProblem', 'unknown_price']]);
    await test.fake.provider.cancelSubscription({ subscriptionRef: ref, when: 'now' });
    await sync(sellerId);
    expect(await planOf(sellerId)).toBe('free');
  });
});

describe('answers that get lost or come late', () => {
  it('change nothing when nobody answers', async () => {
    const { sellerId, ownerId } = await addPayer();
    test.fake.disturbNext('readSubscriptions', 'not_sent');
    await expect(sync(sellerId)).rejects.toThrow(ProviderUnavailableError);
    // It was cancelled there, and we did not hear of it. The next look finds out.
    test.fake.disturbNext('cancelSubscription', 'answer_lost');
    await expect(syncPlan(test.deps, sellerId, ownerId)).rejects.toThrow(ProviderUnavailableError);
    expect((await test.subscriptionsOf(sellerId))[0]?.endsAt).toBeNull();
    await sync(sellerId);
    expect((await test.subscriptionsOf(sellerId))[0]?.endsAt).not.toBeNull();
  });

  it('never let an old one replace a newer one', async () => {
    const { sellerId, ref } = await addPayer();
    const arrives = Promise.withResolvers<void>();
    test.fake.disturbNext('readSubscriptions', arrives.promise);
    const asked = vi.spyOn(test.fake.provider, 'readSubscriptions');
    const slow = sync(sellerId); // is told that it is active
    await expect.poll(() => asked.mock.calls.length).toBe(1);
    await test.fake.provider.cancelSubscription({ subscriptionRef: ref, when: 'now' });
    await sync(sellerId);
    arrives.resolve();
    await slow;
    expect([await planOf(sellerId), await stateOf(sellerId)]).toEqual(['free', 'ended']);
    expect(test.deps.reportError).not.toHaveBeenCalled();
  });

  it('end with the newest state when ten look at once, 30 rounds', async () => {
    const { sellerId, ref } = await addPayer();
    test.fake.chance = { notSent: 0, answerLost: 0, slowMs: 5 };
    try {
      for (let round = 0; round < 30; round += 1) {
        const plan = round % 2 === 0 ? 'team' : 'seller';
        const looks = Array.from({ length: 5 }, () => sync(sellerId));
        test.fake.changeSubscription(ref, { plan });
        looks.push(...Array.from({ length: 5 }, () => sync(sellerId)));
        await Promise.all(looks);
        expect([round, await planOf(sellerId)]).toEqual([round, plan]);
      }
    } finally {
      test.fake.chance.slowMs = 0;
    }
  });
});

it('the plan is worked out again only when it is another one', async () => {
  const { sellerId } = await test.addSeller({ grantedPlan: 'team', plan: 'free' });
  const update = () => withTransaction(test.deps.pool, (tx) => updatePlan(tx, sellerId, null));
  await update();
  await update();
  expect(await planOf(sellerId)).toBe('team');
  expect(await test.auditOf(sellerId)).toHaveLength(1);
});
