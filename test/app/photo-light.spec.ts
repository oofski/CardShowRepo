import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';

import { boxInView, holdCamera, pictureOf, psaInView } from '../../apps/web/test/capture-camera.ts';
import { rawCard, toJpeg } from '../../apps/worker/test/slab/draw.ts';
import { photographScene, type Scene, shine } from '../../apps/worker/test/slab/scenes.ts';
import { check, expect as expectSoon, type Person, takePicture, test } from './person.ts';

// A shadow on a card, and a photo that is too dark: the app says so before the photo is saved.

/** The phone looks at each photo itself, and a busy computer needs some seconds for that. */
const expect = expectSoon.configure({ timeout: 30_000 });

const button = (on: Page | Locator, name: string) => on.getByRole('button', { name, exact: true });
const pick = (sheet: Locator, buffer: Buffer) =>
  sheet
    .getByLabel('Your photos')
    .setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
const get = (seller: Person, itemId: string) =>
  seller.ask('GET /v1/items/{itemId}', { path: { itemId } });
const main = (sheet: Locator) => sheet.locator('.button.main');
const studioOf = (sheet: Locator) => sheet.getByRole('img', { name: /^The finished picture/ });

const SHADOW = {
  card: 'There is a shadow on the card. Turn so that the light falls on all of it.',
  slab: 'There is a shadow on the slab. Turn so that the light falls on all of it.',
};
const DARK = 'The photo is too dark. Go to a brighter place.';
const LIGHTENED = 'We lightened a shadow. Is the picture right?';

/** `left`: the share of the light that is left there. */
type Light = { left: number; isEverywhere?: boolean };
/** Less light in a dim room, or in the shadow of a hand that lies across the photo. */
async function shade(photo: Buffer, { left, isEverywhere = false }: Light): Promise<Buffer> {
  const { data, info } = await sharp(photo).raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // Its edge goes from the lower left to the upper right, and is a little soft.
      const into = (x / width - 0.5) * 0.6 + y / height - 0.5;
      const depth = isEverywhere ? 1 : Math.max(0, Math.min(1, into / 0.012 + 0.5));
      const share = (1 - depth * (1 - left)) ** (1 / 2.2);
      for (let c = 0; c < 3; c += 1) {
        const at = (y * width + x) * 3 + c;
        data[at] = Math.round((data[at] ?? 0) * share);
      }
    }
  }
  return toJpeg({ data: new Uint8Array(data), width, height, channels: 3 });
}
/** One that stays, one that can be taken back, and a room in which nobody sees a card. */
const DEEP = { left: 0.1 };
const WEAK = { left: 0.5 };
const DIM = { left: 0.01, isEverywhere: true };

/** On a small phone, on a computer and with large letters. */
async function checkSizes(page: Page, name: string): Promise<void> {
  for (const [width, height, text] of [
    [390, 844, 100],
    [320, 640, 100],
    [1_440, 900, 100],
    [390, 844, 200],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
    // What the sheet cuts off at its side makes the page no wider.
    const cutOff = await page.getByRole('dialog').evaluate((sheet) => {
      const { right } = sheet.getBoundingClientRect();
      const buttons = [...sheet.querySelectorAll('.button')];
      return buttons.filter((one) => one.getBoundingClientRect().right > right).length;
    });
    expect(cutOff, `${name} ${width} ${text}`).toBe(0);
    await takePicture(page, `${name}${text === 100 ? '' : `-${text}`}`);
  }
  await page.evaluate(() => document.documentElement.removeAttribute('style'));
  await page.setViewportSize({ width: 390, height: 844 });
}

test('a shadow or too little light is said next to the finished picture, and nobody is stopped', async ({
  people,
}) => {
  test.slow();
  const seller = await people.addSeller();
  const page = await seller.open('/sell/photo');
  const sheet = page.getByRole('dialog');
  const good = await pictureOf(rawCard(90, 330));
  await pick(sheet, await shade(good, DEEP));
  await expect(sheet.getByText(SHADOW.card)).toBeVisible();
  await expect(studioOf(sheet)).toHaveAttribute('data-finished', 'true');
  await expect(main(sheet)).toHaveText('Take it again');
  await expect(button(sheet, 'Looks good')).toHaveCount(0);
  await checkSizes(page, 'light-shadow');

  await button(sheet, 'Take it again').click();
  await expect(sheet.getByText(SHADOW.card)).toHaveCount(0);
  await pick(sheet, good);
  await expect(main(sheet)).toHaveText('Looks good');
  await expect(sheet.locator('.note')).toHaveCount(0);
  await expect(sheet.getByText('This is how others will see it.')).toBeVisible();
  await button(sheet, 'Looks good').click();

  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  await pick(sheet, await shade(good, DIM));
  await expect(sheet.getByText(DARK)).toBeVisible();
  await expect(main(sheet)).toHaveText('Take it again');
  await checkSizes(page, 'light-dark');
  // In the dark nobody knows for sure where the card is. Then they show it first.
  const fits = button(sheet, 'It fits');
  if (await fits.isVisible()) await fits.click();
  await button(sheet, 'Use it anyway').click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('img', { name: /^The finished picture/ })).toHaveCount(2);
});

test('a slab in bad light is seen by somebody, and one in good light still goes out by itself', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await seller.ask('POST /v1/items', {
    body: { sellerId: seller.sellerId, slab: { grader: 'PSA', certNumber: '41852963' } },
  });
  const page = await seller.open(`/inventory/${id}`);
  const sheet = page.getByRole('dialog');
  const good = await pictureOf(psaInView('41852963'));
  await button(page, 'Front and back').click();
  await pick(sheet, await shade(good, DEEP));
  await expect(sheet.getByText(SHADOW.slab)).toBeVisible();
  await expect(studioOf(sheet)).toHaveAttribute('data-finished', 'true');
  await expect(main(sheet)).toHaveText('Take it again');
  await checkSizes(page, 'light-slab');
  await button(sheet, 'Take it again').click();
  await pick(sheet, good);
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();

  await pick(sheet, await shade(good, DEEP));
  await button(sheet, 'Use it anyway').click();
  await expect(sheet).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await get(seller, id)).photos.map(({ kind, checks }) => `${kind} ${checks?.cornerState}`),
      { timeout: 40_000 },
    )
    .toEqual(expect.arrayContaining(['front found', 'back set']));
});

test('a shadow that is lightened is a quiet question, for a card and for a slab', async ({
  people,
}) => {
  const casey = await people.addPerson();
  const page = await casey.open('/collection/new');
  const sheet = page.getByRole('dialog');
  await pick(sheet, await shade(await pictureOf(rawCard(90, 330)), WEAK));
  await expect(sheet.getByText(LIGHTENED)).toBeVisible();
  await expect(studioOf(sheet)).toHaveAttribute('data-finished', 'true');
  await expect(sheet.locator('.note')).toHaveCount(0);
  await expect(main(sheet)).toHaveText('Looks good');
  await checkSizes(page, 'light-lightened');
  // In sight before somebody taps, also on a small phone.
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(sheet.getByText(LIGHTENED)).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  await button(sheet, 'Looks good').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();

  const seller = await people.addSeller();
  const { id } = await seller.ask('POST /v1/items', {
    body: { sellerId: seller.sellerId, slab: { grader: 'PSA', certNumber: '41852963' } },
  });
  const item = await seller.open(`/inventory/${id}`);
  const itemSheet = item.getByRole('dialog');
  await button(item, 'Front and back').click();
  await pick(itemSheet, await shade(await pictureOf(psaInView('41852963')), WEAK));
  await expect(itemSheet.getByText(LIGHTENED)).toBeVisible();
  await button(itemSheet, 'Looks good').click();
  await expect(itemSheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
});

test('a box in the dark is said while scanning, with the camera of the page', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/health');
  const camera = await holdCamera(page);
  await page.goto('/sell/scan?what=box');
  const sheet = page.getByRole('dialog');
  const box = await pictureOf(boxInView('071641000018'));
  await button(page, 'Open the camera').click();
  await camera.show(box);
  await expect(page.getByRole('heading', { name: 'Box 071641000018' })).toBeVisible();
  await button(page, 'Photos').click();
  await camera.show(await shade(box, DIM));
  await button(sheet, 'Take the photo').click();
  await expect(sheet.getByText(DARK)).toBeVisible();
  await expect(main(sheet)).toHaveText('Take it again');
  await checkSizes(page, 'light-box');
  await button(sheet, 'Use it anyway').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  await camera.show(box);
  await button(sheet, 'Take the photo').click();
  await expect(main(sheet)).toHaveText('Use this photo');
  await button(sheet, 'Use this photo').click();
  await expect(sheet).toHaveCount(0);
});

test('a shadow is looked for once more when somebody has shown the corners', async ({ people }) => {
  const seller = await people.addSeller();
  const { id } = await seller.ask('POST /v1/items', {
    body: { sellerId: seller.sellerId, slab: { grader: 'PSA', certNumber: '41852963' } },
  });
  const page = await seller.open(`/inventory/${id}`);
  const sheet = page.getByRole('dialog');
  await button(page, 'Front and back').click();
  // Nobody can find a slab on it, and that it is too dark is said before somebody looks for the corners.
  const table = await pictureOf([], { table: 0xc9c9c4 });
  await pick(sheet, await shade(table, DIM));
  await expect(sheet.getByText(DARK)).toBeVisible();
  await expect(main(sheet)).toHaveText('Take it again');
  await expect(button(sheet, 'It fits')).toBeVisible();
  await checkSizes(page, 'light-corners');
  await button(sheet, 'Take it again').click();
  // Whether a shadow is on it can only be said when its corners are known.
  await pick(sheet, await shade(table, DEEP));
  await expect(main(sheet)).toHaveText('It fits');
  await expect(sheet.locator('.note')).toHaveCount(0);
  await button(sheet, 'It fits').click();
  await expect(sheet.getByText(SHADOW.slab)).toBeVisible();
  await expect(main(sheet)).toHaveText('Take it again');
  // They look at the corners once more, and nothing is saved by that.
  await button(sheet, 'Set the corners').click();
  await expect(main(sheet)).toHaveText('It fits');
  await button(sheet, 'It fits').click();
  await button(sheet, 'Use it anyway').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  await button(sheet, 'Leave it out').click();

  // One more photo of it can show anything, and has no corners at all.
  await button(page, 'One more').click();
  await pick(sheet, await shade(table, DIM));
  await expect(sheet.getByText(DARK)).toBeVisible();
  await button(sheet, 'Use it anyway').click();
  await expect(sheet).toHaveCount(0);
});

const SCENE: Scene = { ground: 'wood', card: { border: 0xf1f0ea }, seed: 7, light: 0.85 };

test('a second photo in bad light does not help, and says why while it is taken again', async ({
  people,
}) => {
  test.slow();
  const casey = await people.addPerson();
  const page = await casey.open('/collection/new');
  const sheet = page.getByRole('dialog');
  const first = await photographScene(SCENE);
  await pick(sheet, await toJpeg(shine(first.photo, first.corners, 0.5, 0.5, 80)));
  const covered = sheet.getByText(/^A light covers a part of the card, in the middle\./);
  await expect(covered).toBeVisible();
  const { photo } = await photographScene({ ...SCENE, turn: 5, side: -5, light: 0.75 });
  const second = await toJpeg(photo);
  await button(sheet, 'Fix it with a second photo').click();
  await pick(sheet, await shade(second, DEEP));
  const title = sheet.getByRole('heading', { name: 'Second photo of the front' });
  await expect(sheet.getByText(SHADOW.card)).toBeVisible();
  await expect(title).toBeVisible();
  await checkSizes(page, 'light-second');
  await pick(sheet, await shade(second, DIM));
  await expect(sheet.getByText(DARK)).toBeVisible();
  await expect(title).toBeVisible();
  // The first photo is still there, and nothing is wrong with its light.
  await button(sheet, 'Go on without it').click();
  await expect(covered).toBeVisible();
  await expect(main(sheet)).toHaveText('Looks good');
  await button(sheet, 'Fix it with a second photo').click();
  await pick(sheet, second);
  await expect(sheet.getByText('The light is gone.')).toBeVisible();
  await expect(main(sheet)).toHaveText('Looks good');
  await button(sheet, 'Looks good').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
});

/** What the page tells the one that looks at the photos about the light. */
type WithNumbers = typeof globalThis & { testNumbers: unknown[] };

test('what the camera wrote into the file is read, and a broken part of it stops nobody', async ({
  people,
}) => {
  const casey = await people.addPerson();
  const page = await casey.open('/health');
  await page.addInitScript(() => {
    const numbers: unknown[] = [];
    Object.assign(globalThis, { testNumbers: numbers });
    const post = Object.getOwnPropertyDescriptor(Worker.prototype, 'postMessage')?.value as (
      ...all: unknown[]
    ) => void;
    Worker.prototype.postMessage = function (this: Worker, ...all: unknown[]) {
      const [{ job, exposure }] = all as [{ job?: string; exposure?: unknown }];
      if (job === 'check') numbers.push(exposure ?? 'nothing');
      post.apply(this, all);
    };
  });
  await page.goto('/collection/new');
  const sheet = page.getByRole('dialog');
  const good = await pictureOf(rawCard(90, 330));
  const numbers = { ExposureTime: '1/30', FNumber: '18/10', ISOSpeedRatings: '1600' };
  const told = await sharp(good).withExif({ IFD2: numbers }).jpeg().toBuffer();
  const broken = Buffer.from(told);
  broken.fill(0xff, broken.indexOf('Exif') + 14, broken.indexOf('Exif') + 60);
  const files = [told, broken, good];
  for (const [index, file] of files.entries()) {
    await pick(sheet, file);
    await expect(main(sheet)).toHaveText('Looks good');
    if (index + 1 < files.length) await button(sheet, 'Take it again').click();
  }
  expect(await page.evaluate(() => (globalThis as WithNumbers).testNumbers)).toEqual([
    { seconds: 1 / 30, aperture: 1.8, iso: 1600 },
    'nothing',
    'nothing',
  ]);
});
