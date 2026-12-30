import type { Page } from '@playwright/test';

import {
  check,
  cutConnection,
  expect as hasty,
  type People,
  type Person,
  refuse,
  reopen,
  restoreConnection,
  stopTime,
  takePicture,
  test,
  type World,
} from './person.ts';

// A sale at a table on a day on which something goes wrong, and what the other pages say after a change. stock.spec.ts has
// the inventory itself.
test.describe.configure({ mode: 'parallel', timeout: 120_000 });
/** A page asks several things one after the other before it shows something. */
const expect = hasty.configure({ timeout: 15_000 });
const SOON = { timeout: 25_000 };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
const rowOf = (page: Page, text: string) => page.getByRole('listitem').filter({ hasText: text });
const sell = (page: Page, player: string) =>
  rowOf(page, player).getByRole('button', { name: /^Sold/ }).click();
/** The last one that was opened: a sheet can come up over another one. */
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Sold', exact: true }).last();
const where = (page: Page) => sheet(page).getByLabel('Where');
const yes = (page: Page, name: string) => sheet(page).getByRole('button', { name, exact: true });

const salesOf = (world: World, itemId: string) =>
  world.query(
    `select price_cents as "priceCents", show_id as "showId", buyer_id as "buyerId", channel, state
     from app.sales where item_id = $1 order by created_at`,
    [itemId],
  );
const markSold = (seller: Person, itemId: string, priceCents = 42_000) =>
  seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId },
    body: { clientId: crypto.randomUUID(), priceCents, showId: null },
  });
/** At the table. */
const offer = (buyer: Person, itemId: string, amountCents = 38_000) =>
  buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId },
    body: { channel: 'booth', amountCents },
  });
async function hold(seller: Person, buyer: Person, itemId: string): Promise<string> {
  const { id: offerId } = await offer(buyer, itemId);
  await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
  return offerId;
}
/** The cards are on the disk of the phone, so it knows them without a connection. */
const isKept = (page: Page) =>
  expect.poll(() => page.evaluate(() => Object.keys(localStorage).join()), SOON).toContain(':copy');

test('"It was another card" asks like every sale: the card, its price, and who has it on hold', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const jordan = await people.addPerson({ displayName: 'Jordan Lee' });
  const [sold, other] = [
    await people.addItem(seller),
    await people.addItem(seller, { priceCents: 990_000 }),
  ];
  await hold(seller, jordan, other.id);
  const page = await seller.open('/inventory');
  await expect(rowOf(page, sold.player)).toBeVisible();
  await markSold(seller, sold.id);
  await sell(page, sold.player);
  await sheet(page).getByLabel('Sold for').fill('25');
  await yes(page, 'Yes, sold for $25').click();
  const pick = async () => {
    await button(page, 'It was another card').click();
    await page
      .getByRole('dialog', { name: 'Which card was it?' })
      .getByRole('button', { name: new RegExp(other.player) })
      .click();
  };
  await pick();
  // The price, the time and the show are those of the sale that was refused. The buyer is not.
  await expect(sheet(page)).toContainText(other.player);
  await expect(sheet(page).getByLabel('Sold for')).toHaveValue('25');
  await expect(where(page)).toHaveValue(seller.showId);
  await expect(sheet(page).getByText('This cannot be taken back.')).toBeVisible();
  await expect(sheet(page).getByRole('radio', { name: /Jordan Lee/ })).not.toBeChecked();
  await expect(yes(page, 'Yes, sold for $25')).toBeDisabled();
  await check(page);
  await takePicture(page, 'another-card');
  expect(await salesOf(world, other.id)).toEqual([]);

  await yes(page, 'No').click();
  await expect(page.getByText(/^Already sold by /)).toBeVisible();
  await pick();
  await sheet(page).getByRole('radio', { name: 'Somebody else' }).check();
  await yes(page, 'Yes, sold for $25').click();
  await expect(sheet(page).getByText('Jordan Lee had it on hold.')).toBeVisible();
  await expect(sheet(page).getByText('Sold for $25.')).toBeVisible();
  expect(await salesOf(world, other.id)).toMatchObject([
    { priceCents: 2_500, buyerId: null, showId: seller.showId },
  ]);
  await sheet(page).getByRole('button', { name: 'All right' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /needs you/ })).toBeHidden();
});

test('a sale after the show has closed can still be one of that show, and nobody chooses for the seller', async ({
  people,
  world,
}) => {
  const now = Date.now();
  const showId = await people.addShow({
    startsAt: new Date(now - 8 * HOUR),
    endsAt: new Date(now - 5 * MINUTE),
  });
  const seller = await people.addSeller({ showId });
  const old = await people.addShow({
    startsAt: new Date(now - 30 * 24 * HOUR),
    endsAt: new Date(now - 29 * 24 * HOUR),
  });
  await world.query(
    `insert into app.booths (id, show_id, seller_id, status, show_agrees)
       values (gen_random_uuid(), $1, $2, 'confirmed', true)`,
    [old, seller.sellerId],
  );
  const card = await people.addItem(seller);
  let page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await isKept(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await cutConnection(page); // the hall has no reception, and neither has the hotel
  page = await reopen(page);
  await sell(page, card.player);
  await expect(where(page)).toHaveValue('');
  await expect(yes(page, 'Yes, sold for $420')).toBeDisabled();
  await check(page);
  const [name] = await world.query('select name from app.shows where id = $1', [showId]);
  await expect(where(page).getByRole('option')).toHaveText([
    'Choose where it was',
    new RegExp(`^${String(name?.['name'])}, [A-Z][a-z]{2}, [A-Z][a-z]{2} \\d+$`), // with its day
    'Not at a show',
  ]);
  await where(page).selectOption(showId);
  await yes(page, 'Yes, sold for $420').click();
  await expect(page.getByText('Saved on this phone.')).toBeVisible();
  await restoreConnection(page);
  await expect.poll(async () => (await salesOf(world, card.id)).length, SOON).toBe(1);
  expect(await salesOf(world, card.id)).toMatchObject([{ showId, priceCents: 42_000 }]);
});

test('the show ends while the app is open: the next sale asks where it was', async ({ people }) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await page.clock.install();
  await page.reload();
  await sell(page, card.player);
  await expect(where(page)).toHaveValue(seller.showId);
  await cutConnection(page);
  await page.clock.fastForward(7 * HOUR);
  await expect(where(page)).toHaveValue('');
  await expect(yes(page, 'Yes, sold for $420')).toBeDisabled();
  await where(page).selectOption('Not at a show');
  await expect(yes(page, 'Yes, sold for $420')).toBeEnabled();
});

test('a table that was just added is where the next card is sold', async ({ people, world }) => {
  const seller = await people.addSeller({ table: null });
  const card = await people.addItem(seller);
  const showId = await people.addShow();
  const page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await isKept(page);
  await page.goto('/seller/tables');
  await button(page, 'Add a show').click();
  await page.getByLabel('Show', { exact: true }).selectOption(showId);
  await button(page, 'I will be there').click();
  await expect(page.getByText('Everyone sees that you are there.')).toBeVisible();
  await page.getByRole('link', { name: 'Inventory' }).click();
  await sell(page, card.player);
  await expect(where(page)).toHaveValue(showId);
  await yes(page, 'Yes, sold for $420').click();
  await expect.poll(() => salesOf(world, card.id), SOON).toMatchObject([{ showId }]);
});

test('an offer that was just accepted is a hold in the inventory, also without a connection', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const jordan = await people.addPerson({ displayName: 'Jordan Lee' });
  const card = await people.addItem(seller);
  const { id: offerId } = await offer(jordan, card.id);
  const page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toContainText('For sale');
  await isKept(page);
  await page.getByRole('link', { name: /^Deals/ }).click();
  await page.locator(`a[href="/deals/offers/${offerId}"]`).click();
  await button(page, 'Accept $380').click();
  await expect(button(page, 'Sold for $380')).toBeVisible();
  await page.goBack(); // the offer has a bar in place of the tabs
  await page.getByRole('link', { name: 'Inventory' }).click();
  await expect(rowOf(page, card.player)).toContainText('On hold');
  await cutConnection(page);
  await sell(page, card.player);
  await expect(sheet(page).getByRole('radio', { name: /Jordan Lee/ })).toBeChecked();
});

test('whoever comes back to the money sees the cost and the sale that they have just added', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  await world.query(
    `update app.seller_accounts set granted_plan = 'team', plan = 'team' where id = $1`,
    [seller.sellerId],
  );
  const [first, second] = [await people.addItem(seller), await people.addItem(seller)];
  await markSold(seller, first.id, 38_000);
  const page = await seller.open('/seller/money?tab=sales&days=all');
  await rowOf(page, first.player).getByRole('link').click();
  await page.getByLabel('Your cost').fill('250');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.goBack();
  await expect(rowOf(page, first.player)).toContainText('Profit $130');

  await page.getByRole('link', { name: 'Inventory' }).click();
  await sell(page, second.player);
  await yes(page, 'Yes, sold for $420').click();
  await expect(page.getByText('Sold for $420.')).toBeVisible();
  await page.goBack();
  await expect(rowOf(page, second.player)).toContainText('$420');
});

test('before a card is taken down its seller reads that open offers end', async ({ people }) => {
  const seller = await people.addSeller();
  const buyers = [await people.addPerson(), await people.addPerson()];
  const [wanted, plain, one] = [
    await people.addItem(seller),
    await people.addItem(seller),
    await people.addItem(seller),
  ];
  for (const buyer of buyers) await offer(buyer, wanted.id);
  const [buyer = seller] = buyers;
  await offer(buyer, one.id);
  const openOffers = async () =>
    (await seller.ask('GET /v1/deals', { query: { tab: 'pending', as: 'seller' } })).deals.filter(
      ({ status }) => status === 'open',
    ).length;
  const visibilityOf = async (itemId: string) =>
    (await seller.ask('GET /v1/items/{itemId}', { path: { itemId } })).visibility;

  const page = await seller.open(`/inventory/${wanted.id}`);
  const takeDown = async () => {
    await expect(button(page, /^Photos/)).toBeVisible();
    await stopTime(page);
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await button(page, 'Take it down').click();
  };
  await takeDown();
  const question = page.getByRole('dialog', {
    name: '2 people have an open offer. It ends for them.',
  });
  await expect(question).toBeVisible();
  await page.clock.resume();
  await check(page);
  await takePicture(page, 'open-offers');
  await question.getByRole('button', { name: 'Leave it' }).click();
  expect(await openOffers()).toBe(3);
  await takeDown();
  await question.getByRole('button', { name: 'Take it down' }).click();
  await page.clock.resume();
  await expect(page.getByText('Only your shop sees it now.')).toBeVisible();
  expect(await openOffers()).toBe(1);

  // The same with the choice on the page. A lower price asks nothing.
  await page.goto(`/inventory/${one.id}`);
  await page.getByRole('radio', { name: /^Coming soon/ }).check();
  await stopTime(page);
  await button(page, 'Save').click();
  await page
    .getByRole('dialog', { name: '1 person has an open offer. It ends for them.' })
    .getByRole('button', { name: 'Leave it' })
    .click();
  await page.clock.resume();
  expect(await visibilityOf(one.id)).toBe('live');
  await page.getByRole('radio', { name: /^Everyone, for sale now/ }).check();
  await page.getByLabel('Asking price').fill('350');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.')).toBeVisible();
  expect(await openOffers()).toBe(0);

  // Nobody has made an offer, so there is nothing to ask.
  await page.goto(`/inventory/${plain.id}`);
  await takeDown();
  await expect(page.getByText('Only your shop sees it now.')).toBeVisible();
  await page.clock.resume();

  await page.goto('/inventory');
  await button(page, 'Select').click();
  await rowOf(page, one.player).getByRole('checkbox').check();
  await button(page, 'Take down').click();
  await expect(page.getByRole('dialog', { name: 'Take down 1 card?' })).toContainText(
    'Open offers for them end.',
  );
});

/** The next requests of this kind hang until arrive(). `isOut`: the first one has left the phone. */
async function holdBack(page: Page, method: string, url: string | RegExp) {
  const { promise, resolve: arrive } = Promise.withResolvers<void>();
  const { promise: isOut, resolve: leave } = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    if (route.request().method() === method) {
      leave();
      await promise;
    }
    await route.fallback();
  });
  return { arrive, isOut };
}

test('on a full Wi-Fi the question about open offers comes soon, names its card, and stays on its page', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const buyer = await people.addPerson();
  const [wanted, other] = [await people.addItem(seller), await people.addItem(seller)];
  await offer(buyer, wanted.id);
  const visibilityOf = async (itemId: string) =>
    (await seller.ask('GET /v1/items/{itemId}', { path: { itemId } })).visibility;
  const page = await seller.open('/inventory');
  const openCard = async (player: string) => {
    await page.getByRole('link', { name: new RegExp(player) }).click();
    await expect(button(page, /^Photos/)).toBeVisible(); // the API has said how it is now
    await expect(page.getByRole('main').getByText(player).first()).toBeVisible();
  };
  const inMenu = async (name: string) => {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name }).click();
  };
  const goBack = () => page.getByRole('button', { name: 'Back', exact: true }).click();
  const isBusy = (name: string) =>
    expect(page.locator('.bar').getByRole('button', { name })).toHaveAttribute('aria-busy', 'true');

  // Nobody hears about the offers, so the question comes without them.
  await openCard(wanted.player);
  const first = await holdBack(page, 'GET', /\/v1\/deals\?/);
  await stopTime(page);
  await inMenu('Take it down');
  await isBusy('Take it down');
  await page.clock.resume();
  const unsure = page.getByRole('dialog', { name: 'If somebody has an open offer, it ends.' });
  await expect(unsure).toContainText(wanted.player);
  await check(page);
  await button(page, 'Leave it').click();
  await expect(button(page, 'Sold')).toBeVisible();

  // They look at another card meanwhile. The answer asks nothing there, and changes nothing.
  await stopTime(page);
  await inMenu('Take it down');
  await isBusy('Take it down');
  await goBack();
  await page.clock.resume();
  await openCard(other.player);
  const heard = page.waitForResponse(/\/v1\/deals\?/);
  first.arrive();
  await heard;
  await page.getByLabel('Asking price').fill('350');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  expect(await visibilityOf(wanted.id)).toBe('live');

  // They have said yes, and are gone before it is done.
  await goBack();
  await openCard(wanted.player);
  const second = await holdBack(page, 'PATCH', `**/v1/items/${wanted.id}`);
  await stopTime(page);
  await inMenu('Take it down');
  const sure = page.getByRole('dialog', { name: '1 person has an open offer. It ends for them.' });
  await expect(sure).toContainText(wanted.player);
  await page.clock.resume();
  await sure.getByRole('button', { name: 'Take it down' }).click();
  await second.isOut;
  await isBusy('Take it down');
  await goBack();
  await openCard(other.player);
  second.arrive();
  await expect(page.getByText(`Only your shop sees ${wanted.player} now.`)).toBeVisible();
  expect(await visibilityOf(wanted.id)).toBe('private');
  expect(await visibilityOf(other.id)).toBe('live');

  const third = await holdBack(page, 'DELETE', `**/v1/items/${other.id}`);
  await inMenu('Delete');
  await button(page, 'Delete it').click();
  await third.isOut;
  await isBusy('Delete');
  third.arrive();
  await expect(page.getByText(`${other.player} is deleted.`)).toBeVisible();
});

test('a colleague was quicker while a card is taken down: the page says so, and it is still for sale', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const card = await people.addItem(seller);
  const path = { itemId: card.id };
  const page = await seller.open(`/inventory/${card.id}`);
  await expect(button(page, /^Photos/)).toBeVisible();
  const { version } = await staff.ask('GET /v1/items/{itemId}', { path });
  await staff.ask('PATCH /v1/items/{itemId}', { path, body: { version, priceCents: 40_000 } });
  const second = await holdBack(page, 'GET', `**/v1/items/${card.id}`);
  const takeDown = async () => {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'More' })
      .getByRole('button', { name: 'Take it down' })
      .click();
  };
  await takeDown();
  // The app looks how the card is now, and the button goes on turning.
  await second.isOut;
  const bar = page.locator('.bar').getByRole('button', { name: 'Take it down' });
  await expect(bar).toHaveAttribute('aria-busy', 'true');
  second.arrive();
  const changed = page.getByText('Somebody on your team changed this at the same moment.');
  await expect(changed).toBeVisible();
  await expect(page.getByLabel('Asking price')).toHaveValue('400');
  await expect(button(page, 'Sold')).toBeVisible();
  await expect(changed).toBeVisible(); // it stays for as long as nobody does something about it
  await check(page);
  const visibility = async () => (await seller.ask('GET /v1/items/{itemId}', { path })).visibility;
  expect(await visibility()).toBe('live');
  await takeDown();
  await expect(page.getByText('Only your shop sees it now.')).toBeVisible();
  await expect(changed).toHaveCount(0);
  expect(await visibility()).toBe('private');
});

test('whoever leaves the page of a card before the answer hears what did not work', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const card = await people.addItem(seller);
  const path = { itemId: card.id };
  const url = `**/v1/items/${card.id}`;
  const page = await seller.open('/inventory');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const openIt = async () => {
    await page.locator(`a[href="/inventory/${card.id}"]`).click();
    await expect(page.getByRole('button', { name: /^Photos/ })).toBeVisible();
  };
  const leave = async () => {
    await button('Back').click();
    await page.getByRole('link', { name: 'Deals' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Deals');
  };
  const goBack = () => page.getByRole('link', { name: 'Home', exact: true }).click();
  const takeDown = async () => {
    await button('More').click();
    await button('Take it down').click();
  };
  const read = async (title: string, text: string) => {
    const told = page.getByRole('dialog', { name: title });
    await expect(told).toContainText(card.player);
    await expect(told).toContainText(text);
    await check(page);
    await told.getByRole('button', { name: 'All right' }).click();
    await expect(told).toBeHidden();
  };

  await openIt();
  await refuse(page, 'PATCH /v1/items/{itemId}', { status: 500, code: 'internal' });
  const first = await holdBack(page, 'PATCH', url);
  await takeDown();
  await first.isOut;
  await leave();
  first.arrive();
  await read('It was not taken down', 'Refused by the test');

  await goBack();
  await page.goto('/inventory');
  await openIt();
  const second = await holdBack(page, 'PATCH', url);
  await takeDown();
  await second.isOut;
  await leave();
  const { version } = await staff.ask('GET /v1/items/{itemId}', { path });
  await staff.ask('PATCH /v1/items/{itemId}', { path, body: { version, priceCents: 40_000 } });
  second.arrive();
  await read('It was not taken down', 'Somebody on your team changed');

  // The same for "Save", which can stand for "only my shop" as well.
  await page.goto('/inventory');
  await openIt();
  await page.getByRole('radio', { name: /^Only my shop/ }).check();
  await refuse(page, 'PATCH /v1/items/{itemId}', { status: 500, code: 'internal' });
  const third = await holdBack(page, 'PATCH', url);
  await button('Save').click();
  await third.isOut;
  await leave();
  third.arrive();
  await read('It was not saved', 'Refused by the test');

  // And for a price, which is a request of its own.
  await page.goto('/inventory');
  await openIt();
  await page.getByLabel('Asking price').fill('300');
  await refuse(page, 'PATCH /v1/items/{itemId}', { status: 500, code: 'internal' });
  const fourth = await holdBack(page, 'PATCH', url);
  await button('Save').click();
  await fourth.isOut;
  await leave();
  fourth.arrive();
  await read('It was not saved', 'Refused by the test');
  const item = await seller.ask('GET /v1/items/{itemId}', { path });
  expect(item).toMatchObject({ visibility: 'live', priceCents: 40_000 });
});

test('a photo that was not deleted is named on the next page', async ({ people }) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  await people.addPhoto(card.id);
  const page = await seller.open(`/inventory/${card.id}`);
  const photos = page.getByRole('region', { name: 'Photos' });
  await photos.getByRole('button', { name: /^Delete/ }).click();
  await refuse(page, 'DELETE /v1/items/{itemId}/photos/{photoId}', {
    status: 500,
    code: 'internal',
  });
  const { isOut, arrive } = await holdBack(page, 'DELETE', '**/photos/*');
  await page.getByRole('button', { name: 'Delete it' }).click();
  await isOut;
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('link', { name: 'Deals' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Deals');
  arrive();
  const told = page.getByRole('dialog', { name: 'The photo was not deleted' });
  await expect(told).toContainText(card.player);
  await check(page);
  await told.getByRole('button', { name: 'All right' }).click();
  const { photos: left } = await seller.ask('GET /v1/items/{itemId}', {
    path: { itemId: card.id },
  });
  expect(left).toHaveLength(1);
});

test('whoever leaves the inventory while many cards are published or taken down hears what did not work', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const slab = { grader: 'PSA', certNumber: '55667796', grade: '9' } as const;
  await seller.ask('POST /v1/items', { body: { sellerId: seller.sellerId, slab, ships: false } });
  const page = await seller.open('/inventory');
  const main = page.getByRole('main');
  const select = async (...names: string[]) => {
    await main.getByRole('button', { name: 'Select', exact: true }).click();
    for (const name of names) await rowOf(page, name).getByRole('checkbox').check();
  };
  const leave = async () => {
    await page.getByRole('link', { name: 'News', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('News');
  };

  // One of the two has no name, so the API does not show it.
  await select(card.player, slab.certNumber);
  const first = await holdBack(page, 'POST', '**/v1/items/bulk');
  await button(page, 'Publish 2').click();
  const ways = page.getByRole('dialog', { name: 'Publish 2 cards' });
  await ways.getByRole('button', { name: 'Publish 2 cards' }).click();
  await first.isOut;
  await ways.getByRole('button', { name: 'Close' }).click();
  await leave();
  first.arrive();
  const notShown = page.getByRole('dialog', { name: 'Not all cards are published' });
  await expect(notShown).toContainText('1 published, 1 not. The inventory says how each card is.');
  await check(page);
  await notShown.getByRole('button', { name: 'All right' }).click();
  await expect(notShown).toBeHidden();

  // Nothing is taken down, because the API is away.
  await page.goto('/inventory');
  await select(card.player);
  await refuse(page, 'POST /v1/items/bulk', { status: 500, code: 'internal' });
  const second = await holdBack(page, 'POST', '**/v1/items/bulk');
  await button(page, 'Take down').click();
  await button(page, 'Take them down').click();
  await second.isOut;
  await leave();
  second.arrive();
  const notDown = page.getByRole('dialog', { name: 'Not all cards are taken down' });
  await expect(notDown).toContainText('The inventory says how each card is.');
  await notDown.getByRole('button', { name: 'All right' }).click();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: card.id } });
  expect(item.visibility).toBe('live');
});

test('without a connection nobody is asked about a change that cannot be made', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open(`/inventory/${card.id}`);
  await page.getByRole('radio', { name: /^Only my shop/ }).check();
  // The connection breaks after the tap.
  const { isOut } = await holdBack(page, 'GET', /\/v1\/deals\?/);
  await stopTime(page);
  await button(page, 'Save').click();
  await isOut;
  await expect(button(page, 'Save')).toHaveAttribute('aria-busy', 'true');
  await page.clock.resume();
  await cutConnection(page);
  await expect(page.getByRole('main').getByRole('alert')).toContainText('No connection.');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'More', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'More' });
  for (const name of ['Take it down', 'Delete']) {
    await expect(menu.getByRole('button', { name })).toBeDisabled();
    await expect(menu.getByRole('button', { name })).toContainText('Needs a connection');
  }
  await check(page);
});

test('what a colleague has changed shows in the inventory once the page of the card was open', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const card = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toContainText('$420');
  const path = { itemId: card.id };
  const { version } = await staff.ask('GET /v1/items/{itemId}', { path });
  await staff.ask('PATCH /v1/items/{itemId}', { path, body: { version, priceCents: 39_500 } });
  await page.getByRole('link', { name: new RegExp(card.player) }).click();
  await expect(page.getByLabel('Asking price')).toHaveValue('395');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(rowOf(page, card.player)).toContainText('$395');
});

test('a card on hold behind more than 100 open offers: the buyer still comes first', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const jordan = await people.addPerson({ displayName: 'Jordan Lee' });
  const card = await people.addItem(seller);
  await hold(seller, jordan, card.id);
  await makeManyOffers(people, seller);
  const page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toContainText('On hold');
  await sell(page, card.player);
  await expect(sheet(page).getByRole('radio', { name: /Jordan Lee/ })).toBeChecked();
  await expect(yes(page, 'Yes, sold for $380')).toBeEnabled();
  await yes(page, 'No').click();
  // The phone knows it too.
  await isKept(page);
  await cutConnection(page);
  await sell(page, card.player);
  await expect(sheet(page).getByRole('radio', { name: /Jordan Lee/ })).toBeChecked();
});

/** 105 of them. One person can have 25. */
async function makeManyOffers(people: People, seller: Person): Promise<void> {
  const cards = await Promise.all(Array.from({ length: 21 }, () => people.addItem(seller)));
  const buyers = await Promise.all(Array.from({ length: 5 }, () => people.addPerson()));
  await Promise.all(
    buyers.map(async (buyer) => {
      for (const { id } of cards) await offer(buyer, id);
    }),
  );
}

test('what a colleague has added meanwhile does not make two numbers of cards that differ', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const first = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await expect(rowOf(page, first.player)).toBeVisible();
  await isKept(page);
  const second = await people.addItem(seller);
  await page.reload();
  await expect(page.getByText(/^Unsold cards/)).toHaveText('Unsold cards 1');
  await expect(page.getByText('1 of 50 cards published')).toBeVisible();
  await button(page, 'Load again').click();
  await expect(rowOf(page, second.player)).toBeVisible();
  await expect(page.getByText('2 of 50 cards published')).toBeVisible();
});

test('a sale that is changed says that it is final, and what became of it when another tab was quicker', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await cutConnection(page);
  await sell(page, card.player);
  await yes(page, 'Yes, sold for $420').click();
  await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();
  await page.goto('/waiting');
  await button(page, 'Change').click();
  const form = page.getByRole('dialog', { name: 'Change the sale' });
  await form.getByLabel('Sold for').fill('390');
  await expect(form.getByText('This cannot be taken back.')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Yes, sold for $390' })).toBeEnabled();
  await check(page);
  await takePicture(page, 'change-the-sale');
  // Another tab does not know that somebody types here.
  await page
    .context()
    .newPage()
    .then((other) => other.goto('/waiting'));
  await restoreConnection(page);
  await expect.poll(async () => (await salesOf(world, card.id)).length, SOON).toBe(1);
  await expect(form).toBeHidden();
  await expect(page.getByRole('dialog')).toContainText('It cannot be changed any more.');
  await check(page);
  await button(page, 'All right').click();
  await expect(rowOf(page, card.player)).toContainText('Sold for $420');
});

test('a card that we have taken down says who did it', async ({ people }) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const admin = await people.addAdmin();
  await admin.ask('POST /v1/admin/items/{itemId}/removal', {
    path: { itemId: card.id },
    body: { reason: 'fake', note: 'The label is not one of PSA.' },
  });
  const page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toContainText('Taken down by us');
});

test.describe('with payments on', () => {
  test.use({ payments: 'on' });

  /** A seller who gets their money, and a card that is also sold online. */
  async function addShop(people: People) {
    const seller = await people.addSeller();
    await people.allowPayouts(seller);
    return { seller, card: await people.addItem(seller, { ships: true, hasPhoto: true }) };
  }
  async function buyOnline(buyer: Person, seller: Person, itemId: string): Promise<string> {
    const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
    const { id: offerId } = await buyer.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId },
      body: {
        channel: 'online',
        amountCents: 38_000,
        shippingPaidBy: 'seller',
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    const { sale } = await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
    return sale?.id ?? '';
  }
  const paymentIs = (person: Person, saleId: string, state: string) =>
    expect
      .poll(
        async () => (await person.ask('GET /v1/sales/{saleId}', { path: { saleId } })).paymentState,
        SOON,
      )
      .toBe(state);

  test('whoever has bought it online is never the buyer at the table by themselves', async ({
    people,
    world,
  }) => {
    const { seller, card } = await addShop(people);
    const jordan = await people.addBuyer('declined');
    await paymentIs(seller, await buyOnline(jordan, seller, card.id), 'failed');
    const page = await seller.open('/inventory');
    await sell(page, card.player);
    const theirs = sheet(page).getByRole('radio', { name: /Jordan Lee/ });
    await expect(theirs).not.toBeChecked();
    await expect(sheet(page).getByText('buys it online for $380, not paid yet')).toBeVisible();
    await expect(yes(page, 'Yes, sold for $420')).toBeDisabled();
    await check(page);
    await takePicture(page, 'bought-online');
    await theirs.check(); // they can come to the table after all
    await expect(yes(page, 'Yes, sold for $380')).toBeEnabled();
    await sheet(page).getByRole('radio', { name: 'Somebody else' }).check();
    await yes(page, 'Yes, sold for $420').click();
    await expect.poll(async () => (await salesOf(world, card.id)).length, SOON).toBe(2);
    expect(await salesOf(world, card.id)).toContainEqual(
      expect.objectContaining({ channel: 'booth', buyerId: null, priceCents: 42_000 }),
    );
  });

  test('whoever shows many cards reads which open offers end with that', async ({ people }) => {
    const { seller, card } = await addShop(people);
    const page = await seller.open('/inventory');
    await button(page, 'Select').click();
    await rowOf(page, card.player).getByRole('checkbox').check();
    await button(page, 'Publish 1').click();
    const ways = page.getByRole('dialog', { name: 'Publish 1 card' });
    const theyEnd = ways.getByText(/^Open offers .+ end\.$/);
    await expect(theyEnd).toHaveCount(0);
    await ways.getByRole('radio', { name: /^At my next show/ }).check();
    await expect(theyEnd).toHaveText('Open offers to buy them online end.');
    await ways.getByRole('radio', { name: /^Coming soon/ }).check();
    await expect(theyEnd).toHaveText('Open offers for them end.');
  });

  test('a card that was paid for online and is sold at the table: the seller reads that the money goes back', async ({
    people,
  }) => {
    const { seller, card } = await addShop(people);
    const jordan = await people.addBuyer();
    const page = await seller.open('/inventory');
    await expect(rowOf(page, card.player)).toBeVisible();
    await paymentIs(seller, await buyOnline(jordan, seller, card.id), 'paid');
    await sell(page, card.player);
    await yes(page, 'Yes, sold for $420').click();
    await button(page, 'Yes, sold at the booth').click();
    await expect(
      sheet(page).getByText('Jordan Lee had paid for it online, and gets all the money back.'),
    ).toBeVisible(SOON);
    await expect(sheet(page).getByText('had it on hold')).toBeHidden();
  });

  test('a price that was raised for a bid lets the seller take it, and a sale that is cancelled brings the card back', async ({
    people,
    world,
  }) => {
    const { seller, card } = await addShop(people);
    const bidder = await people.addBuyer();
    const { card: product } = await seller.ask('GET /v1/items/{itemId}', {
      path: { itemId: card.id },
    });
    const { paymentMethods } = await bidder.ask('GET /v1/me/payment-methods');
    await bidder.ask('POST /v1/bids', {
      body: {
        cardId: product?.id ?? '',
        slab: { grader: 'PSA', grade: '10' },
        amountCents: 40_000,
        clientId: crypto.randomUUID(),
        isAnonymous: false,
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    // Others only see a bid from the next full hour on.
    await world.query(
      `update app.bids set created_at = created_at - interval '2 hours' where buyer_id = $1`,
      [bidder.id],
    );
    const { version } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: card.id } });
    await seller.ask('PATCH /v1/items/{itemId}', {
      path: { itemId: card.id },
      body: { version, priceCents: 30_000 },
    });
    const page = await seller.open('/inventory/bids');
    await expect(page.getByText('Raise it first.')).toBeVisible();
    await page
      .getByRole('main')
      .getByRole('link', { name: /you ask \$300/ })
      .click();
    await page.getByLabel('Asking price').fill('450');
    await button(page, 'Save').click();
    await expect(page.getByText('Saved.')).toBeVisible();
    await page.goBack();
    await button(page, 'Sell for $400').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Sell for $400' }).click();
    await expect(page.getByText(/^Paid\. Send it by /)).toBeVisible(SOON);
    await button(page, 'Cancel the sale').click();
    await button(page, 'Cancel it').click();
    await expect(page.getByText(/You cancelled it\.$/)).toBeVisible(SOON);
    await page.goBack(); // a sale can have a bar in place of the tabs
    await page.getByRole('link', { name: 'Inventory' }).click();
    await expect(rowOf(page, card.player)).toContainText('Only my shop');
  });
});
