import { gzipSync } from 'node:zlib';

import type { Page, Worker } from '@playwright/test';

import { SCREENS } from '../../apps/web/src/screens.ts';
import { cutConnection, expect, push, type RealPhone, test } from './person.ts';

/** All of the app is on the phone, and it answers. */
const isKept = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');

test('without a connection each address opens, in a tab that is new too', async ({ page }) => {
  test.slow(); // more than 50 pages, one after the other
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

test('a page that the browser has left out when the app arrived gets it too', async ({ page }) => {
  await page.goto('/cards');
  await isKept(page);
  // As when somebody opens a page in the moment in which the app takes over, which no test can hit for certain.
  const browser = await page.context().newCDPSession(page);
  await Promise.all([
    page.waitForEvent('load'),
    browser.send('Page.reload', { ignoreCache: true }), // such a page begins without what is on the phone
  ]);
  await isKept(page);
});

test('the first page is small, each screen too, and the reader of codes is not loaded', async ({
  page,
}) => {
  const asked = new Set<string>();
  page.on('request', (request) => asked.add(new URL(request.url()).pathname));
  // A few seconds later the app loads all other screens. On a slow computer that would be before we have counted.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000); // not a second: on a busy machine that is over before it gets there
  await page.goto('/cards');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const first = [...asked].filter((path) => path.endsWith('.js'));
  await page.clock.resume();
  await isKept(page);
  const all = await page.evaluate(async () => {
    const [name = ''] = await caches.keys();
    const requests = await (await caches.open(name)).keys();
    return requests.map(({ url }) => new URL(url).pathname);
  });
  expect(all.filter((path) => path.endsWith('.wasm'))).toEqual([]);
  // The build can copy the source of a worker next to what it has made of it. A phone needs the second one only.
  expect(all.filter((path) => path.endsWith('.ts'))).toEqual([]);

  const sizes = new Map<string, number>();
  let reader = '';
  for (const path of all.filter((one) => one.endsWith('.js'))) {
    const body = await (await page.request.get(path)).body();
    sizes.set(path, gzipSync(body).length);
    if (body.includes('zxing_reader')) reader = path;
  }
  const sum = (paths: Iterable<string>) =>
    Array.from(paths).reduce((bytes, path) => bytes + (sizes.get(path) ?? 0), 0);
  expect(sum(first)).toBeGreaterThan(50_000);
  expect(sum(first)).toBeLessThan(200_000);
  // What looks at the photos works away from the page, so nobody waits for it. It got 10 kB more to find a shadow (D75).
  expect(first).not.toContain(reader);
  expect(sum([reader])).toBeGreaterThan(20_000);
  for (const path of sizes.keys())
    if (!first.includes(path))
      expect(sum([path]), path).toBeLessThan(path === reader ? 48_000 : 40_000);
  // With the pages for admins and all sheets. A phone loads this once, after the first page, and then only what changes. It
  // was 650 kB until 1.0.18 and 700 until 1.0.31, and then came the look at the light of a photo and three whole pages: the
  // market of a card, Home and Show mode. `npm run app:size` has the limits that people feel: the first page, and each screen.
  // About 45 kB of it are the pages for admins, which most phones never open: when it gets tight again, leave those out.
  expect(sum(sizes.keys())).toBeLessThan(800_000);
});

test.describe('news while the app is closed', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium lets a test send some');

  /** What the types of a page do not have. */
  interface InWorker {
    registration: ServiceWorkerRegistration;
    clients: { openWindow: (path: string) => Promise<unknown> };
    WindowClient: { prototype: { focus: () => Promise<unknown> } };
    NotificationEvent: new (kind: string, init: { notification: Notification }) => Event;
    did: unknown[];
  }
  const shown = (worker: Worker) =>
    worker.evaluate(async () => {
      const { registration } = globalThis as unknown as InWorker;
      return (await registration.getNotifications()).map((one) => ({
        title: one.title,
        tag: one.tag,
        silent: one.silent,
        rings: Reflect.get(one, 'renotify') as boolean,
        path: one.data as unknown,
      }));
    });
  const message = (title: string, navigate: string) =>
    JSON.stringify({ web_push: 8030, notification: { title, navigate, tag: 'news' } });

  /** A phone that may show news, with the app open. */
  async function prepare(phone: RealPhone, appUrl: string) {
    const page = await phone.switchOn('/cards');
    await page.context().grantPermissions(['notifications'], { origin: appUrl });
    await isKept(page);
    const [worker] = page.context().serviceWorkers();
    if (worker === undefined) throw new Error('No service worker');
    /** Sends it until it is there: right after its start the browser can lose one. It is the only one then. */
    const arrives = (data: string, expected: object) =>
      expect(async () => {
        await push(page, data);
        await expect.poll(() => shown(worker), { timeout: 2_000 }).toMatchObject([expected]);
      }).toPass({ timeout: 20_000 });
    return { page, worker, arrives };
  }

  test('shows the last one only, and opens what it is about', async ({ realPhone, world }) => {
    const { page, worker, arrives } = await prepare(await realPhone(), world.appUrl);
    const heard = await page.evaluateHandle(() => {
      const list: unknown[] = [];
      navigator.serviceWorker.addEventListener('message', ({ data }) => list.push(data));
      return list;
    });
    // Only a real tap may open or focus a window, so write down that it was asked for.
    await worker.evaluate(() => {
      const scope = globalThis as unknown as InWorker;
      scope.did = [];
      const note = async (what: unknown) => scope.did.push(what);
      Object.defineProperty(scope.clients, 'openWindow', { value: note });
      scope.WindowClient.prototype.focus = () => note('focus');
    });
    const tap = () =>
      worker.evaluate(async () => {
        const scope = globalThis as unknown as InWorker;
        const [notification] = await scope.registration.getNotifications();
        if (notification === undefined) throw new Error('There is nothing to tap on');
        dispatchEvent(new scope.NotificationEvent('notificationclick', { notification }));
      });
    const did = () => worker.evaluate(() => (globalThis as unknown as InWorker).did);

    // Whoever looks at the app needs no sound. The app opens the page itself.
    // Safari needs the end of the address, which opens it as oneself (../../packages/providers/src/push.ts).
    await arrives(message('An offer of $380', `${world.appUrl}/news?id=1#own`), {
      path: '/news?id=1',
    });
    const last = { title: 'You sold it', tag: 'news', path: '/news?id=2', silent: true };
    await arrives(message('You sold it', `${world.appUrl}/news?id=2#own`), last);
    await tap();
    await expect.poll(did).toEqual(['focus']);
    // The worker does not wait for the browser that takes it away, and not for the page that hears of it.
    await expect.poll(() => shown(worker)).toEqual([]);
    const latest = async () => (await heard.jsonValue()).at(-1);
    await expect.poll(latest).toEqual({ open: '/news?id=2' });
    expect((await heard.jsonValue()).slice(0, 2)).toEqual(['news', 'news']);

    // The app is closed. A second one takes the place of the first, and the phone rings again.
    await page.goto('about:blank');
    for (const id of ['3', '4']) {
      const next = { path: `/news?id=${id}`, silent: false, rings: true };
      await arrives(message('An offer of $390', `${world.appUrl}/news?id=${id}#own`), next);
    }
    await tap();
    await expect.poll(did).toEqual(['focus', '/news?id=4#own']);
  });

  test('never leads anywhere else, and never stays silent', async ({ realPhone, world }) => {
    const { arrives } = await prepare(await realPhone(), world.appUrl);
    const thief = message('Free cards', 'https://thief.example.com/sign-in');
    await arrives(thief, { title: 'Free cards', path: '/news' });
    await arrives('not one of ours', { title: 'You have news', path: '/news' });
  });
});
