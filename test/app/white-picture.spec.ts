import type { Page } from '@playwright/test';
import sharp from 'sharp';

import { photograph, rawCard, toJpeg } from '../../apps/worker/test/slab/draw.ts';
import {
  check,
  cutConnection,
  expect,
  type Person,
  restoreConnection,
  stopTime,
  takePicture,
  test,
} from './person.ts';

// The picture of an own card on white, for other stores. The worker makes it, and buyers see no change.

const ROUTE = /\/v1\/items\/[^/]+\/photos\/[^/]+\/white$/;
const side = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const ask = (page: Page, name: string) =>
  side(page, name).getByRole('button', { name: /^White picture for other stores/ });
const link = (page: Page, name: string) =>
  side(page, name).getByRole('link', { name: 'Open the white picture' });

const photosOf = async (seller: Person, itemId: string) =>
  (await seller.ask('GET /v1/items/{itemId}', { path: { itemId } })).photos;

/** Uploads a photo and waits until the worker is done with it. */
async function addPhoto(
  seller: Person,
  itemId: string,
  kind: 'front' | 'back' | 'other',
  file: Buffer,
): Promise<void> {
  const { photo, upload } = await seller.ask('POST /v1/items/{itemId}/photos', {
    path: { itemId },
    body: { kind, contentType: 'image/jpeg', bytes: file.length },
  });
  const { method, url, headers } = upload;
  await fetch(url, { method, headers, body: new Uint8Array(file) });
  const path = { itemId, photoId: photo.id };
  await seller.ask('POST /v1/items/{itemId}/photos/{photoId}/uploaded', { path, body: {} });
  await expect
    .poll(async () => (await photosOf(seller, itemId)).find(({ id }) => id === photo.id)?.status, {
      timeout: 30_000,
    })
    .toBe('ready');
}

const drawCard = async () => toJpeg(await photograph(rawCard(300, 300)));

test('a seller gets a picture on white of the front and the back, also of a card on hold', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { slab: null });
  const card = await drawCard();
  await addPhoto(seller, id, 'front', card);
  await addPhoto(seller, id, 'back', card);
  await addPhoto(seller, id, 'other', card);
  const before = (await photosOf(seller, id)).map(({ settings, checks }) => ({ settings, checks }));
  const page = await seller.open(`/inventory/${id}`);
  await expect(ask(page, 'Front')).toBeVisible();
  await expect(ask(page, 'Back')).toBeVisible();
  await expect(ask(page, 'Another photo')).toHaveCount(0);

  await ask(page, 'Front').click();
  await expect(side(page, 'Front').getByText('One moment.')).toBeVisible();
  await expect(side(page, 'Back').getByText('One moment.')).toHaveCount(0);
  await expect(link(page, 'Front')).toBeVisible({ timeout: 30_000 });
  await expect(side(page, 'Front').getByText('One moment.')).toHaveCount(0);
  await expect(
    side(page, 'Front').getByText('Hold the picture to save it. The link works for up to an hour.'),
  ).toBeVisible();
  await expect(link(page, 'Front')).toHaveAttribute('target', '_blank');
  const picture = await fetch((await link(page, 'Front').getAttribute('href')) ?? '');
  const made = await sharp(Buffer.from(await picture.arrayBuffer())).metadata();
  expect(made).toMatchObject({ format: 'jpeg', width: 1_440, height: 2_200 });
  await link(page, 'Front').scrollIntoViewIfNeeded();
  await takePicture(page, 'white-picture');
  await page.setViewportSize({ width: 320, height: 640 });
  await check(page);
  await page.setViewportSize({ width: 1_440, height: 900 });
  await link(page, 'Front').scrollIntoViewIfNeeded();
  await takePicture(page, 'white-picture');

  // Buyers see what they saw before.
  expect(
    (await photosOf(seller, id)).map(({ settings, checks }) => ({ settings, checks })),
  ).toEqual(before);

  // Somebody has it on hold. Its photos stay as they are, and this changes none of them.
  const buyer = await people.addPerson();
  const { id: offerId } = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: id },
    body: { clientId: crypto.randomUUID(), amountCents: 40_000, channel: 'booth' },
  });
  await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
  await page.reload();
  await expect(ask(page, 'Back')).toBeVisible();
  await expect(side(page, 'Back').getByRole('button', { name: 'Delete' })).toHaveCount(0);
  await cutConnection(page);
  await expect(ask(page, 'Back')).toBeDisabled();
  await expect(ask(page, 'Back')).toContainText('Needs a connection');
  await restoreConnection(page);
  await ask(page, 'Back').click();
  await expect(link(page, 'Back')).toBeVisible({ timeout: 30_000 });
});

test('it asks every 2 seconds, for a minute at most, and then says so', async ({ people }) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { slab: null });
  await addPhoto(seller, id, 'front', await drawCard());
  const page = await seller.open(`/inventory/${id}`);
  await expect(ask(page, 'Front')).toBeVisible();
  await page.clock.install();
  await stopTime(page);
  let asked = 0;
  await page.route(ROUTE, async (route) => {
    asked += 1;
    const answer = await route.fetch();
    await route.fulfill({ response: answer, status: 202, json: { state: 'making' } });
  });
  const now = () => page.evaluate(() => Date.now());
  const start = await now();
  const late = side(page, 'Front').getByText('It is not ready yet. Try again soon.');
  await ask(page, 'Front').click();
  await expect(side(page, 'Front').getByText('One moment.')).toBeVisible();
  await ask(page, 'Front').scrollIntoViewIfNeeded();
  await takePicture(page, 'white-picture-wait');
  while (!(await late.isVisible())) await page.clock.runFor(250);
  const seconds = ((await now()) - start) / 1_000;
  expect([seconds >= 60, seconds < 65]).toEqual([true, true]);
  expect([asked > 15, asked <= 31]).toEqual([true, true]);
  const before = asked;
  await page.clock.runFor(10_000);
  expect(asked).toBe(before);
  await page.clock.resume();
  await check(page);
  // Another try works.
  await page.unroute(ROUTE);
  await ask(page, 'Front').click();
  await expect(link(page, 'Front')).toBeVisible();
});

test('a phone that was locked for a while asks once more before it gives up', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { slab: null });
  await addPhoto(seller, id, 'front', await drawCard());
  const page = await seller.open(`/inventory/${id}`);
  await expect(ask(page, 'Front')).toBeVisible();
  await page.clock.install();
  await stopTime(page);
  let asked = 0;
  await page.route(ROUTE, async (route) => {
    asked += 1;
    if (asked > 1) return route.continue();
    const answer = await route.fetch();
    return route.fulfill({ response: answer, status: 202, json: { state: 'making' } });
  });
  await ask(page, 'Front').click();
  await expect.poll(() => asked).toBe(1);
  await expect(side(page, 'Front').getByText('One moment.')).toBeVisible();
  const [photo] = await photosOf(seller, id);
  const path = { itemId: id, photoId: photo?.id ?? '' };
  const isThere = async () =>
    (await seller.ask('POST /v1/items/{itemId}/photos/{photoId}/white', { path })).state;
  await expect.poll(isThere, { timeout: 30_000 }).toBe('ready');
  await page.clock.fastForward(120_000);
  await page.clock.resume();
  await expect(link(page, 'Front')).toBeVisible();
  await expect(side(page, 'Front').getByText('It is not ready yet.')).toHaveCount(0);
});

test('the link goes when the picture on the page is another one', async ({ people }) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { slab: null });
  await addPhoto(seller, id, 'front', await drawCard());
  const page = await seller.open(`/inventory/${id}`);
  const picture = page.getByRole('region', { name: 'Photos' }).getByRole('img').first();
  await ask(page, 'Front').click();
  await expect(link(page, 'Front')).toHaveAttribute('href', /-1\.jpg\?/, { timeout: 30_000 });

  // Somebody else in the shop turns the card, and this phone only sees how it is afterwards.
  const [photo] = await photosOf(seller, id);
  const [a, b, c, d] = photo?.checks?.foundCorners ?? [];
  if (!a || !b || !c || !d) throw new Error('No corners');
  await seller.ask('PATCH /v1/items/{itemId}/photos/{photoId}', {
    path: { itemId: id, photoId: photo?.id ?? '' },
    body: { corners: [c, d, a, b] },
  });
  await expect
    .poll(async () => (await photosOf(seller, id))[0]?.status, { timeout: 30_000 })
    .toBe('ready');
  await expect(picture).toHaveAttribute('src', /\/1-large\.webp/);
  await expect(link(page, 'Front')).toBeVisible();
  await page.evaluate(() => {
    const { now } = Date;
    Date.now = () => now() + 60_000;
    dispatchEvent(new Event('visibilitychange'));
  });
  await expect(picture).toHaveAttribute('src', /\/2-large\.webp/);
  await expect(link(page, 'Front')).toHaveCount(0);
  await ask(page, 'Front').click();
  await expect(link(page, 'Front')).toHaveAttribute('href', /-2\.jpg\?/, { timeout: 30_000 });
});

test('there is no button without a studio picture', async ({ people }) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { slab: null });
  // Nobody can find a card on this one.
  const create = { width: 900, height: 1_200, channels: 3, background: '#806040' } as const;
  await addPhoto(seller, id, 'front', await sharp({ create }).jpeg().toBuffer());
  const page = await seller.open(`/inventory/${id}`);
  await expect(side(page, 'Front').getByText('We are not sure where the card is.')).toBeVisible();
  await expect(ask(page, 'Front')).toHaveCount(0);
});
