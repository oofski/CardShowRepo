import { cp, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Page } from '@playwright/test';

import { type Front, startFront } from './front.ts';
import { expect, refuse, test as base } from './person.ts';
import { BUILT_APP, findPort, startWeb } from './web.ts';

// How a phone gets the app, keeps it and gets the next version. Each step is one that went wrong in a trial, or that
// nobody could take back: a phone with a broken app cannot be reached any more.

interface Release {
  settings?: Record<string, string>;
  /** More files, by their name in /_next/static/chunks. */
  files?: Record<string, string>;
}
interface Host {
  front: Front;
  /** Starts a version next to the one before, and gives its address. Nobody gets it yet. */
  build: (release: Release) => Promise<string>;
  /** From now on this version answers. */
  deploy: (release: Release) => Promise<void>;
}

const test = base.extend<{ host: Host; front: Front }>({
  front: async ({ payments }, use) => {
    const { apiUrl } = (
      JSON.parse(process.env['APP_SITES'] ?? '{}') as Record<string, { apiUrl: string }>
    )[payments] ?? { apiUrl: '' };
    const front = await startFront(apiUrl);
    await use(front);
    front.close();
  },
  world: async ({ world, front }, use) => use({ ...world, appUrl: front.url }),
  host: async ({ world, front }, use) => {
    const undo: (() => Promise<unknown>)[] = [];
    const build: Host['build'] = async ({ settings = {}, files = {} }) => {
      const root = await mkdtemp(join(tmpdir(), 'version-'));
      undo.push(() => rm(root, { recursive: true }));
      const folder = join(root, 'apps/web');
      await cp(BUILT_APP, folder, { recursive: true, dereference: true });
      await symlink(join(BUILT_APP, '../../node_modules'), join(root, 'node_modules'));
      for (const [name, text] of Object.entries(files)) {
        await writeFile(join(folder, '.next/static/chunks', name), text);
      }
      const web = await startWeb(
        await findPort(),
        { API_URL: front.url, AUTH_URL: world.authUrl, STORAGE_URL: world.storageUrl, ...settings },
        folder,
      );
      undo.push(web.stop);
      return web.url;
    };
    await use({
      front,
      build,
      deploy: async (release) => {
        front.app = await build(release);
      },
    });
    for (const step of undo.toReversed()) await step();
  },
});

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
  const page = await phone.switchOn('/inventory');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inventory');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inventory');
});

test('only the files of the app and its empty page are kept, and nothing that the API says', async ({
  host,
  page,
}) => {
  await host.deploy({ files: { 'later.wasm': 'large' } });
  await install(page);
  await expect(page.getByText('results')).toBeVisible();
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
  await page.getByRole('link', { name: 'Inventory' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inventory');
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
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill('jordan@example.com');
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(page);
  await expect(page.getByText('There is a new version.')).toBeVisible();
  await putAway(page);
  await expect(page.getByLabel('Email')).toHaveValue('jordan@example.com');

  await page.getByLabel('Email').fill('');
  await page.getByLabel('Email').blur();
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
  await next.goto('/inventory').catch(() => {});
  await expect(async () => {
    const button = next.getByRole('button', { name: 'Load it' });
    if (await button.isVisible()) await button.click({ timeout: 500 });
    await expect(next.locator('meta[content=Two]').first()).toBeAttached({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await expect(next.getByRole('heading', { level: 1 })).toHaveText('Inventory');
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
  await page.goto('/inventory').catch(() => {});
  await expect.poll(() => loads).toBe(2);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inventory');
  await look(page);
  expect(loads).toBe(2);
});

test('another tab brings the new version, and what is typed in this one stays', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await install(page);
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill('jordan@example.com');
  const other = await page.context().newPage();
  await other.goto('/cards');
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  await look(other);
  await other.getByRole('button', { name: 'Load it' }).click();
  await expect.poll(() => nameOf(other)).toBe('Two');
  await expect(page.getByLabel('Email')).toHaveValue('jordan@example.com');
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
  await page.goto('/inventory');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inventory');
  expect(await versionOf(page)).toBe(good);

  host.front.app = two;
  await look(page);
  await page.getByRole('button', { name: 'Load it' }).click();
  await expect.poll(() => nameOf(page)).toBe('Two');
  expect((await stateOf(page)).names).toHaveLength(1);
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
  await refuse(page, 'GET /v1/listings', { status: 426, code: 'update_required', times: 5 });
  await page.goto('/cards');
  await expect.poll(() => nameOf(page)).toBe('Two');
  // It refuses this one too, and there is none after it.
  const version = await versionOf(page);
  await expect(page.getByRole('alert')).toBeVisible();
  expect(await versionOf(page)).toBe(version);
});

test('an app that stays open asks for a new version once an hour', async ({ host, page }) => {
  await page.clock.install();
  await host.deploy({});
  await install(page);
  let asked = 0;
  host.front.detour = (path) => {
    if (path === '/sw.js') asked += 1;
    return undefined;
  };
  const comeBack = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.clock.fastForward('50:00');
  await comeBack();
  await page.clock.fastForward('15:00');
  await comeBack();
  await expect.poll(() => asked).toBe(1);
  await page.clock.fastForward('30:00');
  await comeBack();
  await look(page);
  expect(asked).toBe(2); // only by the last line
});
