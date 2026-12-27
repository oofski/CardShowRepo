import { gzipSync } from 'node:zlib';

import type { Page, Worker } from '@playwright/test';

import { SCREENS } from '../../apps/web/src/screens.ts';
import { cutConnection, expect, type RealPhone, test } from './person.ts';

/** All of the app is on the phone, and it answers. */
const isKept = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');

test('without a connection each address opens, in a tab that is new too', async ({ page }) => {
  await page.goto('/cards');
  await isKept(page);
  await cutConnection(page);
  const other = await page.context().newPage();
  for (const { path } of SCREENS) {
    // Some send a visitor on to the sign-in.
    await other.goto(path.replaceAll(/\{\w+\}/g, crypto.randomUUID()));
    await expect(other.getByRole('heading', { level: 1 }), path).toBeVisible();
  }
});

test('the first page is small, each screen too, and the reader of codes is not loaded', async ({
  page,
}) => {
  const asked = new Set<string>();
  page.on('request', (request) => asked.add(new URL(request.url()).pathname));
  await page.goto('/cards');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const first = [...asked].filter((path) => path.endsWith('.js'));
  await isKept(page);
  const all = await page.evaluate(async () => {
    const [name = ''] = await caches.keys();
    const requests = await (await caches.open(name)).keys();
    return requests.map(({ url }) => new URL(url).pathname);
  });
  expect(all.filter((path) => path.endsWith('.wasm'))).toEqual([]);

  const sizes = new Map<string, number>();
  for (const path of all.filter((one) => one.endsWith('.js'))) {
    sizes.set(path, gzipSync(await (await page.request.get(path)).body()).length);
  }
  const sum = (paths: Iterable<string>) =>
    Array.from(paths).reduce((bytes, path) => bytes + (sizes.get(path) ?? 0), 0);
  expect(sum(first)).toBeGreaterThan(50_000);
  expect(sum(first)).toBeLessThan(200_000);
  for (const path of sizes.keys())
    if (!first.includes(path)) expect(sum([path]), path).toBeLessThan(40_000);
  expect(sum(sizes.keys())).toBeLessThan(500_000);
});

test.describe('news while the app is closed', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium lets a test send some');

  /** As the server for news of the browser gives it to the phone. */
  async function push(page: Page, data: string): Promise<void> {
    const devtools = await page.context().newCDPSession(page);
    const { promise, resolve } = Promise.withResolvers<string>();
    devtools.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const [found] = registrations;
      if (found !== undefined) resolve(found.registrationId);
    });
    await devtools.send('ServiceWorker.enable');
    await devtools.send('ServiceWorker.deliverPushMessage', {
      origin: new URL(page.url()).origin,
      registrationId: await promise,
      data,
    });
  }
  const shown = (page: Page) =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const found = await registration.getNotifications();
      return found.map(({ title, tag, data }) => ({ title, tag, data: data as unknown }));
    });
  /** Sends it until it is there: right after its start the browser can lose one. It is the only one then. */
  const arrives = (page: Page, data: string, expected: object) =>
    expect(async () => {
      await push(page, data);
      await expect.poll(() => shown(page), { timeout: 2_000 }).toMatchObject([expected]);
    }).toPass();
  const message = (title: string, navigate: string) =>
    JSON.stringify({ web_push: 8030, notification: { title, navigate, tag: 'news' } });
  const tapOn = (worker: Worker) =>
    worker.evaluate(async () => {
      const scope = globalThis as unknown as {
        registration: ServiceWorkerRegistration;
        NotificationEvent: new (kind: string, init: { notification: Notification }) => Event;
      };
      const [notification] = await scope.registration.getNotifications();
      if (notification === undefined) throw new Error('There is nothing to tap on');
      dispatchEvent(new scope.NotificationEvent('notificationclick', { notification }));
    });

  /** A phone that may show news. */
  async function prepare(phone: RealPhone, appUrl: string): Promise<Page> {
    const page = await phone.switchOn('/cards');
    await page.context().grantPermissions(['notifications'], { origin: appUrl });
    await isKept(page);
    return page;
  }

  test('shows the last one only, and opens what it is about in the app that is open', async ({
    realPhone,
    world,
  }) => {
    const page = await prepare(await realPhone(), world.appUrl);
    await arrives(page, message('An offer of $380', `${world.appUrl}/news?id=1`), {});
    const last = { title: 'You sold it', tag: 'news', data: '/news?id=2' };
    await arrives(page, message('You sold it', `${world.appUrl}/news?id=2`), last);

    const [worker] = page.context().serviceWorkers();
    if (worker === undefined) throw new Error('No service worker');
    // The app learns of it, and opens the page itself.
    const heard = page.evaluate(
      () =>
        new Promise((resolve) => {
          navigator.serviceWorker.addEventListener('message', ({ data }) => resolve(data));
        }),
    );
    await tapOn(worker);
    expect(await heard).toEqual({ open: '/news?id=2' });
    expect(await shown(page)).toEqual([]);
  });

  test('never leads anywhere else, and never stays silent', async ({ realPhone, world }) => {
    const page = await prepare(await realPhone(), world.appUrl);
    const thief = message('Free cards', 'https://thief.example.com/sign-in');
    await arrives(page, thief, { title: 'Free cards', data: '/news' });
    await arrives(page, 'not one of ours', { title: 'You have news', data: '/news' });
  });
});
