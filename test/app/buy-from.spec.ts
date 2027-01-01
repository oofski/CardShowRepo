import { randomInt } from 'node:crypto';

import type { Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import type { Routes } from '../../apps/web/src/api/schema.ts';
import { check, expect, letters, type People, type Person, takePicture, test } from './person.ts';

// Who else has the same card, on the page of a card, and how that page stands on a computer.

type NewItem = Routes['POST /v1/items']['input']['body'];

const golfCard = (): NonNullable<NewItem['card']> => ({
  sport: 'golf',
  brand: 'Upper Deck',
  year: '2001',
  setName: 'Golf',
  cardNumber: letters(8),
  player: `Tiger ${letters()}`,
});
const slabOf = (grade: string) => ({
  slab: { grader: 'PSA' as const, certNumber: String(randomInt(1e7, 1e8)), grade },
});

/** One more copy, for sale to everybody unless `visibility` says something else. */
async function addCopy(
  seller: Person,
  {
    visibility = 'live',
    ...item
  }: Omit<NewItem, 'sellerId' | 'ships'> & { visibility?: 'live' | 'teaser' },
): Promise<string> {
  const { sellerId } = seller;
  const { id } = await seller.ask('POST /v1/items', { body: { sellerId, ships: false, ...item } });
  const body = { sellerId, itemIds: [id], visibility };
  expect((await seller.ask('POST /v1/items/bulk', { body })).refused).toEqual([]);
  return id;
}

/** What this phone asks for that a page of one card does without. */
function searchesOf(page: Page): URLSearchParams[] {
  const asked: URLSearchParams[] = [];
  page.on('request', (request) => {
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === '/v1/listings') asked.push(searchParams);
  });
  return asked;
}

const title = (page: Page) => page.getByRole('heading', { name: 'Buy from', exact: true });
const rows = (page: Page) => title(page).locator('..').getByRole('listitem');
const others = (page: Page) => page.getByRole('link', { name: 'Others like this one' });
/** Somebody reads the page to its end. */
const readOn = (page: Page) => page.evaluate(() => scrollTo(0, document.body.scrollHeight));
const pathsIn = (page: Page) =>
  rows(page).evaluateAll((all) => all.map((one) => one.querySelector('a')?.getAttribute('href')));

async function addSellers(people: People) {
  return {
    here: await people.addSeller({ displayName: 'Dallas Cards', table: 'A12' }),
    near: await people.addSeller({ displayName: 'Northside Cards', table: '214' }),
    far: await people.addSeller({ displayName: 'Lone Star Breaks', table: 'Lobby' }),
  };
}

test('the page of a card shows who else has the same one, the cheapest first', async ({
  people,
  page,
  world,
}) => {
  const { here, near, far } = await addSellers(people);
  const card = golfCard();
  const ten = () => ({ card, ...slabOf('10') });
  const id = await addCopy(here, { ...ten(), priceCents: 42_000 });
  const dear = await addCopy(near, { ...ten(), priceCents: 1_250_050 });
  const cheap = await addCopy(near, { ...ten(), priceCents: 38_000 });
  const middle = await addCopy(far, { ...ten(), priceCents: 45_000 });
  const soon = await addCopy(far, { ...ten(), priceCents: 733_100, visibility: 'teaser' });
  // The same card, and not the same thing.
  await addCopy(near, { card, ...slabOf('9'), priceCents: 10_000 });
  await addCopy(near, { card, priceCents: 5_000 });
  await addCopy(far, { card: golfCard(), ...slabOf('10'), priceCents: 7_000 });
  await people.addPhoto(id);
  await people.addPhoto(cheap);
  // From a time when people could pay online.
  await world.query('update app.items set ships = true where id = $1', [cheap]);
  await world.query('update app.users set verification_level = 2 where id = $1', [near.id]);
  expect((await here.ask('GET /v1/listings/{itemId}', { path: { itemId: cheap } })).ships).toBe(
    true,
  );
  const buyer = await people.addPerson();
  const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: middle },
    body: { channel: 'booth', amountCents: 44_000 },
  });
  await far.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: offer.id } });

  const asked = searchesOf(page);
  await page.goto(`/items/${id}`);
  await expect(page.getByText('Certificate number')).toBeVisible();
  await page.waitForLoadState('networkidle'); // the panel comes a moment after the page
  expect(asked).toEqual([]);
  await expect(title(page)).toHaveCount(0);

  await readOn(page);
  await expect(rows(page)).toHaveCount(4);
  expect(await pathsIn(page)).toEqual([cheap, middle, dear, soon].map((one) => `/items/${one}`));
  await expect(rows(page).nth(0)).toHaveText(`Northside Cards@${near.handle}Booth 214$380`);
  // Nobody has to walk to a table for one that somebody else gets.
  await expect(rows(page).nth(1)).toHaveText(
    `#${card.cardNumber} No photo yetLone Star Breaks@${far.handle}LobbyOn hold$450`,
  );
  await expect(rows(page).nth(2)).toContainText('$12,500.50');
  // One that is not for sale yet never says what it will cost.
  await expect(rows(page).nth(3)).toContainText('Coming soon');
  await expect(rows(page).nth(3)).not.toContainText('$');
  await expect
    .poll(() =>
      rows(page)
        .nth(0)
        .locator('img')
        .evaluate((one: HTMLImageElement) => one.naturalWidth),
    )
    .toBe(600);
  expect(asked).toHaveLength(1);
  // Nobody can buy it here, and while nobody can pay online there is no word about sending it.
  await expect(page.getByRole('button', { name: /buy/i })).toHaveCount(0);
  expect(await page.getByRole('main').innerText()).not.toMatch(/\bship/i);
  const [list, below] = [await rows(page).last().boundingBox(), await others(page).boundingBox()];
  expect(below?.y).toBeGreaterThan((list?.y ?? NaN) + (list?.height ?? NaN));
  await check(page);
  await takePicture(page, 'buy-from');

  // Whoever compares a few of them comes back to the same place.
  await rows(page)
    .nth(1)
    .evaluate((one) => one.scrollIntoView({ block: 'center' }));
  const before = await page.evaluate(() => scrollY);
  await rows(page).nth(1).getByRole('link').click();
  await expect(page).toHaveURL(`/items/${middle}`);
  await expect(page.getByRole('main').getByText('$450', { exact: true })).toBeVisible();
  await page.goBack();
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(1)).toBeInViewport({ ratio: 1 });
  expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThanOrEqual(1);

  // A tap opens the page of that copy, and from there this one is among the others.
  await rows(page).nth(0).getByRole('link').click();
  await expect(page).toHaveURL(`/items/${cheap}`);
  await expect(page.getByRole('main').getByText('$380', { exact: true })).toBeVisible();
  await readOn(page);
  await expect(rows(page)).toHaveCount(4);
  expect(await pathsIn(page)).toEqual([id, middle, dear, soon].map((one) => `/items/${one}`));
});

test('a tap on the button that moves down for them opens none of them', async ({
  people,
  page,
}) => {
  const { here, near } = await addSellers(people);
  const card = golfCard();
  const id = await addCopy(here, { card, priceCents: 42_000 });
  for (const priceCents of [38_000, 39_000, 45_000]) await addCopy(near, { card, priceCents });
  // Somebody who wants no movement gets them just as suddenly.
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    await page.goto(`/items/${id}`);
    await expect(others(page)).toBeVisible();
    // The finger is on its way to the lower part of the button when the rows come.
    const { x, y, row, opens } = await others(page).evaluate(async (button) => {
      scrollTo(0, document.body.scrollHeight);
      const { left, width, bottom } = button.getBoundingClientRect();
      const [x, y] = [left + width / 2, bottom - 4];
      const list = () => document.querySelectorAll('.buy-from li a');
      while (list().length === 0) await new Promise(requestAnimationFrame);
      const row = Array.from(list()).find((one) => {
        const box = one.getBoundingClientRect();
        return box.top <= y && y <= box.bottom;
      });
      const hit = document.elementFromPoint(x, y)?.closest('a');
      return { x, y, row: row?.getAttribute('href'), opens: hit?.getAttribute('href') };
    });
    expect(row).toMatch(/^\/items\//);
    expect(opens, reducedMotion).toBeUndefined();
    // Whoever has seen them opens one with the same tap.
    await expect
      .poll(() =>
        page.evaluate(
          ([x = 0, y = 0]) => document.elementFromPoint(x, y)?.closest('a')?.getAttribute('href'),
          [x, y],
        ),
      )
      .toBe(row);
    await page.touchscreen.tap(x, y);
    await expect(page).toHaveURL(row ?? '');
  }
});

test('for a card without a slab and for a box it shows five at most', async ({ people, page }) => {
  const { here, near } = await addSellers(people);
  const card = golfCard();
  await addCopy(near, { card, ...slabOf('10'), priceCents: 100 });
  const box = {
    sport: 'golf' as const,
    brand: 'Upper Deck',
    year: '2001',
    name: `Golf ${letters()}`,
    boxType: 'hobby_box' as const,
  };
  /** Seven of them, from the dearest to the cheapest, of two sellers. */
  const addSeven = async (what: Pick<NewItem, 'card' | 'sealedProduct'>): Promise<string[]> => {
    const ids: string[] = [];
    let same: Pick<NewItem, 'card' | 'sealedProduct' | 'sealedProductId'> = what;
    for (let index = 0; index < 7; index += 1) {
      const seller = index % 2 === 0 ? here : near;
      const id = await addCopy(seller, { ...same, priceCents: (7 - index) * 1_000 });
      ids.push(id);
      // Whoever has the same box takes it from the list, or it would be one of their own.
      const { sealedProduct } = await seller.ask('GET /v1/listings/{itemId}', {
        path: { itemId: id },
      });
      if (sealedProduct) same = { sealedProductId: sealedProduct.id };
    }
    return ids;
  };
  for (const what of [{ card }, { sealedProduct: box }]) {
    const ids = await addSeven(what);
    const byPrice = ids.toReversed().map((one) => `/items/${one}`);
    // The dearest one, which is not among the first six, and the cheapest one.
    for (const [path, shown] of [
      [byPrice[6], byPrice.slice(0, 5)],
      [byPrice[0], byPrice.slice(1, 6)],
    ] as const) {
      await page.goto(path ?? '');
      await expect(others(page)).toBeVisible();
      await readOn(page);
      await expect(rows(page)).toHaveCount(5);
      expect(await pathsIn(page)).toEqual(shown);
    }
    await check(page);
  }
});

test('nothing is there without another copy, for "Coming soon", and for a slab without a grade', async ({
  people,
  page,
}) => {
  const { here, near } = await addSellers(people);
  const asked = searchesOf(page);
  /** Between what stands above it and the button below it: the same as between any two parts. */
  const space = () =>
    others(page).evaluate((one) => {
      const above = one.parentElement?.querySelector('details')?.getBoundingClientRect();
      return one.getBoundingClientRect().top - (above?.bottom ?? NaN);
    });

  // Others have the same card in another grade.
  const alone = golfCard();
  const only = await addCopy(here, { card: alone, ...slabOf('10'), priceCents: 42_000 });
  await addCopy(near, { card: alone, ...slabOf('9'), priceCents: 30_000 });
  await page.goto(`/items/${only}`);
  await expect(others(page)).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await space()).toBe(40);
  const found = page.waitForResponse('**/v1/listings?*');
  await readOn(page);
  await (await found).finished();
  await page.waitForLoadState('networkidle');
  await expect(title(page)).toHaveCount(0);
  expect(await space()).toBe(40);
  expect(asked.splice(0)).toHaveLength(1);

  // Here others have the same one, and the page does not even ask.
  const card = golfCard();
  await addCopy(near, { card, ...slabOf('10'), priceCents: 38_000 });
  const teaser = await addCopy(here, {
    card,
    ...slabOf('10'),
    priceCents: 42_000,
    visibility: 'teaser',
  });
  const noGrade = await addCopy(here, { card, ...slabOf('10'), priceCents: 25_000 });
  // Nobody can put one up for sale, but the answer of the API may have it.
  await page.route(`**/v1/listings/${noGrade}`, async (route) => {
    const answer = await route.fetch();
    const found = (await answer.json()) as Answer<'GET /v1/listings/{itemId}'>;
    await route.fulfill({
      response: answer,
      json: { ...found, slab: found.slab && { ...found.slab, grade: null } },
    });
  });
  for (const [id, words] of [
    [teaser, 'Coming soon'],
    [noGrade, '$250'],
  ] as const) {
    await page.goto(`/items/${id}`);
    await expect(page.getByRole('main').getByText(words, { exact: true })).toBeVisible();
    await readOn(page);
    await page.waitForLoadState('networkidle');
    await expect(others(page)).toBeInViewport();
    await expect(title(page)).toHaveCount(0);
    expect(await space()).toBe(40);
    if (id === teaser) {
      expect(await page.getByRole('main').innerText()).not.toContain('$');
    }
  }
  expect(asked).toEqual([]);
});

test('on a computer the photo stands on the left and stays there, and on a phone it is above', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller({
    displayName: 'Featherstonehaugh-Cholmondeley Cards of Dallas',
    table: '214',
  });
  const card = golfCard();
  const ids: string[] = [];
  for (const priceCents of [42_000, 45_000, 1_250_050, 128_999_950]) {
    ids.push(await addCopy(seller, { card, ...slabOf('10'), priceCents }));
  }
  await people.addPhoto(ids[0] ?? '');
  await people.addPhoto(ids[0] ?? '', 'back');
  const photo = page.getByRole('region', { name: 'Photos' });
  const name = page.getByRole('main').getByRole('heading', { level: 2, name: card.player ?? '' });
  const places = async () => {
    const [left, right] = [await photo.boundingBox(), await name.boundingBox()];
    if (left === null || right === null) throw new Error('No photo or no name');
    return {
      isBeside: left.x + left.width <= right.x && left.y <= right.y,
      isAbove: left.y + left.height <= right.y && left.x <= right.x,
    };
  };
  await page.goto(`/items/${ids[0]}`);
  await expect(photo.getByRole('img').first()).toBeVisible();
  for (const [width, percent] of [
    [320, 100],
    [390, 100],
    [1_099, 100],
    [1_100, 100],
    [1_280, 100],
    [320, 200],
    [390, 200],
    [1_280, 200],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}%`;
      scrollTo(0, 0);
    }, percent);
    const isWide = width >= 1_100;
    expect(await places(), `${width} px, ${percent}%`).toEqual({
      isBeside: isWide,
      isAbove: !isWide,
    });
    await readOn(page);
    await expect(rows(page)).toHaveCount(3);
    await check(page);
    if (isWide) {
      // It stays beside the facts, down to the last of them.
      await page
        .locator('section.panel')
        .filter({ hasText: 'Details' })
        .evaluate((one) => scrollBy(0, one.getBoundingClientRect().bottom - innerHeight));
      await expect(photo).toBeInViewport({ ratio: 0.9 });
    } else {
      await expect(photo).not.toBeInViewport();
    }
  }

  // There is room for one photo beside the rest, and the buttons below it change it.
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '100%';
    scrollTo(0, 0);
  });
  // What one sees of each picture, and not the ground around the card.
  const seen = (alt: RegExp) => photo.locator('.cut', { has: page.getByAltText(alt) });
  const [front, back] = [seen(/^Front of /), seen(/^Back of /)];
  await expect(front).toBeInViewport({ ratio: 0.99 });
  await expect(back).not.toBeInViewport();
  await photo.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(back).toBeInViewport({ ratio: 0.99 });
  await expect(front).not.toBeInViewport();
  await photo.getByRole('button', { name: 'Front', exact: true }).click();
  await expect(front).toBeInViewport({ ratio: 0.99 });

  // Whoever goes on with the keys still comes from the photo to the rest.
  await page.evaluate(() => scrollTo(0, 0));
  const order = await page
    .getByRole('main')
    .evaluate((main) =>
      Array.from(main.querySelectorAll('a, button, summary'), (one) => one.textContent.trim()),
    );
  const [side, shop, last] = ['Front', 'See all cards', 'Others like this one'].map((words) =>
    order.indexOf(words),
  );
  expect([side, shop, last]).toEqual([side, shop, last].toSorted((a = 0, b = 0) => a - b));
  expect(side).toBeGreaterThanOrEqual(0);
  // The line around the photo is there on all four sides.
  await photo.getByRole('button', { name: 'Front', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  const large = photo.getByRole('button', { name: 'Front, show it large' });
  await expect(large).toBeFocused();
  await expect(front).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() =>
      large.evaluate((one) => {
        const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(one);
        const around = Number.parseFloat(outlineWidth) + Number.parseFloat(outlineOffset);
        const [own, seen] = [one, one.parentElement ?? one].map((of) => of.getBoundingClientRect());
        if (outlineStyle !== 'solid' || own === undefined || seen === undefined) return undefined;
        return {
          left: own.left - around >= seen.left,
          right: own.right + around <= seen.right,
          top: own.top - around >= seen.top,
          bottom: own.bottom + around <= seen.bottom,
        };
      }),
    )
    .toEqual({ left: true, right: true, top: true, bottom: true });

  for (const width of [390, 1_280]) {
    await page.setViewportSize({ width, height: 844 });
    await takePicture(page, 'buy-from-columns');
  }

  // Half an amount reads as another one, so the longest one fits beside the photo with large text too.
  await page.goto(`/items/${ids[3]}`);
  await expect(page.getByRole('main').getByText('$1,289,999.50', { exact: true })).toBeVisible();
  for (const width of [1_100, 1_280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await check(page);
  }
});

test('without a photo the number of the card stands there, and not that of the shop', async ({
  people,
  page,
}) => {
  const card = golfCard();
  const here = await people.addSeller({ displayName: 'Dallas Cards' });
  const id = await addCopy(here, { card, ...slabOf('10'), priceCents: 42_000 });
  for (const displayName of ['#1 Sports Cards', '1989 Collectibles']) {
    const other = await people.addSeller({ displayName });
    await addCopy(other, { card, ...slabOf('10'), priceCents: 40_000 });
  }
  await page.goto(`/items/${id}`);
  await expect(page.getByText('Certificate number')).toBeVisible();
  await readOn(page);
  await expect(rows(page)).toHaveCount(2);
  const number = `#${card.cardNumber}`;
  await expect(rows(page).locator('.row-photo b')).toHaveText([number, number]);
});
