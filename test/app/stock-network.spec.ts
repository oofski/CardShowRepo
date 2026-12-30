import { randomBytes } from 'node:crypto';

import type { Page } from '@playwright/test';
import sharp from 'sharp';

import {
  keepOn,
  photoOf,
  readEntries,
  readStore,
  saleOf,
  slabOf,
  takePhoto,
} from '../../apps/web/test/stock-waiting.ts';
import { check, cutConnection, expect, reopen, restoreConnection, test } from './person.ts';

// What waits on the phone, in a hall with a weak connection, on a phone that is full, and with a clock that is wrong.

test.describe.configure({ timeout: 120_000 });
/** What waits goes out one after the other, and after a try that failed the next one comes only after some seconds. */
const SOON = { timeout: 30_000 };
const statesOf = async (page: Page) => (await readEntries(page)).map(({ state }) => state);

test('a phone that is full: all that waits goes out, and the page says what is wrong', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const [card, sold] = [await people.addItem(seller), await people.addItem(seller)];
  const page = await seller.open('/waiting');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await cutConnection(page);
  const photo = await takePhoto();
  await keepOn(
    page,
    [
      saleOf(seller, { itemId: sold.id }),
      photoOf(seller, { itemId: card.id }, 'front', photo.length),
      photoOf(seller, { itemId: card.id }, 'back', photo.length),
    ],
    photo,
  );
  const devtools = await page.context().newCDPSession(page);
  const { origin } = new URL(world.appUrl);
  await devtools.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1_000 });
  // The browser remembers for a while that there was room.
  const isRefused = () =>
    page.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('waiting', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Not opened'));
      });
      const isKept = await new Promise<boolean>((resolve) => {
        const work = database.transaction('files', 'readwrite', { durability: 'strict' });
        work.objectStore('files').put({ id: 'try', bytes: new ArrayBuffer(1) });
        work.objectStore('files').delete('try');
        work.oncomplete = () => resolve(true);
        work.onabort = () => resolve(false);
      });
      database.close();
      return !isKept;
    });
  await expect.poll(isRefused, { timeout: 60_000, intervals: [1_000] }).toBe(true);

  await restoreConnection(page);
  const inApi = () =>
    world.query('select price_cents from app.sales where item_id = $1', [sold.id]);
  await expect.poll(inApi, SOON).toHaveLength(1);
  const photos = async () =>
    (await seller.ask('GET /v1/items/{itemId}', { path: { itemId: card.id } })).photos.map(
      ({ kind }) => kind,
    );
  await expect.poll(async () => (await photos()).toSorted(), SOON).toEqual(['back', 'front']);
  await expect(page.getByRole('heading', { name: 'Sent today' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Waiting', level: 2 })).toBeHidden();
  await expect(page.getByText('This phone cannot keep anything new.')).toBeVisible();
  await check(page);
  // The photos are gone from the disk, and with them the room that they took.
  expect(await readStore(page, 'waiting', 'files')).toEqual([]);
  // Before somebody scans twenty slabs that the phone cannot keep.
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await page.getByRole('link', { name: 'Add a card', exact: true }).click();
  await page.getByRole('link', { name: 'Scan a slab' }).click();
  await expect(page.getByText('This phone cannot keep anything new.')).toBeVisible();

  await devtools.send('Storage.overrideQuotaForOrigin', { origin });
  await expect(page.getByText('This phone cannot keep anything new.')).toBeHidden(SOON);
  expect(await statesOf(page)).toEqual(['done', 'done', 'done']);
  expect(await inApi()).toHaveLength(1);
});

/** From now on the phone takes nothing that waits, until `hasRoom` is there. */
const fillUp = (page: Page) =>
  page.evaluate(() => {
    const put = Reflect.get(IDBObjectStore.prototype, 'put') as (...how: unknown[]) => unknown;
    Object.assign(IDBObjectStore.prototype, {
      put(this: IDBObjectStore, ...how: unknown[]) {
        if ('hasRoom' in globalThis || this.name !== 'entries')
          return Reflect.apply(put, this, how);
        throw new DOMException('No room', 'QuotaExceededError');
      },
    });
  });

test('a phone that is full says that a sale stays as it was when somebody corrects it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/waiting');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await cutConnection(page);
  await keepOn(page, [saleOf(seller, { itemId: card.id })]);
  await expect(page.getByText('Sold for $380')).toBeVisible();
  await fillUp(page);
  await page.getByRole('button', { name: /^Change/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Change the sale' });
  await sheet.getByLabel('Sold for').fill('300');
  const yes = sheet.getByRole('button', { name: 'Yes, sold for $300' });
  await yes.click();
  await expect(
    sheet.getByText('This phone could not keep the change, so it stays as it was.'),
  ).toBeVisible();
  await expect(sheet.getByText('This phone cannot keep anything new.')).toBeVisible();
  await check(page);
  await page.evaluate(() => Object.assign(globalThis, { hasRoom: true }));
  await yes.click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText('Sold for $300')).toBeVisible();
});

test('a phone that cannot read what waits says only that, and nothing about room', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/waiting');
  await keepOn(page, [saleOf(seller, { itemId: card.id })]);
  await page.addInitScript(() => {
    const open = Reflect.get(IDBFactory.prototype, 'open') as (...how: unknown[]) => unknown;
    Object.assign(IDBFactory.prototype, {
      open(this: IDBFactory, ...how: unknown[]) {
        if (how[0] !== 'waiting') return Reflect.apply(open, this, how);
        throw new DOMException('Internal error', 'UnknownError'); // some iPhones, until the app is opened again
      },
    });
  });
  await page.reload();
  await expect(page.getByText('This phone cannot read what waits.')).toBeVisible(SOON);
  await page.waitForTimeout(6_000); // it tries again meanwhile
  await expect(page.getByText('This phone cannot keep anything new.')).toHaveCount(0);
});

test('a phone that is full says so where somebody taps, and "Try again" works all the same', async ({
  people,
  world,
}) => {
  const full = 'This phone cannot keep anything new.';
  const seller = await people.addSeller();
  const [card, gone] = [await people.addItem(seller), await people.addItem(seller)];
  await seller.ask('DELETE /v1/items/{itemId}', { path: { itemId: gone.id } });
  const page = await seller.open('/waiting');
  const photo = await takePhoto();
  const stuck = (code: string) => ({
    state: 'stuck' as const,
    problem: { status: code === 'not_uploaded' ? 0 : 400, code, message: '' },
  });
  const slab = slabOf(seller);
  const heldFor = { userId: 'jordan', displayName: 'Jordan', handle: 'jordan', threadId: null };
  await keepOn(
    page,
    [
      { ...photoOf(seller, { itemId: card.id }, 'front', photo.length), ...stuck('not_uploaded') },
      { ...saleOf(seller, { itemId: gone.id }), ...stuck('not_found'), again: slabOf(seller).body },
      { ...slab, ...stuck('invalid_request') },
      { ...saleOf(seller, { itemId: card.id }), state: 'done', heldFor },
    ],
    photo,
  );
  const row = (text: string) => page.getByRole('listitem').filter({ hasText: text });
  const deleted = row('This card was deleted.');
  await expect(deleted).toBeVisible();
  await fillUp(page);

  await deleted.getByRole('button', { name: 'Add it again' }).click();
  await expect(deleted.getByText(full)).toBeVisible();
  await expect(page.getByText(full)).toHaveCount(1);
  await check(page);
  const wrong = row(slab.title);
  await wrong.getByRole('button', { name: 'Change it' }).click();
  const sheet = page.getByRole('dialog', { name: 'Change the card' });
  await sheet.getByLabel('Asking price').fill('50');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet.getByText('This phone could not keep the change')).toBeVisible();
  await expect(sheet.getByText(full)).toBeVisible();
  await check(page);
  await sheet.getByRole('button', { name: 'Close' }).click();
  // Both are as they were.
  await expect(deleted).toBeVisible();
  await expect(wrong.getByRole('button', { name: 'Change it' })).toBeVisible();

  // What needs no answer from the API works all the same, and so does the same request once more.
  const held = row('Jordan had it on hold.');
  await held.getByRole('button', { name: 'All right' }).click();
  await expect(held).toBeHidden();
  await row('This photo did not get through.').getByRole('button', { name: 'Try again' }).click();
  const path = { itemId: card.id };
  const photos = async () => (await seller.ask('GET /v1/items/{itemId}', { path })).photos;
  await expect.poll(photos, SOON).toHaveLength(1);
  await expect(page.getByText('This photo did not get through.')).toBeHidden();

  await page.evaluate(() => Object.assign(globalThis, { hasRoom: true }));
  await expect(page.getByText(full)).toBeHidden(SOON);
  await deleted.getByRole('button', { name: 'Add it again' }).click();
  const sales = () =>
    world.query('select id from app.sales where seller_id = $1', [seller.sellerId]);
  await expect.poll(sales, SOON).toHaveLength(1);
});

test('the network hangs while a new phone loads the inventory: what has arrived is there without it', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  await world.query(
    `insert into app.items (seller_id, card_id, grader, cert_number, grade, price_cents, ships, visibility, created_at)
     select seller_id, card_id, grader, (20000000 + number)::text, '9', 1000, false, 'private',
       now() - number * interval '1 second'
     from app.items, generate_series(1, 249) as number where id = $1`,
    [id],
  );
  const page = await seller.open('/account');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  const kept = async () => (await readStore(page, 'copy', 'items')).length;
  await expect.poll(kept, SOON).toBe(250);
  // Nothing is on this phone yet.
  await page.evaluate(() => {
    const copy = Object.keys(localStorage).find((key) => key.endsWith(':copy'));
    localStorage.removeItem(copy ?? '');
  });
  let pages = 0;
  await page.context().route(
    ({ href, pathname, searchParams }) =>
      href.startsWith(world.apiUrl) &&
      pathname === '/v1/items' &&
      searchParams.get('isSold') === 'false',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      pages += 1;
      if (pages <= 2) return route.fallback();
      return undefined; // nobody hears of it any more
    },
  );
  await page.goto('/inventory');
  const words = 'The newest 200 of your cards are on this phone.';
  await expect(page.getByText(words)).toBeVisible();
  await cutConnection(page);
  const next = await reopen(page);
  await expect(next.getByText(words)).toBeVisible();
  await expect(next.getByRole('listitem').first()).toBeVisible();
  // The large number does not say that these are all.
  await expect(next.getByText(/^Unsold cards/)).toHaveText('Unsold cards 200+');
});

test('a photo on a weak connection gets as long as it needs', async ({ people }) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  // A photo of about 1 MB that no program can make smaller on its way.
  const pixels = { width: 640, height: 900, channels: 3 as const };
  const noise = randomBytes(pixels.width * pixels.height * 3);
  const photo = await sharp(noise, { raw: pixels }).jpeg({ quality: 90 }).toBuffer();
  const page = await seller.open('/waiting');
  await page.clock.install();
  await page.addInitScript(() => {
    const send = Reflect.get(XMLHttpRequest.prototype, 'send') as (...how: unknown[]) => unknown;
    Object.assign(XMLHttpRequest.prototype, {
      send(this: XMLHttpRequest, ...how: unknown[]) {
        this.upload.addEventListener('progress', ({ loaded }) => {
          Object.assign(globalThis, { loaded });
        });
        return Reflect.apply(send, this, how);
      },
    });
  });
  await page.reload();
  let puts = 0;
  page.on('request', (request) => {
    if (request.method() === 'PUT') puts += 1;
  });
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Network.enable');
  await devtools.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 20,
    downloadThroughput: -1,
    uploadThroughput: photo.length / 12,
  });
  await keepOn(page, [photoOf(seller, { itemId: id }, 'front', photo.length)], [...photo]);
  // Each time that some of it has gone out, a minute and a half pass on the clock of the phone.
  const loaded = () => page.evaluate(() => Number(Reflect.get(globalThis, 'loaded') ?? 0));
  let [before, minutes] = [0, 0];
  while (minutes < 6) {
    await expect.poll(loaded, SOON).toBeGreaterThan(before);
    before = await loaded();
    if (before >= photo.length) break;
    await page.clock.fastForward(90_000);
    minutes += 1.5;
  }
  expect(minutes).toBeGreaterThan(3);
  await expect.poll(() => statesOf(page), SOON).toEqual(['done']);
  expect(puts).toBe(1);
});

test('the clock of the phone is wrong: a sale without a connection still has its show and its time', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/cards');
  const context = page.context();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.close();
  await context.clock.install({ time: Date.now() - 26 * 3_600_000 });
  const first = await context.newPage();
  await first.goto('/inventory');
  await expect(first.getByRole('listitem').filter({ hasText: card.player })).toBeVisible();
  await expect
    .poll(() =>
      first.evaluate(() => Object.keys(localStorage).some((key) => key.endsWith(':copy'))),
    )
    .toBe(true);
  await cutConnection(first);

  const next = await reopen(first);
  await next.getByRole('button', { name: /^Sold/ }).click();
  const sheet = next.getByRole('dialog', { name: 'Sold', exact: true });
  await expect(sheet.getByLabel('Where')).toHaveValue(seller.showId);
  const from = Date.now();
  await sheet.getByRole('button', { name: /^Yes, sold/ }).click();
  await expect(sheet).toBeHidden();
  const until = Date.now();
  await restoreConnection(next);
  const sales = () =>
    world.query(
      'select sold_at as "soldAt", show_id as "showId" from app.sales where item_id = $1',
      [card.id],
    );
  await expect.poll(sales, SOON).toHaveLength(1);
  const [sale] = await sales();
  expect(sale?.['showId']).toBe(seller.showId);
  const soldAt = Number(sale?.['soldAt']);
  expect(soldAt).toBeGreaterThan(from - 5_000); // the API says its time in whole seconds
  expect(soldAt).toBeLessThan(until + 5_000);
});

test('"It is the same sale", and the battery is empty in that moment: the card does not come back for sale', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/waiting');
  await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId: card.id },
    body: { clientId: crypto.randomUUID(), priceCents: 40_000, showId: null },
  });
  await keepOn(page, [saleOf(seller, { itemId: card.id })]);
  const question = (on: Page) => on.getByText('Already sold by');
  await expect(question(page)).toBeVisible(SOON);
  // The phone is off as soon as the app wants to write into its list of cards.
  await page.evaluate(() => {
    const begin = Reflect.get(IDBDatabase.prototype, 'transaction') as (
      ...how: unknown[]
    ) => unknown;
    const nothing = () => {};
    const store = { put: nothing, delete: nothing, clear: nothing };
    Object.assign(IDBDatabase.prototype, {
      transaction(this: IDBDatabase, ...how: unknown[]) {
        if (this.name !== 'copy' || how[1] !== 'readwrite') return Reflect.apply(begin, this, how);
        Object.assign(globalThis, { isOff: true });
        return { objectStore: () => store, abort: nothing };
      },
    });
  });
  await page.getByRole('button', { name: 'It is the same sale' }).click();
  await page.waitForFunction(() => 'isOff' in globalThis);
  await expect(question(await reopen(page))).toBeVisible();
});
