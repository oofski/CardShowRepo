import type { Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import { check, expect, letters, type Person, takePicture, test } from './person.ts';

// What needs an account on the pages that everybody sees, what somebody watches, and what payments add.

/** They have typed their code. The words for that belong to another test. */
async function signIn(page: Page, person: Person): Promise<void> {
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  // One that comes later finds the session by itself, and loading it again cuts off what it does then.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in or sign up');
  const session = JSON.stringify(await person.signIn());
  await page.evaluate((text) => localStorage.setItem('session', text), session);
  await page.reload();
}
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });

test('a stranger comes back to the same place, and to what they wanted', async ({
  people,
  page,
  openPhone,
}) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const buyer = await people.addPerson();

  // A heart is set by itself.
  const list = `/cards?q=${player}&graded=true`;
  await page.goto(list);
  await page.getByRole('button', { name: `Follow ${player}` }).click();
  await signIn(page, buyer);
  await expect(page).toHaveURL(list);
  await expect(page.getByRole('button', { name: `Follow ${player}` })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect
    .poll(async () => (await buyer.ask('GET /v1/follows/ids')).follows.map(({ itemId }) => itemId))
    .toEqual([id]);

  const newPage = async (path: string) => {
    const one = await (await openPhone()).newPage();
    await one.goto(path);
    return one;
  };
  // Nothing is asked before somebody has typed an amount or a message. Both are in the sheets of the deals.
  const other = await newPage(`/items/${id}`);
  await other.getByRole('button', { name: 'Make offer' }).click();
  await expect(dialog(other, 'Send a private offer')).toBeVisible();
  await other.getByRole('button', { name: 'Close' }).click();
  await other.getByRole('button', { name: 'Message seller' }).click();
  await expect(dialog(other, 'Message the seller')).toBeVisible();
  // As the sheet does it. The answer is the same sheet again, once.
  await other.evaluate(
    ([itemId]) => {
      const step = {
        next: `/items/${itemId}`,
        wish: { what: 'offer', itemId, amountCents: 38_000 },
        savedAt: Date.now(),
      };
      localStorage.setItem('signin', JSON.stringify(step));
    },
    [id],
  );
  await other.goto(`/sign-in?next=${encodeURIComponent(`/items/${id}`)}`);
  await signIn(other, buyer);
  await expect(other).toHaveURL(`/items/${id}`);
  await expect(dialog(other, 'Send a private offer').getByLabel('Your offer')).toHaveValue('380');
  await other.reload();
  await expect(other.getByText('Certificate number')).toBeVisible();
  await expect(dialog(other, 'Send a private offer')).toBeHidden();

  // A card that nobody has yet.
  const word = letters();
  const third = await newPage(`/cards?q=${word}`);
  await third.getByRole('button', { name: 'Tell me when one is for sale' }).click();
  await signIn(third, buyer);
  await expect(third).toHaveURL(`/cards?q=${word}`);
  await expect(dialog(third, 'Tell me when one is for sale')).toBeVisible();
  await expect(third.getByRole('searchbox', { name: 'Search the list of cards' })).toHaveValue(
    word,
  );
});

test('a card is on the want list until somebody ends it', async ({ people }) => {
  const seller = await people.addSeller();
  const cardNumber = letters(8);
  const player = `Marcus ${letters()}`;
  const card = {
    sport: 'basketball' as const,
    brand: 'Panini',
    year: '2024-25',
    setName: 'Prizm',
    cardNumber,
    player,
  };
  const { id } = await seller.ask('POST /v1/items', {
    body: { sellerId: seller.sellerId, card, priceCents: 42_000, ships: false },
  });
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: [id], visibility: 'live' },
  });
  const buyer = await people.addPerson();
  const page = await buyer.open('/watching?tab=wants');
  await expect(page.getByText('Add a card that you look for')).toBeVisible();
  await check(page);

  // One that nobody has: typed in, a slab of one grade and a price.
  const rare = `Nobody ${letters()}`;
  await page.getByRole('button', { name: 'Add a card' }).click();
  await page.getByRole('button', { name: 'It is not in the list' }).click();
  await page.getByRole('button', { name: 'Tell me', exact: true }).click();
  await expect(page.getByLabel('Player')).toBeFocused();
  await page.getByLabel('Player').fill(rare);
  await page.getByLabel('Year').fill('24');
  await page.getByLabel('Brand').fill('Panini');
  await page.getByLabel('Set', { exact: true }).fill('Prizm');
  await page.getByText('In a slab').click();
  await page.getByLabel('Grader').selectOption('PSA');
  await page.getByLabel('Grade', { exact: true }).selectOption('10');
  await page.getByLabel('Up to').fill('400');
  await page.getByRole('button', { name: 'Tell me', exact: true }).click();
  await expect(page.getByText('Please fill this in.')).toBeVisible();
  await expect(page.getByLabel('Sport')).toBeFocused();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Up to').fill('4,00');
  await page.getByRole('button', { name: 'Tell me', exact: true }).click();
  await expect(page.getByLabel('Up to')).toBeFocused();
  await expect(page.getByLabel('Up to')).toHaveAccessibleDescription(/^Write it as 40 or 40\.50\./);
  await page.getByLabel('Up to').fill('400');
  await page.getByRole('button', { name: 'Tell me', exact: true }).click();
  await expect(page.getByText('Write the year as 2024 or 2024-25.')).toBeVisible();
  await check(page);
  await page.getByLabel('Year').fill('2024-25');
  await page.getByRole('button', { name: 'Tell me', exact: true }).click();
  // Exactly these words: until the list is loaded again, the page still says almost the same.
  await expect(page.getByText('We tell you when one is for sale.', { exact: true })).toBeVisible();
  const row = page.getByRole('button', { name: new RegExp(rare) });
  await expect(row).toContainText('Up to $400');
  const { wants } = await buyer.ask('GET /v1/wants');
  expect(wants).toMatchObject([
    { copy: 'slab', grader: 'PSA', grade: '10', maxPriceCents: 40_000, card: { player: rare } },
  ]);

  // The number of another player: the person says which of the two is wrong. What is for sale already is said at once.
  const sendTheOther = async () => {
    await page.getByRole('button', { name: 'Add a card' }).click();
    await page.getByRole('button', { name: 'It is not in the list' }).click();
    await page.getByLabel('Sport').selectOption('Basketball');
    await page.getByLabel('Player').fill('Somebody Else');
    await page.getByLabel('Year').fill('2024-25');
    await page.getByLabel('Brand').fill('Panini');
    await page.getByLabel('Set', { exact: true }).fill('Prizm');
    await page.getByLabel('Card number').fill(cardNumber);
    await page.getByRole('button', { name: 'Tell me', exact: true }).click();
  };
  // Whoever has closed it before the answer is there is not asked any more.
  const { promise: mayArrive, resolve: arrive } = Promise.withResolvers<void>();
  await page.route('**/v1/wants', async (route) => {
    await mayArrive;
    await route.fallback();
  });
  await sendTheOther();
  await page.getByRole('button', { name: 'Close' }).click();
  const refused = page.waitForResponse((answer) => answer.status() === 409);
  arrive();
  await refused;
  await sendTheOther(); // a question over the page would be in the way
  await expect(dialog(page, `Under this number there is ${player}. Is it that one?`)).toBeVisible();
  await page.getByRole('button', { name: 'Yes, that one' }).click();
  await expect(page.getByText('It is on your list. We found 1 already, from $420.')).toBeVisible();
  await check(page);
  await page.getByRole('button', { name: 'Close' }).click();

  // At a show it is a list to walk along, with nothing from another show. Two shops can have the same name.
  const elsewhere = await people.addSeller();
  const { id: otherCopy } = await elsewhere.ask('POST /v1/items', {
    body: { sellerId: elsewhere.sellerId, card, priceCents: 40_000, ships: false },
  });
  await elsewhere.ask('POST /v1/items/bulk', {
    body: { sellerId: elsewhere.sellerId, itemIds: [otherCopy], visibility: 'live' },
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'What we found' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link').filter({ hasText: player })).toHaveCount(2);
  await expect(page.getByRole('listitem').filter({ hasText: 'Any copy' })).toContainText('2 found');
  await check(page);
  await page.goto(`/watching?tab=wants&showId=${seller.showId}`);
  await expect(page.getByRole('main').getByRole('listitem')).toContainText(
    `Booth A12, Dallas Cards @${seller.handle}`,
  );
  await check(page);
  await page.getByRole('link', { name: 'My want list' }).click();

  await row.click();
  await page.getByLabel('Up to').fill('');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText('Any price');
  await row.click();
  await check(page);
  await page.getByRole('button', { name: 'Stop looking' }).click();
  await expect(page.getByText('It is off your list.')).toBeVisible();
  await expect(row).toBeHidden();
  expect((await buyer.ask('GET /v1/wants')).wants.map(({ card: wanted }) => wanted.player)).toEqual(
    [player],
  );
});

test('hearts for cards, sellers and shows are on one page', async ({ people, world }) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const [gone, card] = [
    await people.addItem(seller),
    await people.addItem(seller, { hasPhoto: true }),
  ];
  const buyer = await people.addPerson();
  await buyer.ask('POST /v1/follows', { body: { itemId: gone.id } });
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: [gone.id], visibility: 'private' },
  });
  const page = await buyer.open(`/items/${card.id}`);
  await page.getByRole('button', { name: `Follow ${card.player}` }).click();
  await page.getByRole('link', { name: 'See all cards' }).click();
  await page.getByRole('button', { name: 'Follow Northside Cards' }).click();
  await page
    .getByRole('link', { name: /Booth A12/ })
    .first()
    .click();
  await page.getByRole('link', { name: /^Card Show/ }).click();
  await page.getByRole('button', { name: /^Follow Card Show/ }).click();
  await expect.poll(async () => (await buyer.ask('GET /v1/follows/ids')).follows.length).toBe(4);

  await page.getByRole('link', { name: 'Watching' }).click();
  await expect(page.getByRole('heading', { name: card.player })).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: 'Not for sale at the moment' });
  await expect(row).toContainText(gone.player);
  await takePicture(page, 'watching');
  await check(page);
  await row.getByRole('button', { name: 'Take it off' }).click();
  await expect(row).toBeHidden();
  await page.getByRole('link', { name: 'Sellers' }).click();
  await expect(page.getByRole('link', { name: /Northside Cards/ })).toBeVisible();
  await check(page);
  await page.getByRole('link', { name: 'Shows' }).click();
  await world.query('update app.shows set cancelled_at = now() where id = $1', [seller.showId]);
  await page.reload();
  await expect(page.getByRole('listitem').filter({ hasText: 'Cancelled' })).toBeVisible();
  // Which hearts are full comes with an answer of its own. An empty one would only be filled.
  const heart = page.getByRole('button', { name: /^Follow Card Show/ });
  await expect(heart).toHaveAttribute('aria-pressed', 'true');
  await heart.click();
  await expect(
    page.getByText('Follow a show, and we tell you when it has a new day or is cancelled.'),
  ).toBeVisible();
});

test('the page says what somebody can do with their own card, one on hold and one with an offer', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const [first, second] = [await people.addPerson(), await people.addPerson()];
  const offerFor = (person: Person, amountCents: number) =>
    person.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId: id },
      body: { channel: 'booth', amountCents },
    });
  const offer = await offerFor(first, 38_000);

  const own = await seller.open(`/items/${id}`);
  await expect(own.getByRole('link', { name: 'Open in my inventory' })).toHaveAttribute(
    'href',
    `/inventory/${id}`,
  );
  await expect(own.getByRole('button', { name: /^Follow/ })).toBeHidden();
  await own.getByRole('button', { name: 'More' }).click();
  await expect(own.getByRole('button', { name: 'Share' })).toBeVisible();
  await expect(own.getByRole('button', { name: 'Report' })).toBeHidden();
  await check(own);
  // Nor can they follow themselves, at their table or before anything is for sale.
  const { booths } = await seller.ask('GET /v1/listings/{itemId}', { path: { itemId: id } });
  await own.goto(`/booths/${booths[0]?.id}`);
  await expect(own.getByText('1 card at this booth')).toBeVisible();
  await expect(own.getByRole('button', { name: 'Follow Dallas Cards' })).toBeHidden();
  const beginner = await people.addSeller();
  const empty = await beginner.open(`/sellers/${beginner.handle}`);
  await expect(empty.getByText('Nothing of yours is for sale right now.')).toBeVisible();
  await expect(empty.getByRole('link', { name: 'Open my inventory' })).toHaveAttribute(
    'href',
    '/inventory',
  );
  await check(empty);

  const buyer = await first.open(`/items/${id}`);
  const link = buyer.getByRole('link', { name: /^Your offer: \$380, until / });
  await expect(link).toHaveAttribute('href', `/deals/offers/${offer.id}`);
  await check(buyer);
  await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: offer.id } });
  await buyer.reload();
  await expect(buyer.getByRole('link', { name: /^It is yours until / })).toBeVisible();
  await expect(buyer.getByText('On hold for somebody else.')).toBeHidden();

  const other = await second.open(`/items/${id}`);
  await expect(
    other.getByText('On hold for somebody else. Follow it, and look again.'),
  ).toBeVisible();
  await expect(other.getByText('$420')).toBeVisible();
  await expect(other.getByRole('button', { name: 'Make offer' })).toBeHidden();
  await expect(other.getByRole('button', { name: 'Message seller' })).toBeVisible();
  await check(other);
  // They had typed an amount before they signed in. Nobody can send it any more.
  await other.evaluate((itemId) => {
    const wish = { what: 'offer', itemId, amountCents: 38_000 };
    const step = { next: `/items/${itemId}`, wish, savedAt: Date.now() };
    localStorage.setItem('signin', JSON.stringify(step));
  }, id);
  await other.reload();
  await expect.poll(() => other.evaluate(() => localStorage.getItem('signin'))).toBeNull();
  await expect(other.getByText('On hold for somebody else.')).toBeVisible();
  await expect(dialog(other, 'Send a private offer')).toBeHidden();

  // The card is sold while somebody writes to its seller. What they type stays until they close it.
  await other.getByRole('button', { name: 'Message seller' }).click();
  await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId: id },
    body: { clientId: crypto.randomUUID(), priceCents: 38_000, showId: seller.showId },
  });
  await other.clock.install();
  await other.clock.fastForward(20_000);
  const gone = other.waitForResponse(`**/v1/listings/${id}`);
  await other.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  ); // back to the app
  expect((await gone).status()).toBe(404);
  await expect(dialog(other, 'Message the seller')).toBeVisible();
  await other.getByRole('button', { name: 'Close' }).click();
  await expect(other.getByText('This card is not for sale any more.')).toBeVisible();
});

test('somebody reports a card and a seller, blocks them, and an admin looks at both', async ({
  people,
  page,
  world,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const { id } = await people.addItem(seller);
  const buyer = await people.addPerson();
  const phone = await buyer.open(`/items/${id}`);
  const menu = async (one: Page, name: string) => {
    await one.getByRole('button', { name: 'More' }).click();
    await one.getByRole('button', { name }).click();
  };
  await menu(phone, 'Report');
  await phone.getByRole('button', { name: 'Send the report' }).click();
  await expect(phone.getByText('Choose one of these.')).toBeVisible();
  await expect(phone.getByRole('radio').first()).toBeFocused(); // which is far above the button
  await phone.getByText('The card is fake').click();
  await phone.getByLabel('What should we know?').fill('The label has the wrong font.');
  await check(phone);
  await phone.getByRole('button', { name: 'Send the report' }).click();
  await expect(phone.getByText('Thank you. We look at it.')).toBeVisible();
  await expect(dialog(phone, 'Report')).toBeHidden();
  const reports = await world.query('select reason, note from app.reports where reporter_id = $1', [
    buyer.id,
  ]);
  expect(reports).toEqual([{ reason: 'fake', note: 'The label has the wrong font.' }]);

  // A block is between two people who have written to each other.
  await phone.getByRole('button', { name: 'More' }).click();
  await expect(phone.getByRole('button', { name: 'Share' })).toBeVisible();
  await expect(phone.getByRole('button', { name: 'Block this seller' })).toBeHidden();
  await expect(phone.getByRole('link', { name: 'Look at it as an admin' })).toBeHidden();
  await buyer.ask('POST /v1/threads', { body: { itemId: id, body: 'Is it still there?' } });
  await phone.reload();
  await menu(phone, 'Block this seller');
  await expect(dialog(phone, `Block Northside Cards @${seller.handle}?`)).toBeVisible();
  await check(phone);
  await phone.getByRole('button', { name: 'Block', exact: true }).click();
  await expect(phone.getByText('Northside Cards is blocked.')).toBeVisible();
  expect((await buyer.ask('GET /v1/blocks')).blocks).toHaveLength(1);

  await phone.goto(`/sellers/${seller.handle}`);
  await phone.getByRole('button', { name: 'More' }).click();
  await expect(phone.getByRole('button', { name: 'Report' })).toBeVisible();
  await expect(phone.getByRole('link', { name: 'Look at it as an admin' })).toBeHidden();

  // A stranger signs in first.
  await page.goto(`/sellers/${seller.handle}`);
  await menu(page, 'Report');
  await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent(`/sellers/${seller.handle}`)}`);

  const admin = await people.addAdmin();
  const desk = await admin.open(`/items/${id}`);
  await desk.getByRole('button', { name: 'More' }).click();
  await expect(desk.getByRole('link', { name: 'Look at it as an admin' })).toHaveAttribute(
    'href',
    `/admin/items/${id}`,
  );
  await desk.goto(`/sellers/${seller.handle}`);
  await desk.getByRole('button', { name: 'More' }).click();
  await expect(desk.getByRole('link', { name: 'Look at it as an admin' })).toHaveAttribute(
    'href',
    `/admin/people/${seller.handle}`,
  );
});

test('every page fits a small phone, a computer and a large text', async ({ people }) => {
  test.slow(); // 36 times a whole page is looked at, which takes GitHub more than half a minute
  const seller = await people.addSeller({ displayName: 'Northside Cards and Collectibles' });
  const { id } = await people.addItem(seller, {
    player: 'Bartholomew Featherstonehaugh-Cholmondeley',
    parallel: 'Black Finite Shimmer Refractor',
    priceCents: 128_999_950,
  });
  const buyer = await people.addPerson();
  const listing = await buyer.ask('GET /v1/listings/{itemId}', { path: { itemId: id } });
  await buyer.ask('POST /v1/follows', { body: { itemId: id } });
  await buyer.ask('POST /v1/follows', { body: { sellerHandle: seller.handle } });
  await buyer.ask('POST /v1/wants', { body: { cardId: listing.card?.id } });
  const page = await buyer.open('/cards');
  const large = (text: number) =>
    page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
  const sizes = [
    [320, 100],
    [1200, 100],
    [390, 200],
  ] as const;
  const checkAll = async () => {
    for (const [width, text] of sizes) {
      await page.setViewportSize({ width, height: 844 });
      await large(text);
      await check(page);
    }
    await large(100);
    await page.setViewportSize({ width: 390, height: 844 });
  };
  for (const [path, words] of [
    [`/cards?seller=${seller.handle}`, '1 card'],
    [`/items/${id}`, 'Certificate number'],
    [`/cards/${listing.card?.id}`, '1 copy'],
    [`/shows/${seller.showId}`, 'Sellers who use this app'],
    [`/booths/${listing.booths[0]?.id}`, 'at this booth'],
    [`/sellers/${seller.handle}`, 'No ratings yet'],
    ['/watching', '$1,289,999.50'],
    ['/watching?tab=wants', 'What you look for'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByText(words).first()).toBeVisible();
    await checkAll();
  }
  await page.getByRole('button', { name: 'Add a card' }).click();
  await page.getByRole('button', { name: 'It is not in the list' }).click();
  await page.getByText('In a slab').click();
  await page.getByLabel('Grader').selectOption('BGS');
  await checkAll();
  await page.goto(`/items/${id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await checkAll();
  await page.getByRole('button', { name: 'Report' }).click();
  await checkAll();
  await page.goto('/cards');
  await page.getByRole('button', { name: 'Filters' }).click();
  await checkAll();
});

test('what buyers have written is behind the stars, as text', async ({ people }) => {
  const seller = await people.addSeller();
  await people.addItem(seller);
  const buyer = await people.addPerson();
  const page = await buyer.open('/cards');
  const comment = '<b>Fast</b> & well packed.\nAs in the photo: https://example.com';
  const ratings: Answer<'GET /v1/sellers/{handle}/ratings'> = {
    average: 4.5,
    hasCollection: false,
    count: 2,
    ratings: [
      { id: crypto.randomUUID(), stars: 5, comment, month: '2026-12' },
      { id: crypto.randomUUID(), stars: 4, comment: null, month: '2026-11' },
    ],
    next: null,
  };
  const headers = { 'access-control-allow-origin': new URL(page.url()).origin };
  await page.route('**/v1/sellers/*/ratings', (route) => route.fulfill({ headers, json: ratings }));
  await page.goto(`/sellers/${seller.handle}`);
  await page.getByRole('button', { name: '4.5 (2 ratings)' }).click();
  const sheet = dialog(page, 'Ratings');
  await expect(sheet.getByRole('listitem')).toHaveText([/5 of 5 December 2026/, /4 of 5 November/]);
  await expect(sheet.getByText('<b>Fast</b> & well packed.')).toBeVisible();
  await expect(sheet.getByRole('link')).toHaveCount(0);
  await check(page);

  const sent = page.waitForRequest('**/v1/reports');
  await sheet.getByRole('button', { name: 'Report the rating of December 2026' }).click();
  await expect(dialog(page, 'Report')).toBeVisible();
  await expect(page.getByText('It is not the card that it says')).toBeHidden(); // only for a card
  await page.getByText('Something else').click();
  await page.getByLabel('What should we know?').fill('This was somebody else.');
  await page.getByRole('button', { name: 'Send the report' }).click();
  expect((await sent).postDataJSON()).toEqual({
    ratingId: ratings.ratings[0]?.id,
    reason: 'other',
    note: 'This was somebody else.',
  });
  // Nobody has such a rating, and what was typed is still there.
  await expect(page.getByText('This is not here any more.')).toBeVisible();
  await expect(page.getByLabel('What should we know?')).toHaveValue('This was somebody else.');
});

test.describe('with payments', () => {
  test.use({ payments: 'on' });
  /** The worker looks for something to do every two seconds, and a payment goes through its hands several times. */
  const SOON = { timeout: 25_000 };

  test('bids by grade, what was sold, and nobody without a name is known by it', async ({
    people,
    page,
    world,
  }) => {
    const seller = await people.addSeller();
    await people.allowPayouts(seller);
    const item = await people.addItem(seller, { ships: true, hasPhoto: true });
    const teaser = await people.addItem(seller, { ships: true, visibility: 'teaser' });
    const { card } = await seller.ask('GET /v1/listings/{itemId}', { path: { itemId: item.id } });
    const [quiet, loud] = [await people.addBuyer(), await people.addBuyer()];
    const bid = async (person: Person, amountCents: number, isAnonymous: boolean) => {
      const { paymentMethods } = await person.ask('GET /v1/me/payment-methods');
      await person.ask('POST /v1/bids', {
        body: {
          cardId: card?.id,
          slab: { grader: 'PSA', grade: '10' },
          amountCents,
          isAnonymous,
          paymentMethodId: paymentMethods[0]?.id ?? '',
        },
      });
    };
    await bid(quiet, 38_500, true);
    await bid(loud, 36_000, false);
    await world.query(
      `update app.bids set created_at = now() - interval '2 hours' where buyer_id = any($1)`,
      [[quiet.id, loud.id]], // and not those of a test beside this one
    );

    await page.goto(`/items/${item.id}`);
    await expect(page.getByText('High bid $385')).toBeVisible();
    await expect(page.getByText('Ships', { exact: true })).toBeVisible();
    await check(page);
    await page.getByRole('button', { name: 'Place bid' }).click();
    await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent(`/items/${item.id}`)}`);
    await page.goto(`/items/${teaser.id}`);
    await expect(page.getByText('Coming soon')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Place bid' })).toBeHidden();
    expect(await page.getByRole('main').innerText()).not.toContain('$');

    await page.goto(`/cards/${card?.id}`);
    const bids = page.getByRole('main').locator('section').filter({ hasText: 'Bids as of' });
    // Not even a number that would tell two of them apart.
    await expect(bids.getByRole('term')).toHaveText(['Anonymous', `Jordan Lee @${loud.handle}`]);
    await expect(bids.getByRole('definition')).toHaveText(['$385', '$360']);
    await check(page);

    // What is usual needs the sales of several shops, so it comes from us here.
    await page.route('**/v1/cards/*/market', async (route) => {
      const answer = await route.fetch();
      const market = (await answer.json()) as Answer<'GET /v1/cards/{cardId}/market'>;
      const typical = { lowCents: 38_000, medianCents: 40_000, highCents: 45_000, sellers: 6 };
      const [group] = market.grades;
      if (group) group.sales.typical = { ...typical, since: '2026-01-01' };
      await route.fulfill({ response: answer, json: market });
    });
    await page.reload();
    await expect(page.getByText('Most sell for $380 to $450 (from 6 sellers)')).toBeVisible();

    const phone = await loud.open(`/cards/${card?.id}`);
    await expect(phone.getByText('Your bid: $360')).toBeVisible();
    await phone.getByRole('button', { name: 'Place bid' }).click();
    const change = dialog(phone, 'Change your bid');
    await expect(change.getByRole('textbox')).toHaveValue('360');

    // A sale that is over, by somebody who wants no name.
    const { paymentMethods } = await quiet.ask('GET /v1/me/payment-methods');
    const offer = await quiet.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId: item.id },
      body: {
        channel: 'online',
        amountCents: 41_000,
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: offer.id } });
    const readSale = async () => {
      const { sales } = await quiet.ask('GET /v1/sales', { query: { as: 'buyer' } });
      return sales[0];
    };
    await expect.poll(async () => (await readSale())?.paymentState, SOON).toBe('paid');
    const path = { saleId: (await readSale())?.id ?? '' };
    await seller.ask('POST /v1/sales/{saleId}/shipment', {
      path,
      body: { carrier: 'usps', trackingNumber: '9400111899223197428490' },
    });
    await quiet.ask('POST /v1/sales/{saleId}/received', { path });
    await world.query('update app.sales set due_at = now() where id = $1', [path.saleId]);
    await world.runJob('sales.advance');
    await expect.poll(async () => (await readSale())?.state, SOON).toBe('completed');

    await page.goto('/sold');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sold online');
    const sale = page.getByRole('listitem').filter({ hasText: item.player });
    await expect(sale).toContainText('$410');
    await expect(sale).toContainText(/, Anonymous$/);
    await expect(page.getByText(quiet.handle)).toBeHidden();
    await check(page);
    // What was paid stands with the copies of the card, and there nobody reads who it was.
    await sale.getByRole('link').click();
    await page.getByText('Sold prices').click();
    await expect(page.getByRole('figure', { name: 'PSA 10' }).getByRole('img')).toHaveCount(1);
    const paid = page.getByRole('region', { name: 'Latest sales' });
    // With its year when the day is in the next one already, and not on this phone.
    await expect(paid.getByRole('term')).toHaveText(/^\w{3} \d+(, \d{4})?$/);
    await expect(paid.getByRole('definition')).toHaveText('$410');
    // Somebody who gives a name can be told from another one with the same.
    await world.query('update app.sales set is_anonymous = false where id = $1', [path.saleId]);
    await page.goto('/sold');
    await expect(sale).toContainText(`Jordan Lee @${quiet.handle}`);
    await page.goto('/cards');
    await page.getByRole('button', { name: 'Filters' }).click();
    await expect(page.getByText('Ships to me')).toBeVisible();
  });
});
