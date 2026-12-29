import { randomInt } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import { money } from '../../apps/web/src/text/money.ts';
import { check, expect, letters, type Person, takePicture, test } from './person.ts';

// The chart in "Sold prices". Only sales over the app count, and they need payments, so all of them are made up here.
// What the API counts is in apps/api/test/sales-history.test.ts, and where each dot is in apps/web/test/sales-chart.test.ts.

type History = Answer<'GET /v1/cards/{cardId}/sales-history'>;
type Market = Answer<'GET /v1/cards/{cardId}/market'>;
type Comps = Answer<'GET /v1/cards/{cardId}/comps'>;
type Slab = Market['grades'][number]['slab'];

const DAY = 86_400_000;
/** The same day on every clock: the API counts them in UTC. */
const dayOf = (ago: number) => new Date(Date.now() - ago * DAY).toISOString().slice(0, 10);
const DAYS = { '30d': 30, '90d': 90, '1y': 365 } as const;

interface Sale {
  /** So many days ago. */
  ago: number;
  cents: number;
}
/** By the name of the grade, and "Raw" also for a box. */
type Sold = Record<string, readonly Sale[]>;

const nameOf = (slab: Slab) => (slab ? `${slab.grader} ${slab.grade}` : 'Raw');
/** The newest day first, and within a day the highest price, as the API does it. */
const inOrder = (sales: readonly Sale[]) =>
  sales.toSorted((a, b) => a.ago - b.ago || b.cents - a.cents);

/** 3 in 30 days, 14 in 90 days and 23 in a year. Two are of one day. */
const TENS: readonly Sale[] = [
  { ago: 4, cents: 41_000 },
  { ago: 11, cents: 38_950 },
  { ago: 11, cents: 43_500 },
  ...Array.from({ length: 11 }, (_, index) => ({
    ago: 33 + index * 5,
    cents: 36_000 + ((index * 3_700) % 11_000),
  })),
  ...Array.from({ length: 9 }, (_, index) => ({
    ago: 101 + index * 29,
    cents: 31_000 + index * 900,
  })),
];
const within = (days: number, sales: readonly Sale[]) =>
  inOrder(sales.filter(({ ago }) => ago < days));

/** What this phone gets, and the histories that it asks for. `points`: no more than that many come. */
async function makeUp(
  page: Page,
  sold: Sold,
  { points = 500, until }: { points?: number; until?: Promise<void> } = {},
): Promise<string[]> {
  const asked: string[] = [];
  await page.route(/\/v1\/(?:cards|boxes)\/[^/]+\/market$/, async (route) => {
    const response = await route.fetch();
    const market = (await response.json()) as Market;
    const grades = market.grades.map((group) => {
      const [last] = inOrder(sold[nameOf(group.slab)] ?? []);
      const sales = {
        count: sold[nameOf(group.slab)]?.length ?? 0,
        lastCents: last?.cents ?? null,
        lastSoldOn: last === undefined ? null : dayOf(last.ago),
        typical: null,
      };
      return { ...group, sales };
    });
    await route.fulfill({ response, json: { ...market, grades } });
  });
  await page.route(/\/v1\/cards\/[^/]+\/comps\b/, async (route) => {
    const response = await route.fetch();
    const comps = (await response.json()) as Comps;
    const query = new URL(route.request().url()).searchParams;
    const wanted = query.has('raw')
      ? 'Raw'
      : query.has('grader') && `${query.get('grader')} ${query.get('grade')}`;
    const sales = Object.entries(sold).flatMap(([name, all]) => {
      if (wanted && wanted !== name) return [];
      const [grader = '', grade = ''] = name.split(' ');
      const slab = name === 'Raw' ? null : { grader: grader as 'PSA', grade };
      return inOrder(all).map(({ ago, cents }) => ({
        slab,
        totalCents: cents,
        soldOn: dayOf(ago),
        source: 'own' as const,
      }));
    });
    const json = { ...comps, sales: sales.slice(0, 20), count: sales.length };
    await route.fulfill({ response, json });
  });
  await page.route(/\/v1\/(?:cards|boxes)\/[^/]+\/sales-history\b/, async (route) => {
    const { pathname, search, searchParams: query } = new URL(route.request().url());
    asked.push(`${pathname.split('/')[2]}${search}`);
    const range = query.get('range') as History['range'];
    const name = query.has('grade') ? `${query.get('grader')} ${query.get('grade')}` : 'Raw';
    const all = within(DAYS[range], sold[name] ?? []);
    const prices = all.map(({ cents }) => cents);
    const some = all.slice(0, points).map(({ ago, cents }) => ({
      soldOn: dayOf(ago),
      totalCents: cents,
      source: 'own' as const,
    }));
    // The API answers for a real card. Only the sales come from here.
    const response = await route.fetch();
    if (range === '1y') await until;
    const json: History = {
      ...((await response.json()) as History),
      count: all.length,
      highCents: all.length === 0 ? null : Math.max(...prices),
      lowCents: all.length === 0 ? null : Math.min(...prices),
      last: some[0] ?? null,
      points: some,
      leftOut: all.length - some.length,
    };
    await route.fulfill({ response, json });
  });
  return asked;
}

const panel = (page: Page) => page.getByRole('main').locator('details.panel');
const open = (page: Page) =>
  page.getByRole('heading', { name: 'Sold prices', exact: true }).click();
const chip = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true });
const figure = (page: Page) => panel(page).getByRole('figure');
const dots = (page: Page) => figure(page).getByRole('img');
const fact = (page: Page, name: string) =>
  panel(page).getByRole('term').filter({ hasText: name }).locator('xpath=following-sibling::dd');
const total = (page: Page) => panel(page).locator('p[role="status"]');
const latest = (page: Page) => panel(page).getByRole('region', { name: 'Latest sales' });
const more = (page: Page) => latest(page).getByRole('button', { name: 'More' });
/** Also while it is closed. */
const table = (page: Page) => figure(page).locator('table');
const tell = (page: Page) =>
  panel(page).getByRole('button', { name: 'Tell me when one is for sale' });
/** The page of one card has the button near the price, and not in the panel. */
const tellAt = (page: Page, path: string) =>
  path.startsWith('/items/') ? page.getByRole('button', { name: 'Add price alert' }) : tell(page);
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Tell me when one is for sale' });

/** Everything that the panel says about the sales agrees with what the API has sent. */
async function agree(page: Page, sales: readonly Sale[]): Promise<void> {
  const prices = sales.map(({ cents }) => cents);
  await expect(total(page)).toHaveText(`${sales.length} ${sales.length === 1 ? 'sale' : 'sales'}`);
  await expect(dots(page)).toHaveCount(sales.length);
  await expect(fact(page, 'High')).toHaveText(money(Math.max(...prices)));
  await expect(fact(page, 'Low')).toHaveText(money(Math.min(...prices)));
  await expect(fact(page, 'Last sale')).toContainText(money(sales[0]?.cents ?? NaN));
  const names = await dots(page).evaluateAll((all) =>
    all.map((one) => one.getAttribute('aria-label') ?? ''),
  );
  // The oldest is on the left. In the table and in the list the newest comes first.
  expect(names.toReversed().map((name) => name.split(': ')[1])).toEqual(prices.map(money));
  const rows = await table(page).locator('tbody tr').allTextContents();
  expect(rows).toEqual(names.toReversed().map((name) => name.replace(': ', '')));
  const shown = await latest(page).getByRole('definition').allTextContents();
  expect(shown).toEqual(prices.slice(0, 10).map(money));
}

/** A card in several grades, for sale to everyone. Gives the copies in the same order, and the card. */
async function addCopies(seller: Person, grades: readonly (string | null)[]) {
  const card = {
    sport: 'basketball' as const,
    brand: 'Panini',
    year: '2024-25',
    setName: 'Prizm',
    cardNumber: letters(8),
    player: `Marcus ${letters(8)}`,
  };
  const itemIds: string[] = [];
  for (const grade of grades) {
    const certNumber = String(randomInt(1e7, 1e8));
    const slab = grade === null ? {} : { slab: { grader: 'PSA' as const, grade, certNumber } };
    const { id } = await seller.ask('POST /v1/items', {
      body: { sellerId: seller.sellerId, card, ...slab, priceCents: 42_000, ships: false },
    });
    itemIds.push(id);
  }
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds, visibility: 'live' },
  });
  const { card: listed } = await seller.ask('GET /v1/listings/{itemId}', {
    path: { itemId: itemIds[0] ?? '' },
  });
  return { itemIds, cardId: listed?.id ?? '' };
}
async function addBox(seller: Person): Promise<string> {
  const { id } = await seller.ask('POST /v1/items', {
    body: {
      sellerId: seller.sellerId,
      sealedProduct: {
        sport: 'golf',
        brand: 'Upper Deck',
        year: '2001',
        name: `Golf ${letters()}`,
        boxType: 'hobby_box',
      },
      priceCents: 12_500,
      ships: false,
    },
  });
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: [id], visibility: 'live' },
  });
  const { sealedProduct } = await seller.ask('GET /v1/listings/{itemId}', { path: { itemId: id } });
  return sealedProduct?.id ?? '';
}

/** What the open sheet asks for. */
async function wanted(page: Page): Promise<(string | null | undefined)[]> {
  await expect(sheet(page)).toBeVisible();
  const kind = await sheet(page)
    .getByRole('radio', { checked: true })
    .evaluate((one) => one.closest('label')?.textContent);
  const lists = await sheet(page)
    .getByRole('combobox')
    .evaluateAll((all) => all.map((one) => (one as HTMLSelectElement).value));
  return [kind, ...lists];
}

// With a word in the address the web server hands over nothing, and the app asks for all of it: so the made-up sales count.
const allCopies = (cardId: string, query = 'look') => `/cards/${cardId}?${query}`;

/** As the whole page, for a person to look at. */
async function takeWidePictures(page: Page, name: string, place: Locator): Promise<void> {
  for (const width of [390, 1_440]) {
    await page.setViewportSize({ width, height: 900 });
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width, height });
    await expect(place).toBeVisible();
    await takePicture(page, name);
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

test('the page of a card has a chart, the numbers and the latest sales, for each range', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { hasPhoto: true });
  const { promise: until, resolve: letGo } = Promise.withResolvers<void>();
  const asked = await makeUp(page, { 'PSA 10': TENS }, { until });
  await page.goto(`/items/${id}`);
  await expect(page.getByRole('heading', { name: 'Sold prices' })).toBeVisible();
  await expect(panel(page).getByRole('button', { name: '90D' })).toHaveCount(0);
  expect(asked).toEqual([]);

  await open(page);
  await expect(chip(page, '90D')).toHaveAttribute('aria-pressed', 'true');
  await expect(figure(page)).toHaveAccessibleName('PSA 10');
  await agree(page, within(90, TENS));
  await expect(latest(page).getByRole('term')).toHaveCount(10);
  await expect(panel(page).getByText('Sales at a table are not counted.')).toBeVisible();
  await expect(panel(page).getByRole('link', { name: 'Look up sold prices' })).toHaveCount(2);
  await expect(panel(page).getByText(/ has the most sales/)).toHaveCount(0);
  await expect(panel(page).getByText(/^The newest /)).toHaveCount(0);
  await expect(tell(page)).toHaveCount(0); // the page has "Add price alert"
  await check(page);
  await takeWidePictures(page, 'sales-history', figure(page));

  // Four more than ten. The rest comes with a tap, and never by itself.
  await latest(page).getByRole('term').last().scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 2_000);
  await expect(latest(page).getByRole('term')).toHaveCount(10);
  await more(page).click();
  await expect(latest(page).getByRole('term')).toHaveCount(14);
  await expect(more(page)).toHaveCount(0);

  await chip(page, '30D').click();
  await expect(chip(page, '30D')).toHaveAttribute('aria-pressed', 'true');
  await agree(page, within(30, TENS));
  await expect(more(page)).toHaveCount(0);
  await expect(figure(page).locator('.sales-line')).toHaveCount(0); // three dots make no line

  // Nobody reads the numbers of 30 days below "1Y".
  await chip(page, '1Y').click();
  await expect(chip(page, '1Y')).toHaveAttribute('aria-pressed', 'true');
  await expect(total(page)).toHaveText('');
  await expect(dots(page)).toHaveCount(0);
  letGo();
  await agree(page, within(365, TENS));
  await expect(figure(page).locator('.sales-line')).toHaveCount(1);
  await more(page).click();
  await expect(latest(page).getByRole('term')).toHaveCount(20);
  await more(page).click();
  await expect(latest(page).getByRole('term')).toHaveCount(23);
  await takePicture(page, 'sales-history-year');
  expect(asked).toEqual(
    ['90d', '30d', '1y'].map((range) => `cards?range=${range}&grader=PSA&grade=10`),
  );
});

test('a range that takes long says so, without the numbers of the one before', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const { promise: until, resolve: letGo } = Promise.withResolvers<void>();
  const asked = await makeUp(page, { 'PSA 10': TENS }, { until });
  await page.goto(`/items/${id}`);
  await open(page);
  await agree(page, within(90, TENS));
  const before = await panel(page).boundingBox();

  await chip(page, '1Y').click();
  await expect(total(page)).toHaveText('');
  await expect(figure(page)).toHaveCount(0);
  await expect(fact(page, 'Low')).toHaveCount(0);
  await expect(latest(page)).toHaveCount(0);
  // The page does not jump below the finger.
  expect((await panel(page).boundingBox())?.height).toBe(before?.height);

  // After 8 seconds.
  await expect(panel(page).getByText('This takes long. The Wi-Fi may be full.')).toBeVisible();
  await expect(total(page)).toHaveText('');
  await expect(fact(page, 'Low')).toHaveCount(0);
  await check(page);
  await panel(page).evaluate((one) => one.scrollIntoView());
  await takePicture(page, 'sales-history-long');
  await panel(page).getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => asked.filter((one) => one.includes('range=1y'))).toHaveLength(2);
  letGo();
  await agree(page, within(365, TENS));
  await expect(panel(page).getByRole('button', { name: 'Try again' })).toHaveCount(0);
});

test('a range without a sale says so, and one tap shows the year', async ({ people, page }) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const old = [{ ago: 120, cents: 35_000 }];
  await makeUp(page, { 'PSA 10': old });
  await page.goto(`/items/${id}`);
  await open(page);
  await expect(
    panel(page).getByText('No sales in the last 90 days.', { exact: true }),
  ).toBeVisible();
  await expect(figure(page)).toHaveCount(0);
  await expect(latest(page)).toHaveCount(0);
  await chip(page, '30D').click();
  await expect(
    panel(page).getByText('No sales in the last 30 days.', { exact: true }),
  ).toBeVisible();
  await check(page);
  await takePicture(page, 'sales-history-none');
  await panel(page).getByRole('button', { name: 'Show 1 year' }).click();
  await expect(chip(page, '1Y')).toHaveAttribute('aria-pressed', 'true');
  await agree(page, old);
  await expect(chip(page, '1Y')).toBeFocused(); // the button has gone
  await check(page);
});

test('all copies begin with the grade that has the most sales, and the alert is for that one', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { cardId } = await addCopies(seller, ['10', '9', null]);
  const nines = TENS.slice(0, 8);
  const raw = [{ ago: 2, cents: 8_000 }];
  const sold: Sold = { 'PSA 10': TENS.slice(0, 6), 'PSA 9': nines, Raw: raw };
  const asked = await makeUp(page, sold);
  const words = 'PSA 9 has the most sales in the last year. Choose another grade above.';
  await page.goto(allCopies(cardId));
  await open(page);
  await expect(panel(page).getByText(words)).toBeVisible();
  await expect(figure(page)).toHaveAccessibleName('PSA 9');
  await agree(page, inOrder(nines));
  await check(page);
  await takeWidePictures(page, 'sales-history-all', figure(page));

  // The range stays with the next grade, and the numbers of two grades never stand together.
  await chip(page, '1Y').click();
  await page.getByRole('button', { name: /^PSA 10 / }).click();
  await expect(figure(page)).toHaveAccessibleName('PSA 10');
  await agree(page, inOrder(sold['PSA 10'] ?? []));
  await expect(panel(page).getByText(words)).toHaveCount(0);
  await expect(chip(page, '1Y')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^Raw / }).click();
  await expect(figure(page)).toHaveAccessibleName('Raw');
  await agree(page, raw);
  expect(asked).toEqual([
    'cards?range=90d&grader=PSA&grade=9',
    'cards?range=1y&grader=PSA&grade=9',
    'cards?range=1y&grader=PSA&grade=10',
    'cards?range=1y&raw=true',
  ]);
});

test('with all copies it only says what is true about the grade that it begins with', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { cardId } = await addCopies(seller, ['10', '9', null]);
  const above = 'Choose another grade above.';
  const one = [{ ago: 5, cents: 40_000 }];
  for (const [sold, name, words] of [
    // Two grades have the same number of sales.
    [{ 'PSA 10': one, 'PSA 9': one }, 'PSA 10', `This is PSA 10. ${above}`],
    [{ 'PSA 9': one, Raw: one }, 'PSA 9', `This is PSA 9. ${above}`],
    // The most sales of a year, and none of them in 90 days.
    [
      { 'PSA 10': one, 'PSA 9': [200, 210].map((ago) => ({ ago, cents: 30_000 })) },
      'PSA 9',
      `PSA 9 has the most sales in the last year. ${above}`,
    ],
  ] as const) {
    await page.unrouteAll({ behavior: 'wait' });
    await makeUp(page, sold);
    await page.goto(allCopies(cardId));
    await open(page);
    await expect(panel(page).getByText(above)).toHaveText(words);
    await chip(page, '1Y').click();
    await agree(page, (sold as Sold)[name] ?? []);
    await expect(figure(page)).toHaveAccessibleName(name);
  }
});

test('the alert begins with the grade of the chart, also for whoever has to sign in first', async ({
  people,
  openPhone,
}) => {
  const seller = await people.addSeller();
  const { cardId, itemIds } = await addCopies(seller, ['10', '9', null]);
  const sold: Sold = { 'PSA 9': TENS.slice(0, 8), Raw: TENS.slice(0, 2) };
  const buyer = await people.addPerson();
  const page = await buyer.open('/cards');
  await makeUp(page, sold);
  for (const [path, expected] of [
    [allCopies(cardId), ['In a slab', 'PSA', '9']],
    [allCopies(cardId, 'raw=true'), ['Not graded']],
    [`/items/${itemIds[1]}`, ['In a slab', 'PSA', '9']],
    [`/items/${itemIds[2]}`, ['Not graded']],
  ] as const) {
    await page.goto(path);
    await open(page);
    await tellAt(page, path).click();
    expect(await wanted(page), path).toEqual(expected);
    await check(page);
    await takePicture(page, 'sales-history-alert');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect(tellAt(page, path)).toBeFocused();
  }

  const session = JSON.stringify(await buyer.signIn());
  for (const [path, back] of [
    [allCopies(cardId), `/cards/${cardId}?grader=PSA&grade=9`],
    [`/items/${itemIds[1]}`, `/items/${itemIds[1]}`],
  ] as const) {
    const visitor = await (await openPhone()).newPage();
    await makeUp(visitor, sold);
    await visitor.goto(path);
    await open(visitor);
    await tellAt(visitor, path).click();
    await expect(visitor).toHaveURL(`/sign-in?next=${encodeURIComponent(back)}`);
    await expect(visitor.getByRole('heading', { level: 1 })).toHaveText('Sign in or sign up');
    // They have typed their code.
    await visitor.evaluate((text) => localStorage.setItem('session', text), session);
    await visitor.reload();
    await expect(visitor).toHaveURL(back);
    expect(await wanted(visitor), path).toEqual(['In a slab', 'PSA', '9']);
  }
});

test('a box has the chart too, without a grade and without an alert', async ({ people, page }) => {
  const boxId = await addBox(await people.addSeller());
  const asked = await makeUp(page, { Raw: TENS });
  await page.goto(`/boxes/${boxId}?look`);
  await open(page);
  await expect(figure(page)).toHaveAccessibleName('This box');
  await agree(page, within(90, TENS));
  await expect(tell(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Tell me when one is for sale' })).toHaveCount(0);
  await expect(panel(page).getByRole('link')).toHaveCount(0);
  await check(page);
  await takeWidePictures(page, 'sales-history-box', figure(page));
  await chip(page, '1Y').click();
  await agree(page, within(365, TENS));
  expect(asked).toEqual(['boxes?range=90d', 'boxes?range=1y']);
});

test('it says when it does not have a dot for each sale', async ({ people, page }) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const many = Array.from({ length: 812 }, (_, index) => ({
    ago: Math.trunc((index * 88) / 811),
    cents: 30_000 + ((index * 7_919) % 90_001),
  }));
  await makeUp(page, { 'PSA 10': [...many, { ago: 89, cents: 150_000 }] });
  await page.goto(`/items/${id}`);
  await open(page);
  await expect(
    panel(page).getByText('The newest 500 of 813 sales.', { exact: true }),
  ).toBeVisible();
  await expect(total(page)).toHaveText('813 sales');
  await expect(dots(page)).toHaveCount(500);
  await expect(fact(page, 'High')).toHaveText('$1,500'); // of all of them
  await expect(table(page).locator('tbody tr')).toHaveCount(500);
  await expect(latest(page).getByRole('term')).toHaveCount(10);
  await check(page);
  await takeWidePictures(page, 'sales-history-many', figure(page));
});

test('without a sale there is no chart, and nobody asks for one', async ({ people, page }) => {
  const seller = await people.addSeller();
  const { itemIds, cardId } = await addCopies(seller, ['10', '9']);
  const boxId = await addBox(seller);
  const asked = await makeUp(page, {});
  const none = 'We have no sold prices for this one yet.';
  const isAsBefore = async () => {
    await expect(panel(page).getByText(none)).toBeVisible();
    await expect(panel(page).getByRole('link', { name: 'Look up sold prices' })).toHaveCount(2);
    await expect(panel(page).getByRole('group')).toHaveCount(0);
    await expect(figure(page)).toHaveCount(0);
    await expect(tell(page)).toHaveCount(0);
  };
  for (const path of [
    `/items/${itemIds[0]}`,
    allCopies(cardId),
    allCopies(cardId, 'grader=PSA&grade=9'),
  ]) {
    await page.goto(path);
    await open(page);
    await isAsBefore();
  }
  await page.goto(`/boxes/${boxId}?look`);
  await expect(page.getByText('1 copy')).toBeVisible();
  await expect(panel(page)).toHaveCount(0);

  // Only another grade was sold.
  await page.unrouteAll();
  const later = await makeUp(page, { 'PSA 9': TENS });
  await page.goto(allCopies(cardId, 'grader=PSA&grade=10'));
  await open(page);
  await isAsBefore();
  expect([...asked, ...later]).toEqual([]);
});

test('a first sale that the page does not know yet stands in the list', async ({
  people,
  page,
}) => {
  const { cardId } = await addCopies(await people.addSeller(), ['10', '9']);
  // It becomes public after the page has asked for the numbers of each grade, and before somebody opens the panel.
  const sold: Sold = {};
  const asked = await makeUp(page, sold);
  await page.goto(allCopies(cardId));
  await expect(page.getByText('2 copies')).toBeVisible();
  sold['PSA 9'] = [{ ago: 0, cents: 21_000 }];
  await open(page);
  await expect(panel(page).getByText(/^1 sale on Dealt Cards/)).toBeVisible();
  await expect(panel(page).getByText(/^PSA 9, /)).toBeVisible();
  await expect(panel(page).getByText('$210')).toBeVisible();
  await expect(figure(page)).toHaveCount(0);
  expect(asked).toEqual([]);
});

test('a slab without a grade has no chart', async ({ people, page }) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const asked = await makeUp(page, { 'PSA 10': TENS });
  await page.route(`**/v1/listings/${id}`, async (route) => {
    const response = await route.fetch();
    const listing = (await response.json()) as Answer<'GET /v1/listings/{itemId}'>;
    const slab = listing.slab && { ...listing.slab, grade: null };
    await route.fulfill({ response, json: { ...listing, slab } });
  });
  await page.goto(`/items/${id}`);
  await open(page);
  await expect(panel(page).getByText(/^23 sales on Dealt Cards/)).toBeVisible();
  await expect(figure(page)).toHaveCount(0);
  expect(asked).toEqual([]);
});

test('while nobody can pay there is no word about it', async ({ people, page }) => {
  const seller = await people.addSeller();
  const { itemIds, cardId } = await addCopies(seller, ['10', '9']);
  const boxId = await addBox(seller);
  await makeUp(page, { 'PSA 10': TENS, Raw: [{ ago: 120, cents: 9_000 }] });
  for (const path of [`/items/${itemIds[0]}`, allCopies(cardId), `/boxes/${boxId}?look`]) {
    await page.goto(path);
    await open(page);
    await expect(chip(page, '90D')).toBeVisible();
    if (!path.startsWith('/boxes')) await expect(tellAt(page, path)).toBeVisible();
    const labels = await panel(page)
      .locator('[aria-label]')
      .evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')).join('\n'));
    expect(`${await panel(page).innerText()}\n${labels}`).not.toMatch(
      /\bship|\bbid|online|payout|\bpay\b|payment|\baddress/i,
    );
  }
});

test('each dot says its day and its price, to a mouse, a finger and the keys', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  await makeUp(page, { 'PSA 10': TENS });
  await page.goto(`/items/${id}`);
  await open(page);
  await expect(dots(page)).toHaveCount(14);
  const tip = figure(page).locator('.dash-tip');
  await expect(tip).toHaveCount(0);

  // One stop for the key Tab: the newest sale. The arrows go from dot to dot.
  await chip(page, '1Y').focus();
  await page.keyboard.press('Tab');
  await expect(dots(page).last()).toBeFocused();
  await expect(tip).toContainText('$410');
  await page.keyboard.press('ArrowLeft');
  await expect(dots(page).nth(12)).toBeFocused();
  await expect(tip).toContainText('$435');
  await page.keyboard.press('Home');
  await expect(dots(page).first()).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(dots(page).first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(dots(page).last()).toBeFocused();
  await takePicture(page, 'sales-history-tooltip');
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(figure(page).getByText('Show as a table')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(table(page).getByRole('row')).toHaveCount(15);
  await expect(table(page).getByRole('row').nth(1)).toContainText('$410');
  await check(page);
  await takePicture(page, 'sales-history-table');
  await figure(page).getByText('Show as a table').click();

  // A finger or a mouse only has to be near.
  const plot = figure(page).locator('svg');
  await plot.scrollIntoViewIfNeeded();
  const [box, last] = [await plot.boundingBox(), await dots(page).last().boundingBox()];
  if (box === null || last === null) throw new Error('It is not there');
  await plot.tap({ position: { x: last.x - box.x + 4, y: last.y - box.y + 24 } });
  await expect(tip).toContainText('$410');
  await check(page);
  await page.getByRole('heading', { name: 'Latest sales' }).tap();
  await expect(tip).toHaveCount(0);
  await page.mouse.move(last.x - 1, last.y - 20);
  await expect(tip).toBeVisible();
  await page.mouse.move(2, 2);
  await expect(tip).toHaveCount(0);
});

test('it can be read on a small phone and with letters twice as large', async ({
  people,
  page,
}) => {
  test.setTimeout(120_000);
  const seller = await people.addSeller();
  const { cardId } = await addCopies(seller, ['10', '9', null]);
  const dear = TENS.map(({ ago, cents }) => ({ ago, cents: cents * 29 + 50 }));
  dear[0] = { ago: 4, cents: 123_456_789 };
  await makeUp(page, { 'PSA 10': dear });
  await page.goto(allCopies(cardId));
  await open(page);
  await chip(page, '1Y').click();
  await expect(dots(page)).toHaveCount(23);
  for (const [width, percent] of [
    [320, 100],
    [390, 100],
    [320, 200],
    [390, 200],
    [768, 100],
    [1_440, 100],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}%`;
    }, percent);
    const where = `${width} px and ${percent} %`;
    // Each dot and each word is inside of the drawing: what is beyond its sides is cut off.
    await expect
      .poll(
        () =>
          figure(page)
            .locator('svg')
            .evaluate((svg) => {
              const { left, right, top, bottom } = svg.getBoundingClientRect();
              return Array.from(svg.querySelectorAll('circle, text'))
                .map((one) => one.getBoundingClientRect())
                .filter(
                  (one) =>
                    one.left < left - 0.5 ||
                    one.right > right + 0.5 ||
                    one.top < top - 0.5 ||
                    one.bottom > bottom + 0.5,
                ).length;
            }),
        where,
      )
      .toBe(0);
    for (const index of [0, 11, 22]) {
      await dots(page).nth(index).focus();
      const [tip, plot] = [
        await figure(page).locator('.dash-tip').boundingBox(),
        await figure(page).locator('.dash-plot').boundingBox(),
      ];
      if (tip === null || plot === null) throw new Error('It is not there');
      expect(tip.x, where).toBeGreaterThanOrEqual(plot.x - 0.5);
      expect(tip.x + tip.width, where).toBeLessThanOrEqual(plot.x + plot.width + 0.5);
    }
    await figure(page).evaluate((one) => one.scrollIntoView({ block: 'center' }));
    await takePicture(page, `sales-history-fit-${percent}`);
    // Half of a price would read as another one.
    await figure(page).getByText('Show as a table').click();
    for (const price of [
      fact(page, 'High'),
      latest(page).getByRole('definition').first(),
      table(page).getByRole('cell').first(),
    ]) {
      await expect(price).toHaveText('$1,234,567.89');
      const lines = await price.evaluate((one) => {
        const range = document.createRange();
        range.selectNodeContents(one);
        return range.getClientRects().length;
      });
      expect(lines, where).toBe(1);
    }
    const over = await table(page).evaluate(
      (one) => one.scrollWidth - (one.parentElement?.clientWidth ?? 0),
    );
    expect(over, where).toBeLessThanOrEqual(0);
    await check(page);
    await figure(page).getByText('Show as a table').click();
  }
});

test.describe('on a phone that is already in the next day', () => {
  test.use({ timezoneId: 'Pacific/Auckland' });

  test('each day is the one that the API has sent', async ({ people, page }) => {
    const { cardId } = await addCopies(await people.addSeller(), ['10', '9']);
    await makeUp(page, { 'PSA 10': TENS });
    /** Without the year, which only stands there when it is another one. */
    const names = (all: readonly string[]) => all.map((one) => one.replace(/, \d{4}/, ''));
    const days = within(90, TENS).map(({ ago }) =>
      new Date(dayOf(ago)).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      }),
    );
    await page.goto(allCopies(cardId));
    await open(page);
    await expect(dots(page)).toHaveCount(14);
    const rows = await table(page).locator('tbody th').allTextContents();
    expect(names(rows)).toEqual(days);
    expect(names(await latest(page).getByRole('term').allTextContents())).toEqual(
      days.slice(0, 10),
    );
    await expect(fact(page, 'Last sale')).toContainText(`${days[0]}`);
  });
});

test.describe('with payments', () => {
  test.use({ payments: 'on' });

  test('a page never says two last prices', async ({ people, page }) => {
    const { cardId } = await addCopies(await people.addSeller(), ['10', '9']);
    await makeUp(page, { 'PSA 10': TENS });
    await page.goto(allCopies(cardId));
    await expect(page.getByRole('heading', { name: 'Bids', exact: true })).toBeVisible();
    await open(page);
    await expect(fact(page, 'Last sale')).toContainText('$410');
    await expect(page.getByText(/last sold for/i)).toHaveCount(0);
    await check(page);
  });
});
