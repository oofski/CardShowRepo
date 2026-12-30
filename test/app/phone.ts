// What happens to a phone at a show, for the tests in here. person.ts puts people in front of it.
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FakePhone } from '@app/providers/testing';
import AxeBuilder from '@axe-core/playwright';
import { type BrowserContext, type BrowserType, expect, type Page } from '@playwright/test';

import type { Routes } from '../../apps/web/src/api/schema.ts';
import type { Site } from './web.ts';

/** What no finger can hit, and what does not fit on the page. */
export const measure = (page: Page) =>
  page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>('a, button, input, select, textarea')];
    const small = all.filter((one) => {
      // Of these the whole line is what a finger hits.
      const target = one.closest('.choice, .switch') ?? one;
      const { width, height } = target.getBoundingClientRect();
      const isInText =
        getComputedStyle(one).display === 'inline' &&
        one.parentElement?.textContent !== one.textContent;
      return width > 0 && !isInText && (width < 43.9 || height < 43.9);
    });
    const title = document.querySelector<HTMLElement>('.top .title, .top .search');
    const letter = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    return {
      // Not innerWidth: a phone zooms out until all is in view, and that grows with it.
      tooWide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      small: small.map((one) => one.outerHTML.slice(0, 120)),
      isTitleWhole: !title?.textContent || title.offsetWidth >= 6 * letter,
    };
  });

/** The website hides what is too wide for the window, so the page itself does not get wider and measure() finds nothing. */
const findCutOff = (page: Page) =>
  page.evaluate(() => {
    const { clientWidth } = document.documentElement;
    const texts = '.site :is(h1, h2, h3, p, a, li, dt, dd, button)';
    return Array.from(document.querySelectorAll<HTMLElement>(texts))
      .filter((one) => {
        if (one.closest('.strip, .sr') || getComputedStyle(one).display === 'inline') return false;
        const { right } = one.getBoundingClientRect();
        return one.scrollWidth > one.clientWidth + 1 || right > clientWidth + 1;
      })
      .map((one) => one.outerHTML.slice(0, 120));
  });

/**
 * Fails when the page breaks a rule of WCAG 2.2 AA that a program can see, when no finger can hit something, or when the
 * page does not fit on the phone.
 */
export async function check(page: Page): Promise<void> {
  // A sheet that comes up is still half transparent. What turns goes on for ever.
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter(({ effect }) => effect?.getComputedTiming().iterations !== Infinity)
        .map(({ finished }) => finished),
    ),
  );
  expect(await measure(page)).toEqual({ tooWide: 0, small: [], isTitleWhole: true });
  expect(await findCutOff(page)).toEqual([]);
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    // It counts what a bar covers at the moment as too small. measure() is stricter.
    .disableRules('target-size')
    .analyze();
  expect(
    violations.map(({ id, help, nodes }) => ({ id, help, where: nodes.map(({ html }) => html) })),
  ).toEqual([]);
}

/** For a person to look at. CI keeps them: test-results/pictures/cards-390.png. */
export async function takePicture(page: Page, name: string): Promise<void> {
  // For each picture Playwright gives Safari a style of its own, and our policy refuses it.
  if (page.context().browser()?.browserType().name() === 'webkit') return;
  await page.evaluate(() => document.fonts.ready);
  const { width } = page.viewportSize() ?? { width: 0 };
  await page.screenshot({
    path: `test-results/pictures/${name}-${width}.png`,
    animations: 'disabled',
  });
}

/**
 * A refusal of the API, a lost connection, and a service worker whose script did not arrive because of it. And Safari does
 * not know how a page can ask for the room above the keyboard.
 */
export const isNormalDay = (text: string): boolean =>
  text.startsWith('Failed to load resource:') ||
  text === 'An unknown error occurred when fetching the script.' ||
  text === 'Viewport argument key "interactive-widget" not recognized and ignored.';

/**
 * What Safari says about each request that was still on its way when the page was loaded again. It uses the same words
 * when a server does not let the page read an answer. But then the page has nothing to show, and the test fails there.
 * Chromium has a sentence of its own for that, and runs all of these tests too.
 */
const isCutOff = (text: string): boolean =>
  /^(?:\w+: )?Fetch API cannot load \S+ due to access control checks\./.test(text) ||
  // The same for the script of the service worker. The app catches it, and asks again with the next page.
  /^Cannot load https?: ?\/+\S+\/sw\.js due to access control checks\.$/.test(text);

/**
 * Writes down every error in the console, also a breach of our policy, and every request that goes to somebody else. The
 * browser also calls a refusal of the API an error, and so it does with a connection that a test has cut. Both belong to
 * a normal day.
 */
export function watch(context: BrowserContext, site: Site, errors: string[]): void {
  const { appUrl, apiUrl, authUrl, storageUrl } = site;
  const known = [appUrl, apiUrl, authUrl, storageUrl].map((url) => new URL(url).origin);
  context.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const isOurFile =
      message.location().url.startsWith(`${appUrl}/_next/`) && / status of \d/.test(text);
    if (!isNormalDay(text) || isOurFile) errors.push(`${text} (${message.location().url})`);
  });
  context.on('weberror', (error) => {
    // Safari leaves the stack empty for what it throws itself.
    const { name, message, stack } = error.error();
    const text = stack || `${name}: ${message}`;
    if (!isCutOff(text)) errors.push(text);
  });
  context.on('request', (request) => {
    const { protocol, origin, hostname } = new URL(request.url());
    // localhost is the second name of our own servers, for a test in which the app moves to another address.
    const isStandIn =
      ['js.stripe.com', 'localhost'].includes(hostname) || hostname.endsWith('.example.com');
    if (protocol.startsWith('http') && !known.includes(origin) && !isStandIn) {
      errors.push(`A request to ${origin}`);
    }
  });
}

/** No reception, for all tabs of this phone and for its service worker. */
export const cutConnection = (page: Page) => page.context().setOffline(true);
export const restoreConnection = (page: Page) => page.context().setOffline(false);

/**
 * The time of the phone stands still until page.clock.resume(), so that a slow machine is not too late for something for
 * which the app waits a few seconds. A page that loads something needs its time to show it.
 */
export const stopTime = async (page: Page): Promise<void> =>
  page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);

/**
 * For the end of a test. A request can still be on its way then, and what the test has put in its place finds nobody any
 * more. That is no mistake, and Playwright would say that the test has failed.
 */
const letGo = (context: BrowserContext) =>
  Promise.all(
    [context, ...context.pages()].map((place) => place.unrouteAll({ behavior: 'ignoreErrors' })),
  );
export async function putAway(context: BrowserContext): Promise<void> {
  if (context.isClosed()) return; // with the people of the test
  await letGo(context);
  await context.close();
}

/** The app is closed and opened again at the same address. What was only in its memory is gone. */
export async function reopen(page: Page): Promise<Page> {
  const [context, url] = [page.context(), page.url()];
  await page.close();
  const next = await context.newPage();
  await next.goto(url);
  return next;
}

/**
 * Where one of these texts stands on the phone: 'localStorage u:1:draft: 380'. Also in all databases, in all that the
 * service worker keeps, and on the page.
 */
export const findOnPhone = (page: Page, words: readonly string[]): Promise<string[]> =>
  page.evaluate(async (all) => {
    const places: [string, string][] = [
      ...Object.entries({ localStorage, sessionStorage }).flatMap(([storage, kept]) =>
        Object.entries(kept).map(([key, text]): [string, string] => [
          `${storage} ${key}`,
          `${key} ${String(text)}`,
        ]),
      ),
      ['cookies', document.cookie],
      ['the page', document.documentElement.outerHTML],
    ];
    const answer = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Not read'));
      });
    for (const { name = '' } of await indexedDB.databases()) {
      const database = await answer(indexedDB.open(name));
      for (const store of database.objectStoreNames) {
        const rows = await answer(database.transaction(store).objectStore(store).getAll());
        places.push([`${name}/${store}`, JSON.stringify(rows)]);
      }
      database.close();
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const kept = await cache.match(request);
        places.push([`cache: ${request.url}`, `${request.url} ${await kept?.text()}`]);
      }
    }
    return places.flatMap(([place, text]) =>
      all.filter((word) => text.includes(word)).map((word) => `${place}: ${word}`),
    );
  }, words);

type Route = keyof Routes;
/** Whether a request belongs to a route such as 'GET /v1/items/{itemId}'. */
function matcher(route: Route) {
  const [method = '', path = ''] = route.split(' ');
  const pattern = new RegExp(`^${path.replaceAll(/\{\w+\}/g, '[^/]+')}$`);
  return { method, matches: (url: URL) => pattern.test(url.pathname) };
}

/**
 * The next request of this kind reaches the API, and its answer never reaches the phone. `done` gives what the API has
 * answered, once it has done its work.
 */
export async function loseAnswer(page: Page, route: Route): Promise<{ done: Promise<unknown> }> {
  const { method, matches } = matcher(route);
  const { promise: done, resolve } = Promise.withResolvers<unknown>();
  let isOver = false;
  await page.context().route(matches, async (request) => {
    if (isOver || request.request().method() !== method) return request.fallback();
    isOver = true;
    const answer = await request.fetch();
    resolve(await answer.json().catch(() => null));
    return request.abort('connectionreset');
  });
  return { done };
}

/** The API refuses the next requests of this kind, as many as `times`. They never reach it. */
export async function refuse(
  page: Page,
  route: Route,
  {
    status,
    code = status === 429 ? 'rate_limited' : 'unavailable',
    retryAfter,
    times = 1,
  }: { status: number; code?: string; retryAfter?: number; times?: number },
): Promise<void> {
  const { method, matches } = matcher(route);
  let left = times;
  await page.context().route(matches, async (request) => {
    if (left === 0 || request.request().method() !== method) return request.fallback();
    left -= 1;
    const error = { code, message: 'Refused by the test', requestId: 'req-test' };
    return request.fulfill({
      status,
      headers: {
        'access-control-allow-origin': new URL(page.url()).origin,
        'access-control-expose-headers': 'date, retry-after, x-request-id',
        ...(retryAfter !== undefined && { 'retry-after': String(retryAfter) }),
      },
      json: { error },
    });
  });
}

/** An answer that no version of the API gives, to everything that this phone asks for. It breaks a screen. */
export const talkNonsense = (page: Page) =>
  page.route('**/v1/**', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': new URL(page.url()).origin },
      json: { displayName: 'Marcus Vale $380' },
    }),
  );

/**
 * News while the app is closed, as the server of the browser gives it to the phone. Only in Chromium, and only a
 * realPhone() shows it. Right after its start the browser can lose one, so send it until it is there.
 */
export async function push(page: Page, data: string): Promise<void> {
  const devtools = await page.context().newCDPSession(page);
  const { promise, resolve } = Promise.withResolvers<{
    registrationId: string;
    scopeURL: string;
  }>();
  devtools.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    if (registrations[0] !== undefined) resolve(registrations[0]);
  });
  await devtools.send('ServiceWorker.enable');
  const { registrationId, scopeURL } = await promise;
  const { origin } = new URL(scopeURL);
  await devtools.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data });
}

/** Tells the stand-in for the servers of the browsers what to do, or asks what it has seen (host.ts). */
export async function askStandIn<T>({ controlUrl }: Site, name: string): Promise<T> {
  const answer = await fetch(controlUrl, {
    method: 'POST',
    body: JSON.stringify({ name, args: [] }),
  });
  return ((await answer.json()) as { result: T }).result;
}
/** What our worker has sent to this phone. */
export const messagesTo = async (site: Site, { endpoint }: Pick<FakePhone, 'endpoint'>) =>
  (await askStandIn<FakePhone[]>(site, 'phones')).find((phone) => phone.endpoint === endpoint)
    ?.messages as { notification: { title: string; navigate: string } }[];

export interface RealPhone {
  /** Of the app that is open now. */
  page: () => Page;
  /** The battery is empty: the browser is gone at once, whatever it was doing. */
  switchOff: () => Promise<void>;
  /** All that was on its disk is there again. */
  switchOn: (path: string) => Promise<Page>;
}

/**
 * A browser of its own with a disk of its own. For what has to survive that somebody switches the phone off. It costs a
 * second, so most tests take the browser that they share.
 */
export async function buyPhone(
  browser: BrowserType,
  prepare: (context: BrowserContext) => Promise<void>,
): Promise<RealPhone & { throwAway: () => Promise<void> }> {
  const disk = await mkdtemp(join(tmpdir(), 'phone-'));
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  const switchOff = async () => {
    if (context === undefined) return;
    const closed = context.waitForEvent('close');
    // Its own name is the only thing that tells it from other browsers on this machine.
    spawnSync('pkill', ['-9', '-f', `user-data-dir=${disk}`]);
    await closed;
    context = undefined;
  };
  return {
    page: () => {
      if (page === undefined) throw new Error('Switch the phone on first');
      return page;
    },
    switchOff,
    switchOn: async (path) => {
      // The whole browser, because the small one that the other tests use shows no notifications.
      const channel = browser.name() === 'chromium' ? { channel: 'chromium' } : {};
      context = await browser.launchPersistentContext(disk, channel);
      await prepare(context);
      page = context.pages()[0] ?? (await context.newPage());
      await page.goto(path);
      return page;
    },
    throwAway: async () => {
      if (context !== undefined) await letGo(context);
      await switchOff();
      await rm(disk, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
