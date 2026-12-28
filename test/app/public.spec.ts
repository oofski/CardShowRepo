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
  await people.addShow({
    name: `Later Show ${letters(7)}`,
    startsAt: new Date(Date.now() + 9 * 86_400_000),
  });
  return { seller, card, cardId, boxId, itemId, teaserId, showId: seller.showId };
}

const find = (person: Person, itemId: string): Promise<Answer<'GET /v1/listings/{itemId}'>> =>
  person.ask('GET /v1/listings/{itemId}', { path: { itemId } });

/** No script arrives until the test lets them through: the page is as the web server has made it. */
async function holdScripts(page: Page): Promise<() => void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(FILES, async (route) => {
    await promise;
    await route.continue().catch(() => {});
  });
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
      if (width === 0 || !element.checkVisibility() || element.closest('.sr') !== null) continue;
      const { color, fontSize, fontWeight, backgroundColor } = getComputedStyle(element);
      const what = isText ? node.textContent : (element.getAttribute('src') ?? element.innerHTML);
      const place = [x, y + scrollY, width, height].map(Math.round).join(' ');
      seen.push([place, what, color, fontSize, fontWeight, backgroundColor].join(' | '));
    }
    return seen;
  });
}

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

/** Everything that this phone asks the API for from now on. */
function requestsOf(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith('/v1/')) asked.push(`${request.method()} ${pathname}${search}`);
  });
  return asked;
}

for (const width of [390, 1_200])
  test(`nobody notices when the app takes over: ${width}`, async ({ people, page }) => {
    const { cardId, boxId, showId } = await fillHall(people);
    await page.setViewportSize({ width, height: 844 });
    // Who is at the show comes with the app, a moment later.
    await page.route('**/v1/shows/*/booths', () => {});
    const asked = requestsOf(page);
    for (const [name, path, ready, asks] of [
      ['card', `/cards/${cardId}`, 'button.heart', []],
      ['box', `/boxes/${boxId}`, 'button.heart', []],
      ['show', `/shows/${showId}`, 'button.heart-top', [`GET /v1/shows/${showId}/booths`]],
      ['shows', '/shows', 'button.heart-top', [expect.stringMatching(/shows\/[\w-]+\/booths$/)]],
    ] as const) {
      const letGo = await holdScripts(page);
      await page.goto(path, { waitUntil: 'commit' });
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const before = await lookAt(page);
      const title = await page.title();
      await check(page);
      await takePicture(page, `public-${name}-before`);
      asked.length = 0;
      const settings = page.waitForResponse('**/v1/settings');
      letGo();
      await expect(page.locator(ready).first()).toBeVisible();
      const after = await lookAt(page);
      await takePicture(page, `public-${name}-after`);
      // Only below the copies the app has something more, which it loads when somebody opens it.
      const isMore = (line: string) => name === 'card' && line.includes('| Sold prices |');
      expect(
        after.filter((line) => !isMore(line)),
        name,
      ).toEqual(before);
      // All other questions of a new page go out together with this one, so there are none.
      await settings;
      expect(asked.toSorted(), name).toEqual(['GET /v1/settings', ...asks]);
      expect(title).toMatch(/ · Dealt Cards$/);
      await expect(page).toHaveTitle(title);
      const moved = await page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            let sum = 0;
            new PerformanceObserver((list) => {
              // Of each entry the browser says how much of the page has moved. The types do not know it.
              for (const entry of list.getEntries())
                sum += (entry as unknown as { value: number }).value;
            }).observe({ type: 'layout-shift', buffered: true });
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(sum)));
          }),
      );
      expect(moved, name).toBeLessThan(0.02);
      await page.unroute(FILES);
    }
  });

test('they fit on a small phone and with large text before the app is there', async ({
  people,
  page,
}) => {
  const { cardId, boxId, showId } = await fillHall(people);
  await holdScripts(page);
  for (const path of [`/cards/${cardId}`, `/boxes/${boxId}`, `/shows/${showId}`, '/shows']) {
    await page.goto(path, { waitUntil: 'commit' });
    await lookAt(page);
    for (const [width, text] of [
      [320, 100],
      [390, 200],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate((percent) => {
        document.documentElement.style.fontSize = `${percent}%`;
      }, text);
      await check(page);
      await takePicture(page, `public-${path.split('/')[1]}-${path.split('/').length}-${text}`);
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
  const { html } = await readPage(request, path);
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
  resolve();
  await expect(page.locator('button.heart').first()).toBeVisible();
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
    const startsAt = new Date(evening.getTime() + 20 * 86_400_000);
    const next = new Date(startsAt.getTime() + 86_400_000);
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
    for (const [path, ready] of [
      [`/shows/${showId}`, 'button.heart-top'],
      [`/cards/${cardId}`, 'button.heart'],
    ] as const) {
      const letGo = await holdScripts(page);
      await page.goto(path, { waitUntil: 'commit' });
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
      await page.unroute(FILES);
    }
  });
});

test('each says what it is to whoever runs no script, and nothing that is only true today', async ({
  people,
  request,
  world,
}) => {
  const { card, cardId, boxId, itemId, teaserId, showId } = await fillHall(people);
  const { appUrl, storageUrl } = world;
  const icon = `${appUrl}/icons/icon-512.png`;
  const photo = expect.stringMatching(
    new RegExp(`^${storageUrl}/object/sign/.*/1-large\\.webp\\?token=`),
  );
  const spoken = `${card.player}, 2001 Upper Deck Golf #${card.cardNumber}, Gold Border`;

  const copies = await readPage(request, `/cards/${cardId}`);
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

  const box = await readPage(request, `/boxes/${boxId}`);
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

  const show = await readPage(request, `/shows/${showId}`);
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
  expect(show.words).toContain('Sellers who use this app 1 table');

  // The web server can still have the list from before these shows.
  await expect
    .poll(async () => (await readPage(request, '/shows')).words)
    .toMatch(/Booths .* Open its cards .* Other shows .*Later Show/);
  const shows = await readPage(request, '/shows');
  expect(shows).toMatchObject({
    status: 200,
    title: 'Card shows and their tables · Dealt Cards',
    description: 'The next card shows, when they open, and which cards are there.',
    canonical: `${appUrl}/shows`,
  });
  for (const { html } of [copies, box, show, shows]) expect(html.match(/<h1/g)).toHaveLength(1);

  // The page of one copy is that of the app. Only whoever gets its link in a chat sees what it is about.
  const item = await readPage(request, `/items/${itemId}`);
  expect(item).toMatchObject({
    status: 200,
    title: `${spoken}, PSA 10 · Dealt Cards`,
    description: 'Photos, price and where to see it.',
    canonical: `${appUrl}/items/${itemId}`,
    robots: 'noindex',
    preview: [`${spoken}, PSA 10`, 'Photos, price and where to see it.', photo],
  });
  expect(item.html).not.toContain('<h1');
  expect(await readPage(request, `/items/${teaserId}`)).toMatchObject({
    description: 'Coming soon.',
    robots: 'noindex',
  });
});

test('nothing in them says who sells, what it has cost, or what somebody has not published', async ({
  people,
  request,
  world,
}) => {
  const name = `Seller ${letters()}`;
  const seller = await people.addSeller({ displayName: name, table: '214' });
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
  const paths = [`/cards/${card?.id}`, `/shows/${seller.showId}`, '/shows', `/items/${item.id}`];
  for (const path of [...paths, `/items/${teaser.id}`]) {
    const { status, html } = await readPage(request, path);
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
  const page = await readPage(request, `/cards/${card?.id}`);
  expect(page.words).toContain('2 copies');
  expect(page.words).toContain('Coming soon');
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
    const { html, words } = await readPage(request, `/cards/${card?.id}`);
    expect(words).toContain('Ships');
    expect(findSecrets(html, [bidder.handle, 'Jordan Lee', bidder.id, seller.handle])).toEqual([]);
    await page.goto(`/cards/${card?.id}`);
    await expect(page.getByText(`Jordan Lee @${bidder.handle}`)).toBeVisible();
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
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths');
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
  const letGo = await holdScripts(page);
  await page.goto(path, { waitUntil: 'commit' });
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
  const paths = [
    ...[sold, hidden, down, suspended].map(({ id }) => `/items/${id}`),
    ...cards.map((id) => `/cards/${id}`),
    ...['items', 'cards', 'boxes', 'shows'].flatMap((folder) => [
      `/${folder}/${nobody}`,
      `/${folder}/${nobody.slice(0, -1)}`,
      `/${folder}/an-id`,
      `/${folder}/${nobody}'`,
    ]),
  ];
  const [nothing, ...others] = await Promise.all(paths.map((path) => readPage(request, path)));
  expect(nothing).toMatchObject({ status: 404, title: 'Dealt Cards', robots: 'noindex' });
  expect(nothing?.canonical).toBeUndefined();
  for (const [index, { html: _, ...one }] of others.entries()) {
    expect({ ...one, html: nothing?.html }, paths[index + 1]).toEqual(nothing);
  }

  // The page of its card stays as long as the API has it, and no search engine shows a page without a copy.
  const empty = await readPage(request, soldCard);
  expect(empty).toMatchObject({ status: 200, robots: 'noindex' });
  expect(empty.words).toContain('Nobody has one for sale at the moment.');

  for (const [path, words] of [
    [`/items/${sold.id}`, 'This card is not for sale any more.'],
    [soldCard, 'Nobody has one for sale at the moment.'],
    [`/cards/${cards[0]}`, 'Nobody shows this at the moment.'],
    ['/cards/an-id', 'Nobody shows this at the moment.'],
    [`/shows/${nobody}`, 'We do not find this show.'],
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
    expect(await readPage(request, from), from).toMatchObject({ status: 308, location: to });
  }
  await page.goto(`/cards/${first}`);
  await expect(page).toHaveURL(`/cards/${last}`);
  await expect(page.getByText('3 copies')).toBeVisible();

  // One grade of it is no page of its own.
  const { canonical, html } = await readPage(request, `/cards/${last}?grader=PSA&grade=10`);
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
  expect((await readPage(request, path)).status).toBe(200);
  expect((await readPage(request, `/items/${id}`)).status).toBe(200);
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
    const half = await readPage(request, `/cards/${cardId}`, ROBOT);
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
      startsAt: new Date(Date.now() - 9 * 86_400_000),
      endsAt: new Date(Date.now() - 8 * 86_400_000),
    });
    const hidden = await people.addItem(seller, { visibility: 'private' });
    const sold = await people.addItem(seller);
    const soldCard = (await find(seller, sold.id)).card?.id;
    await seller.ask('POST /v1/items/{itemId}/mark-sold', {
      path: { itemId: sold.id },
      body: { clientId: crypto.randomUUID(), priceCents: 40_000, showId },
    });
    const all = [`/cards/${cardId}`, `/boxes/${boxId}`, `/shows/${showId}`, '/shows'];
    const never = [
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
        const { robots, canonical } = await readPage(request, url + path, ROBOT);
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
        expect(others.filter((path) => /^\/(?:cards|boxes)\//.test(path))).toEqual([
          ...list.cards.map((id) => `/cards/${id}`),
          ...list.boxes.map((id) => `/boxes/${id}`),
        ]);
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
