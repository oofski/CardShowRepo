import type { Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import { expect, letters, type People, type Person, takePicture, test } from './person.ts';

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
      if (width <= 1 || !element.checkVisibility()) continue; // only for a screen reader
      const { color, fontSize, fontWeight, backgroundColor } = getComputedStyle(element);
      const what = isText ? node.textContent : (element.getAttribute('src') ?? element.innerHTML);
      const place = [x, y + scrollY, width, height].map(Math.round).join(' ');
      seen.push([place, what, color, fontSize, fontWeight, backgroundColor].join(' | '));
    }
    return seen;
  });
}

for (const width of [390, 1_200])
  test(`nobody notices when the app takes over: ${width}`, async ({ people, page }) => {
    const { cardId, boxId, showId } = await fillHall(people);
    await page.setViewportSize({ width, height: 844 });
    // Who is at the show comes with the app, a moment later.
    await page.route('**/v1/shows/*/booths', () => {});
    for (const [name, path, ready] of [
      ['card', `/cards/${cardId}`, 'button.heart'],
      ['box', `/boxes/${boxId}`, 'button.heart'],
      ['show', `/shows/${showId}`, 'button.heart-top'],
      ['shows', '/shows', 'button.heart-top'],
    ] as const) {
      const letGo = await holdScripts(page);
      await page.goto(path, { waitUntil: 'commit' });
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const before = await lookAt(page);
      await takePicture(page, `public-${name}-before`);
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
      await page.unroute(FILES);
    }
  });
