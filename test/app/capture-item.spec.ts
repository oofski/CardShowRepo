import type { Page, Route } from '@playwright/test';
import sharp, { type Sharp } from 'sharp';

import {
  holdCamera,
  pictureOf,
  psaInView,
  slabInView,
} from '../../apps/web/test/capture-camera.ts';
import { jpegBlock, phoneExif } from '../../apps/worker/test/photo-fixtures.ts';
import { code, print } from '../../apps/worker/test/slab/draw.ts';
import {
  check,
  cutConnection,
  expect as expectSoon,
  loseAnswer,
  type Person,
  refuse,
  restoreConnection,
  stopTime,
  takePicture,
  test,
} from './person.ts';

/** The phone looks at each photo itself, and a busy computer needs some seconds for that. */
const expect = expectSoon.configure({ timeout: 15_000 });

const button = (page: Page | ReturnType<Page['getByRole']>, name: string | RegExp) =>
  page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
const price = (page: Page) => page.getByLabel('Asking price');
const save = (page: Page) => button(page, 'Save');
const seenBy = (page: Page, name: RegExp) => page.getByRole('radio', { name });
const get = (seller: Person, itemId: string) =>
  seller.ask('GET /v1/items/{itemId}', { path: { itemId } });
const patch = (
  seller: Person,
  itemId: string,
  body: Parameters<typeof seller.ask<'PATCH /v1/items/{itemId}'>>[1]['body'],
) => seller.ask('PATCH /v1/items/{itemId}', { path: { itemId }, body });
const pick = (sheet: ReturnType<Page['getByRole']>, buffer: Buffer, name = 'photo.jpg') =>
  sheet.getByLabel('Your photos').setInputFiles({ name, mimeType: 'image/jpeg', buffer });
/** A slab that was only scanned. */
const addScanned = (seller: Person, certNumber: string, more = {}) =>
  seller.ask('POST /v1/items', {
    body: {
      sellerId: seller.sellerId,
      slab: { grader: 'PSA', certNumber, grade: '9' },
      priceCents: 5_000,
      ships: false,
      ...more,
    },
  });

test('names one slab after the other: found in the list, the same as the last one, or typed in @iphone', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: '214' });
  const other = await people.addSeller();
  const known = await people.addItem(other); // published, so the catalog has it
  const [third, second, first] = [
    await addScanned(seller, '10000003'),
    await addScanned(seller, '10000002'),
    await addScanned(seller, '10000001'),
  ];
  const page = await seller.open(`/inventory/${first.id}`);
  await page.getByRole('searchbox').fill(known.player);
  await page.getByRole('searchbox').press('Enter');
  await button(page, new RegExp(known.player)).click();
  await expect(page.getByRole('heading', { name: 'Is this your card?' })).toBeVisible();
  // Nobody sees it unless somebody says so.
  await expect(seenBy(page, /^Only my shop/)).toBeChecked();
  await seenBy(page, /^Everyone, for sale now/).check();
  await expect(page.getByText(/^Booth 214 at Card Show/).first()).toBeVisible();
  await button(page, 'Save, and the next one').click();

  await expect(page).toHaveURL(`/inventory/${second.id}`);
  expect(await get(seller, first.id)).toMatchObject({
    card: { player: known.player },
    visibility: 'live',
  });
  await expect(page.getByLabel('Certificate number')).toHaveValue('10000002');
  await button(page, 'Same card as the last one').click();
  // What somebody has chosen last is chosen for the next new card.
  await expect(seenBy(page, /^Everyone, for sale now/)).toBeChecked();
  await seenBy(page, /^Only my shop/).check();
  await button(page, 'Save, and the next one').click();

  await expect(page).toHaveURL(`/inventory/${third.id}`);
  expect(await get(seller, second.id)).toMatchObject({
    card: { player: known.player },
    visibility: 'private',
  });
  await button(page, 'It is not in the list').click();
  await page.getByLabel('Player').fill('Dre Holloway');
  await page.getByLabel('Year').fill('2023');
  await page.getByLabel('Brand').fill('Topps');
  await page.getByLabel('Set', { exact: true }).fill('Chrome');
  // It is the last one without a name.
  await expect(button(page, 'Save, and the next one')).toHaveCount(0);
  await save(page).click();
  await expect(page.getByText('Please choose one.')).toBeVisible();
  await expect(page.getByLabel('Sport')).toBeFocused();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Serial number').fill('7/50');
  await save(page).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your card', exact: true })).toBeVisible();
  expect(await get(seller, third.id)).toMatchObject({
    card: { player: 'Dre Holloway', sport: 'basketball' },
    serial: '7/50',
    slab: { certNumber: '10000003', grade: '9' },
  });
  await expect(button(page, 'Sold')).toBeVisible();
});

test('a card keeps its name when somebody only looks for another one', async ({ people }) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const page = await seller.open(`/inventory/${id}`);
  for (const isFar of [false, true]) {
    await button(page, 'It is another one').click();
    await expect(page.getByRole('heading', { name: 'Which card is it?' })).toBeVisible();
    if (isFar) {
      await button(page, 'It is not in the list').click();
      await page.getByLabel('Player').fill('Somebody Else');
    }
    await button(page, 'Leave it as it was').click();
    await expect(page.getByRole('heading', { name: 'Your card', exact: true })).toBeVisible();
    await expect(page.getByRole('main')).toContainText(player);
    await expect(button(page, 'Sold')).toBeVisible();
  }
  // What was typed is gone, too.
  await button(page, 'It is another one').click();
  await check(page);
  await button(page, 'It is not in the list').click();
  await expect(page.getByLabel('Player')).toHaveValue(player);
});

test('a number that belongs to another card is asked, and the answer counts', async ({
  people,
}) => {
  const other = await people.addSeller();
  const seller = await people.addSeller();
  const known = await people.addItem(other);
  const { card } = await get(other, known.id);
  const { id } = await addScanned(seller, '10000011');
  const page = await seller.open(`/inventory/${id}`);
  await button(page, 'It is not in the list').click();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Player').fill('Somebody Else');
  await page.getByLabel('Year').fill('2024-25');
  await page.getByLabel('Brand').fill('Panini');
  await page.getByLabel('Set', { exact: true }).fill('Prizm');
  await page.getByLabel('Card number').fill(card?.cardNumber ?? '');
  await page.getByLabel('Parallel').fill('Silver');
  await save(page).click();
  await expect(page.getByText(`Under this number there is ${known.player}.`)).toBeVisible();
  await check(page);
  await button(page, 'Yes, that one').click();
  await expect(page.getByRole('main')).toContainText(known.player);
  await save(page).click();
  await expect(page.getByRole('heading', { name: 'Your card', exact: true })).toBeVisible();
  expect((await get(seller, id)).card?.id).toBe(card?.id);

  // The same for a card that is typed in from the start: it waits on the phone until somebody has answered.
  await page.goto('/sell/type');
  await button(page, 'It is not in the list').click();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Player').fill('Somebody Else');
  await page.getByLabel('Year').fill('2024-25');
  await page.getByLabel('Brand').fill('Panini');
  await page.getByLabel('Set', { exact: true }).fill('Prizm');
  await page.getByLabel('Card number').fill(card?.cardNumber ?? '');
  await page.getByLabel('Parallel').fill('Silver');
  await save(page).click();
  await expect(page.getByText(`The catalog has ${known.player} under this number.`)).toBeVisible();
  await check(page);
  await button(page, 'Yes, that one').click();
  await expect(page.getByText('Saved. Buyers do not see it yet.')).toBeVisible();
  expect((await seller.ask('GET /v1/items')).items.map((one) => one.card?.id)).toEqual([
    card?.id,
    card?.id,
  ]);
});

test('somebody else has changed it: what was typed stays, and nothing is overwritten silently', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const others = [await people.addItem(seller), await people.addItem(seller)] as const;
  const { id } = await people.addItem(seller, { serial: '12/99' });
  const page = await seller.open(`/inventory/${id}`);
  await price(page).fill('410');
  await patch(staff, id, {
    version: (await get(staff, id)).version,
    priceCents: 40_000,
    serial: '13/99',
  });
  await save(page).click();
  await expect(
    page.getByText('Somebody on your team changed this at the same moment.'),
  ).toBeVisible();
  await expect(price(page)).toHaveValue('410');
  await expect(page.getByText('Now: $400')).toBeVisible();
  // Nobody has typed there, so it shows what the other one has saved.
  await expect(page.getByLabel('Serial number')).toHaveValue('13/99');
  expect((await get(seller, id)).priceCents).toBe(40_000);
  await check(page);
  await save(page).click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Now:/)).toHaveCount(0);
  expect(await get(seller, id)).toMatchObject({ priceCents: 41_000, serial: '13/99' });

  // An answer gets lost. The second try is refused as the change of somebody else, and it was this phone.
  await loseAnswer(page, 'PATCH /v1/items/{itemId}');
  await price(page).fill('$1,250');
  // The API writes it as 14/99.
  await page.getByLabel('Serial number').fill('14 / 99');
  await save(page).click();
  await expect(price(page)).toHaveValue('1,250');
  await expect(page.getByLabel('Serial number')).toHaveValue('14/99');
  await expect(button(page, 'Sold')).toBeVisible();
  await expect(page.getByText('Somebody on your team')).toHaveCount(0);
  expect(await get(seller, id)).toMatchObject({ priceCents: 125_000, serial: '14/99' });

  // Both have given a scanned slab its name.
  const [mine, theirs] = await Promise.all(
    others.map(async (one) => (await get(seller, one.id)).card),
  );
  const { id: scanned, version } = await addScanned(seller, '10000041');
  await page.goto(`/inventory/${scanned}`);
  await page.getByText('Your last cards').click();
  await button(page, new RegExp(others[0].player)).click();
  await patch(staff, scanned, { version, cardId: theirs?.id });
  await save(page).click();
  await expect(page.getByText(`Now: ${others[1].player}`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Is this your card?' })).toBeVisible();
  expect((await get(seller, scanned)).card?.id).toBe(theirs?.id);
  await save(page).click();
  await expect(page.getByText(/^Now:/)).toHaveCount(0);
  await expect.poll(async () => (await get(seller, scanned)).card?.id).toBe(mine?.id);

  await page.goto(`/inventory/${id}`);
  await price(page).fill('1,25');
  await save(page).click();
  await expect(page.getByText('Write it as 40 or 40.50.')).toBeVisible();
  expect((await get(seller, id)).priceCents).toBe(125_000);
  await price(page).fill('0');
  await save(page).click();
  await button(page.getByRole('dialog', { name: 'Really $0?' }), 'No').click();
  expect((await get(seller, id)).priceCents).toBe(125_000);
});

test('a card that others cannot see says why, and the rest is saved', async ({ people, world }) => {
  const seller = await people.addSeller({ table: null });
  const staff = await people.addStaff(seller);
  const { id } = await addScanned(seller, '10000021');
  const page = await seller.open(`/inventory/${id}`);
  await price(page).fill('75');
  await seenBy(page, /^Everyone/).check();
  await save(page).click();
  await expect(
    page.getByText('First say which card this is, and its grade. The rest is saved.'),
  ).toBeVisible();
  await check(page);
  expect(await get(seller, id)).toMatchObject({ priceCents: 7_500, visibility: 'private' });

  // Without a table there is no next show.
  await seenBy(page, /^At my next show/).check();
  await expect(page.getByText('You have no booth at a show that is still to come.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add my booth' })).toHaveAttribute(
    'href',
    '/seller/tables',
  );

  // It was meant to be sent, and nobody can pay online now.
  const { id: sent } = await people.addItem(seller, { visibility: 'private' });
  await world.query('update app.items set ships = true where id = $1', [sent]);
  await page.goto(`/inventory/${sent}`);
  await seenBy(page, /^Everyone/).check();
  await save(page).click();
  await expect(
    page.getByText('Nobody can buy online at the moment. Publish it for the booth only?'),
  ).toBeVisible();
  await button(page, 'Yes, for the booth only').click();
  await expect.poll(async () => (await get(seller, sent)).visibility).toBe('live');
  expect((await get(seller, sent)).ships).toBe(false);
  await expect(page.getByText('Nobody can buy online')).toHaveCount(0);
  await expect(button(page, 'Sold')).toBeVisible();

  // The plan is full.
  await world.query(
    `insert into app.items (id, seller_id, card_id, price_cents, visibility, ships)
       select gen_random_uuid(), seller_id, card_id, 100, 'live', false
       from app.items, generate_series(1, 49) where id = $1`,
    [sent],
  );
  const { id: last } = await people.addItem(seller, { visibility: 'private' });
  for (const [who, isOwner] of [
    [seller, true],
    [staff, false],
  ] as const) {
    const phone = await who.open(`/inventory/${last}`);
    await seenBy(phone, /^Coming soon/).check();
    await save(phone).click();
    await expect(phone.getByText('Your plan has no room for one more card.')).toBeVisible();
    // Only the owner gets to that page.
    await expect(phone.getByRole('link', { name: 'See the plan' })).toHaveCount(isOwner ? 1 : 0);
  }
});

test('what a card has cost is hidden until the owner taps, and the staff never learn it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const { id } = await people.addItem(seller, { costCents: 31_700 });
  const page = await seller.open(`/inventory/${id}`);
  await expect(page.getByText('Your cost')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('317');
  expect(await page.content()).not.toContain('value="317"');
  await button(page, 'Show').click();
  await expect(page.getByLabel('Your cost')).toHaveValue('317');
  await page.getByLabel('Your cost').fill('320');
  await save(page).click();
  await expect.poll(async () => (await get(seller, id)).costCents).toBe(32_000);
  await expect(button(page, 'Show')).toBeVisible(); // hidden again
  // Without a connection it is there too, because buyers bargain in halls without Wi-Fi.
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await cutConnection(page);
  await page.reload();
  await expect(page.getByText('No connection. This is how it was')).toBeVisible();
  await button(page, 'Show').click();
  await expect(page.getByLabel('Your cost')).toHaveValue('320');
  // A photo waits on the phone, like a sale.
  await expect(page.getByText('You see them when there is a connection.')).toBeVisible();
  await button(page, 'One more').click();
  await pick(page.getByRole('dialog'), await pictureOf([]));
  await button(page.getByRole('dialog'), 'Use this photo').click();
  await expect(page.getByText('1 photo waits on this phone to be sent.')).toBeVisible();
  await price(page).fill('500');
  await expect(save(page).or(button(page, /^Save/))).toBeDisabled();

  const theirs = await staff.open(`/inventory/${id}`);
  await expect(price(theirs)).toBeVisible();
  await expect(theirs.getByText('Your cost')).toHaveCount(0);
  await price(theirs).fill('430');
  await save(theirs).click();
  await expect.poll(async () => (await get(seller, id)).priceCents).toBe(43_000);
});

test('on hold, sold, taken down by us, and with a number that looks wrong', async ({ people }) => {
  const seller = await people.addSeller();
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
  const held = await people.addItem(seller);
  const { id: offerId } = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: held.id },
    body: { amountCents: 38_000, channel: 'booth' },
  });
  await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
  const page = await seller.open(`/inventory/${held.id}`);
  await expect(page.getByText(/^On hold for Jordan Lee \(@\w+\) until /)).toBeVisible();
  await expect(page.getByRole('link', { name: 'See the offer' })).toHaveAttribute(
    'href',
    `/deals/offers/${offerId}`,
  );
  await expect(price(page)).toHaveCount(0);
  await expect(button(page, 'More')).toHaveCount(0);
  await page.getByLabel('Your cost').fill('12');
  await save(page).click();
  await expect.poll(async () => (await get(seller, held.id)).costCents).toBe(1_200);
  await check(page);
  await button(page, 'Sold').click();
  await button(page.getByRole('dialog'), 'Yes, sold for $380').click();
  await expect(page.getByText('This card is sold.')).toBeVisible();
  await expect(button(page, 'Sold')).toHaveCount(0);

  const slab = { grader: 'PSA', certNumber: '10000031', grade: '10' } as const;
  const twice = await people.addItem(seller, { slab });
  const removed = await people.addItem(seller, { slab });
  const note = 'The serial number does not fit.';
  const admin = await people.addAdmin();
  await admin.ask('POST /v1/admin/items/{itemId}/removal', {
    path: { itemId: removed.id },
    body: { reason: 'wrong_card', note },
  });
  await page.goto(`/inventory/${removed.id}`);
  await expect(
    page.getByText('We have taken this card down, and only your shop sees it.'),
  ).toContainText(note);
  await expect(page.getByText('It is another card than the one that you describe.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Answer us' })).toHaveAttribute(
    'href',
    '/account/notices',
  );
  await expect(page.getByText('This number is also on another card here.')).toBeVisible();
  await check(page);
  await page.goto(`/inventory/${twice.id}`);
  await expect(page.getByText('This number is also on another card here.')).toBeVisible();
});

test('somebody gets it on hold while its seller types: it can be sold, and nothing typed is lost', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
  const { id } = await people.addItem(seller);
  const page = await seller.open(`/inventory/${id}`);
  await price(page).fill('500');
  const { id: offerId } = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: id },
    body: { amountCents: 38_000, channel: 'booth' },
  });
  const { hold } = await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
  await save(page).click();
  await expect(page.getByText('Only your cost can be changed now.')).toBeVisible();
  await expect(price(page)).toHaveCount(0);
  await expect(button(page, 'More')).toHaveCount(0);
  await expect(button(page, 'Sold')).toBeVisible();
  await expect(save(page)).toHaveCount(0);
  await check(page);
  expect((await get(seller, id)).priceCents).toBe(42_000);

  // The buyer does not come. Whoever looks at the page a minute later has what they had typed.
  await seller.ask('POST /v1/reservations/{reservationId}/cancel', {
    path: { reservationId: hold?.id ?? '' },
  });
  await page.evaluate(() => {
    const { now } = Date;
    Date.now = () => now() + 60_000;
    dispatchEvent(new Event('visibilitychange'));
  });
  await expect(price(page)).toHaveValue('500');
  await expect(save(page)).toBeVisible();
  await expect(page.getByText('it cannot be changed now')).toHaveCount(0);
});

test('somebody who works for two shops reads where the card of each one is', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller({ table: '214' });
  const other = await people.addSeller({ table: 'B7' });
  await people.addItem(seller, { visibility: 'private' });
  await world.query(
    `insert into app.seller_members (id, seller_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'staff')`,
    [other.sellerId, seller.id],
  );
  const { id } = await addScanned(other, '10000051');
  const page = await seller.open(`/inventory/${id}`);
  await expect(page.getByText(/^Booth B7 at Card Show/).first()).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('214');
  // Nor are the cards of the own shop offered, which the other one cannot take.
  await expect(page.getByRole('heading', { name: 'Which card is it?' })).toBeVisible();
  await expect(button(page, 'Same card as the last one')).toHaveCount(0);
});

test('takes a card down and deletes it, and never one that somebody has made an offer for', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const buyer = await people.addPerson();
  const [wanted, plain] = [await people.addItem(seller), await people.addItem(seller)];
  await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: wanted.id },
    body: { amountCents: 38_000, channel: 'booth' },
  });
  const page = await seller.open(`/inventory/${wanted.id}`);
  await button(page, 'More').click();
  await check(page);
  await expect(page.getByRole('link', { name: 'See it as a buyer' })).toHaveAttribute(
    'href',
    `/items/${wanted.id}`,
  );
  await button(page, 'Delete').click();
  await button(page.getByRole('dialog', { name: `Delete ${wanted.player}?` }), 'Delete it').click();
  const refused = page.getByRole('dialog', { name: 'It was not deleted' });
  await expect(refused).toContainText('Somebody has made an offer for this card');
  await button(refused, 'All right').click();
  await button(page, 'More').click();
  // What else somebody is typing stays, and is not saved with it.
  await button(page.getByRole('dialog', { name: 'More' }), 'Close').click();
  await price(page).fill('444');
  await stopTime(page);
  await button(page, 'More').click();
  await button(page, 'Take it down').click();
  await button(
    page.getByRole('dialog', { name: /^1 person has an open offer/ }),
    'Take it down',
  ).click();
  await page.clock.resume();
  await expect(page.getByText('Only your shop sees it now.')).toBeVisible();
  await expect(seenBy(page, /^Only my shop/)).toBeChecked();
  await expect(price(page)).toHaveValue('444');
  expect(await get(seller, wanted.id)).toMatchObject({ priceCents: 42_000, visibility: 'private' });

  await page.goto(`/inventory/${plain.id}`);
  await button(page, 'More').click();
  await button(page, 'Delete').click();
  const question = page.getByRole('dialog', { name: `Delete ${plain.player}?` });
  await button(question, 'Keep it').click();
  await loseAnswer(page, 'DELETE /v1/items/{itemId}');
  await button(page, 'More').click();
  await button(page, 'Delete').click();
  await button(question, 'Delete it').click();
  await expect(page).toHaveURL('/inventory');
  await expect(page.getByText('Deleted.')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(plain.player);
  await page.goto(`/inventory/${plain.id}`);
  await expect(page.getByText('This is not here any more.')).toBeVisible();
});

/** The page of a card, and a phone with a camera of ours. */
async function openPhotos(seller: Person, itemId: string) {
  const page = await seller.open('/health');
  const camera = await holdCamera(page);
  await page.goto(`/inventory/${itemId}`);
  return { page, camera, sheet: page.getByRole('dialog') };
}

/** A photo from another phone. */
async function sendPhoto(
  seller: Person,
  itemId: string,
  kind: 'front' | 'back' | 'other',
  file: Buffer,
): Promise<void> {
  const path = { itemId };
  const { photo, upload } = await seller.ask('POST /v1/items/{itemId}/photos', {
    path,
    body: { kind, contentType: 'image/jpeg', bytes: file.length },
  });
  await fetch(upload.url, { method: 'PUT', headers: upload.headers, body: new Uint8Array(file) });
  await seller.ask('POST /v1/items/{itemId}/photos/{photoId}/uploaded', {
    path: { ...path, photoId: photo.id },
    body: {},
  });
}

test('front and back from the camera become pictures, and a corner can be put right by finger', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const { page, camera, sheet } = await openPhotos(seller, id);
  await button(page, 'Front and back').click();
  await camera.show(await pictureOf(psaInView('41852963')));
  await expect(sheet.getByText('Good. Take the photo.')).toBeVisible();
  await check(page);
  await button(sheet, 'Take the photo').click();
  // The phone is sure, so nobody has to look at it.
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();

  // The edge is hard to see on a sheet that is as light as the slab. So a person shows it.
  await camera.show(await pictureOf(slabInView(print(20, 25, 14)), { table: 0xc9c9c4 }));
  await button(sheet, 'Take the photo').click();
  await expect(button(sheet, 'It fits')).toBeVisible();
  await check(page);
  await takePicture(page, 'corners');
  const corner = button(sheet, /^Top left corner/);
  const box = await corner.boundingBox();
  const [x, y] = [(box?.x ?? 0) + 10, (box?.y ?? 0) + 30];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 90, { steps: 5 });
  await expect(page.locator('.loupe')).toBeVisible();
  await takePicture(page, 'loupe');
  await page.mouse.up();
  const after = await corner.boundingBox();
  // It moves with the finger, also when that has not touched its middle.
  expect((after?.x ?? 0) - (box?.x ?? 0)).toBeCloseTo(60, 0);
  expect((after?.y ?? 0) - (box?.y ?? 0)).toBeCloseTo(90, 0);
  // The keys do the same.
  await corner.focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('ArrowUp');
  const moved = await corner.boundingBox();
  expect(moved?.x).toBeLessThan(after?.x ?? 0);
  expect(moved?.y).toBeLessThan(after?.y ?? 0);
  await button(sheet, 'It fits').click();
  await expect(sheet).toHaveCount(0);

  await expect
    .poll(async () => (await get(seller, id)).photos.map(({ status }) => status), {
      timeout: 30_000,
    })
    .toEqual(['ready', 'ready']);
  const { photos } = await get(seller, id);
  const front = photos.find(({ kind }) => kind === 'front');
  const back = photos.find(({ kind }) => kind === 'back');
  expect(front).toMatchObject({
    corners: null,
    certCheck: 'match',
    checks: { cornerState: 'found' },
  });
  expect(back?.checks?.cornerState).toBe('set');
  expect(back?.corners).toHaveLength(4);
  // The page looks by itself until the pictures are there.
  await expect(page.getByText('The code in the photo has this number.')).toBeVisible();
  await expect(page.getByText('We are making the picture.')).toHaveCount(0);
  await expect(page.getByRole('img', { name: /^Front of/ })).toBeVisible();

  // Where the finger has put it, and not where the phone had found it.
  const [topLeft, , , bottomLeft] = back?.corners ?? [];
  expect(topLeft?.[0]).toBeGreaterThan((bottomLeft?.[0] ?? 0) + 100);

  // Nobody can read a number on this side, so a person compares it.
  const group = page.getByRole('group', { name: 'Back', exact: true });
  await button(group, 'Yes, I compared it').click();
  await expect(group.getByText('You have compared the number.')).toBeVisible();
  await button(group, 'Delete').click();
  await button(sheet, 'Delete it').click();
  await expect(group).toHaveCount(0);
  expect((await get(seller, id)).photos).toHaveLength(1);
});

test('one side is added later, or taken again, without the other one', async ({ people }) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller, { hasPhoto: true });
  const { page, sheet } = await openPhotos(seller, id);
  await expect(page.getByRole('img', { name: /^Front of/ })).toBeVisible();
  await expect(button(page, 'Front and back')).toHaveCount(0);
  await button(page, 'Add the back').click();
  await expect(sheet.getByRole('heading', { name: `Back of ${player}` })).toBeVisible();
  // Light enough: a dark table alone would be a photo that is too dark.
  await pick(sheet, await pictureOf([], { table: 0xc9c9c4 }));
  await button(sheet, 'It fits').click();
  await expect(sheet).toHaveCount(0);
  await expect(button(page, 'Add the back')).toHaveCount(0);
  await button(page.getByRole('group', { name: 'Front', exact: true }), 'Take it again').click();
  await expect(sheet.getByRole('heading', { name: `Front of ${player}` })).toBeVisible();
  await button(sheet, 'Close').click();
  await expect
    .poll(async () => (await get(seller, id)).photos.map(({ kind }) => kind).toSorted())
    .toEqual(['back', 'front']);
  await expect(button(page, 'One more')).toBeVisible();
  await check(page);
});

test('says one thing that makes the photo better, and nobody has to listen', async ({ people }) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const { page, camera, sheet } = await openPhotos(seller, id);
  await button(page, 'Front and back').click();
  const slab = await pictureOf(psaInView('41852963'));
  const blurred = await sharp(slab).blur(9).jpeg({ quality: 90 }).toBuffer();
  const light = {
    create: { width: 500, height: 120, channels: 3, background: '#ffffff' },
  } as const;
  const glare = await sharp(slab)
    .composite([{ input: await sharp(light).png().toBuffer(), left: 240, top: 380 }])
    .jpeg({ quality: 90 })
    .toBuffer();
  await camera.show(slab);
  await expect(sheet.getByText('Good. Take the photo.')).toBeVisible();
  await camera.show(blurred);
  await expect(sheet.getByText('Hold still.')).toBeVisible();
  await camera.show(glare);
  await expect(sheet.getByText('Light is on the label. Tilt the slab a little.')).toBeVisible();
  await button(sheet, 'Take the photo').click();
  // Now with the reason, and the photo can be used all the same.
  await expect(sheet.getByText('Light covers a part of it.')).toBeVisible();
  await button(sheet, 'It fits').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  // They are not happy with it after all.
  await button(sheet, 'Front again').click();
  await expect(sheet.getByRole('heading', { name: /^Front of/ })).toBeVisible();
  await camera.show(slab);
  await button(sheet, 'Take the photo').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  await button(sheet, 'Leave it out').click();
  await expect
    .poll(async () => (await get(seller, id)).photos.map(({ status }) => status), {
      timeout: 30_000,
    })
    .toEqual(['ready']);
  expect((await get(seller, id)).photos[0]?.checks?.warnings).not.toContain('glare');
});

test('a front that is taken again counts, also when the answer to the first one got lost', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const { page, camera, sheet } = await openPhotos(seller, id);
  /** What the API is asked for, in the order in which it happens: the sizes of new photos, and "there". */
  const asked: (number | 'there')[] = [];
  page.context().on('request', (request) => {
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/uploaded')) asked.push('there');
    if (path.endsWith('/photos')) {
      asked.push((request.postDataJSON() as { bytes: number }).bytes);
    }
  });
  const slab = await pictureOf(psaInView('41852963'));
  const { done } = await loseAnswer(page, 'POST /v1/items/{itemId}/photos');
  await button(page, 'Front and back').click();
  await camera.show(await sharp(slab).blur(9).jpeg({ quality: 90 }).toBuffer());
  await button(sheet, 'Take the photo').click();
  await button(sheet, 'It fits').click();
  await done;
  await cutConnection(page);
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  await button(sheet, 'Front again').click();
  await camera.show(slab);
  await button(sheet, 'Take the photo').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  await button(sheet, 'Leave it out').click();
  await expect(page.getByText('2 photos wait on this phone to be sent.')).toBeVisible();
  await restoreConnection(page);
  // Whose answer got lost has a place at the API that nobody uses.
  await expect
    .poll(
      async () =>
        (await get(seller, id)).photos
          .filter(({ status }) => status !== 'waiting')
          .map(({ certCheck }) => certCheck),
      { timeout: 30_000 },
    )
    .toEqual(['match']);
  // The second one began when the first one was there, and not before.
  const [first] = asked;
  const second = asked.findLast((one) => one !== 'there');
  expect(second).not.toBe(first);
  expect(asked.slice(asked.lastIndexOf(first ?? 0))).toEqual([first, 'there', second, 'there']);
});

test('a photo is kept while the reader of codes hangs on its way, after a person has looked at it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const page = await seller.open('/health'); // without a camera, so that nothing but a word says what it does
  await page.context().route('**/*.wasm', () => {}); // no answer
  await page.goto(`/inventory/${id}`);
  const sheet = page.getByRole('dialog');
  await button(page, 'Front and back').click();
  await pick(sheet, await pictureOf(psaInView('41852963')));
  await expect(sheet.getByText('Looking at the photo.')).toBeVisible();
  await button(sheet, 'It fits').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  await button(sheet, 'Leave it out').click();
  await expect
    .poll(async () => (await get(seller, id)).photos.map(({ kind }) => kind))
    .toEqual(['front']);
});

test('and when nothing at all looks at it, too', async ({ people }) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const { page, sheet } = await openPhotos(seller, id);
  await page.addInitScript(() => {
    globalThis.Worker = class extends EventTarget {
      postMessage(): void {}
      terminate(): void {}
    } as unknown as typeof Worker; // its file hangs
  });
  await page.clock.install();
  await page.reload();
  await button(page, 'Front and back').click();
  await pick(sheet, await pictureOf(psaInView('41852963')));
  await expect(sheet.getByText('Looking at the photo.')).toBeVisible();
  // The picture is made first, and then it has to be asked.
  await expect(async () => {
    await page.clock.fastForward(20_000);
    await expect(button(sheet, 'It fits')).toBeVisible({ timeout: 500 });
  }).toPass();
  await button(sheet, 'It fits').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
});

test('a photo that the API does not take: why, and what to do, and nothing about it stays', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const { page, sheet } = await openPhotos(seller, id);
  // Too small for anybody to see something on it.
  const tiny = await sharp(await pictureOf([]))
    .resize(120, 160)
    .jpeg()
    .toBuffer();
  for (const kind of ['front', 'other'] as const) await sendPhoto(seller, id, kind, tiny);
  await page.reload();
  const why = 'The photo is too small to see the card.';
  await expect(page.getByText(why)).toHaveCount(2, { timeout: 30_000 });
  // It has a place at the API and is no front, so both sides are asked for.
  await expect(button(page, 'Front and back')).toBeVisible();
  await check(page);
  const good = await pictureOf(psaInView('41852963'));
  for (const name of ['Front', 'Another photo']) {
    const group = page.getByRole('group', { name, exact: true });
    await button(group, 'Take it again').click();
    await pick(sheet, good);
    const use = button(sheet, 'It fits').or(button(sheet, 'Use this photo'));
    await expect(async () => {
      if (await use.isVisible()) await use.click();
      await expect(sheet).toHaveCount(0, { timeout: 100 });
    }).toPass({ timeout: 30_000, intervals: [200] });
    await expect(group).toHaveCount(1);
    await expect(group.getByText(why)).toHaveCount(0);
  }
  await expect
    .poll(
      async () =>
        (await get(seller, id)).photos.map(({ kind, status }) => `${kind} ${status}`).toSorted(),
      { timeout: 30_000 },
    )
    .toEqual(['front ready', 'other ready']);
});

test('a photo that was deleted is gone without a word, also when the answer got lost', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { hasPhoto: true });
  await people.addPhoto(id, 'back');
  const page = await seller.open(`/inventory/${id}`);
  const back = page.getByRole('group', { name: 'Back' });
  await button(back, /^Delete/).click();
  const { done } = await loseAnswer(page, 'DELETE /v1/items/{itemId}/photos/{photoId}');
  await button(page, 'Delete it').click();
  await done;
  await expect(back).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Front' })).toBeVisible();
  await expect(page.locator('.note.bad')).toHaveCount(0);
  expect((await get(seller, id)).photos.map(({ kind }) => kind)).toEqual(['front']);
});

test('a photo that cannot go out by itself says why, and one that the phone cannot keep, too', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const { page, sheet } = await openPhotos(seller, id);
  await refuse(page, 'POST /v1/items/{itemId}/photos', { status: 409, code: 'too_many_photos' });
  await button(page, 'One more').click();
  await pick(sheet, await pictureOf([]));
  await button(sheet, 'Use this photo').click();
  await expect(
    page.getByText('This card has as many photos as it can have. Delete one first.'),
  ).toBeVisible();
  await expect(page.getByText('on this phone to be sent')).toHaveCount(0);
  await check(page);
  await button(page, 'Try again').click();
  await expect.poll(async () => (await get(seller, id)).photos.length).toBe(1);
  await expect(page.getByText('This card has as many photos')).toHaveCount(0);

  // The phone is full, and nobody believes that the photo is there.
  await button(page, 'One more').click();
  await pick(sheet, await pictureOf([]));
  await page.evaluate(() => {
    Object.defineProperty(IDBObjectStore.prototype, 'put', {
      value: () => {
        throw new DOMException('Full', 'QuotaExceededError');
      },
    });
  });
  await button(sheet, 'Use this photo').click();
  await expect(
    sheet.getByText('This phone could not keep the photo. It may be full.'),
  ).toBeVisible();
  await expect(button(sheet, 'Use this photo')).toBeVisible();
});

/** What goes to the storage of photos. */
function watchUploads(page: Page): Buffer[] {
  const files: Buffer[] = [];
  page.on('request', (request) => {
    const body = request.method() === 'PUT' ? request.postDataBuffer() : null;
    if (body !== null) files.push(body);
  });
  return files;
}
/** As a phone stores it: on its side, with a word that turns it, and with where it was taken. */
async function asPhoneFile(upright: Sharp): Promise<Buffer> {
  const file = await upright.rotate(270).jpeg({ quality: 90 }).toBuffer();
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), phoneExif(6)]);
  return Buffer.concat([file.subarray(0, 2), jpegBlock(0xe1, exif), file.subarray(2)]);
}

test('the photo of another slab is never taken silently, and never counts', async ({ people }) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const { page, camera, sheet } = await openPhotos(seller, id);
  await button(page, 'Front and back').click();
  await camera.show(await pictureOf(psaInView('52963074')));
  await button(sheet, 'Take the photo').click();
  const words = 'This photo shows PSA 52963074, and the card is PSA 41852963.';
  await expect(sheet.getByText(words)).toBeVisible();
  await check(page);
  await button(sheet, 'It fits').click();
  const question = page.getByRole('dialog', { name: 'Is this the right slab?' });
  await expect(question).toContainText(words);
  await button(question, 'Take it again').click();
  await expect(button(sheet, 'Take the photo')).toBeVisible();
  // Somebody who wants it all the same.
  await button(sheet, 'Take the photo').click();
  await button(sheet, 'It fits').click();
  await button(question, 'Keep the photo').click();
  await expect(sheet.getByRole('heading', { name: /^Back of/ })).toBeVisible();
  // An older label has only a barcode, which does not say whose number it is.
  const old = code({ type: 'code128', text: '63074185', x: 40, y: 20, module: 4 });
  await camera.show(await pictureOf(slabInView(old)));
  await button(sheet, 'Take the photo').click();
  await expect(
    sheet.getByText('This photo shows the number 63074185, and the card is PSA 41852963.'),
  ).toBeVisible();
  await button(sheet, 'It fits').click();
  await button(question, 'Take it again').click();
  await button(sheet, 'Leave it out').click();

  const group = page.getByRole('group', { name: 'Front', exact: true });
  await expect(group.getByText('This photo shows another number.')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText('A photo shows another number.')).toBeVisible();
  // There is no way to say that it is right.
  await expect(group.getByRole('button')).toHaveText([
    'Delete',
    'Take it again',
    'Correct the number',
    'Set the corners',
    'White picture for other stores',
  ]);
  await check(page);
  await button(group, 'Correct the number').click();
  await expect(page.getByLabel('Certificate number')).toBeFocused();
  await page.getByLabel('Certificate number').fill('52963074');
  await save(page).click();
  await expect(group.getByText('The code in the photo has this number.')).toBeVisible();
  await expect(page.getByText('A photo shows another number.')).toHaveCount(0);
});

test('a photo from the phone goes out upright, small, and without the place where it was taken @iphone', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  // The browser of an iPhone has no camera in a test, and nobody needs one for this.
  const page = await seller.open(`/inventory/${id}`);
  const sheet = page.getByRole('dialog');
  const uploads = watchUploads(page);
  await button(page, 'Front and back').click();
  await expect(sheet.getByLabel('Your photos')).toHaveAttribute('accept', 'image/jpeg');

  // What cannot be read is said, and nothing is kept.
  await pick(sheet, Buffer.from('%PDF-1.7 a bill'));
  await expect(sheet.getByText('This is not a photo.')).toBeVisible();
  await pick(sheet, Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic', 'latin1'));
  await expect(sheet.getByText('Your phone saved this photo in a format')).toBeVisible();
  await pick(sheet, (await pictureOf([])).subarray(0, 200));
  await expect(sheet.getByText('The file is broken.')).toBeVisible();
  await check(page);

  // 48 megapixels, as new phones take them.
  const slab = sharp(await pictureOf(psaInView('41852963'))).extract({
    left: 0,
    top: 120,
    width: 1_080,
    height: 1_440,
  });
  const large = slab.clone().resize(6_048, 8_064, { fit: 'fill' });
  const back = sheet.getByRole('heading', { name: /^Back of/ });
  /** The phone can be sure about it, or a person says that it fits. */
  const take = async (file: Buffer, isDone: () => Promise<void>) => {
    await pick(sheet, file);
    const fits = button(sheet, 'It fits');
    let isSet = false;
    await expect(async () => {
      // Once: the phone looks at the photo with these corners, and the button is still there meanwhile.
      if (!isSet && (await fits.isVisible())) {
        isSet = true;
        await fits.click();
      }
      await isDone();
    }).toPass({ timeout: 30_000, intervals: [200] });
  };
  await take(await asPhoneFile(large), () => expect(back).toBeVisible({ timeout: 100 }));
  // One that is small enough as it is has to lose the same.
  const small = await asPhoneFile(slab.clone());
  expect(small.length).toBeLessThan(1_200_000);
  await take(small, () => expect(sheet).toHaveCount(0, { timeout: 100 }));
  await expect.poll(() => uploads.length).toBe(2);
  for (const file of uploads) {
    expect(file.length).toBeLessThanOrEqual(1_200_000);
    for (const secret of ['SECRET', 'Exif']) expect(file.includes(secret)).toBe(false);
  }
  const [sent = Buffer.alloc(0)] = uploads;
  const { width, height, format, exif, orientation } = await sharp(sent).metadata();
  expect({ width, height, format, exif, orientation }).toEqual({
    width: 1_800,
    height: 2_400,
    format: 'jpeg',
    exif: undefined,
    orientation: undefined,
  });
  // Upright: the number can be read, and the label is at the top.
  const group = page.getByRole('group', { name: 'Front', exact: true });
  await expect(group.getByText('The code in the photo has this number.')).toBeVisible({
    timeout: 30_000,
  });
});

test('noise that no JPEG makes small still goes out with 1.2 MB at most, and turned as somebody wants it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller, { slab: null });
  const { page, sheet } = await openPhotos(seller, id);
  const uploads = watchUploads(page);
  await button(page, 'One more').click();
  let seed = 1;
  const data = Uint8Array.from({ length: 3_000 * 2_000 * 3 }, () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed & 255;
  });
  const raw = { width: 3_000, height: 2_000, channels: 3 } as const;
  await pick(sheet, await sharp(data, { raw }).jpeg({ quality: 95 }).toBuffer());
  await expect(button(sheet, 'Use this photo')).toBeVisible();
  await check(page);
  await button(sheet, 'Rotate').click();
  // Nobody has to look for corners on a card without a slab.
  await expect(button(sheet, 'It fits')).toHaveCount(0);
  await button(sheet, 'Use this photo').click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => uploads.length).toBe(1);
  const [sent = Buffer.alloc(0)] = uploads;
  const { width, height } = await sharp(sent).metadata();
  expect(sent.length).toBeLessThanOrEqual(1_200_000);
  expect(height).toBeGreaterThan(width);
});

test('corners that are no slab are not sent', async ({ people }) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const { page, camera, sheet } = await openPhotos(seller, id);
  await button(page, 'Front and back').click();
  await camera.show(await pictureOf([]));
  await expect(sheet.getByText('Fit the slab into the frame.')).toBeVisible();
  await button(sheet, 'Take the photo').click();
  const corner = button(sheet, /^Top left corner/);
  await corner.focus();
  for (let count = 0; count < 40; count += 1) await page.keyboard.press('Shift+ArrowDown');
  await button(sheet, 'It fits').click();
  await expect(sheet.getByText('This is not the shape of a slab.')).toBeVisible();
  await check(page);
  await button(sheet, 'Take it again').click();
  await expect(button(sheet, 'Take the photo')).toBeVisible();
  await button(sheet, 'Close').click();
  expect((await get(seller, id)).photos).toEqual([]);
});

test('a photo that is here already gets its corners later, and as often as somebody wants', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await addScanned(seller, '41852963');
  const { page, sheet } = await openPhotos(seller, id);
  // The server is not sure about this one: it came from somewhere else, without corners.
  await sendPhoto(seller, id, 'front', await pictureOf([]));
  await expect
    .poll(async () => (await get(seller, id)).photos[0]?.status, { timeout: 30_000 })
    .toBe('ready');
  await page.reload();
  await expect(page.getByText('We are not sure where the slab is.')).toBeVisible();
  await cutConnection(page);
  await expect(button(page, /^Set the corners/)).toBeDisabled();
  await expect(button(page, /^Set the corners/)).toContainText('Needs a connection');
  await restoreConnection(page);

  // The page was open for longer than an hour. The API has a new link for each photo by now.
  const context = page.context();
  const renew = async (route: Route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll('original?', 'original?new=1&');
    return route.fulfill({ response, body });
  };
  await context.route(`**/v1/items/${id}`, renew);
  const tooOld = (route: Route) => route.fulfill({ status: 400, body: 'InvalidJWT' });
  await context.route('**/original?token*', tooOld);
  await button(page, 'Set the corners').click();
  await expect(button(sheet, 'It fits')).toBeVisible();
  await context.unroute(`**/v1/items/${id}`, renew);
  await button(sheet, 'Close').click();
  // Now the API has none that works.
  await page.reload();
  await button(page, 'Set the corners').click();
  await expect(sheet.getByText('This photo is not here at the moment.')).toBeVisible();
  await check(page);
  await context.unroute('**/original?token*');
  await button(sheet, 'Try again').click();
  await expect(button(sheet, 'It fits')).toBeVisible();
  await check(page);
  await button(sheet, 'Rotate').click();
  // The worker still makes the last picture. The app tries it again by itself.
  await refuse(page, 'PATCH /v1/items/{itemId}/photos/{photoId}', {
    status: 409,
    code: 'photo_busy',
  });
  await button(sheet, 'It fits').click();
  await expect(sheet).toHaveCount(0, { timeout: 15_000 });
  await expect
    .poll(async () => (await get(seller, id)).photos[0]?.checks?.cornerState, { timeout: 30_000 })
    .toBe('set');
  const [first, , third] = (await get(seller, id)).photos[0]?.corners ?? [];
  // Turned: the slab begins at the lower right of the photo.
  expect(first?.[0]).toBeGreaterThan(third?.[0] ?? Infinity);
  expect(first?.[1]).toBeGreaterThan(third?.[1] ?? Infinity);

  // Whoever has tapped on "It fits" too early can do it once more.
  await expect(page.getByText('We are making the picture.')).toHaveCount(0);
  await button(page, 'Set the corners').click();
  await button(sheet, 'Rotate').click();
  await button(sheet, 'It fits').click();
  await expect(sheet).toHaveCount(0);
  await expect
    .poll(async () => (await get(seller, id)).photos[0]?.corners?.[0]?.[0])
    .toBeLessThan(first?.[0] ?? 0);
});

test('a card and a box typed in: saved first, then shown, and also without a connection', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: '214' });
  const page = await seller.open('/sell/type');
  await button(page, 'It is not in the list').click();
  await page.getByLabel('Sport').selectOption('Baseball');
  await page.getByLabel('Player').fill('Jalen Cross');
  await page.getByLabel('Year').fill('2025');
  await page.getByLabel('Brand').fill('Topps');
  await page.getByLabel('Set', { exact: true }).fill('Chrome');
  await page.getByLabel('Is it graded?').selectOption('BGS');
  await page.getByLabel('Grade', { exact: true }).selectOption('9.5');
  await page.getByLabel('Certificate number').fill('0012345678');
  await price(page).fill('60');
  await page.getByLabel('Your cost').fill('20');
  await expect(seenBy(page, /^Only my shop/)).toBeChecked();
  await seenBy(page, /^Everyone/).check();
  await check(page);
  await save(page).click();
  await expect(page.getByText('Saved. Everyone sees it now.')).toBeVisible();
  await check(page);
  const [card] = (await seller.ask('GET /v1/items')).items;
  expect(card).toMatchObject({
    card: { player: 'Jalen Cross' },
    slab: { grader: 'BGS', certNumber: '0012345678', grade: '9.5' },
    priceCents: 6_000,
    costCents: 2_000,
    visibility: 'live',
    ships: false,
  });

  await button(page, 'One more card').click();
  await button(page, 'A sealed box').click();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('What kind of box?').selectOption('Hobby box');
  await page.getByLabel('Year').fill('2024-25');
  await page.getByLabel('Brand').fill('Panini');
  await page.getByLabel('Name').fill('Prizm');
  await expect(page.getByLabel('Is it graded?')).toHaveCount(0);
  await expect(seenBy(page, /^Everyone/)).toBeChecked(); // as the last time
  await seenBy(page, /^Only my shop/).check();
  await save(page).click();
  await expect(page.getByText('Saved. Buyers do not see it yet.')).toBeVisible();

  await button(page, 'One more card').click();
  await cutConnection(page);
  await button(page, 'It is not in the list').click();
  await page.getByLabel('Sport').selectOption('Golf');
  await page.getByLabel('Player').fill('Sam Birdie');
  await page.getByLabel('Year').fill('2024');
  await page.getByLabel('Brand').fill('Upper Deck');
  await page.getByLabel('Set', { exact: true }).fill('SP');
  await expect(
    page.getByText('You can show it to others when there is a connection.'),
  ).toBeVisible();
  await save(page).click();
  await expect(page.getByText('Saved on this phone.')).toBeVisible();
  await page.getByRole('link', { name: 'Open it' }).click();
  // Only this phone knows it. Its page has what works now.
  await expect(
    page.getByText('It is saved on this phone, and nobody else sees it yet.'),
  ).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Sam Birdie');
  await expect(button(page, 'Sold')).toBeVisible();
  await expect(button(page, 'Change it')).toBeVisible();
  await check(page);
  const address = page.url();
  await restoreConnection(page);
  // As soon as it is sent, its real page is here.
  await expect(page.getByRole('heading', { name: 'Your card', exact: true })).toBeVisible();
  expect(page.url()).not.toBe(address);
  expect((await seller.ask('GET /v1/items')).items).toHaveLength(3);
});

test('what is typed in and cannot be right is said at its field, before it is kept', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell/type');
  await button(page, 'It is not in the list').click();
  await page.getByLabel('Sport').selectOption('Baseball');
  await page.getByLabel('Player').fill('Jalen Cross');
  await page.getByLabel('Year').fill('25');
  await page.getByLabel('Brand').fill('Topps');
  await page.getByLabel('Set', { exact: true }).fill('Chrome');
  await page.getByLabel('Is it graded?').selectOption('PSA');
  await page.getByLabel('Grade', { exact: true }).selectOption('9');
  await page.getByLabel('Certificate number').fill('123');
  await page.getByLabel('Serial number').fill('abc');
  await price(page).fill('0');
  await seenBy(page, /^Everyone/).check();
  await save(page).click();
  await expect(page.getByText('Write the year as 2024 or 2024-25.')).toBeVisible();
  await expect(page.getByText('This is not a number of this grader.')).toBeVisible();
  await expect(page.getByText('Write it as 12/99, or /99.')).toBeVisible();
  await expect(page.getByLabel('Year')).toBeFocused();
  await check(page);
  await page.getByLabel('Year').fill('2025');
  await page.getByLabel('Certificate number').fill('41852963');
  await save(page).click();
  await expect(page.getByLabel('Serial number')).toBeFocused();
  await page.getByLabel('Serial number').fill('12 / 99');

  await save(page).click();
  await button(page.getByRole('dialog', { name: 'Really $0?' }), 'No').click();
  await price(page).fill('45');
  // The connection goes, and with it the way to show the card to others.
  await cutConnection(page);
  await expect(
    page.getByText('Buyers do not see it yet. You can show it to others when'),
  ).toBeVisible();
  await save(page).click();
  // Nobody asks to show it, neither now nor when the connection is back.
  const note = page.getByRole('status').filter({ hasText: 'Saved' });
  expect(await note.textContent()).toContain('Saved on this phone.');
  await restoreConnection(page);
  await expect(page.getByText('Saved. Buyers do not see it yet.')).toBeVisible();
  const { items } = await seller.ask('GET /v1/items');
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    card: { player: 'Jalen Cross', year: '2025' },
    slab: { certNumber: '41852963' },
    serial: '12/99',
    priceCents: 4_500,
    visibility: 'private',
  });
});

test.describe('while people can pay online', () => {
  test.use({ payments: 'on' });

  test('a card that is also sold online needs a photo and the payout check, and says so', async ({
    people,
  }) => {
    const seller = await people.addSeller();
    const item = await people.addItem(seller, { visibility: 'private' });
    const page = await seller.open(`/inventory/${item.id}`);
    await page.getByRole('switch', { name: /^Also sell it online/ }).click();
    await expect(page.getByText('Online on the free plan: 4% of the price')).toBeVisible();
    await seenBy(page, /^Everyone/).check();
    await price(page).fill('99');
    await save(page).click();
    await expect(
      page.getByText('To sell online, add a photo of the front. The rest is saved.'),
    ).toBeVisible();
    await check(page);
    expect(await get(seller, item.id)).toMatchObject({ priceCents: 9_900, visibility: 'private' });
    await people.addPhoto(item.id);
    await save(page).click();
    await expect(
      page.getByText('To sell online, finish the ID and payout check first.'),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go on with the check' })).toHaveAttribute(
      'href',
      '/seller/payouts',
    );
    await button(page, 'Yes, for the booth only').click();
    await expect.poll(async () => (await get(seller, item.id)).visibility).toBe('live');
    expect((await get(seller, item.id)).ships).toBe(false);

    await people.allowPayouts(seller);
    await page.getByRole('switch', { name: /^Also sell it online/ }).click();
    await save(page).click();
    await expect.poll(async () => (await get(seller, item.id)).ships).toBe(true);
    // Its only front cannot go while somebody can buy it.
    await button(page.getByRole('group', { name: 'Front', exact: true }), 'Delete').click();
    await button(page.getByRole('dialog'), 'Delete it').click();
    await expect(
      page.getByText('This card is sold online, so it needs a photo of the front.'),
    ).toBeVisible();
  });

  test('"for the booth only" that fails after its seller has left the page is said on the next one', async ({
    people,
  }) => {
    const seller = await people.addSeller();
    const item = await people.addItem(seller, { visibility: 'private', ships: true });
    const page = await seller.open(`/inventory/${item.id}`);
    await seenBy(page, /^Everyone/).check();
    await save(page).click();
    await expect(page.getByText('To sell online, add a photo of the front.')).toBeVisible();
    const { promise, resolve: answer } = Promise.withResolvers<void>();
    const { promise: isOut, resolve: leave } = Promise.withResolvers<void>();
    await page.route(`**/v1/items/${item.id}`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      leave();
      await promise;
      const headers = { 'access-control-allow-origin': new URL(page.url()).origin };
      const error = { code: 'internal', message: 'Refused by the test', requestId: 'r' };
      return route.fulfill({ status: 500, headers, json: { error } });
    });
    await button(page, 'Yes, for the booth only').click();
    await isOut;
    await button(page, 'Back').click();
    await page.getByRole('link', { name: 'Deals' }).click();
    answer();
    const told = page.getByRole('dialog', { name: 'It is not shown' });
    await expect(told).toContainText(item.player);
    await button(told, 'All right').click();
    expect((await get(seller, item.id)).visibility).toBe('private');
  });
});
