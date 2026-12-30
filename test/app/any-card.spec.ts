import { pictureOf } from '../../apps/web/test/capture-camera.ts';
import { rawCard } from '../../apps/worker/test/slab/draw.ts';
import { VERSION } from '../../apps/web/src/version.ts';
import { check, expect as expectSoon, takePicture, test } from './person.ts';

/** The phone looks at each photo itself, and a busy computer needs some seconds for that. */
const expect = expectSoon.configure({ timeout: 15_000 });

test('any card: a picture first, then what it is, and buyers see it on the clean stage @iphone', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: '118' });
  const page = await seller.open('/sell');
  await page.getByRole('link', { name: 'Take a picture' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: /^Front of/ })).toBeVisible();
  const pick = async () => {
    const buffer = await pictureOf(rawCard(90, 330));
    await sheet
      .getByLabel('Your photos')
      .setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
  };
  await pick();
  // They see at once what buyers will see, and can still put a corner right.
  const studio = page.getByRole('img', { name: 'The finished picture, as others will see it' });
  await expect(sheet.getByText('This is how others will see it.')).toBeVisible();
  await check(page);
  await takePicture(page, 'studio');
  await sheet.getByRole('button', { name: 'Set the corners' }).click();
  await expect(sheet.getByRole('button', { name: /^Top left corner of the card/ })).toBeVisible();
  await check(page);
  await sheet.getByRole('button', { name: 'It fits' }).click();
  await sheet.getByRole('button', { name: 'Looks good' }).click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  await pick();
  await sheet.getByRole('button', { name: 'Looks good' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(studio).toHaveCount(2);

  await page.getByRole('button', { name: 'It is not in the list' }).click();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Player').fill('Theo Marsh');
  await page.getByLabel('Year').fill('2023-24');
  await page.getByLabel('Brand').fill('Panini');
  await page.getByLabel('Set', { exact: true }).fill('Prizm');
  await expect(page.getByLabel('Is it graded?')).toHaveValue('raw');
  await page.getByLabel('Asking price').fill('45');
  await page.getByRole('radio', { name: /^Everyone/ }).check();
  await check(page);
  await takePicture(page, 'form');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved. Everyone sees it now.')).toBeVisible();

  const mine = async () => (await seller.ask('GET /v1/items')).items[0];
  await expect
    .poll(async () => (await mine())?.photos.map(({ kind, status }) => `${kind} ${status}`), {
      timeout: 40_000,
    })
    .toEqual(expect.arrayContaining(['front ready', 'back ready']));
  const card = await mine();
  expect(card).toMatchObject({ slab: null, visibility: 'live', card: { player: 'Theo Marsh' } });
  expect(card?.photos.map(({ checks }) => checks?.cornerState)).toEqual(['set', 'set']);

  // A stranger sees a card, and nothing says that it is graded.
  const buyer = await people.addPerson();
  const market = await buyer.open(`/items/${card?.id}`);
  await expect(market.getByRole('img', { name: /^Front of/ })).toBeVisible();
  await expect(market.getByRole('main')).not.toContainText(/graded by|PSA|BGS/);
  await takePicture(market, 'buyer');
});

test('pictures that are not saved yet are still there after a look at another page', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/photo');
  const sheet = page.getByRole('dialog');
  const buffer = await pictureOf(rawCard(90, 330));
  const file = { name: 'photo.jpg', mimeType: 'image/jpeg', buffer };
  await sheet.getByLabel('Your photos').setInputFiles(file);
  // The phone lay flat on the table and did not know which way is up.
  const studio = sheet.getByRole('img', { name: /^The finished picture/ });
  const shape = async () =>
    (await studio.locator('.studio-plate').boundingBox()) ?? { width: 0, height: 0 };
  await expect(studio).toBeVisible();
  const before = await shape();
  await sheet.getByRole('button', { name: 'Rotate' }).click();
  const after = await shape();
  expect(before.height).toBeGreaterThan(before.width);
  expect(after.width).toBeGreaterThan(after.height);
  for (let turns = 0; turns < 3; turns += 1)
    await sheet.getByRole('button', { name: 'Rotate' }).click();
  await sheet.getByRole('button', { name: 'Looks good' }).click();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('img', { name: /^The finished picture/ })).toHaveCount(1);

  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page).toHaveURL('/sell');
  await page.getByRole('link', { name: 'Take a picture' }).click();
  await expect(page.getByText('Not saved yet.')).toBeVisible();
  await expect(page.getByRole('img', { name: /^The finished picture/ })).toHaveCount(1);
  await expect(sheet).toHaveCount(0);
  await page.getByRole('button', { name: 'Start again' }).click();
  await expect(sheet.getByRole('heading', { name: /^Front of/ })).toBeVisible();
});

test('a phone without room for the pictures saves the card once, and says it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/photo');
  const sheet = page.getByRole('dialog');
  const buffer = await pictureOf(rawCard(90, 330));
  const file = { name: 'photo.jpg', mimeType: 'image/jpeg', buffer };
  await sheet.getByLabel('Your photos').setInputFiles(file);
  await sheet.getByRole('button', { name: 'Looks good' }).click();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'It is not in the list' }).click();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Player').fill('Theo Marsh');
  await page.getByLabel('Year').fill('2023-24');
  await page.getByLabel('Brand').fill('Panini');
  await page.getByLabel('Set', { exact: true }).fill('Prizm');
  await page.evaluate(() => {
    const store = IDBObjectStore.prototype;
    const put = Object.getOwnPropertyDescriptor(store, 'put')?.value as typeof store.put;
    store.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name === 'files') throw new DOMException('No room', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/^This phone has no room for the pictures/)).toBeVisible();
  await check(page);
  await expect.poll(async () => (await seller.ask('GET /v1/items')).items.length).toBe(1);
});

test('on a computer the menu is on the left, and the page beside it', async ({ people }) => {
  const buyer = await people.addPerson();
  const page = await buyer.open('/cards');
  const menu = page.getByRole('navigation', { name: 'Main' });
  const heading = page.getByRole('main');
  await page.setViewportSize({ width: 1_440, height: 900 });
  for (const path of ['/cards', '/shows', '/deals', '/account', '/whats-new']) {
    await page.goto(path);
    await expect(menu.getByRole('link', { name: 'Booths' })).toBeVisible();
    // The app takes over from what the web server has drawn, and for a moment there is neither.
    await expect(async () => {
      const [side, main] = [await menu.boundingBox(), await heading.boundingBox()];
      expect([side?.x, side?.y, side?.height]).toEqual([0, 0, 900]);
      expect(main?.x).toBeGreaterThanOrEqual((side?.x ?? 0) + (side?.width ?? 0));
    }).toPass();
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(wide).toBeLessThanOrEqual(1_440);
    await takePicture(page, `computer${path.replace('/', '-')}`);
  }
  await expect(page.getByRole('heading', { name: `Version ${VERSION}` })).toBeVisible();
  await expect(menu.getByRole('link', { name: `Version ${VERSION}` })).toBeVisible();
  await page.goto('/account');
  await expect(page.getByRole('main').getByText(`version ${VERSION}`)).toBeVisible();
  // The website says no version to people.
  await page.goto('/');
  await expect(page.getByRole('contentinfo')).toHaveAttribute('data-version', VERSION);
  await expect(page.getByText(/version/i)).toHaveCount(0);
  // On a phone it stays below.
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('/cards');
  await expect.poll(async () => (await menu.boundingBox())?.y).toBeGreaterThan(650);
});
