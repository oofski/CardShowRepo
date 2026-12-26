import { addresses, moneyMoves, sales, users } from '@app/db';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { giveCard } from './purchase-scene.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

type Response = Awaited<ReturnType<TestApi['call']>>;
const codeOf = (response: Response) => {
  const { error } = response.json<{ error: { code: string; details?: { path: string }[] } }>();
  return [response.statusCode, error.code, ...(error.details ?? []).map(({ path }) => path)];
};
const customerOf = async (person: Person) =>
  (await api.db.select().from(users).where(eq(users.id, person.id)))[0]?.providerCustomerId;

const CARDS = '/v1/me/payment-methods';
const list = async (person: Person) => {
  const response = await api.call(person, 'GET', CARDS);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<{ paymentMethods: { id: string }[] }>().paymentMethods;
};
const remove = (person: Person, id: string) => api.call(person, 'DELETE', `${CARDS}/${id}`);

describe('saved cards', () => {
  it('are kept by the payment provider, for one customer however many requests begin', async () => {
    const person = await api.addPerson();
    expect(await list(person)).toEqual([]);
    const { promise, resolve } = Promise.withResolvers<void>();
    api.payments.disturbNext('createCustomer', promise);
    const requests = [1, 2, 3].map(() => api.call(person, 'POST', CARDS));
    resolve();
    for (const response of await Promise.all(requests)) {
      expect([response.statusCode, response.headers['cache-control']]).toEqual([201, 'no-store']);
      const { clientSecret, ...more } = response.json<{ clientSecret: string }>();
      expect([typeof clientSecret, more]).toEqual(['string', {}]);
    }
    const customerRef = await customerOf(person);
    const cardRef = api.payments.addCard(customerRef ?? '');
    expect(await list(person)).toEqual([
      { id: cardRef, brand: 'visa', last4: '4242', expMonth: 12, expYear: 2099 },
    ]);
    // Even when the provider has forgotten the first request, nobody loses their cards.
    api.payments.forgetKeys();
    await api.call(person, 'POST', CARDS);
    expect(await customerOf(person)).toBe(customerRef);
  });

  it('keep the customer that was saved first', async () => {
    const person = await api.addPerson();
    const { promise, resolve } = Promise.withResolvers<void>();
    const countCustomers = () => Object.keys(api.payments.money().buyers).length;
    const before = countCustomers();
    api.payments.disturbNext('createCustomer', promise);
    const slow = api.call(person, 'POST', CARDS);
    await expect.poll(countCustomers).toBe(before + 1);
    api.payments.forgetKeys();
    await api.call(person, 'POST', CARDS);
    const first = await customerOf(person);
    resolve();
    expect((await slow).statusCode).toBe(201);
    expect(await customerOf(person)).toBe(first);
  });

  it('can be removed by their owner, and are unknown to everyone else', async () => {
    const [person, stranger] = [await api.addPerson(), await api.addPerson()];
    const cardRef = await giveCard(api, person);
    await giveCard(api, stranger);
    const unknown = codeOf(await remove(stranger, 'pm_none'));
    expect(unknown).toEqual([404, 'not_found']);
    expect(codeOf(await remove(stranger, cardRef))).toEqual(unknown);
    expect(codeOf(await remove(await api.addPerson(), cardRef))).toEqual(unknown);
    expect((await remove(person, cardRef)).statusCode).toBe(204);
    expect(await list(person)).toEqual([]);
    expect(codeOf(await remove(person, cardRef))).toEqual(unknown);
    expect(codeOf(await remove(person, encodeURIComponent('a\0b')))[0]).toBe(400);
  });

  it('stay while an open offer or an unpaid purchase uses them', async () => {
    const buyer = await api.addPerson();
    const [offered, charged, free] = [
      await giveCard(api, buyer),
      await giveCard(api, buyer),
      await giveCard(api, buyer),
    ];
    const sellerId = await api.addSeller(await api.addPerson());
    const online = {
      buyerId: buyer.id,
      channel: 'online',
      shippingPaidBy: 'seller',
      paymentMethodRef: offered,
    } as const;
    const past = new Date(Date.now() - 1_000);
    const over = { ...online, paymentMethodRef: free, expiresAt: past }; // nothing has written it down yet
    await api.addOffer(await api.addItem(sellerId), over);
    await api.addOffer(await api.addItem(sellerId), online);
    expect((await remove(buyer, free)).statusCode).toBe(204);
    const sale = { buyerId: buyer.id, state: 'reserved' } as const;
    const { saleId } = await api.addOnlineSale(await api.addItem(sellerId), sale);
    const isCharge = eq(moneyMoves.saleId, saleId);
    await api.db.update(moneyMoves).set({ paymentMethodRef: charged }).where(isCharge);

    for (const cardRef of [offered, charged]) {
      expect(codeOf(await remove(buyer, cardRef))).toEqual([409, 'in_use']);
    }
    // Someone else who asks for the card learns nothing from it.
    expect(codeOf(await remove(await api.addPerson(), offered))).toEqual([404, 'not_found']);
    const paid = { state: 'sold', paymentState: 'paid', soldAt: new Date() } as const;
    await api.db.update(sales).set(paid).where(eq(sales.id, saleId));
    expect((await remove(buyer, charged)).statusCode).toBe(204);
  });

  it('answer 503 while the payment provider is away, and nothing has changed', async () => {
    const person = await api.addPerson();
    const cardRef = await giveCard(api, person);
    api.payments.isDown = true;
    for (const request of [
      () => api.call(person, 'GET', CARDS),
      () => api.call(person, 'POST', CARDS),
      () => remove(person, cardRef),
    ]) {
      const response = await request();
      expect([response.statusCode, response.headers['retry-after']]).toEqual([503, '5']);
    }
    api.payments.isDown = false;
    api.reportError.mockClear();
    expect(await list(person)).toHaveLength(1);
  });
});

const HOME = {
  name: 'Find Me Name',
  line1: '4711 Secret Street',
  line2: 'Apt 9',
  city: 'Hiddenville',
  region: 'TX',
  postalCode: '75201-1234',
};
/** api.call() has no PUT, because nothing else needs one. */
const put = async (person: Person, body: Record<string, unknown>) =>
  api.app.inject({
    method: 'PUT',
    url: '/v1/me/address',
    headers: { authorization: `Bearer ${await api.auth.tokenFor(person)}` },
    payload: body,
  });
const read = (person: Person) => api.call(person, 'GET', '/v1/me/address');
const isOf = (person: Person) => eq(addresses.userId, person.id);

describe('the address', () => {
  it('is a new row each time, and only one is the present one', async () => {
    const person = await api.addPerson({ phone: null, phoneConfirmed: false });
    expect(codeOf(await read(person))).toEqual([404, 'not_found']);
    const saved = await put(person, { ...HOME, region: ' tx ', name: ' Find Me Name ' });
    expect([saved.statusCode, saved.headers['cache-control'], saved.json()]).toEqual([
      200,
      'no-store',
      HOME,
    ]);
    const { line2: _line2, ...short } = HOME;
    for (const body of [short, { ...short, line2: ' ' }]) {
      expect((await put(person, body)).json()).toEqual({ ...HOME, line2: null });
    }
    expect((await read(person)).json()).toEqual({ ...HOME, line2: null });
    expect(await api.db.$count(addresses, isOf(person))).toBe(3);
    expect(await api.db.$count(addresses, and(isOf(person), isNull(addresses.replacedAt)))).toBe(1);
  });

  it('is saved by all of many requests at once, and Postgres refuses none', async () => {
    const person = await api.addPerson();
    const answers = await Promise.all(
      Array.from({ length: 10 }, (_, index) => put(person, { ...HOME, line1: `${index} Main St` })),
    );
    expect(new Set(answers.map(({ statusCode }) => statusCode))).toEqual(new Set([200]));
    expect(await api.db.$count(addresses, isOf(person))).toBe(10);
    expect(await api.db.$count(addresses, and(isOf(person), isNull(addresses.replacedAt)))).toBe(1);
  });

  it.each([
    ['/name', { name: '' }],
    ['/name', { name: 'a\0b' }],
    ['/line1', { line1: 'x'.repeat(101) }],
    ['/line2', { line2: 'a\nb' }],
    ['/city', { city: undefined }],
    ['/region', { region: 'Texas' }],
    ['/postalCode', { postalCode: '7520' }],
    ['/', { country: 'CA' }],
  ])('is refused with a mistake in %s, without what was typed', async (path, mistake) => {
    const person = await api.addPerson();
    const response = await put(person, { ...HOME, ...mistake });
    expect(codeOf(response)).toEqual([400, 'invalid_request', path]);
    for (const value of [...Object.values(HOME), 'Texas']) {
      expect(response.body).not.toContain(value);
    }
    expect(await api.db.$count(addresses, isOf(person))).toBe(0);
  });
});

it('never answered any of this with an error of our own, and wrote no address into the history', async () => {
  expect(api.reportError).not.toHaveBeenCalled();
  const found = await api.database.query(
    `select action from app.audit_log where after::text like any (array['%Secret Street%', '%pm_%'])`,
  );
  expect(found).toEqual([]);
});
