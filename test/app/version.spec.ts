import type { Locator, Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import { test } from './front.ts';
import { expect, refuse, talkNonsense } from './person.ts';

// How a phone gets the app, keeps it and gets the next version. Each step is one that went wrong in a trial, or that
// nobody could take back: a phone with a broken app cannot be reached any more.

/** Opens the app and waits until all of it is on the phone. */
async function install(page: Page): Promise<void> {
  await page.goto('/cards');
  await expect(page.locator('main')).toBeVisible();
  await expect.poll(() => stateOf(page)).toMatchObject({ isRunning: true });
}
/** All of a version is here, and it waits. */
const nextIsHere = (page: Page) =>
  expect.poll(() => stateOf(page)).toMatchObject({ isNextHere: true });

const stateOf = (page: Page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const names = await caches.keys();
    const paths = await Promise.all(
      names.map(async (name) =>
        (await (await caches.open(name)).keys()).map(({ url }) => new URL(url).pathname),
      ),
    );
    return {
      isRunning: navigator.serviceWorker.controller?.state === 'activated',
      isNextHere: registration?.waiting?.state === 'installed',
      names,
      paths: paths.flat(),
    };
  });
/** Goes to another screen without loading the page. */
async function goOn(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Booths' }).first().click();
  await expect(page).toHaveURL(/\/shows$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}
/** Somebody types something, on whatever screen. Gives what is there of it. */
async function type(page: Page, text: string): Promise<Locator> {
  await page.evaluate(() => {
    const field = document.createElement('input');
    field.id = 'typed';
    document.body.append(field);
  });
  await page.locator('#typed').fill(text);
  return page.locator('#typed');
}
const versionOf = (page: Page) => page.locator('meta[name=version]').getAttribute('content');
const nameOf = (page: Page) => page.locator('meta[name=application-name]').getAttribute('content');

/** Asks for the next version, as the browser does after a while by itself. */
const look = (page: Page) =>
  page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())?.update();
  });
/** Somebody puts the phone away. Chromium shows every page all the time without a window. */
const putAway = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });

/** Tells the address that it was started with, and the first thing that it has loaded. */
const PROBE = `fetch('/_next/static/chunks/later.wasm').then((answer) => postMessage([location.href, answer.status]));`;
const startProbe = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const worker = new Worker('/_next/static/chunks/probe.js#what-it-needs', {
          type: 'module',
        });
        worker.addEventListener('message', ({ data }) => resolve(data));
        worker.addEventListener('error', () => reject(new Error('The worker did not start')));
      }),
  );

test('a phone that has the app opens it without a server, also after it was switched off', async ({
  host,
  realPhone,
}) => {
  await host.deploy({});
  const phone = await realPhone();
  await install(await phone.switchOn('/cards'));
  host.front.app = undefined;
  await phone.switchOff();
  const page = await phone.switchOn('/shows');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('only the files of the app and its empty page are kept, and nothing that the API says', async ({
  host,
  page,
}) => {
  await host.deploy({ files: { 'later.wasm': 'large' } });
  await install(page);
  const asked = page.waitForResponse((one) => new URL(one.url()).pathname.startsWith('/v1/'));
  await page.reload(); // now all requests pass by it
  expect((await asked).status()).toBe(200);
  const { names, paths } = await stateOf(page);
  expect(names).toHaveLength(1);
  const others = paths.filter((path) => !path.startsWith('/_next/static/'));
  expect(others).toEqual(['/shell']);
  expect(paths.filter((path) => /\.(map|wasm)$/.test(path))).toEqual([]);
  // The pages of the website are not ours to answer.
  const answer = await page.goto('/terms');
  expect([answer?.status(), answer?.fromServiceWorker()]).toEqual([404, false]);
  expect((await page.goto('/sold'))?.fromServiceWorker()).toBe(true);
});

test('an address with a slash too many leads to the same screen with the app and without it', async ({
  host,
  page,
  request,
}) => {
  await host.deploy({});
  await install(page);
  for (const [address, right] of [
    ['/shows/?q=a%26b', '/shows?q=a%26b'],
    ['/shows//', '/shows'],
    ['//shows', '/shows'],
    ['//', '/'],
  ] as const) {
    const answer = await page.goto(host.front.url + address);
    expect([page.url(), answer?.fromServiceWorker()]).toEqual([host.front.url + right, true]);
    expect((await request.get(host.front.url + address)).url()).toBe(host.front.url + right);
  }
  // Not an address of somebody else.
  const answer = await page.goto(`${host.front.url}//thief.example.com/`);
  expect(answer?.status()).toBe(404);
  expect(page.url()).toBe(`${host.front.url}/thief.example.com`);
});

test('what somebody sends to an address of the app reaches the server', async ({ host, page }) => {
  await host.deploy({});
  await install(page);
  const answered = page.waitForResponse((one) => one.request().method() === 'POST');
  await page.evaluate(() => {
    const form = document.createElement('form');
    Object.assign(form, { method: 'post', action: '/cards' });
    document.body.append(form);
    form.submit();
  });
  expect((await answered).fromServiceWorker()).toBe(false);
});

test('a worker of the app starts from the phone, with the part of its address after the #', async ({
  host,
  page,
}) => {
  await host.deploy({ files: { 'probe.js': PROBE, 'later.wasm': 'large' } });
  await install(page);
  const started = [`${host.front.url}/_next/static/chunks/probe.js#what-it-needs`, 200];
  expect(await startProbe(page)).toEqual(started);
  // Whoever has used the large file once has it.
  await expect
    .poll(async () => (await stateOf(page)).paths)
    .toContain('/_next/static/chunks/later.wasm');
  host.front.app = undefined;
  await page.reload();
  expect(await startProbe(page)).toEqual(started);
});

test('people with a shop get the reader of codes before they need it', async ({ host, page }) => {
  await host.deploy({ files: { 'later.wasm': 'large' } });
  await install(page);
  await page.evaluate(() => navigator.serviceWorker.controller?.postMessage('keep the rest'));
  await expect
    .poll(async () => (await stateOf(page)).paths)
    .toContain('/_next/static/chunks/later.wasm');
});

test('a new version loads only what is new, and takes over when the person agrees', async ({
  host,
  page,
}) => {
  const old = { 'probe.js': PROBE, 'later.wasm': 'large' };
  await host.deploy({ files: old, settings: { APP_NAME: 'One' } });
  await install(page);
  await startProbe(page);
  await expect
    .poll(async () => (await stateOf(page)).paths)
    .toContain('/_next/static/chunks/later.wasm');
  const before = await versionOf(page);

  // Only a setting and one file differ.
  await host.deploy({ files: { ...old, 'new.js': '1' }, settings: { APP_NAME: 'Two' } });
  const loaded: string[] = [];
  page.context().on('request', (request) => {
    if (request.serviceWorker()) loaded.push(new URL(request.url()).pathname);
  });
  await look(page);
  await expect(page.getByText('There is a new version.')).toBeVisible();
  expect(loaded.toSorted()).toEqual(['/_next/static/chunks/new.js', '/shell']);

  // Until then the app goes on as it is.
  await goOn(page);
  expect([await versionOf(page), await nameOf(page)]).toEqual([before, 'One']);
  await page.getByRole('button', { name: 'Load it' }).click();
  await expect.poll(() => nameOf(page)).toBe('Two');
  expect(await versionOf(page)).not.toBe(before);
  const { names, paths } = await stateOf(page);
  expect(names).toEqual([`app-${await versionOf(page)}`]);
  expect(paths).toContain('/_next/static/chunks/later.wasm');

  // The way back is another new version.
  await host.deploy({ files: old, settings: { APP_NAME: 'One' } });
  await look(page);
  await page.getByRole('button', { name: 'Load it' }).click();
  await expect.poll(() => nameOf(page)).toBe('One');
  expect(await versionOf(page)).toBe(before);
});

test('a new version takes over by itself when the phone is put away, unless something is typed', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  const typed = await type(page, 'jordan@example.com');
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await expect(page.getByText('There is a new version.')).toBeVisible();
  await putAway(page);
  await look(page); // so that it had the time to take over
  await nextIsHere(page);
  await expect(typed).toHaveValue('jordan@example.com');

  await typed.fill('');
  await putAway(page);
  await expect.poll(() => nameOf(page)).toBe('Two');
});

test('whoever closes the app while a new version waits is not left with the old one', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await nextIsHere(page);
  await page.close();
  const next = await page.context().newPage();
  // The browser changes the version while the app is closed, while it opens, or not yet. A page that notices it loads
  // again, and that can end the first try to open it.
  await next.goto('/shows').catch(() => {});
  await expect(async () => {
    const button = next.getByRole('button', { name: 'Load it' });
    if (await button.isVisible()) await button.click({ timeout: 500 });
    await expect(next.locator('meta[content=Two]').first()).toBeAttached({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await expect(next.getByRole('heading', { level: 1 })).toBeVisible();
});

test('a page whose files have gone loads again, and not for ever', async ({ host, page }) => {
  await host.deploy({});
  await install(page);
  // The page of one version, with the files of another.
  await page.evaluate(async () => {
    const [name = ''] = await caches.keys();
    const cache = await caches.open(name);
    const shell = await (await cache.match('/shell'))?.text();
    const other = shell?.replaceAll(name.slice('app-'.length), 'another');
    await cache.put('/shell', new Response(other, { headers: { 'content-type': 'text/html' } }));
  });
  let loads = 0;
  page.on('load', () => (loads += 1));
  await page.goto('/shows').catch(() => {});
  await expect.poll(() => loads).toBe(2);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await look(page);
  expect(loads).toBe(2);
});

test('another tab brings the new version, and what is typed in this one stays', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  const typed = await type(page, 'jordan@example.com');
  const other = await page.context().newPage();
  await other.goto('/cards');
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(other);
  await other.getByRole('button', { name: 'Load it' }).click();
  await expect.poll(() => nameOf(other)).toBe('Two');
  await expect(typed).toHaveValue('jordan@example.com');
  host.front.isStuck = true; // the files are here already, so nobody waits for an answer
  await page.getByRole('button', { name: 'Load it' }).click();
  await expect.poll(() => nameOf(page)).toBe('Two');
});

test('a broken new version never takes the place of one that works', async ({ host, page }) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  const one = host.front.app;
  const good = await versionOf(page);
  const fails = async () => {
    await look(page);
    // The browser throws a service worker away that could not be installed.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const found = await navigator.serviceWorker.getRegistration();
          return [found?.installing ?? null, found?.waiting ?? null];
        }),
      )
      .toEqual([null, null]);
  };

  // A file is missing.
  await host.deploy({ files: { 'new.js': '1' }, settings: { APP_NAME: 'Two' } });
  host.front.detour = (path) => (path.endsWith('/new.js') ? null : undefined);
  await fails();
  // The server of the version before still answers now and then.
  host.front.detour = (path) => (path === '/shell' ? one : undefined);
  await fails();
  // Nobody answers in the middle of it.
  host.front.detour = () => undefined;
  const two = host.front.app;
  host.front.app = undefined;
  await page.goto('/shows');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await versionOf(page)).toBe(good);

  host.front.app = two;
  await look(page);
  await page.getByRole('button', { name: 'Load it' }).click();
  await expect.poll(() => nameOf(page)).toBe('Two');
  expect((await stateOf(page)).names).toHaveLength(1);
});

test('a screen that is broken loads the version that repairs it', async ({
  host,
  people,
  errors,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  // For a visitor most screens ask for nothing that could break them.
  const page = await (await people.addPerson()).open('/cards');
  await install(page);
  await talkNonsense(page);
  const isBroken = () =>
    expect(page.getByRole('heading', { level: 1 })).toHaveText('This page did not open.');
  const breaks = async () => {
    await page.reload();
    await isBroken();
  };
  const loadAgain = () => page.getByRole('button', { name: 'Load again' }).click();
  await breaks();
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await nextIsHere(page);
  await loadAgain();
  await expect.poll(() => nameOf(page)).toBe('Two');

  // Also when the phone has not heard of it. And nobody waits for ever where nothing arrives.
  await breaks();
  await host.deploy({ settings: { APP_NAME: 'Three' } });
  await loadAgain();
  await expect.poll(() => nameOf(page)).toBe('Three');
  await breaks();
  host.front.isStuck = true;
  const loaded = page.waitForEvent('load');
  await loadAgain();
  await loaded;
  expect(await nameOf(page)).toBe('Three');
  await isBroken(); // the last time, before we forget why
  errors.splice(0);
});

test('SERVICE_WORKER=off: everything comes from the server again, and what waits is still there', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  await page.evaluate(() => localStorage.setItem('phone:kept', 'yes'));
  await host.deploy({ settings: { APP_NAME: 'Two', SERVICE_WORKER: 'off' } });
  await look(page);
  await expect.poll(() => nameOf(page)).toBe('Two');
  expect((await page.goto('/cards'))?.fromServiceWorker()).toBe(false);
  // Still registered: with it the address for the news of this phone would go.
  expect(await stateOf(page)).toMatchObject({ isRunning: true, names: [] });
  expect(await page.evaluate(() => localStorage.getItem('phone:kept'))).toBe('yes');
  // Not even when an app with a shop asks for the reader.
  const names = await page
    .context()
    .serviceWorkers()
    .at(-1)
    ?.evaluate(() => {
      const scope = globalThis as unknown as { ExtendableMessageEvent: typeof MessageEvent };
      dispatchEvent(new scope.ExtendableMessageEvent('message', { data: 'keep the rest' }));
      return caches.keys();
    });
  expect(names).toEqual([]);

  await host.deploy({ settings: { APP_NAME: 'Three' } });
  await look(page);
  await page.getByRole('button', { name: 'Load it' }).click();
  await expect.poll(() => nameOf(page)).toBe('Three');
  expect((await page.goto('/cards'))?.fromServiceWorker()).toBe(true);
});

test('the API refuses this version: the new one comes at once, and only once', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  // Whatever the first screen asks for.
  const refusal = { status: 426, code: 'update_required', times: 10 };
  await refuse(page, 'GET /v1/settings', refusal);
  await refuse(page, 'GET /v1/listings', refusal);
  await page.goto('/cards').catch(() => {});
  await expect.poll(() => nameOf(page)).toBe('Two');

  // It refuses this one too, and there is none after it.
  await page.waitForLoadState();
  let loads = 0;
  page.on('load', () => (loads += 1));
  const again = page.waitForResponse((answer) => answer.status() === 426);
  await page.reload();
  await again;
  await look(page);
  expect(loads).toBe(1);
  expect(await nameOf(page)).toBe('Two');
});

test('an app that stays open asks for a new version once an hour', async ({ host, page }) => {
  await page.clock.install();
  await host.deploy({});
  await install(page);
  // Not the requests at the server: the browser also looks by itself, and joins two that come at once.
  await page.evaluate(() => {
    const { prototype } = ServiceWorkerRegistration;
    const update = Reflect.get(prototype, 'update') as () => ReturnType<typeof prototype.update>;
    Object.assign(window, { asked: 0 });
    prototype.update = function count() {
      Object.assign(window, { asked: Number(Reflect.get(window, 'asked')) + 1 });
      return update.call(this);
    };
  });
  /** How often it has asked when somebody comes back after this time. */
  const comeBackAfter = async (time: string) => {
    await page.clock.fastForward(time);
    return page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      return Number(Reflect.get(window, 'asked'));
    });
  };
  expect(await comeBackAfter('50:00')).toBe(0);
  expect(await comeBackAfter('15:00')).toBe(1);
  expect(await comeBackAfter('30:00')).toBe(1);
  expect(await comeBackAfter('31:00')).toBe(2);
});

test('a list that loads its next page does not hold up a new version', async ({
  host,
  page,
  people,
}) => {
  await people.addItem(await people.addSeller());
  await page.route('**/v1/listings?*sort=newest*', async (route) => {
    if (route.request().url().includes('after=')) return; // it never comes
    const answer = await route.fetch();
    const found = (await answer.json()) as Answer<'GET /v1/listings'>;
    // One card, so that the end of the list is on the screen however many the other tests have made.
    const listings = found.listings.slice(0, 1);
    await route.fulfill({ response: answer, json: { ...found, listings, next: 'more' } });
  });
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await nextIsHere(page);
  // Only now, because a request that hangs can also hold up the browser itself.
  await page.getByLabel('Sort').selectOption('Newest');
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveAttribute(
    'aria-busy',
    'true',
  );
  await putAway(page);
  await expect.poll(() => nameOf(page)).toBe('Two');
});
