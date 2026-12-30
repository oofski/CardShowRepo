import type { Page } from '@playwright/test';

import {
  check,
  cutConnection,
  expect,
  loseAnswer,
  refuse,
  reopen,
  restoreConnection,
  test,
} from './person.ts';

// What the other tests stand on. When one of these fails, look here first.

/** A request as the app sends it, with the sign-in of this phone. Gives the status, or 'no answer'. */
const send = (page: Page, apiUrl: string, method: string, path: string, body?: object) =>
  page.evaluate(
    async ([url, how, text]) => {
      const { accessToken } = JSON.parse(localStorage.getItem('session') ?? '{}') as {
        accessToken?: string;
      };
      const headers = {
        ...(accessToken !== undefined && { authorization: `Bearer ${accessToken}` }),
        ...(text !== undefined && { 'content-type': 'application/json' }),
      };
      const request = { method: how, headers, ...(text !== undefined && { body: text }) };
      return fetch(url ?? '', request as RequestInit).then(
        (answer) => ({ status: answer.status, wait: answer.headers.get('retry-after') }),
        () => 'no answer',
      );
    },
    [apiUrl + path, method, body && JSON.stringify(body)],
  );
const hasWorker = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');

test('check() finds a page that scrolls sideways, and what no finger can hit', async ({ page }) => {
  await page.goto('/account/profile'); // leads to the sign-in
  await expect(page.getByLabel('Email')).toBeVisible();
  await check(page);
  const add = (size: { width: string; height: string }) =>
    page.evaluate((style) => {
      const button = document.createElement('button');
      button.textContent = 'Go on';
      Object.assign(button.style, style);
      document.querySelector('main')?.replaceChildren(button);
    }, size);
  await add({ width: '410px', height: '44px' });
  await expect(check(page)).rejects.toThrow(/"tooWide": [1-9]/);
  await add({ width: '100px', height: '20px' });
  await expect(check(page)).rejects.toThrow(/"small": Array/);
});

test('people, a shop with a table, somebody who works there, and an admin', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const card = await people.addItem(seller, { hasPhoto: true, costCents: 30_000 });
  await people.addItem(seller, { visibility: 'private' });
  expect((await staff.ask('GET /v1/items')).items).toHaveLength(2);

  const buyer = await people.addPerson();
  expect(await buyer.ask('GET /v1/me')).toMatchObject({ verificationLevel: 1, sellers: [] });
  const found = await buyer.ask('GET /v1/listings', { query: { q: card.player } });
  expect(found.listings).toMatchObject([{ id: card.id, price: { cents: 42_000 } }]);
  await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: card.id },
    body: { channel: 'booth', amountCents: 38_000 },
  });
  const { photos } = await buyer.ask('GET /v1/listings/{itemId}', { path: { itemId: card.id } });
  await page.goto('/cards');
  const width = await page.evaluate(async (from) => {
    const picture = new Image();
    picture.src = from;
    await picture.decode();
    return picture.naturalWidth;
  }, photos[0]?.large ?? '');
  expect(width).toBe(1_440);

  const admin = await people.addAdmin();
  expect(await admin.ask('GET /v1/me')).toMatchObject({ isAdmin: true, hasSecondFactor: true });
});

test('a phone with a sign-in: closed and opened, without a connection, and signed out', async ({
  people,
  world,
}) => {
  const person = await people.addPerson();
  const page = await person.open('/cards');
  await hasWorker(page);
  const me = () => send(page, world.apiUrl, 'GET', '/v1/me');
  expect(await me()).toMatchObject({ status: 200 });
  await cutConnection(page);
  expect(await me()).toBe('no answer');
  await restoreConnection(page);
  expect(await me()).toMatchObject({ status: 200 });

  const again = await reopen(page);
  expect(new URL(again.url()).pathname).toBe('/cards');
  await again.evaluate(() => localStorage.removeItem('session'));
  const later = await reopen(again);
  expect(await later.evaluate(() => localStorage.getItem('session'))).toBeNull();
});

test('an answer gets lost after the work is done, and the API is busy', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const buyer = await people.addPerson();
  const page = await buyer.open('/cards');
  await hasWorker(page);
  const follow = () =>
    send(page, world.apiUrl, 'POST', '/v1/follows', { sellerHandle: seller.handle });

  const { done } = await loseAnswer(page, 'POST /v1/follows');
  expect(await follow()).toBe('no answer');
  expect(await done).toMatchObject({ id: expect.any(String) });
  const { follows } = await buyer.ask('GET /v1/follows', { query: { what: 'sellers' } });
  expect(follows).toHaveLength(1);

  await refuse(page, 'POST /v1/follows', { status: 429, retryAfter: 72, times: 2 });
  expect([await follow(), await follow()]).toEqual([
    { status: 429, wait: '72' },
    { status: 429, wait: '72' },
  ]);
  expect(await follow()).toMatchObject({ status: 200 });
});

test('a phone whose battery is empty has kept what was on its disk', async ({
  realPhone,
  people,
}) => {
  const person = await people.addPerson();
  const phone = await realPhone(await person.signIn());
  const page = await phone.switchOn('/cards');
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open('harness', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('store');
        request.onsuccess = () => {
          const work = request.result.transaction('store', 'readwrite', { durability: 'strict' });
          work.objectStore('store').put('kept', 'key');
          work.oncomplete = resolve;
        };
      }),
  );
  await phone.switchOff();
  const kept = await (
    await phone.switchOn('/cards')
  ).evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open('harness');
        request.onsuccess = () => {
          const found = request.result.transaction('store').objectStore('store').get('key');
          found.onsuccess = () => resolve(found.result);
        };
      }),
  );
  expect(kept).toBe('kept');
});

test('a number that gets codes belongs to one test at a time', async ({ phoneNumber, world }) => {
  const post = async (path: string, body: object) =>
    fetch(world.authUrl + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect((await post('/otp', { phone: phoneNumber, create_user: true })).status).toBe(200);
  const code = { type: 'sms', phone: phoneNumber, token: '123456' };
  expect((await post('/verify', code)).status).toBe(200);
});

test.describe('with payments', () => {
  test.use({ payments: 'on' });

  test('a card is saved in the form of Stripe, and a sale is paid', async ({ people, world }) => {
    const seller = await people.addSeller();
    await people.allowPayouts(seller);
    const buyer = await people.addBuyer('declined');
    const item = await people.addItem(seller, { ships: true, hasPhoto: true });

    // As the form of the app does it.
    const page = await buyer.open('/cards');
    const { clientSecret } = await buyer.ask('POST /v1/me/payment-methods');
    await page.evaluate(async (secret) => {
      const script = document.createElement('script');
      script.src = 'https://js.stripe.com/clover/stripe.js';
      const loaded = new Promise((resolve) => script.addEventListener('load', resolve));
      document.head.append(script);
      await loaded;
      interface Form {
        create: (kind: 'payment') => { mount: (place: HTMLElement) => void };
      }
      const { Stripe } = window as unknown as {
        Stripe: (key: string) => {
          elements: (options: { clientSecret: string }) => Form;
          confirmSetup: (options: { elements: Form }) => Promise<unknown>;
        };
      };
      const stripe = Stripe('pk_test_stand_in');
      const form = stripe.elements({ clientSecret: secret });
      form.create('payment').mount(document.body);
      await stripe.confirmSetup({ elements: form });
    }, clientSecret);
    await expect(page.getByLabel('Test card')).toBeVisible();

    const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
    expect(paymentMethods).toHaveLength(2);
    const [newest] = paymentMethods;
    const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId: item.id },
      body: { channel: 'online', amountCents: 40_000, paymentMethodId: newest?.id ?? '' },
    });
    await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: offer.id } });
    const states = async () => {
      const { sales } = await buyer.ask('GET /v1/sales', { query: { as: 'buyer' } });
      return sales.map(({ paymentState }) => paymentState);
    };
    // The worker looks for work every two seconds, and then Stripe has to tell the API.
    await expect.poll(states, { timeout: 25_000 }).toEqual(['paid']);
    expect(Object.values((await world.stripe('money')).buyers)).toContain(40_000);
  });
});
