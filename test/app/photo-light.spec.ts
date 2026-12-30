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

/** `left`: the share of the light that is left there. `slope` and `lower`: where its edge goes. */
type Light = { left: number; isEverywhere?: boolean; slope?: number; lower?: number };
const linear = (v: number) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const display = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
/** Less light in a dim room, or in the shadow of a hand that lies across the photo. */
async function shade(
  photo: Buffer,
  { left, isEverywhere = false, slope = 0.6, lower = 0 }: Light,
): Promise<Buffer> {
  const { data, info } = await sharp(photo).raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // Its edge goes from the lower left to the upper right, or the other way round, and is a little soft.
      const into = (x / width - 0.5) * slope + y / height - 0.5 - lower;
      const depth = isEverywhere ? 1 : Math.max(0, Math.min(1, into / 0.012 + 0.5));
      const share = 1 - depth * (1 - left);
      for (let c = 0; c < 3; c += 1) {
        const at = (y * width + x) * 3 + c;
        data[at] = Math.round(display(linear(data[at] ?? 0) * share));
      }
    }
  }
  return toJpeg({ data: new Uint8Array(data), width, height, channels: 3 });
}
/** One that stays, one that can be taken back, one that is only just so, and a dark room. */
const DEEP = { left: 0.1 };
const WEAK = { left: 0.6, slope: 0.4 };
const ALMOST = { left: 0.45, lower: 0.1 };
const DIM = { left: 0.01, isEverywhere: true };

/** Lets the one that looks at the photos wait before it begins with a job, as on a slow phone. */
const slowDown = (page: Page, waits: { light?: number; finish?: number }) =>
  page.addInitScript((ms: Record<string, number>) => {
    const post = Object.getOwnPropertyDescriptor(Worker.prototype, 'postMessage')?.value as (
      ...all: unknown[]
    ) => void;
    Worker.prototype.postMessage = function (this: Worker, ...all: unknown[]) {
      const [{ job }] = all as [{ job?: string }];
      setTimeout(() => post.apply(this, all), ms[job ?? ''] ?? 0);
    };
  }, waits);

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
  // In a low window the buttons would cover the picture that they are about.
  await page.setViewportSize({ width: 320, height: 380 });
  await expect(sheet.locator('.fit-bar')).toHaveCSS('position', 'static');
  await page.setViewportSize({ width: 390, height: 844 });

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

test('buyers get the picture that the phone has shown, with a shadow on it and without', async ({
  people,
}) => {
  test.slow();
  const seller = await people.addSeller();
  const { id } = await seller.ask('POST /v1/items', {
    body: {
      sellerId: seller.sellerId,
      card: {
        sport: 'basketball',
        brand: 'Panini',
        year: '2023-24',
        setName: 'Prizm',
        player: 'Theo Marsh',
      },
    },
  });
  const page = await seller.open(`/inventory/${id}`);
  const sheet = page.getByRole('dialog');
  const good = await pictureOf(rawCard(90, 330));
  const seen: Record<string, Buffer> = {};
  await button(page, 'Front and back').click();
  // A smaller copy of the photo can say something else about each of the two.
  for (const [side, light] of [
    ['front', WEAK],
    ['back', ALMOST],
  ] as const) {
    await expect(
      sheet.getByRole('heading', { name: new RegExp(`^${side} of`, 'i') }),
    ).toBeVisible();
    await pick(sheet, await shade(good, light));
    await expect(sheet.getByText(LIGHTENED).or(sheet.getByText(SHADOW.card))).toBeVisible();
    await expect(studioOf(sheet)).toHaveAttribute('data-finished', 'true');
    const shown = await studioOf(sheet)
      .locator('canvas')
      .evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL('image/png').split(',')[1]);
    seen[side] = Buffer.from(shown ?? '', 'base64');
    await button(sheet, 'Looks good').or(button(sheet, 'Use it anyway')).click();
  }
  await expect(sheet).toHaveCount(0);
  const photos = async () => (await get(seller, id)).photos;
  await expect
    .poll(async () => (await photos()).filter(({ status }) => status === 'ready').length, {
      timeout: 40_000,
    })
    .toBe(2);
  for (const { kind, links } of await photos()) {
    const phone = seen[kind] ?? Buffer.alloc(0);
    const { width } = await sharp(phone).metadata();
    const pixels = async (file: Buffer) => sharp(file).resize(width).removeAlpha().raw().toBuffer();
    const made = Buffer.from(await (await fetch(links?.large ?? '')).arrayBuffer());
    const [a, b] = [await pixels(phone), await pixels(made)];
    const off = a.reduce((sum, value, i) => sum + Math.abs(value - (b[i] ?? 0)), 0) / a.length;
    expect(off, kind).toBeLessThan(4);
  }
});

test('a slab is never saved by itself while nobody knows how its light is', async ({ people }) => {
  test.slow();
  const seller = await people.addSeller();
  const { id } = await seller.ask('POST /v1/items', {
    body: { sellerId: seller.sellerId, slab: { grader: 'PSA', certNumber: '41852963' } },
  });
  const page = await seller.open('/health');
  // The second look takes longer than the app waits for most other things.
  await slowDown(page, { light: 6_000 });
  await page.goto(`/inventory/${id}`);
  const sheet = page.getByRole('dialog');
  await button(page, 'Front and back').click();
  await pick(sheet, await shade(await pictureOf(psaInView('41852963')), DEEP));
  await expect(sheet.getByText(SHADOW.slab)).toBeVisible();
  await button(sheet, 'Set the corners').click();
  await button(sheet, 'It fits').click();
  await expect(button(sheet, 'Use it anyway')).toBeVisible();
  await expect(sheet.getByText(SHADOW.slab)).toBeVisible();
  await expect(sheet.getByRole('heading', { name: /^Front of/ })).toBeVisible();
});

test('nobody is asked about a lightened picture before it is there', async ({ people }) => {
  const casey = await people.addPerson();
  const page = await casey.open('/health');
  await slowDown(page, { finish: 4_000 });
  await page.goto('/collection/new');
  const sheet = page.getByRole('dialog');
  await pick(sheet, await shade(await pictureOf(rawCard(90, 330)), WEAK));
  await expect(sheet.getByText('One moment.')).toBeVisible();
  await expect(studioOf(sheet)).toHaveAttribute('data-finished', 'false');
  await expect(sheet.getByText(LIGHTENED)).toHaveCount(0);
  await expect(sheet.getByText(LIGHTENED)).toBeVisible();
  await expect(studioOf(sheet)).toHaveAttribute('data-finished', 'true');
});
