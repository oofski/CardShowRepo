import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { findSecrets } from '@app/db/testing';
import type { APIRequestContext, Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import { LAWYERS_TEXT, test as hosted } from './front.ts';
import {
  check,
  cutConnection,
  expect,
  letters,
  type People,
  type Person,
  takePicture,
  test,
  type World,
} from './person.ts';

// The pages of cards, boxes and shows as somebody finds them from outside: with their text from the web server, before
// any script runs. The app then takes over, and nobody should notice.

// Once the app is on the phone, it opens every address from there. So these phones never keep it.
test.use({ serviceWorkers: 'block' });

const FILES = '**/_next/static/**/*.js';
const DAY = 86_400_000;

/** One card in several copies, a box, and a show with more shows after it. */
async function fillHall(people: People) {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const cardOf = (player: string) => ({
    sport: 'golf' as const,
    brand: 'Upper Deck',
    year: '2001',
    setName: 'Golf',
    parallel: 'Gold Border',
    cardNumber: letters(8),
    player,
    isRookie: true,
    isAutograph: true,
  });
  const card = cardOf(`Tiger ${letters()}`);
  const add = async (body: object, visibility: 'live' | 'teaser' = 'live', hasPhoto = true) => {
    const { id } = await seller.ask('POST /v1/items', {
      body: { sellerId: seller.sellerId, ships: false, ...body },
    });
    if (hasPhoto) await people.addPhoto(id);
    await seller.ask('POST /v1/items/bulk', {
      body: { sellerId: seller.sellerId, itemIds: [id], visibility },
    });
    return id;
  };
  const slab = (grade: string, certNumber: string) => ({
    grader: 'PSA' as const,
    grade,
    certNumber,
  });
  const itemId = await add({ card, slab: slab('10', '88440701'), priceCents: 128_999_950 });
  await add({ card, slab: slab('9', '88440702'), serial: '12/99', priceCents: 25_000 });
  await add({ card, priceCents: null }, 'live', false);
  const teaserId = await add({ card, priceCents: 77_700 }, 'teaser');
  const boxItemId = await add({
    sealedProduct: {
      sport: 'golf',
      brand: 'Upper Deck',
      year: '2001',
      boxType: 'hobby_box',
      name: `Golf ${letters()}`,
      upc: undefined,
    },
    priceCents: 9_900,
  });
  const cardId = (await find(seller, itemId)).card?.id ?? '';
  const boxId = (await find(seller, boxItemId)).sealedProduct?.id ?? '';
  const later = `Later Show ${letters(7)}`;
  await people.addShow({ name: later, startsAt: new Date(Date.now() + 9 * DAY) });
  return { seller, card, cardId, boxId, itemId, teaserId, showId: seller.showId, later };
}

/** Somebody without a shop who shows two cards. One of them has no picture. */
async function showCollection(people: People): Promise<Person> {
  const person = await people.addPerson({ displayName: 'Casey Fox' });
  for (const player of ['Theo Marsh', 'Marcus Vale']) {
    const { id } = await person.ask('POST /v1/me/collection', {
      body: {
        card: { sport: 'golf', brand: 'Upper Deck', year: '2001', setName: 'Golf', player },
        slab: { grader: 'PSA', grade: '9', certNumber: '87654321' },
        serial: '4/25',
      },
    });
    if (player === 'Theo Marsh') continue;
    for (const side of ['front', 'back'] as const) await people.addPhoto(id, side);
  }
  await person.ask('POST /v1/me/collection/show');
  return person;
}

const find = (person: Person, itemId: string): Promise<Answer<'GET /v1/listings/{itemId}'>> =>
  person.ask('GET /v1/listings/{itemId}', { path: { itemId } });

/**
 * Opens a page as the web server has made it: no script arrives until the test lets them through. `text`: what it has once
 * all answers are in it. The web server waits only 0.6 seconds for one, and this machine can have much to do.
 */
async function openBare(page: Page, path: string, text: string): Promise<() => void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(FILES, async (route) => {
    await promise;
    await route.continue().catch(() => {});
  });
  await expect(async () => {
    await page.goto(path, { waitUntil: 'commit' });
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 2_000 });
  }).toPass();
  return resolve;
}

/** Every word and picture that somebody sees, with its place and its look. */
async function lookAt(page: Page): Promise<string[]> {
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].every(
      ({ sheet }) => sheet !== null,
    ),
  );
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() => {
    const seen: string[] = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const isText = node.nodeType === Node.TEXT_NODE;
      const element = isText ? node.parentElement : (node as Element);
      const isPicture = element?.matches('img, svg.icon');
      if (element === null || (isText ? node.textContent?.trim() === '' : !isPicture)) continue;
      const range = document.createRange();
      range.selectNode(node);
      const { x, y, width, height } = range.getBoundingClientRect();
      const isSeen = element.checkVisibility({ visibilityProperty: true });
      if (width === 0 || !isSeen || element.closest('.sr') !== null) continue;
      const { color, fontSize, fontWeight, backgroundColor } = getComputedStyle(element);
      const what = isText ? node.textContent : (element.getAttribute('src') ?? element.innerHTML);
      const place = [x, y + scrollY, width, height].map(Math.round).join(' ');
      seen.push([place, what, color, fontSize, fontWeight, backgroundColor].join(' | '));
    }
    return seen;
  });
}

/** The top and the height of each block, to 2 pixels. A jump is a line more or less. */
const lookAtBlocks = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('main *'))
      .filter((element) => getComputedStyle(element).display !== 'inline')
      .map((element) => {
        const { y, height } = element.getBoundingClientRect();
        return { tag: element.tagName, top: y + scrollY, height };
      }),
  );

/** What a page says before any script runs: its first bytes, and the text of its body without the data for the app. */
async function readPage(request: APIRequestContext, path: string, userAgent = 'Mozilla/5.0') {
  const answer = await request.get(path, { headers: { 'user-agent': userAgent }, maxRedirects: 0 });
  const html = await answer.text();
  const [head = ''] = html.split('</head>');
  const metas = new Map(
    Array.from(head.matchAll(/<meta (?:name|property)="([^"]*)" content="([^"]*)"/g), (found) => [
      found[1],
      found[2]?.replaceAll('&amp;', '&'),
    ]),
  );
  return {
    status: answer.status(),
    location: answer.headers()['location'],
    html,
    title: /<title>([^<]*)</.exec(head)?.[1],
    description: metas.get('description'),
    robots: metas.get('robots'),
    canonical: /<link rel="canonical" href="([^"]*)"/.exec(head)?.[1],
    preview: [metas.get('og:title'), metas.get('og:description'), metas.get('og:image')],
    words: html
      .slice(head.length)
      .replaceAll(/<script[^>]*>.*?<\/script>/gs, '')
      .replaceAll(/<[^>]*>/g, ' ')
      .replaceAll(/\s+/g, ' '),
  };
}
const ROBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

/** The same, once it has this text: see openBare(). */
async function readWhole(
  request: APIRequestContext,
  path: string,
  text: string,
  userAgent?: string,
) {
  let found = await readPage(request, path, userAgent);
  await expect
    .poll(async () => {
      found = await readPage(request, path, userAgent);
      return found.html;
    })
    .toContain(text);
  return found;
}

/** Everything that this phone asks the API for from now on. */
function requestsOf(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith('/v1/')) asked.push(`${request.method()} ${pathname}${search}`);
  });
  return asked;
}

const TOO_LONG = 'This takes long. The Wi-Fi may be full.';
/** Lets the 8 seconds pass after which a page that waits for its scripts says so. */
async function waitLong(page: Page): Promise<void> {
  await expect(page.getByText(TOO_LONG)).toBeHidden();
  await page.evaluate(() => {
    for (const animation of document.querySelector('.late')?.getAnimations() ?? [])
      animation.finish();
  });
  await expect(page.getByText(TOO_LONG)).toBeVisible();
}

/** What a search engine may show of a page for weeks. */
const readSnippet = (page: Page) =>
  page.evaluate(() => {
    const body = document.body.cloneNode(true) as HTMLElement;
    for (const one of body.querySelectorAll('script, [data-nosnippet]')) one.remove();
    return body.textContent;
  });
const ONLY_TODAY = /\$\d|\d cop(?:y|ies)|\d booths?|takes long/;

for (const width of [390, 1_200])
  test(`nobody notices when the app takes over: ${width}`, async ({ people, page }) => {
    const { cardId, boxId, showId, later } = await fillHall(people);
    const { handle } = await showCollection(people);
    await page.setViewportSize({ width, height: 844 });
    // Who is at the show comes with the app, a moment later.
    await page.route('**/v1/shows/*/booths', () => {});
    const asked = requestsOf(page);
    const booths = expect.stringMatching(/^GET \/v1\/shows\/[\w-]+\/booths$/);
    for (const [name, path, text, ready, asks] of [
      ['card', `/cards/${cardId}`, '4 copies', 'button.heart', []],
      ['box', `/boxes/${boxId}`, '1 copy', 'button.heart', []],
      ['collection', `/collections/${handle}`, 'Theo Marsh', 'main button', []],
      // Before the page of one: the app then remembers that somebody is there, and shows it first.
      ['shows', '/shows', later, 'button.heart-top', [booths]],
      ['show', `/shows/${showId}`, later, 'button.heart-top', [booths]],
    ] as const) {
      const letGo = await openBare(page, path, text);
      // When another test has a show at the same time, the page asks at which one somebody is. It has no button that comes with
      // the app, and nothing to ask about one of them.
      const isSeveral = name === 'shows' && (await page.locator('.show-which').count()) > 0;
      const before = await lookAt(page);
      const title = await page.title();
      await waitLong(page);
      expect(await readSnippet(page), name).not.toMatch(ONLY_TODAY);
      await check(page);
      await takePicture(page, `public-${name}-before`);
      asked.length = 0;
      const settings = page.waitForResponse('**/v1/settings');
      const start = await page.evaluate(() => performance.now());
      letGo();
      // The app asks for its settings once it has drawn the page.
      if (isSeveral) await settings;
      else await expect(page.locator(ready).first()).toBeVisible();
      const after = await lookAt(page);
      await takePicture(page, `public-${name}-after`);
      // Only below the copies the app has something more, which it loads when somebody opens it.
      const isMore = (line: string) => name === 'card' && line.includes('| Sold prices |');
      expect(
        after.filter((line) => !isMore(line)),
        name,
      ).toEqual(before);
      expect(await readSnippet(page), name).not.toMatch(ONLY_TODAY);
      // All other questions of a new page go out together with this one, so there are none.
      await settings;
      expect(asked.toSorted(), name).toEqual(['GET /v1/settings', ...(isSeveral ? [] : asks)]);
      expect(title).toMatch(/ · Dealt Cards$/);
      await expect(page).toHaveTitle(title);
      const moved = await page.evaluate(
        (since) =>
          new Promise<number>((resolve) => {
            let sum = 0;
            new PerformanceObserver((list) => {
              // Of each entry the browser says how much of the page has moved. The types do not know it.
              for (const entry of list.getEntries())
                if (entry.startTime >= since) sum += (entry as unknown as { value: number }).value;
            }).observe({ type: 'layout-shift', buffered: true });
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(sum)));
          }),
        start,
      );
      expect(moved, name).toBeLessThan(0.02);
    }
  });

for (const width of [390, 1_200])
  test(`nothing moves when the typeface comes late: ${width}`, async ({ people, page }) => {
    const { cardId, showId } = await fillHall(people);
    await page.setViewportSize({ width, height: 844 });
    // Letters of a very different width, whatever this computer has: one with Hanken or Arial would hide a jump.
    await page.route('**/*.css', async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replaceAll(
        /system-ui|sans-serif|["']?Hanken Stand-in["']?/g,
        'serif',
      );
      await route.fulfill({ response, body });
    });
    let letGo = () => {};
    await page.route('**/*.woff2', async (route) => {
      await new Promise<void>((resolve) => (letGo = resolve));
      await route.continue().catch(() => {});
    });
    for (const path of [`/cards/${cardId}`, `/shows/${showId}`]) {
      await openBare(page, path, path.startsWith('/cards') ? '4 copies' : 'After that');
      // The first answer of the server asks for them already, before any style is read.
      const { link = '' } = (await page.request.get(path)).headers();
      expect(link).toMatch(/<[^>]*hanken-grotesk-latin-wght[^>]*\.woff2>; rel=preload; as="font"/);
      await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe('loading');
      // For a tenth of a second the browser waits for them and shows no text yet.
      await page.waitForTimeout(300);
      const before = await lookAtBlocks(page);
      letGo();
      await page.evaluate(() => document.fonts.ready);
      const after = await lookAtBlocks(page);
      expect(after.length, path).toBe(before.length);
      const moved = after.filter(
        ({ top, height }, index) =>
          Math.abs(top - (before[index]?.top ?? 0)) > 2 ||
          Math.abs(height - (before[index]?.height ?? 0)) > 2,
      );
      expect(moved, path).toEqual([]);
    }
  });

test('they fit on a small phone and with large text before the app is there', async ({
  people,
  page,
}) => {
  const { cardId, boxId, showId, later } = await fillHall(people);
  const { handle } = await showCollection(people);
  for (const [path, text] of [
    [`/collections/${handle}`, 'Theo Marsh'],
    [`/cards/${cardId}`, '4 copies'],
    [`/boxes/${boxId}`, '1 copy'],
    [`/shows/${showId}`, later],
    ['/shows', later],
  ] as const) {
    await openBare(page, path, text);
    await lookAt(page);
    await waitLong(page);
    for (const [width, size] of [
      [320, 100],
      [390, 200],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate((percent) => {
        document.documentElement.style.fontSize = `${percent}%`;
      }, size);
      await check(page);
      await takePicture(page, `public-${path.split('/')[1]}-${path.split('/').length}-${size}`);
      // It covers neither the button or the tabs below it, nor the end of the page for whoever has gone down there.
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      const [end, help, below] = await Promise.all([
        // What stands at the thumb while a show is on is no end of the page: it stays in view, as the tabs do.
        page.locator('main a:not(.show-dock *)').last().boundingBox(),
        page.locator('.late').boundingBox(),
        page
          .locator('.has-bar > .bar, .show-dock, .frame:not(.has-bar, :has(.show-dock)) > .tabs')
          .boundingBox(),
      ]);
      if (end === null || help === null || below === null) throw new Error('One is not there');
      expect(end.y + end.height).toBeLessThanOrEqual(help.y);
      expect(help.y + help.height).toBeLessThanOrEqual(below.y);
    }
  }
});

test('the text stays while the screen of the app is on its way', async ({
  people,
  page,
  request,
}) => {
  const { cardId } = await fillHall(people);
  await page.clock.install();
  // Everything arrives but what the page does not name itself: the app asks for that once it runs.
  const path = `/cards/${cardId}`;
  const { html } = await readWhole(request, path, '4 copies');
  const { promise, resolve } = Promise.withResolvers<void>();
  let isAsked = false;
  await page.route(FILES, async (route) => {
    if (!html.includes(`src="${new URL(route.request().url()).pathname}"`)) {
      isAsked = true;
      await promise;
    }
    await route.continue().catch(() => {});
  });
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await expect.poll(() => isAsked).toBe(true);
  const before = await lookAt(page);
  await page.clock.runFor(5_000);
  expect(await lookAt(page)).toEqual(before);
  await expect(page.getByText('4 copies')).toBeVisible();
  await waitLong(page);
  resolve();
  await expect(page.locator('button.heart').first()).toBeVisible();
  await expect(page.getByText(TOO_LONG)).toHaveCount(0);
});

test('when scripts get lost its text stays, and there is a way on', async ({
  people,
  page,
  errors,
}) => {
  const { cardId, showId } = await fillHall(people);
  for (const [path, ready] of [
    [`/cards/${cardId}`, 'button.heart'],
    [`/shows/${showId}`, 'button.heart-top'],
  ] as const) {
    await page.route(FILES, (route) => route.abort('connectionreset'));
    await page.goto(path);
    await expect(page.getByText(TOO_LONG)).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.unroute(FILES);
    await page.getByRole('link', { name: 'Load again' }).click();
    await expect(page.locator(ready).first()).toBeVisible();
    await expect(page).toHaveURL(path);
  }
  errors.splice(0); // the browser says that the scripts got lost
});

/** Hours of a show where it is noon now, so that it is open today whenever this test runs. */
function noonPlace(): string {
  const hours = 12 - new Date().getUTCHours();
  return `Etc/GMT${hours > 0 ? '-' : '+'}${Math.abs(hours)}`; // the name counts the other way round
}

for (const [wrong, days] of [
  ['a day ahead', 1],
  ['two days behind', -2],
] as const)
  test(`a phone whose clock is ${wrong} says the same as the web server`, async ({
    people,
    openPhone,
  }) => {
    const showId = await people.addShow({ timeZone: noonPlace() });
    const seller = await people.addSeller({ showId, table: '214' });
    const { id } = await people.addItem(seller);
    const cardId = (await find(seller, id)).card?.id;
    for (const [path, text, ready] of [
      [`/shows/${showId}`, 'Open today', 'button.heart-top'],
      [`/cards/${cardId}`, 'Booth 214', 'button.heart'],
    ] as const) {
      // Each time one that has never heard the time of the API, and does not hear it now.
      const phone = await (await openPhone()).newPage();
      await phone.clock.install({ time: Date.now() + days * DAY });
      await phone.route('**/v1/**', () => {});
      const letGo = await openBare(phone, path, text);
      const before = await lookAt(phone);
      letGo();
      await expect(phone.locator(ready).first()).toBeVisible();
      const after = await lookAt(phone);
      expect(after.filter((line) => !line.includes('| Sold prices |'))).toEqual(before);
    }
  });

test.describe('on a phone far away, in another language', () => {
  test.use({ timezoneId: 'Asia/Tokyo', locale: 'de-DE' });
  test('a show has the same days and hours before and after, and React finds no difference', async ({
    people,
    page,
  }) => {
    // Ten in the evening there. In Tokyo that is the next day.
    const evening = new Date();
    evening.setUTCHours(8, 0, 0, 0);
    const startsAt = new Date(evening.getTime() + 20 * DAY);
    const next = new Date(startsAt.getTime() + DAY);
    const hours = (at: Date) => ({
      opensAt: at.toISOString(),
      closesAt: new Date(at.getTime() + 3_600_000).toISOString(),
    });
    const showId = await people.addShow({
      timeZone: 'Pacific/Honolulu',
      city: 'Honolulu',
      region: 'HI',
      startsAt,
      endsAt: new Date(next.getTime() + 3_600_000),
      days: [hours(startsAt), hours(next)],
    });
    const seller = await people.addSeller({ showId, table: '7' });
    const { id } = await people.addItem(seller);
    const cardId = (await find(seller, id)).card?.id;
    await page.route('**/v1/shows/*/booths', () => {});
    for (const [path, text, ready] of [
      [`/shows/${showId}`, 'Who’s coming', 'button.heart-top'],
      [`/cards/${cardId}`, '1 copy', 'button.heart'],
    ] as const) {
      const letGo = await openBare(page, path, text);
      const before = await lookAt(page);
      letGo();
      await expect(page.locator(ready).first()).toBeVisible();
      const after = await lookAt(page);
      expect(after.filter((line) => !line.includes('| Sold prices |'))).toEqual(before);
      const day = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Pacific/Honolulu',
        month: 'short',
        day: 'numeric',
      }).format(startsAt);
      expect(after.join('\n')).toContain(day);
    }
  });
});

test('each says what it is to whoever runs no script, and nothing that is only true today', async ({
  people,
  request,
  world,
}) => {
  const { card, cardId, boxId, itemId, teaserId, showId, later } = await fillHall(people);
  const { appUrl, storageUrl } = world;
  const icon = `${appUrl}/icons/icon-512.png`;
  const photo = expect.stringMatching(
    new RegExp(`^${storageUrl}/object/sign/.*/1-large\\.webp\\?token=`),
  );
  const spoken = `${card.player}, 2001 Upper Deck Golf #${card.cardNumber}, Gold Border`;

  const copies = await readWhole(request, `/cards/${cardId}`, '4 copies');
  const about = `Copies of ${spoken} that sellers have now, with photos, grades and where to find them.`;
  expect(copies).toMatchObject({
    status: 200,
    title: `${spoken} · Dealt Cards`,
    description: about,
    canonical: `${appUrl}/cards/${cardId}`,
    preview: [spoken, about, photo],
  });
  for (const words of ['RC', 'All (4)', 'PSA 10 (1)', 'Raw (2)', '4 copies', '$1,289,999.50']) {
    expect(copies.words).toContain(words);
  }

  const box = await readWhole(request, `/boxes/${boxId}`, '1 copy');
  expect(box).toMatchObject({
    status: 200,
    title: expect.stringMatching(/^Upper Deck Golf \w+, 2001 · Hobby box · Dealt Cards$/),
    description: expect.stringMatching(
      /^Sealed: Upper Deck Golf \w+, 2001 · Hobby box\. Copies that/,
    ),
    canonical: `${appUrl}/boxes/${boxId}`,
  });
  expect(box.words).toContain('1 copy');
  expect(box.words).not.toContain('Tell me when');

  const show = await readWhole(request, `/shows/${showId}`, 'All booths');
  expect(show).toMatchObject({
    status: 200,
    title: expect.stringMatching(
      /^Card Show \w+, Dallas, TX, \w{3} \d+(?: to .*)?, \d{4} · Dealt Cards$/,
    ),
    description: expect.stringMatching(
      /^Convention Center, Dallas, TX\. \w{3}, \w{3} \d+, \d+:\d\d [AP]M to \d+:\d\d [AP]M\. See which cards are there before you go\.$/,
    ),
    canonical: `${appUrl}/shows/${showId}`,
    preview: [expect.any(String), expect.any(String), icon],
  });
  expect(show.words).toMatch(/ All booths .* When and where .* Convention Center /);

  // The web server can still have the list from before these shows.
  const shows = await readWhole(request, '/shows', later);
  // The booths of the one that is on. When another test has one at the same time, it asks at which one somebody is.
  expect(shows.words).toMatch(
    / (?:Open until .* All booths See all cards|Which show are you at\? .*, open until) .* After that Later Show/,
  );
  expect(shows).toMatchObject({
    status: 200,
    title: 'Card shows and their booths · Dealt Cards',
    description: 'The next card shows, when they open, and which cards are there.',
    canonical: `${appUrl}/shows`,
  });
  for (const { html } of [copies, box, show, shows]) expect(html.match(/<h1/g)).toHaveLength(1);

  // The page of one copy is that of the app. Only whoever gets its link in a chat sees what it is about.
  const item = await readWhole(request, `/items/${itemId}`, spoken);
  expect(item).toMatchObject({
    status: 200,
    title: `${spoken}, PSA 10 · Dealt Cards`,
    description: 'Photos, price and where to see it.',
    canonical: `${appUrl}/items/${itemId}`,
    robots: 'noindex',
    preview: [`${spoken}, PSA 10`, 'Photos, price and where to see it.', photo],
  });
  expect(item.html).not.toContain('<h1');
  expect(await readWhole(request, `/items/${teaserId}`, spoken)).toMatchObject({
    description: 'Coming soon.',
    robots: 'noindex',
  });

  // A show that does not take place, and one that has.
  const cancelled = await people.addShow({ cancelledAt: new Date() });
  const over = await people.addShow({
    startsAt: new Date(Date.now() - 9 * DAY),
    endsAt: new Date(Date.now() - 8 * DAY),
  });
  for (const [id, words] of [
    [cancelled, 'This show is cancelled.'],
    [over, 'This show is over.'],
  ] as const) {
    const closed = await readWhole(request, `/shows/${id}`, words);
    expect(closed).toMatchObject({ status: 200, description: words });
    expect(closed.words).toContain(words);
    expect(closed.words).not.toMatch(/See all cards|All booths/);
  }
});

test('nothing in them says who sells, what it has cost, or what somebody has not published', async ({
  people,
  request,
  world,
}) => {
  const name = `Seller ${letters()}`;
  const showName = `Card Show ${letters()}`;
  const showId = await people.addShow({ name: showName });
  const seller = await people.addSeller({ displayName: name, table: '214', showId });
  const item = await people.addItem(seller, {
    costCents: 7_654_321,
    priceCents: 42_000,
    slab: { grader: 'PSA', certNumber: '87654321', grade: '10' },
  });
  const { card } = await find(seller, item.id);
  const teaser = await people.addItem(seller, { visibility: 'teaser', priceCents: 1_357_900 });
  const hidden = await people.addItem(seller, { visibility: 'private', priceCents: 2_468_000 });
  // Copies of the same card, so that its page could show them.
  await world.query('update app.items set card_id = $2 where id = any($1)', [
    [teaser.id, hidden.id],
    card?.id,
  ]);
  const words = [name, seller.handle, seller.id, seller.sellerId, seller.email, hidden.id];
  const numbers = ['7654321', '76,543.21', '76543.21', '87654321', '1357900', '13,579', '2468000'];
  const secrets = [...words, ...numbers, '24,680'];
  for (const [path, text] of [
    [`/cards/${card?.id}`, '2 copies'],
    [`/shows/${showId}`, 'All booths'],
    ['/shows', showName],
    [`/items/${item.id}`, item.player],
    [`/items/${teaser.id}`, 'Coming soon.'],
  ] as const) {
    const { status, html } = await readWhole(request, path, text);
    expect(status, path).toBe(200);
    expect(findSecrets(html, secrets), path).toEqual([]);
  }
  // They are easy to find: the API says some of them to everybody, and all of them to the seller.
  const all = JSON.stringify([
    await seller.ask('GET /v1/items', { query: { sellerId: seller.sellerId } }),
    await seller.ask('GET /v1/me', {}),
  ]);
  expect(
    findSecrets(all, ['7654321', '87654321', '1357900', '2468000', seller.email]),
  ).toHaveLength(5);
  expect((await readWhole(request, `/cards/${card?.id}`, '2 copies')).words).toContain(
    'Coming soon',
  );
});

test.describe('with payments on', () => {
  test.use({ payments: 'on' });
  test('who bids is not in the page, and comes with the app', async ({
    people,
    page,
    request,
    world,
  }) => {
    const seller = await people.addSeller();
    await people.allowPayouts(seller);
    const item = await people.addItem(seller, { ships: true, hasPhoto: true });
    const { card } = await find(seller, item.id);
    const bidder = await people.addBuyer();
    const { paymentMethods } = await bidder.ask('GET /v1/me/payment-methods');
    await bidder.ask('POST /v1/bids', {
      body: {
        cardId: card?.id ?? '',
        slab: { grader: 'PSA', grade: '10' },
        amountCents: 36_000,
        isAnonymous: false,
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    await world.query(
      `update app.bids set created_at = now() - interval '2 hours' where buyer_id = $1`,
      [bidder.id],
    );
    const { html } = await readWhole(request, `/cards/${card?.id}`, 'Ships');
    const secrets = [bidder.handle, 'Jordan Lee', bidder.id, seller.handle, '36000'];
    expect(findSecrets(html, secrets)).toEqual([]);

    // Until the app has asked for itself it says nothing about bids, and not that this one has no name.
    const { promise, resolve } = Promise.withResolvers<void>();
    await page.route('**/v1/cards/*/market', async (route) => {
      await promise;
      await route.continue().catch(() => {});
    });
    await page.goto(`/cards/${card?.id}`);
    await expect(page.getByRole('link', { name: 'What was sold lately' })).toBeVisible();
    await expect(page.getByText('1 copy')).toBeVisible();
    await expect(page.getByText(/Anonymous|Bids|No bids/)).toHaveCount(0);
    resolve();
    await expect(page.getByText(`Jordan Lee @${bidder.handle}`)).toBeVisible();
    await expect(page.getByText('$360')).toBeVisible();
    expect(await readSnippet(page)).not.toMatch(/\$\d|Jordan/);
  });
});

/** The API has other copies for whoever is signed in, so that a test can tell whose answer is on the page. */
const answerPeople = (page: Page) =>
  page.context().route('**/v1/listings?*', async (route) => {
    if ((await route.request().allHeaders())['authorization'] === undefined)
      return route.fallback();
    const response = await route.fetch();
    const list = (await response.json()) as Answer<'GET /v1/listings'>;
    const json = { ...list, listings: [], total: { count: 0, isMore: false } };
    return route.fulfill({ response, json });
  });

test('whoever is signed in sees their own answers, and never those of a stranger', async ({
  people,
  page,
  openPhone,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const path = `/cards/${(await find(seller, id)).card?.id}`;
  const buyer = await people.addPerson();
  const THEIRS = 'Nobody has one for sale at the moment.';

  // On a phone where they are signed in, the page still comes as for a stranger.
  const phone = await (await openPhone(await buyer.signIn())).newPage();
  await answerPeople(phone);
  await phone.goto(path);
  await expect(phone.getByText(THEIRS)).toBeVisible();

  // A stranger. Then somebody signs in on another page of the same browser.
  await answerPeople(page);
  await page.goto(path);
  await expect(page.locator('button.heart')).toBeVisible();
  await expect(page.getByText('1 copy')).toBeVisible();
  const session = JSON.stringify(await buyer.signIn());
  const second = await page.context().newPage();
  await second.goto('/cards');
  await second.evaluate((text) => localStorage.setItem('session', text), session);
  await expect(page.getByText(THEIRS)).toBeVisible();
  await expect(page.getByText('1 copy')).toBeHidden();

  // To the shows and back, still as this person.
  await page.goto('/shows');
  await expect(page.locator('main .show')).toBeVisible();
  await page.goBack();
  await expect(page.getByText(THEIRS)).toBeVisible();

  // After the sign-out it is again what a stranger sees.
  await second.evaluate(() => localStorage.removeItem('session'));
  await expect(page).toHaveURL('/cards');
  await page.goto(path);
  await expect(page.locator('button.heart')).toBeVisible();
  await expect(page.getByText('1 copy')).toBeVisible();
});

test('who signs in from a card comes back to it, and sees it as this person', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const cardId = (await find(seller, id)).card?.id;
  const path = `/cards/${cardId}`;
  // Before the app is there it is a link, and leads to the same place.
  const letGo = await openBare(page, path, '1 copy');
  const wish = page.getByRole('link', { name: 'Tell me when one is for sale' });
  await expect(wish).toHaveAttribute('href', `/sign-in?next=${encodeURIComponent(path)}`);
  letGo();
  await page.getByRole('button', { name: 'Tell me when one is for sale' }).click();
  await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent(path)}`);
  await expect(page).toHaveTitle('Sign in · Dealt Cards');

  const asked = requestsOf(page);
  const buyer = await people.addPerson();
  const session = JSON.stringify(await buyer.signIn());
  await page.evaluate((text) => {
    localStorage.setItem('session', text);
    // As another tab of this phone says it.
    dispatchEvent(new StorageEvent('storage', { key: 'session', newValue: text }));
  }, session);
  await expect(page).toHaveURL(path);
  await expect(page.getByText('1 copy')).toBeVisible();
  expect(asked).toContain(`GET /v1/cards/${cardId}/market`);
  expect(asked).toContain(`GET /v1/listings?cardId=${cardId}&limit=24`);
});

test('Back after the page has loaded again asks no web server, and what is typed then stays', async ({
  people,
}) => {
  const { id } = await people.addItem(await people.addSeller());
  const page = await (await people.addPerson()).open(`/items/${id}`);
  await page.getByRole('link', { name: 'Others like this one' }).click();
  await expect(page).toHaveURL(/\/cards\//);
  await expect(page.getByText('1 copy')).toBeVisible();
  await page.reload();
  await expect(page.locator('button.heart')).toBeVisible();
  // Next would ask for a page of its own, and begin the app anew when the answer comes. In a full hall that takes a while.
  const { promise: mayArrive, resolve: arrive } = Promise.withResolvers<void>();
  const asked: string[] = [];
  await page.route(/\/(items|cards)\/[^/]+$/, async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith('/v1/')) {
      asked.push(url.pathname);
      await mayArrive;
    }
    await route.fallback();
  });

  await page.goBack();
  await expect(page).toHaveURL(`/items/${id}`);
  await page.getByRole('button', { name: 'Make offer' }).click();
  const field = page.getByLabel('Your offer');
  await field.fill('385');
  arrive();
  await page.waitForLoadState('networkidle');
  await expect(field).toHaveValue('385');
  // Nor do the next steps from there.
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('link', { name: 'Others like this one' }).click();
  await expect(page.getByText('1 copy')).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('link', { name: 'All cards' }).click();
  await page.getByRole('link', { name: 'Search them' }).click();
  const search = page.getByRole('searchbox');
  await search.fill('Nothing like this');
  await search.press('Enter');
  await expect(page).toHaveURL(/q=/);
  await search.fill('What they type next');
  await page.waitForLoadState('networkidle');
  await expect(search).toHaveValue('What they type next');
  expect(asked).toEqual([]);
});

test.describe('with the app on the phone', () => {
  test.use({ serviceWorkers: 'allow' });
  test('after a first visit by a card it opens without reception', async ({ people, page }) => {
    const { cardId } = await fillHall(people);
    await page.goto(`/cards/${cardId}`);
    await expect(page.getByText('4 copies')).toBeVisible();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    const kept = () => page.evaluate(() => localStorage.getItem('settings'));
    await expect.poll(kept).toContain('"onlinePayments":false');
    await cutConnection(page);
    await page.goto('/cards');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
    await expect(page.getByText('No connection.').first()).toBeVisible();
  });
});

test('what is not there is the same for everybody, whatever has become of it', async ({
  people,
  page,
  request,
  world,
}) => {
  const seller = await people.addSeller();
  const other = await people.addSeller();
  const admin = await people.addAdmin();
  const [sold, hidden, down, suspended] = [
    await people.addItem(seller),
    await people.addItem(seller, { visibility: 'private' }),
    await people.addItem(seller),
    await people.addItem(other),
  ];
  const cardOf = async (id: string, owner: Person) =>
    (await owner.ask('GET /v1/items/{itemId}', { path: { itemId: id } })).card?.id;
  const soldCard = `/cards/${await cardOf(sold.id, seller)}`;
  const cards = [
    await cardOf(hidden.id, seller),
    await cardOf(down.id, seller),
    await cardOf(suspended.id, other),
  ];
  await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId: sold.id },
    body: { clientId: crypto.randomUUID(), priceCents: 40_000, showId: seller.showId },
  });
  await admin.ask('POST /v1/admin/items/{itemId}/removal', {
    path: { itemId: down.id },
    body: { reason: 'fake', note: 'The label is not real.' },
  });
  await world.query(`update app.users set status = 'suspended' where id = $1`, [other.id]);
  const nobody = '0f8fad5b-d9cb-469f-a165-70867728950e';
  // Somebody who keeps it for themselves, somebody who is locked out, and names that nobody has or can have.
  const [quiet, locked] = [await showCollection(people), await showCollection(people)];
  await quiet.ask('POST /v1/me/collection/hide');
  await world.query(`update app.users set status = 'suspended' where id = $1`, [locked.id]);
  const paths = [
    ...[quiet.handle, locked.handle, seller.handle, 'nobody_here', 'a', nobody].map(
      (handle) => `/collections/${handle}`,
    ),
    ...[sold, hidden, down, suspended].map(({ id }) => `/items/${id}`),
    ...cards.map((id) => `/cards/${id}`),
    ...['items', 'cards', 'boxes', 'shows'].flatMap((folder) => [
      `/${folder}/${nobody}`,
      `/${folder}/${nobody.slice(0, -1)}`,
      `/${folder}/an-id`,
      `/${folder}/${nobody}'`,
    ]),
  ];
  const nothing = { status: 404, title: 'Dealt Cards', robots: 'noindex', canonical: undefined };
  let last: object = {};
  for (const path of paths) {
    // As in openBare(): without an answer in time it would be today's frame.
    await expect(async () => {
      const { html: _, ...one } = await readPage(request, path);
      expect(one, path).toMatchObject({ ...nothing, ...last });
      last = one;
    }).toPass();
  }

  // The page of its card stays as long as the API has it, and no search engine shows a page without a copy.
  const empty = await readWhole(request, soldCard, 'Nobody has one');
  expect(empty).toMatchObject({ status: 200, robots: 'noindex' });
  expect(empty.words).toContain('Nobody has one for sale at the moment.');

  for (const [path, words] of [
    [`/items/${sold.id}`, 'This card is not for sale any more.'],
    [soldCard, 'Nobody has one for sale at the moment.'],
    [`/cards/${cards[0]}`, 'Nobody shows this at the moment.'],
    ['/cards/an-id', 'Nobody shows this at the moment.'],
    [`/shows/${nobody}`, 'We do not find this show.'],
    [`/collections/${quiet.handle}`, 'There is no collection here.'],
    [`/collections/${nobody}`, 'There is no collection here.'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByText(words)).toBeVisible();
    await check(page);
  }
});

test('there is one address for a card, also after it was joined twice', async ({
  people,
  page,
  request,
}) => {
  const seller = await people.addSeller();
  const admin = await people.addAdmin();
  const ids: string[] = [];
  for (const _card of [1, 2, 3]) {
    const { id } = await people.addItem(seller);
    ids.push((await find(seller, id)).card?.id ?? '');
  }
  const [first = '', second = '', last = ''] = ids;
  for (const [from, to] of [
    [first, second],
    [second, last],
  ] as const) {
    await admin.ask('POST /v1/admin/cards/{cardId}/join', {
      path: { cardId: from },
      body: { intoCardId: to, oldNameExists: false },
    });
  }
  const query = '?grader=PSA&grade=10&q=a%26b&q=2';
  for (const [from, to] of [
    [`/cards/${first}`, `/cards/${last}`],
    [`/cards/${second}`, `/cards/${last}`],
    [`/cards/${first}${query}`, `/cards/${last}${query}`],
    [`/cards/${last.toUpperCase()}`, `/cards/${last}`],
    [`/shows/${seller.showId.toUpperCase()}`, `/shows/${seller.showId}`],
  ] as const) {
    await expect(async () => {
      expect(await readPage(request, from), from).toMatchObject({ status: 308, location: to });
    }).toPass();
  }
  await page.goto(`/cards/${first}`);
  await expect(page).toHaveURL(`/cards/${last}`);
  await expect(page.getByText('3 copies')).toBeVisible();

  // One grade of it is no page of its own.
  const { canonical, html } = await readWhole(
    request,
    `/cards/${last}?grader=PSA&grade=10`,
    'canonical',
  );
  expect(canonical).toMatch(new RegExp(`/cards/${last}$`));
  expect(html).not.toContain('<h1');
  await page.goto(`/cards/${last}?grader=PSA&grade=10`);
  await expect(page.getByText('3 copies from $420')).toBeVisible();
});

test('a card that is taken down is gone from its page within a few seconds', async ({
  people,
  request,
}) => {
  const seller = await people.addSeller();
  const admin = await people.addAdmin();
  const { id } = await people.addItem(seller);
  const path = `/cards/${(await find(seller, id)).card?.id}`;
  await readWhole(request, path, '1 copy');
  await readWhole(request, `/items/${id}`, 'canonical');
  await admin.ask('POST /v1/admin/items/{itemId}/removal', {
    path: { itemId: id },
    body: { reason: 'fake', note: 'The label is not real.' },
  });
  // The web server keeps an answer for 5 seconds.
  for (const one of [path, `/items/${id}`]) {
    await expect.poll(async () => (await readPage(request, one)).status).toBe(404);
  }
});

/** Stands in the place of the API and does what a test wants. */
async function startApi(answer: (path: string, response: ServerResponse) => void) {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? '');
    answer(request.url ?? '', response);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const stop = () => {
    server.closeAllConnections();
    server.close();
  };
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked, stop };
}

hosted(
  'without an answer of the API people get the frame of the app, and a robot comes again',
  async ({ host, people, page, request, world }) => {
    const { cardId, boxId, itemId, showId } = await fillHall(people);
    const paths = [
      `/cards/${cardId}`,
      `/boxes/${boxId}`,
      `/shows/${showId}`,
      '/shows',
      `/items/${itemId}`,
    ];
    const { url: stuck, stop } = await startApi(() => {});
    const { url: stopped, stop: end } = await startApi(() => {});
    end();
    const settings = { SEARCH_ENGINES: 'on', WEBSITE: 'open' };
    for (const api of [stopped, stuck]) {
      await host.deploy({ settings }); // it has never asked the API
      host.front.detour = (path) => (path.startsWith('/v1/') ? api : undefined);
      for (const path of paths) {
        const [shell, person, robot] = [
          await readPage(request, '/shell'),
          await readPage(request, path),
          await readPage(request, path, ROBOT),
        ];
        expect(person, path).toMatchObject({ status: 200, words: shell.words });
        expect(person.html).not.toContain('<h1');
        expect(robot.status, path).toBe(500);
      }
    }
    // It is back, and the same address has its page again. The server asks for it once in 5 seconds.
    host.front.detour = () => undefined;
    await expect
      .poll(async () => (await readPage(request, paths[0] ?? '', ROBOT)).status)
      .toBe(200);
    // Only the list of the copies does not come: the rest of the page is there, and the app asks for the list.
    await host.deploy({ settings });
    host.front.detour = (path) => (path.startsWith('/v1/listings?') ? stuck : undefined);
    const half = await readWhole(request, `/cards/${cardId}`, 'canonical', ROBOT);
    expect(half).toMatchObject({ status: 200, robots: undefined });
    expect(half.words).toContain('PSA 10 (1)');
    expect(half.words).not.toContain('copies');
    await page.goto(`/cards/${cardId}`);
    await expect(page.getByText('PSA 10 (1)')).toBeVisible();
    await expect(page.locator('.shapes')).toBeVisible();
    stop();
    host.front.detour = () => undefined;
    await page.reload();
    await expect(page.getByText('4 copies')).toBeVisible();
    expect(world.appUrl).toBe(host.front.url);
  },
);

hosted(
  'title and page agree when the first request fails and the next one works',
  async ({ host, people, request, world }) => {
    const { cardId } = await fillHall(people);
    const good = await (await fetch(`${world.apiUrl}/v1/cards/${cardId}/market`)).text();
    for (const folder of ['cards', 'shows']) {
      const id = crypto.randomUUID();
      let markets = 0;
      const api = await startApi((path, response) => {
        const isMain = path.endsWith(`/${id}/market`) || path.endsWith(`/${id}`);
        if (isMain) markets += 1;
        if (isMain && markets === 1) response.writeHead(500).end();
        else
          response
            .writeHead(200, { 'content-type': 'application/json' })
            .end(good.replaceAll(cardId, id));
      });
      await host.deploy({ settings: { API_URL: api.url } });
      const { html, title } = await readPage(request, `/${folder}/${id}`);
      expect(markets, folder).toBe(1);
      expect([title, html.includes('<h1')], folder).toEqual(['Dealt Cards', false]);
      api.stop();
    }
  },
);

hosted(
  'the list of shows begins with one that takes place, before and after the app is there',
  async ({ host, people, page, request, world }) => {
    const showId = await people.addShow({ startsAt: new Date(Date.now() + 9 * DAY) });
    const show = (await (await fetch(`${world.apiUrl}/v1/shows/${showId}`)).json()) as object;
    const next = { ...show, name: 'Plano Card Show' };
    const cancelled = { ...show, id: crypto.randomUUID(), name: 'Irving Show', isCancelled: true };
    let shows: object[] = [cancelled, next];
    const api = await startApi((_, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ shows, next: null }));
    });
    host.front.detour = (path) => (path === '/v1/shows' ? api.url : undefined);
    for (const [list, name] of [
      [[cancelled, next], 'Plano Card Show'],
      [[cancelled], 'Irving Show'],
    ] as const) {
      shows = [...list];
      await host.deploy({}); // the one before still has the other list
      const { html } = await readWhole(request, '/shows', name);
      expect(/<h1[^>]*>([^<]*)/.exec(html)?.[1]).toBe(name);
      await page.goto('/shows');
      await expect(page.locator('button.heart-top')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
    }
    api.stop();
  },
);

/** The addresses of the sitemap, without that of the website. */
async function readSitemap(request: APIRequestContext, url: string, appUrl: string) {
  const answer = await request.get(`${url}/sitemap.xml`);
  const text = await answer.text();
  if (answer.status() !== 200) return answer.status();
  expect(answer.headers()['content-type']).toBe('application/xml; charset=utf-8');
  // Whoever packs it does that for each reader anew. This phone would take it packed.
  expect(answer.headers()['content-encoding']).toBeUndefined();
  expect(text).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="[^"]+">\n/);
  const found = Array.from(
    text.matchAll(/<url><loc>([^<]*)<\/loc><\/url>\n/g),
    ([, loc]) => loc ?? '',
  );
  expect(found.every((loc) => loc.startsWith(`${appUrl}/`))).toBe(true);
  return found.map((loc) => loc.slice(appUrl.length));
}

/** What the API lists, page by page. */
async function listShows({ apiUrl }: World): Promise<string[]> {
  const found: string[] = [];
  for (let after = ''; ;) {
    const answer = await fetch(`${apiUrl}/v1/shows${after}`);
    const { shows, next } = (await answer.json()) as Answer<'GET /v1/shows'>;
    found.push(...shows.map(({ id }) => id));
    if (next === null) return found;
    after = `?after=${next}`;
  }
}

const WEBSITE = ['/', '/for-sellers', '/for-buyers', '/pricing'];
hosted(
  'only what may be found is in the sitemap, and only that says so',
  async ({ host, people, request, world }) => {
    const { cardId, boxId, itemId, showId, seller } = await fillHall(people);
    // A show that is over, and a card whose last copy was sold.
    const over = await people.addShow({
      startsAt: new Date(Date.now() - 9 * DAY),
      endsAt: new Date(Date.now() - 8 * DAY),
    });
    const hidden = await people.addItem(seller, { visibility: 'private' });
    const sold = await people.addItem(seller);
    const soldCard = (await find(seller, sold.id)).card?.id;
    await seller.ask('POST /v1/items/{itemId}/mark-sold', {
      path: { itemId: sold.id },
      body: { clientId: crypto.randomUUID(), priceCents: 40_000, showId },
    });
    const { handle } = await showCollection(people);
    const quiet = await showCollection(people);
    await quiet.ask('POST /v1/me/collection/hide');
    const all = [
      `/cards/${cardId}`,
      `/boxes/${boxId}`,
      `/collections/${handle}`,
      `/shows/${showId}`,
      '/shows',
    ];
    const never = [
      `/collections/${quiet.handle}`,
      '/collection',
      `/items/${itemId}`,
      `/shows/${over}`,
      '/cards',
      `/cards/${soldCard}`,
      `/sellers/${seller.handle}`,
      '/sold',
    ];
    const appUrl = 'https://cards.example.com';
    const legal = { 'terms/2026-02-01.md': LAWYERS_TEXT, 'privacy/2999-01-01.md': LAWYERS_TEXT };
    for (const [SEARCH_ENGINES, website] of [
      ['off', 'coming-soon'],
      ['off', 'open'],
      ['on', 'coming-soon'],
      ['on', 'open'],
    ] as const) {
      const state = `${SEARCH_ENGINES}, ${website}`;
      await host.deploy({ settings: { SEARCH_ENGINES, WEBSITE: website, APP_URL: appUrl }, legal });
      const { url } = host.front;
      const mayBeFound = SEARCH_ENGINES === 'on' && website === 'open';
      for (const path of all) {
        const { robots, canonical } = await readWhole(request, url + path, 'canonical', ROBOT);
        expect(robots, `${state}: ${path}`).toBe(mayBeFound ? undefined : 'noindex');
        expect(canonical).toBe(appUrl + path);
      }
      for (const path of never) {
        expect((await readPage(request, url + path)).robots, `${state}: ${path}`).toBe('noindex');
      }
      const found = await readSitemap(request, url, appUrl);
      if (SEARCH_ENGINES === 'off') {
        expect(found, state).toBe(404);
      } else if (website === 'coming-soon') {
        expect(found, state).toEqual([...WEBSITE, '/waitlist', '/terms']);
      } else {
        const list = (await (
          await fetch(`${world.apiUrl}/v1/sitemap`)
        ).json()) as Answer<'GET /v1/sitemap'>;
        const shows = await listShows(world);
        // Other tests add shows and end them at the same moment.
        const [start, others] = [WEBSITE.concat('/sign-up', '/terms', '/shows'), found as string[]];
        expect(others.slice(0, start.length)).toEqual(start);
        expect(others).toContain(`/shows/${showId}`);
        expect(others).not.toContain(`/shows/${over}`);
        expect(shows).toContain(showId);
        expect(others.filter((path) => /^\/(?:cards|boxes|collections)\//.test(path))).toEqual([
          ...list.cards.map((id) => `/cards/${id}`),
          ...list.boxes.map((id) => `/boxes/${id}`),
          ...list.collections.map((name) => `/collections/${name}`),
        ]);
        // The API makes its list once in ten minutes, so this one can be from before the collection.
        expect(others).not.toContain(`/collections/${quiet.handle}`);
        expect(others.join()).not.toContain(hidden.id);
        // Whoever only wants to know whether it is there.
        const head = await request.head(`${url}/sitemap.xml`);
        expect([head.status(), await head.text()]).toEqual([200, '']);
      }
    }
    // Without an answer of the API they keep the list that they have.
    await host.deploy({ settings: { SEARCH_ENGINES: 'on', WEBSITE: 'open' } });
    host.front.detour = (path) => (path.startsWith('/v1/') ? null : undefined);
    expect(await readSitemap(request, host.front.url, host.front.url)).toBe(503);
    host.front.detour = () => undefined;
    expect(await readSitemap(request, host.front.url, host.front.url)).toContain('/shows');
  },
);
