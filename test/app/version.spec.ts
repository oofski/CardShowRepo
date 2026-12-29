import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { Locator, Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import { keepOn, readEntries, slabOf } from '../../apps/web/test/stock-waiting.ts';
import { test } from './front.ts';
import { cutConnection, expect, refuse, talkNonsense } from './person.ts';

// How a phone gets the app, keeps it and gets the next version. Each step is one that went wrong in a trial, or that
// nobody could take back: a phone with a broken app cannot be reached any more.

/** Opens the app and waits until all of it is on the phone. */
async function openFirst(page: Page): Promise<void> {
  await page.goto('/cards');
  await expect(page.locator('main')).toBeVisible();
  await expect.poll(() => stateOf(page), TAKES_OVER).toMatchObject({ isRunning: true });
}
async function install(page: Page): Promise<void> {
  await letGo(page);
  await openFirst(page);
}

/**
 * A phone stops a service worker that has nothing to do, and then the next one takes over. The tests have a debugger on
 * it, and with one Chromium sometimes lets it go on for ever.
 */
async function letGo(page: Page): Promise<() => void> {
  const devtools = await page.context().newCDPSession(page);
  const versions = new Map<string, { status: string; waitsSince?: number }>();
  devtools.on('ServiceWorker.workerVersionUpdated', (event) => {
    for (const { versionId, status } of event.versions) {
      const waitsSince = versions.get(versionId)?.waitsSince ?? Date.now();
      versions.set(versionId, status === 'installed' ? { status, waitsSince } : { status });
    }
  });
  await devtools.send('ServiceWorker.enable');
  const timer = setInterval(() => {
    const isWaiting = [...versions.values()].some(
      ({ waitsSince }) => waitsSince !== undefined && Date.now() - waitsSince > 1_000,
    );
    if (!isWaiting) return;
    for (const [versionId, { status }] of versions) {
      if (status !== 'activated') continue;
      devtools.send('ServiceWorker.stopWorker', { versionId }).catch(() => {}); // it is gone already
    }
  }, 250);
  const end = () => clearInterval(timer);
  page.on('close', end);
  return end;
}

/** Which version the phone opens next, as the app itself asks it. */
const askForNext = (page: Page) =>
  page.evaluate(async () => {
    const found = await navigator.serviceWorker.getRegistration();
    const own = document.querySelector('meta[name=version]')?.getAttribute('content');
    const { port1, port2 } = new MessageChannel();
    return new Promise((resolve) => {
      port1.addEventListener('message', ({ data }) => resolve(data));
      port1.start();
      found?.active?.postMessage(own, [port2]);
      // One that is replaced in this very moment never answers. Whoever waits for the next one asks again.
      setTimeout(resolve, 5_000, 'no answer');
    });
  });
/** Until a version has arrived and is in charge. All its files, and the browser itself, take a while on a slow machine. */
const TAKES_OVER = { timeout: 20_000 };
const nextIsHere = (page: Page) => expect.poll(() => askForNext(page), TAKES_OVER).toBe('another');
const button = (page: Page) => page.getByRole('button', { name: 'Load it' });
/** Somebody takes the new version, once the app says that there is one. */
const loadIt = async (page: Page) => {
  await expect(button(page)).toBeVisible(TAKES_OVER);
  await button(page).click();
};
/** The number of times that the page loads from now on. */
function countLoads(page: Page): () => number {
  let loads = 0;
  page.on('load', () => (loads += 1));
  return () => loads;
}

/** What is on the phone, by the name of the cache. */
const stateOf = (page: Page) =>
  page.evaluate(async () => {
    const kept: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      const files = await (await caches.open(name)).keys();
      kept[name] = files.map(({ url }) => new URL(url).pathname);
    }
    return {
      isRunning: navigator.serviceWorker.controller?.state === 'activated',
      names: Object.keys(kept),
      paths: Object.values(kept).flat(),
      kept,
    };
  });
/** What the versions do that the browser knows: the one in charge, the one that waits, the one that arrives. */
const workersOf = (page: Page) =>
  page.evaluate(async () => {
    const found = await navigator.serviceWorker.getRegistration();
    return [found?.active?.state, found?.waiting?.state, found?.installing?.state];
  });
const workersAre = (page: Page, states: Awaited<ReturnType<typeof workersOf>>) =>
  expect.poll(() => workersOf(page), TAKES_OVER).toEqual(states);
const LATER = '/_next/static/chunks/later.wasm';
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
    const found = await navigator.serviceWorker.getRegistration();
    // Perhaps the browser is asking already, and has got the answer of the server before. So once more afterwards.
    await found?.update().catch(() => {});
    await found?.update();
  });
/** The same where the page takes the new version by itself. It can load again before it has the last answer. */
const lookAndTake = (page: Page) => look(page).catch(() => {});
/** A file that loads until the test lets it through. */
async function hold(
  page: Page,
  name: string,
): Promise<{ isAsked: () => boolean; free: () => void }> {
  const { promise, resolve } = Promise.withResolvers<void>();
  let isAsked = false;
  await page.context().route(`**/${name}`, async (route) => {
    isAsked = true;
    await promise;
    await route.continue().catch(() => {}); // whoever has asked is gone
  });
  return { isAsked: () => isAsked, free: resolve };
}
/** The version in charge has work, so the next one has to wait: it loads the reader of codes on a bad connection. */
async function keepBusy(page: Page): Promise<{ free: () => void }> {
  const file = await hold(page, 'later.wasm');
  await page.evaluate(() => navigator.serviceWorker.controller?.postMessage('keep the rest'));
  await expect.poll(file.isAsked).toBe(true);
  return file;
}
/** Somebody puts the phone away. Chromium shows every page all the time without a window. */
const putAway = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });

/** Tells the address that it was started with, and the first thing that it has loaded. */
const PROBE = `fetch('${LATER}').then((answer) => postMessage([location.href, answer.status]));`;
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

test('a card that was named and shown holds up no new version, also when its seller was gone before the end', async ({
  host,
  people,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  const seller = await people.addSeller();
  const known = await people.addItem(await people.addSeller());
  const add = async (certNumber: string) => {
    const slab = { grader: 'PSA', certNumber, grade: '9' } as const;
    const body = { sellerId: seller.sellerId, slab, priceCents: 5_000, ships: false };
    return (await seller.ask('POST /v1/items', { body })).id;
  };
  const [second, first] = [await add('10000090'), await add('10000108')];
  const page = await seller.open('about:blank');
  await install(page);
  const save = async () => {
    await page.getByRole('searchbox').fill(known.player);
    await page.getByRole('searchbox').press('Enter');
    await page.getByRole('button', { name: new RegExp(known.player) }).click();
    const everyone = page.getByRole('radio', { name: /^Everyone, for sale now/ });
    if (!(await everyone.isChecked())) await everyone.check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
  };
  await page.goto(`/inventory/${first}`);
  await save();
  await expect(page.getByText('Saved. Everyone sees it now.')).toBeVisible();

  // The app has chosen it for the next one. First the name is saved, and then who sees the card.
  await page.goto(`/inventory/${second}`);
  const { promise: mayArrive, resolve: arrive } = Promise.withResolvers<void>();
  const { promise: isOut, resolve: leave } = Promise.withResolvers<void>();
  let changes = 0;
  await page.route(`**/v1/items/${second}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      changes += 1;
      if (changes === 2) {
        leave();
        await mayArrive;
      }
    }
    await route.fallback();
  });
  await save();
  await isOut;
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('link', { name: 'Booths' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths');
  arrive();
  await expect(page.getByText(/^Saved\. Everyone sees/)).toBeVisible();
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await nextIsHere(page);
  await putAway(page);
  await expect.poll(() => nameOf(page), TAKES_OVER).toBe('Two');
});

for (const how of ['sold', 'deleted', 'sold by a colleague', 'deleted by a colleague'] as const)
  test(`what was typed about a card that is ${how} holds up no new version`, async ({
    host,
    people,
  }) => {
    await host.deploy({ settings: { APP_NAME: 'One' } });
    const seller = await people.addSeller();
    const staff = await people.addStaff(seller);
    const card = await people.addItem(seller);
    const path = { itemId: card.id };
    const page = await seller.open('about:blank');
    await install(page);
    await page.goto(`/inventory/${card.id}`);
    await page.getByLabel('Asking price').fill('395');
    if (how === 'deleted') {
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await page.getByRole('button', { name: 'Delete it' }).click();
      await expect(page.getByText(`${card.player} is deleted.`)).toBeVisible();
    } else if (how !== 'sold') {
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      if (how.startsWith('deleted')) await staff.ask('DELETE /v1/items/{itemId}', { path });
      else {
        const body = { clientId: crypto.randomUUID(), priceCents: 42_000, showId: null };
        await staff.ask('POST /v1/items/{itemId}/mark-sold', { path, body });
      }
      await page.getByRole('button', { name: 'Load again' }).click();
      await expect(page.getByRole('listitem').filter({ hasText: card.player })).toHaveCount(0);
    } else {
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page
        .getByRole('listitem')
        .filter({ hasText: card.player })
        .getByRole('button', { name: /^Sold/ })
        .click();
      await page.getByRole('button', { name: /^Yes, sold/ }).click();
      await expect(page.getByRole('listitem').filter({ hasText: card.player })).toHaveCount(0);
    }
    await page.getByRole('link', { name: 'Booths' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths');
    await host.deploy({ settings: { APP_NAME: 'Two' } });
    await look(page);
    await nextIsHere(page);
    await putAway(page);
    await expect.poll(() => nameOf(page), TAKES_OVER).toBe('Two');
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
  // What is not a screen of the app is not its to answer, whether the server has it or not.
  for (const path of [
    '/',
    '/?q=a',
    '/for-sellers',
    '/for-buyers',
    '/pricing',
    '/waitlist',
    '/sign-up',
    '/terms',
    '/terms/2027-03-01',
    '/privacy',
    '/robots.txt',
    '/sitemap.xml',
  ]) {
    expect((await page.goto(path))?.fromServiceWorker(), path).toBe(false);
  }
  expect((await page.goto('/sold'))?.fromServiceWorker()).toBe(true);
});

/** The one of a version that had "/" as a page of the app too. */
async function startOldWorker(app: string): Promise<{ url: string; close: () => void }> {
  const script = await (await fetch(`${app}/sw.js`)).text();
  const server = createServer((_, answer) => {
    answer.setHeader('content-type', 'text/javascript');
    answer.end(script.replace('"screens":[', '"screens":["",'));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

for (const openedAt of ['/', '/shows'])
  test(`a phone whose app had "/" gets the website there with the next version, opened at ${openedAt}`, async ({
    host,
    page,
  }) => {
    await host.deploy({ settings: { APP_NAME: 'One' } });
    const old = await startOldWorker(host.front.app ?? '');
    host.front.detour = (path) => (path === '/sw.js' ? old.url : undefined);
    await install(page);
    expect((await page.goto('/'))?.fromServiceWorker()).toBe(true);
    await page.goto(openedAt);

    await host.deploy({ settings: { APP_NAME: 'Two' } });
    host.front.detour = () => undefined;
    old.close();
    await look(page);
    await nextIsHere(page);
    const answer = openedAt === '/' ? await page.reload() : await page.goto('/');
    expect(answer?.fromServiceWorker()).toBe(false);
    await expect(page.getByRole('link', { name: 'Two', exact: true })).toHaveAttribute('href', '/');
    // And the app is where it was.
    host.front.app = undefined;
    expect((await page.goto('/cards'))?.fromServiceWorker()).toBe(true);
    expect(await nameOf(page)).toBe('Two');
  });

test('an address with a slash too many leads to the same screen with the app and without it', async ({
  host,
  page,
  request,
}) => {
  await host.deploy({});
  await install(page);
  for (const [address, right, isApp] of [
    ['/shows/?q=a%26b', '/shows?q=a%26b', true],
    ['/shows//', '/shows', true],
    ['//shows', '/shows', true],
    ['//', '/', false],
  ] as const) {
    const answer = await page.goto(host.front.url + address);
    expect([page.url(), answer?.fromServiceWorker()]).toEqual([host.front.url + right, isApp]);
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
  await expect.poll(async () => (await stateOf(page)).paths).toContain(LATER);
  host.front.app = undefined;
  await page.reload();
  expect(await startProbe(page)).toEqual(started);
});

test('people with a shop get the reader of codes before they need it', async ({ host, people }) => {
  await host.deploy({ files: { 'later.wasm': 'large' } });
  const page = await (await people.addSeller()).open('/cards');
  await expect.poll(async () => (await stateOf(page)).paths, TAKES_OVER).toContain(LATER);
});

test('the reader of codes also loads on a full phone, and a wrong answer is not kept for it', async ({
  host,
  page,
  errors,
}) => {
  await host.deploy({ files: { 'later.wasm': 'x'.repeat(900_000) } });
  await install(page);
  const load = () =>
    page.evaluate(async (path) => {
      const answer = await fetch(path);
      return [answer.status, (await answer.text()).length];
    }, LATER);
  host.front.detour = (path) => (path === LATER ? null : undefined);
  expect(await load()).toEqual([404, 0]);
  await expect.poll(() => errors.splice(0)).toHaveLength(1); // the browser writes it down a moment later
  host.front.detour = () => undefined;
  const devtools = await page.context().newCDPSession(page);
  const { usage } = await devtools.send('Storage.getUsageAndQuota', { origin: host.front.url });
  await devtools.send('Storage.overrideQuotaForOrigin', {
    origin: host.front.url,
    quotaSize: usage + 200_000,
  });
  expect(await load()).toEqual([200, 900_000]);
  expect((await stateOf(page)).paths).not.toContain(LATER);
});

test('a new version loads only what is new, and nobody sees it before they agree', async ({
  host,
  page,
}) => {
  const old = { 'probe.js': PROBE, 'later.wasm': 'large' };
  await host.deploy({ files: old, settings: { APP_NAME: 'One' } });
  await install(page);
  await startProbe(page);
  await expect.poll(async () => (await stateOf(page)).paths).toContain(LATER);
  const before = await versionOf(page);

  // Only a setting and one file differ.
  await host.deploy({ files: { ...old, 'new.js': '1' }, settings: { APP_NAME: 'Two' } });
  const loaded: string[] = [];
  page.context().on('request', (request) => {
    if (request.serviceWorker()) loaded.push(new URL(request.url()).pathname);
  });
  await look(page);
  await expect(button(page)).toBeVisible(TAKES_OVER);
  expect(loaded.toSorted()).toEqual(['/_next/static/chunks/new.js', '/shell']);

  // Until then the app goes on as it is.
  await goOn(page);
  expect([await versionOf(page), await nameOf(page)]).toEqual([before, 'One']);
  host.front.isStuck = true; // all of it is here, so a full hall holds nobody up
  await loadIt(page);
  await expect.poll(() => nameOf(page)).toBe('Two');
  host.front.isStuck = false;
  const second = await versionOf(page);
  expect(second).not.toBe(before);
  const { names, kept } = await stateOf(page);
  expect(names).toEqual([`app-${before}`, `app-${second}`]);
  expect(kept[`app-${second}`]).toContain(LATER);

  // The way back is another new version.
  await host.deploy({ files: old, settings: { APP_NAME: 'One' } });
  await look(page);
  await loadIt(page);
  await expect.poll(() => nameOf(page)).toBe('One');
  expect(await versionOf(page)).toBe(before);

  // No more than two are ever on the phone.
  await host.deploy({ files: old, settings: { APP_NAME: 'Three' } });
  await look(page);
  await loadIt(page);
  await expect.poll(() => nameOf(page)).toBe('Three');
  expect((await stateOf(page)).names).toEqual([`app-${before}`, `app-${await versionOf(page)}`]);
});

test('a page that stays open goes on with the files of its version, also when the server has them no more', async ({
  host,
  page,
}) => {
  await host.deploy({ files: { 'old.js': 'One' }, settings: { APP_NAME: 'One' } });
  await install(page);
  // A new version that could not be installed leaves some of its files behind. They are not those of this page.
  await host.deploy({ files: { 'gone.js': '1' }, settings: { APP_NAME: 'Broken' } });
  host.front.detour = (path) => (path.endsWith('/gone.js') ? null : undefined);
  await look(page);
  await expect.poll(async () => (await stateOf(page)).names).toHaveLength(2);
  await workersAre(page, ['activated', undefined, undefined]);
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await expect(button(page)).toBeVisible(TAKES_OVER);
  await workersAre(page, ['activated', undefined, undefined]); // it answers before it has tidied up
  const text = await page.evaluate(async () => (await fetch('/_next/static/chunks/old.js')).text());
  expect(text).toBe('One');
  expect((await stateOf(page)).names).toHaveLength(2);
});

for (const settings of [{ APP_NAME: 'Two' }, { APP_NAME: 'Two', SERVICE_WORKER: 'off' }]) {
  const isOff = settings.SERVICE_WORKER === 'off';
  test(`a version that arrives while another one takes over is whole${isOff ? ', also after SERVICE_WORKER=off' : ''}`, async ({
    host,
    page,
  }) => {
    const files = { 'later.wasm': 'large' };
    await host.deploy({ files, settings: { APP_NAME: 'One' } });
    await openFirst(page);
    await type(page, 'jordan@example.com'); // so that it does not load again in the middle
    const one = await keepBusy(page);
    await host.deploy({ files, settings });
    await look(page);
    await workersAre(page, ['activated', 'installed', undefined]);

    await host.deploy({ files: { ...files, 'new.js': '1' }, settings: { APP_NAME: 'Three' } });
    const three = await hold(page, 'new.js');
    await look(page);
    await expect.poll(three.isAsked).toBe(true);
    one.free();
    await letGo(page);
    await workersAre(page, ['activated', undefined, 'installing']);
    three.free();
    await workersAre(page, ['activated', undefined, undefined]);
    await expect
      .poll(async () => (await stateOf(page)).paths)
      .toContain('/_next/static/chunks/new.js');

    host.front.app = undefined;
    await page.goto('/shows');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await nameOf(page)).toBe('Three');
  });
}

test('the way back to a former version works while another one takes over', async ({
  host,
  page,
}) => {
  const files = { 'later.wasm': 'large' };
  await host.deploy({ files, settings: { APP_NAME: 'One' } });
  const one = host.front.app;
  const holdOn = await letGo(page);
  await openFirst(page);
  await type(page, 'jordan@example.com'); // so that it stays open all the time
  await host.deploy({ files, settings: { APP_NAME: 'Two' } });
  await look(page);
  await expect(button(page)).toBeVisible(TAKES_OVER);
  holdOn();
  const two = await keepBusy(page);
  await host.deploy({ files, settings: { APP_NAME: 'Three' } });
  await look(page);
  await workersAre(page, ['activated', 'installed', undefined]);
  const three = (await stateOf(page)).names.at(-1) ?? '';
  // As if Two had taken over only now, and had seen the files of Three already.
  await page.evaluate(
    async (name) => (await caches.open(name)).put('/replaced', new Response()),
    three,
  );

  // Its files are here from before, all but the page.
  host.front.app = one;
  const shell = await hold(page, 'shell');
  await look(page);
  await expect.poll(shell.isAsked, TAKES_OVER).toBe(true); // after all files
  two.free();
  await letGo(page);
  await workersAre(page, ['activated', undefined, 'installing']);
  expect((await stateOf(page)).kept[three]).not.toContain('/replaced');
  shell.free();
  await expect(button(page)).toBeHidden(TAKES_OVER);
  expect(await askForNext(page)).toBe('this');
  host.front.app = undefined;
  await page.goto('/shows');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await nameOf(page)).toBe('One');
});

test('a version whose files somebody deletes while it arrives does not count as here', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  const before = await versionOf(page);
  await host.deploy({ files: { 'new.js': '1' }, settings: { APP_NAME: 'Two' } });
  const file = await hold(page, 'new.js');
  await look(page);
  await expect.poll(file.isAsked).toBe(true);
  await page.evaluate(async (name) => {
    for (const other of await caches.keys()) if (other !== name) await caches.delete(other);
  }, `app-${before}`);
  file.free();
  await workersAre(page, ['activated', undefined, undefined]);
  expect(await askForNext(page)).toBe('this');
  await look(page);
  await loadIt(page);
  await expect.poll(() => nameOf(page)).toBe('Two');
});

test('on the way back to a former version nobody sees a button that does nothing', async ({
  host,
  page,
}) => {
  const files = { 'later.wasm': 'large' };
  await host.deploy({ files, settings: { APP_NAME: 'One' } });
  const holdOn = await letGo(page);
  await openFirst(page);
  const one = host.front.app;
  await host.deploy({ files, settings: { APP_NAME: 'Two' } });
  const two = host.front.app;
  await look(page);
  await expect(button(page)).toBeVisible(TAKES_OVER);

  // Back to the version of this page.
  host.front.app = one;
  await look(page);
  await expect(button(page)).toBeHidden(TAKES_OVER);
  const loads = countLoads(page);
  await putAway(page);
  expect(await askForNext(page)).toBe('this');
  expect(loads()).toBe(0);

  // The files of both are here, and the one that comes back still waits.
  holdOn();
  host.front.app = two;
  const old = await keepBusy(page);
  await look(page);
  await workersAre(page, ['activated', 'installed', undefined]);
  await page.reload();
  await expect(page.locator('main')).toBeVisible();
  expect(await askForNext(page)).toBe('this');
  await expect(button(page)).toBeHidden();
  expect([loads(), await nameOf(page)]).toEqual([1, 'One']);
  old.free();
  await letGo(page);
  await loadIt(page);
  await expect.poll(() => nameOf(page)).toBe('Two');
});

test('a page that the browser has kept for the way back hears of the new version', async ({
  host,
  page,
}) => {
  // As in Safari: nobody has told it.
  await page.addInitScript(() => {
    navigator.serviceWorker.addEventListener('controllerchange', (event) =>
      event.stopImmediatePropagation(),
    );
  });
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await nextIsHere(page);
  await expect(button(page)).toBeHidden();
  await page.evaluate(() =>
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
  );
  await loadIt(page);
  await expect.poll(() => nameOf(page)).toBe('Two');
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
  await expect(button(page)).toBeVisible(TAKES_OVER);
  await putAway(page);
  await look(page); // so that it had the time to load again
  await expect(typed).toHaveValue('jordan@example.com');

  await typed.fill('');
  await putAway(page);
  await expect.poll(() => nameOf(page)).toBe('Two');
});

test('a scanned slab, and what somebody has typed about a card, hold up a new version', async ({
  host,
  people,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const page = await seller.open('about:blank');
  await install(page);

  // They have scanned a slab, and only its grade is chosen. That is no text in a field.
  await page.goto('/sell/scan');
  await page.getByRole('button', { name: 'Type the number' }).click();
  const sheet = page.getByRole('dialog', { name: 'Type the number' });
  await sheet.getByRole('button', { name: 'PSA' }).click();
  await sheet.getByLabel('Number on the label').fill('41852963');
  await sheet.getByRole('button', { name: 'Go on' }).click();
  const grade = page.getByRole('group', { name: 'Grade' });
  await grade.getByRole('button', { name: '10', exact: true }).click();
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await nextIsHere(page);
  await expect(button(page)).toBeVisible(TAKES_OVER);
  const loads = countLoads(page);
  await putAway(page);
  await look(page); // so that it had the time to load again
  await expect(page.getByRole('heading', { name: 'PSA 41852963' })).toBeVisible();
  // Saved, and "Done" is not tapped yet: that is the way to the name of the card.
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('1 added')).toBeVisible();
  await putAway(page);
  await look(page);
  await expect(page.getByText('1 added')).toBeVisible();
  expect(loads()).toBe(0);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Which card is it?' })).toBeVisible();

  // They look something up while a price is typed on the page of a card.
  await page.goto(`/inventory/${id}`);
  await expect.poll(() => nameOf(page)).toBe('Two');
  await page.getByLabel('Asking price').fill('395');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('link', { name: 'Booths' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths');
  await host.deploy({ settings: { APP_NAME: 'Three' } });
  await look(page);
  await nextIsHere(page);
  await putAway(page);
  await look(page);
  await page.getByRole('link', { name: 'Inventory' }).click();
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await expect(page.getByLabel('Asking price')).toHaveValue('395');
  // Nothing is typed any more.
  await page.getByRole('button', { name: 'Undo my changes' }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('link', { name: 'Booths' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths');
  await putAway(page);
  await expect.poll(() => nameOf(page), TAKES_OVER).toBe('Three');

  // And nothing is unsaved any more when the answer has come after they had left.
  await page.goto(`/inventory/${id}`);
  const { promise: mayArrive, resolve: arrive } = Promise.withResolvers<void>();
  await page.route(`**/v1/items/${id}`, async (route) => {
    if (route.request().method() === 'PATCH') await mayArrive;
    await route.fallback();
  });
  await page.getByLabel('Asking price').fill('385');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('link', { name: 'Booths' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths');
  arrive();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await host.deploy({ settings: { APP_NAME: 'Four' } });
  await look(page);
  await nextIsHere(page);
  await putAway(page);
  await expect.poll(() => nameOf(page), TAKES_OVER).toBe('Four');
});

test('and so does a list of cards that the app has looked through', async ({ host, people }) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  const page = await (await people.addSeller()).open('about:blank');
  await install(page);
  await page.goto('/sell/import');
  await page
    .getByLabel('Or paste cells from your sheet')
    .fill(
      'Sport,Player,Year,Brand,Set,Card Number,Price\nBaseball,Ty Reed,2024,Topps,Chrome,41,45',
    );
  await page.getByRole('button', { name: 'Look through it' }).click();
  const add = page.getByRole('button', { name: 'Add 1 card' });
  await expect(add).toBeVisible();
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await nextIsHere(page);
  await putAway(page);
  await look(page);
  await add.click();
  await expect(page.getByText('1 card added.')).toBeVisible();
});

test('a new version that arrives while the app is put away is there when somebody comes back', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  await putAway(page);
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await lookAndTake(page);
  await expect.poll(() => nameOf(page), TAKES_OVER).toBe('Two');
});

test('whoever closes the app while a new version arrives is not left with the old one', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await page.close();
  const next = await page.context().newPage();
  await letGo(next);
  // The browser changes the version while the app is closed, while it opens, or later. A page that notices it loads
  // again, and that can end the first try to open it.
  await next.goto('/shows').catch(() => {});
  await expect(async () => {
    if (await button(next).isVisible()) await button(next).click({ timeout: 500 });
    await expect(next.locator('meta[content=Two]').first()).toBeAttached({ timeout: 500 });
  }).toPass(TAKES_OVER);
  await expect(next.getByRole('heading', { level: 1 })).toBeVisible();
});

test('a new version that came in the background has all cards in a hall without reception', async ({
  host,
  people,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  const seller = await people.addSeller();
  const { player } = await people.addItem(seller);
  const page = await seller.open('about:blank');
  await install(page);
  await page.goto('/inventory');
  const card = (of: Page) => of.getByRole('listitem').filter({ hasText: player });
  await expect(card(page)).toBeVisible();
  const kept = () => page.evaluate(() => Object.keys(localStorage).join());
  await expect.poll(kept).toMatch(/:copy/);
  // As the first app has kept it, whose API did not know some of the fields yet.
  await page.evaluate(() => {
    for (const [key, text] of Object.entries(localStorage as Record<string, string>)) {
      if (!/^settings$|:(me|copy)$/.test(key)) continue;
      const { answer } = JSON.parse(text) as { answer: Record<string, unknown> };
      for (const name of ['termsAgreed', 'processing', 'waitlistDays']) delete answer[name];
      localStorage.setItem(key, JSON.stringify({ api: '1.1.0', answer }));
    }
  });

  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await nextIsHere(page);
  await page.close();
  await cutConnection(page);
  const next = await page.context().newPage();
  await next.goto('/inventory');
  expect(await nameOf(next)).toBe('Two');
  await expect(card(next)).toBeVisible();
  await next.getByRole('link', { name: 'Sell', exact: true }).click();
  await expect(next.getByRole('link', { name: 'Scan a slab' })).toBeVisible();
});

/** The phone opens the page of a version that is no longer in charge. */
const openOther = (page: Page) =>
  page.evaluate(async () => {
    const [name = ''] = await caches.keys();
    const cache = await caches.open(name);
    const right = await cache.match('/shell');
    const text = await right?.clone().text();
    const other = text?.replaceAll(name.slice('app-'.length), 'other').replaceAll('Two', 'One');
    await cache.put('/shell', new Response(other, { headers: { 'content-type': 'text/html' } }));
    if (right !== undefined) await cache.put('/right', right);
  });

test('a version that takes over while the page loads comes at once', async ({ host, page }) => {
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await install(page);
  await openOther(page);
  await page.addInitScript(async () => {
    const [name = ''] = await caches.keys();
    const cache = await caches.open(name);
    const right = await cache.match('/right');
    if (right === undefined) return;
    await cache.put('/shell', right);
    await cache.delete('/right');
  });
  const loads = countLoads(page);
  await page.goto('/shows').catch(() => {});
  await expect.poll(loads).toBe(2);
  expect(await nameOf(page)).toBe('Two');
  await look(page);
  expect(loads()).toBe(2);
});

test('a page that never gets the version in charge does not load for ever', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await install(page);
  await openOther(page);
  const loads = countLoads(page);
  await page.goto('/shows').catch(() => {});
  await expect(button(page)).toBeVisible();
  expect([loads(), await nameOf(page)]).toEqual([2, 'One']);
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
  await loadIt(other);
  await expect.poll(() => nameOf(other)).toBe('Two');
  await expect(typed).toHaveValue('jordan@example.com');
  await loadIt(page);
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
    await workersAre(page, ['activated', undefined, undefined]);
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
  await loadIt(page);
  await expect.poll(() => nameOf(page)).toBe('Two');
});

test('a screen that is broken loads the version that repairs it', async ({
  host,
  people,
  errors,
}) => {
  test.slow(); // five versions, each with a web server of its own, and a page that has to be patient
  await host.deploy({ settings: { APP_NAME: 'One' } });
  // For a visitor most screens ask for nothing that could break them.
  const page = await (await people.addPerson()).open('/cards');
  const holdOn = await letGo(page);
  await openFirst(page);
  await talkNonsense(page);
  await page.clock.install();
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

  // Also when the phone has not heard of it: one tap, and the page waits. Its patience has no end while the clock stands.
  await breaks();
  await host.deploy({ files: { 'later.wasm': 'large' }, settings: { APP_NAME: 'Three' } });
  await page.clock.pauseAt(Date.now() + 60_000);
  await loadAgain();
  await expect.poll(() => nameOf(page), TAKES_OVER).toBe('Three');

  // Also when it is here and still has to wait.
  await page.clock.resume();
  await breaks();
  holdOn();
  const old = await keepBusy(page);
  await host.deploy({ settings: { APP_NAME: 'Four' } });
  await look(page);
  await workersAre(page, ['activated', 'installed', undefined]);
  await page.clock.pauseAt(Date.now() + 300_000);
  await loadAgain();
  old.free();
  await letGo(page);
  await expect.poll(() => nameOf(page), TAKES_OVER).toBe('Four');

  // It does not wait for one that cannot be installed.
  await page.clock.resume();
  await breaks();
  await host.deploy({ files: { 'new.js': '1' }, settings: { APP_NAME: 'Five' } });
  host.front.detour = (path) => (path.endsWith('/new.js') ? null : undefined);
  await page.clock.pauseAt(Date.now() + 600_000);
  const loaded = page.waitForEvent('load');
  await loadAgain();
  await loaded;

  // And nobody waits for ever where nothing arrives.
  await page.clock.resume();
  await breaks();
  host.front.isStuck = true;
  const patient = page.waitForEvent('load');
  await loadAgain();
  await patient;
  expect(await nameOf(page)).toBe('Four');
  await isBroken(); // the last time, before we forget why
  errors.splice(0);
});

test('SERVICE_WORKER=off from the start: the first page loads once', async ({ host, page }) => {
  await host.deploy({ settings: { SERVICE_WORKER: 'off' } });
  const loads = countLoads(page);
  await install(page);
  expect(await askForNext(page)).toBe('this');
  expect(loads()).toBe(1);
});

test('SERVICE_WORKER=off: everything comes from the server again, and what waits is still there', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  // Of somebody who is not signed in here now, so nothing sends it.
  const waiting = slabOf({ id: crypto.randomUUID(), sellerId: crypto.randomUUID() });
  await keepOn(page, [waiting]);
  await host.deploy({ settings: { APP_NAME: 'Two', SERVICE_WORKER: 'off' } });
  await lookAndTake(page);
  await expect.poll(() => nameOf(page), TAKES_OVER).toBe('Two');
  expect((await page.goto('/cards'))?.fromServiceWorker()).toBe(false);
  // Still registered: with it the address for the news of this phone would go.
  expect(await stateOf(page)).toMatchObject({ isRunning: true, names: [] });
  expect(await readEntries(page)).toEqual([waiting]);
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
  await loadIt(page);
  await expect.poll(() => nameOf(page)).toBe('Three');
  expect((await page.goto('/cards'))?.fromServiceWorker()).toBe(true);
  expect(await readEntries(page)).toEqual([waiting]);
});

test('at an address of before a phone forgets the app, and is led to the present address', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  expect((await page.goto('/cards'))?.fromServiceWorker()).toBe(true);
  // The same server under its other name.
  const present = host.front.url.replace('127.0.0.1', 'localhost');
  await host.deploy({
    settings: { APP_URL: present, API_URL: present, FORMER_APP_URLS: host.front.url },
  });
  const open = async () => {
    // The app may load itself again in the middle of it.
    await page.goto('/cards?q=vale', { timeout: 5_000 }).catch(() => {});
    return page.url();
  };
  await expect.poll(open, TAKES_OVER).toBe(`${present}/cards?q=vale`);
  await expect(page.getByRole('searchbox')).toBeVisible();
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
  await expect.poll(() => nameOf(page), TAKES_OVER).toBe('Two');

  // It refuses this one too, and there is none after it.
  await page.waitForLoadState();
  const loads = countLoads(page);
  const again = page.waitForResponse((answer) => answer.status() === 426);
  await page.reload();
  await again;
  await look(page);
  expect(loads()).toBe(1);
  expect(await nameOf(page)).toBe('Two');
});

test('the API refuses this version, and the browser has no service worker: the page loads once more', async ({
  host,
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => undefined });
  });
  await host.deploy({});
  await refuse(page, 'GET /v1/settings', { status: 426, code: 'update_required', times: 10 });
  // Not by the event "load": the refusal can come before it, and then the app does not wait for it.
  let pages = 0;
  page.on('request', (request) => (pages += request.isNavigationRequest() ? 1 : 0));
  let refusals = 0;
  page.on('response', (answer) => (refusals += answer.status() === 426 ? 1 : 0));
  await page.goto('/cards').catch(() => {});
  await expect.poll(() => refusals, TAKES_OVER).toBeGreaterThanOrEqual(2); // two pages, all from the server
  await page.waitForLoadState();
  await expect(page.locator('main')).toBeVisible();
  expect(pages).toBe(2);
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
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // the new page asks for the list, too
});
