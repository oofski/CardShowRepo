import type { Locator, Page, Request } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import {
  check,
  expect,
  letters,
  measure,
  type People,
  type Person,
  takePicture,
  test,
} from './person.ts';

// What everybody sees: the cards, one card, the shows with their tables, and the shops.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/**
 * A show with a second day that is on. All tests of a run share the list of shows, and the app loads its first page only.
 * It begins with the one that has been on for longest, so this one is there.
 */
function addShow(people: People, name: string): Promise<string> {
  const at = (hours: number) => new Date(Date.now() + hours * HOUR);
  const day = (from: number, to: number) => ({
    opensAt: at(from).toISOString(),
    closesAt: at(to).toISOString(),
  });
  return people.addShow({
    name,
    startsAt: at(-40),
    endsAt: at(5),
    days: [day(-40, -32), day(-2, 5)],
  });
}

/** Everything that this phone asks the API for from now on. */
function requestsOf(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith('/v1/')) asked.push(`${request.method()} ${pathname}${search}`);
  });
  return asked;
}

/**
 * Gives a way to let 40 seconds pass. It ends when the bell has asked for news, which it does by itself twice a minute:
 * what the phone asks for in the next 25 seconds is because of what somebody does.
 */
function canWait(page: Page): () => Promise<void> {
  const onTheirWay = new Set<Request>();
  page.on('request', (request) => {
    if (request.isNavigationRequest()) onTheirWay.clear(); // those of the page before
    if (new URL(request.url()).pathname.startsWith('/v1/')) onTheirWay.add(request);
  });
  page.on('requestfinished', (request) => onTheirWay.delete(request));
  page.on('requestfailed', (request) => onTheirWay.delete(request));
  // The app gives a request up that takes 20 seconds, and sends it again.
  const isQuiet = () => expect.poll(() => onTheirWay.size).toBe(0);
  return async () => {
    await isQuiet();
    const bell = page.waitForResponse('**/v1/notifications/count');
    await page.clock.fastForward(40_000);
    await bell;
    await isQuiet();
  };
}

/** Opens something that was changed a moment ago. The web server can still have it from before, for 5 seconds. */
const openChanged = (page: Page, path: string, words: string) =>
  expect(async () => {
    await page.goto(path);
    await expect(page.getByText(words)).toBeVisible({ timeout: 2_000 });
  }).toPass();

const search = async (page: Page, words: string) => {
  await page.getByRole('searchbox', { name: 'Search cards' }).fill(words);
  await page.keyboard.press('Enter');
};
const tile = (page: Page, player: string) =>
  page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: player }) });

/** A sealed box for sale. */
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
  return id;
}

/** Where a card lies: only its page and the lists of the API know it. */
async function find(person: Person, itemId: string) {
  return person.ask('GET /v1/listings/{itemId}', { path: { itemId } });
}

test(
  'finds a card with words and filters, and comes back to the same place',
  { tag: '@iphone' },
  async ({ people, page }) => {
    const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
    const word = `Vale${letters()}`;
    // $10 to $300. The first five have no slab. Each waits for the one before: the API does one thing at a time for a
    // shop, and refuses what has to wait for it for some seconds.
    const itemIds: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      const { id } = await people.addItem(seller, {
        player: `Marcus ${word}`,
        priceCents: (index + 1) * 1_000,
        visibility: 'private',
        ...(index < 5 && { slab: undefined }),
      });
      itemIds.push(id);
    }
    await Promise.all(
      itemIds.filter((_, index) => index % 5 !== 0).map((id) => people.addPhoto(id)),
    );
    await seller.ask('POST /v1/items/bulk', {
      body: { sellerId: seller.sellerId, itemIds, visibility: 'live' },
    });
    await page.goto('/cards');
    const asked = requestsOf(page);
    const searches = () => asked.filter((one) => one.startsWith('GET /v1/listings?'));
    const total = (text: string) => page.getByText(text, { exact: true }); // 130 cards are others
    await search(page, word);
    await expect(page).toHaveURL(`/cards?q=${word}`);
    await expect(total('30 cards')).toBeVisible();
    await check(page);

    // The next page comes by itself, and a card far down opens.
    const cards = page.getByRole('main').getByRole('listitem');
    await cards.last().scrollIntoViewIfNeeded();
    await expect(cards).toHaveCount(30);
    await cards.nth(27).evaluate((one) => one.scrollIntoView({ block: 'center' }));
    const before = await page.evaluate(() => scrollY);
    expect(before).toBeGreaterThan(1_500);
    await cards.nth(27).getByRole('link').click();
    await expect(page.getByRole('button', { name: 'Make offer' })).toBeVisible();
    asked.length = 0;
    await page.goBack();
    await expect(total('30 cards')).toBeVisible();
    await expect(cards).toHaveCount(30);
    // Some phones round it.
    expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThanOrEqual(1);
    await expect(cards.nth(27)).toBeInViewport();
    expect(asked).toEqual([]);

    // A filter stands in the address and is no step back.
    await page.getByRole('button', { name: 'Graded only' }).click();
    await expect(page).toHaveURL(`/cards?q=${word}&graded=true`);
    await expect(total('25 cards')).toBeVisible();
    expect(await page.evaluate(() => scrollY)).toBe(0);

    // The number on the button is known before somebody takes it, and nobody asks for it twice.
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByLabel('Price to').fill('200');
    await expect(page.getByRole('button', { name: 'Show 15 cards' })).toBeVisible();
    await check(page); // it can take longer than the app keeps a number for the page
    asked.length = 0;
    await page.getByLabel('Price to').fill('100');
    await page.getByRole('button', { name: 'Show 5 cards' }).click();
    await expect(page).toHaveURL(`/cards?q=${word}&graded=true&maxPriceCents=10000`);
    await expect(page.getByRole('button', { name: 'Filters (1)' })).toBeVisible();
    await expect(cards).toHaveCount(5);
    expect(searches()).toHaveLength(1);

    await page.getByLabel('Sort').selectOption('Lowest price');
    await expect(cards.first()).toContainText('$60');
    await expect(cards.last()).toContainText('$100');

    // A search is a step. Its filters are there again, too.
    await search(page, `${word} silver`);
    await expect(page).toHaveURL(/q=\w+\+silver/);
    await page.goBack();
    await expect(page).toHaveURL(`/cards?q=${word}&graded=true&maxPriceCents=10000&sort=price_low`);
    await expect(cards.first()).toContainText('$60');
    await page.goBack();
    await expect(page).toHaveURL('/cards');
  },
);

test('the sheet with filters says what it cannot read, and one button empties it', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  for (const priceCents of [5_000, 15_000, 25_000]) await people.addItem(seller, { priceCents });
  // A link that is wrong, and nobody has typed anything yet.
  await page.goto(`/cards?seller=${seller.handle}&minYear=abc`);
  await page.getByRole('button', { name: 'Filters' }).click();
  const show = page.getByRole('button', { name: 'Show cards' });
  const year = page.getByLabel('Year from');
  await show.click();
  await expect(year).toHaveAccessibleDescription('Write the year as 2024.');
  await expect(year).toBeFocused();
  await year.fill('99');
  await page.getByLabel('Sport').focus();
  await show.click();
  await expect(year).toHaveAccessibleDescription('Write the year as 2024.');
  await expect(year).toBeFocused();
  await check(page);

  await year.fill('1999');
  const price = page.getByLabel('Price to');
  await price.fill('1,25');
  await show.click();
  await expect(price).toHaveAccessibleDescription('Write it as 40 or 40.50.');
  await expect(price).toBeFocused();
  await price.fill('');
  await page.getByLabel('Price from').fill('200');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(year).toHaveValue('');
  await expect(page.getByLabel('Price from')).toHaveValue('');
  await page.getByLabel('Price from').fill('100');
  await page.getByRole('button', { name: 'Show 2 cards' }).click();
  await expect(page).toHaveURL(`/cards?minPriceCents=10000&seller=${seller.handle}`);
  await expect(page.getByText('2 cards', { exact: true })).toBeVisible();
});

test('a filter also takes what stands in the search field', async ({ people, page }) => {
  const seller = await people.addSeller();
  const [first, second] = [await people.addItem(seller), await people.addItem(seller)];
  const list = `/cards?seller=${seller.handle}`;
  const field = page.getByRole('searchbox', { name: 'Search cards' });
  await page.goto(list);
  await expect(tile(page, second.player)).toBeVisible();
  await field.fill(first.player);
  await page.getByRole('button', { name: 'Graded only' }).click();
  await expect(tile(page, second.player)).toBeHidden();
  await expect(tile(page, first.player)).toBeVisible();
  const words = encodeURIComponent(first.player).replaceAll('%20', '+');
  await expect(page).toHaveURL(`/cards?q=${words}&graded=true&seller=${seller.handle}`);

  // It was a search too, so the back button undoes it. What was typed then is no search of this page.
  await page.goBack();
  await expect(page).toHaveURL(list);
  await expect(field).toHaveValue('');
  await page.getByLabel('Sort').selectOption('Newest');
  await expect(page).toHaveURL(`${list}&sort=newest`);
  await expect(tile(page, second.player)).toBeVisible();

  await field.fill(second.player);
  await page.getByRole('button', { name: 'Filters' }).click();
  await page.getByText('With a price').click();
  await page.getByRole('button', { name: 'Show 1 card' }).click();
  await expect(tile(page, second.player)).toBeVisible();
  await expect(tile(page, first.player)).toBeHidden();

  // The API knows new words only after a while, so what it says about a slip comes from us here.
  await page.route('**/v1/listings?*', async (route) => {
    const answer = await route.fetch();
    const found = (await answer.json()) as Answer<'GET /v1/listings'>;
    const corrections = [{ typed: 'ramsay', used: ['ramsey', 'ramsley'] }];
    await route.fulfill({ response: answer, json: { ...found, corrections } });
  });
  await page.reload();
  await expect(page.getByText('Nothing for ramsay. Showing ramsey or ramsley.')).toBeVisible();
});

test('prices and titles are as large as in the design of the founder', async ({ people, page }) => {
  const seller = await people.addSeller({ table: '214' });
  for (const priceCents of [42_000, 1_250_050, 128_999_950]) {
    await people.addItem(seller, { priceCents });
  }
  // It waits: the app takes over the page of the web server, and what was measured before that is gone.
  const hasSize = (what: Locator, px: number, name: string) =>
    expect(what, name).toHaveCSS('font-size', `${px}px`);
  await page.goto(`/cards?seller=${seller.handle}&sort=price_low`);
  const amounts = ['$420', '$12,500.50', '$1,289,999.50'];
  await expect(page.getByText('$1,289,999.50')).toBeVisible();
  // On a phone a long amount is smaller, because it stays in one line next to another card.
  for (const [width, sizes] of [
    [390, [22, 17, 16]],
    [1_200, [22, 22, 16]],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    for (const [index, amount] of amounts.entries()) {
      await hasSize(page.getByText(amount), sizes[index] ?? 0, `${amount} at ${width} px`);
    }
  }
  await page.getByRole('link').filter({ hasText: '$420' }).click();
  await expect(page.getByText('Certificate number')).toBeVisible();
  for (const [width, price] of [
    [320, 40],
    [390, 44],
    [1_200, 60],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await hasSize(page.getByText('$420'), price, `at ${width} px`);
  }
  await page.goto('/whats-new');
  const title = page.locator('h1.title');
  await expect(title).toHaveText("What's new");
  for (const [width, size] of [
    [390, 20],
    [1_200, 40],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await hasSize(title, size, `at ${width} px`);
  }
});

test('an amount in a tile stays in one piece, clear of the heart', async ({ people, page }) => {
  const seller = await people.addSeller({ table: '214' });
  const prices = [42_000, 999_950, 1_250_050, 12_500_050, 128_999_950, 1_000_000_000];
  for (const priceCents of prices) await people.addItem(seller, { priceCents });
  await page.goto(`/cards?seller=${seller.handle}&sort=price_low`);
  await expect(page.getByText('$10,000,000')).toBeVisible();
  await page.evaluate(() => document.fonts.ready); // another one has another width
  for (const [width, text] of [
    [348, 100], // from here on there are two next to each other
    [360, 100],
    [375, 100],
    [390, 100],
    [412, 115],
    [390, 200],
    [700, 100],
    [1_200, 100],
    [1_200, 200],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    const tiles = await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
      return [...document.querySelectorAll('.tile')].map((one) => {
        const amount = one.querySelector('.price')?.firstChild;
        const heart = one.querySelector('.heart span')?.getBoundingClientRect();
        if (!amount || !heart) throw new Error('No tile');
        const range = document.createRange();
        range.selectNodeContents(amount);
        const [line, ...others] = [...range.getClientRects()];
        const { right = 0, bottom = 0 } = line ?? {};
        const grade = one.querySelector('.badges')?.getBoundingClientRect();
        if (!grade) throw new Error('No grade');
        // Beside the amount, and at the most in the room between two tiles.
        const end = one.getBoundingClientRect().right + 8;
        return {
          hasGrade: grade.left >= right && grade.right <= end,
          // With letters of the usual size "PSA 10" is never on two lines.
          isGradeWhole: percent !== 100 || grade.height < 30,
          amount: amount.textContent,
          isWhole: others.length === 0 && right <= one.getBoundingClientRect().right - 8,
          isClear: right <= heart.left || bottom <= heart.top,
        };
      });
    }, text);
    expect(tiles, `${width} px, ${text}%`).toEqual(
      ['$420', '$9,999.50', '$12,500.50', '$125,000.50', '$1,289,999.50', '$10,000,000'].map(
        (amount) => ({ amount, hasGrade: true, isGradeWhole: true, isWhole: true, isClear: true }),
      ),
    );
  }
  // The large one on the page of a card.
  for (const amount of ['$12,500.50', '$1,289,999.50']) {
    await page.goto(`/cards?seller=${seller.handle}&sort=price_low`);
    await page.getByRole('link').filter({ hasText: amount }).click();
    await expect(page.getByText('Certificate number')).toBeVisible(); // until then the list stays
    const price = page.getByText(amount);
    await expect(price).toBeVisible();
    for (const [width, text] of [
      [320, 100],
      [390, 200],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate((percent) => {
        document.documentElement.style.fontSize = `${percent}%`;
      }, text);
      const rows = await price.evaluate((one) => {
        const range = document.createRange();
        range.selectNodeContents(one);
        return range.getClientRects().length;
      });
      expect(rows, `${amount} at ${width} px, ${text}%`).toBe(1);
      expect((await measure(page)).tooWide).toBe(0);
    }
  }
});

test('a list, a card and the way back need one request each', async ({ people }) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const other = await people.addItem(seller);
  const buyer = await people.addPerson();
  const { id: offerId } = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: other.id },
    body: { channel: 'booth', amountCents: 38_000 },
  });
  const page = await buyer.open('/sell');
  await expect(page.getByRole('link', { name: 'News' })).toBeVisible();
  await page.clock.install();
  const waitAWhile = canWait(page);
  // The first card also asks for the own offers, once for all cards.
  await page.goto(`/sellers/${seller.handle}`);
  await tile(page, other.player).getByRole('link').click();
  await expect(page.getByRole('link', { name: /^Your offer: \$380/ })).toBeVisible();
  await page.goBack();
  await expect(tile(page, player)).toBeVisible();

  // Whoever looks at a list for a while and then opens a card.
  await waitAWhile();
  const asked = requestsOf(page);
  await tile(page, player).getByRole('link').click();
  await expect(page.getByText('Certificate number')).toBeVisible();
  expect(asked).toEqual([`GET /v1/listings/${id}`]);
  await page.goBack();
  await expect(tile(page, player)).toBeVisible();
  expect(asked).toHaveLength(1);

  // What others have paid is only loaded for somebody who wants to see it.
  await page.goForward();
  await page.getByText('Sold prices').click();
  await expect(page.getByText('We have no sold prices for this one yet.')).toBeVisible();
  const { card } = await find(buyer, id);
  expect(asked.filter((one) => !one.startsWith('GET /v1/listings/'))).toEqual([
    `GET /v1/cards/${card?.id}/comps?grader=PSA&grade=10`,
  ]);

  // The same for a search of before.
  await page.goto(`/cards?q=${player}`);
  await expect(tile(page, player)).toBeVisible();
  await waitAWhile();
  asked.length = 0;
  await search(page, other.player);
  await expect(tile(page, other.player)).toBeVisible();
  // The shows and what else a page shows a bit of are known already.
  await page.waitForTimeout(500);
  expect(asked).toEqual([expect.stringMatching(/^GET \/v1\/listings\?q=/)]);
  asked.length = 0;
  await page.goBack();
  await expect(tile(page, player)).toBeVisible();
  expect(asked).toEqual([]);

  // With news somebody has read it once they have opened the card.
  await seller.ask('POST /v1/offers/{offerId}/decline', { path: { offerId } });
  await page.goto(`/items/${other.id}`);
  await expect(page.getByRole('button', { name: 'Make offer' })).toBeVisible();
  await expect.poll(async () => (await buyer.ask('GET /v1/notifications/count')).unread).toBe(0);
  expect(asked.filter((one) => one === 'POST /v1/notifications/read')).toHaveLength(1);
});

test(
  'opens a table at the show and sees its cards',
  { tag: '@iphone' },
  async ({ people, page, request, world, openPhone }) => {
    // Two browsers can run this test at the same time.
    const show = `Dallas Card Show ${letters(7)}`;
    const showId = await addShow(people, show);
    const [first, second] = [
      await people.addSeller({ showId, table: '214-216', displayName: 'Northside Cards' }),
      await people.addSeller({ showId, table: 'Lobby', displayName: 'Lone Star Breaks' }),
    ];
    const card = await people.addItem(first, { player: 'Marcus Vale', hasPhoto: true });
    await people.addItem(second, {
      player: 'Dre Holloway',
      parallel: 'Gold',
      serial: '12/50',
      slab: { grader: 'BGS', certNumber: '0012345678', grade: '9.5' },
      priceCents: 115_000,
      hasPhoto: true,
    });
    await people.addItem(second, { player: 'Sam Okafor', slab: undefined, priceCents: null });
    await people.addItem(second, { player: 'Jalen Cross', visibility: 'teaser', hasPhoto: true });
    // The web server keeps its list for 5 seconds, and another test can have asked for it just before this show was there.
    await expect.poll(async () => (await request.get('/shows')).text()).toContain(show);
    await page.goto('/shows');
    await expect(page.locator('main .show')).toBeVisible();
    await page.goto(`/shows/${showId}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(show);
    await page.getByRole('button', { name: 'Back' }).click();

    // The tab remembers where somebody is.
    await expect(page).toHaveURL('/shows');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(show);
    await expect(page.getByText('Convention Center')).toBeVisible();
    await takePicture(page, 'booths');
    await check(page);

    const words = page.getByRole('textbox', { name: 'Booth number' });
    await words.fill('215');
    await expect(page.getByRole('link', { name: /Lone Star/ })).toBeHidden();
    await page.getByRole('link', { name: /^Booths 214-216/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths 214-216');
    // Whoever compares a few of them does not type it again. A new look at the show begins with all.
    await page.goBack();
    await expect(words).toHaveValue('215');
    await expect(page.getByRole('link', { name: /Lone Star/ })).toBeHidden();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('link', { name: 'Cards', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards'); // or they never left
    await page.getByRole('navigation').getByRole('link', { name: 'Show' }).click();
    await expect(words).toHaveValue('');
    await page.getByRole('link', { name: /Booths 214-216/ }).click();
    await expect(page.getByText(`@${first.handle}`)).toBeVisible();
    await expect(page.getByText('1 card at this booth')).toBeVisible();
    await tile(page, card.player).getByRole('link').click();
    await expect(page.getByRole('link', { name: /Booths 214-216/ })).toBeVisible();
    await page.goBack();
    await page.getByRole('link', { name: 'Search them' }).click();
    await page.getByRole('button', { name: 'One booth' }).click(); // and all others are there again
    await expect(page).toHaveURL('/cards');

    // The cards of the show, without asking which one.
    await page.goto('/cards');
    await page.getByRole('button', { name: 'At the show' }).click();
    await expect(page).toHaveURL(`/cards?showId=${showId}`);
    await expect(page.getByText('4 cards in Dallas')).toBeVisible();
    await takePicture(page, 'cards');
    await page.getByRole('button', { name: 'At the show' }).click();
    await expect(page).toHaveURL('/cards');

    // Somebody else has not said yet at which of two shows they are. A code on a table or of a shop says it.
    const booth = (await find(first, card.id)).booths[0]?.id;
    await addShow(people, 'Another Show');
    for (const path of [`/booths/${booth}`, `/sellers/${second.handle}`]) {
      const visitor = await (await openPhone()).newPage();
      await visitor.goto(path);
      await expect(visitor.getByText(/^\d cards?$/)).toBeVisible();
      await expect(visitor.getByRole('button', { name: /^Follow / }).first()).toBeVisible();
      await visitor.goto('/cards');
      await visitor.getByRole('button', { name: 'At the show' }).click();
      await expect(visitor).toHaveURL(`/cards?showId=${showId}`);
    }
    const other = await (await openPhone()).newPage();
    await other.goto('/cards');
    await other.getByRole('button', { name: 'At the show' }).click();
    await expect(other.getByRole('dialog', { name: 'Which show are you at?' })).toBeVisible();
    await other.getByRole('button', { name: show }).click();
    await expect(other).toHaveURL(`/cards?showId=${showId}`);

    // Somebody who has left, or a show that is over: the code on the table still says something.
    await page.goto(`/booths/${booth}`);
    await expect(page.getByRole('link', { name: show })).toBeVisible();
    await world.query(`update app.shows set ends_at = now() - interval '1 minute' where id = $1`, [
      showId,
    ]);
    await page.reload();
    await expect(page.getByText('This booth is not here any more.')).toBeVisible();
    await check(page);
    await openChanged(page, `/shows/${showId}`, 'This show is over.');
  },
);

test('a show tells its hours on its own clock, and when it moves or is cancelled', async ({
  people,
  page,
  world,
}) => {
  const timeZone = 'Pacific/Honolulu';
  const startsAt = new Date(Date.now() - 40 * HOUR);
  const opens = new Date(Date.now() - 2 * HOUR);
  const endsAt = new Date(Date.now() + 5 * HOUR);
  const days = [
    {
      opensAt: startsAt.toISOString(),
      closesAt: new Date(startsAt.getTime() + HOUR).toISOString(),
    },
    { opensAt: opens.toISOString(), closesAt: endsAt.toISOString() },
  ];
  const place = { timeZone, city: 'Honolulu', region: 'HI' };
  const showId = await people.addShow({ name: 'Island Show', startsAt, endsAt, days, ...place });
  const seller = await people.addSeller({ showId, table: '7' });
  await world.query(
    `update app.booths set table_number = null, status = 'claimed', show_agrees = false where seller_id = $1`,
    [seller.sellerId],
  );
  const { id } = await people.addItem(seller);
  const at = (time: Date) =>
    new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })
      .format(time)
      .replace('\u202f', ' ');
  await page.goto(`/shows/${showId}`);
  await expect(page.getByText(`${at(opens)} to ${at(endsAt)}`).first()).toBeVisible();
  await expect(page.getByText('Times are those of Honolulu.')).toBeVisible();
  await check(page);

  // The number is not known yet, and only the seller says that they are there.
  await page.getByRole('link', { name: /Booth not known yet/ }).click();
  await expect(page.getByText('The number of the booth is not known yet.')).toBeVisible();
  await expect(page.getByText('The show has not confirmed it.')).toBeVisible();
  await page.goto(`/items/${id}`);
  await expect(page.getByRole('link', { name: /Booth not known yet/ })).toBeVisible();
  await expect(page.getByText('The show has not confirmed it.')).toBeVisible();

  // Ten in the evening there, which is the next day on this phone.
  const evening = new Date(Date.now() + 30 * DAY).setUTCHours(8, 0, 0, 0);
  const moved = [new Date(evening), new Date(evening + HOUR)];
  await world.query('update app.shows set starts_at = $2, ends_at = $3, days = $4 where id = $1', [
    showId,
    ...moved,
    JSON.stringify([{ opensAt: moved[0], closesAt: moved[1] }]),
  ]);
  await page.goto(`/items/${id}`);
  const day = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(moved[0]);
  await expect(page.getByText(`Offers start when the show opens: ${day}`)).toBeVisible();
  await expect(page.getByText(`Island Show, ${day}`, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make offer' })).toBeHidden();

  await world.query('update app.shows set cancelled_at = now() where id = $1', [showId]);
  await openChanged(page, `/shows/${showId}`, 'This show is cancelled.');
  await expect(page.getByRole('link', { name: 'See all cards' })).toBeHidden();
});

test('the page of a show opens while the list of all shows hangs', async ({ people, page }) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const asked = requestsOf(page);
  await page.clock.install();
  // No answer ever comes.
  let isStuck = false;
  await page.route(/\/v1\/shows$/, () => {});
  await page.route(/\/v1\/shows\/[\w-]+$/, (route) => (isStuck ? undefined : route.fallback()));
  // As a mail has it. Then the web server hands nothing over, and the app has to ask for all of it.
  await page.goto(`/shows/${seller.showId}?from=mail`);
  await expect(page.getByRole('link', { name: /Northside Cards/ })).toBeVisible();

  // The show hangs too. The button asks for it, and not for something that nobody waits for.
  isStuck = true;
  await page.reload();
  await expect(page.locator('.shapes')).toBeVisible();
  // The app begins to count a moment after the shapes are there.
  await expect(async () => {
    await page.clock.fastForward(9_000);
    await expect(page.getByText('This takes long. The Wi-Fi may be full.')).toBeVisible({
      timeout: 1_000,
    });
  }).toPass();
  asked.length = 0;
  isStuck = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('link', { name: /Northside Cards/ })).toBeVisible();
  expect(asked).toContain(`GET /v1/shows/${seller.showId}`);
});

test('shows photos, price, grade, number, past sales and place', async ({ people, page }) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const { id, player } = await people.addItem(seller, {
    player: 'Marcus Vale',
    slab: { grader: 'PSA', certNumber: '88440701', grade: '10' },
    serial: '12/99',
  });
  await people.addPhoto(id);
  await people.addPhoto(id, 'back');
  await page.goto(`/items/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(player);
  await expect(page.getByText('$420')).toBeVisible();
  for (const side of ['Front', 'Back']) {
    const photo = page.getByAltText(new RegExp(`^${side} of Marcus Vale`));
    await expect
      .poll(() => photo.evaluate((one: HTMLImageElement) => one.naturalWidth))
      .toBe(1_440);
  }
  await takePicture(page, 'item');
  await check(page);

  const back = page.getByRole('button', { name: 'Back', exact: true }).last();
  await back.click();
  // What one sees of the picture, and not the ground around the card.
  const shown = page.locator('.cut', { has: page.getByAltText(/^Back of Marcus Vale/) });
  await expect(shown).toBeInViewport({ ratio: 0.9 });
  await page.getByRole('button', { name: 'Back, show it large' }).click();
  await expect(page.getByRole('dialog', { name: /^Back of/ })).toBeVisible();
  await page.keyboard.press('Escape');

  const main = page.getByRole('main');
  for (const [label, value] of [
    ['Grade', 'PSA 10'],
    ['Certificate number', '88440701'],
    ['Serial number', '12/99'],
  ] as const) {
    await expect(main.getByText(label, { exact: true }).locator('..')).toContainText(value);
  }
  await expect(main.getByRole('link', { name: 'Look it up at PSA' })).toHaveAttribute(
    'href',
    'https://www.psacard.com/cert/88440701',
  );
  await expect(main.getByRole('link', { name: /^Booth 214/ })).toBeVisible();
  await expect(main.getByText(`@${seller.handle}`)).toBeVisible();

  // Only sales over the app count, and they need payments, so two of them come from us here.
  // At the turn of the year the phone can have another one than this computer.
  const year = await page.evaluate(() => new Date().getFullYear());
  const sales = [
    { source: 'own' as const, totalCents: 41_000, soldOn: `${year}-01-02` },
    { source: 'own' as const, totalCents: 38_950, soldOn: '2024-12-31' },
  ];
  await page.route('**/v1/cards/*/comps?*', async (route) => {
    const answer = await route.fetch();
    const comps = (await answer.json()) as Answer<'GET /v1/cards/{cardId}/comps'>;
    const slab = { grader: 'PSA' as const, grade: '10' };
    const json = { ...comps, sales: sales.map((sale) => ({ ...sale, slab })), count: 2 };
    await route.fulfill({ response: answer, json });
  });
  await page.route('**/v1/cards/*/sales-history?*', async (route) => {
    const answer = await route.fetch();
    const history = (await answer.json()) as Answer<'GET /v1/cards/{cardId}/sales-history'>;
    const numbers = { count: 2, highCents: 41_000, lowCents: 38_950, last: sales[0] ?? null };
    const json = { ...history, ...numbers, from: '2024-12-01', points: sales };
    await route.fulfill({ response: answer, json });
  });
  await main.getByText('Sold prices').click();
  await expect(main.getByRole('figure')).toHaveAccessibleName('PSA 10');
  const sold = main.getByRole('region', { name: 'Latest sales' });
  await expect(sold.getByRole('term')).toHaveText(['Jan 2', 'Dec 31, 2024']);
  await expect(sold.getByRole('definition')).toHaveText(['$410', '$389.50']);
  const elsewhere = main.getByRole('link', { name: 'Look up sold prices' }).first();
  await expect(elsewhere).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(elsewhere).toHaveAccessibleDescription('eBay');
  await check(page);

  // Every copy of the same card.
  await main.getByRole('link', { name: 'Others like this one' }).click();
  await expect(page.getByText('1 copy')).toBeVisible();
  await expect(page.getByRole('button', { name: 'PSA 10 (1)' })).toBeHidden(); // there is only one grade
  await check(page);
  await main.getByRole('listitem').getByRole('link').click();
  await main.getByRole('link', { name: 'See all cards' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Northside Cards');
  await expect(page.getByText('No ratings yet')).toBeVisible();
  await check(page);
});

test('the copies of a card are there by grade', async ({ people, page }) => {
  const seller = await people.addSeller();
  const card = {
    sport: 'golf' as const,
    brand: 'Upper Deck',
    year: '2001',
    setName: 'Golf',
    cardNumber: letters(8),
    player: `Tiger ${letters()}`,
  };
  const add = async (body: object) => {
    const { id } = await seller.ask('POST /v1/items', {
      body: { sellerId: seller.sellerId, card, ships: false, ...body },
    });
    return id;
  };
  const slab = (grade: string) => ({
    slab: {
      grader: 'PSA',
      grade,
      certNumber: String(80_000_000 + Math.trunc(Math.random() * 1e7)),
    },
  });
  const itemIds = [
    await add({ ...slab('10'), priceCents: 90_000 }),
    await add({ ...slab('9'), priceCents: 30_000 }),
    await add({ ...slab('9'), priceCents: 25_000 }),
    await add({ priceCents: null }),
  ];
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds, visibility: 'live' },
  });
  const cardId = (await find(seller, itemIds[0] ?? '')).card?.id;
  await page.goto(`/cards/${cardId}`);
  await expect(page.getByText('4 copies')).toBeVisible();
  await page.getByRole('button', { name: 'PSA 9 (2)' }).click();
  await expect(page).toHaveURL(`/cards/${cardId}?grader=PSA&grade=9`);
  await expect(page.getByText('2 copies from $250')).toBeVisible();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Raw (1)' }).click();
  await expect(page).toHaveURL(`/cards/${cardId}?raw=true`);
  await expect(page.getByRole('main').getByRole('listitem')).toHaveText(/Ask me/);
  await check(page);

  // A box has no grade, and nobody can ask for one.
  await page.goto(`/items/${await addBox(seller)}`);
  await expect(page.getByText('Sealed', { exact: true })).toBeVisible();
  await expect(page.getByText('Sold prices')).toBeHidden();
  await check(page);
  await page.getByRole('link', { name: 'Others like this one' }).click();
  await expect(page).toHaveURL(/\/boxes\//);
  await expect(page.getByText('1 copy')).toBeVisible();
  await expect(page.getByText('2001 · Hobby box').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tell me when one is for sale' })).toBeHidden();
  await check(page);
});

test('A teaser tells no price anywhere', async ({ people, page, context, world }) => {
  const seller = await people.addSeller();
  const word = letters();
  const player = `Jalen ${word}`;
  const [low, high] = [
    await people.addItem(seller, { player: `Low ${word}`, priceCents: 500 }),
    await people.addItem(seller, { player: `High ${word}`, priceCents: 900_000 }),
  ];
  const teaser = await people.addItem(seller, {
    player,
    priceCents: 733_131,
    visibility: 'teaser',
    hasPhoto: true,
  });
  const watcher = await people.addPerson();
  await watcher.ask('POST /v1/follows', { body: { itemId: teaser.id } });
  const { card, booths } = await find(watcher, teaser.id);
  await watcher.ask('POST /v1/wants', { body: { cardId: card?.id, maxPriceCents: null } });

  const hint = /7,331|7331\.|733131/; // not shorter, or a random id has it too
  const answers: Promise<string>[] = [];
  const phone = await watcher.open('/cards');
  const read = async (request: Request) => (await request.response())?.text() ?? '';
  for (const one of [page, phone]) {
    // Only what has arrived: the rest of an answer that the next page has cut off would be waited for without an end.
    one.on('requestfinished', (request) => {
      if (request.url().startsWith(world.apiUrl)) answers.push(read(request).catch(() => ''));
    });
  }
  /** All that somebody can read on the page or hear from it, and what a link to it says. */
  const say = async (one: Page) =>
    [await one.title(), one.url(), await one.content()].join('\n').replaceAll(/src="[^"]*"/g, '');

  // Neither order gives it a place between the others.
  for (const sort of ['price_low', 'price_high']) {
    await page.goto(`/cards?q=${word}&sort=${sort}`);
    const names = page.getByRole('main').getByRole('heading', { level: 2 });
    const others = sort === 'price_low' ? [low.player, high.player] : [high.player, low.player];
    await expect(names).toHaveText([...others, player]);
    await expect(tile(page, player)).toContainText('Coming soon');
    expect(await say(page)).not.toMatch(hint);
  }
  // Nor does a filter say whether it has a price, or which.
  for (const filter of ['priced=true', 'minPriceCents=700000&maxPriceCents=800000']) {
    await page.goto(`/cards?q=${word}&${filter}`);
    await expect(page.getByText(/^(2 cards|No card fits)/)).toBeVisible();
    await expect(page.getByText(player)).toBeHidden();
  }

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'share', {
      value: async (data: unknown) => {
        document.documentElement.dataset['shared'] = JSON.stringify(data);
      },
    });
  });
  // What somebody else has put behind the address does not go on.
  await page.goto(`/items/${teaser.id}?utm_source=mail`);
  await expect(page.getByText('Coming soon')).toBeVisible();
  await expect(page.getByText('Not for sale yet. Follow it, and we tell you.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make offer' })).toBeHidden();
  expect(await page.getByRole('main').innerText()).not.toContain('$');
  await check(page);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Share' }).click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-shared',
    JSON.stringify({
      title: `${player}, 2024-25 Panini Prizm #${card?.cardNumber}, Silver, PSA 10`,
      url: `${world.appUrl}/items/${teaser.id}`,
    }),
  );
  expect(await say(page)).not.toMatch(hint);

  for (const [one, path] of [
    [page, `/cards/${card?.id}`],
    [page, `/sellers/${seller.handle}`],
    [page, `/booths/${booths[0]?.id}`],
    [phone, '/watching'],
    [phone, '/watching?tab=wants'],
    [phone, `/watching?tab=wants&showId=${booths[0]?.show.id}`],
  ] as const) {
    await one.goto(path);
    await expect(one.getByText('Coming soon')).toBeVisible();
    expect(await say(one)).not.toMatch(hint);
    // Nor does it say that somebody could buy it now.
    expect(await one.getByRole('main').innerText()).not.toMatch(
      /\d (is |are )?for sale|for sale now/i,
    );
  }
  const all = (await Promise.all(answers)).join('\n');
  expect(all).toContain(player);
  expect(all).not.toMatch(hint);
});

test('an address with nonsense opens, and says what is wrong', async ({ people, page }) => {
  for (const wrong of ['sport=quidditch', 'minPriceCents=abc', 'showId=1', 'grade=10', 'sort=x']) {
    await page.goto(`/cards?${wrong}&utm_source=mail`);
    await expect(page.getByText('We cannot search for that.')).toBeVisible();
  }
  await check(page);
  await page.getByRole('link', { name: 'Start again' }).click();
  await expect(page).toHaveURL('/cards');

  for (const [path, words] of [
    ['/items/nothing', 'This card is not for sale any more.'],
    ['/cards/nothing', 'Nobody shows this at the moment.'],
    ['/boxes/nothing', 'Nobody shows this at the moment.'],
    ['/booths/nothing', 'This booth is not here any more.'],
    ['/shows/nothing', 'We do not find this show.'],
    ['/sellers/xx', 'There is no such shop.'],
    ['/sellers/nobody_has_this', 'There is no such shop.'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByText(words)).toBeVisible();
  }

  // What somebody has typed into a name is only text.
  const seller = await people.addSeller();
  const player = `<img src=x onerror=alert(1)> "${letters(6)}" & Featherstonehaugh-Cholmondeley`;
  const { id } = await people.addItem(seller, {
    player,
    parallel: 'Black Finite Shimmer '.repeat(3),
  });
  await page.goto(`/items/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(player);
  await check(page);
  await page.goto(`/cards?q=${encodeURIComponent(`“${player}” 😀 %`)}`);
  await expect(page.getByRole('main')).not.toBeEmpty();
  await page.goto(`/sellers/${seller.handle.toUpperCase()}`);
  await expect(tile(page, player)).toBeVisible();
  await check(page);
});

test('an old link to a card that was joined goes on with the other one', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const admin = await people.addAdmin();
  const [old, other] = [await people.addItem(seller), await people.addItem(seller)];
  const [oldId, newId] = [
    (await find(seller, old.id)).card?.id ?? '',
    (await find(seller, other.id)).card?.id ?? '',
  ];
  await admin.ask('POST /v1/admin/cards/{cardId}/join', {
    path: { cardId: oldId },
    body: { intoCardId: newId, oldNameExists: false },
  });
  await page.goto('/shows');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const asked = requestsOf(page);
  await page.goto(`/cards/${oldId}?grader=PSA&grade=10`);
  await expect(page).toHaveURL(`/cards/${newId}?grader=PSA&grade=10`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(other.player);
  await expect(page.getByText('2 copies from $420')).toBeVisible();
  expect(asked.filter((one) => one.includes('/market'))).toHaveLength(1);
});

test('a card that was sold a moment ago leads to others like it', async ({ people, page }) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  await page.goto(`/cards?q=${player}`);
  await expect(tile(page, player)).toBeVisible();
  await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId: id },
    body: { clientId: crypto.randomUUID(), priceCents: 40_000, showId: seller.showId },
  });
  await tile(page, player).getByRole('link').click();
  await expect(page.getByText('This card is not for sale any more.')).toBeVisible();
  await check(page);
  await page.getByRole('link', { name: 'Look for others' }).click();
  await expect(page).toHaveURL(/\/cards\/[\w-]+$/);

  // The same for one that somebody watches or looks for.
  const buyer = await people.addPerson();
  const phone = await buyer.open('/cards');
  for (const path of [
    '/watching',
    '/watching?tab=wants',
    `/watching?tab=wants&showId=${seller.showId}`,
  ]) {
    const item = await people.addItem(seller);
    const cardId = (await find(seller, item.id)).card?.id ?? '';
    await buyer.ask('POST /v1/follows', { body: { itemId: item.id } });
    await buyer.ask('POST /v1/wants', { body: { cardId } });
    await phone.goto(path);
    const link = phone.getByRole('main').getByRole('link').filter({ hasText: item.player });
    await expect(link).toBeVisible();
    await seller.ask('POST /v1/items/{itemId}/mark-sold', {
      path: { itemId: item.id },
      body: { clientId: crypto.randomUUID(), priceCents: 40_000, showId: seller.showId },
    });
    await link.click();
    await expect(phone.getByRole('link', { name: 'Look for others' })).toHaveAttribute(
      'href',
      `/cards/${cardId}`,
    );
  }
});

test('without payments nobody reads about shipping, bids or online sales', async ({
  people,
  page,
  world,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { hasPhoto: true });
  // It was sold online too, before payments were switched off.
  await world.query('update app.users set verification_level = 2 where id = $1', [seller.id]);
  await world.query('update app.items set ships = true where id = $1', [id]);
  const listing = await find(seller, id);
  expect(listing.ships).toBe(true);
  const box = await find(seller, await addBox(seller));
  const buyer = await people.addPerson();
  await buyer.ask('POST /v1/follows', { body: { itemId: id } });
  const phone = await buyer.open('/cards');
  const words = /\bship|\bbid|online|payout|\bpay\b|payment|\baddress/i;
  const [booth] = listing.booths;
  const open = async (one: Page, path: string) => {
    await one.goto(path);
    await expect(one.getByRole('main')).not.toBeEmpty(); // before that there are no shapes either
    await expect(one.locator('.shapes')).toHaveCount(0);
    const all = await one
      .locator('[aria-label]')
      .evaluateAll((found) =>
        found.map((element) => element.getAttribute('aria-label')).join('\n'),
      );
    expect(`${await one.title()}\n${await one.locator('body').innerText()}\n${all}`).not.toMatch(
      words,
    );
  };
  for (const path of [
    `/cards?seller=${seller.handle}&ships=true`,
    '/cards?q=nothing+like+this',
    `/items/${id}`,
    `/cards/${listing.card?.id}`,
    `/boxes/${box.sealedProduct?.id}`,
    '/shows',
    `/shows/${seller.showId}`,
    `/booths/${booth?.id}`,
    `/sellers/${seller.handle}`,
    '/sold',
  ]) {
    await Promise.all([page, phone].map((one) => open(one, path)));
  }
  for (const tab of ['cards', 'wants', 'sellers', 'shows']) {
    await open(phone, `/watching?tab=${tab}`);
  }
  await page.goto('/cards');
  await page.getByRole('button', { name: 'Filters' }).click();
  await expect(page.getByRole('dialog')).not.toHaveText(words);
});
