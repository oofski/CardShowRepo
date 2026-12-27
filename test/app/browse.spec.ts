import type { Page } from '@playwright/test';

import { check, expect, type People, type Person, takePicture, test } from './person.ts';

// What everybody sees: the cards, one card, the shows with their tables, and the shops.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const letters = () => crypto.randomUUID().replaceAll(/[\d-]/g, '');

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

const search = async (page: Page, words: string) => {
  await page.getByRole('searchbox', { name: 'Search cards' }).fill(words);
  await page.keyboard.press('Enter');
};
const tile = (page: Page, player: string) =>
  page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: player }) });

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
    // $10 to $300. The first five have no slab.
    await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        people.addItem(seller, {
          player: `Marcus ${word}`,
          priceCents: (index + 1) * 1_000,
          hasPhoto: index % 5 !== 0,
          ...(index < 5 && { slab: undefined }),
        }),
      ),
    );
    await page.goto('/cards');
    const asked = requestsOf(page);
    const searches = () => asked.filter((one) => one.startsWith('GET /v1/listings?'));
    await search(page, word);
    await expect(page).toHaveURL(`/cards?q=${word}`);
    await expect(page.getByText('30 cards')).toBeVisible();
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
    await expect(page.getByText('30 cards')).toBeVisible();
    await expect(cards).toHaveCount(30);
    // Some phones round it.
    expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThanOrEqual(1);
    await expect(cards.nth(27)).toBeInViewport();
    expect(asked).toEqual([]);

    // A filter stands in the address and is no step back.
    await page.getByRole('button', { name: 'Graded' }).click();
    await expect(page).toHaveURL(`/cards?q=${word}&graded=true`);
    await expect(page.getByText('25 cards')).toBeVisible();
    expect(await page.evaluate(() => scrollY)).toBe(0);

    // The number on the button is known before somebody takes it, and nobody asks for it twice.
    await page.getByRole('button', { name: 'Filters' }).click();
    asked.length = 0;
    await page.getByLabel('Price to').fill('100');
    await expect(page.getByRole('button', { name: 'Show 5 cards' })).toBeVisible();
    await check(page);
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
  // The first card also asks for the own offers, once for all cards.
  await page.goto(`/sellers/${seller.handle}`);
  await tile(page, other.player).getByRole('link').click();
  await expect(page.getByRole('link', { name: /^Your offer: \$380/ })).toBeVisible();
  await page.goBack();
  await expect(tile(page, player)).toBeVisible();

  // Whoever looks at a list for a while and then opens a card.
  const asked = requestsOf(page);
  await page.clock.fastForward(20_000);
  await tile(page, player).getByRole('link').click();
  await expect(page.getByText('Number of the slab')).toBeVisible();
  expect(asked).toEqual([`GET /v1/listings/${id}`]);
  await page.goBack();
  await expect(tile(page, player)).toBeVisible();
  expect(asked).toHaveLength(1);

  // What others have paid is only loaded for somebody who wants to see it.
  await page.goForward();
  await page.getByText('Sold prices').click();
  await expect(page.getByText('Nobody has sold one here yet.')).toBeVisible();
  const { card } = await find(buyer, id);
  expect(asked.filter((one) => !one.startsWith('GET /v1/listings/'))).toEqual([
    `GET /v1/cards/${card?.id}/comps?grader=PSA&grade=10`,
  ]);

  // The same for a search of before.
  await page.goto(`/cards?q=${player}`);
  await expect(tile(page, player)).toBeVisible();
  await page.clock.fastForward(20_000);
  await search(page, other.player);
  await expect(tile(page, other.player)).toBeVisible();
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
  async ({ people, page, world, openPhone }) => {
    const showId = await addShow(people, 'Dallas Card Show');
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
    await page.goto('/shows');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths');
    await page.goto(`/shows/${showId}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dallas Card Show');
    await page.getByRole('button', { name: 'Back' }).click();

    // The tab remembers where somebody is.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths');
    await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText('Dallas Card Show');
    await expect(page.getByText('Convention Center')).toBeVisible();
    await takePicture(page, 'booths');
    await check(page);

    await page.getByRole('searchbox', { name: 'Find a table or seller' }).fill('215');
    await expect(page.getByRole('link', { name: /Lone Star/ })).toBeHidden();
    await page.getByRole('link', { name: /Tables 214-216/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tables 214-216');
    await expect(page.getByText(`@${first.handle}`)).toBeVisible();
    await expect(page.getByText('1 card at this table')).toBeVisible();
    await tile(page, card.player).getByRole('link').click();
    await expect(page.getByRole('link', { name: /Tables 214-216/ })).toBeVisible();
    await page.goBack();
    await page.getByRole('link', { name: 'Search them' }).click();
    await page.getByRole('button', { name: 'One table' }).click(); // and all others are there again
    await expect(page).toHaveURL('/cards');

    // The cards of the show, without asking which one.
    await page.goto('/cards');
    await page.getByRole('button', { name: 'At the show' }).click();
    await expect(page).toHaveURL(`/cards?showId=${showId}`);
    await expect(page.getByText('4 cards in Dallas')).toBeVisible();
    await takePicture(page, 'cards');
    await page.getByRole('button', { name: 'At the show' }).click();
    await expect(page).toHaveURL('/cards');

    // Somebody else has not said yet at which of two shows they are.
    await addShow(people, 'Another Show');
    const other = await (await openPhone()).newPage();
    await other.goto('/cards');
    await other.getByRole('button', { name: 'At the show' }).click();
    await expect(other.getByRole('dialog', { name: 'Which show are you at?' })).toBeVisible();
    await other.getByRole('button', { name: 'Dallas Card Show' }).click();
    await expect(other).toHaveURL(`/cards?showId=${showId}`);

    // Somebody who has left, or a show that is over: the code on the table still says something.
    const [booth] = await world.query('select id from app.booths where seller_id = $1', [
      first.sellerId,
    ]);
    await page.goto(`/booths/${String(booth?.['id'])}`);
    await expect(page.getByRole('link', { name: 'Dallas Card Show' })).toBeVisible();
    await world.query(`update app.shows set ends_at = now() - interval '1 minute' where id = $1`, [
      showId,
    ]);
    await page.reload();
    await expect(page.getByText('This table is not here any more.')).toBeVisible();
    await check(page);
    await page.goto(`/shows/${showId}`);
    await expect(page.getByText('This show is over.')).toBeVisible();
  },
);

test('a show tells its hours on its own clock, and when it moves or is cancelled', async ({
  people,
  page,
  world,
}) => {
  const timeZone = 'America/New_York';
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
  const place = { timeZone, city: 'New York', region: 'NY' };
  const showId = await people.addShow({ name: 'East Side Show', startsAt, endsAt, days, ...place });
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
  await expect(page.getByText('Times are those of New York.')).toBeVisible();
  await check(page);

  // The number is not known yet, and only the seller says that they are there.
  await page.getByRole('link', { name: /Table not known yet/ }).click();
  await expect(page.getByText('The number of the table is not known yet.')).toBeVisible();
  await expect(page.getByText('The show has not confirmed it.')).toBeVisible();
  await page.goto(`/items/${id}`);
  await expect(page.getByRole('link', { name: /Table not known yet/ })).toBeVisible();
  await expect(page.getByText('The show has not confirmed it.')).toBeVisible();

  const moved = [new Date(Date.now() + 30 * DAY), new Date(Date.now() + 30 * DAY + HOUR)];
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
  await expect(page.getByRole('button', { name: 'Make offer' })).toBeHidden();

  await world.query('update app.shows set cancelled_at = now() where id = $1', [showId]);
  await page.goto(`/shows/${showId}`);
  await expect(page.getByText('This show is cancelled.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open its cards' })).toBeHidden();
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
      .toBe(1_000);
  }
  await takePicture(page, 'item');
  await check(page);

  const back = page.getByRole('button', { name: 'Back', exact: true }).last();
  await back.click();
  await expect(page.getByAltText(/^Back of Marcus Vale/)).toBeInViewport({ ratio: 0.9 });
  await page.getByRole('button', { name: 'Back, show it large' }).click();
  await expect(page.getByRole('dialog', { name: /^Back of/ })).toBeVisible();
  await page.keyboard.press('Escape');

  const main = page.getByRole('main');
  for (const [label, value] of [
    ['Grade', 'PSA 10'],
    ['Number of the slab', '88440701'],
    ['Serial number', '12/99'],
  ] as const) {
    await expect(main.getByText(label, { exact: true }).locator('..')).toContainText(value);
  }
  await expect(main.getByRole('link', { name: 'Look it up at PSA' })).toHaveAttribute(
    'href',
    'https://www.psacard.com/cert/88440701',
  );
  await expect(main.getByRole('link', { name: /^Table 214/ })).toBeVisible();
  await expect(main.getByText(`@${seller.handle}`)).toBeVisible();

  await main.getByText('Sold prices').click();
  await expect(main.getByText('Nobody has sold one here yet.')).toBeVisible();
  const elsewhere = main.getByRole('link', { name: 'Look up sold prices' }).first();
  await expect(elsewhere).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(elsewhere).toHaveAccessibleDescription('eBay');
  await check(page);

  // Every copy of the same card.
  await main.getByRole('link', { name: 'Others like this one' }).click();
  await expect(page.getByText('1 for sale')).toBeVisible();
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
    cardNumber: letters().slice(0, 8),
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
  await expect(page.getByText('4 for sale')).toBeVisible();
  await page.getByRole('button', { name: 'PSA 9 (2)' }).click();
  await expect(page).toHaveURL(`/cards/${cardId}?grader=PSA&grade=9`);
  await expect(page.getByText('2 for sale from $250')).toBeVisible();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Raw (1)' }).click();
  await expect(page).toHaveURL(`/cards/${cardId}?raw=true`);
  await expect(page.getByRole('main').getByRole('listitem')).toHaveText(/Ask me/);
  await check(page);

  // A box has no grade, and nobody can ask for one.
  const { id: boxItem } = await seller.ask('POST /v1/items', {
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
    body: { sellerId: seller.sellerId, itemIds: [boxItem], visibility: 'live' },
  });
  await page.goto(`/items/${boxItem}`);
  await expect(page.getByText('Sealed', { exact: true })).toBeVisible();
  await expect(page.getByText('Sold prices')).toBeHidden();
  await check(page);
  await page.getByRole('link', { name: 'Others like this one' }).click();
  await expect(page).toHaveURL(/\/boxes\//);
  await expect(page.getByText('1 for sale')).toBeVisible();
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

  const hint = /7[,.]?331|7331/;
  const answers: Promise<string>[] = [];
  const phone = await watcher.open('/cards');
  for (const one of [page, phone]) {
    one.on('response', (response) => {
      if (response.url().startsWith(world.apiUrl)) answers.push(response.text().catch(() => ''));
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
  await page.goto(`/items/${teaser.id}`);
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
  }
  expect((await Promise.all(answers)).join('\n')).not.toMatch(hint);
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
    ['/booths/nothing', 'This table is not here any more.'],
    ['/shows/nothing', 'We do not find this show.'],
    ['/sellers/xx', 'There is no such shop.'],
    ['/sellers/nobody_has_this', 'There is no such shop.'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByText(words)).toBeVisible();
  }

  // What somebody has typed into a name is only text.
  const seller = await people.addSeller();
  const player = `<img src=x onerror=alert(1)> "${letters().slice(0, 6)}" & Featherstonehaugh-Cholmondeley`;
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
  await expect(page.getByText('2 for sale from $420')).toBeVisible();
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
  const buyer = await people.addPerson();
  await buyer.ask('POST /v1/follows', { body: { itemId: id } });
  const phone = await buyer.open('/cards');
  const words = /\bship|\bbid|online|payout|\bpay\b|payment|\baddress/i;
  const [booth] = listing.booths;
  const open = async (one: Page, path: string) => {
    await one.goto(path);
    await expect(one.locator('.shapes')).toHaveCount(0);
    await expect(one.getByRole('main')).not.toBeEmpty();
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
    '/shows',
    `/shows/${seller.showId}`,
    `/booths/${booth?.id}`,
    `/sellers/${seller.handle}`,
    '/sold',
  ]) {
    await open(page, path);
    await open(phone, path);
  }
  for (const tab of ['cards', 'wants', 'sellers', 'shows']) {
    await open(phone, `/watching?tab=${tab}`);
  }
  await page.goto('/cards');
  await page.getByRole('button', { name: 'Filters' }).click();
  await expect(page.getByRole('dialog')).not.toHaveText(words);
});
