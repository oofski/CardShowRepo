import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';

import { holdCamera } from '../../apps/web/test/capture-camera.ts';
import { toJpeg } from '../../apps/worker/test/slab/draw.ts';
import { photographScene, type Scene, shine } from '../../apps/worker/test/slab/scenes.ts';
import { check, expect as expectSoon, takePicture, test } from './person.ts';

/** The phone looks at each photo itself, and a busy computer needs some seconds for that. */
const expect = expectSoon.configure({ timeout: 30_000 });

const button = (on: Page | Locator, name: string) => on.getByRole('button', { name, exact: true });

const SCENE: Scene = { ground: 'wood', card: { border: 0xf1f0ea }, seed: 7, light: 0.85 };
/** A photo of a card, with the light of the phone at this place of it. */
async function photoOf(scene: Partial<Scene>, light?: readonly [x: number, y: number]) {
  const { photo, corners } = await photographScene({ ...SCENE, ...scene });
  const lit = light ? shine(photo, corners, ...light, 80) : photo;
  return { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: await toJpeg(lit) };
}

test('a light on the card is taken away with a second photo, and buyers get what the phone has shown', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/photo');
  const sheet = page.getByRole('dialog');
  const pick = async (file: Awaited<ReturnType<typeof photoOf>>) =>
    sheet.getByLabel('Your photos').setInputFiles(file);
  await pick(await photoOf({}, [0.5, 0.5]));
  const covered = sheet.getByText(/^A light covers a part of the card, in the middle\./);
  await expect(covered).toBeVisible();
  await check(page);
  await takePicture(page, 'light-on-card');

  // Another card does not help, and the first photo stays.
  await button(sheet, 'Fix it with a second photo').click();
  await expect(sheet.getByText(/Turn off the light of the phone, and tilt the card/)).toBeVisible();
  await check(page);
  await takePicture(page, 'second-photo');
  await pick(await photoOf({ seed: 8, turn: 4 }));
  await expect(sheet.getByText(/^The second photo does not show the same side/)).toBeVisible();
  await expect(covered).toBeVisible();

  await button(sheet, 'Fix it with a second photo').click();
  await pick(await photoOf({ turn: 5, side: -5, light: 0.75 }, [0.75, 0.2]));
  await expect(sheet.getByText('The light is gone.')).toBeVisible();
  await expect(covered).toHaveCount(0);
  const studio = sheet.getByRole('img', { name: /^The finished picture/ });
  await expect(studio).toHaveAttribute('data-finished', 'true');
  await takePicture(page, 'light-is-gone');
  const shown = await studio
    .locator('canvas')
    .evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL('image/png').split(',')[1]);
  await button(sheet, 'Looks good').click();
  await button(sheet, 'Leave it out').click();

  await button(page, 'It is not in the list').click();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Player').fill('Theo Marsh');
  await page.getByLabel('Year').fill('2023-24');
  await page.getByLabel('Brand').fill('Panini');
  await page.getByLabel('Set', { exact: true }).fill('Prizm');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const mine = async () => {
    const [item] = (await seller.ask('GET /v1/items')).items;
    if (item === undefined) return undefined;
    const { photos } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: item.id } });
    return photos[0];
  };
  await expect.poll(async () => (await mine())?.status, { timeout: 40_000 }).toBe('ready');
  const url = (await mine())?.links?.large ?? '';
  const made = Buffer.from(await (await fetch(url)).arrayBuffer());
  const { width } = await sharp(Buffer.from(shown ?? '', 'base64')).metadata();
  const pixels = async (file: Buffer) => sharp(file).resize(width).removeAlpha().raw().toBuffer();
  const [phone, server] = [await pixels(Buffer.from(shown ?? '', 'base64')), await pixels(made)];
  const off = phone.reduce((sum, value, i) => sum + Math.abs(value - (server[i] ?? 0)), 0);
  expect(off / phone.length).toBeLessThan(4);
});

test('people can go on with a light on the card, and the light of the phone is off for the photo', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/health');
  const camera = await holdCamera(page, { torch: true });
  await page.goto('/sell/photo');
  const sheet = page.getByRole('dialog');
  await expect(sheet.locator('video')).toBeVisible();
  // As much of it as the camera sees.
  const { buffer } = await photoOf({}, [0.5, 0.5]);
  await camera.show(await sharp(buffer).resize(1_080, 1_920).jpeg({ quality: 90 }).toBuffer());
  const light = button(sheet, 'Light. It makes white spots on cards.');
  await light.click();
  await expect(sheet.getByText(/It goes off for the photo\./)).toBeVisible();
  expect(await camera.settings()).toMatchObject({ torch: true });
  await button(sheet, 'Take the photo').click();
  await expect(sheet.getByText(/^A light covers a part of the card/)).toBeVisible();
  expect(await camera.settings()).toMatchObject({ torch: false });
  await button(sheet, 'Fix it with a second photo').click();
  await button(sheet, 'Go on without it').click();
  await expect(sheet.getByText(/^A light covers a part of the card/)).toBeVisible();
  await button(sheet, 'Looks good').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
});
