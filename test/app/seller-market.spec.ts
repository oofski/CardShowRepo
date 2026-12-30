import { randomInt } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import {
  check,
  cutConnection,
  expect,
  letters,
  type People,
  type Person,
  refuse,
  takePicture,
  test,
  type World,
} from './person.ts';

// The page of one card for somebody who sells. What leads, and where each number comes from, is in
// apps/web/test/market-rules.test.ts, and the drawing in market-way.test.ts.

type Market = Answer<'GET /v1/cards/{cardId}/market'>;
type History = Answer<'GET /v1/cards/{cardId}/sales-history'>;
type Card = ReturnType<typeof newCard>;

const DAY = 86_400_000;
/** The same day on every clock: the API counts them in UTC. */
const dayOf = (ago: number) => new Date(Date.now() - ago * DAY).toISOString().slice(0, 10);

const newCard = () => ({
  sport: 'football' as const,
  brand: 'Donruss',
  year: '2023',
  setName: 'Optic',
  parallel: 'Pink',
  cardNumber: letters(6),
  player: `Bryce ${letters(8)}`,
});

/** Of a box: 11 digits and the one that checks them. */
function newUpc(): string {
  const digits = String(randomInt(1e10, 1e11));
  const sum = Array.from(digits, Number).reduce(
    (all, digit, index) => all + digit * (index % 2 === 0 ? 3 : 1),
    0,
  );
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

interface Copy {
  grade?: string | null;
  cents?: number | null;
  visibility?: 'private' | 'teaser' | 'live';
  ships?: boolean;
  hasPhoto?: boolean;
}
async function add(people: People, seller: Person, card: Card, copy: Copy = {}) {
  const { grade = '10', cents = 8_500, visibility = 'live', ships = false } = copy;
  const certNumber = String(randomInt(1e7, 1e8));
  const slab = grade === null ? {} : { slab: { grader: 'PSA' as const, grade, certNumber } };
  const { sellerId } = seller;
  const { id } = await seller.ask('POST /v1/items', {
    body: { sellerId, card, ...slab, priceCents: cents, ships },
  });
  if (copy.hasPhoto) await people.addPhoto(id);
  if (visibility !== 'private') {
    const { refused } = await seller.ask('POST /v1/items/bulk', {
      body: { sellerId, itemIds: [id], visibility },
    });
    if (refused.length > 0) throw new Error(`Not published: ${refused[0]?.reason}`);
  }
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  return { id, certNumber, cardId: item.card?.id ?? '' };
}

/** Three sellers at one show, with the same card. The own shop has Booth 214. */
async function addBooths(people: People) {
  const me = await people.addSeller({ displayName: 'Dallas Cards', table: '214' });
  const { showId } = me;
  const north = await people.addSeller({ displayName: 'Northside Cards', table: '22', showId });
  const hill = await people.addSeller({ displayName: 'Hillcrest Cards', table: null });
  return { me, north, hill, card: newCard() };
}
const offer = (buyer: Person, itemId: string, amountCents: number) =>
  buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId },
    body: { amountCents, channel: 'booth' },
  });

const main = (page: Page) => page.getByRole('main');
const part = (page: Page, name: string) => main(page).getByRole('region', { name, exact: true });
const button = (page: Page, name: string | RegExp) =>
  main(page).getByRole('button', { name, exact: typeof name === 'string' });
const link = (page: Page, name: string | RegExp) =>
  main(page).getByRole('link', { name, exact: typeof name === 'string' });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
/** A large number, by the word above it. */
const figure = (page: Page, name: string | RegExp) =>
  page.locator('.market-prices div').filter({ hasText: name }).locator('dd');
const fact = (page: Page, name: string) =>
  main(page)
    .getByRole('term')
    .filter({ hasText: new RegExp(`^${name}$`) })
    .locator('xpath=following-sibling::dd');
/** Who, where, how much, and what a tap does. */
const rowsOf = (list: Locator) =>
  list
    .getByRole('listitem')
    .evaluateAll((rows) =>
      rows.map((row) =>
        Array.from(row.querySelectorAll('b, small, a, button'), (one) => one.textContent),
      ),
    );
const isThere = async (page: Page) => {
  await expect(page.locator('.market')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.market-does[aria-busy]')).toHaveCount(0);
};
/** What the page asks the API for. */
function listen(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname, search } = new URL(request.url());
    const isAbout = /\/v1\/(?:cards|boxes|listings|deals|seller\/bids)\b/.test(pathname);
    // The number in the menu is on every page.
    if (isAbout && request.method() === 'GET' && search !== '?tab=pending&limit=1')
      asked.push(pathname.replace(/^\/v1/, '').replace(/[0-9a-f-]{36}/, '{id}') + search);
  });
  return asked;
}
/** A phone that has the own cards already, as every phone of a seller has them. */
async function openWithStock(seller: Person): Promise<Page> {
  const page = await seller.open('/inventory');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inventory');
  await page.waitForLoadState('networkidle');
  return page;
}
/** Beside its button, as a finger does it. */
const tapRow = (page: Page, list: string, who: string) =>
  part(page, list)
    .getByRole('listitem')
    .filter({ hasText: who })
    .click({ position: { x: 12, y: 20 } });
/** While nobody can pay online there is no word about it, also not for a screen reader. */
async function sayNothingAboutPaying(page: Page): Promise<void> {
  const words = await page.evaluate(() =>
    [
      document.body.innerText,
      ...Array.from(document.querySelectorAll('[aria-label]'), (one) =>
        one.getAttribute('aria-label'),
      ),
    ].join('\n'),
  );
  expect(words).not.toMatch(
    /\bship|\bbids?\b|online|high bid|last sale|sold here|sell to|\bbuy it|payout|payment|authentic|verified|guarantee|\btables?\b/i,
  );
}
/** One thing to do. Everything else is quieter. */
const solid = (page: Page) => main(page).locator('.button.main');

const SIZES = [
  [390, 844, 100],
  [320, 700, 100],
  [768, 1_024, 100],
  [1_024, 768, 100],
  [1_280, 800, 100],
  [1_440, 900, 100],
  [390, 844, 200],
  [320, 700, 200],
  [768, 1_024, 200],
  [1_440, 900, 200],
] as const;
/** It fits, a finger hits everything, and nothing breaks a rule that a program can see. */
async function checkSizes(page: Page, name: string): Promise<void> {
  for (const [width, height, percent] of SIZES) {
    await test.step(`${width} px, ${percent}%`, async () => {
      await page.setViewportSize({ width, height });
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`;
      }, percent);
      await expect(solid(page)).toHaveCount(1);
      await check(page);
      await page.evaluate(() => scrollTo(0, 0));
      if (percent === 100) await takePicture(page, name);
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
}

test('a seller sees the prices of all grades, the own one and who else has it', async ({
  people,
}) => {
  test.setTimeout(150_000);
  const { me, north, hill, card } = await addBooths(people);
  const { cardId } = await add(people, me, card, { cents: 8_800, hasPhoto: true });
  await add(people, me, card, { cents: 8_800 });
  await add(people, north, card, { hasPhoto: true });
  await add(people, hill, card, { cents: 9_500 });
  await add(people, hill, card, { cents: 9_500 });
  await add(people, hill, card, { cents: null });
  await add(people, hill, card, { visibility: 'teaser' });
  await add(people, north, card, { grade: '9', cents: 4_100 });
  await add(people, north, card, { grade: null, cents: 1_200 });
  const page = await openWithStock(me);
  const asked = listen(page);
  await page.goto(`/cards/${cardId}`);
  await isThere(page);

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(card.player);
  await expect(main(page).getByRole('heading', { name: card.player })).toBeVisible();
  await expect(
    main(page).getByText(`2023 Donruss Optic Pink #${card.cardNumber}, PSA\u00a010`),
  ).toBeVisible();
  await expect(figure(page, 'Low ask')).toHaveText('$85');
  await expect(figure(page, 'Your price')).toHaveText('$88');
  await expect(figure(page, 'For sale')).toHaveText('6'); // the one that is coming soon is not
  await expect(solid(page)).toHaveText('Change my price');
  await expect(main(page).getByText('Buyers find yours at Booth 214.')).toBeVisible();
  expect(await rowsOf(part(page, 'Buy from'))).toEqual([
    ['Northside Cards', 'Booth 22', '$85', 'Message'],
    ['You', 'Booth 214, 2 cards', '$88', 'Change'],
    ['Hillcrest Cards', '2 cards', '$95', 'Message'],
    ['Hillcrest Cards', 'Ask me', 'Message'],
  ]);
  await expect(fact(page, 'Highest ask')).toHaveText('$95');
  await expect(fact(page, 'For sale in all grades')).toHaveText('8');
  await expect(part(page, 'Sell to')).toHaveCount(0);
  await expect(main(page).getByAltText(`${card.player}`, { exact: false })).toBeVisible();

  // The name of a site stands beside its link, and the link has all that finds the card.
  const [ebay, fanatics] = await part(page, 'Sold prices').getByRole('link').all();
  await expect(ebay as Locator).toHaveAccessibleName('Look up sold prices, eBay');
  await expect(fanatics as Locator).toHaveAccessibleName('Look up sold prices, Fanatics Collect');
  const words = new URL((await ebay?.getAttribute('href')) ?? '').searchParams.get('_nkw');
  expect(words).toBe(`2023 Donruss Optic ${card.player} ${card.cardNumber} Pink PSA 10`);
  await sayNothingAboutPaying(page);

  // Another grade is there at once.
  const before = asked.splice(0).toSorted();
  expect(before).toEqual([
    '/cards/wanted?sport=football',
    '/cards/{id}/market',
    `/deals?tab=pending&as=seller&sellerId=${me.sellerId}&limit=100`,
    `/listings?cardId=${cardId}&sort=price_low&limit=100`,
  ]);
  await button(page, 'PSA 9 $41').click();
  await expect(page).toHaveURL(`/cards/${cardId}?grader=PSA&grade=9`);
  await expect(button(page, 'PSA 9 $41')).toHaveAttribute('aria-pressed', 'true');
  await expect(figure(page, 'Low ask')).toHaveText('$41');
  await expect(solid(page)).toHaveText('List yours');
  expect(await rowsOf(part(page, 'Buy from'))).toEqual([
    ['Northside Cards', 'Booth 22', '$41', 'Message'],
  ]);
  await button(page, 'Raw $12').click();
  await expect(figure(page, 'Low ask')).toHaveText('$12');
  await sayNothingAboutPaying(page);
  expect(asked).toEqual([]);

  await button(page, 'PSA 10 $85').click();
  await expect(figure(page, 'Your price')).toHaveText('$88');
  await checkSizes(page, 'seller-market');
});

test('a seller gets here from an own card and from the card of somebody else, in its grade', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  const own = await add(people, me, card, { grade: '9', cents: 4_400 });
  const other = await add(people, north, card, { cents: 8_500 });
  const page = await openWithStock(me);
  const way = main(page).getByRole('link', { name: 'See the market', exact: true });
  for (const [path, grade] of [
    [`/inventory/${own.id}`, '9'],
    [`/items/${own.id}`, '9'],
    [`/items/${other.id}`, '10'],
  ] as const) {
    await page.goto(path);
    await expect(way, path).toHaveCount(1);
    await expect(way, `${path} without scrolling`).toBeInViewport();
    await check(page);
    await takePicture(page, `way-to-market-${path.split('/')[1]}-${grade}`);
    await way.click();
    await expect(page, path).toHaveURL(
      new RegExp(`/cards/${own.cardId}\\?grader=PSA&grade=${grade}$`),
    );
    await isThere(page);
    await expect(button(page, new RegExp(`^PSA\\s${grade}\\s`))).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }

  // Whoever buys has the copies there, as before.
  const buyer = await people.addPerson();
  const theirs = await buyer.open(`/items/${other.id}`);
  await expect(theirs.getByRole('link', { name: 'Others like this one' })).toBeVisible();
  await expect(theirs.getByRole('link', { name: 'See the market' })).toHaveCount(0);
});

test('an offer that waits leads, asks before it holds the card, and then says for whom it is held', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  const { id, cardId } = await add(people, me, card, { cents: 8_800, hasPhoto: true });
  await add(people, north, card);
  const [sam, maya] = [
    await people.addPerson({ displayName: 'Sam Field' }),
    await people.addPerson({ displayName: 'Maya Patel' }),
  ];
  await offer(maya, id, 7_000);
  const { id: offerId } = await offer(sam, id, 8_000);
  const page = await me.open(`/cards/${cardId}`);
  await isThere(page);
  await expect(solid(page)).toHaveText('Accept $80');
  await expect(main(page).getByText(/^Sam Field, \d+ min left$/)).toBeVisible();
  await expect(link(page, 'Sam Field')).toHaveAttribute('href', `/deals/offers/${offerId}`);
  await expect(link(page, '1 more offer')).toHaveAttribute('href', '/deals');
  await checkSizes(page, 'seller-market-offer');

  const question = dialog(page, 'Accept $80?');
  await solid(page).click();
  await expect(question).toContainText('The card is held for Sam Field for 30 minutes.');
  await expect(question).toContainText('They pay at your booth. Other offers for it end.');
  await check(page);
  await takePicture(page, 'seller-market-accept');
  await question.getByRole('button', { name: 'Not now' }).click();
  await expect(question).toHaveCount(0);
  await expect(solid(page)).toHaveText('Accept $80');
  expect((await sam.ask('GET /v1/offers/{offerId}', { path: { offerId } })).status).toBe('open');

  await solid(page).click();
  await question.getByRole('button', { name: 'Accept $80' }).click();
  await expect(page).toHaveURL(`/deals/offers/${offerId}`);
  await expect(main(page).getByText(/^On hold for Sam Field/)).toBeVisible();

  // Back on the page of the card nobody can take it for one that is free.
  await page.goBack();
  await isThere(page);
  await expect(main(page).getByText(/^On hold for Sam Field at \$80, \d+ min left$/)).toBeVisible();
  await expect(solid(page)).toHaveText('Open the offer');
  await expect(main(page).getByAltText(card.player, { exact: false })).toBeVisible();
  await expect(button(page, 'Change my price')).toHaveCount(0);
  await expect(link(page, /offer$/)).toHaveCount(1);
  expect((await rowsOf(part(page, 'Buy from')))[1]).toEqual([
    'You',
    'Booth 214, On hold',
    '$88',
    'Open',
  ]);
  await sayNothingAboutPaying(page);
});

test('an offer that ends while somebody looks does not lead any more, and a new one does', async ({
  people,
  world,
}) => {
  const { me, card } = await addBooths(people);
  const { id, cardId } = await add(people, me, card, { cents: 8_800 });
  const sam = await people.addPerson({ displayName: 'Sam Field' });
  const { id: offerId } = await offer(sam, id, 8_000);
  await world.query(
    `update app.offers set expires_at = now() + interval '6 seconds' where id = $1`,
    [offerId],
  );
  const page = await me.open(`/cards/${cardId}`);
  await expect(solid(page)).toHaveText('Accept $80');
  await expect(main(page).getByText(/^Sam Field, 0:0\d left$/)).toBeVisible();
  await expect(solid(page)).toHaveText('Change my price', { timeout: 20_000 });
  await expect(main(page).getByText('Sam Field')).toHaveCount(0);

  // The bell brings the next one, without a tap.
  await world.runJob('deals.expire');
  await offer(await people.addPerson({ displayName: 'Maya Patel' }), id, 8_300);
  await expect(solid(page)).toHaveText('Accept $83', { timeout: 45_000 });
});

test('an offer that was taken back meanwhile is not accepted, and the page says so', async ({
  people,
}) => {
  const { me, card } = await addBooths(people);
  const { id, cardId } = await add(people, me, card, { cents: 8_800 });
  const sam = await people.addPerson({ displayName: 'Sam Field' });
  const { id: offerId } = await offer(sam, id, 8_000);
  const page = await me.open(`/cards/${cardId}`);
  await solid(page).click();
  await sam.ask('POST /v1/offers/{offerId}/withdraw', { path: { offerId } });
  await dialog(page, 'Accept $80?').getByRole('button', { name: 'Accept $80' }).click();
  await expect(main(page).getByRole('alert')).toBeVisible();
  await expect(solid(page)).toHaveText('Change my price');
  await expect(page).toHaveURL(`/cards/${cardId}`);
});

test('the only card of a shop without a booth: the own price, and the way to add the booth', async ({
  people,
}) => {
  const me = await people.addSeller({ displayName: 'Dallas Cards', table: null });
  const { cardId } = await add(people, me, newCard(), {
    grade: null,
    cents: 20_000,
    hasPhoto: true,
  });
  const page = await me.open(`/cards/${cardId}`);
  await isThere(page);
  await expect(page.locator('.market-prices dd')).toHaveText(['$200']);
  await expect(figure(page, 'Your price')).toHaveText('$200');
  await expect(link(page, 'Add my booth')).toHaveAttribute('href', '/seller/tables');
  await expect(main(page).getByText('Add your booth so buyers can find it.')).toBeVisible();
  await expect(button(page, 'Change my price')).toBeVisible();
  // It would only say the own price again, and there is nothing to choose or to count.
  for (const name of ['Buy from', 'Key numbers', 'Sell to'])
    await expect(part(page, name)).toHaveCount(0);
  await expect(main(page).getByRole('group', { name: 'Grade' })).toHaveCount(0);
  await expect(part(page, 'Sold prices').getByRole('link')).toHaveCount(2);
  await sayNothingAboutPaying(page);
  await checkSizes(page, 'seller-market-quiet');
});

test('whoever has none lists one: the card and its grade are chosen already', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  const { cardId } = await add(people, north, card, { grade: '9', cents: 4_100 });
  const other = newCard();
  const { cardId: otherId } = await add(people, north, other, { grade: null });
  const page = await me.open(`/cards/${cardId}`);
  await isThere(page);
  await expect(main(page).getByText('We tell people who want it at your price.')).toBeVisible();
  await expect(page.locator('.market-prices dd')).toHaveText(['$41']); // one of one is no number
  await expect(main(page).getByText('No photo yet')).toBeVisible();
  await expect(main(page).getByText(`#${card.cardNumber}`, { exact: true })).toBeVisible();
  await check(page);
  await takePicture(page, 'seller-market-list');

  await solid(page).click();
  await expect(page).toHaveURL('/sell/type');
  const chosen = main(page).getByRole('region', { name: 'Which card' });
  await expect(chosen).toContainText(card.player);
  await expect(chosen).toContainText('PSA 9');
  await expect(page.getByText('Not saved yet.')).toHaveCount(0);
  await expect(page.getByLabel('Grade', { exact: true })).toHaveValue('9');
  await check(page);

  // Nothing was typed there, so the next card takes its place without a question.
  await page.goBack();
  await page.goto('/cards');
  await page.goto(`/cards/${otherId}`);
  await solid(page).click();
  await expect(chosen).toContainText(other.player);
  await page.getByLabel('Asking price').fill('50');
  await page.goBack();
  await expect(page.locator('.market')).toBeVisible();

  // What was typed does not go by itself.
  await solid(page).click();
  const question = dialog(page, 'You have begun another card');
  await expect(question).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`/cards/${otherId}`);
  await solid(page).click();
  await question.getByRole('button', { name: 'Go on with that one' }).click();
  await expect(page.getByLabel('Asking price')).toHaveValue('50');
  await expect(page.getByText('Not saved yet.')).toBeVisible();
  await page.goBack();
  await solid(page).click();
  await question.getByRole('button', { name: 'Start with this one' }).click();
  await expect(chosen).toContainText(other.player);
  await expect(page.getByLabel('Asking price')).toHaveValue('');
  await page.getByLabel('Asking price').fill('60');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'One more card' })).toBeVisible();
  await expect
    .poll(async () => {
      const { items } = await me.ask('GET /v1/items', { query: { sellerId: me.sellerId } });
      return items.map(({ card: known, slab, priceCents }) => [known?.id, slab, priceCents]);
    })
    .toEqual([[otherId, null, 6_000]]);
});

test('a price alert begins with the grade of the page', async ({ people }) => {
  const { me, north, card } = await addBooths(people);
  const { cardId } = await add(people, north, card, { grade: '9' });
  await add(people, north, card, { grade: null });
  const page = await me.open(`/cards/${cardId}?grader=PSA&grade=9`);
  await button(page, 'Add price alert').click();
  const sheet = dialog(page, 'Tell me when one is for sale');
  await expect(sheet.getByRole('combobox', { name: 'Grade', exact: true })).toHaveValue('9');
  await page.keyboard.press('Escape');
  await button(page, /^Raw /).click();
  await button(page, 'Add price alert').click();
  await expect(sheet.getByRole('radio', { name: 'Not graded' })).toBeChecked();
});

test('one that only the shop has is put up for sale, and one that is coming soon says so', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  // While nobody else sees it, a card that was typed in has an id of its own.
  const { id } = await add(people, me, card, { visibility: 'private' });
  const { cardId } = await add(people, north, card);
  const soon = newCard();
  const teaser = await add(people, me, soon, { visibility: 'teaser' });
  const page = await me.open(`/cards/${cardId}`);
  await expect(link(page, 'Put mine up for sale')).toHaveAttribute('href', `/inventory/${id}`);
  await expect(main(page).getByText('You have one that is not for sale yet.')).toBeVisible();
  // Nobody can buy it at its price, so that is not on the page.
  await expect(figure(page, 'Your price')).toHaveCount(0);
  await expect(button(page, 'Change my price')).toHaveCount(0);
  await check(page);
  await page.goto(`/cards/${teaser.cardId}`);
  await expect(link(page, 'Put mine up for sale')).toHaveAttribute(
    'href',
    `/inventory/${teaser.id}`,
  );
  await expect(main(page).getByText('Buyers see yours as “Coming soon”.')).toBeVisible();
  await expect(main(page).getByText('$')).toHaveCount(0);
});

test.describe('the own price', () => {
  test('changes right here, and everything on the page has the new one', async ({ people }) => {
    const { me, north, card } = await addBooths(people);
    const { id, cardId } = await add(people, me, card, { cents: 8_800 });
    await add(people, north, card);
    const page = await me.open(`/cards/${cardId}`);
    await isThere(page);
    const sheet = dialog(page, 'Change my price');
    await button(page, 'Change my price, $88').click(); // the own row
    await expect(sheet.getByLabel('My price')).toHaveValue('88');
    await expect(sheet.getByText('The lowest price of the others is $85.')).toBeVisible();
    await check(page);
    await takePicture(page, 'seller-market-price');
    await sheet.getByLabel('My price').fill('84.50');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByText('Your price is $84.50 now.')).toBeVisible();
    await expect(figure(page, 'Your price')).toHaveText('$84.50');
    await expect(figure(page, 'Low ask')).toHaveText('$84.50');
    expect((await rowsOf(part(page, 'Buy from')))[0]).toEqual([
      'You',
      'Booth 214',
      '$84.50',
      'Change',
    ]);
    const { priceCents } = await me.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
    expect(priceCents).toBe(8_450);

    // Nobody gives a card away because of a slip.
    await solid(page).click();
    await sheet.getByLabel('My price').fill('0');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await dialog(page, 'Really $0?').getByRole('button', { name: 'No', exact: true }).click();
    await sheet.getByLabel('My price').fill('');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(figure(page, 'Your price')).toHaveText('Ask me');

    // The page of the own card takes it for the same person, and not for a colleague.
    await page.goto(`/inventory/${id}`);
    await expect(page.getByLabel('Asking price')).toHaveValue('');
  });

  test('of a colleague shows before it is written over', async ({ people }) => {
    const { me, card } = await addBooths(people);
    const { id, cardId } = await add(people, me, card, { cents: 8_800 });
    const staff = await people.addStaff(me);
    const page = await me.open(`/cards/${cardId}`);
    await solid(page).click();
    const sheet = dialog(page, 'Change my price');
    await expect(sheet.getByLabel('My price')).toHaveValue('88');
    const { version } = await staff.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
    await staff.ask('PATCH /v1/items/{itemId}', {
      path: { itemId: id },
      body: { version, priceCents: 9_900 },
    });
    await sheet.getByLabel('My price').fill('80');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet.getByText('Now: $99')).toBeVisible();
    await expect(sheet.getByLabel('My price')).toHaveValue('80');
    const priceOf = async () =>
      (await me.ask('GET /v1/items/{itemId}', { path: { itemId: id } })).priceCents;
    expect(await priceOf()).toBe(9_900);
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toHaveCount(0);
    expect(await priceOf()).toBe(8_000);
  });

  test('is for one of several, by its number, and staff can change it too', async ({ people }) => {
    const { me, card } = await addBooths(people);
    const staff = await people.addStaff(me);
    const first = await add(people, me, card, { cents: 8_800 });
    const second = await add(people, me, card, { cents: 8_800 });
    const page = await staff.open(`/cards/${first.cardId}`);
    await isThere(page);
    await solid(page).click();
    const question = dialog(page, 'Which one?');
    await question.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await solid(page).click();
    await expect(question.getByRole('button', { name: /^No\. / })).toHaveCount(2);
    await question.getByRole('button', { name: `No. ${second.certNumber} · you ask $88` }).click();
    const sheet = dialog(page, 'Change my price');
    await sheet.getByLabel('My price').fill('90');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toHaveCount(0);
    const prices = await Promise.all(
      [first, second].map(({ id }) => me.ask('GET /v1/items/{itemId}', { path: { itemId: id } })),
    );
    expect(prices.map(({ priceCents }) => priceCents)).toEqual([8_800, 9_000]);
    // What a card has cost is only for the owner.
    await expect(page.getByText(/you get/i)).toHaveCount(0);
  });
});

/** With a clock that the test can move. What the page looks at by itself it then looks at again. */
async function openWithClock(seller: Person, path: string): Promise<Page> {
  const page = await seller.open('/health');
  await page.clock.install();
  await page.goto(path);
  await isThere(page);
  return page;
}
/** Somebody has looked at something else for a while, and is back in the app. */
async function comeBack(page: Page): Promise<void> {
  await page.clock.fastForward(16_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
}
const sellAtBooth = (person: Person, itemId: string, showId: string) =>
  person.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId },
    body: { clientId: crypto.randomUUID(), priceCents: 8_000, showId },
  });

test.describe('what others do while the page is open', () => {
  test('a colleague accepts the offer, and then the hold is over', async ({ people, world }) => {
    const { me, north, card } = await addBooths(people);
    const { id, cardId } = await add(people, me, card, { cents: 8_800 });
    await add(people, north, card, { cents: 9_000 });
    const staff = await people.addStaff(me);
    const sam = await people.addPerson({ displayName: 'Sam Field' });
    const { id: offerId } = await offer(sam, id, 8_000);
    const page = await openWithClock(me, `/cards/${cardId}`);
    await expect(solid(page)).toHaveText('Accept $80');
    await expect(figure(page, 'Low ask')).toHaveText('$88');
    await staff.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
    await page.clock.fastForward(36_000);
    await expect(solid(page)).toHaveText('Open the offer');
    await expect(solid(page)).toHaveAttribute('href', `/deals/offers/${offerId}`);
    await expect(main(page).getByText(/^On hold for Sam Field at \$80, /)).toBeVisible();
    await expect(figure(page, 'Low ask')).toHaveText('$90');
    // The own row leads to the offer too: its price cannot be changed now.
    expect((await rowsOf(part(page, 'Buy from')))[0]).toEqual([
      'You',
      'Booth 214, On hold',
      '$88',
      'Open',
    ]);
    await expect(part(page, 'Buy from').getByRole('link')).toHaveAttribute(
      'href',
      `/deals/offers/${offerId}`,
    );

    await world.query(
      `update app.reservations set expires_at = now() + interval '7 seconds' where item_id = $1`,
      [id],
    );
    await page.goto(`/cards/${cardId}?again`);
    await expect(main(page).getByText(/^On hold for Sam Field at \$80, 0:0\d left$/)).toBeVisible();
    await expect(solid(page)).toHaveText('Change my price', { timeout: 20_000 });
    await expect(main(page).getByText('Buyers find yours at Booth 214.')).toBeVisible();
    await expect(figure(page, 'Low ask')).toHaveText('$88');
    expect((await rowsOf(part(page, 'Buy from')))[0]).toEqual([
      'You',
      'Booth 214',
      '$88',
      'Change',
    ]);
  });

  test('a colleague sells the card at the booth', async ({ people }) => {
    const { me, north, card } = await addBooths(people);
    const first = await add(people, me, card, { cents: 8_800 });
    const second = await add(people, me, card, { cents: 8_900 });
    const third = await add(people, me, card, { cents: 9_000 });
    await add(people, north, card);
    const staff = await people.addStaff(me);
    await offer(await people.addPerson({ displayName: 'Sam Field' }), first.id, 8_000);
    const page = await openWithClock(me, `/cards/${first.cardId}`);
    await expect(solid(page)).toHaveText('Accept $80');
    // The offer for it ends, and that says that something has happened to the card.
    await sellAtBooth(staff, first.id, me.showId);
    await page.clock.fastForward(36_000);
    await expect(figure(page, 'Your price')).toHaveText('$89');
    await expect(solid(page)).toHaveText('Change my price');
    // Nothing says it of the other one, but whoever comes back to the page sees it.
    await sellAtBooth(staff, second.id, me.showId);
    await comeBack(page);
    await expect(figure(page, 'Your price')).toHaveText('$90');
    // And it does not stay like that on a phone that lies on the table.
    await sellAtBooth(staff, third.id, me.showId);
    await page.clock.fastForward(130_000);
    await expect(solid(page)).toHaveText('List yours');
    await expect(figure(page, 'Your price')).toHaveCount(0);
    expect(await rowsOf(part(page, 'Buy from'))).toEqual([
      ['Northside Cards', 'Booth 22', '$85', 'Message'],
    ]);
  });

  test('somebody else lists one for less: all numbers are of the same moment', async ({
    people,
  }) => {
    const { me, north, hill, card } = await addBooths(people);
    const { cardId } = await add(people, me, card, { cents: 8_800 });
    await add(people, north, card);
    const page = await openWithClock(me, `/cards/${cardId}`);
    await expect(figure(page, 'For sale')).toHaveText('2');
    const sheet = dialog(page, 'Change my price');
    const isLowest = async (price: string, count: string) => {
      await expect(figure(page, 'Low ask')).toHaveText(price);
      await expect(button(page, `PSA 10 ${price}`)).toHaveAttribute('aria-pressed', 'true');
      await expect(figure(page, 'For sale')).toHaveText(count);
      expect((await rowsOf(part(page, 'Buy from')))[0]).toEqual([
        'Hillcrest Cards',
        price,
        'Message',
      ]);
      await solid(page).click();
      await expect(sheet.getByText(/^The lowest price of the others/)).toHaveText(
        `The lowest price of the others is ${price}.`,
      );
      await page.keyboard.press('Escape');
    };
    await add(people, north, card, { grade: '9', cents: 4_100 }); // so that the grades stand there
    await add(people, hill, card, { cents: 7_000 });
    await comeBack(page);
    await isLowest('$70', '3');

    // The same after going to another page and back.
    await page.getByRole('navigation').getByRole('link', { name: 'Inventory' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inventory');
    await add(people, hill, card, { cents: 6_500 });
    await page.clock.fastForward(16_000);
    await page.goBack();
    await isLowest('$65', '4');
  });
});

test('the lowest price of the others is one that somebody can pay', async ({ people }) => {
  const { me, north, hill, card } = await addBooths(people);
  const { cardId } = await add(people, me, card, { cents: 8_800 });
  await add(people, hill, card);
  const { id } = await add(people, north, card, { cents: 7_000 });
  const { id: offerId } = await offer(await people.addPerson(), id, 6_500);
  await north.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
  const page = await me.open(`/cards/${cardId}`);
  await isThere(page);
  await expect(figure(page, 'Low ask')).toHaveText('$85');
  expect((await rowsOf(part(page, 'Buy from')))[0]).toEqual([
    'Northside Cards',
    'Booth 22, On hold',
    '$70',
    'Message',
  ]);
  await solid(page).click();
  await expect(
    dialog(page, 'Change my price').getByText('The lowest price of the others is $85.'),
  ).toBeVisible();
});

test('an offer for another grade shows, and so does what a buyer has to answer', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  const ten = await add(people, me, card, { cents: 8_800 });
  const nine = await add(people, me, card, { grade: '9', cents: 4_500 });
  await add(people, north, card, { cents: 9_000 });
  const sam = await people.addPerson({ displayName: 'Sam Field' });
  const maya = await people.addPerson({ displayName: 'Maya Patel' });
  await offer(sam, nine.id, 4_000);
  const { id: offerId } = await offer(maya, ten.id, 7_500);
  const counter = await me.ask('POST /v1/offers/{offerId}/counter', {
    path: { offerId },
    body: { amountCents: 8_200 },
  });
  const page = await openWithStock(me);
  // It begins where somebody waits.
  await page.goto(`/cards/${ten.cardId}`);
  await expect(solid(page)).toHaveText('Accept $40');
  await expect(button(page, /^PSA 9 /)).toHaveAttribute('aria-pressed', 'true');
  await expect(main(page).getByText('You asked')).toHaveCount(0);

  await button(page, /^PSA 10 /).click();
  await expect(solid(page)).toHaveText('Change my price');
  const asked = main(page).getByText(/^You asked Maya Patel for \$82, \d+ min left$/);
  await expect(asked).toBeVisible();
  await expect(asked.getByRole('link')).toHaveAttribute('href', `/deals/offers/${counter.id}`);
  await checkSizes(page, 'seller-market-other-grade');
  await button(page, 'Offer $40 waiting for PSA 9').click();
  await expect(page).toHaveURL(`/cards/${ten.cardId}?grader=PSA&grade=9`);
  await expect(solid(page)).toHaveText('Accept $40');
  await expect(main(page).getByText(/waiting for/)).toHaveCount(0);

  // A lower price ends the own one too, and it is not called an offer of the buyer.
  await button(page, /^PSA 10 /).click();
  await solid(page).click();
  const sheet = dialog(page, 'Change my price');
  await sheet.getByLabel('My price').fill('81');
  await expect(
    sheet.getByText('Your offer to Maya Patel for $82 ends with this price.'),
  ).toBeVisible();
});

test('on a new phone the page does not wait for the inventory', async ({ people }) => {
  const { me, north, card } = await addBooths(people);
  const { id, cardId } = await add(people, me, card, { cents: 8_800 });
  await add(people, north, card);
  const hidden = newCard();
  const mine = await add(people, me, hidden, { visibility: 'private' });
  const { cardId: hiddenId } = await add(people, north, hidden);
  await offer(await people.addPerson({ displayName: 'Sam Field' }), id, 8_000);
  const page = await me.open('/health');
  const waiting: (() => void)[] = [];
  let isSlow = true;
  await page.route(
    (url) => url.pathname === '/v1/items',
    async (route) => {
      if (isSlow) await new Promise<void>((go) => waiting.push(go));
      await route.continue();
    },
  );
  await page.goto(`/cards/${cardId}`);
  await expect(figure(page, 'Low ask')).toHaveText('$85');
  await expect(part(page, 'Buy from').getByRole('listitem')).toHaveCount(2);
  // The own one is in the list of the page, so its price and what to do are known.
  await expect(figure(page, 'Your price')).toHaveText('$88');
  await expect(solid(page)).toHaveText('Accept $80');

  // Only the inventory knows of one that nobody else sees. Until then the page says nothing about it, and keeps the room.
  await page.goto(`/cards/${hiddenId}`);
  await expect(figure(page, 'Low ask')).toHaveText('$85');
  await expect(part(page, 'Buy from')).toBeVisible();
  const does = page.locator('.market-does');
  await expect(does).toHaveAttribute('aria-busy', 'true');
  await expect(solid(page)).toHaveCount(0);
  const top = async () => (await part(page, 'Buy from').boundingBox())?.y ?? 0;
  const before = await top();
  await check(page);
  isSlow = false;
  for (const go of waiting) go();
  await expect(solid(page)).toHaveText('Put mine up for sale');
  await expect(solid(page)).toHaveAttribute('href', `/inventory/${mine.id}`);
  expect(Math.abs((await top()) - before)).toBeLessThan(24);
});

test('the main button and what belongs to it are in the first view, also on a low phone', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  const { id, cardId } = await add(people, me, card, { cents: 8_800, hasPhoto: true });
  for (const [grade, cents] of [
    ['10', 8_500],
    ['9', 4_100],
    ['8', 2_400],
    [null, 1_200],
  ] as const) {
    await add(people, north, card, { grade, cents });
  }
  await offer(await people.addPerson({ displayName: 'Sam Field' }), id, 8_000);
  const page = await me.open(`/cards/${cardId}`);
  await isThere(page);
  await expect(solid(page)).toHaveText('Accept $80');
  const tops = () =>
    page
      .getByRole('group', { name: 'Grade' })
      .getByRole('button')
      .evaluateAll((chips) => new Set(chips.map((chip) => chip.getBoundingClientRect().top)).size);
  for (const [width, height] of [
    [390, 844],
    [390, 740],
    [390, 664],
    [375, 667],
    [360, 640],
    [320, 700],
  ] as const) {
    await test.step(`${width} x ${height}`, async () => {
      await page.setViewportSize({ width, height });
      const know = await page.locator('.market-know').boundingBox();
      const bar = await page.locator('.tabs').boundingBox();
      expect((know?.y ?? 0) + (know?.height ?? 0)).toBeLessThanOrEqual(bar?.y ?? 0);
      expect(await tops()).toBe(1);
      await check(page);
    });
  }
});

test('for a card of the second shop the sheet knows the offers of that shop', async ({
  people,
  world,
}) => {
  const { me, north, card } = await addBooths(people);
  const { showId } = me;
  const second = await people.addSeller({ displayName: 'Second Shop', table: '9', showId });
  await world.query(
    `insert into app.seller_members (id, seller_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'staff')`,
    [second.sellerId, me.id],
  );
  const { cardId } = await add(people, me, card, { cents: 8_800 });
  await add(people, north, card);
  const theirs = await add(people, second, card, { cents: 8_600 });
  await offer(await people.addPerson({ displayName: 'Sam Field' }), theirs.id, 8_400);
  const page = await me.open('/health');
  await page.goto(`/cards/${cardId}`);
  await isThere(page);
  const first = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.endsWith(':me')) ?? '';
    return key.replace(/me$/, 'shop');
  });
  await page.evaluate(([key, id]) => localStorage.setItem(key ?? '', JSON.stringify(id)), [
    first,
    me.sellerId,
  ] as const);
  await page.reload();
  await isThere(page);
  expect(await rowsOf(part(page, 'Buy from'))).toEqual([
    ['Northside Cards', 'Booth 22', '$85', 'Message'],
    ['Second Shop', 'Booth 9', '$86', 'Change'],
    ['You', 'Booth 214', '$88', 'Change'],
  ]);
  await tapRow(page, 'Buy from', 'Second Shop');
  const sheet = dialog(page, 'Change my price');
  await expect(sheet.getByLabel('My price')).toHaveValue('86');
  await sheet.getByLabel('My price').fill('82');
  await expect(
    sheet.getByText('The offer of Sam Field for $84 ends with this price.'),
  ).toBeVisible();

  // Without them the price can be changed all the same, and the sheet says what it does not know.
  await page.goto('/health');
  await refuse(page, 'GET /v1/deals', { status: 400, code: 'invalid_request', times: 40 });
  await page.goto(`/cards/${cardId}`);
  await tapRow(page, 'Buy from', 'Second Shop');
  await expect(sheet.getByRole('alert')).toContainText('The offers for it did not load.');
  await expect(sheet.getByLabel('My price')).toHaveValue('86');
  await check(page);
});

test('the only seller with two prices sees both, and none of them as that of somebody else', async ({
  people,
}) => {
  const { me, card } = await addBooths(people);
  const { cardId } = await add(people, me, card, { cents: 8_800 });
  await add(people, me, card, { cents: 9_000 });
  const page = await me.open(`/cards/${cardId}`);
  await isThere(page);
  await expect(figure(page, 'Your price')).toHaveText('$88');
  await expect(part(page, 'Buy from')).toHaveCount(0);
  expect(await rowsOf(part(page, 'Yours'))).toEqual([
    ['Booth 214', '$88', 'Change'],
    ['Booth 214', '$90', 'Change'],
  ]);
  await expect(main(page).getByText('Highest ask')).toHaveCount(0);
  await check(page);
  await tapRow(page, 'Yours', '$90');
  await expect(dialog(page, 'Change my price').getByLabel('My price')).toHaveValue('90');
});

test('a tap anywhere in a row writes to its seller', async ({ people }) => {
  const { me, north, card } = await addBooths(people);
  const { cardId } = await add(people, north, card);
  const page = await me.open(`/cards/${cardId}`);
  await tapRow(page, 'Buy from', 'Northside Cards');
  const sheet = dialog(page, 'Message the seller');
  await sheet.getByLabel('Your message').fill('Can you do 80?');
  await check(page);
  await sheet.getByRole('button', { name: 'Send' }).click();
  await expect(page).toHaveURL(/\/deals\/messages\//);
  const { threads } = await north.ask('GET /v1/threads', {
    query: { side: 'selling', sellerId: north.sellerId },
  });
  expect(threads[0]?.lastMessage?.body).toBe('Can you do 80?');
});

test('a request that fails says so in one line, and the rest of the page stays', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  const { cardId } = await add(people, me, card, { cents: 8_800 });
  await add(people, north, card);
  const page = await openWithStock(me);
  await refuse(page, 'GET /v1/listings', { status: 400, code: 'invalid_request', times: 1 });
  await page.goto(`/cards/${cardId}`);
  await expect(figure(page, 'Low ask')).toHaveText('$85');
  await expect(part(page, 'Buy from')).toHaveCount(0);
  await expect(main(page).getByRole('alert')).toContainText('Who else has one did not load.');
  // The page does not know where the own card is, so it does not say that nobody can find it.
  await expect(solid(page)).toHaveText('Change my price');
  await expect(main(page).getByText('Yours is for sale.')).toBeVisible();
  await expect(part(page, 'Sold prices')).toBeVisible();
  await check(page);

  // The offers did not come. What there is to do stands there all the same.
  await page.goto('/health');
  await refuse(page, 'GET /v1/deals', { status: 503, times: 40 });
  await page.goto(`/cards/${cardId}`);
  await expect(solid(page)).toHaveText('Change my price', { timeout: 40_000 });
  await expect(main(page).getByRole('alert')).toContainText('Your offers did not load.');
  await expect(main(page).getByRole('button', { name: 'Try again' })).toHaveCount(1);
  await expect(part(page, 'Buy from').getByRole('listitem')).toHaveCount(2);
  await takePicture(page, 'seller-market-failed');
});

test('without a connection the page stays as it was', async ({ people }) => {
  const { me, north, card } = await addBooths(people);
  const { cardId } = await add(people, me, card, { cents: 8_800 });
  await add(people, north, card);
  const page = await me.open(`/cards/${cardId}`);
  await isThere(page);
  await cutConnection(page);
  await expect(page.getByText(/^No connection\./).first()).toBeVisible();
  await expect(figure(page, 'Low ask')).toHaveText('$85');
  await expect(part(page, 'Buy from').getByRole('listitem')).toHaveCount(2);
  await check(page);
});

test('a buyer has the page with the copies as before, and the switch of sides changes it', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  const { cardId } = await add(people, north, card);
  const page = await me.open(`/cards/${cardId}`);
  await isThere(page);
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.endsWith(':me')) ?? '';
    localStorage.setItem(key.replace(/me$/, 'side'), JSON.stringify('buyer'));
  });
  await page.reload();
  await expect(main(page).getByText('1 copy')).toBeVisible();
  await expect(page.locator('.market')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Tell me when one is for sale' })).toBeVisible();

  const buyer = await people.addPerson();
  const phone = await buyer.open(`/cards/${cardId}`);
  await expect(main(phone).getByText('1 copy')).toBeVisible();
  await expect(phone.locator('.market')).toHaveCount(0);
});

test('"Wanted by" is a step with a plus, for the one grade that it is about', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  const { id, cardId } = await add(people, north, card);
  await add(people, north, card, { grade: '9', cents: 4_100 });
  const { listings } = await north.ask('GET /v1/listings', { query: { cardId } });
  const listing = listings.find((one) => one.id === id);
  // Nobody is counted before the app has said it (D76), so the list is made up.
  const answer = { cards: [{ wantedBy: 20, listing, lowestCents: 8_500, highestBidCents: null }] };
  const buyer = await people.addPerson();
  const [shop, phone] = [await me.open('/health'), await buyer.open('/health')];
  for (const page of [shop, phone]) {
    await page.route('**/v1/cards/wanted?*', async (route) =>
      route.fulfill({ response: await route.fetch(), json: answer }),
    );
  }
  await shop.goto(`/cards/${cardId}?grader=PSA&grade=10`);
  await expect(fact(shop, 'Wanted by')).toHaveText('20+');
  await check(shop);
  await button(shop, 'PSA 9 $41').click();
  await expect(figure(shop, 'Low ask')).toHaveText('$41');
  await expect(fact(shop, 'Wanted by')).toHaveCount(0);

  await phone.goto(`/cards/${cardId}`);
  await expect(main(phone).getByText('PSA 10: Wanted by 20+')).toBeVisible();
  await phone.getByRole('button', { name: /^PSA 10 / }).click();
  await expect(main(phone).getByText('Wanted by 20+', { exact: true })).toBeVisible();
  await check(phone);
  await phone.getByRole('button', { name: /^PSA 9 / }).click();
  await expect(main(phone).getByText('1 copy')).toBeVisible();
  await expect(main(phone).getByText(/Wanted by/)).toHaveCount(0);
});

test('a box has the same page, without a grade and without other sites', async ({ people }) => {
  const { me, north } = await addBooths(people);
  const sealedProduct = {
    sport: 'golf' as const,
    brand: 'Upper Deck',
    year: '2001',
    name: `Golf ${letters()}`,
    boxType: 'hobby_box' as const,
    upc: newUpc(),
  };
  let boxId = '';
  for (const [seller, priceCents] of [
    [north, 12_500],
    [me, 13_000],
    [me, 13_000],
  ] as const) {
    const { sellerId } = seller;
    const { id } = await seller.ask('POST /v1/items', {
      body: { sellerId, sealedProduct, priceCents, ships: false },
    });
    await seller.ask('POST /v1/items/bulk', {
      body: { sellerId, itemIds: [id], visibility: 'live' },
    });
    const listed = await seller.ask('GET /v1/listings/{itemId}', { path: { itemId: id } });
    boxId = listed.sealedProduct?.id ?? '';
  }
  const page = await me.open(`/boxes/${boxId}`);
  await isThere(page);
  await expect(main(page).getByText('2001 · Hobby box', { exact: true })).toBeVisible();
  await expect(figure(page, 'Low ask')).toHaveText('$125');
  expect(await rowsOf(part(page, 'Buy from'))).toEqual([
    ['Northside Cards', 'Booth 22', '$125', 'Message'],
    ['You', 'Booth 214, 2 boxes', '$130', 'Change'],
  ]);
  await expect(main(page).getByRole('group', { name: 'Grade' })).toHaveCount(0);
  await expect(part(page, 'Sold prices')).toHaveCount(0);
  await expect(main(page).getByText('2001', { exact: true })).toBeVisible(); // in place of a number
  await sayNothingAboutPaying(page);
  await checkSizes(page, 'seller-market-box');
  await button(page, 'List another').click();
  await expect(page).toHaveURL('/sell/type');
  await expect(main(page).getByRole('region', { name: 'Which card' })).toContainText(
    sealedProduct.name,
  );
});

test('a grade that nobody has, or that does not exist, shows no numbers of another one', async ({
  people,
}) => {
  const { me, north, card } = await addBooths(people);
  const { cardId } = await add(people, north, card);
  const page = await me.open(`/cards/${cardId}?grader=PSA&grade=7`);
  await isThere(page);
  await expect(main(page).getByText(/PSA\s7$/)).toBeVisible();
  await expect(page.locator('.market-prices')).toHaveCount(0);
  await expect(part(page, 'Buy from')).toHaveCount(0);
  await expect(solid(page)).toHaveText('List yours');
  // The way to one that somebody has.
  await button(page, 'PSA 10 $85').click();
  await expect(figure(page, 'Low ask')).toHaveText('$85');
  await page.goto(`/cards/${cardId}?grader=nobody`);
  await expect(figure(page, 'Low ask')).toHaveText('$85');
  await page.goto(`/cards/${crypto.randomUUID()}`);
  await expect(page.getByText('Nobody shows this at the moment.')).toBeVisible();
});

test.describe('while people can pay online', () => {
  test.use({ payments: 'on' });

  interface Sale {
    ago: number;
    cents: number;
  }
  /** Sales become public days after they were made, so they are made up. The rest comes from the API. */
  async function makeUp(
    page: Page,
    sales: readonly Sale[],
    { slab = '10', typical }: { slab?: string; typical?: number } = {},
  ): Promise<string[]> {
    const asked: string[] = [];
    const inOrder = sales.toSorted((a, b) => a.ago - b.ago || b.cents - a.cents);
    const [last] = inOrder;
    await page.route(/\/v1\/cards\/[^/]+\/market$/, async (route) => {
      const response = await route.fetch();
      const market = (await response.json()) as Market;
      const grades = market.grades.map((group) =>
        group.slab?.grade !== slab
          ? group
          : {
              ...group,
              sales: {
                count: inOrder.length,
                // The market goes by time, and the history by day. For one day they can differ (D63).
                lastCents: 1,
                lastSoldOn: last ? dayOf(last.ago) : null,
                typical: typical
                  ? {
                      lowCents: typical - 500,
                      medianCents: typical,
                      highCents: typical + 500,
                      sellers: 9,
                      since: dayOf(300),
                    }
                  : null,
              },
            },
      );
      await route.fulfill({ response, json: { ...market, grades } });
    });
    await page.route(/\/v1\/cards\/[^/]+\/sales-history\b/, async (route) => {
      const { searchParams } = new URL(route.request().url());
      const range = searchParams.get('range') as History['range'];
      asked.push(range);
      const all = inOrder.filter(({ ago }) => ago < { '30d': 30, '90d': 90, '1y': 365 }[range]);
      const points = all.map(({ ago, cents }) => ({
        soldOn: dayOf(ago),
        totalCents: cents,
        source: 'own' as const,
      }));
      const prices = all.map(({ cents }) => cents);
      const response = await route.fetch();
      const json: History = {
        ...((await response.json()) as History),
        count: all.length,
        highCents: all.length === 0 ? null : Math.max(...prices),
        lowCents: all.length === 0 ? null : Math.min(...prices),
        last: points[0] ?? null,
        points,
        leftOut: 0,
      };
      await route.fulfill({ response, json });
    });
    return asked;
  }
  /** 5 in 30 days, 14 in 90 days, 16 in a year. The newest day has two, and so has the day of the lowest. */
  const SALES: readonly Sale[] = [
    { ago: 8, cents: 8_200 },
    { ago: 8, cents: 7_900 },
    { ago: 12, cents: 8_500 },
    { ago: 20, cents: 8_000 },
    { ago: 29, cents: 7_700 },
    ...[7_400, 7_600, 8_100, 9_600, 8_800, 7_500, 7_000].map((cents, index) => ({
      ago: 34 + index * 7,
      cents,
    })),
    { ago: 84, cents: 6_200 },
    { ago: 84, cents: 5_800 },
    { ago: 200, cents: 4_000 },
    { ago: 300, cents: 3_000 },
  ];
  const chart = (page: Page) => part(page, 'Sold prices');
  const days = (page: Page) => chart(page).getByRole('img');
  const range = (page: Page, name: string) =>
    chart(page).getByRole('button', { name, exact: true });

  test('the way of the price, the numbers beside it and the last sales agree', async ({
    people,
  }) => {
    test.setTimeout(150_000);
    const { me, north, card } = await addBooths(people);
    const { cardId } = await add(people, me, card, { cents: 8_800, hasPhoto: true });
    await add(people, north, card);
    const page = await me.open('/health');
    const asked = await makeUp(page, SALES, { typical: 8_100 });
    await page.goto(`/cards/${cardId}?look`);
    await isThere(page);
    await expect(figure(page, /^Last sale, /)).toHaveText('$82');
    await expect(figure(page, 'Low ask')).toHaveText('$85');
    // Nobody has bid, so the own price takes the third place.
    await expect(figure(page, 'Your price')).toHaveText('$88');
    await expect(figure(page, 'High bid')).toHaveCount(0);
    await expect(
      main(page).getByText('No bids yet. Buyers find yours at Booth 214.'),
    ).toBeVisible();
    for (const [name, value] of [
      ['Sales in 30 days', '5'],
      ['Sales in 90 days', '14'],
      ['Sales in 1 year', '16'],
      ['Typical price in 1 year', '$81'],
    ] as const) {
      await expect(fact(page, name)).toHaveText(value);
    }

    // One dot for each day, and the line goes through the highest sale of it.
    await expect(days(page)).toHaveCount(12);
    await expect(chart(page).locator('.market-line')).toHaveCount(1);
    const words = chart(page).locator('.market-say');
    await expect(words).toHaveCount(3);
    await expect(words.nth(0)).toHaveText('Highest $96');
    await expect(words.nth(1)).toHaveText('Lowest $58');
    await expect(words.nth(2)).toHaveText(/^\$82, \w{3} \d+$/);
    await expect(chart(page).locator('svg')).toHaveAccessibleName(
      /^14 sales in 90 days, from \$58 to \$96\. The last one \$82, /,
    );
    await checkSizes(page, 'seller-market-sold');

    // The keys go from day to day, and each says all that was paid.
    await range(page, '1 year').focus();
    await page.keyboard.press('Tab');
    await expect(days(page).last()).toBeFocused();
    await expect(chart(page).locator('.dash-tip')).toContainText('$82 and $79');
    await page.keyboard.press('Home');
    await expect(chart(page).locator('.dash-tip')).toContainText('$62 and $58');
    await page.keyboard.press('Escape');
    await expect(chart(page).locator('.dash-tip')).toHaveCount(0);
    const box = await chart(page).locator('svg').boundingBox();
    if (box === null) throw new Error('There is no drawing');
    await page.mouse.move(box.x + box.width - 60, box.y + box.height / 2);
    await expect(chart(page).locator('.dash-tip')).toBeVisible();
    await page.mouse.move(2, 2);
    await expect(chart(page).locator('.dash-tip')).toHaveCount(0);

    const trades = part(page, 'Recent trades');
    await expect(trades.getByRole('definition')).toHaveText([
      '$82',
      '$79',
      '$85',
      '$80',
      '$77',
      '$74',
      '$76',
      '$81',
    ]);
    await trades.getByRole('button', { name: 'See all 14 sales in 90 days' }).click();
    await expect(trades.getByRole('definition')).toHaveCount(14);
    await expect(trades.getByRole('button')).toHaveCount(0);

    // Another range changes the drawing alone.
    const height = (await chart(page).boundingBox())?.height;
    await range(page, '30 days').click();
    await expect(days(page)).toHaveCount(4);
    await expect(chart(page).locator('.market-line')).toHaveCount(0); // a few days make no way
    await expect(chart(page).locator('.market-dot')).toHaveCount(5);
    expect((await chart(page).boundingBox())?.height).toBe(height);
    await range(page, '1 year').click();
    await expect(days(page)).toHaveCount(14);
    await expect(fact(page, 'Sales in 90 days')).toHaveText('14');
    expect(asked).toEqual(['90d', '30d', '1y']);
  });

  test('a card that was sold long ago begins with the year, and one that never was has no chart', async ({
    people,
  }) => {
    const { me, north, card } = await addBooths(people);
    const { cardId } = await add(people, north, card);
    const page = await me.open('/health');
    const asked = await makeUp(page, [{ ago: 200, cents: 4_000 }]);
    await page.goto(`/cards/${cardId}?look`);
    await expect(figure(page, /^Last sale, /)).toHaveText('$40');
    await expect(range(page, '1 year')).toHaveAttribute('aria-pressed', 'true');
    await expect(days(page)).toHaveCount(1);
    await expect(fact(page, 'Sales in 1 year')).toHaveText('1');
    await expect(fact(page, 'Sales in 90 days')).toHaveCount(0); // no zero
    await expect(main(page).getByText('No bids yet. We tell people who want it')).toBeVisible();
    await range(page, '30 days').click();
    await expect(chart(page).getByText('Not sold in the last 30 days.')).toBeVisible();
    await check(page);
    await chart(page).getByRole('button', { name: 'Show 1 year' }).click();
    await expect(days(page)).toHaveCount(1);
    expect(asked).toEqual(['1y', '30d']);

    await page.unrouteAll({ behavior: 'wait' });
    await page.goto(`/cards/${cardId}?again`);
    await isThere(page);
    await expect(chart(page).getByText('Not sold here yet. See what it went for on')).toBeVisible();
    await expect(chart(page).locator('svg[role="group"]')).toHaveCount(0);
    await expect(part(page, 'Recent trades')).toHaveCount(0);
    await expect(part(page, 'Sell to')).toHaveCount(0);
  });

  test('a card goes to the highest bid with two taps, and not to one that it cannot go to', async ({
    people,
    world,
  }) => {
    const { me, north, card } = await addBooths(people);
    await people.allowPayouts(me);
    const { id, cardId } = await add(people, me, card, {
      cents: 8_800,
      ships: true,
      hasPhoto: true,
    });
    await add(people, north, card);
    const bid = async (displayName: string, amountCents: number, isAnonymous = false) => {
      const buyer = await people.addBuyer();
      await buyer.ask('PATCH /v1/me', { body: { displayName } });
      const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
      await buyer.ask('POST /v1/bids', {
        body: {
          cardId,
          slab: { grader: 'PSA', grade: '10' },
          amountCents,
          isAnonymous,
          paymentMethodId: paymentMethods[0]?.id ?? '',
        },
      });
      // Others only see it from the next full hour on.
      await world.query(
        `update app.bids set created_at = created_at - interval '2 hours' where buyer_id = $1`,
        [buyer.id],
      );
      return buyer;
    };
    await bid('Ramsey Row', 7_600);
    await bid('Second Row Cards', 7_800);
    await bid('Quiet Buyer', 7_500, true);
    const page = await me.open(`/cards/${cardId}`);
    await isThere(page);
    await expect(figure(page, 'High bid')).toHaveText('$78');
    await expect(solid(page)).toHaveText('Sell for $78');
    await expect(
      main(page).getByText(/^Second Row Cards\. You get \$[\d.]+ after fees\.$/),
    ).toBeVisible();
    expect(await rowsOf(part(page, 'Sell to'))).toEqual([
      ['Second Row Cards', '$78', 'Sell'],
      ['Ramsey Row', '$76', 'Sell'],
      ['Anonymous', '$75', 'Sell'],
    ]);
    await expect(page.getByText('Quiet Buyer')).toHaveCount(0);
    await checkSizes(page, 'seller-market-bids');

    // An offer that is more goes before it, and one that is less does not.
    const sam = await people.addPerson({ displayName: 'Sam Field' });
    const { id: offerId } = await offer(sam, id, 7_700);
    await page.reload();
    await isThere(page);
    await expect(solid(page)).toHaveText('Sell for $78');
    await expect(link(page, '1 offer waiting')).toHaveAttribute('href', '/deals');
    await sam.ask('POST /v1/offers/{offerId}/withdraw', { path: { offerId } });
    await offer(sam, id, 8_000);
    await page.reload();
    await isThere(page);
    await expect(solid(page)).toHaveText('Accept $80');

    // Below the own price nothing is wrong with a bid. Above it, the price has to go up first.
    await tapRow(page, 'Buy from', 'You');
    const sheet = dialog(page, 'Change my price');
    await expect(sheet.getByText(/^The offer of/)).toHaveCount(0);
    await sheet.getByLabel('My price').fill('77');
    await expect(
      sheet.getByText('The offer of Sam Field for $80 ends with this price.'),
    ).toBeVisible();
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(solid(page)).toHaveText('Sell for $76'); // the offer of $80 has ended with it
    expect((await rowsOf(part(page, 'Sell to')))[0]).toEqual([
      'Second Row Cards',
      'Its price is lower than this bid. Raise it first.',
      '$78',
      'Open mine',
    ]);

    await tapRow(page, 'Sell to', 'Ramsey Row');
    const question = dialog(page, 'Sell for $76?');
    await expect(question).toContainText('You pay for shipping.');
    await question.getByRole('button', { name: 'Not now' }).click();
    await expect(page).toHaveURL(`/cards/${cardId}`);
    await solid(page).click();
    await question.getByRole('button', { name: 'Sell for $76' }).click();
    await expect(page).toHaveURL(/\/deals\/sales\//);
    await expect(main(page).getByText('$76').first()).toBeVisible();
  });

  test('whoever has no copy sees the bids, and nothing that looks like a way to sell', async ({
    people,
    world,
  }) => {
    const { me, north, card } = await addBooths(people);
    await people.allowPayouts(north);
    const { cardId } = await add(people, north, card, { ships: true, hasPhoto: true });
    const buyer = await people.addBuyer();
    const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
    await buyer.ask('POST /v1/bids', {
      body: {
        cardId,
        slab: { grader: 'PSA', grade: '10' },
        amountCents: 7_800,
        isAnonymous: false,
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    await world.query(
      `update app.bids set created_at = created_at - interval '2 hours' where buyer_id = $1`,
      [buyer.id],
    );
    const page = await openWithStock(me);
    const asked = listen(page);
    await page.goto(`/cards/${cardId}`);
    await isThere(page);
    await expect(figure(page, 'High bid')).toHaveText('$78');
    await expect(solid(page)).toHaveText('List yours');
    await expect(main(page).getByText('We tell people who want it', { exact: false })).toHaveText(
      'We tell people who want it at your price.',
    );
    expect(await rowsOf(part(page, 'Sell to'))).toEqual([['Jordan Lee', '$78']]);
    expect(await rowsOf(part(page, 'Buy from'))).toEqual([
      ['Northside Cards', 'Booth 22 · Ships', '$85', 'Buy'],
    ]);
    expect(asked.filter((one) => /deals|seller/.test(one))).toEqual([]);
    await tapRow(page, 'Buy from', 'Northside Cards');
    await expect(page).toHaveURL(/\/items\//);
    await expect(page.getByRole('button', { name: 'Make offer' })).toBeVisible();
  });

  /** Somebody who pays online, and what they would pay. Others only see it from the next full hour on. */
  async function bidFor(people: People, world: World, cardId: string, amountCents: number) {
    const buyer = await people.addBuyer();
    const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
    await buyer.ask('POST /v1/bids', {
      body: {
        cardId,
        slab: { grader: 'PSA', grade: '10' },
        amountCents,
        isAnonymous: false,
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    await world.query(
      `update app.bids set created_at = created_at - interval '2 hours' where buyer_id = $1`,
      [buyer.id],
    );
  }

  test('"Sell" always does something, also when the page has an old price of the card', async ({
    people,
    world,
  }) => {
    const { me, north, card } = await addBooths(people);
    await people.allowPayouts(me);
    const { id, cardId } = await add(people, me, card, {
      cents: 9_000,
      ships: true,
      hasPhoto: true,
    });
    await add(people, north, card);
    const staff = await people.addStaff(me);
    await bidFor(people, world, cardId, 7_800);
    const setPrice = async (who: Person, priceCents: number) => {
      const { version } = await who.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
      await who.ask('PATCH /v1/items/{itemId}', {
        path: { itemId: id },
        body: { version, priceCents },
      });
    };
    await setPrice(me, 7_000);
    const page = await me.open('/health');
    await page.clock.install();
    let old: string | undefined;
    // What the page knows of the copies stays as it was at first, as when a request gets lost on the way.
    await page.route('**/v1/listings?*', async (route) => {
      const response = await route.fetch();
      old ??= await response.text();
      await route.fulfill({ response, body: old });
    });
    await page.goto(`/cards/${cardId}`);
    await isThere(page);
    await expect(solid(page)).toHaveText('Change my price');
    await setPrice(staff, 8_800);
    await comeBack(page);
    await expect(solid(page)).toHaveText('Sell for $78');
    await solid(page).click();
    const question = dialog(page, 'Sell for $78?');
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: 'Not now' }).click();
    await tapRow(page, 'Sell to', 'Jordan Lee');
    await question.getByRole('button', { name: 'Sell for $78' }).click();
    await expect(page).toHaveURL(/\/deals\/sales\//);
  });

  test('of several own ones only those that are sent can go to a bid', async ({
    people,
    world,
  }) => {
    const { me, north, card } = await addBooths(people);
    await people.allowPayouts(me);
    const cheap = await add(people, me, card, { cents: 8_000, ships: true, hasPhoto: true });
    const dear = await add(people, me, card, { cents: 8_800, hasPhoto: true });
    await add(people, north, card, { cents: 9_500 });
    await bidFor(people, world, cheap.cardId, 7_800);
    const send = async (itemId: string, ships: boolean) => {
      const { version } = await me.ask('GET /v1/items/{itemId}', { path: { itemId } });
      await me.ask('PATCH /v1/items/{itemId}', { path: { itemId }, body: { version, ships } });
    };
    const page = await me.open(`/cards/${cheap.cardId}`);
    await isThere(page);
    // The dearer one is only at the booth.
    const question = dialog(page, 'Sell for $78?');
    const which = dialog(page, 'Which one do you sell?');
    for (const [first, second] of [
      [true, false],
      [false, true],
    ] as const) {
      await send(cheap.id, first);
      await send(dear.id, second);
      await page.reload();
      await isThere(page);
      await expect(solid(page)).toHaveText('Sell for $78');
      await solid(page).click();
      await expect(question).toBeVisible();
      await expect(which).toHaveCount(0);
      await question.getByRole('button', { name: 'Not now' }).click();
    }
    await send(cheap.id, true);
    await page.reload();
    await isThere(page);
    await solid(page).click();
    await expect(which.getByRole('button', { name: /^No\. / })).toHaveText([
      `No. ${dear.certNumber} · you ask $88`,
      `No. ${cheap.certNumber} · you ask $80`,
    ]);
    await which.getByRole('button', { name: `No. ${cheap.certNumber} · you ask $80` }).click();
    await question.getByRole('button', { name: 'Sell for $78' }).click();
    await expect(page).toHaveURL(/\/deals\/sales\//);
  });
});
