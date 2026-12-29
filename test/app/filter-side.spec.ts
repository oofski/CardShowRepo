import type { Page, Request } from '@playwright/test';

import type { Input } from '../../apps/web/src/api/call.ts';
import { test as hostTest } from './front.ts';
import {
  check,
  expect,
  type Item,
  measure,
  type People,
  type Person,
  stopTime,
  takePicture,
  test,
} from './person.ts';

// On a computer the filters stand beside the cards all the time. On a phone and on a tablet a sheet has them.

const HOUR = 60 * 60_000;
const at = (hours: number) => new Date(Date.now() + hours * HOUR);

const side = (page: Page) => page.getByRole('region', { name: 'Filters' });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Filters' });
const sheetButton = (page: Page) => page.getByRole('button', { name: /^Filters/ });
const oneSwitch = (page: Page, name: string) =>
  side(page).getByRole('switch', { name: new RegExp(`^${name}`) });
const cards = (page: Page) => page.locator('.tile');
/** The number of cards stands at one place only. */
const count = (page: Page, text: string) => page.getByText(text, { exact: true });

async function resize(page: Page, width: number, height = 850): Promise<void> {
  await page.setViewportSize({ width, height });
}
async function largeText(page: Page, percent: number): Promise<void> {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
  }, percent);
}

type Values = Omit<Input<'POST /v1/items'>['body'], 'card' | 'sellerId'>;
type Card = NonNullable<Input<'POST /v1/items'>['body']['card']>;
let numbers = 0;
/** One that is for sale, and different from those of addItem(). */
async function addCard(seller: Person, card: Partial<Card>, values: Values = {}): Promise<void> {
  numbers += 1;
  const cardNumber = `${process.env['TEST_WORKER_INDEX']}-${numbers}-${Date.now()}`;
  const { id } = await seller.ask('POST /v1/items', {
    body: {
      sellerId: seller.sellerId,
      card: {
        sport: 'basketball',
        brand: 'Panini',
        year: '2024-25',
        setName: 'Prizm',
        cardNumber,
        player: 'Marcus Vale',
        ...card,
      },
      ships: false,
      ...values,
    },
  });
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: [id], visibility: 'live' },
  });
}

/** Four cards, and each filter finds others of them. The show is on for long, so the first page of shows has it. */
async function addFour(people: People) {
  const showId = await people.addShow({ startsAt: at(-39), endsAt: at(6) });
  const seller = await people.addSeller({ showId });
  await people.addItem(seller, { priceCents: 42_000 });
  await people.addItem(seller, { priceCents: 125_000 });
  await addCard(seller, { sport: 'baseball', year: '2019', isRookie: true }, { priceCents: 5_000 });
  await addCard(seller, { sport: 'football', year: '2021', isAutograph: true }); // "Ask me"
  return { seller, list: `/cards?seller=${seller.handle}` };
}

async function open(page: Page, address: string, width = 1_280): Promise<void> {
  await resize(page, width);
  await page.goto(address);
  await expect(side(page).getByRole('button', { name: 'Clear filters' })).toBeVisible();
}

/** The searches from now on, without those for the next page. */
function searchesOf(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (request: Request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname === '/v1/listings') asked.push(search);
  });
  return asked;
}

test('each switch beside the cards works at once, and stands in the address', async ({
  people,
  page,
}) => {
  const { seller, list } = await addFour(people);
  // Whoever has opened the page of a show while it is on is there.
  await page.goto(`/shows/${seller.showId}`);
  await expect(page.getByText('Sellers who use this app')).toBeVisible();
  await open(page, list);
  await expect(count(page, '4 cards')).toBeVisible();
  await expect(cards(page)).toHaveCount(4);
  const steps = await page.evaluate(() => history.length);

  for (const [name, filter, found] of [
    ['At the show', `showId=${seller.showId}`, 4],
    ['Graded', 'graded=true', 2],
    ['Rookies', 'rookie=true', 1],
    ['Autographs', 'autograph=true', 1],
    ['With a price', 'priced=true', 3],
  ] as const) {
    const one = oneSwitch(page, name);
    await expect(one).not.toBeChecked();
    await one.click();
    await expect(one).toBeChecked();
    await expect(page).toHaveURL((url) => url.search.includes(filter));
    await expect(count(page, found === 1 ? '1 card' : `${found} cards`)).toBeVisible();
    await expect(cards(page)).toHaveCount(found);
    await one.click();
    await expect(page).toHaveURL(list);
    await expect(cards(page)).toHaveCount(4);
  }
  await side(page).getByLabel('Sport').selectOption('Baseball');
  await expect(page).toHaveURL(`/cards?sport=baseball&seller=${seller.handle}`);
  await expect(cards(page)).toHaveCount(1);
  await oneSwitch(page, 'Autographs').click();
  await expect(count(page, '0 cards')).toBeVisible();
  await expect(page.getByText(/^No card fits\./)).toBeVisible();

  // A filter is no step back.
  expect(await page.evaluate(() => history.length)).toBe(steps);
});

test('an amount and a year work after a pause, and one that nobody can read is not sent', async ({
  people,
  page,
}) => {
  const { seller, list } = await addFour(people);
  await open(page, list);
  await expect(cards(page)).toHaveCount(4);
  const asked = searchesOf(page);
  const [from, to] = [page.getByLabel('Price from'), page.getByLabel('Price to')];
  const year = page.getByLabel('Year from');

  await stopTime(page);
  await from.pressSequentially('400');
  await page.clock.runFor(490);
  await expect(page).toHaveURL(list);
  await page.clock.runFor(20);
  await expect(page).toHaveURL(`/cards?minPriceCents=40000&seller=${seller.handle}`);
  await expect(cards(page)).toHaveCount(2);
  expect(asked).toHaveLength(1); // and not one for each number
  await expect(from).toBeFocused();

  await year.pressSequentially('20');
  await page.clock.runFor(400);
  await expect(year).toHaveAccessibleDescription(''); // nobody is corrected while they type
  await page.clock.runFor(200);
  await expect(year).toHaveAccessibleDescription('Write the year as 2024.');
  await year.fill('2020');
  await expect(year).toHaveAccessibleDescription('');
  await page.clock.runFor(600);
  await expect(page).toHaveURL(`/cards?minPriceCents=40000&minYear=2020&seller=${seller.handle}`);
  const sent = asked.length;

  // "1,25" can be 1.25 or a slip in 1,250.
  await to.fill('1,25');
  await page.clock.runFor(600);
  await expect(to).toHaveAccessibleDescription('Write it as 40 or 40.50.');
  await to.fill('99999999999');
  await page.clock.runFor(600);
  await expect(to).toHaveAccessibleDescription('This is more than $10,000,000.');
  await expect(page).toHaveURL(`/cards?minPriceCents=40000&minYear=2020&seller=${seller.handle}`);
  expect(asked).toHaveLength(sent);
  // The rest works all the same, and what is wrong stays there to be corrected.
  await oneSwitch(page, 'Graded').click();
  await expect(page).toHaveURL(
    `/cards?graded=true&minPriceCents=40000&minYear=2020&seller=${seller.handle}`,
  );
  await expect(to).toHaveValue('99999999999');
  await expect(to).toHaveAccessibleDescription('This is more than $10,000,000.');
  await page.clock.resume();
  await check(page);

  // Whoever goes on to the next field does not wait.
  await stopTime(page);
  await to.fill('1,000');
  await page.keyboard.press('Tab');
  await expect(page).toHaveURL(
    `/cards?graded=true&minPriceCents=40000&maxPriceCents=100000&minYear=2020&seller=${seller.handle}`,
  );
  await expect(to).toHaveValue('1,000');
  await page.clock.resume();
  await expect(cards(page)).toHaveCount(1);
  // Half of an amount would read as another one.
  await to.fill('12,500.50');
  expect(await to.evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
});

test('one button clears the filters, and leaves the words and what a link was about', async ({
  people,
  page,
}) => {
  const { seller } = await addFour(people);
  const others =
    'sport=basketball&graded=true&autograph=true&rookie=true&priced=true' +
    '&minPriceCents=100&maxPriceCents=20000&minYear=2020&maxYear=2024';
  await open(
    page,
    `/cards?q=vale&${others}&seller=${seller.handle}&showId=${seller.showId}&sort=price_low`,
  );
  await expect(count(page, '0 cards')).toBeVisible();
  await expect(page.getByLabel('Price to')).toHaveValue('200');
  await expect(page.getByLabel('Year to')).toHaveValue('2024');
  await expect(side(page).getByLabel('Sport')).toHaveValue('basketball');
  await page.getByLabel('Year from').fill('99');
  await side(page).getByRole('button', { name: 'Clear filters' }).click();
  await expect(page).toHaveURL(`/cards?q=vale&seller=${seller.handle}&sort=price_low`);
  for (const name of ['Price from', 'Price to', 'Year from', 'Year to']) {
    await expect(page.getByLabel(name)).toHaveValue('');
  }
  await expect(side(page).getByRole('switch', { checked: true })).toHaveCount(0);
  await expect(side(page).getByLabel('Sport')).toHaveValue('any');
  await expect(count(page, '2 cards')).toBeVisible();

  // What a link was about stands above the cards, and can be taken away.
  const chips = page.locator('.top .chip');
  await expect(chips).toHaveText(['Look up a slab', `@${seller.handle}`]);
  await expect(page.getByLabel('Sort')).toHaveValue('price_low');
  await page.getByRole('button', { name: `@${seller.handle}` }).click();
  await expect(page).toHaveURL('/cards?q=vale&sort=price_low');
  await expect(chips).toHaveText(['Look up a slab']);
  await chips.click();
  await expect(page).toHaveURL('/look-up');
});

test('going back changes the fields too', async ({ people, page }) => {
  const { seller, list } = await addFour(people);
  await open(page, list);
  await oneSwitch(page, 'Graded').click();
  await page.getByLabel('Price from').fill('1,000');
  await page.getByLabel('Year to').fill('2025');
  const first = `/cards?graded=true&minPriceCents=100000&maxYear=2025&seller=${seller.handle}`;
  await expect(page).toHaveURL(first);
  await page.getByRole('searchbox', { name: 'Search cards' }).fill('marcus');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(first.replace('?', '?q=marcus&'));

  await oneSwitch(page, 'Graded').click();
  await side(page).getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Price from').fill('40');
  await page.getByLabel('Year to').fill('');
  await page.getByLabel('Year from').fill('99'); // and nobody can read that
  await expect(page).toHaveURL(
    `/cards?q=marcus&sport=basketball&minPriceCents=4000&seller=${seller.handle}`,
  );
  await page.goBack();
  await expect(page).toHaveURL(first);
  await expect(oneSwitch(page, 'Graded')).toBeChecked();
  await expect(side(page).getByLabel('Sport')).toHaveValue('any');
  await expect(page.getByLabel('Price from')).toHaveValue('1,000');
  await expect(page.getByLabel('Year to')).toHaveValue('2025');
  await expect(page.getByLabel('Year from')).toHaveValue('');
  await expect(cards(page)).toHaveCount(1);

  // A link that is wrong says where, before anybody has typed anything.
  await page.goto(`${list}&minYear=abc`);
  const year = page.getByLabel('Year from');
  await expect(year).toHaveValue('abc');
  await expect(year).toHaveAccessibleDescription('Write the year as 2024.');
  await year.fill('');
  await expect(page).toHaveURL(list);
  await expect(cards(page)).toHaveCount(4);
});

test('below 1200 px there is the sheet and nothing beside the cards, and never both', async ({
  people,
  page,
}) => {
  const { seller, list } = await addFour(people);
  await resize(page, 390);
  await page.goto(`${list}&priced=true`);
  /** Each filter is there once, or a screen reader hears it twice. */
  const isInSheet = async () => {
    await expect(sheetButton(page)).toBeVisible();
    await expect(side(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Graded' })).toBeVisible();
    await expect(page.getByLabel('Sport')).toHaveCount(0);
  };
  const isBeside = async () => {
    await expect(side(page).getByLabel('Sport')).toBeVisible();
    await expect(sheetButton(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Graded' })).toHaveCount(0);
    await expect(page.getByLabel('Sport')).toHaveCount(1);
  };
  await expect(count(page, '3 cards')).toBeVisible();
  await isInSheet();
  // The width changes while the page is open.
  await resize(page, 1_200);
  await isBeside();
  await expect(oneSwitch(page, 'With a price')).toBeChecked();
  await expect(count(page, '3 cards')).toHaveCount(1);
  await oneSwitch(page, 'Graded').click();
  await expect(count(page, '2 cards')).toHaveCount(1);
  await resize(page, 1_199);
  await isInSheet();
  await expect(count(page, '2 cards')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Graded' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Somebody turns a tablet while the sheet is open: what they have typed is still there, and they can go on.
  await page.getByRole('button', { name: 'Filters (1)' }).click();
  await sheet(page).getByLabel('Price from').fill('1,000');
  await resize(page, 1_280);
  await expect(sheet(page).getByLabel('Price from')).toHaveValue('1,000');
  await expect(side(page)).toHaveCount(0);
  await sheet(page).getByRole('button', { name: 'Show 1 card' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await isBeside();
  await expect(page).toHaveURL(
    `/cards?graded=true&priced=true&minPriceCents=100000&seller=${seller.handle}`,
  );
  await expect(page.getByLabel('Price from')).toHaveValue('1,000');
});

test('nothing moves when the filters arrive', async ({ people, page }) => {
  const { list } = await addFour(people);
  await resize(page, 1_199);
  // The clock stands still, so the app does not load the rest by itself.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.goto(list);
  await expect(async () => {
    await page.clock.runFor(50);
    await expect(cards(page)).toHaveCount(4, { timeout: 200 });
  }).toPass();
  const { promise, resolve: letGo } = Promise.withResolvers<void>();
  let isAsked = false;
  await page.route('**/_next/static/**/*.js', async (route) => {
    isAsked = true;
    await promise;
    await route.continue();
  });
  await resize(page, 1_280);
  await expect.poll(() => isAsked).toBe(true);
  /** Of the cards, the sort above them, and the bar. */
  const places = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.tile, main .bare, .top, main')].map((one) => {
        const { x, y, width } = one.getBoundingClientRect();
        return [x, y, width];
      }),
    );
  const before = await places();
  expect(before).toHaveLength(7);
  expect(await page.getByLabel('Sport').count()).toBe(0);
  letGo();
  await expect(side(page).getByLabel('Sport')).toBeVisible();
  expect(await places()).toEqual(before);
});

test('without payments nobody reads about shipping there', async ({ people, page }) => {
  const { list } = await addFour(people);
  await open(page, `${list}&ships=true`);
  await expect(count(page, '4 cards')).toBeVisible();
  await expect(side(page)).not.toHaveText(/\bship/i);
  await expect(side(page).getByRole('switch', { checked: true })).toHaveCount(0);
});

test.describe('with payments', () => {
  test.use({ payments: 'on' });
  test('there is a switch for cards that ship', async ({ people, page }) => {
    const seller = await people.addSeller();
    await people.allowPayouts(seller);
    await people.addItem(seller, { ships: true, hasPhoto: true });
    await people.addItem(seller);
    await open(page, `/cards?seller=${seller.handle}`);
    await expect(count(page, '2 cards')).toBeVisible();
    await oneSwitch(page, 'Ships to me').click();
    await expect(page).toHaveURL(`/cards?ships=true&seller=${seller.handle}`);
    await expect(count(page, '1 card')).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
  });
});

test('the filters fit beside the cards, also with large letters, and the keys reach them', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const items: Item[] = [];
  for (let index = 0; index < 9; index += 1) {
    items.push(await people.addItem(seller, { priceCents: 1_000 + index }));
  }
  await open(page, `/cards?seller=${seller.handle}`);
  await expect(cards(page)).toHaveCount(items.length);
  for (const [width, height, text, columns] of [
    [1_200, 850, 100, 2],
    [1_440, 900, 100, 4],
    [1_920, 1_080, 100, 4],
    [1_200, 850, 200, 1],
    [1_440, 900, 200, 1],
  ] as const) {
    await resize(page, width, height);
    await largeText(page, text);
    await check(page);
    const found = await page.evaluate(() => {
      const grid = document.querySelector('main .grid');
      const place = document.querySelector('.filter-side');
      return {
        columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
        cutOff: place ? place.scrollWidth - place.clientWidth : -1,
        isBeside:
          (place?.getBoundingClientRect().right ?? 0) < (grid?.getBoundingClientRect().x ?? 0),
      };
    });
    expect(found.columns, `${width} px, ${text}%`).toBeGreaterThanOrEqual(columns);
    expect(found, `${width} px, ${text}%`).toMatchObject({ cutOff: 0, isBeside: true });
    await takePicture(page, `filter-side-${text}`);
  }
  await largeText(page, 100);
  await resize(page, 1_280);

  // The keys go from the search to the filters, and a filter keeps the focus.
  const graded = oneSwitch(page, 'Graded');
  await graded.focus();
  await page.keyboard.press('Space');
  await expect(page).toHaveURL(`/cards?graded=true&seller=${seller.handle}`);
  await expect(cards(page)).toHaveCount(items.length);
  await expect(graded).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(oneSwitch(page, 'Rookies')).toBeFocused();
  for (const name of ['With a price', 'Sport', 'Price from', 'Price to', 'Year from', 'Year to']) {
    await expect(async () => {
      await page.keyboard.press('Tab');
      await expect(side(page).getByLabel(name)).toBeFocused({ timeout: 200 });
    }).toPass();
  }
  await page.keyboard.press('Tab');
  await expect(side(page).getByRole('button', { name: 'Clear filters' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Sort')).toBeFocused();

  // It stays in view next to a long list, and what does not fit is reached without moving the cards.
  await resize(page, 1_280, 600);
  await page.evaluate(() => scrollTo(0, 500));
  const place = async () =>
    page.evaluate(() => {
      const [top, bar] = ['.filter-side', '.top'].map((name) =>
        document.querySelector(name)?.getBoundingClientRect(),
      );
      return {
        isBelowBar: (top?.top ?? 0) >= (bar?.bottom ?? 0),
        end: (top?.bottom ?? 0) <= innerHeight,
      };
    });
  expect(await place()).toEqual({ isBelowBar: true, end: true });
  await expect(side(page).getByRole('button', { name: 'Clear filters' })).not.toBeInViewport();
  await page.mouse.move(400, 300);
  await page.mouse.wheel(0, 300);
  await expect(side(page).getByRole('button', { name: 'Clear filters' })).toBeInViewport();
  expect(await page.evaluate(() => scrollY)).toBe(500);
  expect((await measure(page)).tooWide).toBe(0);
});

hostTest('the filters beside the cards hold up no new version', async ({ host, page }) => {
  const nameOf = () => page.locator('meta[name=application-name]').getAttribute('content');
  const isInCharge = () =>
    page.evaluate(() => navigator.serviceWorker.controller?.state === 'activated');
  await host.deploy({ settings: { APP_NAME: 'One' } });
  await resize(page, 1_280);
  await page.goto('/cards?graded=true&minYear=2020');
  await expect(page.getByLabel('Year from')).toHaveValue('2020');
  await expect.poll(isInCharge, { timeout: 20_000 }).toBe(true);
  await host.deploy({ settings: { APP_NAME: 'Two' } });
  // Somebody looks at another window, and the app may load again by itself. Nothing is lost: all of it is in the address.
  await page.evaluate(async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    const found = await navigator.serviceWorker.getRegistration();
    found?.update().catch(() => {});
  });
  await expect.poll(nameOf, { timeout: 30_000 }).toBe('Two');
  await expect(page.getByLabel('Year from')).toHaveValue('2020');
  await expect(oneSwitch(page, 'Graded')).toBeChecked();
});
