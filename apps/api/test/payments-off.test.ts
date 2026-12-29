import { businessConfig } from '@app/config';
import { items, moneyMoves, subscriptions, webhookEvents } from '@app/db';
import { PLANS } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';

import { renderOpenApi } from '../src/openapi.ts';
import { ROUTES } from './permission-routes.ts';
import {
  contentsOf,
  createScene,
  type Expected,
  itsOwners,
  outcomeOf,
  prepare,
  removeAll,
  type Role,
  ROLES,
  type Route,
  type Scene,
  verified,
} from './permission-table.ts';
import { giveCard } from './purchase-scene.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
});
afterAll(() => api.close());
afterEach(() => {
  api.payments.isOn = true;
  api.payments.canAsk = true;
  api.payments.isDown = false;
});

const OFF = '409 payments_off';
const change = (expected: Expected, by: (one: number | string) => number | string) =>
  Object.fromEntries(Object.entries(expected).map(([role, one]) => [role, by(one)])) as Expected; // the same roles

const BEGIN_SOMETHING = [
  'POST /v1/me/payment-methods',
  'POST /v1/bids',
  'POST /v1/bids/{bidId}/accept',
  'POST /v1/subscriptions',
];

/** An open online offer of the bystander for a card that ships, or the counteroffer of the seller to it. */
const onlineOffer =
  (madeBy: 'buyer' | 'seller') =>
  async ({ api: { addItem, addOffer }, sellerId, owner, bystander }: Scene) => {
    const itemId = await addItem(sellerId, { visibility: 'live', ships: true });
    const terms = { buyerId: bystander.id, channel: 'online', shippingPaidBy: 'seller' } as const;
    const first = { ...terms, paymentMethodRef: 'pm_test' };
    if (madeBy === 'buyer') return { offerId: await addOffer(itemId, first) };
    const parentOfferId = await addOffer(itemId, { ...first, status: 'countered' });
    const answer = { ...terms, madeBy, sellerUserId: owner.id, parentOfferId };
    return { offerId: await addOffer(itemId, answer) };
  };
const NOT_THEIR_TURN = '409 not_your_turn';
const sidesOf = (seller: string, buyer: string): Expected => ({
  ...change(verified(0), (one) => one || '404 not_found'),
  owner: seller,
  staff: seller,
  ownerAndStaff: seller, // they are staff there
  buyer,
});
const TERMS = { amountCents: 900 };

/** What each kind of person hears. Whoever may not do it at all does not learn anything about payments. */
const REFUSED: [what: string, operation: string, route: Route][] = [
  ...[...BEGIN_SOMETHING, 'POST /v1/seller/onboarding'].map((operation) => {
    const route = ROUTES[operation];
    if (route === undefined) throw new Error('No such route');
    const mayNot = /^40[13] /;
    const expected = change(route.expected, (one) => (mayNot.test(String(one)) ? one : OFF));
    return [operation, operation, { ...route, expected }] as [string, string, Route];
  }),
  [
    'an online offer',
    'POST /v1/items/{itemId}/offers',
    {
      params: async ({ itemId }) => ({ itemId }), // a private one, and nobody hears that there is one
      body: { ...TERMS, channel: 'online', paymentMethodId: 'pm_none' },
      expected: change(verified(0), (one) => one || OFF),
    },
  ],
  [
    'to accept an online offer',
    'POST /v1/offers/{offerId}/accept',
    { params: onlineOffer('buyer'), expected: sidesOf(OFF, NOT_THEIR_TURN) },
  ],
  [
    'to accept an online counteroffer',
    'POST /v1/offers/{offerId}/accept',
    { params: onlineOffer('seller'), expected: sidesOf(NOT_THEIR_TURN, OFF) },
  ],
  [
    'to answer an online offer',
    'POST /v1/offers/{offerId}/counter',
    { params: onlineOffer('buyer'), body: TERMS, expected: sidesOf(OFF, NOT_THEIR_TURN) },
  ],
  [
    'to answer an online counteroffer',
    'POST /v1/offers/{offerId}/counter',
    { params: onlineOffer('seller'), body: TERMS, expected: sidesOf(NOT_THEIR_TURN, OFF) },
  ],
  [
    'to publish an item that ships',
    'PATCH /v1/items/{itemId}',
    {
      params: async ({ itemId }) => ({ itemId }),
      body: { version: 1, visibility: 'live', ships: true },
      expected: change(itsOwners(0), (one) => one || OFF),
    },
  ],
];

describe('while payments are off', () => {
  it.each(REFUSED)('nobody can begin: %s', async (_, operation, route) => {
    await removeAll(api);
    for (const role of Object.keys(ROLES) as Role[]) {
      const scene = await createScene(api);
      const caller = await ROLES[role](scene);
      const { method, url, body } = await prepare(scene, operation, route, caller);
      const before = await contentsOf(api);
      api.payments.isOn = false;
      api.payments.isDown = true; // so whoever asks Stripe before that gets a 503
      const answer = outcomeOf(await api.call(caller, method, url, body));
      api.payments.isOn = true;
      api.payments.isDown = false;
      expect([role, answer]).toEqual([role, route.expected[role]]);
      expect([role, await contentsOf(api)]).toEqual([role, before]);
      const later = ROUTES[operation]?.expected[role];
      if (!BEGIN_SOMETHING.includes(operation) || typeof later !== 'number') continue;
      expect(outcomeOf(await api.call(caller, method, url, body))).toBe(later);
    }
  });

  it('knows every route that is marked for it', async () => {
    const { paths } = JSON.parse(await renderOpenApi(api.app)) as {
      paths: Record<string, Record<string, { description?: string }>>;
    };
    const marked = Object.entries(paths).flatMap(([path, methods]) =>
      Object.entries(methods)
        .filter(([, { description }]) => description?.includes('409 payments_off: paying online'))
        .map(([method]) => `${method.toUpperCase()} ${path}`),
    );
    expect(marked.toSorted()).toEqual(BEGIN_SOMETHING.toSorted());
  });

  it('says so before it looks at what was sent', async () => {
    const person = await api.addPerson();
    api.payments.isOn = false;
    const answer = await api.call(person, 'POST', '/v1/bids', { nonsense: true });
    expect(outcomeOf(answer)).toBe(OFF);
  });

  it('either side can still end an online offer', async () => {
    const scene = await createScene(api);
    const { owner, bystander } = scene;
    const [first, second] = [await onlineOffer('buyer')(scene), await onlineOffer('buyer')(scene)];
    api.payments.isOn = false;
    api.payments.canAsk = false;
    const decline = await api.call(owner, 'POST', `/v1/offers/${first.offerId}/decline`);
    const withdraw = await api.call(bystander, 'POST', `/v1/offers/${second.offerId}/withdraw`);
    expect([decline.json(), withdraw.json()]).toMatchObject([
      { status: 'declined' },
      { status: 'withdrawn' },
    ]);
  });
});

const CARD = {
  sport: 'golf',
  brand: 'Upper Deck',
  year: '2001',
  setName: 'Golf',
  cardNumber: '1',
  player: 'Tiger Woods',
};
interface ItemBody {
  id: string;
  ships: boolean;
  visibility: string;
  version: number;
  priceCents: number | null;
}

describe('the items of a seller', () => {
  async function addSeller(level: 1 | 2 = 1) {
    const owner = await api.addPerson({}, { verificationLevel: level });
    return { owner, sellerId: await api.addSeller(owner) };
  }
  const ask = async (who: Person, method: 'GET' | 'POST' | 'PATCH', path: string, body?: object) =>
    api.call(who, method, `/v1${path}`, body && { ...body });

  it('are for the table when nobody says that they ship', async () => {
    const { owner } = await addSeller();
    const add = async (body: object) =>
      (await ask(owner, 'POST', '/items', { card: CARD, ...body })).json<ItemBody>().ships;
    api.payments.isOn = false;
    expect([await add({}), await add({ ships: true })]).toEqual([false, true]);
    const { id } = (await ask(owner, 'POST', '/items', { card: CARD })).json<ItemBody>();
    const live = await ask(owner, 'PATCH', `/items/${id}`, { version: 1, visibility: 'live' });
    expect(live.json()).toMatchObject({ visibility: 'live', ships: false });
    api.payments.isOn = true;
    expect([await add({}), await add({ ships: false })]).toEqual([true, false]);
  });

  it('are so in a list too, also where a cell is empty', async () => {
    const { owner, sellerId } = await addSeller();
    const rows = (year: number) =>
      ['', 'yes', 'no'].map((ships, index) => `Golf,Topps,${year},Golf,${index},A B,${ships}`);
    const add = async (year: number, header = 'Sport,Brand,Year,Set,Card #,Player,Ships') => {
      const file = [header, ...rows(year)].join('\n');
      const answer = await api.call(owner, 'POST', '/v1/items/import', file);
      expect(answer.json()).toMatchObject({ imported: 3 });
      const isTheirs = eq(items.sellerId, sellerId);
      const added = await api.db.select().from(items).where(isTheirs).orderBy(items.createdAt);
      await api.db.delete(items).where(isTheirs);
      return added.toReversed().map(({ ships }) => ships); // the first row is the newest
    };
    const WITHOUT = 'Sport,Brand,Year,Set,Card #,Player,Another';
    api.payments.isOn = false;
    expect([await add(2001), await add(2002, WITHOUT)]).toEqual([
      [false, true, false],
      [false, false, false],
    ]);
    api.payments.isOn = true;
    expect([await add(2003), await add(2004, WITHOUT)]).toEqual([
      [true, true, false],
      [true, true, true],
    ]);
  });

  it('cannot be published to be sold online, whatever else they lack', async () => {
    const { owner, sellerId } = await addSeller(2);
    const itemIds = [
      await api.addItem(sellerId, { ships: true }),
      await api.addItem(sellerId, { ships: true }),
      await api.addItem(sellerId),
    ];
    const [ready = '', bare = '', table = ''] = itemIds;
    await api.addPhoto(ready);
    const publish = async (visibility: string) =>
      (await ask(owner, 'POST', '/items/bulk', { itemIds, visibility })).json<unknown>();
    api.payments.isOn = false;
    expect(await publish('live')).toEqual({
      done: [table],
      refused: [ready, bare].map((itemId) => ({ itemId, reason: 'payments_off' })),
    });
    // Everyone can see them. Only "live" says that somebody can buy them.
    expect(await publish('next_show')).toEqual({ done: itemIds, refused: [] });
    api.payments.isOn = true;
    expect(await publish('live')).toEqual({
      done: [ready, table],
      refused: [{ itemId: bare, reason: 'photo_required' }],
    });
  });

  it('that were live before can still change, but not be published anew', async () => {
    const { owner, sellerId } = await addSeller(2);
    const id = await api.addItem(sellerId, { ships: true, visibility: 'live', priceCents: 500 });
    await api.addPhoto(id);
    let version = 1;
    const patch = async (body: object) => {
      const answer = await ask(owner, 'PATCH', `/items/${id}`, { version, ...body });
      if (answer.statusCode === 200) ({ version } = answer.json<ItemBody>());
      return answer.statusCode === 200 ? answer.json<ItemBody>() : outcomeOf(answer);
    };
    api.payments.isOn = false;
    expect(await patch({ priceCents: 400 })).toMatchObject({ priceCents: 400, ships: true });
    expect(await patch({ serial: '1/5', visibility: 'live' })).toMatchObject({ ships: true });
    expect(await patch({ visibility: 'teaser' })).toMatchObject({ visibility: 'teaser' });
    expect(await patch({ visibility: 'live' })).toBe(OFF);
    expect(await patch({ visibility: 'live', ships: false })).toMatchObject({ ships: false });
    expect(await patch({ ships: true })).toBe(OFF);
  });
});

describe('without a key', () => {
  /** Everything that began before the key was taken away. */
  async function addBusiness() {
    const [buyer, owner] = [
      await api.addPerson(),
      await api.addPerson({}, { verificationLevel: 2 }),
    ];
    const { provider } = api.payments;
    const { accountRef } = await provider.createSellerAccount({
      sellerId: owner.id,
      email: 'owner@example.com',
      handle: owner.handle,
    });
    const { customerRef } = await provider.createBillingCustomer({
      sellerId: owner.id,
      email: 'owner@example.com',
    });
    const sellerId = await api.addSeller(owner, {
      providerAccountId: accountRef,
      billingCustomerId: customerRef,
      payoutsEnabled: true,
    });
    return { buyer, owner, sellerId, customerRef, cardRef: await giveCard(api, buyer) };
  }

  it('whoever needs an answer of Stripe hears that payments are off', async () => {
    const { buyer, owner, sellerId, customerRef, cardRef } = await addBusiness();
    await api.db.insert(subscriptions).values({
      sellerId,
      plan: 'seller',
      priceCents: 3_000,
      state: 'active',
      checkoutExpiresAt: new Date(),
      providerSubscriptionId: `sub_of_${customerRef}`,
      periodEndsAt: new Date(Date.now() + DAY),
    });
    const itemId = await api.addItem(sellerId);
    const sale = { buyerId: buyer.id, state: 'reserved', paymentState: 'failed' } as const;
    const { saleId } = await api.addOnlineSale(itemId, sale);
    const isOfSale = eq(moneyMoves.saleId, saleId);
    await api.db.update(moneyMoves).set({ providerRef: 'pi_test' }).where(isOfSale);
    api.payments.isOn = false;
    api.payments.canAsk = false;
    const before = await contentsOf(api);
    for (const [who, method, path] of [
      [buyer, 'GET', '/me/payment-methods'],
      [buyer, 'DELETE', `/me/payment-methods/${cardRef}`],
      [buyer, 'POST', `/sales/${saleId}/pay`],
      [owner, 'POST', '/seller/onboarding'],
      [owner, 'POST', '/seller/refresh'],
      [owner, 'POST', '/subscriptions/portal'],
      [owner, 'POST', '/subscriptions/cancel'],
    ] as const) {
      const answer = await api.call(who, method, `/v1${path}`);
      expect([path, outcomeOf(answer)]).toEqual([path, OFF]);
    }
    expect(await contentsOf(api)).toEqual(before);
  });

  it('whoever has nothing at Stripe does not notice', async () => {
    const [person, owner] = [await api.addPerson(), await api.addPerson()];
    await api.addSeller(owner);
    api.payments.isOn = false;
    api.payments.canAsk = false;
    const outcomes = [
      await api.call(person, 'GET', '/v1/me/payment-methods'),
      await api.call(person, 'DELETE', '/v1/me/payment-methods/pm_1'),
      await api.call(owner, 'POST', '/v1/seller/refresh'),
      await api.call(owner, 'GET', '/v1/seller/onboarding'),
      await api.call(owner, 'GET', '/v1/subscriptions'),
      await api.call(owner, 'POST', '/v1/subscriptions/portal'),
      await api.call(owner, 'POST', '/v1/subscriptions/cancel'),
    ].map(outcomeOf);
    expect(outcomes).toEqual([
      200,
      '404 not_found',
      200,
      200,
      200,
      '409 no_subscription',
      '409 no_subscription',
    ]);
  });

  it.each(['buyer', 'owner'] as const)(
    'the %s can end an online sale that nobody has paid, and the item is free',
    async (side) => {
      const business = await addBusiness();
      const itemId = await api.addItem(business.sellerId, { visibility: 'live' });
      const sale = { buyerId: business.buyer.id, state: 'reserved' } as const;
      const { saleId } = await api.addOnlineSale(itemId, sale);
      api.payments.isOn = false;
      api.payments.canAsk = false;
      const answer = await api.call(business[side], 'POST', `/v1/sales/${saleId}/cancel`);
      expect(answer.json()).toMatchObject({ state: 'cancelled' });
      const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
      expect(item?.saleState).toBe('available');
    },
  );

  it('a stranger can send webhooks all day long, and nothing comes of it', async () => {
    api.payments.isOn = false;
    api.payments.canAsk = false;
    for (let count = 0; count < 20; count += 1) {
      const answer = await api.call(undefined, 'POST', '/v1/webhooks/stripe', {
        id: `evt_${count}`,
      });
      expect(outcomeOf(answer)).toBe(OFF);
    }
    expect(await api.db.$count(webhookEvents)).toBe(0);
  });
});

describe('GET /v1/settings', () => {
  it('says the same to everyone, and follows the switch', async () => {
    const read = async (who?: Person) => (await api.call(who, 'GET', '/v1/settings')).body;
    const admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
    const [on, forAdmin] = [await read(), await read(admin)];
    api.payments.isOn = false;
    const off = await read(admin);
    api.payments.canAsk = false;
    expect([forAdmin, await read()]).toEqual([on, off]);
    const { minimumAge, plans } = businessConfig;
    const same = {
      minimumAge,
      plans: PLANS.map((plan) => ({ plan, ...plans[plan] })),
      times: {
        boothOfferMinutes: 30,
        boothHoldMinutes: 30,
        onlineOfferMinutes: 48 * 60,
        bidMinutes: 48 * 60,
        collectionOfferMinutes: 48 * 60,
        collectionHoldMinutes: 7 * 24 * 60,
        inspectionMinutes: 48 * 60,
        notReceivedAfterMinutes: 7 * 24 * 60,
        disputeAnswerMinutes: 72 * 60,
        ratingMinutes: 14 * 24 * 60,
      },
      processing: { rateBps: 290, fixedCents: 30 },
      waitlistDays: 365,
      pushKey: null, // there is no key here
      graderChecks: ['PSA'], // and an invented grader, unlike online
    };
    expect([JSON.parse(on), JSON.parse(off)]).toEqual([
      { onlinePayments: true, ...same },
      { onlinePayments: false, ...same },
    ]);
  });
});

it('and nobody was called for any of this', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
