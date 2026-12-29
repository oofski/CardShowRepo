import { randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import {
  holdCamera,
  pictureOf,
  picturesOfPsa,
  slabInView,
} from '../../apps/web/test/capture-camera.ts';
import { readEntries, readStore } from '../../apps/web/test/stock-waiting.ts';
import {
  cutConnection,
  expect,
  type Item,
  loseAnswer,
  readCode,
  reopen,
  restoreConnection,
  test,
  type World,
} from './person.ts';

// The three things that the milestone is for, each from the first tap to what the API has in the end: a seller scans in
// a hall without reception, a team sells there, and a visitor becomes a buyer.

/** Many steps, one after the other. On a machine that has nothing else to do each test needs less than a minute. */
test.describe.configure({ timeout: 240_000 });
/** What waits goes out one after the other, and after a try that failed the next one comes only after five seconds. */
const SENT = { timeout: 90_000 };
/** The phone reads the codes itself, and it looks at each photo. */
const READ = { timeout: 30_000 };
const SOON = { timeout: 20_000 };

const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });

/** The app is on the disk with the reader of codes, so from now on the phone needs no connection. */
const hasApp = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(async () => {
        const names = await caches.keys();
        const all = await Promise.all(names.map(async (name) => (await caches.open(name)).keys()));
        const hasReader = all.flat().some(({ url }) => url.endsWith('.wasm'));
        return hasReader && navigator.serviceWorker.controller?.state === 'activated';
      }),
    )
    .toBe(true);
const unsent = async (page: Page) =>
  (await readEntries(page)).filter(({ state }) => state !== 'done').length;

/** The file of the next photo arrives, and the phone never hears of it. */
async function loseFile(page: Page, { storageUrl }: World): Promise<void> {
  let isLost = false;
  await page.context().route(`${storageUrl}/object/upload/**`, async (route) => {
    if (isLost || route.request().method() !== 'PUT') return route.fallback();
    isLost = true;
    await route.fetch();
    return route.abort('connectionreset');
  });
}

test('20 slabs with photos without reception, the phone switched off in between, are in the inventory once', async ({
  people,
  realPhone,
  world,
}) => {
  const seller = await people.addSeller();
  const phone = await realPhone(await seller.signIn());
  let page = await phone.switchOn('/sell');
  await hasApp(page);
  const numbers = Array.from({ length: 20 }, (_, index) => String(52_000_017 + index * 1_013));
  const pictures = await picturesOfPsa(numbers);
  const slabs = pictures.map((picture, index) => ({
    ...picture,
    certNumber: numbers[index] ?? '',
    grade: index % 2 === 0 ? '10' : '9',
    dollars: 20 + index,
    hasBack: index % 5 === 0,
  }));
  type Slab = (typeof slabs)[number];
  const back = await pictureOf(slabInView([]));

  /** The grade, the price and the photos of the slab whose number is on the page now. */
  async function finish(slab: Slab, take: (sheet: Locator, photo: Buffer) => Promise<void>) {
    await page.getByRole('heading', { name: `PSA ${slab.certNumber}` }).waitFor(READ);
    await button(page.getByRole('group', { name: 'Grade' }), slab.grade).click();
    const pad = page.getByRole('group', { name: 'Number pad' });
    for (const key of String(slab.dollars)) await button(pad, key).click();
    await button(page, 'Photos').click();
    const sheet = (side: string) =>
      page.getByRole('dialog', { name: `${side} of PSA ${slab.certNumber}` });
    await take(sheet('Front'), slab.photo);
    await sheet('Back').waitFor(READ);
    if (slab.hasBack) await take(sheet('Back'), back);
    else await button(sheet('Back'), 'Leave it out').click();
    await page.getByRole('dialog').waitFor({ state: 'detached', ...READ });
  }

  // Half of them with the camera. Then the battery is empty.
  await cutConnection(page);
  const camera = await holdCamera(page);
  await page.goto('/sell/scan');
  await button(page, 'Open the camera').click();
  for (const slab of slabs.slice(0, 10)) {
    await camera.show(slab.code);
    await finish(slab, async (sheet, photo) => {
      await camera.show(photo);
      await button(sheet, 'Take the photo').click();
    });
  }
  // A browser writes some seconds late who is signed in, and by now it has.
  await phone.switchOff();
  page = await phone.switchOn('about:blank');
  await cutConnection(page); // before the app is open
  await page.goto('/sell/scan');
  // And the others without the camera: the numbers are typed, and the photos come from another app of the phone.
  for (const [index, slab] of slabs.slice(10).entries()) {
    await button(page, 'Type the number').click();
    const typing = page.getByRole('dialog', { name: 'Type the number' });
    if (index === 0) await button(typing, 'PSA').click();
    await typing.getByLabel('Number on the label').fill(slab.certNumber);
    await button(typing, 'Go on').click();
    await finish(slab, async (sheet, buffer) => {
      const file = { name: 'photo.jpg', mimeType: 'image/jpeg', buffer };
      await sheet.getByLabel('Your photos').setInputFiles(file);
      // The phone is not sure about the edges of this one, so a person looks at them.
      if (buffer === back) await button(sheet, 'It fits').click();
    });
  }
  await button(page, 'Done').click();
  const photoCount = slabs.flatMap(({ hasBack }) =>
    hasBack ? ['front', 'back'] : ['front'],
  ).length;
  await expect(
    page.getByRole('link', { name: `${slabs.length + photoCount} waiting` }),
  ).toBeVisible();

  /** What the API has, with the photos that have arrived. */
  const inventory = async () => {
    const query = { sellerId: seller.sellerId, limit: 100 };
    const { items } = await seller.ask('GET /v1/items', { query });
    return items
      .map(({ slab, priceCents, visibility, photos }) => ({
        slab: `${slab?.grader} ${slab?.certNumber}, ${slab?.grade}`,
        priceCents,
        visibility,
        photos: photos
          .filter(({ status }) => status !== 'waiting')
          .map(({ kind, status, certCheck }) => `${kind}, ${status}, ${certCheck}`)
          .toSorted(),
      }))
      .toSorted((a, b) => (a.slab < b.slab ? -1 : 1));
  };
  expect(await inventory()).toEqual([]);

  // The connection is back, and still bad. In the middle of it the battery is empty once more.
  await loseAnswer(page, 'POST /v1/items');
  await loseFile(page, world);
  await restoreConnection(page);
  const arrived = async () => (await inventory()).flatMap(({ photos }) => photos).length;
  await expect.poll(arrived, SENT).toBeGreaterThan(4);
  await phone.switchOff();
  page = await phone.switchOn('/waiting');
  await expect.poll(() => unsent(page), SENT).toBe(0);
  await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
    'Sent today',
  ]);
  await expect(page.getByText(`${photoCount} photos`)).toBeVisible();
  expect(await readStore(page, 'waiting', 'files')).toEqual([]);

  // Each slab once, with as many photos as were taken, and each photo at its own slab: our worker reads the number in it.
  const wanted = slabs.map(({ certNumber, grade, dollars, hasBack }) => ({
    slab: `PSA ${certNumber}, ${grade}`,
    priceCents: dollars * 100,
    visibility: 'private',
    photos: [...(hasBack ? ['back, ready, unreadable'] : []), 'front, ready, match'],
  }));
  await expect.poll(inventory, SENT).toEqual(wanted);
  await page.goto('/inventory');
  await expect(page.getByText('0 of 50 cards published')).toBeVisible();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(20);
});

test('two members of staff sell without reception', async ({ people, world }) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const [first, second] = [await people.addStaff(seller), await people.addStaff(seller)];
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
  const held = await people.addItem(seller);
  const both = await people.addItem(seller);
  const cheap = await people.addItem(seller, { priceCents: 6_500 });
  const unpriced = await people.addItem(seller, { priceCents: null });
  const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: held.id },
    body: { channel: 'booth', amountCents: 38_000 },
  });
  await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: offer.id } });

  const rowOf = (page: Page, { player }: Item) =>
    page.getByRole('listitem').filter({ hasText: player });
  const [mine, theirs] = [await first.open('/inventory'), await second.open('/inventory')];
  for (const page of [mine, theirs]) {
    await expect(rowOf(page, held)).toContainText('On hold');
    await hasApp(page);
    await expect.poll(async () => (await readStore(page, 'copy', 'items')).length).toBe(4);
    await cutConnection(page);
  }

  /** Two taps, and a price when it is another one than the app says. Gives the time of the sale, from and to. */
  async function sell(page: Page, card: Item, dollars: string, { isTyped = false } = {}) {
    const from = Date.now();
    await rowOf(page, card).getByRole('button', { name: /^Sold/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Sold', exact: true });
    if (isTyped) await sheet.getByLabel('Sold for').fill(dollars);
    await button(sheet, `Yes, sold for $${dollars}`).click();
    await expect(sheet).toBeHidden();
    await expect(rowOf(page, card)).toContainText('Sold, waiting');
    return {
      sale: { itemId: card.id, priceCents: Number(dollars) * 100, showId: seller.showId },
      from,
      to: Date.now(),
    };
  }
  // The card that a buyer has on hold comes with their name and their price.
  const toJordan = await sell(mine, held, '380');
  await sell(mine, both, '400', { isTyped: true });
  const others = [
    await sell(theirs, cheap, '65'),
    await sell(theirs, both, '415', { isTyped: true }),
    await sell(theirs, unpriced, '12.50', { isTyped: true }),
  ];
  // Both of them close the app and open it again.
  const phones = [await reopen(mine), await reopen(theirs)] as const;
  await expect(phones[0].getByRole('link', { name: '2 waiting' })).toBeVisible();
  await expect(phones[1].getByRole('link', { name: '3 waiting' })).toBeVisible();
  const sales = () =>
    world.query(
      `select item_id as "itemId", price_cents as "priceCents", show_id as "showId",
           sold_by as "soldBy", buyer_id as "buyerId", sold_at as "soldAt"
         from app.sales where seller_id = $1 order by sold_at`,
      [seller.sellerId],
    );
  expect(await sales()).toEqual([]);

  // Whoever has sold the card later is the first one with a connection. That sale counts.
  await loseAnswer(phones[1], 'POST /v1/items/{itemId}/mark-sold');
  await restoreConnection(phones[1]);
  await expect.poll(() => unsent(phones[1]), SENT).toBe(0);
  await restoreConnection(phones[0]);
  await phones[0].getByRole('link', { name: '1 needs you' }).click(SENT);
  await expect(
    phones[0].getByText(
      new RegExp(`^Already sold by @${second.handle} at .+ for \\$415\\. You: \\$400 at .+\\.$`),
    ),
  ).toBeVisible();
  await button(phones[0], 'It is the same sale').click();
  await expect(phones[0].getByRole('heading', { name: 'Needs you' })).toHaveCount(0);
  expect(await unsent(phones[0])).toBe(0);

  const all = [toJordan, ...others];
  const found = await sales();
  expect(found).toEqual(
    all.map((one) => ({
      ...one.sale,
      soldBy: one === toJordan ? first.id : second.id,
      buyerId: one === toJordan ? buyer.id : null,
      soldAt: expect.any(Date),
    })),
  );
  // When it was sold, and not when the phone could tell it.
  for (const [index, { from, to }] of all.entries()) {
    const soldAt = Number(found[index]?.['soldAt']);
    expect(soldAt).toBeGreaterThanOrEqual(from);
    expect(soldAt).toBeLessThanOrEqual(to);
  }
  const { sales: bought } = await buyer.ask('GET /v1/sales', { query: { as: 'buyer' } });
  expect(bought).toMatchObject([{ priceCents: 38_000, channel: 'booth' }]);
  // The refusal has told this phone that its list is old. So the cards that the other one has sold are gone, too.
  await phones[0].goto('/inventory');
  await expect(phones[0].getByText('Nothing here yet.')).toBeVisible();
});

/** The first request of this kind reaches the sign-in server, and the phone never hears what it says. */
async function loseSignIn(page: Page, { authUrl }: World, method: string, path: string) {
  let isLost = false;
  await page.context().route(authUrl + path, async (route) => {
    if (isLost || route.request().method() !== method) return route.fallback();
    isLost = true;
    await route.fetch();
    return route.abort('connectionreset');
  });
}

test('types an amount, signs up with codes while answers get lost and the app is closed once, and sends one offer', async ({
  page: visitor,
  people,
  phoneNumber,
  world,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const card = await people.addItem(seller);
  const shop = await seller.open('/health');
  await shop.clock.install();
  await shop.goto('/cards');
  const bell = shop.getByRole('link', { name: /^News/ });
  await expect(bell).toHaveAccessibleName('News');

  let page = visitor;
  await page.goto(`/items/${card.id}`);
  await button(page, 'Make offer').click();
  await page.getByLabel('Your offer').fill('365');
  await button(page, 'Send offer: $365').click();

  // The code is on its way, and the phone does not know it. Then the code is right, and the phone does not know that.
  const email = `m8-hall-${randomUUID()}@example.com`;
  const code = () => page.getByLabel('Code', { exact: true });
  const noAnswer = () => page.getByText(/^No connection\./);
  await loseSignIn(page, world, 'POST', '/otp');
  await page.getByLabel('Email').fill(email);
  await button(page, 'Send the code').click();
  await expect(noAnswer()).toBeVisible();
  await button(page, 'I have a code').click();
  const old = await readCode(email);
  await loseSignIn(page, world, 'POST', '/verify');
  await code().fill(old);
  await button(page, 'Go on').click();
  await expect(noAnswer()).toBeVisible();

  // They close the app, and open it a minute later from the home screen.
  await page.close();
  page = await visitor.context().newPage();
  await page.clock.install({ time: Date.now() + 61_000 });
  await page.goto('/cards');
  let newest = old;
  await expect(async () => {
    const [answer] = await Promise.all([
      page.waitForResponse(`${world.authUrl}/otp`),
      button(page, 'Send it again').click(),
    ]);
    expect(answer.status()).toBe(200); // the server wants a second between two of them
  }).toPass(SOON);
  await expect(async () => {
    newest = await readCode(email);
    expect(newest).not.toBe(old);
  }).toPass(SOON);
  await code().fill(newest);
  await button(page, 'Go on').click();

  const handle = `c_${randomUUID().slice(0, 8)}`;
  await loseAnswer(page, 'POST /v1/me');
  await page.getByLabel('Short name').fill(handle);
  await page.getByLabel('Your name or the name of your shop').fill('Casey Moore');
  await page.getByLabel('I am 18 or older').check();
  await button(page, 'Create my account').click();

  // They are back at the card with what they had typed, and nothing was sent.
  await expect(page.getByLabel('Your offer')).toHaveValue('365');
  await expect(page).toHaveURL(`/items/${card.id}`);
  const buyerId = await people.adopt(page);
  const offers = () =>
    world.query(
      'select buyer_id as "buyerId", amount_cents as cents from app.offers where item_id = $1',
      [card.id],
    );
  expect(await offers()).toEqual([]);
  await button(page, 'Send offer: $365').click();
  const confirm = page.getByRole('dialog', { name: 'Confirm it is you' });
  await loseSignIn(page, world, 'PUT', '/user');
  await confirm.getByLabel('Phone number').fill(phoneNumber);
  await button(confirm, 'Send the code').click();
  await expect(noAnswer()).toBeVisible();
  await button(confirm, 'I have a code').click();
  await code().fill('123456');

  // Their number is right, so the offer goes out by itself. The phone of the seller sleeps for as long.
  await loseAnswer(page, 'POST /v1/items/{itemId}/offers');
  await shop.clock.pauseAt((await shop.evaluate(() => Date.now())) + 10_000);
  await button(confirm, 'Go on').click();
  await expect(
    page.getByText(/^Offer sent: \$365\. They have until .+ Nothing is held yet\.$/),
  ).toBeVisible();
  expect(await offers()).toEqual([{ buyerId, cents: 36_500 }]);
  expect(await world.query('select id from app.users where handle = $1', [handle])).toEqual([
    { id: buyerId },
  ]);

  // 35 seconds later, and nobody has touched the phone of the seller.
  await shop.clock.fastForward(35_000);
  await expect(async () => {
    await shop.clock.runFor(10); // the page needs its clock to show what has arrived
    await expect(bell).toHaveAccessibleName('News, 1 new', { timeout: 100 });
  }).toPass(SOON);
  await shop.clock.resume();
  await bell.click();
  await shop.getByRole('link', { name: /You have a new offer/ }).click();
  await expect(shop.getByText(/^Casey Moore offers \$365\. You ask \$420\./)).toBeVisible();
  await expect(button(shop, 'Accept $365')).toBeVisible();
});
