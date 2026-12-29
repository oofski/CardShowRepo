import { randomInt } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Locator, Page } from '@playwright/test';

import type { Entry, SaleEntry } from '../../apps/web/src/offline/entries.ts';
import {
  check,
  cutConnection,
  expect as hasty,
  loseAnswer,
  type Person,
  refuse,
  reopen,
  restoreConnection,
  takePicture,
  test,
} from './person.ts';
import {
  keepOn,
  photoOf,
  readEntries,
  readStore,
  saleOf,
  slabOf,
  takePhoto,
} from '../../apps/web/test/stock-waiting.ts';
import { BUILT_APP } from './web.ts';

// Many of them open a page after the other, on two phones, and what waits goes out in several tries. A machine that has
// much else to do does not get through that in a minute.
test.describe.configure({ timeout: 120_000 });
/** For the same reason: a page asks several things one after the other before it shows something. */
const expect = hasty.configure({ timeout: 15_000 });
const SOLD = 'POST /v1/items/{itemId}/mark-sold';
/** What waits goes out one after the other, and after a try that failed the next one comes only after five seconds. */
const SOON = { timeout: 25_000 };
/** What a card has cost. So many digits that no id, time or number on the phone has them by chance. */
const COST = 87_654_321;
const rowOf = (page: Page, text: string) => page.getByRole('listitem').filter({ hasText: text });
const sell = (page: Page, player: string) =>
  rowOf(page, player).getByRole('button', { name: /^Sold/ }).click();
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Sold', exact: true });
const hasWorker = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
/** The app and the cards are on the disk, so from now on the phone needs no connection. The page shows them before that. */
async function isKept(page: Page): Promise<void> {
  await hasWorker(page);
  await expect.poll(() => dump(page), SOON).toContain(':copy"');
}
/** The app waits for some seconds after each failure. They pass at once, for a page that was opened with a clock of ours. */
const pass = (page: Page, isThere: () => Promise<void>) =>
  expect(async () => {
    await page.clock.fastForward(2_500);
    await isThere();
  }).toPass();
/** A phone whose clock stands still when the test wants it. */
async function openWithClock(seller: Person, path: string): Promise<Page> {
  const page = await seller.open(path);
  await page.clock.install();
  await page.reload();
  return page;
}
/**
 * Says that it is sold, and waits for the answer. The sheet does that for three seconds, and a machine can be slower. So
 * the clock of the phone, see openWithClock(), goes on in small steps only.
 */
async function sellNow(page: Page, yes: Locator, isThere: Locator): Promise<void> {
  await expect(yes).toBeEnabled();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 10_000);
  await yes.dblclick(); // the finger is in a hurry, and the second tap must do nothing
  await expect(async () => {
    await page.clock.runFor(10);
    await expect(isThere).toBeVisible({ timeout: 100 });
  }).toPass();
  await page.clock.resume();
}
/**
 * Whether everything of this phone has arrived. The badge at the top does not tell that: it says nothing about what
 * waits for less than three seconds. An app leaves out what only a newer one knows.
 */
const isAllSent = async (page: Page) =>
  (await readEntries(page)).every(
    ({ kind, state }) => state === 'done' || !['add', 'photo', 'sale'].includes(kind),
  );
/** How often this phone has asked for something. */
function count(page: Page, method: string, path: RegExp): () => number {
  let asked = 0;
  page.context().on('request', (request) => {
    if (request.method() === method && path.test(new URL(request.url()).pathname)) asked += 1;
  });
  return () => asked;
}
const salesOf = (world: { query: Query }, itemId: string) =>
  world.query(
    `select price_cents as "priceCents", show_id as "showId", sold_by as "soldBy",
       buyer_id as "buyerId", sold_at as "soldAt", state, channel
     from app.sales where item_id = $1 order by created_at`,
    [itemId],
  );
type Query = (sql: string, values?: unknown[]) => Promise<Record<string, unknown>[]>;
/** Everything that this phone knows: both databases and the small things. */
const dump = async (page: Page) =>
  JSON.stringify([
    await readStore(page, 'waiting', 'entries'),
    await readStore(page, 'copy', 'items'),
    await page.evaluate(() => Object.entries(localStorage)),
  ]);

test('shows and takes down many, with the reason for each that was refused', async ({ people }) => {
  const seller = await people.addSeller({ table: '214' });
  const [first, second] = [
    await people.addItem(seller, { visibility: 'private', hasPhoto: true }),
    await people.addItem(seller, { visibility: 'private', priceCents: 115_000 }),
  ];
  await seller.ask('POST /v1/items', {
    body: { sellerId: seller.sellerId, slab: { grader: 'PSA', certNumber: '55667788' } },
  });
  const page = await seller.open('/inventory');
  await expect(rowOf(page, first.player)).toContainText('$420');
  await expect(rowOf(page, second.player)).toContainText('$1,150');
  await expect(page.getByText('0 of 50 cards published')).toBeVisible();
  await takePicture(page, 'inventory');
  await page.getByRole('button', { name: 'Without a name (1)' }).click();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
  expect(page.url()).toContain('/inventory?show=unnamed');
  await page.getByRole('button', { name: 'All', exact: true }).click();

  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: 'Select all 3' }).click();
  await check(page);
  await page.getByRole('button', { name: 'Publish 3', exact: true }).click();
  const ways = page.getByRole('dialog', { name: 'Publish 3 cards' });
  await expect(ways.getByText('Table 214 at Card Show')).toBeVisible();
  await check(page);
  await ways.getByRole('button', { name: 'Publish 3 cards' }).click();
  const outcome = page.getByRole('dialog', { name: '2 published, 1 not' });
  await expect(outcome.getByText('2 are published now.')).toBeVisible();
  await expect(outcome.getByText('First say which card this is, and its grade.')).toBeVisible();
  await expect(outcome.getByRole('link', { name: /PSA 55667788.*Name the card/ })).toBeVisible();
  await check(page);
  await outcome.getByRole('button', { name: 'All right' }).click();
  await expect(rowOf(page, first.player)).toContainText('For sale');
  await expect(rowOf(page, 'PSA 55667788')).toContainText('Only my shop');
  await expect(page.getByText('2 of 50 cards published')).toBeVisible();

  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await rowOf(page, first.player).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Take down' }).click();
  await page.getByRole('button', { name: 'Take them down' }).click();
  await expect(rowOf(page, first.player)).toContainText('Only my shop');
  await expect(rowOf(page, second.player)).toContainText('For sale');
  const { items } = await seller.ask('GET /v1/items', { query: { visibility: 'live' } });
  expect(items.map(({ id }) => id)).toEqual([second.id]);
});

test.describe('on a phone without a service worker', () => {
  // It comes a moment after the page, and behind one Safari does not show a test what a page asks for.
  test.use({ serviceWorkers: 'block' });
  test('a sale takes two taps, goes out once, and is "sold" only when the API says so @iphone', async ({
    people,
    world,
  }) => {
    const seller = await people.addSeller();
    const card = await people.addItem(seller);
    const page = await openWithClock(seller, '/inventory');
    await expect(page.getByText('1 of 50 cards published')).toBeVisible();
    const sales = count(page, 'POST', /mark-sold$/);
    await sell(page, card.player);
    await expect(sheet(page).getByText('This cannot be taken back.')).toBeVisible();
    await sheet(page).getByLabel('Sold for').fill('400');
    const yes = sheet(page).getByRole('button', { name: 'Yes, sold for $400' });
    await expect(yes).toBeEnabled();
    expect(sales()).toBe(0);
    const from = Date.now();
    await sellNow(page, yes, page.getByText('Sold for $400.'));
    await expect(rowOf(page, card.player)).toBeHidden();
    await expect(page.getByText('0 of 50 cards published')).toBeVisible();
    expect(sales()).toBe(1);
    const [sale, ...others] = await salesOf(world, card.id);
    expect(others).toEqual([]);
    expect(sale).toMatchObject({
      priceCents: 40_000,
      showId: seller.showId,
      soldBy: seller.id,
      buyerId: null,
      channel: 'booth',
    });
    expect(Math.abs(Number(sale?.['soldAt']) - from)).toBeLessThan(30_000);
  });
});

test('what goes out at once flashes no badge, and what takes longer gets one', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const [quick, slow] = [await people.addItem(seller), await people.addItem(seller)];
  const page = await openWithClock(seller, '/inventory');
  const badge = page.getByRole('link', { name: '1 waiting' });
  const yes = sheet(page).getByRole('button', { name: /^Yes, sold/ });
  await expect(rowOf(page, slow.player)).toBeVisible();
  await page.evaluate(() => {
    const look = () => {
      if (document.querySelector('.badge.unsent')) document.body.dataset['flash'] = 'seen';
    };
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
  });
  await sell(page, quick.player);
  await sellNow(page, yes, page.getByText('Sold for $420.'));
  await expect(rowOf(page, quick.player)).toBeHidden();
  expect(await page.evaluate(() => document.body.dataset['flash'])).toBeUndefined();

  const { promise: isAllowed, resolve: allow } = Promise.withResolvers<void>();
  await page.route(/mark-sold$/, async (route) => {
    await isAllowed;
    await route.continue();
  });
  await sell(page, slow.player);
  await expect(yes).toBeEnabled();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 10_000);
  const isAsked = page.waitForRequest(/mark-sold$/);
  await yes.click();
  await isAsked;
  await page.clock.runFor(2_000);
  await expect(badge).toBeHidden();
  await page.clock.runFor(1_500);
  await expect(badge).toBeVisible();
  await page.clock.resume();
  allow();
  await expect(badge).toBeHidden(SOON);
});

for (const isOffline of [false, true]) {
  const where = isOffline ? ', also without a connection' : '';
  test(`the buyer who had it on hold comes first, with their price${where}`, async ({
    people,
    world,
  }) => {
    const seller = await people.addSeller();
    const card = await people.addItem(seller);
    const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
    await hold(seller, buyer, card.id);
    const page = await openWithClock(seller, '/inventory');
    await expect(rowOf(page, card.player)).toContainText('On hold');
    if (isOffline) {
      await isKept(page);
      await cutConnection(page);
    }
    await sell(page, card.player);
    await expect(sheet(page).getByRole('radio', { name: /Jordan Lee/ })).toBeChecked();
    await check(page);
    const yes = sheet(page).getByRole('button', { name: 'Yes, sold for $380' });
    await sellNow(page, yes, page.getByText(isOffline ? 'Saved on this phone' : 'Sold for $380.'));
    if (isOffline) await restoreConnection(page);
    await expect.poll(async () => (await salesOf(world, card.id)).length, SOON).toBe(1);
    const [sale] = await salesOf(world, card.id);
    expect(sale).toMatchObject({ buyerId: buyer.id, priceCents: 38_000 });
  });
}

/** The buyer has offered $380 at the table, and the seller has said yes. */
async function hold(seller: Person, buyer: Person, itemId: string): Promise<void> {
  const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId },
    body: { channel: 'booth', amountCents: 38_000 },
  });
  await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: offer.id } });
}

test('a day without a connection: cards, photos and sales are kept, corrected, and arrive once', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const [old, other] = [await people.addItem(seller), await people.addItem(seller)];
  const first = await seller.open('/inventory');
  await expect(rowOf(first, old.player)).toBeVisible();
  await isKept(first);
  await cutConnection(first);
  let page = await reopen(first); // from the files on the phone
  await expect(rowOf(page, old.player)).toBeVisible();

  // Looking through the cards works, also with words in another order.
  const search = page.getByRole('searchbox', { name: 'Search your cards' });
  await search.fill(`prizm ${other.player.toUpperCase()}`);
  await expect(rowOf(page, old.player)).toBeHidden();
  await expect(rowOf(page, other.player)).toBeVisible();
  await search.fill('');

  await sell(page, old.player);
  await sheet(page).getByRole('button', { name: 'Yes, sold for $420' }).click();
  await expect(
    page.getByText('Saved on this phone. It is sent when there is a connection.'),
  ).toBeVisible();
  await expect(rowOf(page, old.player)).toContainText('Sold, waiting');
  const cards = [slabOf(seller, { costCents: 30_000 }), slabOf(seller), slabOf(seller)];
  const photo = await takePhoto();
  await keepOn(page, cards);
  await keepOn(
    page,
    cards
      .slice(0, 2)
      .flatMap(({ id }) =>
        (['front', 'back'] as const).map((side) =>
          photoOf(seller, { addId: id }, side, photo.length),
        ),
      ),
    photo,
  );
  // Sold before the API has ever heard of it.
  await sell(page, cards[2]?.title ?? '');
  await sheet(page)
    .getByRole('button', { name: /^Yes, sold/ })
    .click();
  await expect(page.getByRole('link', { name: '9 waiting' })).toBeVisible();

  await page.context().clock.install();
  page = await reopen(page);
  await page.getByRole('link', { name: '9 waiting' }).click();
  const row = rowOf(page, old.player);
  await expect(row).toContainText('Sold for $420');
  await check(page);
  await takePicture(page, 'waiting');
  await row.getByRole('button', { name: 'Change' }).click();
  await page.getByLabel('Sold for').fill('390');
  await check(page);
  await page.getByRole('button', { name: 'Yes, sold for $390' }).click();
  await expect(row).toContainText('Sold for $390');
  expect((await readEntries(page)).some(({ isUnclear }) => isUnclear)).toBe(false);

  await loseAnswer(page, 'POST /v1/items');
  // The file arrives, and nobody hears of it.
  let isLost = false;
  await page.context().route(`${world.storageUrl}/object/upload/**`, async (route) => {
    if (isLost || route.request().method() !== 'PUT') return route.fallback();
    isLost = true;
    await route.fetch();
    return route.abort();
  });
  await restoreConnection(page);
  await pass(page, async () => expect(await isAllSent(page)).toBe(true));
  await expect(page.getByRole('heading', { name: 'Sent today' })).toBeVisible();

  const { items } = await seller.ask('GET /v1/items', { query: { sellerId: seller.sellerId } });
  const mine = cards.map(({ title }) =>
    items.filter(({ slab }) => `PSA ${slab?.certNumber}` === title),
  );
  expect(mine.map((found) => found.length)).toEqual([1, 1, 1]);
  expect(mine.flat().map(({ visibility }) => visibility)).toEqual([
    'private',
    'private',
    'private',
  ]);
  expect(mine[0]?.[0]).toMatchObject({ priceCents: 42_000, costCents: 30_000 });
  // Four photos were taken, and four have arrived.
  const photos = await world.query(
    `select p.kind, p.status from app.item_photos p join app.items i on i.id = p.item_id
       where i.seller_id = $1 and p.status <> 'waiting'`,
    [seller.sellerId],
  );
  expect(photos).toHaveLength(4);
  expect(await readStore(page, 'waiting', 'files')).toEqual([]);
  expect(await salesOf(world, old.id)).toMatchObject([{ priceCents: 39_000 }]);
  expect(await salesOf(world, mine[2]?.[0]?.id ?? '')).toMatchObject([{ priceCents: 42_000 }]);
});

test('two members of staff sell the same card without a connection: one counts, and the other is asked', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const [card, second] = [await people.addItem(seller), await people.addItem(seller)];
  const [mine, theirs] = [await seller.open('/inventory'), await staff.open('/inventory')];
  for (const [page, price] of [
    [mine, '400'],
    [theirs, '415'],
  ] as const) {
    await expect(rowOf(page, card.player)).toBeVisible();
    await isKept(page);
    await cutConnection(page);
    await sell(page, card.player);
    await sheet(page).getByLabel('Sold for').fill(price);
    await sheet(page)
      .getByRole('button', { name: `Yes, sold for $${price}` })
      .click();
    await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();
  }
  await restoreConnection(mine);
  await expect.poll(() => isAllSent(mine), SOON).toBe(true);
  await restoreConnection(theirs);
  await theirs.getByRole('link', { name: '1 needs you' }).click();
  await expect(
    theirs.getByText(
      new RegExp(`Already sold by @${seller.handle} at .+ for \\$400\\. You: \\$415`),
    ),
  ).toBeVisible();
  await check(theirs);
  await takePicture(theirs, 'needs-you');
  expect(await salesOf(world, card.id)).toMatchObject([{ priceCents: 40_000, soldBy: seller.id }]);

  const [before] = (await readEntries(theirs)) as SaleEntry[];
  await theirs.getByRole('button', { name: 'It was another card' }).click();
  const pick = theirs.getByRole('dialog', { name: 'Which card was it?' });
  await check(theirs);
  await pick.getByRole('searchbox').fill(second.player);
  await pick.getByRole('button', { name: new RegExp(second.player) }).click();
  await expect(sheet(theirs)).toContainText(second.player);
  await sheet(theirs).getByRole('button', { name: 'Yes, sold for $415' }).click();
  await expect(theirs.getByText('Sent today')).toBeVisible(SOON);
  expect(await salesOf(world, second.id)).toMatchObject([
    { priceCents: 41_500, soldBy: staff.id, soldAt: new Date(before?.body.soldAt ?? 0) },
  ]);
  expect(await salesOf(world, card.id)).toHaveLength(1);
});

test('somebody had it on hold: the seller reads it long after the sheet is closed, until they tap it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
  let page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await isKept(page);
  await cutConnection(page);
  await sell(page, card.player);
  await sheet(page)
    .getByRole('button', { name: /^Yes, sold/ })
    .click();
  await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();
  await hold(seller, buyer, card.id); // meanwhile, on another phone
  await restoreConnection(page);
  await expect(page.getByRole('link', { name: '1 needs you' })).toBeVisible(SOON);
  page = await reopen(page);
  await page.getByRole('link', { name: '1 needs you' }).click();
  await expect(page.getByText('Jordan Lee had it on hold.')).toBeVisible();
  await check(page);
  await page.getByRole('button', { name: 'Write to Jordan Lee' }).click();
  await expect(page).toHaveURL(/\/deals\/messages\/[\w-]{36}$/);
  await expect(page.getByRole('link', { name: '1 needs you' })).toBeHidden();
});

test('sold with the sheet open: it says at once who had the card on hold', async ({ people }) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  await hold(seller, await people.addPerson({ displayName: 'Jordan Lee' }), card.id);
  const page = await openWithClock(seller, '/inventory');
  await sell(page, card.player);
  await sheet(page).getByRole('radio', { name: 'Somebody else' }).check();
  const yes = sheet(page).getByRole('button', { name: 'Yes, sold for $420' });
  await sellNow(page, yes, sheet(page).getByText('Sold for $420.'));
  await expect(sheet(page).getByText('Jordan Lee had it on hold.')).toBeVisible();
  await check(page);
  await sheet(page).getByRole('button', { name: 'All right' }).click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByRole('link', { name: '1 needs you' })).toBeHidden();
});

test('the next person on this phone sees and sends nothing of what waits, and the first one does', async ({
  people,
  world,
}) => {
  const [first, next] = [await people.addSeller(), await people.addSeller()];
  const card = await people.addItem(first, { costCents: COST });
  const page = await first.open('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await isKept(page);
  expect(await dump(page)).toContain(String(COST));
  await cutConnection(page);
  await sell(page, card.player);
  await sheet(page)
    .getByRole('button', { name: /^Yes, sold/ })
    .click();
  await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();

  const sales = count(page, 'POST', /mark-sold$/);
  const signIn = async (person: Person) => {
    const session = JSON.stringify(await person.signIn());
    await page.evaluate((text) => localStorage.setItem('session', text), session);
  };
  // Somebody without a shop, so nothing takes the place of the cards. They are deleted.
  await signIn(await people.addPerson());
  await restoreConnection(page);
  await page.goto('/cards');
  await expect.poll(() => readStore(page, 'copy', 'items')).toEqual([]);
  expect(await dump(page)).not.toContain(String(COST));
  await signIn(next);
  await page.goto('/inventory');
  await expect(page.getByText('Nothing here yet.')).toBeVisible();
  expect(JSON.stringify(await readStore(page, 'copy', 'items'))).not.toContain(card.player);
  await page.goto('/waiting');
  await expect(page.getByText('Something of another person waits on this phone.')).toBeVisible();
  await expect(page.getByText('Nothing of yours waits.')).toBeVisible();
  await expect(page.getByText('Everything on this phone is sent.')).toBeHidden();
  await expect(page.locator('body')).not.toContainText(card.player);
  expect(sales()).toBe(0);
  expect(await salesOf(world, card.id)).toEqual([]);

  await signIn(first);
  await page.goto('/waiting');
  await expect(page.getByText('Sent today')).toBeVisible(SOON);
  expect(await salesOf(world, card.id)).toMatchObject([{ soldBy: first.id, priceCents: 42_000 }]);
});

test('what a card has cost is in no list, and nowhere on the phone of the staff', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const card = await people.addItem(seller, { costCents: COST });
  const mine = await seller.open('/inventory');
  await expect(rowOf(mine, card.player)).toBeVisible();
  await expect.poll(() => dump(mine)).toContain(String(COST)); // for the page of the card
  expect(await mine.content()).not.toMatch(/876,?543\.21|87654321/);

  const theirs = await staff.open('/inventory');
  await expect(rowOf(theirs, card.player)).toBeVisible();
  await expect(theirs.getByText(/cards published/)).toBeHidden();
  await expect.poll(() => dump(theirs)).toContain(card.player);
  expect(await dump(theirs)).not.toContain(String(COST));
});

test('a tab that the phone has put to sleep holds up nobody, and a closed one neither', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const [card, second] = [await people.addItem(seller), await people.addItem(seller)];
  const asleep = await seller.open('/waiting');
  await expect(asleep.getByText('Nothing waits.')).toBeVisible();
  // Its request hangs, and with it the lock. No other tab may send meanwhile.
  let isHanging = false;
  await asleep.route('**/mark-sold', async (route) => {
    isHanging = true;
    await route.fetch().catch(() => {}); // the API gets it, and the answer never comes
  });
  await keepOn(asleep, [saleOf(seller, { itemId: card.id })]);
  await expect.poll(() => isHanging, SOON).toBe(true);
  const devtools = await asleep.context().newCDPSession(asleep);
  await devtools.send('Page.setWebLifecycleState', { state: 'frozen' });

  const awake = await asleep.context().newPage();
  await awake.clock.install();
  await awake.goto('/waiting');
  await expect(awake.getByText('Perhaps saved already.')).toBeVisible();
  await keepOn(awake, [saleOf(seller, { itemId: second.id })]);
  await expect(awake.getByRole('link', { name: '2 waiting' })).toBeVisible();
  await expect
    .poll(() => awake.evaluate(async () => (await navigator.locks.query()).pending?.length))
    .toBe(1);
  await awake.clock.fastForward(31_000);
  await expect(awake.getByText('Sent today')).toBeVisible(SOON);
  await expect.poll(() => isAllSent(awake), SOON).toBe(true);

  await devtools.send('Page.setWebLifecycleState', { state: 'active' });
  await expect(asleep.getByText('Sent today')).toBeVisible();
  for (const { id } of [card, second]) expect(await salesOf(world, id)).toHaveLength(1);
  expect((await readEntries(awake)).map(({ state }) => state)).toEqual(['done', 'done']);

  // Closed in the middle of it: the browser gives the lock back.
  const third = await people.addItem(seller);
  isHanging = false;
  await asleep.bringToFront();
  await keepOn(asleep, [saleOf(seller, { itemId: third.id })]);
  await expect
    .poll(async () => isHanging || (await salesOf(world, third.id)).length > 0, SOON)
    .toBe(true);
  await asleep.close();
  await expect.poll(async () => (await salesOf(world, third.id)).length, SOON).toBe(1);
  await expect
    .poll(async () => (await readEntries(awake)).every(({ state }) => state === 'done'), SOON)
    .toBe(true);
});

test('a sale goes out, also when the part of the app that sends arrives late', async ({
  people,
  page,
  world,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  // A phone that has none of the files yet, and no service worker that would keep them.
  await page.addInitScript(
    (session) => {
      localStorage.setItem('session', session);
      Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => undefined });
    },
    JSON.stringify(await seller.signIn()),
  );
  const folder = join(BUILT_APP, '.next/static/chunks');
  const names = (await readdir(folder)).filter((name) => name.endsWith('.js'));
  const texts = await Promise.all(names.map((name) => readFile(join(folder, name), 'utf8')));
  const files = names.filter((_, at) => texts[at]?.includes('waiting-photos')); // the name of its lock
  let lost = 0;
  const isFile = ({ pathname }: URL) => files.some((name) => pathname.endsWith(name));
  await page.route(isFile, (route) => {
    lost += 1;
    return route.abort();
  });
  await page.clock.install();
  await page.goto('/cards');
  await keepOn(page, [saleOf(seller, { itemId: card.id })]);
  await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();
  await pass(page, async () => expect(lost).toBeGreaterThan(2)); // more often than the pages that need it too
  expect(await salesOf(world, card.id)).toEqual([]);
  await page.unroute(isFile);
  await pass(page, async () => expect(await salesOf(world, card.id)).toHaveLength(1));
});

test('the app of last week and the one of next week read the same database', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/cards');
  await hasWorker(page);
  await cutConnection(page);
  // Without any of the fields that came later.
  const { id, userId, sellerId, madeAt, body } = saleOf(seller, { itemId: card.id });
  const old = { id, userId, sellerId, madeAt, title: 'Old', kind: 'sale', body };
  const waits = { state: 'waiting', isUnclear: false, tries: 0, item: { itemId: card.id } };
  const newer = [
    { ...slabOf(seller), title: 'With a new field', howFast: 9 },
    { ...slabOf(seller), title: 'A new kind', kind: 'trade' },
  ];
  await keepOn(page, [{ ...old, ...waits } as Entry, ...(newer as Entry[])]);
  const again = await reopen(page);
  await expect(again.getByRole('link', { name: '2 waiting' })).toBeVisible();
  await restoreConnection(again);
  await expect.poll(() => isAllSent(again), SOON).toBe(true);
  expect(await salesOf(world, card.id)).toMatchObject([{ priceCents: 38_000 }]);
  const left = await readEntries(again);
  expect(left).toContainEqual(expect.objectContaining({ howFast: 9, state: 'done' }));
  expect(left).toContainEqual(newer[1]); // untouched, for the app that knows it
  const databases = await again.evaluate(() => indexedDB.databases());
  expect(databases).toContainEqual({ name: 'waiting', version: 1 });
});

test('a phone that cannot keep a sale says so at once, and nothing is pretended', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/inventory');
  const sales = count(page, 'POST', /mark-sold$/);
  await sell(page, card.player);
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('Full', 'QuotaExceededError');
    };
  });
  const yes = sheet(page).getByRole('button', { name: 'Yes, sold for $420' });
  await yes.click();
  await expect(sheet(page).getByText('This phone could not keep it.')).toBeVisible();
  await expect(sheet(page).getByText('This phone cannot keep anything new.')).toBeVisible();
  await check(page);
  await expect(page.getByText('Saved on this phone')).toBeHidden();
  expect(sales()).toBe(0);
  expect(await salesOf(world, card.id)).toEqual([]);
  await expect(yes).toBeEnabled(); // for another try
});

test('what the API does not take has a question and a way out', async ({ people, world }) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const known = await people.addItem(seller);
  const { card } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: known.id } });
  const gone = await people.addItem(seller, { visibility: 'private' });
  const page = await staff.open('/inventory');
  await expect(rowOf(page, gone.player)).toBeVisible();
  await isKept(page);
  await cutConnection(page);
  await sell(page, gone.player);
  await sheet(page)
    .getByRole('button', { name: /^Yes, sold/ })
    .click();
  await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();
  const costly = slabOf(staff, { costCents: 1_000 });
  const { sport, brand, year, setName, cardNumber, parallel } = card ?? EMPTY;
  const typed = { sport, brand, year, setName, cardNumber, parallel, player: 'Sam Okafor' };
  const conflict = { ...slabOf(staff, { card: typed, slab: null }), title: 'Another player' };
  await keepOn(page, [costly, conflict]);
  await seller.ask('DELETE /v1/items/{itemId}', { path: { itemId: gone.id } });
  await page.goto('/waiting');
  await restoreConnection(page);
  await expect(page.getByRole('link', { name: '3 need you' })).toBeVisible(SOON);
  await check(page);

  const cost = rowOf(page, costly.title);
  await expect(cost).toContainText('Only the owner can save what a card cost.');
  await cost.getByRole('button', { name: 'Save it without' }).click();
  await expect(page.getByRole('link', { name: '2 need you' })).toBeVisible(SOON);

  const other = rowOf(page, 'Another player');
  await expect(other).toContainText(`The catalog has ${known.player} under this number.`);
  await other.getByRole('button', { name: 'No, change it' }).click();
  const form = page.getByRole('dialog', { name: 'Change the card' });
  await check(page);
  await form.getByLabel('Variation').fill('Image Variation');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('link', { name: '1 needs you' })).toBeVisible();

  const sale = rowOf(page, gone.player);
  await expect(sale).toContainText('This card was deleted. Add it again and save the sale?');
  await sale.getByRole('button', { name: 'Add it again' }).click();
  await expect.poll(() => isAllSent(page), SOON).toBe(true);
  await expect(page.getByRole('link', { name: / you$| waiting$/ })).toBeHidden();
  const sold = await world.query(
    `select c.player, s.price_cents as price from app.sales s
       join app.items i on i.id = s.item_id join app.cards c on c.id = i.card_id
       where s.seller_id = $1`,
    [seller.sellerId],
  );
  expect(sold).toEqual([{ player: gone.player, price: 42_000 }]);
  const { items } = await seller.ask('GET /v1/items', { query: { isSold: 'false' } });
  expect(new Set(items.map((item) => item.card?.player ?? item.slab?.certNumber))).toEqual(
    new Set([known.player, 'Sam Okafor', costly.body.slab?.certNumber]),
  );
  expect(items).toHaveLength(3);
});
const EMPTY = {
  sport: 'golf',
  brand: '',
  year: '',
  setName: '',
  cardNumber: '',
  parallel: '',
} as const;

test('a box that was scanned without a connection gets its name, and nothing guesses it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const digits = `07${randomInt(1e8, 1e9)}`;
  const sum = Array.from(digits).reduce(
    (all, digit, at) => all + Number(digit) * (at % 2 ? 1 : 3),
    0,
  );
  const upc = `${digits}${(10 - (sum % 10)) % 10}`;
  const draft = { ...slabOf(seller, { slab: null }), title: `Box ${upc}`, state: 'draft', upc };
  const page = await seller.open('/waiting');
  await keepOn(page, [draft as Entry]);
  await expect(page.getByRole('link', { name: '1 needs you' })).toBeVisible();
  await page.getByRole('button', { name: 'Look for it' }).click();
  await expect(page.getByText('Nobody has added this box yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Write what it is' }).click();
  const form = page.getByRole('dialog', { name: 'Change the card' });
  await form.getByLabel('What kind of box?').selectOption('Hobby box');
  await form.getByLabel('Year').fill('2025');
  await form.getByLabel('Brand').fill('Topps');
  await form.getByLabel('Name').fill('Chrome');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByText('Please choose one.')).toBeVisible();
  await check(page);
  await form.getByLabel('Sport').selectOption('Baseball');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Sent today')).toBeVisible(SOON);

  // The next one is known by now.
  await keepOn(page, [{ ...draft, id: slabOf(seller).id } as Entry]);
  await page.getByRole('button', { name: 'Look for it' }).click();
  await expect(page.getByText('Is it this one? Topps Chrome, 2025 · Hobby box')).toBeVisible();
  await cutConnection(page);
  await page.getByRole('button', { name: 'Yes, that one' }).click();
  await page.getByRole('button', { name: 'Change' }).click();
  await form.getByLabel('Asking price').fill('99');
  await expect(form.getByLabel('Brand')).toBeHidden(); // nobody has to say again which box it is
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(rowOf(page, 'Topps Chrome').getByText('New box · $99')).toBeVisible();
  await restoreConnection(page);
  await expect.poll(() => isAllSent(page), SOON).toBe(true);
  const { items } = await seller.ask('GET /v1/items');
  expect(items.map((one) => [one.sealedProduct?.name, one.priceCents])).toEqual([
    ['Chrome', 9_900],
    ['Chrome', 42_000],
  ]);

  // Somebody has joined two boxes of the catalog meanwhile, and nobody knows the id of this one any more.
  const gone = slabOf(seller, { slab: null, sealedProductId: seller.id });
  await keepOn(page, [{ ...gone, title: 'An old box' }]);
  await rowOf(page, 'An old box').getByRole('button', { name: 'Change it' }).click();
  await expect(form.getByLabel('Asking price')).toHaveValue('420');
  await form.getByLabel('Sport').selectOption('Baseball');
  await form.getByLabel('What kind of box?').selectOption('Hobby box');
  await form.getByLabel('Year').fill('2025');
  await form.getByLabel('Brand').fill('Topps');
  await form.getByLabel('Name').fill('Heritage');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect.poll(() => isAllSent(page), SOON).toBe(true);
  await expect(page.getByRole('link', { name: / you$| waiting$/ })).toBeHidden();
  const [newest] = (await seller.ask('GET /v1/items')).items;
  expect(newest?.sealedProduct?.name).toBe('Heritage');
});

test('an error of ours that repeats: it holds up nobody, and is deleted only after a question', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const [card, second] = [await people.addItem(seller), await people.addItem(seller)];
  const page = await seller.open('/waiting');
  await page.clock.install();
  await page.reload();
  await expect(page.getByText('Nothing waits.')).toBeVisible();
  await page.route(`**/items/${card.id}/mark-sold`, (route) =>
    route.fulfill({
      status: 500,
      headers: { 'access-control-allow-origin': '*' },
      json: { error: { code: 'internal_error', message: 'x', requestId: 'req-7' } },
    }),
  );
  await keepOn(page, [
    saleOf(seller, { itemId: card.id }, { title: 'Broken' }),
    saleOf(seller, { itemId: second.id }, { title: 'Good' }),
  ]);
  await expect(page.getByText('Sent today')).toBeVisible(SOON);
  await pass(page, () => expect(rowOf(page, 'Broken')).toContainText('req-7', { timeout: 300 }));
  await expect(rowOf(page, 'Broken').getByRole('button', { name: 'Change it' })).toBeHidden();
  await page.context().grantPermissions(['clipboard-write']);
  await rowOf(page, 'Broken').getByRole('button', { name: 'Copy as text' }).click();
  await expect(page.getByRole('dialog', { name: 'Copied' })).toContainText('Sold for $380');
  await page.getByRole('button', { name: 'All right' }).click();
  await rowOf(page, 'Broken').getByRole('button', { name: 'Delete' }).click();
  const question = page.getByRole('dialog', { name: /It may have been saved\./ });
  await question.getByRole('button', { name: 'Keep it' }).click();
  await page.unroute(`**/items/${card.id}/mark-sold`);
  await rowOf(page, 'Broken').getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('link', { name: '1 needs you' })).toBeHidden();
  await expect.poll(async () => (await salesOf(world, card.id)).length, SOON).toBe(1);
});

test('too many at once: the page says when it goes on', async ({ people }) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/waiting');
  await expect(page.getByText('Nothing waits.')).toBeVisible();
  await refuse(page, SOLD, { status: 429, retryAfter: 180 });
  await keepOn(page, [saleOf(seller, { itemId: card.id })]);
  // Shortly before midnight that is on another day: Tue 12:01 AM.
  await expect(page.getByText(/It goes on at ([A-Z][a-z]{2} )?\d+:\d\d [AP]M\./)).toBeVisible(SOON);
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toBeVisible();
});

test('a copy that breaks the page at each start is loaded again, and what waits stays', async ({
  people,
  errors,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  let page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await expect.poll(() => dump(page)).toContain(':copy"');
  await keepOn(page, [{ ...slabOf(seller), title: 'Waits', state: 'stuck' } as Entry]);
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open('copy');
        request.onsuccess = () => {
          const work = request.result.transaction('items', 'readwrite');
          work
            .objectStore('items')
            .put({ id: 'broken', createdAt: '2026', saleState: 'available' });
          work.oncomplete = resolve;
        };
      }),
  );
  page = await reopen(page);
  for (let tries = 0; tries < 2; tries += 1) {
    await expect(page.getByRole('heading', { name: 'This page did not open.' })).toBeVisible();
    // The next page says the same as this one, so wait until it is there. A second tap does not count as another try.
    const isLoaded = page.waitForEvent('load');
    await page.getByRole('button', { name: 'Load again' }).dblclick();
    await isLoaded;
  }
  await expect(rowOf(page, card.player)).toBeVisible();
  await expect(page.getByRole('link', { name: '1 needs you' })).toBeVisible();
  expect(errors.splice(0).length).toBeGreaterThan(0);
});

/** The disk of this phone is slow: nothing is written into the copy of the cards before letGo(). */
async function keepBusy(page: Page): Promise<{ letGo: () => Promise<void> }> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const request = indexedDB.open('copy');
        request.onsuccess = () => {
          const store = request.result.transaction('items', 'readwrite').objectStore('items');
          const goOn = () => {
            if ('isFree' in globalThis) return;
            store.count().onsuccess = goOn;
            resolve();
          };
          goOn();
        };
      }),
  );
  return { letGo: () => page.evaluate(() => void Object.assign(globalThis, { isFree: true })) };
}

test('the list loads again by itself and by hand, and a card that is gone does not come back', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await page.clock.install();
  await page.reload();
  const scanned = slabOf(seller);
  await keepOn(page, [scanned]);
  await expect(rowOf(page, scanned.title)).toContainText('Only my shop', SOON);
  await isKept(page); // or it is loaded now, and not when it is old
  // On another phone, while this one lies on the table.
  const mine = await seller.ask('GET /v1/items');
  const { id: itemId = '' } =
    mine.items.find(({ slab }) => scanned.title.endsWith(`${slab?.certNumber}`)) ?? {};
  await seller.ask('DELETE /v1/items/{itemId}', { path: { itemId } });
  const later = await people.addItem(seller);
  const { letGo } = await keepBusy(page);
  await page.clock.fastForward(11 * 60_000);
  await expect(rowOf(page, later.player)).toBeVisible();
  await expect(rowOf(page, scanned.title)).toBeHidden();
  await expect(page.getByText('2 of 50 cards published')).toBeVisible();

  await seller.ask('DELETE /v1/items/{itemId}', { path: { itemId: card.id } });
  await page.getByRole('button', { name: 'Load again' }).click(); // the disk is not ready with the one before
  await expect(rowOf(page, card.player)).toBeHidden();
  await letGo();
  await expect.poll(() => dump(page)).not.toContain(card.player);
  await expect(page.getByText(/^Unsold cards/)).toHaveText('Unsold cards 1');
  await expect(page.getByText('1 of 50 cards published')).toBeVisible();
});

test('somebody types while the offers are on their way: what they type stays, and nobody is chosen for them', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await page.clock.install();
  await page.reload();
  // The app knows an answer from before.
  await sell(page, card.player);
  await expect(sheet(page).getByRole('button', { name: 'Yes, sold for $420' })).toBeEnabled();
  await sheet(page).getByRole('button', { name: 'No' }).click();
  await hold(seller, await people.addPerson({ displayName: 'Jordan Lee' }), card.id);
  const slow = Promise.withResolvers<void>();
  await page.route('**/v1/deals?*as=seller*', async (route) => {
    await slow.promise;
    return route.fallback();
  });
  await page.clock.pauseAt(Date.now() + 60_000); // the sheet waits for two seconds, and a machine can be slow
  await sell(page, card.player);
  const field = sheet(page).getByLabel('Sold for');
  await field.fill('');
  await field.pressSequentially('3');
  slow.resolve();
  const jordan = sheet(page).getByRole('radio', { name: /Jordan Lee/ });
  await expect(async () => {
    await page.clock.runFor(10);
    await expect(jordan).toBeVisible({ timeout: 100 });
  }).toPass();
  await expect(field).toBeFocused();
  await page.keyboard.type('50');
  await expect(field).toHaveValue('350');
  const yes = sheet(page).getByRole('button', { name: 'Yes, sold for $350' });
  await expect(jordan).not.toBeChecked();
  await expect(yes).toBeDisabled();
  await page.clock.resume();
  await check(page);
  await sheet(page).getByRole('radio', { name: 'Somebody else' }).check();
  await expect(field).toHaveValue('350');
  await jordan.check();
  await expect(field).toHaveValue('350');
  await sheet(page).getByRole('radio', { name: 'Somebody else' }).check();
  await sellNow(page, yes, sheet(page).getByText('Sold for $350.'));
  expect(await salesOf(world, card.id)).toMatchObject([{ priceCents: 35_000, buyerId: null }]);
});

test('a hold that has ended is no hold any more, also without a connection', async ({ people }) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  await hold(seller, await people.addPerson({ displayName: 'Jordan Lee' }), card.id);
  const page = await seller.open('/inventory');
  await page.clock.install();
  await page.reload();
  await expect(rowOf(page, card.player)).toContainText('On hold');
  await cutConnection(page);
  await page.clock.fastForward(3 * 60 * 60_000);
  await expect(rowOf(page, card.player)).toContainText('For sale');
  await sell(page, card.player);
  await expect(sheet(page).getByRole('button', { name: 'Yes, sold for $420' })).toBeEnabled();
  await expect(sheet(page).getByRole('radio')).toHaveCount(0);
});

test('the same card in two tabs: the second one says that it is sold', async ({ people }) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/inventory');
  const second = await page.context().newPage();
  await second.goto('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await expect(rowOf(second, card.player)).toBeVisible();
  await cutConnection(page);
  await sell(page, card.player);
  await sell(second, card.player);
  await sheet(second).getByRole('button', { name: 'Yes, sold for $420' }).click();
  await expect(
    sheet(page).getByText('You have sold it already on this phone, for $420.'),
  ).toBeVisible();
  await expect(sheet(page).getByRole('button', { name: /^Yes/ })).toBeHidden();
  await check(page);
});

test('somebody who was taken out of the team reads what to do with what they have not sent', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const card = await people.addItem(seller);
  let page = await staff.open('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await isKept(page);
  await cutConnection(page);
  await sell(page, card.player);
  await sheet(page)
    .getByRole('button', { name: /^Yes, sold/ })
    .click();
  const scanned = slabOf(staff);
  await keepOn(page, [scanned]);
  await expect(page.getByRole('link', { name: '2 waiting' })).toBeVisible();
  await world.query('delete from app.seller_members where user_id = $1', [staff.id]);
  await restoreConnection(page);
  await expect(page.getByRole('link', { name: '2 need you' })).toBeVisible(SOON);
  // Nothing of the shop stays, but what only this phone knows.
  await expect.poll(() => readStore(page, 'copy', 'items')).toEqual([]);
  expect(await dump(page)).not.toContain(':copy"');

  page = await reopen(page);
  await page.getByRole('link', { name: '2 need you' }).click();
  await expect(page).toHaveURL(/\/waiting$/);
  for (const text of [card.player, scanned.title]) {
    const row = rowOf(page, text);
    await expect(row).toContainText('You do not work for this seller any more.');
    await expect(row.getByRole('button')).toHaveText(['Copy as text', 'Delete']);
  }
  await check(page);
  await rowOf(page, scanned.title).getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete it' }).click();
  await expect(page.getByRole('link', { name: '1 needs you' })).toBeVisible();

  // It was a mistake, and they are back.
  await world.query(
    `insert into app.seller_members (id, seller_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'staff')`,
    [seller.sellerId, staff.id],
  );
  await page.reload();
  await rowOf(page, card.player).getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Sent today')).toBeVisible(SOON);
  expect(await salesOf(world, card.id)).toMatchObject([{ soldBy: staff.id, priceCents: 42_000 }]);
});

/** Everything that the page has said since it was opened, also for a moment. */
const listen = (page: Page) =>
  page.context().addInitScript(() => {
    const said = new Set<string>();
    Object.assign(globalThis, { said });
    new MutationObserver(() => said.add(document.body?.textContent ?? '')).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
const heard = (page: Page) =>
  page.evaluate(() => [...(globalThis as unknown as { said: Set<string> }).said].join('\n'));

/** With 'phone:reads' in its storage the phone gives what waits late, or never. */
const slowDown = (page: Page) =>
  page.context().addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      const how = name === 'waiting' ? localStorage.getItem('phone:reads') : null;
      if (how === null) return open(name, version);
      const answer: { result?: IDBDatabase; onsuccess?: () => void } = {};
      const openNow = () => {
        const request = open(name, version);
        request.onsuccess = () => {
          answer.result = request.result;
          answer.onsuccess?.();
        };
      };
      if (how === 'late') setTimeout(openNow, 500);
      return answer as unknown as IDBOpenDBRequest; // the app uses no more of it
    };
  });

test('a phone that cannot read what waits says so, and never that all is sent', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  let page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await isKept(page);
  await cutConnection(page);
  await sell(page, card.player);
  await sheet(page)
    .getByRole('button', { name: /^Yes, sold/ })
    .click();
  await expect(sheet(page)).toBeHidden();
  await expect(rowOf(page, card.player)).toContainText('Sold, waiting');
  await listen(page);
  await slowDown(page);
  await page.evaluate(() => localStorage.setItem('phone:reads', 'late'));
  page = await reopen(page);
  await expect(rowOf(page, card.player)).toContainText('Sold, waiting');
  // It is sold, so it does not count. Before the phone knows that, it says no number.
  await expect(page.getByText(/^Unsold cards/)).toHaveText('Unsold cards 0');
  expect(await heard(page)).toContain('Unsold cards –');
  expect(await heard(page)).not.toMatch(/For sale|Unsold cards 1|Nothing here/);
  await page.goto('/waiting');
  await expect(rowOf(page, card.player)).toBeVisible();
  expect(await heard(page)).not.toContain('Nothing waits');

  await page.context().clock.install();
  await page.evaluate(() => localStorage.setItem('phone:reads', 'never'));
  page = await reopen(page);
  const note = page.getByText('This phone cannot read what waits.');
  await pass(page, () => expect(note).toBeVisible({ timeout: 300 }));
  await expect(page.getByRole('link', { name: 'Needs you' })).toBeVisible();
  await check(page);
  expect(await heard(page)).not.toContain('Nothing waits');
  await page.goto('/inventory');
  await pass(page, () => expect(note).toBeVisible({ timeout: 300 }));
  // The card is there again, and nobody knows that it is sold. So the phone does not say how many are not.
  await expect(rowOf(page, card.player)).toBeVisible();
  await expect(page.getByText(/^Unsold cards/)).toHaveText('Unsold cards –');
  await page.evaluate(() => localStorage.removeItem('phone:reads'));
  await pass(page, () =>
    expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible({ timeout: 300 }),
  );
  await expect(note).toBeHidden();
  await expect(rowOf(page, card.player)).toContainText('Sold, waiting');
});

test('the sign-in has ended while a sale waits: the start page says so, and it goes out after the next one', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/waiting');
  await expect(page.getByText('Nothing waits.')).toBeVisible(); // so the parts of this page are here
  await cutConnection(page);
  await keepOn(page, [saleOf(seller, { itemId: card.id }, { title: 'What waits' })]);
  await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();
  // "Sign out on all my phones", on another one.
  const text = await page.evaluate(() => localStorage.getItem('session') ?? '');
  const session = JSON.parse(text) as { accessToken: string };
  const headers = { authorization: `Bearer ${session.accessToken}` };
  await fetch(`${world.authUrl}/logout?scope=global`, { method: 'POST', headers });
  await page.evaluate(
    (old) => localStorage.setItem('session', JSON.stringify({ ...old, renewAt: 1, endsAt: 2 })),
    session,
  );
  await restoreConnection(page);
  await expect(page).toHaveURL(/\/cards$/, SOON);
  const line = page.getByText('Something waits on this phone.');
  await expect(line).toBeVisible();
  await expect(page.locator('body')).not.toContainText('What waits');
  await check(page);
  await line.getByRole('link', { name: 'Sign in again to send it.' }).click();
  await expect(page).toHaveURL('/sign-in?next=%2Fwaiting');
  const next = JSON.stringify(await seller.signIn());
  await page.evaluate((mine) => localStorage.setItem('session', mine), next);
  await page.reload();
  await expect(page).toHaveURL(/\/waiting$/);
  await expect(page.getByText('Sent today')).toBeVisible(SOON);
  await expect(line).toBeHidden();
  expect(await salesOf(world, card.id)).toHaveLength(1);
});

test('the sign-in has ended at our API alone, and the sign-in server would renew it: only what waits stays', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller, { costCents: COST });
  const page = await seller.open('/inventory');
  await expect(rowOf(page, card.player)).toBeVisible();
  await isKept(page);
  await cutConnection(page);
  await keepOn(page, [saleOf(seller, { itemId: card.id }, { title: 'What waits' })]);
  await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();
  expect(await dump(page)).toContain(String(COST));
  // As if this phone had been signed in for longer than some seconds.
  await world.query(
    `update app.users set signed_out_at = now() + interval '1 minute' where id = $1`,
    [seller.id],
  );
  await restoreConnection(page);
  await expect(page).toHaveURL(/\/cards$/, SOON);
  await expect(page.getByText('Something waits on this phone.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('session'))).toBeNull();
  await expect.poll(() => dump(page)).not.toContain(String(COST));
  expect((await readEntries(page)).map(({ state }) => state)).toEqual(['waiting']);
  expect(await salesOf(world, card.id)).toHaveLength(0);
});

test('the API does not take the sign-in: the page says how to go on, and all of it stays', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/waiting');
  await expect(page.getByText('Nothing waits.')).toBeVisible();
  await refuse(page, 'POST /v1/items', { status: 401, code: 'sign_in_required', times: 9 });
  await keepOn(page, [slabOf(seller), slabOf(seller)]);
  await expect(page.getByText('Sign in again to send 2 things.')).toBeVisible(SOON);
  await page.getByRole('button', { name: 'Sign in again' }).click();
  await expect(page).toHaveURL(/\/cards$/);
  await expect(page.getByText('Something waits on this phone.')).toBeVisible();
  expect((await readEntries(page)).map(({ state }) => state)).toEqual(['waiting', 'waiting']);
});

test('of many cards only the first lines are on the page, and the rest comes when it is needed', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: null });
  const rows = Array.from(
    { length: 120 },
    (_, at) => `Golf,Upper Deck,2001,Golf,${at},Card ${at}x,55`,
  );
  await seller.ask('POST /v1/items/import', {
    body: ['Sport,Brand,Year,Set,Card #,Player,Price', ...rows].join('\n'),
  });
  const page = await seller.open('/inventory');
  const lines = page.getByRole('main').getByRole('listitem');
  await expect(page.getByText(/^Unsold cards/)).toHaveText('Unsold cards 120', SOON);
  expect(await lines.count()).toBeLessThanOrEqual(100);
  await page.getByRole('searchbox').fill('119x');
  await expect(lines).toHaveCount(1); // it was not on the page before
  await page.getByRole('searchbox').fill('');
  await expect(async () => {
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await expect(lines).toHaveCount(120, { timeout: 500 });
  }).toPass();
  const row = page.getByText('Card 100x', { exact: true });
  await row.scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => scrollY);
  await row.click();
  await expect(page).toHaveURL(/\/inventory\/[\w-]{36}$/);
  await page.goBack();
  await expect(lines).toHaveCount(120); // the page of the card has its name too
  await expect(row).toBeInViewport();
  expect(Math.abs((await page.evaluate(() => scrollY)) - position)).toBeLessThan(5);
});

for (const [width, height, text] of [
  [320, 640, 100],
  [1200, 850, 100],
  [390, 844, 200],
] as const) {
  test(`all of it fits on ${width} px with ${text}% text`, async ({ people }) => {
    const seller = await people.addSeller({ table: '214' });
    const names = { player: 'Alexandros Papadopoulos-Montgomery Jr.', parallel: 'Orange Lava' };
    const card = await people.addItem(seller, { ...names, hasPhoto: true });
    const other = await people.addItem(seller, { visibility: 'private' });
    await hold(seller, await people.addPerson({ displayName: 'Jordan Lee' }), card.id);
    const page = await seller.open('/inventory');
    await page.setViewportSize({ width, height });
    const enlarge = () =>
      page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, `${text}%`);
    await enlarge();
    await expect(rowOf(page, names.player)).toBeVisible();
    await check(page);
    await takePicture(page, `inventory-${text}`);
    await sell(page, names.player);
    await expect(sheet(page).getByRole('button', { name: 'Yes, sold for $380' })).toBeEnabled();
    await check(page);
    await takePicture(page, `sold-${text}`);
    await sheet(page).getByRole('button', { name: 'No' }).click();
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await check(page);
    await isKept(page);
    await cutConnection(page);
    await keepOn(page, [
      { ...slabOf(seller), state: 'draft', upc: '012345678905', title: 'Box 012345678905' },
      saleOf(seller, { itemId: other.id }, { title: names.player }),
      {
        ...saleOf(seller, { itemId: other.id }, { title: names.player }),
        state: 'stuck',
        problem: { status: 409, code: 'sold_online', message: '' },
      },
    ]);
    await page.goto('/waiting');
    await enlarge();
    await expect(page.getByText('Careful: somebody has already paid')).toBeVisible();
    await check(page);
    await takePicture(page, `waiting-${text}`);
  });
}

test.describe('with payments', () => {
  test.use({ payments: 'on' });

  test('somebody has paid for it online: the seller is asked before the money goes back', async ({
    people,
    world,
  }) => {
    const seller = await people.addSeller();
    await people.allowPayouts(seller);
    const card = await people.addItem(seller, { ships: true, hasPhoto: true });
    const buyer = await people.addBuyer();
    const page = await seller.open('/inventory');
    await expect(rowOf(page, card.player)).toBeVisible();
    await isKept(page);
    await cutConnection(page);
    await sell(page, card.player);
    await sheet(page)
      .getByRole('button', { name: /^Yes, sold/ })
      .click();
    await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();

    const [method] = (await buyer.ask('GET /v1/me/payment-methods')).paymentMethods;
    const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId: card.id },
      body: {
        channel: 'online',
        amountCents: 42_000,
        shippingPaidBy: 'seller',
        paymentMethodId: method?.id ?? '',
      },
    });
    await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: offer.id } });
    await expect
      .poll(async () => (await salesOf(world, card.id)).map(({ state }) => state), SOON)
      .toEqual(['sold']);

    await restoreConnection(page);
    await page.getByRole('link', { name: '1 needs you' }).click();
    await expect(page.getByText('they get all their money back')).toBeVisible();
    expect(await salesOf(world, card.id)).toHaveLength(1);
    await page.getByRole('button', { name: 'Yes, sold at the table' }).click();
    await expect.poll(async () => (await salesOf(world, card.id)).length, SOON).toBe(2);
    expect(await salesOf(world, card.id)).toMatchObject([
      { channel: 'online', state: 'refunded' },
      { channel: 'booth', state: 'completed', priceCents: 42_000 },
    ]);
  });

  test('cards that cannot be sent are shown for the table only', async ({ people }) => {
    const seller = await people.addSeller();
    const card = await people.addItem(seller, { ships: true, visibility: 'private' });
    const page = await seller.open('/inventory');
    await expect(rowOf(page, card.player)).toBeVisible();
    // A colleague is quicker, and this phone does not know the new version of the card.
    const { version } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: card.id } });
    await seller.ask('PATCH /v1/items/{itemId}', {
      path: { itemId: card.id },
      body: { version, priceCents: 39_000 },
    });
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByRole('button', { name: 'Select all 1' }).click();
    await page.getByRole('button', { name: 'Publish 1', exact: true }).click();
    await page.getByRole('button', { name: 'Publish 1 card', exact: true }).click();
    const outcome = page.getByRole('dialog', { name: 'Not published' });
    await expect(outcome.getByText('1 card not published')).toBeVisible();
    await check(page);
    await outcome.getByRole('button', { name: 'For the table only' }).click();
    await page.getByRole('button', { name: 'Yes, for the table only' }).click();
    await expect(page.getByText('1 is published now.')).toBeVisible();
    await expect(rowOf(page, card.player)).toContainText('$390');
    const [item] = (await seller.ask('GET /v1/items')).items;
    expect(item).toMatchObject({ id: card.id, visibility: 'live', ships: false });
  });

  for (const how of ['nothing can be changed', 'nobody may see them'] as const)
    test(`the same when the seller is on another page by then, and ${how}`, async ({ people }) => {
      const seller = await people.addSeller();
      const card = await people.addItem(seller, { ships: true, visibility: 'private' });
      const page = await seller.open('/inventory');
      await expect(rowOf(page, card.player)).toBeVisible();
      await page.getByRole('button', { name: 'Select', exact: true }).click();
      await page.getByRole('button', { name: 'Select all 1' }).click();
      await page.getByRole('button', { name: 'Publish 1', exact: true }).click();
      await page.getByRole('button', { name: 'Publish 1 card', exact: true }).click();
      const outcome = page.getByRole('dialog', { name: 'Not published' });
      await expect(outcome.getByText('1 card not published')).toBeVisible();
      const { promise, resolve: answer } = Promise.withResolvers<void>();
      const { promise: isOut, resolve: leave } = Promise.withResolvers<void>();
      const [url, status, json] =
        how === 'nothing can be changed'
          ? ([
              '**/v1/items/*',
              500,
              { error: { code: 'internal', message: 'Oh', requestId: 'r' } },
            ] as const)
          : ([
              '**/v1/items/bulk',
              200,
              { done: [], refused: [{ itemId: card.id, reason: 'plan_limit' }] },
            ] as const);
      await page.route(url, async (route) => {
        if (!['PATCH', 'POST'].includes(route.request().method())) return route.fallback();
        leave();
        await promise;
        const origin = new URL(page.url()).origin;
        const headers = { 'access-control-allow-origin': origin };
        return route.fulfill({ status, headers, json });
      });
      await outcome.getByRole('button', { name: 'For the table only' }).click();
      await page.getByRole('button', { name: 'Yes, for the table only' }).click();
      await isOut;
      await outcome.getByRole('button', { name: 'Close' }).click();
      await page.getByRole('link', { name: 'News', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('News');
      answer();
      const told = page.getByRole('dialog', { name: 'Not all cards are published' });
      await expect(told).toContainText('The inventory says how each card is.');
      await told.getByRole('button', { name: 'All right' }).click();
      const [item] = (await seller.ask('GET /v1/items')).items;
      expect(item?.visibility).toBe('private');
    });
});
