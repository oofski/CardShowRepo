import { randomInt } from 'node:crypto';

import type { Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import {
  check,
  cutConnection,
  expect,
  letters,
  type Person,
  restoreConnection,
  takePicture,
  test,
} from './person.ts';

// What the same card sold for, on the page of an own card that nobody else sees.

type Comps = Answer<'GET /v1/items/{itemId}/comps'>;

const NONE = 'We have no sold prices for this one yet.';
const NO_GRADE = 'Choose the grade, then we show what it sold for.';
const DAY = 24 * 60 * 60_000;

const title = (page: Page) => page.getByRole('heading', { name: 'Sold prices', exact: true });
const panel = (page: Page) => page.getByRole('main').locator('details');
const words = (page: Page) => panel(page).getByText(/^Type this there:/);
async function save(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
}

/**
 * Only sales over the app count, and they need payments, so they come from us here: as many as `count`, of the grade that
 * the API answers for. Gives the addresses that were asked.
 */
async function makeUpSales(page: Page, count: number): Promise<string[]> {
  const asked: string[] = [];
  await page.route(/\/v1\/(?:items|cards)\/[^/]+\/comps\b/, async (route) => {
    asked.push(new URL(route.request().url()).pathname);
    const answer = await route.fetch();
    const comps = (await answer.json()) as Comps;
    expect([comps.sales, comps.count, comps.days]).toEqual([[], 0, 365]);
    const [, grade] = / PSA (\S+)$/.exec(comps.elsewhere.words) ?? [];
    const sales = Array.from({ length: count }, (_, index) => ({
      source: 'own' as const,
      slab: grade === undefined ? null : { grader: 'PSA' as const, grade },
      totalCents: 41_000 - index * 550,
      soldOn: new Date(Date.now() - (index + 1) * 21 * DAY).toISOString().slice(0, 10),
    }));
    await route.fulfill({ response: answer, json: { ...comps, sales, count } });
  });
  return asked;
}

test('a seller sees what the same card sold for, while only they see it', async ({ people }) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller, { visibility: 'private', hasPhoto: true });
  const page = await seller.open('/sell');
  const asked = await makeUpSales(page, 12);
  await page.goto(`/inventory/${id}`);
  await expect(title(page)).toBeVisible();
  // Between what they fill in and the photos. Nothing is loaded before somebody wants to see it.
  const places = await page.getByRole('main').evaluate((main) => {
    const parts = ['form', 'details', '#photos'].map((one) => main.querySelector(one));
    return parts.map((part) => part?.getBoundingClientRect().top ?? NaN);
  });
  expect(places).toEqual(places.toSorted((a, b) => a - b));
  expect(asked).toEqual([]);

  await title(page).click();
  await expect(
    panel(page).getByText(
      '12 sales on Dealt Cards in the last 365 days. Sales at a table are not counted.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(panel(page).getByRole('term')).toHaveCount(12);
  await expect(panel(page).getByRole('term').first()).toHaveText(/^PSA 10, \w{3} \d+/);
  await expect(panel(page).getByRole('definition').first()).toHaveText('$410');
  await expect(words(page)).toContainText(player);
  expect(asked).toEqual([`/v1/items/${id}/comps`]);
  for (const width of [390, 320, 1_440]) {
    await page.setViewportSize({ width, height: width > 1_000 ? 900 : 844 });
    await panel(page).evaluate((one) => one.scrollIntoView({ block: 'start' }));
    await check(page);
    await takePicture(page, 'own-sold-prices');
  }

  // Everybody reads the same sentence at a card that is for sale.
  await page.unrouteAll();
  await makeUpSales(page, 1);
  await page.goto(`/items/${(await people.addItem(seller)).id}`);
  await title(page).click();
  await expect(
    panel(page).getByText(/^1 sale on Dealt Cards in the last 365 days\./),
  ).toBeVisible();
});

test('without a sale the two other places are there, and always for the grade that is saved', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { visibility: 'private' });
  const page = await seller.open(`/inventory/${id}`);
  await title(page).click();
  await expect(panel(page).getByText(NONE)).toBeVisible();
  await expect(panel(page).getByText(/ in the last /)).toHaveCount(0);
  const links = panel(page).getByRole('link', { name: 'Look up sold prices' });
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveAccessibleDescription('eBay');
  await expect(words(page)).toHaveText(/ PSA 10$/);
  await check(page);
  await takePicture(page, 'own-sold-prices-none');

  const grader = page.getByLabel('Is it graded?');
  const grade = page.getByLabel('Grade', { exact: true });
  await grade.selectOption('9');
  await expect(words(page)).toHaveText(/ PSA 10$/); // not saved yet
  await save(page);
  await expect(words(page)).toHaveText(/ PSA 9$/);
  await expect(links.first()).toHaveAttribute('href', /PSA\+9&/);

  await grader.selectOption('No');
  await save(page);
  await expect(words(page)).not.toHaveText(/PSA/);

  // A slab is worth what its grade says, so without one there is nothing to show.
  await grader.selectOption('BGS');
  await save(page);
  await expect(page.getByText(NO_GRADE)).toBeVisible();
  await expect(title(page)).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 844 });
  await check(page);
  await takePicture(page, 'own-sold-prices-no-grade');
  await grade.selectOption('9.5');
  await save(page);
  await expect(page.getByText(NO_GRADE)).toHaveCount(0);
  await title(page).click();
  await expect(words(page)).toHaveText(/ BGS 9\.5$/);
});

test('a card without a name and a box say nothing about it', async ({ people }) => {
  const seller = await people.addSeller();
  const add = async (body: object) =>
    (
      await seller.ask('POST /v1/items', {
        body: { sellerId: seller.sellerId, priceCents: 5_000, ships: false, ...body },
      })
    ).id;
  const certNumber = String(randomInt(1e7, 1e8));
  const box = {
    sport: 'golf',
    brand: 'Upper Deck',
    year: '2001',
    name: `Golf ${letters()}`,
    boxType: 'hobby_box',
  };
  const page = await seller.open('/inventory');
  for (const id of [
    await add({ slab: { grader: 'PSA', certNumber, grade: '9' } }),
    await add({ slab: { grader: 'PSA', certNumber: `1${certNumber.slice(1)}` } }),
    await add({ sealedProduct: box }),
  ]) {
    await page.goto(`/inventory/${id}`);
    await expect(page.getByRole('heading', { name: 'Photos' })).toBeVisible();
    await page.waitForLoadState('networkidle'); // the panel comes a moment after the page
    await expect(title(page)).toHaveCount(0);
    await expect(page.getByText(NO_GRADE)).toHaveCount(0);
  }
});

const golfCard = { sport: 'golf', brand: 'Upper Deck', year: '2001', setName: 'Golf' } as const;
const keep = (person: Person, player: string) =>
  person.ask('POST /v1/me/collection', { body: { card: { ...golfCard, player } } });

test('whoever only keeps a collection sees it too, and a lost connection comes back', async ({
  people,
}) => {
  const keeper = await people.addPerson();
  const { id } = await keep(keeper, `Tiger ${letters()}`);
  const page = await keeper.open(`/collection/${id}`);
  await expect(title(page)).toBeVisible();
  await cutConnection(page);
  await title(page).click();
  await expect(panel(page).getByText(/^No connection\./)).toBeVisible();
  await check(page);
  await takePicture(page, 'own-sold-prices-offline');
  await restoreConnection(page);
  await expect(panel(page).getByText(NONE)).toBeVisible();
  await expect(panel(page).getByText(/^No connection\./)).toHaveCount(0);

  // What was there stays there.
  await cutConnection(page);
  await title(page).click();
  await title(page).click();
  await expect(panel(page).getByText(NONE)).toBeVisible();
  await expect(words(page)).toContainText('2001 Upper Deck Golf');
});

test('a colleague changes the grade, and the prices of the new one are there', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { visibility: 'private' });
  const path = { itemId: id };
  const start = Date.now();
  const page = await (await people.addStaff(seller)).open(`/inventory/${id}`);
  /** On another phone. This one hears of it when its owner comes back to the app, so many seconds after the start. */
  const change = async (grade: string, seconds: number): Promise<void> => {
    const { version } = await seller.ask('GET /v1/items/{itemId}', { path });
    const slab = { grader: 'PSA', grade } as const;
    await seller.ask('PATCH /v1/items/{itemId}', { path, body: { version, slab } });
    await page.clock.setSystemTime(start + seconds * 1_000);
    await page.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    );
    await expect(page.getByLabel('Grade', { exact: true })).toHaveValue(grade);
  };
  await expect(title(page)).toBeVisible();
  await page.clock.setSystemTime(start + 30_000);
  await title(page).click();
  await expect(words(page)).toHaveText(/ PSA 10$/);
  // Closed meanwhile, and what it had shown is only a few seconds old.
  await title(page).click();
  await expect(words(page)).toBeHidden();
  await change('8', 40);
  await title(page).click();
  await expect(words(page)).toHaveText(/ PSA 8$/);

  await change('7', 80); // still open
  await expect(words(page)).toHaveText(/ PSA 7$/);
  await expect(panel(page).getByRole('link').first()).toHaveAttribute('href', /PSA\+7&/);
});

test('nothing moves when the rest of the panel comes late, and a tap before that counts', async ({
  people,
  openPhone,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { visibility: 'private' });
  const page = await (await openPhone(await seller.signIn())).newPage();
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route('**/_next/static/**/*.js', async (route) => {
    const answer = await route.fetch();
    if ((await answer.text()).includes('Look up sold prices')) await promise;
    await route.fulfill({ response: answer });
  });
  await page.goto(`/inventory/${id}`);
  await expect(page.getByRole('heading', { name: 'Photos' })).toBeVisible();
  const space = () =>
    page.getByRole('main').evaluate((main) => {
      const [form, photos] = ['form', '#photos'].map((one) =>
        main.querySelector(one)?.getBoundingClientRect(),
      );
      return (photos?.top ?? NaN) - (form?.bottom ?? NaN);
    });
  const before = await space();
  await title(page).click({ timeout: 2_000 });
  await expect(panel(page).getByText('Loading')).toBeAttached();
  await check(page);
  resolve();
  await expect(words(page)).toBeVisible();
  await expect(panel(page).getByText('Loading')).toHaveCount(0);
  await expect(panel(page).locator('summary')).toBeFocused();
  await title(page).click();
  await expect(words(page)).toBeHidden();
  expect(await space()).toBe(before);
});
