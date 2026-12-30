import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';

import type { Answer } from '../../apps/web/src/api/call.ts';
import { test as hosted } from './front.ts';
import { check, expect, letters, takePicture } from './person.ts';

// The pages of the website, in both of its states. What they say is in apps/web/test/site.test.ts.
hosted.describe.configure({ mode: 'parallel' });

/** Answers in place of the API at the addresses that front.detour() gives it. */
type StandIn = (answer: (path: string) => Promise<unknown>) => Promise<string>;

const test = hosted.extend<{ standIn: StandIn }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright wants to see which fixtures it needs: none
  standIn: async ({}, use) => {
    const servers: http.Server[] = [];
    await use(async (answer) => {
      const server = http.createServer((request, response) => {
        answer(request.url ?? '/').then(
          (data) => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify(data));
          },
          () => response.destroy(),
        );
      });
      servers.push(server.listen(0, '127.0.0.1'));
      await once(server, 'listening');
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  },
});

const read = async <T>(url: string) => (await (await fetch(url)).json()) as T;
/**
 * The web server waits 0.6 seconds for the API and then does without it. On a busy machine that can be too short, so this
 * loads the page until something is there.
 */
const openWith = (page: Page, path: string, sign: Locator) =>
  expect(async () => {
    await page.goto(path);
    await expect(sign).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
const PAGES = ['/', '/for-sellers', '/for-buyers', '/pricing'];
const pagesOf = (website: string) => (website === 'open' ? [...PAGES, '/sign-up'] : PAGES);
/** Nobody listens there. */
const NO_API = 'http://127.0.0.1:9';
const WHILE = [
  { website: 'coming-soon', payments: 'off', isApiThere: true },
  { website: 'coming-soon', payments: 'off', isApiThere: false },
  { website: 'open', payments: 'off', isApiThere: true },
  { website: 'open', payments: 'on', isApiThere: true },
  { website: 'open', payments: 'off', isApiThere: false },
] as const;

for (const { website, payments, isApiThere } of WHILE) {
  const name = `${website}, payments ${isApiThere ? payments : 'unknown'}`;
  test.describe(name, () => {
    test.use({ payments });

    // The browser of iPhones looks at what is online first.
    const tag = website === 'coming-soon' && isApiThere ? ' @iphone' : '';
    test(`every page fits, also with a long name and large text${tag}`, async ({
      host,
      page,
      people,
      standIn,
      world,
    }) => {
      test.setTimeout(180_000);
      const seller = await people.addSeller({ table: '1214-1216, near the door' });
      const ships = payments === 'on';
      if (ships) await people.allowPayouts(seller);
      const player = `Bartholomew Wolfeschlegelsteinhausen ${letters()}`;
      await people.addItem(seller, { player, hasPhoto: true, priceCents: 999_999_950, ships });
      const mine = await standIn(() =>
        read(`${world.apiUrl}/v1/listings?q=${encodeURIComponent(player)}`),
      );
      host.front.detour = (path) => (path.startsWith('/v1/listings?priced') ? mine : undefined);
      await host.deploy({
        settings: {
          WEBSITE: website,
          APP_NAME: 'Lone Star Sports Card Exchange',
          SUPPORT_EMAIL: 'help@lonestarsportscardexchange.com',
          ...(!isApiThere && { API_URL: NO_API }),
        },
      });
      for (const path of pagesOf(website)) {
        if (path === '/' && website === 'open' && isApiThere) {
          await openWith(page, path, page.getByText(player));
        } else await page.goto(path);
        await expect(page.locator('.site [style]')).toHaveCount(0); // our policy allows none
        for (const { width, text } of [
          { width: 390, text: 100 },
          { width: 320, text: 100 },
          { width: 1_200, text: 100 },
          { width: 390, text: 200 },
        ]) {
          await page.setViewportSize({ width, height: 844 });
          await page.evaluate((percent) => {
            document.documentElement.style.fontSize = `${percent}%`;
          }, text);
          await check(page);
          const isUsual = text === 100 && width !== 320;
          const state = name.replaceAll(/\W+/g, '-');
          if (isUsual) await takePicture(page, `site-${state}${path.replace('/', '-')}`);
        }
      }
    });

    test('a page can be read without its scripts, and tells a robot what it is', async ({
      host,
      browser,
      page,
      request,
    }) => {
      await host.deploy({
        settings: { WEBSITE: website, ...(!isApiThere && { API_URL: NO_API }) },
      });
      const { url } = host.front;
      const context = await browser.newContext({ baseURL: url, javaScriptEnabled: false });
      const still = await context.newPage();
      for (const path of pagesOf(website)) {
        const answer = await still.goto(path);
        expect(answer?.status()).toBe(200);
        await expect(still.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(still.getByRole('contentinfo')).toBeVisible();
        await expect(still).toHaveTitle(/Dealt Cards/);
        const content = (selector: string, what: string) =>
          still.locator(`head > ${selector}`).getAttribute(what);
        expect(await content('link[rel=canonical]', 'href')).toBe(url + (path === '/' ? '' : path));
        expect(await content('meta[name=robots]', 'content')).toBe('noindex'); // until somebody says so
        expect(await content('meta[name=description]', 'content')).toMatch(/^.{50,}\.$/);
        const picture = (await content('meta[property="og:image"]', 'content')) ?? '';
        expect(picture).toBe(`${url}/site/preview.jpg`);
        expect((await request.get(picture)).headers()).toMatchObject({
          'content-type': 'image/jpeg',
          'cache-control': 'public, max-age=3600',
        });
      }
      await context.close();
      // Only a picture that is there is no page.
      const gone = await request.get('/site/gone.jpg');
      expect(gone.status()).toBe(404);
      expect(gone.headers()['content-security-policy']).toContain("default-src 'none'");
      if (website !== 'open') expect((await page.goto('/sign-up'))?.status()).toBe(404);
    });
  });
}

/** How far something has jumped by itself, as a browser counts it. */
const shiftOf = (page: Page) =>
  page.evaluate(async () => {
    let sum = 0;
    const count = (entries: PerformanceEntryList) => {
      for (const entry of entries) sum += (entry as PerformanceEntry & { value: number }).value;
    };
    const watcher = new PerformanceObserver((list) => count(list.getEntries()));
    watcher.observe({ type: 'layout-shift', buffered: true });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    count(watcher.takeRecords());
    return sum;
  });

for (const website of ['coming-soon', 'open'] as const) {
  test(`nothing jumps while the letters and the pictures arrive: ${website}`, async ({
    host,
    page,
  }) => {
    test.setTimeout(120_000);
    await host.deploy({ settings: { WEBSITE: website } });
    let letters = Promise.withResolvers<void>();
    let pictures = Promise.withResolvers<void>();
    const sizes = new Map<string, number>();
    await page.route(/\.(?:woff2|avif|webp)$/, async (route) => {
      const url = route.request().url();
      await (url.endsWith('woff2') ? letters : pictures).promise;
      const answer = await route.fetch();
      sizes.set(url, (await answer.body()).length);
      await route.fulfill({ response: answer }).catch(() => {}); // the page is gone
    });
    const heights = () =>
      page
        .locator('picture')
        .evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().height)));
    for (const width of [390, 1_200]) {
      await page.setViewportSize({ width, height: 844 });
      for (const path of pagesOf(website)) {
        [letters, pictures] = [Promise.withResolvers(), Promise.withResolvers()];
        await page.goto(path, { waitUntil: 'domcontentloaded' });
        // The page is there with the letters of the phone, and has a place for each picture.
        const paint = 'first-contentful-paint';
        await expect
          .poll(() => page.evaluate((name) => performance.getEntriesByName(name).length, paint))
          .toBe(1);
        const before = await heights();
        letters.resolve();
        await page.evaluate(() => document.fonts.ready);
        expect(
          await page.evaluate(() => document.fonts.check('16px "Hanken Grotesk Variable"')),
        ).toBe(true);

        pictures.resolve();
        const findSeen = () =>
          page.evaluate(() =>
            Array.from(document.images)
              .filter((one) => one.getBoundingClientRect().top < innerHeight)
              .map((one) => one.currentSrc),
          );
        await expect.poll(async () => (await findSeen()).every((url) => sizes.has(url))).toBe(true);
        const seen = await findSeen();
        const weight = seen.reduce((sum, url) => sum + (sizes.get(url) ?? 0), 0);
        expect(seen.length > 0).toBe(path !== '/sign-up');
        expect(weight, `the first pictures of ${path}`).toBeLessThan(120_000);

        for (const picture of await page.locator('picture img').all()) {
          await picture.scrollIntoViewIfNeeded();
          await expect
            .poll(() => picture.evaluate((one: HTMLImageElement) => one.naturalWidth))
            .toBeGreaterThan(0);
        }
        expect(await heights(), `${path} at ${width}`).toEqual(before);
        expect(await shiftOf(page), `${path} at ${width}`).toBeLessThan(0.02);
      }
    }
  });
}

test('the one card next to the words is never cut off, on any computer', async ({ host, page }) => {
  await host.deploy({ settings: { API_URL: NO_API } });
  for (const [width, height] of [
    [900, 700],
    [1_366, 768],
    [1_536, 730],
    [1_920, 950],
    [2_560, 1_300],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const path of ['/', '/for-sellers', '/for-buyers']) {
      await page.goto(path);
      const pictures = page.locator('.case.beside .pic:not(.pic-field) img');
      expect(await pictures.count()).toBeGreaterThan(0);
      for (const picture of await pictures.all()) {
        await picture.scrollIntoViewIfNeeded(); // it loads only when somebody comes near
        await expect
          .poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth))
          .toBeGreaterThan(0);
        const cut = await picture.evaluate((image: HTMLImageElement) => {
          const { width: wide, height: high } = image.getBoundingClientRect();
          const [own, place] = [image.naturalWidth / image.naturalHeight, wide / high];
          return 1 - Math.min(own / place, place / own);
        });
        expect(cut, `${path} at ${width} x ${height}`).toBeLessThan(0.02);
      }
    }
  }
});

test('the logo is there on the website and in the app, and its sign in the tab', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { APP_NAME: 'Dealt Cards' } });
  /** A drawing with a mistake in it arrives like every other one, and shows nothing. */
  const isDrawn = (address: string) =>
    page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image.naturalWidth > 0;
    }, address);
  for (const path of ['/', '/cards']) {
    await page.goto(path);
    const name = page.getByRole('link', { name: 'Dealt Cards', exact: true }).first();
    const styles = await page
      .locator('.logo')
      .first()
      .evaluate((logo) => getComputedStyle(logo).backgroundImage);
    expect(await isDrawn(/url\("(.+)"\)/.exec(styles)?.[1] ?? '')).toBe(true);
    if (path === '/') await expect(name).toHaveAttribute('href', '/');
    const signs = page.locator('link[rel="icon"], link[rel="apple-touch-icon"]');
    const places = await signs.evaluateAll((all) =>
      all.map((one) => (one as HTMLLinkElement).href),
    );
    expect(places).toHaveLength(3);
    for (const place of places) expect(await isDrawn(place), place).toBe(true);
    // Nothing behind the sign in the tab. A phone puts black there, so its picture has a white ground.
    const seen = await page.evaluate(async (all) => {
      const context = new OffscreenCanvas(100, 100).getContext('2d');
      const found = [];
      for (const src of all) {
        const image = new Image();
        image.src = src;
        await image.decode();
        context?.clearRect(0, 0, 100, 100);
        context?.drawImage(image, 0, 0, 100, 100);
        const at = (x: number) =>
          Array.from(context?.getImageData(x, x === 1 ? 1 : 50, 1, 1).data ?? []);
        found.push({ corner: at(1), letter: at(src.includes('/mark') ? 13 : 27), card: at(47) });
      }
      return found;
    }, places);
    const black = [17, 17, 17, 255];
    expect(seen).toEqual([
      { corner: [0, 0, 0, 0], letter: black, card: black },
      { corner: [0, 0, 0, 0], letter: black, card: black },
      { corner: [255, 255, 255, 255], letter: black, card: black },
    ]);
  }
});

test('the first line of the home page never goes under the picture next to it', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { API_URL: NO_API } });
  await page.goto('/');
  for (const [width, percent] of [
    [900, 100],
    [960, 100],
    [1_024, 100],
    [1_200, 100],
    [1_440, 100],
    [1_024, 200],
    [1_200, 200],
    [1_440, 200],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    const room = await page.evaluate((text) => {
      document.documentElement.style.fontSize = `${text}%`;
      const [line, picture] = ['h1.tagline', '.case.beside .pic'].map((one) =>
        document.querySelector(one),
      );
      if (!line || !picture) throw new Error('The page has changed');
      const words = document.createRange();
      words.selectNodeContents(line);
      const rights = Array.from(words.getClientRects(), ({ right }) => right);
      return picture.getBoundingClientRect().left - Math.max(...rights);
    }, percent);
    expect(room, `at ${width} with ${percent}% text`).toBeGreaterThan(0);
  }
});

test('the first line of the home page ends its lines where the founder ends them', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { API_URL: NO_API } });
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const width of [320, 360, 390, 430, 600, 899, 900, 1_010, 1_200, 1_440, 1_920]) {
    await page.setViewportSize({ width, height: 900 });
    const lines = await page.locator('h1.tagline').evaluate((title) => {
      const words = document.createRange();
      words.selectNodeContents(title);
      const tops = Array.from(words.getClientRects())
        .filter((one) => one.width > 1)
        .map(({ top }) => Math.round(top));
      return new Set(tops).size;
    });
    expect(lines, `at ${width}`).toBe(3);
  }
});

test('a very wide window does not cut what stands on a table', async ({ host, page }) => {
  await host.deploy({ settings: { API_URL: NO_API } });
  // How much of each picture is only ground, above and below what stands there.
  const places = [
    { path: '/', name: 'table', ground: 0.2 },
    { path: '/for-sellers', name: 'table', ground: 0.2 },
    { path: '/for-sellers', name: 'sign', ground: 0.08 },
    { path: '/for-buyers', name: 'field', ground: 0.19 },
  ];
  for (const width of [1_440, 1_920, 2_560, 3_440]) {
    await page.setViewportSize({ width, height: 1_300 });
    for (const { path, name, ground } of places) {
      await page.goto(path);
      const picture = page.locator(`.pic-${name} img`);
      await picture.scrollIntoViewIfNeeded(); // it loads only when somebody comes near
      await expect
        .poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth))
        .toBeGreaterThan(0);
      const cut = await picture.evaluate((image: HTMLImageElement) => {
        const { width: wide, height: high } = image.getBoundingClientRect();
        return (1 - high / ((wide * image.naturalHeight) / image.naturalWidth)) / 2;
      });
      expect(cut, `${name} on ${path} at ${width}`).toBeLessThan(ground - 0.01);
    }
  }
});

test('nothing lies over the case of a card that stands on the ground of the page, also not at its edges', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { API_URL: NO_API } });
  for (const width of [390, 900, 1_440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ['/', '/for-sellers', '/for-buyers', '/pricing']) {
      await page.goto(path);
      const picture = page
        .locator('.pic-slab, .pic-end-sellers, .pic-end-buyers, .pic-piles')
        .first();
      await picture.scrollIntoViewIfNeeded();
      await expect
        .poll(() => picture.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);
      const take = async () => {
        const shot = sharp(await picture.screenshot({ animations: 'disabled' }));
        return shot.greyscale().raw().toBuffer({ resolveWithObject: true });
      };
      const { data: seen, info } = await take();
      await picture.evaluate((one: HTMLElement) => (one.style.maskImage = 'none'));
      const { data: own } = await take();
      expect(own.length, `${path} at ${width}`).toBe(seen.length);
      // The case is the only dark thing in the picture, also at its edges.
      let [dark, changed] = [0, 0];
      for (let at = 0; at < own.length; at += info.channels) {
        if (own.readUInt8(at) > 90) continue;
        dark += 1;
        if (Math.abs(seen.readUInt8(at) - own.readUInt8(at)) > 4) changed += 1;
      }
      expect(dark / (info.width * info.height), `${path} at ${width}`).toBeGreaterThan(0.02);
      expect(changed, `${path} at ${width}`).toBe(0);
    }
  }
});

test('a computer shows the whole row of cards, a phone one after the other, each in its middle', async ({
  host,
  page,
}) => {
  await host.deploy({ settings: { API_URL: NO_API } });
  for (const width of [320, 390, 768, 900, 1_200, 1_920]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/for-buyers');
    const row = page.getByRole('group', { name: 'Five graded cards' });
    await row.scrollIntoViewIfNeeded();
    const { tiles, ...seen } = await row.evaluate((strip) => ({
      isWhole: strip.scrollWidth === strip.clientWidth,
      tiles: Array.from(strip.querySelectorAll('li'), (tile) => {
        const [place, picture] = [tile, tile.querySelector('img') ?? tile].map((one) =>
          one.getBoundingClientRect(),
        ) as [DOMRect, DOMRect];
        return {
          isInMiddle: Math.abs(place.left + place.right - picture.left - picture.right) < 2,
          isFilled: picture.left <= place.left && picture.right >= place.right,
          isSeen: place.left < innerWidth,
        };
      }),
    }));
    expect(seen, `at ${width}`).toEqual({ isWhole: width >= 900 });
    const every = { isInMiddle: true, isFilled: true };
    expect(tiles, `at ${width}`).toMatchObject([every, every, every, every, every]);
    // The edge of the next one says that there is more.
    if (width < 900) expect(tiles.filter(({ isSeen }) => isSeen).length).toBeGreaterThan(1);
  }
});

test('the prices of the founder are those of the settings', async ({ host, page }) => {
  await host.deploy({});
  await openWith(page, '/pricing', page.getByText('Bulk scan'));
  await expect(page.locator('.plan')).toHaveText([
    'Free50 published cards Add as many more as you likeOnline sales: 4%, or the card processing cost if that is higher',
    '$30 a monthUnlimited publishingBulk scanProfit trackingComps What cards sold for on Dealt CardsOnline sales: card processing only',
    '$100 a monthAll of the $30 planTeam loginsProfit by showExportOnline sales: card processing only',
    'CorporateContact us at help@example.com',
  ]);
  await expect(page.locator('.sums dd')).toHaveText([
    'No feeyou get $100.00',
    '$4.00you get $96.00',
    '$3.20you get $96.80',
  ]);
  await expect(page.getByText('On a $10 card that is 59 cents.')).toBeVisible();
});

test('once people can pay online, the pages say so by themselves within seconds', async ({
  host,
  page,
  standIn,
  world,
}) => {
  let isOn = false;
  const settings = await standIn(async (path) => ({
    ...(await read<Answer<'GET /v1/settings'>>(world.apiUrl + path)),
    onlinePayments: isOn,
  }));
  host.front.detour = (path) => (path === '/v1/settings' ? settings : undefined);
  await host.deploy({ settings: { WEBSITE: 'open' } });
  const signs = {
    '/': 'Some cards also ship.',
    '/for-sellers': 'Sell online, too.',
    '/for-buyers': 'Buying online',
    '/pricing': '$30 a month',
  };
  const isSaid = async (path: string, words: string) => {
    await page.goto(path);
    return (await page.getByRole('main').innerText()).replaceAll(/\s+/g, ' ').includes(words);
  };
  for (const [path, words] of Object.entries(signs)) expect(await isSaid(path, words)).toBe(false);
  isOn = true;
  for (const [path, words] of Object.entries(signs)) {
    await expect.poll(() => isSaid(path, words)).toBe(true);
  }
});

test('a card that is taken down is gone from the home page within seconds', async ({
  host,
  page,
  people,
  standIn,
  world,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const item = await people.addItem(seller, { hasPhoto: true });
  const other = await people.addItem(seller, { hasPhoto: true });
  // Of all cards that other tests have, the home page would only take eight.
  const mine = await standIn(async (path) => {
    const find = ({ player }: { player: string }) =>
      read<Answer<'GET /v1/listings'>>(`${world.apiUrl}${path}&q=${player}`);
    const [one, two] = await Promise.all([item, other].map(find));
    return { ...one, listings: [...(one?.listings ?? []), ...(two?.listings ?? [])] };
  });
  host.front.detour = (path) => (path.startsWith('/v1/listings?priced') ? mine : undefined);
  await host.deploy({ settings: { WEBSITE: 'open' } });
  const card = page.getByRole('link', { name: item.player });
  await openWith(page, '/', card);
  await expect(card).toHaveAttribute('href', `/items/${item.id}`);
  await expect(card.locator('img')).toHaveJSProperty('complete', true);
  expect(await card.locator('img').evaluate((one: HTMLImageElement) => one.naturalWidth)).toBe(400);
  for (const secret of [seller.handle, 'Northside', seller.email]) {
    expect(await page.content()).not.toContain(secret);
  }

  const admin = await people.addAdmin();
  await admin.ask('POST /v1/admin/items/{itemId}/removal', {
    path: { itemId: item.id },
    body: { reason: 'fake', note: 'The label is not that of the maker.' },
  });
  await expect(async () => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: other.player })).toBeVisible({ timeout: 1 });
    await expect(card).toHaveCount(0, { timeout: 1 });
  }).toPass({ timeout: 15_000 });
});

test('the search of the home page opens the app with what was typed', async ({
  host,
  page,
  people,
}) => {
  const { player } = await people.addItem(await people.addSeller());
  await host.deploy({ settings: { WEBSITE: 'open' } });
  await page.goto('/');
  await page.getByRole('searchbox', { name: 'Search cards' }).fill(player);
  await page.getByRole('button', { name: 'Find cards' }).click();
  await expect(page).toHaveURL(`/cards?q=${player.replace(' ', '+')}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  await expect(page.getByRole('link', { name: player })).toBeVisible();
});

test('the app on the phone never answers for the website', async ({ host, page }) => {
  await host.deploy({ settings: { WEBSITE: 'open' } });
  await page.goto('/cards');
  await page.evaluate(() => navigator.serviceWorker.ready);
  const places = new Map<string, boolean>();
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.startsWith('/_next/')) places.set(pathname, response.fromServiceWorker());
  });
  await expect
    .poll(async () => {
      await page.goto('/cards');
      return places.get('/cards');
    })
    .toBe(true);
  places.clear();
  for (const path of pagesOf('open')) await page.goto(path, { waitUntil: 'networkidle' });
  const pictures = [...places.keys()].filter((path) => path.startsWith('/site/'));
  expect(pictures.length).toBeGreaterThan(4);
  expect([...places].filter(([, isFromPhone]) => isFromPhone)).toEqual([]);
  expect([...places.keys()]).toEqual(expect.arrayContaining(pagesOf('open')));
});
