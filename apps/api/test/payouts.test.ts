import { items, sellerAccounts, users } from '@app/db';
import type { SellerAccountState } from '@app/providers';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => api.close());

type Response = Awaited<ReturnType<TestApi['call']>>;
const errorOf = (response: Response) => [
  response.statusCode,
  response.json<{ error: { code: string } }>().error.code,
];
const WORKS = { enabled: true, need: null } as const;

const start = (owner: Person) => api.call(owner, 'POST', '/v1/seller/onboarding');
const refresh = (owner: Person) => api.call(owner, 'POST', '/v1/seller/refresh');
const urlOf = (response: Response) => response.json<{ url: string }>().url;
const sellerOf = async (sellerId: string) => {
  const isThis = eq(sellerAccounts.id, sellerId);
  const [seller] = await api.db.select().from(sellerAccounts).where(isThis);
  if (seller === undefined) throw new Error('No seller');
  return seller;
};

/** A seller with an account at the provider, in the state that it has there. */
async function addSeller(state?: SellerAccountState) {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  expect((await start(owner)).statusCode).toBe(200);
  const accountRef = (await sellerOf(sellerId)).providerAccountId ?? '';
  if (state !== undefined) {
    api.payments.changeSeller(accountRef, state);
    await refresh(owner);
  }
  return { owner, sellerId, accountRef };
}

/** What a person of our support does by hand (docs/RUNBOOK.md). */
const takeAccountAway = (sellerId: string) =>
  api.db
    .update(sellerAccounts)
    .set({ providerAccountId: null })
    .where(eq(sellerAccounts.id, sellerId));

describe('the check of a seller', () => {
  it('has one account at the provider, however often it starts, and a new link each time', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner);
    const links = vi.spyOn(api.payments.provider, 'createSellerLink');
    const responses = await Promise.all(Array.from({ length: 5 }, () => start(owner)));
    for (const response of responses) {
      expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
    }
    expect(new Set(responses.map(urlOf)).size).toBe(5);
    const { providerAccountId, payoutsEnabled } = await sellerOf(sellerId);
    expect(payoutsEnabled).toBe(false);
    expect(links.mock.calls.map(([link]) => link)).toEqual(
      Array.from({ length: 5 }, () => ({ accountRef: providerAccountId, page: 'onboarding' })),
    );
    expect(Object.keys(api.payments.money().sellers)).toEqual([providerAccountId]);
  });

  it('keeps the first account when two are made at once with different email addresses', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner);
    const arrives = Promise.withResolvers<void>();
    api.payments.disturbNext('createSellerAccount', arrives.promise);
    const created = vi.spyOn(api.payments.provider, 'createSellerAccount');
    const links = vi.spyOn(api.payments.provider, 'createSellerLink');
    const slow = start(owner);
    await expect.poll(() => created.mock.calls.length).toBe(1);
    await api.db.update(users).set({ email: 'new@example.com' }).where(eq(users.id, owner.id));
    const fast = await start(owner);
    const { providerAccountId } = await sellerOf(sellerId);
    arrives.resolve();
    expect([(await slow).statusCode, fast.statusCode]).toEqual([200, 200]);
    expect((await sellerOf(sellerId)).providerAccountId).toBe(providerAccountId);
    expect(new Set(links.mock.calls.map(([link]) => link.accountRef))).toEqual(
      new Set([providerAccountId]),
    );
  });

  it('finds the same account again after a lost answer', async () => {
    const owner = await api.addPerson();
    const sellerId = await api.addSeller(owner);
    const before = Object.keys(api.payments.money().sellers).length;
    api.payments.disturbNext('createSellerAccount', 'answer_lost');
    expect(errorOf(await start(owner))).toEqual([503, 'unavailable']);
    expect((await sellerOf(sellerId)).providerAccountId).toBeNull();
    expect((await start(owner)).statusCode).toBe(200);
    expect(Object.keys(api.payments.money().sellers)).toHaveLength(before + 1);
  });

  it.each([
    [{ enabled: false, need: 'details' }, 'onboarding'],
    [{ enabled: false, need: 'review' }, 'onboarding'],
    [{ enabled: true, need: 'details' }, 'onboarding'], // asked for something while it still works
    [WORKS, 'dashboard'],
  ] as const)('with %o it opens the page "%s"', async (state, page) => {
    const { owner } = await addSeller(state);
    const links = vi.spyOn(api.payments.provider, 'createSellerLink');
    expect((await start(owner)).statusCode).toBe(200);
    expect(links.mock.calls[0]?.[0].page).toBe(page);
    const shown = await api.call(owner, 'GET', '/v1/seller/onboarding');
    expect([shown.json(), shown.headers['cache-control']]).toEqual([state, 'no-store']);
  });

  it('gives no link when only our support can help', async () => {
    const { owner } = await addSeller({ enabled: false, need: 'support' });
    expect(errorOf(await start(owner))).toEqual([409, 'payouts_blocked']);
  });

  it('gives no link when the provider has closed the account and we did not know', async () => {
    const { owner, sellerId, accountRef } = await addSeller(WORKS);
    api.payments.closeSeller(accountRef);
    expect(errorOf(await start(owner))).toEqual([409, 'payouts_blocked']);
    expect(await sellerOf(sellerId)).toMatchObject({
      payoutsEnabled: false,
      payoutsNeed: 'support',
    });
    expect(api.reportError).not.toHaveBeenCalled();
  });

  it('starts anew when our support has taken a closed account away, each time', async () => {
    const { owner, sellerId, accountRef } = await addSeller(WORKS);
    const accounts = [accountRef];
    for (const _ of [1, 2]) {
      api.payments.closeSeller(accounts.at(-1) ?? '');
      await refresh(owner);
      expect(errorOf(await start(owner))).toEqual([409, 'payouts_blocked']);
      await takeAccountAway(sellerId);
      const waiting = { enabled: false, need: null };
      expect((await api.call(owner, 'GET', '/v1/seller/onboarding')).json()).toEqual(waiting);
      const links = vi.spyOn(api.payments.provider, 'createSellerLink').mockClear();
      expect((await start(owner)).statusCode).toBe(200);
      const next = (await sellerOf(sellerId)).providerAccountId ?? '';
      expect((await start(owner)).statusCode).toBe(200); // before anyone has read the new one
      const link = { accountRef: next, page: 'onboarding' };
      expect(links.mock.calls).toEqual([[link], [link]]);
      api.payments.changeSeller(next, WORKS);
      expect((await refresh(owner)).json()).toMatchObject({ payouts: WORKS });
      accounts.push(next);
    }
    expect(new Set(accounts).size).toBe(3);
  });

  it('does not copy the end of the old account to the new one', async () => {
    const { owner, sellerId, accountRef } = await addSeller();
    api.payments.closeSeller(accountRef);
    const arrives = Promise.withResolvers<void>();
    api.payments.disturbNext('readSellerAccount', arrives.promise);
    const asked = vi.spyOn(api.payments.provider, 'readSellerAccount');
    const slow = refresh(owner); // is told that it is closed
    await expect.poll(() => asked.mock.calls.length).toBe(1);
    await takeAccountAway(sellerId);
    expect((await start(owner)).statusCode).toBe(200);
    arrives.resolve();
    expect((await slow).json()).toMatchObject({ payouts: { enabled: false, need: 'details' } });
    expect((await start(owner)).statusCode).toBe(200);
  });

  it('is not started for someone who has not', async () => {
    const owner = await api.addPerson();
    await api.addSeller(owner);
    const response = await refresh(owner);
    expect(response.json()).toMatchObject({
      subscription: { plan: 'free', from: 'free', subscription: null },
      payouts: { enabled: false, need: null },
    });
  });
});

describe('payouts', () => {
  const levelOf = async (person: Person) =>
    (await api.call(person, 'GET', '/v1/me')).json<{ verificationLevel: number }>()
      .verificationLevel;
  const shipsOf = async (itemId: string) => {
    const response = await api.call(undefined, 'GET', `/v1/listings/${itemId}`);
    return [response.statusCode, response.json<{ ships: boolean }>().ships];
  };

  it('that begin, stop and come back change what is sold online, and no item', async () => {
    const { owner, sellerId, accountRef } = await addSeller();
    const itemId = await api.addItem(sellerId, {
      visibility: 'live',
      ships: true,
      priceCents: 5_000,
    });
    await api.addPhoto(itemId);
    const read = () => api.db.select().from(items).where(eq(items.id, itemId));
    const before = await read();
    const seen: unknown[] = [];
    const states = [WORKS, { enabled: false, need: 'details' }, WORKS] as const;
    for (const state of states) {
      api.payments.changeSeller(accountRef, state);
      await refresh(owner);
      seen.push([await levelOf(owner), await shipsOf(itemId)]);
    }
    expect(seen).toEqual([
      [2, [200, true]],
      [1, [200, false]],
      [2, [200, true]],
    ]);
    expect(await read()).toEqual(before);
  });

  it('that stopped leave a live item for the booth, and only its price can change', async () => {
    const { owner, sellerId } = await addSeller();
    const itemId = await api.addItem(sellerId, {
      visibility: 'live',
      ships: true,
      priceCents: 5_000,
    });
    await api.addPhoto(itemId);
    const change = async (body: Record<string, unknown>) => {
      const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
      return api.call(owner, 'PATCH', `/v1/items/${itemId}`, { version: item?.version, ...body });
    };
    expect((await change({ priceCents: 4_000 })).statusCode).toBe(200);
    // An app that sends the whole form changes neither of the two.
    const form = { priceCents: 3_500, ships: true, visibility: 'live' };
    expect((await change(form)).statusCode).toBe(200);
    expect((await change({ ships: false })).statusCode).toBe(200);
    expect(errorOf(await change({ ships: true }))).toEqual([409, 'payouts_required']);
    expect((await change({ ships: true, visibility: 'teaser' })).statusCode).toBe(200);
    expect(errorOf(await change({ visibility: 'live' }))).toEqual([409, 'payouts_required']);
  });
});
