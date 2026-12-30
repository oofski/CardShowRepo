import type { Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import { check, expect, letters, refuse, takePicture, test } from './person.ts';

// The bar on All cards with what sold lately. The sales and the cards around it are made up, so that no other test of the
// same run is among them. Which sales the API gives, and from when on the app shows them: apps/api/test/feed.test.ts.

type Feed = Answer<'GET /v1/feed'>;
type Sale = Feed['sales'][number];
type Listing = Answer<'GET /v1/listings'>['listings'][number];
type Card = NonNullable<Sale['card']>;

const bar = (page: Page) => page.getByRole('list', { name: 'Sold lately' });
const sales = (page: Page) => bar(page).getByRole('link');
const tiles = (page: Page) => page.locator('.tile');

const cardOf = (index: number, values: Partial<Card> = {}): Card => ({
  id: crypto.randomUUID(),
  sport: 'basketball',
  brand: 'Panini',
  year: '2024-25',
  setName: 'Prizm',
  insertName: '',
  cardNumber: String(index + 1),
  variation: '',
  parallel: '',
  player: ['Marcus Vale', 'Theo Marsh', 'Ada Quill', 'Jonah Reyes'][index % 4] ?? '',
  isAutograph: null,
  isRookie: null,
  ...values,
});
const saleOf = (index: number, values: Partial<Sale> = {}): Sale => ({
  slab: { grader: 'PSA', grade: '10' },
  totalCents: 42_000 + index * 1_000,
  soldOn: new Date(Date.now() - (index + 3) * 86_400_000).toISOString().slice(0, 10),
  card: cardOf(index),
  sealedProduct: null,
  currency: 'USD',
  buyer: null,
  earlierCents: null,
  ...values,
});
const listingOf = (index: number): Listing => ({
  id: crypto.randomUUID(),
  visibility: 'live',
  card: cardOf(index),
  sealedProduct: null,
  slab: { grader: 'PSA', grade: '9' },
  serial: null,
  price: { state: 'amount', cents: 5_000 + index * 100 },
  currency: 'USD',
  ships: true,
  isOnHold: false,
  seller: { handle: 'dallas_cards', displayName: 'Dallas Cards' },
  booths: [],
  photo: null,
});
const list = (count: number, first: Partial<Sale>[] = []): Sale[] =>
  Array.from({ length: count }, (_, index) => saleOf(index, first[index]));
const listings = (count: number): Listing[] =>
  Array.from({ length: count }, (_, index) => listingOf(index));

interface MadeUp {
  sales?: Sale[];
  showBar?: boolean;
  cards?: Listing[];
  /** After the first page of cards there is one more. */
  hasMore?: boolean;
  /** The sales arrive after that. */
  until?: Promise<void>;
}
/** What this phone gets, and what it asks for. The last call counts. */
async function makeUp(
  page: Page,
  {
    sales: all = list(10),
    showBar = true,
    cards = listings(24),
    hasMore = false,
    until,
  }: MadeUp = {},
): Promise<string[]> {
  const asked: string[] = [];
  await page.route('**/v1/listings?*', async (route) => {
    const isLast = !hasMore || route.request().url().includes('after=');
    const page = isLast && hasMore ? cards.map((one) => ({ ...one, id: letters() })) : cards;
    const url = route
      .request()
      .url()
      .replace(/&after=\w+/, '');
    const response = await route.fetch({ url });
    const total = { count: cards.length, isMore: hasMore };
    const next = isLast ? null : 'more';
    await route.fulfill({ response, json: { listings: page, total, corrections: [], next } });
  });
  await page.route('**/v1/feed*', async (route) => {
    asked.push(new URL(route.request().url()).search);
    const response = await route.fetch();
    await until;
    await route.fulfill({ response, json: { sales: all, next: null, showBar } satisfies Feed });
  });
  return asked;
}

/** Where the cards on the screen are, those that somebody sees now. */
const placesOf = (page: Page) =>
  tiles(page).evaluateAll((all) =>
    all.flatMap((one, index) => {
      const { left, top, bottom } = one.getBoundingClientRect();
      return bottom > 0 && top < innerHeight ? [`${index}: ${left} ${top}`] : [];
    }),
  );
/** Time for everything that comes after the cards, also what the app loads by itself a few seconds later. */
const settle = async (page: Page) => {
  await expect(tiles(page).first()).toBeVisible();
  await page.waitForTimeout(4_000);
  await page.waitForLoadState('networkidle');
};

/** As when somebody comes back to the app after so many seconds. */
async function comeBack(page: Page, seconds: number): Promise<void> {
  await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + seconds * 1_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
}

test.describe('with payments', () => {
  test.use({ payments: 'on' });

  test('the bar has what sold lately below the first cards, and a tap opens the card or the box', async ({
    people,
    page,
  }) => {
    const seller = await people.addSeller();
    const { id: itemId } = await people.addItem(seller);
    const { card } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId } });
    const { id: boxItemId } = await seller.ask('POST /v1/items', {
      body: {
        sellerId: seller.sellerId,
        sealedProduct: {
          sport: 'golf',
          brand: 'Upper Deck',
          year: '2001',
          boxType: 'hobby_box',
          name: `Golf ${letters(8)}`,
        },
        ships: false,
      },
    });
    const body = { sellerId: seller.sellerId, itemIds: [boxItemId], visibility: 'live' as const };
    await seller.ask('POST /v1/items/bulk', { body });
    const { sealedProduct } = await seller.ask('GET /v1/items/{itemId}', {
      path: { itemId: boxItemId },
    });
    const asked = await makeUp(page, {
      sales: list(20, [
        {
          card: cardOf(0, { id: card?.id ?? '', parallel: 'Silver' }),
          soldOn: '2025-12-20',
          earlierCents: 38_000,
          buyer: { handle: 'jordan_buys', displayName: 'Jordan Lee' },
        },
        { totalCents: 1_250_050, earlierCents: 1_289_900 },
        { slab: null },
        { card: null, sealedProduct: sealedProduct ?? null, slab: null, earlierCents: 45_000 },
      ]),
    });
    await page.goto('/cards');
    await expect(sales(page)).toHaveCount(20);
    expect(asked).toEqual(['?limit=20']);
    // It is one line, below the first cards and above others.
    const box = await page.locator('.sold-bar').boundingBox();
    const tops = await tiles(page).evaluateAll((all) =>
      all.map((one) => one.getBoundingClientRect().top),
    );
    expect(tops.filter((top) => top < (box?.y ?? 0)).length % 2).toBe(0);
    expect(Math.min(...tops)).toBeLessThan(box?.y ?? 0);
    expect(Math.max(...tops)).toBeGreaterThan(box?.y ?? Infinity);
    expect(box?.height).toBeLessThan(90);

    const texts = (await sales(page).allInnerTexts()).map((text) => text.split(/\s*\n\s*/));
    expect(texts[0]).toEqual([
      'Marcus Vale',
      'PSA 10',
      '2024-25 Panini Prizm #1 · Silver',
      '$420',
      'up',
      'Dec 20, 2025',
    ]);
    expect(texts[1]).toEqual(expect.arrayContaining(['$12,500.50', 'down']));
    expect(texts[2]).toContain('Raw');
    expect(texts[3]).toEqual(expect.arrayContaining(['Sealed', '$450']));
    // A price that was the same before went neither up nor down, and most have none before.
    expect(texts.flat().filter((text) => ['up', 'down'].includes(text))).toEqual(['up', 'down']);
    // The feed can name a buyer. This place never does.
    expect(await page.getByRole('main').innerText()).not.toMatch(/jordan|anonymous/i);
    await expect(sales(page).first()).toHaveAccessibleName(
      'Marcus Vale PSA 10 2024-25 Panini Prizm #1 · Silver $420 up Dec 20, 2025',
    );

    const lookAtIt = () =>
      page.locator('.sold-bar').evaluate((one) => one.scrollIntoView({ block: 'center' }));
    await lookAtIt();
    await check(page);
    await takePicture(page, 'sold-bar');
    await page.setViewportSize({ width: 1_440, height: 900 });
    await expect(page.getByRole('region', { name: 'Filters' })).toBeVisible();
    await lookAtIt();
    await check(page);
    await takePicture(page, 'sold-bar');
    await page.setViewportSize({ width: 390, height: 844 });

    // Whoever comes back is where they were.
    await lookAtIt();
    const before = await placesOf(page);
    await sales(page).first().click();
    await expect(page).toHaveURL(`/cards/${card?.id}`);
    await expect(page.getByRole('heading', { name: 'Sold prices' })).toBeVisible();
    await page.goBack();
    await expect(sales(page)).toHaveCount(20);
    expect(await placesOf(page)).toEqual(before);
    await sales(page).nth(3).click();
    await expect(page).toHaveURL(`/boxes/${sealedProduct?.id}`);
  });

  for (const [what, width, height, down] of [
    ['a phone', 390, 844, 0],
    ['a phone, further down', 390, 844, 1_100],
    ['a window that is very low', 390, 180, 0],
    ['a tablet', 1_024, 1_366, 0],
    ['a computer', 1_440, 900, 0],
    ['a large window that shows all cards', 1_440, 3_000, 0],
  ] as const) {
    test(`no card moves when the bar arrives: ${what}`, async ({ page }) => {
      const { promise: until, resolve: arrive } = Promise.withResolvers<void>();
      const asked = await makeUp(page, { until });
      await page.setViewportSize({ width, height });
      await page.goto('/cards');
      await expect(tiles(page)).toHaveCount(24);
      await expect.poll(() => asked.length).toBe(1);
      await page.evaluate((y) => scrollTo(0, y), down);
      await page.waitForTimeout(500);
      const before = await placesOf(page);
      expect(before.length).toBeGreaterThanOrEqual(height < 500 ? 0 : 2);
      arrive();
      await expect(sales(page)).toHaveCount(10);
      expect(await placesOf(page)).toEqual(before);
      expect(await page.evaluate(() => scrollY)).toBe(down);
      await expect(page.locator('.tile + .sold-bar')).toHaveCount(1);

      // There is no hole in the row above it, nor after it.
      const gaps = await page.evaluate(() => {
        const rows = Map.groupBy(document.querySelectorAll('.tile'), (one) =>
          Math.round(one.getBoundingClientRect().top + scrollY),
        );
        return new Set([...rows.values()].slice(0, -1).map((row) => row.length)).size;
      });
      expect(gaps).toBe(1);

      // It stands still.
      await page.waitForTimeout(1_000);
      const movement = await page
        .locator('.sold-bar')
        .evaluate((one) => [one.scrollLeft, one.getAnimations({ subtree: true }).length]);
      expect(movement).toEqual([0, 0]);
    });
  }

  test('more cards come below it, and it stays where it is', async ({ page }) => {
    await makeUp(page, { hasMore: true });
    await page.goto('/cards');
    await expect(sales(page)).toHaveCount(10);
    const placeOf = () =>
      page.evaluate(() => {
        const all = [...document.querySelectorAll('.grid > li')];
        return all.findIndex((one) => one.matches('.sold-bar'));
      });
    const before = await placeOf();
    expect(before).toBeGreaterThan(0);
    await tiles(page).last().scrollIntoViewIfNeeded();
    await expect(tiles(page)).toHaveCount(48);
    expect(await placeOf()).toBe(before);
    // Nothing of it is left on a page without it.
    await page.getByRole('button', { name: 'Graded only' }).click();
    await expect(page).toHaveURL('/cards?graded=true');
    await expect(tiles(page).first()).toBeVisible();
    await expect(page.locator('.sold-bar')).toHaveCount(0);
  });

  test('when other cards come, the keys still find it where it is on the screen', async ({
    page,
  }) => {
    const cards = listings(24);
    /** How many cards are before the bar, for the keys and on the screen. */
    const before = () =>
      page.evaluate(() => {
        const all = [...document.querySelectorAll('.grid > li')];
        const y = (one: Element | undefined) => one?.getBoundingClientRect().top ?? NaN;
        const bar = all.findIndex((one) => one.matches('.sold-bar'));
        return { inPage: bar, onScreen: all.filter((one) => y(one) < y(all[bar])).length };
      });
    await makeUp(page, { cards });
    await page.goto('/cards');
    await expect(sales(page)).toHaveCount(10);
    const { inPage, onScreen } = await before();
    expect(inPage).toBe(onScreen);

    // New ones at the top, and the page is as long as it was.
    await page.getByRole('navigation').getByRole('link', { name: 'Show' }).click();
    await expect(tiles(page)).toHaveCount(0);
    const more = [...listings(6), ...cards.slice(0, 18)];
    await makeUp(page, { cards: more });
    await page.clock.setSystemTime(Date.now() + 20_000);
    await page.getByRole('link', { name: 'Cards', exact: true }).click();
    await expect(page.locator(`.tile a[href*="${more[0]?.id}"]`).first()).toBeVisible();
    await expect(sales(page)).toHaveCount(10);
    await expect.poll(before).toEqual({ inPage: onScreen, onScreen });

    // Some above it are gone.
    const fewer = [...more.slice(2), ...listings(2)];
    await makeUp(page, { cards: fewer });
    await comeBack(page, 6 * 60);
    await expect(page.locator(`.tile a[href*="${more[0]?.id}"]`)).toHaveCount(0);
    await expect.poll(before).toEqual({ inPage: onScreen, onScreen });
  });

  for (const how of ['moves it', 'takes it out and puts it in again']) {
    test(`who turns the phone keeps their place in the line, when the browser ${how}`, async ({
      page,
    }) => {
      if (how !== 'moves it') {
        await page.addInitScript(() => Reflect.deleteProperty(Element.prototype, 'moveBefore'));
      }
      await makeUp(page);
      await page.goto('/cards');
      await expect(sales(page)).toHaveCount(10);
      const line = page.locator('.sold-bar');
      const above = () => line.evaluate((one) => one.previousElementSibling?.textContent);
      const last = await above();
      /** The rows have more cards then, or fewer again, so the bar gets another place. */
      const turn = async (width: number, height: number) => {
        const before = await above();
        await page.setViewportSize({ width, height });
        await expect.poll(above).not.toBe(before);
      };
      await line.evaluate((one) => one.scrollTo(900, 0));
      await turn(844, 390);
      expect(await line.evaluate((one) => one.scrollLeft)).toBe(900);
      await turn(390, 844);
      expect(await line.evaluate((one) => one.scrollLeft)).toBe(900);

      const sale = sales(page).nth(6);
      await sale.focus();
      await turn(844, 390);
      await expect(sale).toBeFocused();
      await turn(390, 844);
      await expect(sale).toBeFocused();
      await expect(sale).toBeInViewport({ ratio: 0.9 });
      expect(await above()).toBe(last);
    });
  }

  test('no card moves when enough is sold only while somebody looks at the cards', async ({
    page,
  }) => {
    const cards = listings(24);
    const asked = await makeUp(page, { cards, showBar: false });
    await page.goto('/cards');
    await settle(page);
    expect(asked).toHaveLength(1);
    // The answer is known when the cards come back.
    await page.getByRole('navigation').getByRole('link', { name: 'Show' }).click();
    await expect(tiles(page)).toHaveCount(0);
    await page.getByRole('link', { name: 'Cards', exact: true }).click();
    await expect(tiles(page)).toHaveCount(24);
    // Not every browser holds the page where it is when something comes in above.
    await page.evaluate(() => {
      document.documentElement.style.overflowAnchor = 'none';
      scrollTo(0, 1_100);
    });
    const before = await placesOf(page);
    await makeUp(page, { cards });
    await comeBack(page, 60);
    await expect(sales(page)).toHaveCount(10);
    expect(await placesOf(page)).toEqual(before);
  });

  test('with the keys it is one sale after the other, between the cards above and below it', async ({
    page,
  }) => {
    await makeUp(page);
    await page.goto('/cards');
    await expect(sales(page)).toHaveCount(10);
    const focused = () =>
      page.evaluate(() => {
        const one = document.activeElement;
        const { left, right, top, bottom } = one?.getBoundingClientRect() ?? new DOMRect();
        return {
          name: one?.closest('.sold-bar') ? 'sale' : one?.closest('.tile') ? 'card' : '',
          onPage: top + scrollY,
          isInView: left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight,
        };
      });
    // From the last card above the bar.
    const above = await page.evaluate(() => {
      const last = document.querySelector('.sold-bar')?.previousElementSibling;
      const [link, heart] = last?.querySelectorAll<HTMLElement>('a, button') ?? [];
      (heart ?? link)?.focus();
      return last?.getBoundingClientRect().bottom ?? 0;
    });
    expect(above).toBeGreaterThan(0);
    for (let index = 0; index < 10; index += 1) {
      await page.keyboard.press('Tab');
      await expect(sales(page).nth(index)).toBeFocused();
      await expect.poll(focused).toMatchObject({ name: 'sale', isInView: true });
    }
    const { onPage } = await focused();
    await page.keyboard.press('Tab');
    const next = await focused();
    expect(next.name).toBe('card');
    expect(next.onPage).toBeGreaterThan(onPage);
    await page.keyboard.press('Shift+Tab');
    await expect(sales(page).last()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/cards\/[\da-f-]{36}$/);
  });

  test('it fits on a small phone with large text, and follows a window that gets wider', async ({
    page,
  }) => {
    const long = { player: 'Bartholomew Featherstonehaugh', insertName: 'Downtown', id: letters() };
    await makeUp(page, {
      sales: list(10, [{ card: cardOf(0, long), totalCents: 128_999_950, earlierCents: 100 }]),
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.addInitScript(() => {
      addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.fontSize = '200%';
      });
    });
    await page.goto('/cards');
    await expect(sales(page)).toHaveCount(10);
    await sales(page).first().scrollIntoViewIfNeeded();
    await check(page);
    // Each sale fits on the screen, and no part of a price is cut off.
    const wide = await sales(page).evaluateAll(
      (all) =>
        all.filter(
          (one) =>
            one.getBoundingClientRect().width > document.documentElement.clientWidth ||
            [one, ...one.querySelectorAll('*')].some((part) => {
              const { left, right } = part.getBoundingClientRect();
              const around = one.getBoundingClientRect();
              return left < around.left - 1 || right > around.right + 1;
            }),
        ).length,
    );
    expect(wide).toBe(0);
    await takePicture(page, 'sold-bar-large-text');

    // In a wider window the rows have more cards, and the bar stands between two whole rows again.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
    for (const width of [390, 768, 1_440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const all = [...document.querySelectorAll('.grid > li')];
            const y = (one: Element | undefined) => one?.getBoundingClientRect().top ?? NaN;
            const at = all.findIndex((one) => one.matches('.sold-bar'));
            const columns = all.filter((one) => y(one) === y(all[0])).length;
            const isBetween = y(all[at - 1]) < y(all[at]) && y(all[at]) < y(all[at + 1]);
            return isBetween && at % columns === 0;
          }),
        )
        .toBe(true);
    }
    // A long name is cut off, and leaves no empty room after its price.
    const room = await sales(page)
      .first()
      .evaluate((one) => {
        const inside = [...one.children].map((part) => part.getBoundingClientRect().right);
        return one.getBoundingClientRect().right - Math.max(...inside);
      });
    expect(room).toBeLessThan(16);
  });

  test('it is away while somebody searches or filters, and when too little was sold', async ({
    page,
  }) => {
    const asked = await makeUp(page);
    for (const query of ['q=marcus', 'graded=true', 'seller=dallas_cards', 'maxPriceCents=9000']) {
      await page.goto(`/cards?${query}`);
      await settle(page);
      await expect(bar(page)).toHaveCount(0);
    }
    expect(asked).toEqual([]);
    // An order is no search.
    await page.goto('/cards?sort=newest');
    await expect(sales(page)).toHaveCount(10);
    await page.getByRole('button', { name: 'Graded only' }).click();
    await expect(bar(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Graded only' }).click();
    await expect(sales(page)).toHaveCount(10);

    await page.unrouteAll({ behavior: 'wait' });
    const again = await makeUp(page, { showBar: false });
    await page.goto('/cards');
    await settle(page);
    expect(again).toHaveLength(1);
    await expect(page.getByText('Sold lately')).toHaveCount(0);
  });

  test('the page is the same without it when the sales do not come', async ({ page }) => {
    const asked = await makeUp(page, { showBar: false });
    await page.goto('/cards');
    await settle(page);
    const html = () => page.locator('main').evaluate((one) => one.innerHTML);
    const usual = await html();
    expect(asked).toHaveLength(1);
    await refuse(page, 'GET /v1/feed', { status: 503, times: 100 });
    await page.unroute('**/v1/feed*');
    // The same cards as before.
    await page.reload();
    await settle(page);
    expect(asked).toHaveLength(1);
    expect(await html()).toBe(usual);
  });
});

test('without payments there is no bar, and nobody asks for the sales', async ({ page }) => {
  const asked = await makeUp(page);
  await page.goto('/cards');
  await settle(page);
  await expect(tiles(page)).toHaveCount(24);
  await expect(page.getByText('Sold lately')).toHaveCount(0);
  expect(asked).toEqual([]);
});
