import type { Locator, Page } from '@playwright/test';

import { pictureOf } from '../../apps/web/test/capture-camera.ts';
import { photograph, psaLabel, rawCard, slab, toJpeg } from '../../apps/worker/test/slab/draw.ts';
import {
  check,
  cutConnection,
  expect as expectSoon,
  type Person,
  reopen,
  restoreConnection,
  takePicture,
  test,
} from './person.ts';

// Cards that somebody keeps and shows, without a shop and without a price.

/** The phone looks at each photo itself, and a busy computer needs some seconds for that. */
const expect = expectSoon.configure({ timeout: 15_000 });
/** The worker makes the pictures, one after the other. */
const SOON = { timeout: 40_000 };

const SIZES = [
  { width: 390, text: 100 },
  { width: 320, text: 100 },
  { width: 1_440, text: 100 },
  { width: 390, text: 200 },
];
/** On a small phone, on a computer and with large letters. */
async function checkSizes(page: Page, name: string): Promise<void> {
  for (const { width, text } of SIZES) {
    await page.setViewportSize({ width, height: width > 1_000 ? 900 : 844 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
    await takePicture(page, `${name}${text === 100 ? '' : `-${text}`}`);
  }
  await page.evaluate(() => document.documentElement.removeAttribute('style'));
  await page.setViewportSize({ width: 390, height: 844 });
}

interface Typed {
  player: string;
  year: string;
  brand: string;
  set: string;
  graded?: { grader: string; grade: string; number: string };
  serial?: string;
}
/** From the camera to the page that says it is there. */
async function addCard(page: Page, photo: Buffer, card: Typed): Promise<void> {
  const sheet = page.getByRole('dialog');
  const file = { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo };
  for (const side of [/^Front of/, /^Back of/]) {
    await expect(sheet.getByRole('heading', { name: side })).toBeVisible();
    await sheet.getByLabel('Your photos').setInputFiles(file);
    await expect(sheet.getByText('This is how others will see it.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Looks good' }).click();
  }
  await expect(sheet).toHaveCount(0);
  await page.getByRole('button', { name: 'It is not in the list' }).click();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Player').fill(card.player);
  await page.getByLabel('Year').fill(card.year);
  await page.getByLabel('Brand').fill(card.brand);
  await page.getByLabel('Set', { exact: true }).fill(card.set);
  if (card.graded) {
    await page.getByLabel('Is it graded?').selectOption(card.graded.grader);
    await page.getByLabel('Grade', { exact: true }).selectOption(card.graded.grade);
    await page.getByLabel('Certificate number').fill(card.graded.number);
  }
  if (card.serial) await page.getByLabel('Serial number').fill(card.serial);
}
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click();

const hrefOf = ({ handle }: Person) => `/collections/${handle}`;
const pictures = (page: Page) => page.getByRole('main').locator('.photo img');
/** The web server keeps an answer for five seconds, and the API keeps none. */
const reloadUntil = (page: Page, text: string) =>
  expect(async () => {
    await page.reload();
    await expect(page.getByText(text)).toBeVisible({ timeout: 3_000 });
  }).toPass(SOON);
/** With large letters an entry of two words takes two lines, and has to stay in its own field. */
async function checkMenu(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1_440, height: 900 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  const entries = page.getByRole('navigation', { name: 'Main' }).getByRole('listitem');
  const heights = await entries.evaluateAll((all) =>
    all.map((one) => [one.firstElementChild?.scrollHeight, one.firstElementChild?.clientHeight]),
  );
  expect(heights.length).toBeGreaterThan(4);
  expect(heights.filter(([text = 0, field = 0]) => text > field)).toEqual([]);
  await takePicture(page, 'collection-menu-200');
  await page.evaluate(() => document.documentElement.removeAttribute('style'));
  await page.setViewportSize({ width: 390, height: 844 });
}
const heightOf = async (picture: Locator) => (await picture.boundingBox())?.height ?? 0;
const golfCard = (player: string) => ({
  body: {
    card: { sport: 'golf' as const, brand: 'Upper Deck', year: '2001', setName: 'Golf', player },
  },
});
const NOTHING = 'There is no collection here. Perhaps its owner does not show it any more.';

test('somebody without a shop shows two cards, a stranger sees them, and then nobody does @iphone', async ({
  people,
  page: stranger,
}) => {
  test.setTimeout(150_000);
  const casey = await people.addPerson({ displayName: 'Casey Fox' });
  const page = await casey.open('/watching');
  await page.getByRole('link', { name: 'Collection', exact: true }).click();
  await expect(page.getByText(/^Keep the cards that you are proud of\./)).toBeVisible();
  await checkSizes(page, 'collection-empty');

  await page.getByRole('link', { name: 'Take a picture' }).click();
  const raw = await pictureOf(rawCard(90, 330));
  await addCard(page, raw, {
    player: 'Theo Marsh',
    year: '2023-24',
    brand: 'Panini',
    set: 'Prizm',
  });
  // Not a word about selling.
  await expect(page.getByText(/price|paid|buyers|who can see it/i)).toHaveCount(0);
  await expect(page.getByText('Only you see it, until you show the collection.')).toBeVisible();
  await checkSizes(page, 'collection-new');
  await save(page);
  await expect(page.getByText('It is in your collection. Only you see it.')).toBeVisible();
  await check(page);
  await takePicture(page, 'collection-saved');
  await page.getByRole('button', { name: 'One more card' }).click();
  const slabbed = await toJpeg(await photograph(slab(345, 330, psaLabel('84512277'))));
  await addCard(page, slabbed, {
    player: 'Marcus Vale',
    year: '2018',
    brand: 'Topps',
    set: 'Chrome',
    graded: { grader: 'PSA', grade: '9', number: '84512277' },
    serial: '4/25',
  });
  await save(page);
  await expect(page.getByText('It is in your collection. Only you see it.')).toBeVisible();

  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL('/collection');
  await expect(page.getByText('2 cards')).toBeVisible();
  await expect(pictures(page)).toHaveCount(2, SOON);
  await stranger.goto(hrefOf(casey));
  await expect(stranger.getByText(NOTHING)).toBeVisible();
  await check(stranger);

  await expect(page.getByRole('heading', { name: 'Only you see it' })).toBeVisible();
  await checkSizes(page, 'collection-private');
  await page.getByRole('button', { name: 'Show it to everyone' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Your name, Casey Fox, and your short name')).toBeVisible();
  await checkSizes(page, 'collection-ask');
  await sheet.getByRole('button', { name: 'Show it to everyone' }).click();
  await expect(page.getByRole('heading', { name: 'Everyone can see it' })).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await checkSizes(page, 'collection-shown');
  await checkMenu(page);

  // A stranger with the link: clean pictures, and nothing else about the person or the number of the slab.
  await reloadUntil(stranger, 'Marcus Vale');
  await expect(stranger.getByRole('heading', { level: 1 })).toHaveText("Casey Fox's collection");
  await expect(pictures(stranger)).toHaveCount(2);
  await checkSizes(stranger, 'collection-public');
  await stranger.getByRole('link', { name: /Marcus Vale/ }).click();
  const large = stranger.getByRole('dialog', { name: 'Marcus Vale' });
  await expect(large.getByRole('img', { name: /^Front of/ })).toBeVisible();
  await expect(large.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
  await expect(large.getByText('4/25').first()).toBeVisible();
  await expect(large.getByText('It has no price. You can make an offer.')).toBeVisible();
  await checkSizes(stranger, 'collection-card');
  // On a computer the picture is the largest thing in the window, and much larger than in the list.
  await stranger.setViewportSize({ width: 1_440, height: 900 });
  const front = large.getByRole('img', { name: /^Front of/ });
  expect(await heightOf(front)).toBeGreaterThan(600);
  expect(await heightOf(front)).toBeGreaterThan(1.4 * (await heightOf(pictures(stranger).first())));
  await stranger.setViewportSize({ width: 390, height: 844 });
  const said = await stranger.locator('body').innerText();
  const [{ sellerId }] = [(await casey.ask('GET /v1/me')).collection ?? { sellerId: 'none' }];
  const html = await (await stranger.request.get(hrefOf(casey))).text();
  for (const secret of ['84512277', casey.email, casey.id, sellerId, '$']) {
    expect(said).not.toContain(secret);
    if (secret !== '$') expect(html).not.toContain(secret);
  }
  // What a chat shows of the link.
  expect(html).toMatch(/<title>Casey Fox(?:'|&#x27;)s collection · /);
  expect(html).toMatch(/<meta property="og:image" content="[^"]*\.webp[^"]*"/);
  // The back button closes the picture, and nobody leaves the collection with it.
  await stranger.goBack();
  await expect(large).toHaveCount(0);
  await expect(stranger).toHaveURL(hrefOf(casey));
  await stranger.getByRole('link', { name: /Theo Marsh/ }).click();
  await expect(stranger).toHaveURL(/\?card=/);
  await stranger.getByRole('button', { name: 'Close' }).click();
  await expect(stranger.getByRole('dialog')).toHaveCount(0);
  await expect(stranger).toHaveURL(hrefOf(casey));
  await expect(stranger.getByRole('link', { name: /Theo Marsh/ })).toBeFocused();

  // The owner sees the same, and hides it.
  await page.getByRole('link', { name: 'See it as others do' }).click();
  await expect(page.getByText('This is how others see it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'More' })).toHaveCount(0);
  await check(page);
  await page.getByRole('link', { name: 'Collection', exact: true }).click();
  await page.getByRole('button', { name: 'Hide it' }).click();
  await expect(page.getByRole('heading', { name: 'Only you see it' })).toBeVisible();
  await reloadUntil(stranger, NOTHING);
  await expect(stranger.locator('body')).not.toContainText('Marcus Vale');
});

test('a card of the collection is corrected, sold and deleted from its own page', async ({
  people,
}) => {
  const casey = await people.addPerson({ displayName: 'Casey Fox' });
  const add = (player: string) => casey.ask('POST /v1/me/collection', golfCard(player));
  const [first, second] = [await add('Theo Marsh'), await add('Marcus Vale')];
  for (const side of ['front', 'back'] as const) await people.addPhoto(first.id, side);
  const page = await casey.open('/collection');
  await page.getByRole('link', { name: /Theo Marsh/ }).click();
  await expect(page).toHaveURL(`/collection/${first.id}`);
  await expect(page.getByRole('heading', { name: 'Photos' })).toBeVisible();
  await expect(page.getByText(/asking price|what you paid|who can see it/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sold' })).toHaveCount(0);
  await expect(page.getByText('Only you see this card. It is not for sale.')).toBeVisible();
  await checkSizes(page, 'collection-own-card');
  await page.getByLabel('Serial number').fill('7/50');
  await save(page);
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

  // To sell it they need a shop, and everything comes along.
  await page.getByRole('button', { name: 'Sell this card' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Open my shop' }).click();
  await expect(page).toHaveURL(`/inventory/${first.id}`);
  await page.getByLabel('Asking price').fill('45');
  await page.getByRole('radio', { name: /^Everyone/ }).check();
  await expect(page.getByRole('switch', { name: /^Show it in my collection/ })).toBeChecked();
  await check(page);
  await save(page);
  await expect(page.getByText('Saved. Everyone sees it now.')).toBeVisible();
  const { sellers, collection } = await casey.ask('GET /v1/me');
  expect(sellers).toHaveLength(1);
  expect(collection).toMatchObject({ sellerId: sellers[0]?.sellerId, count: 2, isShown: false });

  await page.goto('/collection');
  await expect(page.getByRole('link', { name: /Theo Marsh/ })).toContainText('For sale');
  await page.goto(`/collection/${second.id}`);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete it' }).click();
  await expect(page).toHaveURL('/collection');
  await expect(page.getByText('1 card', { exact: true })).toBeVisible();
});

test('a seller shows a card of the inventory in the collection, and it is gone when it is sold', async ({
  people,
  page: stranger,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const card = await people.addItem(seller, { hasPhoto: true });
  const page = await seller.open('/collection');
  // They have the card already, and must not photograph it a second time.
  await expect(page.getByText(/^A card of your inventory can be here too\./)).toBeVisible();
  await checkSizes(page, 'collection-empty-seller');
  await page.getByRole('link', { name: 'your inventory' }).click();
  await page.getByRole('link', { name: new RegExp(card.player) }).click();
  await expect(page).toHaveURL(`/inventory/${card.id}`);
  const toggle = page.getByRole('switch', { name: /^Show it in my collection/ });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await save(page);
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(toggle).toBeChecked();
  await toggle.scrollIntoViewIfNeeded();
  await expect(page.getByText('Saved.', { exact: true })).toBeHidden({ timeout: 10_000 });
  await takePicture(page, 'collection-switch');
  await page.goto('/account');
  await page.getByRole('link', { name: 'My collection' }).last().click();
  await expect(page.getByRole('link', { name: new RegExp(card.player) })).toBeVisible();
  // The collection is hidden, and everybody sees the card in the shop.
  await expect(page.getByRole('heading', { name: 'Only you see your collection' })).toBeVisible();
  await expect(page.getByText('What is for sale stays in your shop.')).toBeVisible();
  await checkSizes(page, 'collection-private-seller');
  await page.getByRole('button', { name: 'Show it to everyone' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Show it to everyone' }).click();
  await expect(page.getByRole('heading', { name: 'Everyone can see it' })).toBeVisible();

  // From the shop to the collection, and from there to the page where the price is.
  await stranger.goto(`/sellers/${seller.handle}`);
  await stranger.getByRole('link', { name: 'See the collection of this seller' }).click();
  await expect(stranger).toHaveURL(hrefOf(seller));
  await expect(stranger.getByRole('heading', { level: 1 })).toHaveText(
    "Northside Cards' collection",
  );
  await expect(stranger.getByRole('main')).not.toContainText('$');
  await stranger.getByRole('link', { name: new RegExp(card.player) }).click();
  await check(stranger);
  await takePicture(stranger, 'collection-for-sale');
  await stranger.getByRole('link', { name: 'For sale: see the price' }).click();
  await expect(stranger).toHaveURL(`/items/${card.id}`);
  await expect(stranger.getByText('$420')).toBeVisible();
  await expect(
    stranger.getByRole('link', { name: 'See the collection of this seller' }),
  ).toBeVisible();

  await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId: card.id },
    body: { clientId: crypto.randomUUID(), priceCents: 40_000, showId: seller.showId },
  });
  await stranger.goto(hrefOf(seller));
  await reloadUntil(stranger, 'No card is here right now.');
});

test('a card that is taken down is still in the collection, and whoever does it reads that', async ({
  people,
  page: stranger,
}) => {
  test.setTimeout(100_000);
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const staff = await people.addStaff(seller);
  const card = await people.addItem(seller, { hasPhoto: true });
  const { version } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: card.id } });
  await seller.ask('PATCH /v1/items/{itemId}', {
    path: { itemId: card.id },
    body: { version, inCollection: true },
  });
  await seller.ask('POST /v1/me/collection/show');
  const page = await seller.open(`/inventory/${card.id}`);
  const takeDown = async (phone: Page) => {
    await phone.getByRole('button', { name: 'More', exact: true }).click();
    await phone.getByRole('button', { name: 'Take it down' }).click();
  };
  const STILL = 'It is not for sale any more. Everyone still sees it in your collection.';
  const question = page.getByRole('dialog', { name: 'Take it out of your collection too?' });
  const down = page.getByRole('radio', { name: /^Not for sale/ });
  await takeDown(page);
  await expect(question).toContainText(STILL);
  await check(page);
  await takePicture(page, 'collection-take-down');
  await question.getByRole('button', { name: 'Leave it there' }).click();
  await expect(page.getByText(STILL)).toBeVisible();
  await expect(down).toBeChecked();
  await expect(page.getByText('Everyone still sees it in my collection')).toBeVisible();
  await expect(page.getByText(/only (?:your|my) shop/i)).toHaveCount(0);
  await expect(page.getByText(STILL)).toBeHidden({ timeout: 10_000 });
  await down.scrollIntoViewIfNeeded();
  await check(page);
  await takePicture(page, 'collection-not-for-sale');
  await stranger.goto(hrefOf(seller));
  await expect(stranger.getByRole('link', { name: new RegExp(card.player) })).toBeVisible();

  // The list says the same, to everybody who works there.
  const second = await staff.open('/inventory');
  for (const phone of [page, second]) {
    await phone.goto('/inventory');
    const row = phone.getByRole('listitem').filter({ hasText: card.player });
    await expect(row).toContainText('Shown in the collection');
    await expect(phone.getByRole('button', { name: 'Shown in the collection (1)' })).toBeVisible();
    await expect(phone.getByRole('button', { name: /^Only my shop/ })).toHaveCount(0);
  }
  await check(second);
  await takePicture(second, 'collection-inventory');
  await second.getByRole('link', { name: new RegExp(card.player) }).click();
  await expect(
    second.getByText(/^Everyone sees it in the collection of the owner, also when/),
  ).toBeVisible();
  await expect(second.getByRole('switch', { name: /my collection/ })).toHaveCount(0);
  await second.getByRole('radio', { name: /^Everyone, for sale now/ }).check();
  await save(second);
  await expect(second.getByText('Saved. Everyone sees it now.')).toBeVisible();
  // Many at once.
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: 'Select all 1' }).click();
  await page.getByRole('button', { name: 'Take down' }).click();
  const many = page.getByRole('dialog', { name: 'Take down 1 card?' });
  await expect(many).toContainText(
    'Nobody can buy them then, but everyone still sees them in your collection.',
  );
  await many.getByRole('button', { name: 'No' }).click();

  await page.goto(`/inventory/${card.id}`);
  await takeDown(page);
  await question.getByRole('button', { name: 'Take it out' }).click();
  await expect(page.getByText('Only your shop sees it now.')).toBeVisible();
  await expect(page.getByRole('radio', { name: /^Only my shop/ })).toBeChecked();
  await expect(page.getByRole('switch', { name: /my collection/ })).not.toBeChecked();
  await reloadUntil(stranger, 'No card is here right now.');
});

test('an empty collection that is shown says so, and can be hidden', async ({ people }) => {
  const casey = await people.addPerson({ displayName: 'Casey Fox' });
  const card = await casey.ask('POST /v1/me/collection', golfCard('Theo Marsh'));
  await people.addPhoto(card.id);
  await casey.ask('POST /v1/me/collection/show');
  const page = await casey.open(`/collection/${card.id}`);
  await expect(
    page.getByText('Everyone sees this card in your collection. It is not for sale.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete it' }).click();
  await expect(page).toHaveURL('/collection');
  await expect(page.getByRole('heading', { name: 'Everyone can see it' })).toBeVisible();
  await expect(
    page.getByText('Everyone can see your collection. The next card shows at once.'),
  ).toBeVisible();
  await expect(page.getByText(/^Only you see/)).toHaveCount(0);
  await expect(page.getByText('Theo Marsh is deleted.')).toBeHidden({ timeout: 10_000 });
  await checkSizes(page, 'collection-shown-empty');
  await page.getByRole('button', { name: 'Hide it' }).click();
  await expect(
    page.getByText('Only you see your collection, until you show it to everyone.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hide it' })).toHaveCount(0);
  expect(await casey.ask('GET /v1/me')).toMatchObject({ collection: { isShown: false } });
});

test('a slab that we have taken down cannot be shown as another card', async ({ people }) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const slab = { grader: 'PSA' as const, certNumber: '84512388', grade: '9' };
  const first = await people.addItem(seller, { slab });
  const again = await people.addItem(seller, { slab, visibility: 'private' });
  const admin = await people.addAdmin();
  await admin.ask('POST /v1/admin/items/{itemId}/removal', {
    path: { itemId: first.id },
    body: { reason: 'stolen', note: 'Its owner has written to us.' },
  });
  const page = await seller.open(`/inventory/${again.id}`);
  await page.getByRole('switch', { name: /^Show it in my collection/ }).check();
  await save(page);
  await expect(page.getByText(/^We have taken down another card with this number/)).toBeVisible();
  await check(page);
  await takePicture(page, 'collection-refused');
  await page.getByRole('link', { name: 'See why' }).click();
  await expect(page).toHaveURL(`/inventory/${first.id}`);
  await expect(page.getByText('Its owner has written to us.')).toBeVisible();
});

test('the first card of a collection waits on the phone until there is a connection', async ({
  people,
}) => {
  const casey = await people.addPerson({ displayName: 'Casey Fox' });
  const before = await casey.open('/collection');
  // So that the app opens without a connection too.
  await before.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await before.getByRole('link', { name: 'Take a picture' }).click();
  await addCard(before, await pictureOf(rawCard(90, 330)), {
    player: 'Theo Marsh',
    year: '2023-24',
    brand: 'Panini',
    set: 'Prizm',
  });
  await cutConnection(before);
  await save(before);
  await expect(
    before.getByText('Saved on this phone. It is sent when there is a connection.'),
  ).toBeVisible();
  await before.getByRole('button', { name: 'Back' }).click();
  await expect(before).toHaveURL('/collection');
  await expect(before.getByRole('link', { name: /Theo Marsh/ })).toContainText('Not sent yet');
  await expect(before.getByText('1 card', { exact: true })).toBeVisible();
  await check(before);
  await takePicture(before, 'collection-unsent');

  // Closed and opened again. Nobody knows the other cards now, and there is still a way to add one.
  const page = await reopen(before);
  const tile = page.getByRole('link', { name: /Theo Marsh/ });
  await expect(tile).toContainText('Not sent yet');
  await expect(page.getByText(/^No connection\. You can add cards/)).toHaveCount(0); // not begun yet
  await expect(page.getByText('No connection. Try again when you are back online.')).toBeVisible();
  await checkSizes(page, 'collection-offline');
  await page.getByRole('link', { name: 'Take a picture' }).click();
  await expect(page.getByRole('heading', { name: /^Front of/ })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Close' }).click();
  await tile.click();
  await expect(
    page.getByText(/^It is saved on this phone, and nobody else sees it yet\./),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sold' })).toHaveCount(0);
  await check(page);
  await page.getByRole('link', { name: 'See what waits' }).click();
  await expect(page.getByText('New card for your collection')).toBeVisible();
  await restoreConnection(page);
  await page.goto('/collection');
  await expect(page.getByText('1 card', { exact: true })).toBeVisible(SOON);
  await expect(pictures(page)).toHaveCount(1, SOON);
  await expect.poll(async () => (await casey.ask('GET /v1/me/collection')).cards.length).toBe(1);
});

test('whoever has not confirmed a phone number does that before the first picture', async ({
  people,
  phoneNumber,
}) => {
  const casey = await people.addPerson({ hasPhone: false });
  const page = await casey.open('/collection');
  await page.getByRole('link', { name: 'Take a picture' }).click();
  await expect(page.getByText(/^First confirm that it is you\./)).toBeVisible();
  await check(page);
  await takePicture(page, 'collection-confirm');
  await page.getByRole('button', { name: 'Confirm it' }).click();
  const confirm = page.getByRole('dialog', { name: 'Confirm it is you' });
  await confirm.getByLabel(/phone number/i).fill(phoneNumber);
  await confirm.getByRole('button', { name: 'Send the code' }).click();
  await confirm.getByLabel(/code/i).fill('123456');
  await confirm.getByRole('button', { name: 'Go on' }).click();
  // The camera is there at once.
  await expect(page.getByRole('heading', { name: /^Front of/ })).toBeVisible();
});

test('a card and a collection can be reported, and nobody can ask for a price', async ({
  people,
}) => {
  const casey = await people.addPerson({ displayName: 'Casey Fox' });
  const card = await casey.ask('POST /v1/me/collection', golfCard('Theo Marsh'));
  await casey.ask('POST /v1/me/collection/show');
  const reader = await people.addPerson();
  // The link to one card.
  const page = await reader.open(`${hrefOf(casey)}?card=${card.id}`);
  await page.getByRole('button', { name: 'Report this card' }).click();
  const sheet = page.getByRole('dialog', { name: 'Report' });
  await expect(sheet.getByText('It is not for sale any more')).toHaveCount(0);
  await sheet.getByRole('radio', { name: 'It is stolen' }).check();
  await sheet.getByRole('button', { name: 'Send the report' }).click();
  await expect(page.getByText('Thank you. We look at it.')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Theo Marsh' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page).toHaveURL(hrefOf(casey));
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Report' }).click();
  await expect(sheet.getByRole('radio', { name: /pretends to be somebody else/ })).toBeVisible();

  // An admin finds both, and sees that everybody can.
  const admin = await people.addAdmin();
  const desk = await admin.open(`/admin/items/${card.id}`);
  await expect(desk.getByText('Everyone, in the collection of its owner')).toBeVisible();
  await check(desk);
  await desk.goto(`/admin/people/${casey.handle}`);
  const theirs = desk.locator('section', { hasText: 'Their collection' });
  await expect(theirs).toContainText('Cards that everyone sees');
  await check(desk);
  await theirs.getByRole('link', { name: 'See it as everyone does' }).click();
  await expect(desk).toHaveURL(hrefOf(casey));
});
