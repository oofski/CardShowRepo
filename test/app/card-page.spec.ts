import { randomInt } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';

import type { Answer } from '../../apps/web/src/api/call.ts';
import type { Routes } from '../../apps/web/src/api/schema.ts';
import { check, expect, letters, type Person, takePicture, test } from './person.ts';

// The page of a card as in the design of the founder: what stands where, on a phone and on a computer.

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const bar = (page: Page) => page.locator('.bar');
/** The box with the name of the seller. */
const sellerBox = (page: Page, name: string) =>
  page.locator('section.panel').filter({ has: page.getByRole('link', { name, exact: true }) });
const soldPrices = (page: Page) => page.getByRole('main').locator('details.panel');
const buyFrom = (page: Page) => page.getByRole('main').locator('.buy-from');
const others = (page: Page) => page.getByRole('link', { name: 'Others like this one' });
const photos = (page: Page) => page.getByRole('region', { name: 'Photos' });
const readOn = (page: Page) => page.evaluate(() => scrollTo(0, document.body.scrollHeight));

/** Where something stands on the page, however far somebody has scrolled. */
const placeOf = (what: Locator) =>
  what.evaluate((one) => {
    const { left, right, top, bottom, width, height } = one.getBoundingClientRect();
    return { left, right, top: top + scrollY, bottom: bottom + scrollY, width, height };
  });
/** Where the page itself begins and ends beside the menu. */
const roomOf = (page: Page) =>
  page.getByRole('main').evaluate((main) => {
    const { left, right } = main.getBoundingClientRect();
    const { paddingLeft, paddingRight } = getComputedStyle(main);
    return {
      left: left + Number.parseFloat(paddingLeft),
      right: right - Number.parseFloat(paddingRight),
    };
  });
const setText = (page: Page, percent: number) =>
  page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
  }, percent);

const SIZES = [
  [320, 844, 200],
  [390, 844, 100],
  [1_099, 844, 100],
  [1_100, 844, 100],
  [1_200, 800, 100],
  [1_440, 900, 100],
  [1_440, 900, 200],
] as const;

type NewItem = Routes['POST /v1/items']['input']['body'];
const slabOf = (grade: string) => ({
  slab: { grader: 'PSA' as const, certNumber: String(randomInt(1e7, 1e8)), grade },
});

/** The same card once for each price, for sale to everybody. */
async function addCopies(seller: Person, prices: readonly number[]): Promise<string[]> {
  const card: NonNullable<NewItem['card']> = {
    sport: 'golf',
    brand: 'Upper Deck',
    year: '2001',
    setName: 'Golf',
    cardNumber: letters(8),
    player: `Tiger ${letters()}`,
  };
  const { sellerId } = seller;
  const itemIds: string[] = [];
  for (const priceCents of prices) {
    const body = { sellerId, card, ...slabOf('10'), priceCents, ships: false };
    itemIds.push((await seller.ask('POST /v1/items', { body })).id);
  }
  await seller.ask('POST /v1/items/bulk', { body: { sellerId, itemIds, visibility: 'live' } });
  return itemIds;
}

test('the button stands right below the price on a computer, and in the bar on a phone', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const { id } = await people.addItem(seller, { hasPhoto: true });
  await people.addPhoto(id, 'back');
  await page.goto(`/items/${id}`);
  const price = page.getByRole('main').getByText('$420', { exact: true });
  await expect(price).toBeVisible();
  for (const [width, height, text] of SIZES) {
    const at = `${width} px, ${text}%`;
    await page.setViewportSize({ width, height });
    await setText(page, text);
    const isWide = width >= 1_100;
    await expect(bar(page), at).toHaveCount(isWide ? 0 : 1);
    // Once in the page, wherever it stands.
    await expect(button(page, 'Make offer'), at).toHaveCount(1);
    await expect(button(page, 'Message seller'), at).toHaveCount(1);
    await expect(
      sellerBox(page, 'Northside Cards').getByRole('button', { name: 'Message seller' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Message the seller' })).toHaveCount(0);
    await expect(bar(page).getByRole('button')).toHaveCount(isWide ? 0 : 1);
    const [amount, offer] = [await placeOf(price), await placeOf(button(page, 'Make offer'))];
    if (isWide) {
      expect(offer.top - amount.bottom, at).toBeGreaterThanOrEqual(8);
      expect(offer.top - amount.bottom, at).toBeLessThanOrEqual(24);
      expect(offer.left, at).toBeCloseTo(amount.left, 0);
      // Nobody has to scroll for the button, nor for the whole photo.
      if (text === 100) {
        await page.evaluate(() => scrollTo(0, 0));
        await expect(button(page, 'Make offer')).toBeInViewport({ ratio: 1 });
        await expect(photos(page).getByAltText(/^Front of /)).toBeInViewport({ ratio: 1 });
      }
    }
    await check(page);
    await page.evaluate(() => scrollTo(0, 0));
    await takePicture(page, `card-page-${text}`);
  }

  // It opens the same form, which says that nobody else sees the offer.
  await setText(page, 100);
  await button(page, 'Make offer').click();
  const sheet = page.getByRole('dialog', { name: 'Send a private offer' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByLabel('Your offer')).toBeVisible();
  await check(page);
  await page.keyboard.press('Escape');
  await expect(button(page, 'Make offer')).toBeFocused();
});

test('who cannot make an offer has no such button, and only the own shop cannot write', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const item = await people.addItem(seller);
  const teaser = await people.addItem(seller, { visibility: 'teaser' });
  const own = await seller.open(`/items/${item.id}`);
  for (const width of [390, 1_200]) {
    const isWide = width > 1_000;
    await own.setViewportSize({ width, height: 844 });
    const toInventory = own.getByRole('link', { name: 'Open in my inventory' });
    await expect(toInventory).toHaveCount(1);
    await expect(bar(own)).toHaveCount(isWide ? 0 : 1);
    await expect(button(own, 'Make offer')).toHaveCount(0);
    await expect(button(own, 'Message seller')).toHaveCount(0);
    await check(own);
    await takePicture(own, 'card-page-own');

    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/items/${teaser.id}`);
    await expect(page.getByText('Not for sale yet. Follow it, and we tell you.')).toBeVisible();
    await expect(button(page, 'Make offer')).toHaveCount(0);
    await expect(
      sellerBox(page, 'Northside Cards').getByRole('button', { name: 'Message seller' }),
    ).toBeVisible();
    await expect(button(page, 'Message seller')).toHaveCount(1);
    expect(await page.getByRole('main').innerText()).not.toContain('$');
    await check(page);
    await takePicture(page, 'card-page-teaser');
  }
  await button(page, 'Message seller').click();
  await expect(page.getByRole('dialog', { name: 'Message the seller' })).toBeVisible();
});

test('the price alert is on the page and not behind the dots, and a box has none', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const buyer = await people.addPerson();
  const page = await buyer.open(`/items/${id}`);
  for (const width of [390, 1_200]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole('button', { name: 'More', exact: true }).click();
    const menu = page.getByRole('dialog', { name: 'More' });
    await expect(menu.getByRole('button', { name: 'Share' })).toBeVisible();
    await expect(menu.getByRole('button', { name: /others like this one/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await button(page, 'Add price alert').click();
    const sheet = page.getByRole('dialog', { name: 'Tell me when one is for sale' });
    await expect(sheet.getByLabel('Grade', { exact: true })).toHaveValue('10');
    await page.keyboard.press('Escape');
    await expect(button(page, 'Add price alert')).toBeFocused();
  }

  const { sellerId } = seller;
  const sealedProduct = {
    sport: 'golf' as const,
    brand: 'Upper Deck',
    year: '2001',
    name: `Golf ${letters()}`,
    boxType: 'hobby_box' as const,
  };
  const { id: boxId } = await seller.ask('POST /v1/items', {
    body: { sellerId, sealedProduct, priceCents: 12_500, ships: false },
  });
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId, itemIds: [boxId], visibility: 'live' },
  });
  await page.goto(`/items/${boxId}`);
  await expect(page.getByRole('main').getByText('$125', { exact: true })).toBeVisible();
  await expect(others(page)).toBeVisible();
  await expect(button(page, 'Add price alert')).toHaveCount(0);
  // Nothing else stands there, so it has the whole width.
  const [room, box] = [await roomOf(page), await placeOf(others(page))];
  expect(box.left).toBeCloseTo(room.left, 0);
  expect(box.right).toBeCloseTo(room.right, 0);
  await check(page);
  await readOn(page);
  await takePicture(page, 'card-page-box');
});

test('on a computer what is below the photo has the whole width, and nothing jumps', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const [id = '', ...more] = await addCopies(seller, [42_000, 38_000, 45_000]);
  await people.addPhoto(id);
  await people.addPhoto(more[0] ?? '');
  await page.goto(`/items/${id}`);
  for (const [width, height, text] of SIZES.slice(3)) {
    const at = `${width} px, ${text}%`;
    await page.setViewportSize({ width, height });
    await setText(page, text);
    await expect(others(page)).toBeVisible();
    await readOn(page);
    await expect(buyFrom(page).getByRole('listitem')).toHaveCount(2);
    const [room, details, sold, from, last] = await Promise.all([
      roomOf(page),
      placeOf(page.locator('section.panel').filter({ hasText: 'Details' })),
      placeOf(soldPrices(page)),
      placeOf(buyFrom(page)),
      placeOf(others(page)),
    ]);
    // Below the upper part, two beside each other, from one edge to the other.
    expect(sold.top, at).toBeGreaterThan(details.bottom);
    expect(from.top, at).toBeCloseTo(sold.top, 0);
    expect(sold.left, at).toBeCloseTo(room.left, 0);
    expect(from.right, at).toBeCloseTo(room.right, 0);
    expect(from.left, at).toBeGreaterThan(sold.right);
    expect(sold.width, at).toBeCloseTo(from.width, 0);
    expect(last.top, at).toBeGreaterThan(from.bottom);
    await check(page);
    await takePicture(page, `card-page-below-${text}`);

    // What stands beside the panel stays where it is when somebody opens it.
    await page.getByRole('heading', { name: 'Sold prices' }).click();
    await expect(page.getByText('We have no sold prices for this one yet.')).toBeVisible();
    expect(await placeOf(buyFrom(page)), at).toEqual(from);
    expect(await placeOf(others(page)), at).toEqual(last);
    await check(page);
    await takePicture(page, `card-page-below-open-${text}`);
    await page.getByRole('heading', { name: 'Sold prices' }).click();
  }

  // The keys go the same way as the eyes: down the left side of a part and then down its right side.
  const names = await page
    .getByRole('main')
    .evaluate((main) =>
      Array.from(main.querySelectorAll('a, button, summary'), (one) => one.textContent.trim()),
    );
  const wanted = ['Make offer', 'Add price alert', 'Message seller', 'Sold prices'];
  const places = [...wanted, 'Others like this one'].map((name) => names.indexOf(name));
  expect(places).not.toContain(-1);
  expect(places).toEqual(places.toSorted((a, b) => a - b));
  expect(names.indexOf('Others like this one')).toBe(names.length - 1);
});

test('the photo is larger on a computer, never blurred, and stays beside the facts', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { hasPhoto: true });
  const front = photos(page).getByAltText(/^Front of /);
  await page.goto(`/items/${id}`);
  await expect(front).toBeVisible();
  for (const [width, height] of [
    [1_100, 844],
    [1_200, 800],
    [1_440, 900],
    [1_920, 1_300],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => scrollTo(0, 0));
    const before = Math.min(height * 0.46, 550); // its height until 1.0.21
    const { height: now } = await placeOf(front);
    expect(now / before, `${width} px`).toBeGreaterThan(1.17);
    expect(now / before, `${width} px`).toBeLessThan(1.3);
    await expect(photos(page)).toBeInViewport({ ratio: 1 });
  }

  // It stays as long as the facts beside it are on the screen, and then goes away with them.
  await page.setViewportSize({ width: 1_200, height: 640 });
  const details = page.locator('section.panel').filter({ hasText: 'Details' });
  await details.evaluate((one) => scrollBy(0, one.getBoundingClientRect().bottom - innerHeight));
  await expect(front).toBeInViewport({ ratio: 0.99 });
  await expect(details).toBeInViewport({ ratio: 0.5 });

  // A small one is never drawn larger than it is.
  const small = await sharp({
    create: { width: 210, height: 300, channels: 3, background: '#1d4ed8' },
  })
    .webp()
    .toBuffer();
  await page.route(/-large\.webp/, (route) =>
    route.fulfill({ contentType: 'image/webp', body: small }),
  );
  await page.setViewportSize({ width: 1_440, height: 900 });
  await page.goto('/cards');
  await page.goto(`/items/${id}`);
  await expect.poll(() => front.evaluate((one: HTMLImageElement) => one.naturalHeight)).toBe(300);
  const { width: shown, height: high } = await placeOf(front);
  expect([shown, high]).toEqual([210, 300]);
});

test('the details name the sport and the certificate number, with black words on the left', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, {
    slab: { grader: 'PSA', certNumber: '88440702', grade: '10' },
    serial: '12/99',
  });
  await page.goto(`/items/${id}`);
  const details = page.locator('section.panel').filter({ hasText: 'Details' });
  await expect(details.getByRole('term')).toHaveText([
    'Grade',
    'Sport',
    'Certificate number',
    'Serial number',
  ]);
  await expect(details.getByRole('definition')).toHaveText([
    'PSA 10',
    'Basketball',
    '88440702',
    '12/99',
  ]);
  for (const term of await details.getByRole('term').all()) {
    await expect(term).toHaveCSS('color', 'rgb(17, 17, 17)');
  }
});

test('while nobody can pay online there is one price and no word about bids', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/v1/')) asked.push(pathname);
  });
  for (const width of [390, 1_200]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/items/${id}`);
    await expect(page.locator('.price-page')).toHaveText('$420');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('.price-page')).toHaveCount(1);
    expect(await page.locator('body').innerText()).not.toMatch(/\bbids?\b/i);
  }
  expect(asked.filter((path) => path.endsWith('/market'))).toEqual([]);
});

test.describe('with payments', () => {
  test.use({ payments: 'on' });

  test('the highest bid stands beside the price, green and as large, with "Place bid"', async ({
    people,
    page,
    world,
  }) => {
    const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
    await people.allowPayouts(seller);
    const bid = async (cardId: string | undefined, amountCents: number, isAnonymous: boolean) => {
      const buyer = await people.addBuyer();
      const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
      await buyer.ask('POST /v1/bids', {
        body: {
          cardId: cardId ?? '',
          slab: { grader: 'PSA', grade: '10' },
          amountCents,
          isAnonymous,
          paymentMethodId: paymentMethods[0]?.id ?? '',
        },
      });
      // Others only see it from the next full hour on.
      await world.query(
        `update app.bids set created_at = now() - interval '2 hours' where buyer_id = $1`,
        [buyer.id],
      );
    };
    const { id } = await people.addItem(seller, { ships: true, hasPhoto: true });
    const { card } = await seller.ask('GET /v1/listings/{itemId}', { path: { itemId: id } });
    await page.goto(`/items/${id}`);
    const price = page.locator('.price-page').filter({ hasText: '$420' });
    await expect(price).toBeVisible();
    await page.waitForLoadState('networkidle');
    // Somebody can be the first to bid.
    await expect(button(page, 'Place bid')).toHaveCount(1);
    await expect(page.getByText('High bid')).toHaveCount(0);
    const priceBefore = await placeOf(price);

    await bid(card?.id, 38_500, true);
    await bid(card?.id, 36_000, false);
    await page.reload();
    const highest = page.getByText('High bid $385');
    const amount = highest.getByText('$385', { exact: true });
    for (const [width, height, text] of SIZES) {
      const at = `${width} px, ${text}%`;
      await page.setViewportSize({ width, height });
      await setText(page, text);
      await expect(highest, at).toBeVisible();
      const size = await price.evaluate((one) => getComputedStyle(one).fontSize);
      await expect(amount, at).toHaveCSS('font-size', size);
      await expect(amount, at).toHaveCSS('color', 'rgb(21, 128, 61)');
      const [one, two] = [await placeOf(price), await placeOf(amount)];
      expect(two.left, at).toBeGreaterThan(one.right);
      expect(two.bottom, at).toBeCloseTo(one.bottom, 0);
      await expect(button(page, 'Place bid'), at).toHaveCount(1);
      await expect(button(page, 'Make offer'), at).toHaveCount(1);
      const [offer, place] = [
        await placeOf(button(page, 'Make offer')),
        await placeOf(button(page, 'Place bid')),
      ];
      expect(place.top, at).toBeGreaterThan(two.bottom);
      if (width >= 1_100 && text === 100) expect(place.top, at).toBeCloseTo(offer.top, 0);
      await check(page);
      await page.evaluate(() => scrollTo(0, 0));
      await takePicture(page, `card-page-bid-${text}`);
    }
    await setText(page, 100);
    await page.setViewportSize({ width: 390, height: 844 });
    // The bid comes a moment later, and the price does not move for it.
    expect((await placeOf(price)).top).toBe(priceBefore.top);
    await button(page, 'Place bid').click();
    await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent(`/items/${id}`)}`);

    // Two amounts that are too long for one line stand below each other, and none is cut in two.
    const dear = await people.addItem(seller, {
      ships: true,
      hasPhoto: true,
      priceCents: 128_999_950,
    });
    // Nobody may bid so much, so the amount comes from us here.
    await page.route('**/v1/cards/*/market', async (route) => {
      const response = await route.fetch();
      const market = (await response.json()) as Answer<'GET /v1/cards/{cardId}/market'>;
      const [group] = market.grades;
      if (group) group.bids = { count: 1, highest: [{ amountCents: 123_456_750, bidder: null }] };
      await route.fulfill({ response, json: market });
    });
    await page.goto(`/items/${dear.id}`);
    await expect(page.getByText('High bid $1,234,567.50')).toBeVisible();
    for (const [width, height, text] of SIZES) {
      await page.setViewportSize({ width, height });
      await setText(page, text);
      await check(page);
    }
    await takePicture(page, 'card-page-bid-long');
  });
});
