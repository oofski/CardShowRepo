import { readFile } from 'node:fs/promises';

import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';

import {
  check,
  cutConnection,
  expect,
  type Item,
  loseAnswer,
  type People,
  type Person,
  refuse,
  reopen,
  stopTime,
  takePicture,
  test as base,
  type World,
} from './person.ts';

// Purchases that are paid online, against the stand-in for Stripe. Nothing here has met the real one.
const test = base.extend({ payments: 'on' });
// Two phones that wait for each other look again every 10 to 15 seconds, so a whole sale takes half a minute, and twice as
// long on a slow machine.
test.describe.configure({ mode: 'parallel', timeout: 120_000 });

const SOON = { timeout: 25_000 };
/** For a page that opens: the app starts, and then asks who somebody is, and then for the page. */
const OPENS = { timeout: 20_000 };
const button = (page: Page | Locator, name: string | RegExp) => page.getByRole('button', { name });
const TRACKING = '9400111899223197428497'; // its last digit fits, as that of USPS does

/** A seller whom Stripe has checked, and a card that is also sold online. */
async function addShop(people: People) {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  await people.allowPayouts(seller);
  const addCard = () => people.addItem(seller, { ships: true, hasPhoto: true });
  return { seller, addCard, card: await addCard() };
}

/** Chooses a card in the form of the stand-in, and sends it. */
async function payWith(page: Page, card: string, label: string | RegExp) {
  const form = page.getByRole('dialog').last();
  await form.getByLabel('Test card').selectOption(card);
  await button(form, label).click();
}

/** An online offer that the seller has accepted. Gives the id of the sale. */
async function buy(buyer: Person, seller: Person, { id: itemId }: Item): Promise<string> {
  const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
  const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId },
    body: {
      channel: 'online',
      amountCents: 38_000,
      shippingPaidBy: 'buyer',
      shippingCents: 500,
      paymentMethodId: paymentMethods[0]?.id ?? '',
    },
  });
  const accepted = await seller.ask('POST /v1/offers/{offerId}/accept', {
    path: { offerId: offer.id },
  });
  return accepted.sale?.id ?? '';
}
/** Until the worker has heard from the stand-in what became of the payment. */
const isNow = (person: Person, saleId: string, paymentState: string) =>
  expect
    .poll(
      async () => (await person.ask('GET /v1/sales/{saleId}', { path: { saleId } })).paymentState,
      SOON,
    )
    .toBe(paymentState);
const ship = (person: Person, saleId: string) =>
  person.ask('POST /v1/sales/{saleId}/shipment', {
    path: { saleId },
    body: { carrier: 'usps', trackingNumber: TRACKING },
  });
/** A photo as a phone takes it. */
const photo = async (color: string) => ({
  name: 'photo.jpg',
  mimeType: 'image/jpeg',
  buffer: await sharp({ create: { width: 900, height: 700, channels: 3, background: color } })
    .jpeg()
    .toBuffer(),
});
/** The card has arrived, and is damaged. */
async function report(buyer: Person, saleId: string): Promise<void> {
  const path = { saleId };
  const { buffer } = await photo('#884422');
  const { photo: sent, upload } = await buyer.ask('POST /v1/sales/{saleId}/evidence', {
    path,
    body: { contentType: 'image/jpeg', bytes: buffer.length },
  });
  const { method, headers } = upload;
  await fetch(upload.url, { method, headers, body: new Uint8Array(buffer) });
  await buyer.ask('POST /v1/sales/{saleId}/evidence/{evidenceId}/uploaded', {
    path: { saleId, evidenceId: sent.id },
  });
  await buyer.ask('POST /v1/sales/{saleId}/dispute', {
    path,
    body: { reason: 'damaged', note: 'A corner is bent' },
  });
}
/** What stays on the phone, and in its list of pages. */
const keptOn = (page: Page) =>
  page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]));
/** As if somebody had switched payments off, for one phone. */
async function switchOff(page: Page, person: Person): Promise<void> {
  const settings = await person.ask('GET /v1/settings');
  await page.context().route('**/v1/settings', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': new URL(page.url()).origin },
      json: { ...settings, onlinePayments: false },
    }),
  );
}
/** What somebody bids for, with their first payment card. */
async function placeBid(bidder: Person, seller: Person, { id: itemId }: Item, dollars: number) {
  const { card, slab } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId } });
  const { paymentMethods } = await bidder.ask('GET /v1/me/payment-methods');
  return bidder.ask('POST /v1/bids', {
    body: {
      cardId: card?.id ?? '',
      slab: { grader: slab?.grader ?? 'PSA', grade: slab?.grade ?? '10' },
      amountCents: dollars * 100,
      isAnonymous: true,
      paymentMethodId: paymentMethods[0]?.id ?? '',
    },
  });
}
/** Others only see a bid from the next full hour on. */
const showBids = (world: World, bidder: Person) =>
  world.query(
    `update app.bids set created_at = created_at - interval '2 hours' where buyer_id = $1`,
    [bidder.id],
  );
/** What Stripe has of one buyer. Others buy at the same time, for the same amounts. */
async function paymentsOf(world: World, buyer: Person) {
  const sales = await world.query('select id from app.sales where buyer_id = $1', [buyer.id]);
  const ids = sales.map(({ id }) => id);
  return (await world.stripe('payments')).filter(({ saleId }) => ids.includes(saleId));
}
/** The time that ends the present state is over. */
async function endWait(world: World, saleId: string) {
  await world.query(`update app.sales set due_at = now() - interval '1 second' where id = $1`, [
    saleId,
  ]);
  await world.runJob('sales.advance');
}

test('buys online, from the first card to the last star', async ({ people, world }) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });

  const page = await buyer.open(`/items/${card.id}`);
  await button(page, 'Make offer').click();
  await page.getByText('Send it to me').click();
  await page.getByLabel('Your offer').fill('400');
  await page.getByRole('dialog').getByText('I do', { exact: true }).click();
  await page.getByLabel('Shipping').fill('5');
  await expect(button(page, 'Send offer: $400')).toBeDisabled(); // without an address and a card
  await check(page);
  await page.getByLabel('Name', { exact: true }).fill('Jordan Lee');
  await page.getByLabel('Street and number').fill('1 Main St');
  await page.getByLabel('City').fill('Dallas');
  await page.getByLabel('State').selectOption('TX');
  await page.getByLabel('ZIP code').fill('752');
  await button(page, 'Save the address').click();
  await expect(page.getByLabel('ZIP code')).toHaveAccessibleDescription(
    'A ZIP code has 5 numbers, such as 75201.',
  );
  await page.getByLabel('ZIP code').fill('75201');
  await button(page, 'Save the address').click();
  await button(page, 'Add a payment card').click();
  await payWith(page, 'works', 'Save this card');
  await expect(
    page.getByText(/^When the seller says yes, your \w+ \d{4} is charged \$405 at once\.$/),
  ).toBeVisible(SOON);
  await expect(page.getByLabel('Your offer')).toHaveValue('400');
  await check(page);
  await takePicture(page, 'offer-online');
  await button(page, 'Send offer: $400').click();
  await expect(page.getByText(/^Offer sent: \$400 and \$5 for shipping\./)).toBeVisible(OPENS);

  const shop = await seller.open('/deals');
  await shop.getByRole('link', { name: card.player }).click();
  // What the API says, and not what the app has worked out.
  await expect(
    shop.getByText(/you send the card\. You get \$389 after fees, before the postage\.$/),
  ).toBeVisible(OPENS);
  await button(shop, 'Accept $400').click();
  await shop.getByRole('link', { name: 'See the sale' }).click(SOON);
  await expect(shop.getByText(/^Paid\. Send it by /)).toBeVisible(SOON);
  await expect(shop.locator('address')).toHaveText('Jordan Lee1 Main StDallas, TX 75201');
  await check(shop);
  await takePicture(shop, 'sale-to-send');
  await button(shop, 'Add the tracking number').click();
  await shop.getByLabel('Who brings it?').selectOption('usps');
  await shop.getByRole('textbox', { name: 'Tracking number' }).fill('hello');
  await button(shop, 'Save the number').click();
  await expect(shop.getByRole('textbox', { name: 'Tracking number' })).toHaveAccessibleDescription(
    'This is not a tracking number of USPS. Look at the receipt again.',
  );
  await check(shop);
  // One digit is wrong. That is no reason to refuse it, and a reason to look again.
  await shop.getByRole('textbox', { name: 'Tracking number' }).fill(TRACKING.replace(/7$/, '1'));
  await button(shop, 'Save the number').click();
  const wrong = shop.getByText('Look at this number again. It does not look right.');
  await expect(wrong).toBeVisible();
  await button(shop, 'Correct the number').click();
  await shop.getByRole('textbox', { name: 'Tracking number' }).fill(TRACKING);
  await button(shop, 'Save the number').click();
  await expect(shop.getByRole('link', { name: TRACKING })).toHaveAttribute('rel', /noreferrer/);
  await expect(wrong).toBeHidden();
  await expect(shop.getByText(/^On its way\. Without a word from the buyer /)).toBeVisible();

  await page.getByRole('link', { name: 'See the purchase' }).click(SOON);
  await expect(
    page.getByText(
      /^On its way\. Tell us when it is here\. Without a word it counts as delivered after /,
    ),
  ).toBeVisible(SOON);
  await expect(page.getByText(/^Does it not come\? You can say so from /)).toBeVisible();
  await page.getByLabel('Show my name on this sale').check();
  await button(page, 'It is here').click();
  const question = page.getByRole('dialog', { name: 'Do you have the card in your hands?' });
  await expect(question).toContainText('Then you have 48 hours to report a problem.');
  await check(page);
  await button(question, 'It is here').click();
  await expect(
    page.getByText(/^Is everything all right\? You can report a problem until /),
  ).toBeVisible();
  await check(page);
  await takePicture(page, 'purchase');

  const saleId = page.url().split('/').at(-1) ?? '';
  await expect
    .poll(
      async () => (await seller.ask('GET /v1/sales/{saleId}', { path: { saleId } })).isAnonymous,
    )
    .toBe(false);
  await endWait(world, saleId);
  await button(page, 'Rate the seller').click(SOON);
  await button(page, 'Send').click();
  await expect(page.getByText('Choose from one to five stars.')).toBeVisible();
  await button(page, '5 stars').click();
  await page.getByLabel(/^A few words/).fill('Packed <b>well</b>');
  await check(page);
  await button(page, 'Send 5 stars').click();
  await expect(page.getByText('The seller has not rated yet.')).toBeVisible();

  await button(shop, 'Rate the buyer').click(SOON);
  await expect(shop.getByText('Packed <b>well</b>')).toBeHidden(); // not before both have said something
  await button(shop, '4 stars').click();
  await button(shop, 'Send 4 stars').click();
  await expect(shop.getByText('Packed <b>well</b>')).toBeVisible();
  await check(shop);
  const payments = await world.stripe('payments');
  expect(payments.filter((one) => one.saleId === saleId)).toMatchObject([
    { amountCents: 40_500, status: 'paid' },
  ]);
  // As the bank has it, and not only the price of the card.
  await page.goto('/deals?tab=purchases');
  await expect(page.getByText('Purchase · $405')).toBeVisible(OPENS);
});

test('a card that is refused, once, twice, and then another one', async ({ people, world }) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer('declined');
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'failed');
  const page = await buyer.open('/deals');
  await expect(page.getByRole('link', { name: 'Pending (1)' })).toBeVisible(OPENS);
  await page.getByRole('link', { name: /Your card was refused\. Choose another one by / }).click();
  await expect(page.getByText(/^A purchase that is not paid counts against you\./)).toBeVisible(
    OPENS,
  );
  await check(page);
  await button(page, 'Pay $385').click();
  await payWith(page, 'declined', 'Pay $385');
  await expect(page.getByText('Your card was declined.')).toBeVisible();
  await takePicture(page, 'pay-again');

  // They look for another card, and the phone closes the app meanwhile. Nothing of the payment is kept on it.
  const again = await reopen(page);
  expect(await keptOn(again)).not.toContain('_secret');
  await button(again, 'Pay $385').click();
  // The answer that says whether it has worked gets lost, and is asked for again.
  await expect(again.getByLabel('Test card')).toBeVisible();
  await loseAnswer(again, 'POST /v1/sales/{saleId}/pay');
  await payWith(again, 'needsBuyer', 'Pay $385'); // their bank asks, and they answer
  await expect(again.getByText(/^Paid\. The seller sends it by /)).toBeVisible(SOON);
  const payments = await world.stripe('payments');
  expect(payments.filter((one) => one.saleId === saleId)).toMatchObject([
    { amountCents: 38_500, status: 'paid' },
  ]);
});

test('a bank that wants to ask, and a payment that takes a while', async ({ people, world }) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer('needsBuyer');
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'failed');
  const page = await buyer.open(`/deals/sales/${saleId}`);
  await expect(page.getByText(/^Your bank wants to ask you\. Do it by /)).toBeVisible(OPENS);
  await button(page, 'Go on with your bank').click();
  await payWith(page, 'pending', 'Pay $385');
  const wait = page.getByText('Your payment is on its way. Look here again in a few minutes.');
  await expect(wait).toBeVisible(SOON);
  await expect(page.getByLabel('Test card')).toBeHidden();
  await button(page, 'All right').click();
  // Whoever is not sure and taps once more cannot pay twice.
  await button(page, 'Go on with your bank').click();
  await expect(wait).toBeVisible(SOON);
  await page.keyboard.press('Escape');
  const [payment] = (await world.stripe('payments')).filter((one) => one.saleId === saleId);
  await world.stripe('bankAnswers', payment?.ref ?? '', 'works');
  await expect(page.getByText(/^Paid\. The seller sends it by /)).toBeVisible(SOON);
});

test('says yes to a price online: what is charged is said before, and it is one purchase', async ({
  people,
  world,
}) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer();
  const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
  const first = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: card.id },
    body: {
      channel: 'online',
      amountCents: 30_000,
      paymentMethodId: paymentMethods[0]?.id ?? '',
    },
  });
  await seller.ask('POST /v1/offers/{offerId}/counter', {
    path: { offerId: first.id },
    body: { amountCents: 39_000, shippingPaidBy: 'buyer', shippingCents: 700 },
  });
  const page = await buyer.open(`/deals/offers/${first.id}`); // as it stands in the news
  await expect(
    page.getByText(/^The seller asks \$390 and \$7 for shipping\. You have until /),
  ).toBeVisible(OPENS);
  const shop = await seller.open(`/deals/offers/${first.id}`);
  await expect(
    shop.getByText(/^When the buyer says yes, they pay at once, and you send the card\./),
  ).toBeVisible(OPENS);
  await shop.context().close();
  await button(page, 'Buy it for $397').click();
  const sheet = page.getByRole('dialog', { name: 'Buy it' });
  await expect(sheet.getByText(/^Your \w+ \d{4} is charged \$397 now\.$/)).toBeVisible();
  expect(await paymentsOf(world, buyer)).toEqual([]);
  await check(page);
  await takePicture(page, 'accept-online');

  // They bargain on with another phone, and the seller asks for more. This sheet was about something else.
  const { turns } = await buyer.ask('GET /v1/offers/{offerId}', { path: { offerId: first.id } });
  const { id: answered } = await buyer.ask('POST /v1/offers/{offerId}/counter', {
    path: { offerId: turns.at(-1)?.id ?? '' },
    body: { amountCents: 35_000, paymentMethodId: paymentMethods[0]?.id ?? '' },
  });
  await seller.ask('POST /v1/offers/{offerId}/counter', {
    path: { offerId: answered },
    body: { amountCents: 39_500, shippingPaidBy: 'buyer', shippingCents: 700 },
  });
  await expect(
    sheet.getByText('This offer has changed. Close this and look at it again.'),
  ).toBeVisible(SOON);
  await expect(button(sheet, 'Buy it for $397')).toBeDisabled();
  await button(sheet, 'Not now').click();
  await button(page, 'Buy it for $402').click();
  await loseAnswer(page, 'POST /v1/offers/{offerId}/accept');
  await button(sheet, 'Buy it for $402').dblclick();
  await expect(page).toHaveURL(/\/deals\/sales\//, SOON);
  await expect(page.getByText(/^Paid\. The seller sends it by /)).toBeVisible(SOON);
  expect(await paymentsOf(world, buyer)).toMatchObject([{ amountCents: 40_200, status: 'paid' }]);
});

test('a problem with a photo, the card goes back, and so does the money', async ({
  people,
  world,
}) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer();
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  await ship(seller, saleId);
  const page = await buyer.open(`/deals/sales/${saleId}`);
  await button(page, 'Report a problem').click();
  const report = page.getByRole('dialog', { name: 'Report a problem' });
  await expect(report.getByLabel('It never came')).toBeHidden(); // it can still be on its way
  await button(report, 'Send it to the seller').click();
  await report.getByLabel('Tell the seller about it').fill('The case is broken.\nSee the corner.');
  await button(report, 'Send it to the seller').click();
  await expect(report.getByText('Please choose one.')).toBeVisible();
  await report.getByLabel('It is damaged').check();
  await button(report, 'Send it to the seller').click();
  await expect(report.getByRole('alert')).toHaveText('Add a photo that shows the problem first.');
  const bill = { name: 'bill.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') };
  await report.getByLabel('Add a photo').setInputFiles(bill);
  await expect(report.getByText('This is not a photo.')).toBeVisible();
  await report.getByLabel('Add a photo').setInputFiles(await photo('#884422'));
  await expect(report.getByRole('button', { name: 'Photo 1, show it large' })).toBeVisible(SOON);
  await expect(report.getByLabel('Tell the seller about it')).toHaveValue(/^The case is broken/);
  await check(page);
  await takePicture(page, 'problem');
  await button(report, 'Send it to the seller').click();
  await expect(
    page.getByText(/^You reported a problem\. The seller has until .+ to answer\.$/),
  ).toBeVisible();

  const shop = await seller.open('/deals');
  await shop.getByRole('link', { name: /The buyer says: It is damaged\. Answer by / }).click();
  await expect(shop.getByText('The case is broken.\nSee the corner.')).toBeVisible(OPENS);
  await expect(button(shop, 'Photo 1, show it large')).toBeVisible();
  await check(shop);
  await takePicture(shop, 'problem-seller');
  await button(shop, 'Take the card back').click();
  const answer = shop.getByRole('dialog', { name: 'Take the card back' });
  await expect(answer).toContainText('The buyer sees your address');
  await button(answer, 'Take the card back').click();
  await expect(answer.getByRole('alert')).toHaveText(
    'To get the card back, the owner of the shop has to add an address.',
  );
  await check(shop);
  await answer.getByLabel('Name', { exact: true }).fill('Sam Field');
  await answer.getByLabel('Street and number').fill('9 Elm St');
  await answer.getByLabel('City').fill('Austin');
  await answer.getByLabel('State').selectOption('TX');
  await answer.getByLabel('ZIP code').fill('78701');
  await button(answer, 'Save the address').click(); // and the answer goes out by itself
  await expect(shop.getByText(/^The buyer sends it back by /)).toBeVisible();

  await expect(page.getByText(/^Send the card back by /)).toBeVisible(SOON);
  // Only that one: their own address next to it would send the card to themselves.
  await expect(page.locator('address')).toHaveText('Sam Field9 Elm StAustin, TX 78701');
  await button(page, 'Add the tracking number').click();
  await page.getByLabel('Who brings it?').selectOption('usps');
  await page.getByRole('textbox', { name: 'Tracking number' }).fill(TRACKING);
  await button(page, 'Save the number').click();
  await expect(page.getByText(/^On its way back\./)).toBeVisible();

  await expect(shop.getByText(/^On its way back to you\./)).toBeVisible(SOON);
  await button(shop, 'Give the money back').click();
  await expect(
    shop.getByText('The buyer gets $385 back. The card is on its way to you.'),
  ).toBeVisible();
  await button(shop, 'Not now').click();
  await button(shop, 'It is here').click();
  await expect(shop.getByText('The buyer then gets all the money back.')).toBeVisible();
  await button(shop.getByRole('dialog'), 'It is here').click();
  await expect(shop.getByText(/^The buyer (got|gets) the money back\./).first()).toBeVisible(SOON);
  await expect(page.getByText(/^You got your money back\./).first()).toBeVisible(SOON);
  // An address and a number are of no use to anybody any more.
  for (const one of [page, shop]) await expect(one.locator('address')).toHaveCount(0);
  // Nothing came of it, so there is no next step, nobody gets anything, and nobody reads who has bought it.
  await expect(shop.locator('.steps')).toBeHidden();
  await expect(shop.getByText(/^(You get|Our fee|Card payment)$/)).toHaveCount(0);
  await expect(page.getByLabel('Show my name on this sale')).toBeHidden();
  const payments = await world.stripe('payments');
  expect(payments.find((one) => one.saleId === saleId)).toMatchObject({ refundedCents: 38_500 });
});

test('a photo that is on its way for a while is not called lost', async ({ people, world }) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer();
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  await ship(seller, saleId);
  const page = await buyer.open(`/deals/sales/${saleId}`);
  await button(page, 'Report a problem').click();
  const report = page.getByRole('dialog', { name: 'Report a problem' });
  await report.getByLabel('It is damaged').check();
  // It takes longer than until the next look at the sale.
  const { promise: isTime, resolve: arrive } = Promise.withResolvers<void>();
  await page.route(`${new URL(world.storageUrl).origin}/**`, async (route) => {
    if (route.request().method() === 'PUT') await isTime;
    await route.fallback();
  });
  const looked = page.waitForResponse(async (response) => {
    if (!response.url().endsWith(`/v1/sales/${saleId}`)) return false;
    const { photos } = (await response.json()) as { photos: { status: string }[] };
    return photos.some(({ status }) => status === 'waiting');
  }, SOON);
  await report.getByLabel('Add a photo').setInputFiles(await photo('#884422'));
  await looked;
  await expect(report.getByText('Sending the photo')).toBeVisible();
  await expect(report.getByText(/^This photo/)).toHaveCount(0);
  arrive();
  await expect(button(report, 'Photo 1, show it large')).toBeVisible(SOON);
  await expect(report.getByText('Add a photo', { exact: true })).toBeVisible();
});

test('a seller who does not agree, and a buyer who takes it back', async ({ people, world }) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer();
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  await ship(seller, saleId);
  const page = await buyer.open(`/deals/sales/${saleId}`);
  await button(page, 'Report a problem').click();
  await page.getByLabel('It is a fake').check();
  await page.getByLabel('Tell the seller about it').fill('The label looks wrong');
  // It arrives, and the phone does not hear of it. The storage does not take the same one twice.
  let hasLost = false;
  await page.route(`${new URL(world.storageUrl).origin}/**`, async (route) => {
    // The page also loads photos from there.
    if (hasLost || route.request().method() !== 'PUT') return route.fallback();
    hasLost = true;
    await route.fetch();
    return route.abort('connectionreset');
  });
  await page.getByLabel('Add a photo').setInputFiles(await photo('#224488'));
  await expect(button(page, 'Photo 1, show it large')).toBeVisible(SOON);
  expect(hasLost).toBe(true);
  await button(page, 'Send it to the seller').click();

  const shop = await seller.open(`/deals/sales/${saleId}`);
  await button(shop, 'I do not agree').click();
  await shop.getByLabel('Why not?').fill('It was fine when I sent it');
  await check(shop);
  await loseAnswer(shop, 'POST /v1/disputes/{disputeId}/answer');
  await button(shop, 'Send it to us').click();
  const looking = 'We are looking at it. You do not have to do anything.';
  await expect(shop.getByText(looking)).toBeVisible(SOON);
  await expect(page.getByText(looking)).toBeVisible(SOON);
  await expect(page.getByText('It was fine when I sent it')).toBeVisible();
  await expect(page.getByRole('timer')).toBeHidden();

  await button(page, 'All is well after all').click();
  const question = page.getByRole('dialog', { name: 'All is well?' });
  await expect(question.locator('.button.main')).toHaveText('Not yet');
  await button(question, 'All is well').click();
  await expect(page.getByText('Complete.')).toBeVisible();
  await expect(page.getByText('You said that all is well after all.')).toBeVisible();
  await expect(page.getByText('Paid.', { exact: true })).toBeVisible();
});

test('a parcel that never came, and a purchase that nobody wants any more', async ({
  people,
  world,
}) => {
  const { seller, card, addCard } = await addShop(people);
  const buyer = await people.addBuyer();
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  await ship(seller, saleId);
  await world.query(
    `update app.shipments set shipped_at = shipped_at - interval '8 days' where sale_id = $1`,
    [saleId],
  );
  const page = await buyer.open(`/deals/sales/${saleId}`);
  await button(page, 'Report a problem').click();
  await page.getByLabel('It never came').check();
  await expect(page.getByLabel('Add a photo')).toBeHidden(); // of what?
  await page.getByLabel('Tell the seller about it').fill('Nothing in the mail');
  const { promise: isTime, resolve: arrive } = Promise.withResolvers<void>();
  await page.route('**/dispute', async (route) => {
    await isTime;
    await route.fallback();
  });
  await button(page, 'Send it to the seller').click();
  // It takes long. They close it and begin once more, and the first one arrives.
  await expect(button(page, 'Send it to the seller')).toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Escape');
  await button(page, 'Report a problem').click();
  await page.getByLabel('Tell the seller about it').fill('I have looked again');
  arrive();
  await expect(page.getByText('The seller knows about it now.')).toBeVisible();
  await expect(page.getByLabel('Tell the seller about it')).toHaveValue('I have looked again');
  await page.keyboard.press('Escape');
  const shop = await seller.open(`/deals/sales/${saleId}`);
  await expect(button(shop, 'Give the money back')).toBeVisible(OPENS);
  await expect(button(shop, 'Take the card back')).toBeHidden(); // nobody has it
  await button(shop, 'Give the money back').click();
  const answer = shop.getByRole('dialog', { name: 'Give the money back' });
  await expect(answer.getByText('The buyer gets $385 back.', { exact: true })).toBeVisible();
  await button(answer, 'Give the money back').click();
  await expect(shop.getByText('You gave the money back.')).toBeVisible();
  await expect(page.getByText(/^You got your money back\./).first()).toBeVisible(SOON);

  const other = await people.addBuyer('declined');
  const unpaid = await buy(other, seller, await addCard());
  await isNow(other, unpaid, 'failed');
  const phone = await other.open(`/deals/sales/${unpaid}`);
  await button(phone, 'Cancel the purchase').click();
  const question = phone.getByRole('dialog', { name: 'Cancel the purchase?' });
  await expect(question).toContainText(
    'It counts against you. When that happens too often, you cannot bid for a while.',
  );
  await expect(question.locator('.button.main')).toHaveText('Keep it');
  await button(question, 'Cancel it').click();
  await expect(phone.getByText(/^You cancelled it\./)).toBeVisible();
  await expect(phone.getByText('You cancelled it. Nothing was charged.')).toBeVisible(SOON);
  await expect(button(phone, /^Pay/)).toBeHidden();
  await expect(phone.getByLabel('Show my name on this sale')).toBeHidden();
});

test('nobody is told to send a card whose money the bank takes back', async ({ people, world }) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer();
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  const shop = await seller.open('/deals');
  await expect(shop.getByText(/^Paid\. Send it by /)).toBeVisible(OPENS);
  const [payment] = (await world.stripe('payments')).filter((one) => one.saleId === saleId);
  await world.stripe('openChargeback', payment?.ref ?? '');
  await expect
    .poll(
      async () =>
        (await seller.ask('GET /v1/sales/{saleId}', { path: { saleId } })).isBankDisputeOpen,
      SOON,
    )
    .toBe(true);
  for (const tab of ['pending', 'sales']) {
    await shop.goto(`/deals?tab=${tab}`);
    await expect(shop.getByText('Do not send the card yet. Look at the sale.')).toBeVisible(OPENS);
  }
  const newsAboutSale = async () => {
    const { notifications } = await seller.ask('GET /v1/notifications', {
      query: { unread: 'true' },
    });
    return notifications.filter(({ opens }) => opens.id === saleId).length;
  };
  expect(await newsAboutSale()).toBeGreaterThan(0);
  await shop.getByRole('link', { name: card.player }).click();
  await expect(
    shop.getByText('Do not send the card. The bank of the buyer is asking for the money back.'),
  ).toBeVisible(OPENS);
  await expect(shop.getByRole('timer')).toBeHidden(); // as if there were a time to send it
  await expect.poll(newsAboutSale, SOON).toBe(0); // they have seen it
  // No bid was behind it, so nothing counts.
  await button(shop, 'Cancel the sale').click();
  const question = shop.getByRole('dialog', { name: 'Cancel the sale?' });
  await expect(question).toContainText('The buyer gets all the money back.');
  await expect(question).not.toContainText('counts against you');
});

test('why a bid or a sale could not be changed stands where somebody has tapped', async ({
  people,
  world,
}) => {
  const { seller, card, addCard } = await addShop(people);
  const [bidder, buyer] = [await people.addBuyer(), await people.addBuyer()];
  for (const dollars of [300, 310, 320, 330, 340]) {
    await placeBid(bidder, seller, await addCard(), dollars);
  }
  await showBids(world, bidder);
  const shop = await seller.open('/inventory/bids');
  const accept = 'POST /v1/bids/{bidId}/accept';
  const tap = async () => {
    await button(shop, 'Sell for $300').click();
    await button(shop.getByRole('dialog'), 'Sell for $300').click();
  };
  await refuse(shop, accept, { status: 409, code: 'bidder_not_ready' });
  await tap();
  await expect(
    shop.getByText('This bid cannot be taken at the moment. Try another one.'),
  ).toBeInViewport({ ratio: 1 });
  await check(shop);
  await takePicture(shop, 'bid-refused');

  // This one is over once they tap, so it is not in the list any more. They still read why nothing happens. Not before
  // the tap: the app also loads the list again when there is news.
  let isOver = false;
  shop.on('request', (request) => {
    isOver ||= request.method() === 'POST' && request.url().endsWith('/accept');
  });
  await shop.route('**/v1/seller/bids?*', async (route) => {
    const response = await route.fetch();
    const { bids, ...rest } = (await response.json()) as { bids: { amountCents: number }[] };
    const isThere = ({ amountCents }: { amountCents: number }) => !isOver || amountCents !== 30_000;
    await route.fulfill({ response, json: { ...rest, bids: bids.filter(isThere) } });
  });
  await refuse(shop, accept, { status: 409, code: 'bid_closed' });
  await tap();
  await expect(shop.getByText('This bid is over.')).toBeInViewport({ ratio: 1 });
  await expect(button(shop, 'Sell for $300')).toBeHidden();
  await expect(shop.locator('.price')).toHaveText(['$340', '$330', '$320', '$310', '$300']);

  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  await shop.goto(`/deals/sales/${saleId}`);
  await refuse(shop, 'POST /v1/sales/{saleId}/cancel', { status: 409, code: 'too_late' });
  await button(shop, 'Cancel the sale').click();
  await button(shop, 'Cancel it').click();
  await expect(
    shop.getByText('It is paid or on its way, so it cannot be cancelled any more.'),
  ).toBeInViewport({ ratio: 1 });
  await ship(seller, saleId);
  const page = await buyer.open(`/deals/sales/${saleId}`);
  await refuse(page, 'POST /v1/sales/{saleId}/received', { status: 409, code: 'busy' });
  await expect(button(page, 'It is here')).toBeVisible(OPENS); // before there is nothing to scroll
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await button(page, 'It is here').click();
  await button(page.getByRole('dialog'), 'It is here').click();
  await expect(page.locator('.note.bad')).toBeInViewport({ ratio: 1 });
});

test('what waits in another shop is on the list, too', async ({ people, world }) => {
  const { seller, card } = await addShop(people);
  const staff = await people.addStaff(await people.addSeller({ displayName: 'Alpha Cards' }));
  await world.query(
    `insert into app.seller_members (id, seller_id, user_id, role, created_at)
       values (gen_random_uuid(), $1, $2, 'staff', now() + interval '1 minute')`,
    [seller.sellerId, staff.id],
  );
  const buyer = await people.addBuyer();
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  const page = await staff.open('/cards');
  // The list says that nothing waits only when it knows that.
  await refuse(page, 'GET /v1/sales', { status: 409, code: 'busy', times: 3 });
  await page.goto('/deals');
  await expect(page.getByRole('link', { name: 'Pending (1)' })).toBeVisible(OPENS);
  await expect(page.getByRole('main').getByRole('alert').first()).toBeVisible();
  await expect(page.getByText(/^Nothing waits\./)).toBeHidden();
  await page.goto('/deals');
  await expect(page.getByRole('heading', { name: 'Your turn' })).toBeVisible(OPENS);
  await page.getByRole('link', { name: /Paid\. Send it by / }).click();
  await expect(button(page, 'Add the tracking number')).toBeVisible(OPENS);
});

/**
 * One more payment card. Gives the one that the app does not offer by itself. The stand-in calls both the same, so the
 * phone reads another number for it.
 */
async function addSecondCard(world: World, buyer: Person, page: Page): Promise<string> {
  const [row] = await world.query(
    'select provider_customer_id as ref from app.users where id = $1',
    [buyer.id],
  );
  await world.stripe('addCard', String(row?.['ref']), 'works');
  const second = (await buyer.ask('GET /v1/me/payment-methods')).paymentMethods.at(-1)?.id ?? '';
  await page.context().route('**/v1/me/payment-methods', async (route) => {
    const response = await route.fetch();
    const { paymentMethods } = (await response.json()) as { paymentMethods: { id: string }[] };
    const json = {
      paymentMethods: paymentMethods.map((one) =>
        one.id === second ? { ...one, last4: '1881' } : one,
      ),
    };
    await route.fulfill({ response, json });
  });
  return second;
}
/** Of the payment for a sale, as it goes to Stripe. */
const chargedCard = async (world: World, buyer: Person, amountCents: number) =>
  world.query(
    `select payment_method_ref as card from app.money_moves join app.sales on sales.id = sale_id
       where kind = 'charge' and buyer_id = $1 and amount_cents = $2`,
    [buyer.id, amountCents],
  );

test('the payment card that somebody chooses is the one that is charged', async ({
  people,
  world,
}) => {
  const { seller, card, addCard } = await addShop(people);
  const next = await addCard();
  const buyer = await people.addBuyer();
  const page = await buyer.open(`/items/${card.id}`);
  const second = await addSecondCard(world, buyer, page);
  await page.goto(`/items/${card.id}`);

  await button(page, 'Make offer').click();
  await page.getByText('Send it to me').click();
  await page.getByLabel('Your offer').fill('301.11');
  // While the amount for shipping is missing nobody reads a sum that is too low.
  await page.getByRole('dialog').getByText('I do', { exact: true }).click();
  await expect(page.getByText(/is charged .+ at once/)).toBeHidden();
  await page.getByRole('dialog').getByText('The seller', { exact: true }).click();
  await page.getByLabel('Which card pays?').selectOption('Visa 1881');
  await expect(
    page.getByText('When the seller says yes, your Visa 1881 is charged $301.11 at once.'),
  ).toBeVisible();
  await button(page, /^Send offer/).click();
  await expect(page.getByText(/^Offer sent:/)).toBeVisible(OPENS);
  const offerId = page.url().split('/').at(-1) ?? '';
  await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
  expect(await chargedCard(world, buyer, 30_111)).toEqual([{ card: second }]);

  // Another price from the seller: they say yes with the second one again.
  const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
  const first = paymentMethods.find(({ id }) => id !== second)?.id ?? '';
  const asked = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: next.id },
    body: { channel: 'online', amountCents: 20_000, paymentMethodId: first },
  });
  await seller.ask('POST /v1/offers/{offerId}/counter', {
    path: { offerId: asked.id },
    body: { amountCents: 30_222, shippingPaidBy: 'seller' },
  });
  await page.goto(`/deals/offers/${asked.id}`);
  await button(page, 'Buy it for $302.22').click();
  await page.getByLabel('Which card pays?').selectOption('Visa 1881');
  await expect(page.getByText('Your Visa 1881 is charged $302.22 now.')).toBeVisible();
  await button(page.getByRole('dialog'), 'Buy it for $302.22').click();
  await expect(page).toHaveURL(/\/deals\/sales\//, SOON);
  expect(await chargedCard(world, buyer, 30_222)).toEqual([{ card: second }]);

  const last = await addCard();
  await page.goto(`/items/${last.id}`);
  await button(page, 'Place bid').click();
  await page.getByLabel('Your bid').fill('303.33');
  await page.getByLabel(/^Only the seller/).check();
  await page.getByLabel('Which card pays?').selectOption('Visa 1881');
  await expect(page.getByText(/your Visa 1881 is charged at once/)).toBeVisible();
  await button(page, /^Place bid: /).click();
  await expect(page.getByText('Your bid is there: $303.33')).toBeVisible();
  const { bids } = await buyer.ask('GET /v1/bids', { query: { tab: 'open' } });
  await page.goto('/deals');
  await button(page, /PSA 10.*\$303\.33/).click();
  await seller.ask('POST /v1/bids/{bidId}/accept', {
    path: { bidId: bids[0]?.id ?? '' },
    body: { itemId: last.id },
  });
  expect(await chargedCard(world, buyer, 30_333)).toEqual([{ card: second }]);
  // They want to take it back at the same moment, and read why that does not work.
  await button(page, 'Take it back').click();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('This bid is over.');
});

test('an online offer comes back after the sign-in as it was typed', async ({ page, people }) => {
  const { card } = await addShop(people); // at a show that is on, so it could also be an offer at the table
  const buyer = await people.addBuyer();
  await page.goto(`/items/${card.id}`);
  await button(page, 'Make offer').click();
  await page.getByText('Send it to me').click();
  await page.getByLabel('Your offer').fill('400');
  await page.getByRole('dialog').getByText('I do', { exact: true }).click();
  await page.getByLabel('Shipping').fill('5');
  await button(page, 'Send offer: $400').click();
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in or sign up');
  const session = JSON.stringify(await buyer.signIn());
  await page.evaluate((text) => localStorage.setItem('session', text), session);
  await page.reload();

  await expect(page.getByLabel('Your offer')).toHaveValue('400', OPENS);
  await expect(page.getByLabel(/^Send it to me/)).toBeChecked();
  await expect(page.getByLabel('Shipping')).toHaveValue('5');
  await button(page, 'Send offer: $400').click();
  await expect(page.getByText(/^Offer sent: \$400 and \$5 for shipping\./)).toBeVisible(OPENS);
});

test('an offer at the table after a look at what sending it costs', async ({ people }) => {
  const { card } = await addShop(people);
  const buyer = await people.addPerson();
  const page = await buyer.open(`/items/${card.id}`);
  await button(page, 'Make offer').click();
  await page.getByText('Send it to me').click();
  await page.getByLabel('Your offer').fill('400');
  await page.getByRole('dialog').getByText('I do', { exact: true }).click();
  await page.getByText('I am at the show').click();
  await button(page, 'Send offer: $400').click();
  await expect(page.getByText(/^Offer sent: \$400\. /)).toBeVisible(OPENS);
});

test('a bid with a saved card, that card, and the bid taken back', async ({ people }) => {
  const { card } = await addShop(people);
  const bidder = await people.addBuyer();
  const page = await bidder.open(`/items/${card.id}`);
  await button(page, 'Place bid').click();
  const sheet = page.getByRole('dialog', { name: /^(Place|Change your) bid$/ });
  await sheet.getByLabel('Your bid').fill('450');
  await button(sheet, 'Place bid: $450').click();
  await expect(sheet.getByText('Please choose one.')).toBeVisible(); // nobody chooses the name for them
  await sheet.getByLabel(/^Only the seller/).check();
  await button(sheet, 'Place bid: $450').click();
  await expect(sheet.getByRole('alert')).toHaveText('Somebody sells this for the same or less.');
  await expect(sheet.getByRole('link', { name: 'Look at that one' })).toHaveAttribute(
    'href',
    `/items/${card.id}`,
  );
  await sheet.getByLabel('Your bid').fill('385');
  await expect(
    sheet.getByText(
      /^You promise to buy one copy in PSA 10 for \$385\. When a seller says yes, your \w+ \d{4} is charged at once\. The seller chooses which copy\. It lasts 48 hours\. The seller then learns your name\.$/,
    ),
  ).toBeVisible();
  await check(page);
  await takePicture(page, 'bid-sheet');
  await loseAnswer(page, 'POST /v1/bids');
  await button(sheet, 'Place bid: $385').click();
  await expect(sheet).toBeHidden(SOON);
  expect((await bidder.ask('GET /v1/bids', { query: { tab: 'open' } })).bids).toMatchObject([
    { amountCents: 38_500, isAnonymous: true },
  ]);

  // A second one for the same card takes the place of the first.
  await button(page, 'Place bid').click();
  await expect(
    sheet.getByText('You bid $385 for this. The new bid takes its place.'),
  ).toBeVisible();
  await sheet.getByLabel('Your bid').fill('390');
  await button(sheet, 'Place bid: $390').click();
  await expect(sheet).toBeHidden(SOON);

  await page.goto('/account/cards');
  await button(page, 'Remove').click();
  await button(page, 'Remove it').click();
  await expect(page.locator('main').getByRole('alert')).toContainText(
    'An open offer, a bid or an unpaid purchase needs this payment card. End that first.',
  );
  await check(page);
  await page.getByRole('link', { name: 'My deals' }).click();
  await page.getByRole('button', { name: /PSA 10.*\$390, without your name/ }).click();
  await check(page);
  await takePicture(page, 'my-bid');
  await button(page, 'Take it back').click();
  await expect(page.getByRole('heading', { name: 'Your bids' })).toBeHidden();
  await page.goto('/account/cards');
  await button(page, 'Remove').click();
  await button(page, 'Remove it').click();
  await expect(page.getByText('No payment card yet.')).toBeVisible();
  await check(page);
});

test('a bid that had arrived before is not called placed once more', async ({ people }) => {
  const { card } = await addShop(people);
  const bidder = await people.addBuyer();
  const page = await bidder.open(`/items/${card.id}`);
  const route = 'POST /v1/bids';
  // After the lost answer the API wants a rest that is too long to wait for, so the form stops.
  await refuse(page, route, { status: 429, retryAfter: 600 });
  const { done } = await loseAnswer(page, route);
  await button(page, 'Place bid').click();
  const place = async () => {
    await page.getByLabel('Your bid').fill('385');
    await page.getByLabel(/^Only the seller/).check();
    await button(page, 'Place bid: $385').click();
  };
  await place();
  const { id: bidId } = (await done) as { id: string };
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  // They take it back on another phone, forget that, and type the same here.
  await bidder.ask('POST /v1/bids/{bidId}/withdraw', { path: { bidId } });
  await page.reload();
  await button(page, 'Place bid').click();
  await place();
  await expect(page.locator('.toast')).toHaveText('Your bid had arrived before. You took it back.');
});

test('a seller takes a bid, and reads before what counts against them', async ({
  people,
  world,
}) => {
  const { seller, card } = await addShop(people);
  const bidder = await people.addBuyer();
  await placeBid(bidder, seller, card, 410);
  await showBids(world, bidder);
  // Another copy of the same card, and one that is not for sale.
  const { card: product } = await seller.ask('GET /v1/items/{itemId}', {
    path: { itemId: card.id },
  });
  const addCopy = (certNumber: string, priceCents: number | null = 43_000) =>
    seller.ask('POST /v1/items', {
      body: {
        sellerId: seller.sellerId,
        cardId: product?.id ?? '',
        slab: { grader: 'PSA', certNumber, grade: '10' },
        priceCents,
        ships: true,
      },
    });
  const [copy] = [
    await addCopy('70000001'),
    await addCopy('70000002'),
    await addCopy('70000003', null),
  ];
  await people.addPhoto(copy.id); // or nobody can buy it online
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: [copy.id], visibility: 'live' },
  });
  const shop = await seller.open('/inventory/bids');
  await expect(shop.getByText('Anonymous')).toBeVisible(OPENS);
  await expect(shop.locator('main')).not.toContainText('Jordan');
  await expect(
    shop.getByText(/^You get \$\d+(\.\d\d)? after fees, before the postage\.$/),
  ).toBeVisible();
  await check(shop);
  await takePicture(shop, 'bids-for-me');
  await expect(
    shop.getByText('No. 70000002 · you ask $430 It is not for sale online yet.'),
  ).toBeVisible();
  await expect(
    shop.getByText('No. 70000003 · no price It is not for sale online yet.'),
  ).toBeVisible();
  await button(shop, 'Sell for $410').click();
  const copies = shop.getByRole('dialog', { name: 'Which one do you sell?' });
  await expect(copies.locator('.button')).toHaveCount(2); // only those that can go
  await button(copies, 'No. 70000001 · you ask $430').click();
  const question = shop.getByRole('dialog', { name: 'Sell for $410?' });
  await expect(question).toContainText('If you do not sell it to them, it counts against you.');
  await button(question, 'Not now').click();
  expect((await seller.ask('GET /v1/deals', { query: { tab: 'pending' } })).deals).toEqual([]);
  await button(shop, 'Sell for $410').click();
  await button(copies, 'No. 70000001 · you ask $430').click();
  const { promise: mayArrive, resolve: arrive } = Promise.withResolvers<void>();
  await shop.route('**/v1/bids/*/accept', async (route) => {
    await mayArrive;
    await route.fallback();
  });
  await button(question, 'Sell for $410').click();
  await expect(button(shop, 'Sell for $410')).toHaveAttribute('aria-busy', 'true');
  arrive();
  await expect(shop.getByText(/^Paid\. Send it by /)).toBeVisible(SOON);
  const { sales } = await seller.ask('GET /v1/sales', { query: { as: 'seller' } });
  expect(sales.map(({ item }) => item.id)).toEqual([copy.id]);
  await expect(shop.getByText('Jordan Lee').first()).toBeVisible();

  // On a full Wi-Fi nobody waits for long for the one thing that the app asks before its question.
  const { promise: isOver, resolve: letGo } = Promise.withResolvers<void>();
  await shop.route('**/v1/offers/*', async (route) => {
    await isOver;
    await route.fallback();
  });
  await button(shop, 'Cancel the sale').click();
  await expect(button(shop, 'Cancel the sale')).toHaveAttribute('aria-busy', 'true');
  const cancel = shop.getByRole('dialog', { name: 'Cancel the sale?' });
  await expect(cancel).toContainText('When it came from a bid, it counts against you.');
  await button(cancel, 'Keep the sale').click();
  // They are on another page before there is an answer, and nobody asks them there.
  await stopTime(shop);
  await button(shop, 'Cancel the sale').click();
  await expect(button(shop, 'Cancel the sale')).toHaveAttribute('aria-busy', 'true');
  await shop.goBack();
  await shop.clock.resume();
  await expect(shop.getByRole('heading', { name: 'Bids for my cards' })).toBeVisible();
  const heard = shop.waitForResponse('**/v1/offers/*');
  letGo();
  await heard;
  await shop.unrouteAll({ behavior: 'wait' });
  await button(shop, 'Back').click(); // a question over the page would be in the way
  await expect(shop).toHaveURL('/inventory');
  await shop.goForward();
  await expect(shop.getByText(/^Paid\. Send it by /)).toBeVisible(SOON);
  await stopTime(shop);
  await button(shop, 'Cancel the sale').click();
  await expect(cancel).toContainText(
    'in your inventory again, and not for sale. It counts against you.',
  );
  await shop.clock.resume();
  await expect(cancel.locator('.button.main')).toHaveText('Keep the sale');
  await button(cancel, 'Cancel it').click();
  await expect(
    shop.getByText(/^The buyer (got|gets) the money back\. You cancelled it\.$/),
  ).toBeVisible(SOON);
  await expect(shop.getByText(/^(You get|Our fee|Card payment)$/)).toHaveCount(0);
});

test('payment cards are saved in the form of Stripe, which only loads when it opens', async ({
  people,
  errors,
}) => {
  const buyer = await people.addPerson();
  const page = await buyer.open('/account/cards');
  let loaded = 0;
  page.context().on('request', (request) => {
    if (request.url().startsWith('https://js.stripe.com/')) loaded += 1;
  });
  await expect(page.getByText('No payment card yet.')).toBeVisible(OPENS);
  expect(loaded).toBe(0);
  await button(page, 'Add a payment card').click();
  await payWith(page, 'works', 'Save this card');
  await expect(page.getByText(/^Good until \d\d\/20\d\d$/)).toBeVisible(SOON);
  expect(loaded).toBe(1);
  expect(await keptOn(page)).not.toContain('_secret');
  await button(page, 'Use another payment card').click();
  await payWith(page, 'works', 'Save this card');
  await expect(page.getByText(/^Good until /)).toHaveCount(2, SOON);
  expect(loaded).toBe(1);

  // One of them is gone already, from another phone, and the page hears of that only later.
  const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
  await buyer.ask('DELETE /v1/me/payment-methods/{paymentMethodId}', {
    path: { paymentMethodId: paymentMethods[0]?.id ?? '' },
  });
  const { promise: mayAnswer, resolve: answer } = Promise.withResolvers<void>();
  await page.route('**/v1/me/payment-methods', async (route) => {
    await mayAnswer;
    await route.fallback();
  });
  await button(page, 'Remove').first().click();
  await button(page, 'Remove it').click();
  await expect(page.getByText(/^\w+ \d{4} is removed\.$/)).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  answer();
  await expect(page.getByText(/^Good until /)).toHaveCount(1);
  await button(page, 'Use another payment card').click();
  await payWith(page, 'works', 'Save this card');
  await expect(page.getByText(/^Good until /)).toHaveCount(2, SOON);

  // Without a connection it says so, and works again afterwards.
  const other = await buyer.open('/account/cards');
  await expect(other.getByText(/^Good until /)).toHaveCount(2, OPENS);
  await other.context().route('https://js.stripe.com/**', (route) => route.abort(), { times: 1 });
  await button(other, 'Use another payment card').click();
  await button(other, 'Try again').click();
  await expect(other.getByLabel('Test card')).toBeVisible();
  await other.keyboard.press('Escape');

  // And it also says so when the form itself has no answer from Stripe.
  const script = await readFile(new URL('fake-stripe.js', import.meta.url), 'utf8');
  const phone = await buyer.open('/account/cards');
  await phone.context().route('https://js.stripe.com/**', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: script.replace(
        'submit: async () => ({})',
        "submit: async () => ({ error: { type: 'api_connection_error' } })",
      ),
    }),
  );
  await button(phone, 'Use another payment card').click();
  await payWith(phone, 'works', 'Save this card');
  await expect(phone.getByText('That did not work. Try again.')).toBeVisible();
  await cutConnection(other);
  await expect(button(other, /Use another payment card/)).toBeDisabled();
  await expect(button(other, /^Remove/).first()).toBeDisabled(); // or it would ask, and then not do it
  errors.splice(0, errors.length, ...errors.filter((text) => !text.includes('js.stripe.com')));
});

test('half an address is still there after a look into another app', async ({ people }) => {
  const buyer = await people.addPerson();
  const page = await buyer.open('/account/address');
  await expect(
    page.getByText(/ When there is a problem with a sale, we see the city and the ZIP code\. /),
  ).toBeVisible(OPENS);
  await page.getByLabel('Name', { exact: true }).fill('Jordan Lee');
  await page.getByLabel('Street and number').fill('1 Main St');
  // The app asks once more what is saved, and the answer is again that there is nothing.
  const asked = page.waitForResponse('**/v1/me/address');
  await page.clock.setSystemTime(Date.now() + 60_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
  expect((await asked).status()).toBe(404);
  await expect(page.getByLabel('Street and number')).toHaveValue('1 Main St');
  await page.getByLabel('City').fill('Dallas');
  await page.getByLabel('State').selectOption('TX');
  await page.getByLabel('ZIP code').fill('75201');
  await button(page, 'Save the address').click();
  await expect(page.getByText('Address saved.')).toBeVisible();
  await expect(page).toHaveURL('/account');
  expect(await buyer.ask('GET /v1/me/address')).toMatchObject({ line1: '1 Main St', region: 'TX' });
});

test('what has begun goes on when payments are switched off', async ({ people }) => {
  const { seller, card, addCard } = await addShop(people);
  const buyer = await people.addBuyer();
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  const next = await addCard();
  const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
  const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: next.id },
    body: { channel: 'online', amountCents: 30_000, paymentMethodId: paymentMethods[0]?.id ?? '' },
  });
  await placeBid(buyer, seller, next, 250);

  // A new phone that has not heard yet whether somebody can pay online does not say that nobody can.
  const fresh = await buyer.open('/health');
  await fresh.route('**/v1/settings', (route) => route.abort());
  await fresh.goto('/deals');
  await button(fresh, /PSA 10.*\$250/).click(OPENS);
  await expect(fresh.getByRole('dialog', { name: 'Your bid' })).toContainText(
    'When a seller says yes, your card is charged at once.',
  );
  await fresh.goto(`/deals/offers/${offer.id}`);
  await expect(fresh.locator('main')).toContainText('your card is charged', OPENS);
  await expect(fresh.locator('main')).not.toContainText('Nobody can pay');
  await fresh.close();

  const shop = await seller.open('/health');
  await switchOff(shop, seller);
  await shop.goto('/deals');
  await shop.getByRole('link', { name: /^.*Paid\. Send it by / }).click();
  await button(shop, 'Add the tracking number').click();
  await shop.getByLabel('Who brings it?').selectOption('usps');
  await shop.getByRole('textbox', { name: 'Tracking number' }).fill(TRACKING);
  await button(shop, 'Save the number').click();
  await expect(shop.getByText(/^On its way\./)).toBeVisible();

  // An open offer or bid can only end, so nobody reads that their card will be charged.
  const page = await buyer.open('/health');
  await switchOff(page, buyer);
  await page.goto(`/deals/offers/${offer.id}`);
  await expect(
    page.getByText(/^Offer sent: \$300, shipping included\. They have until /),
  ).toBeVisible(OPENS);
  await expect(page.locator('main')).not.toContainText('is charged');
  await page.goto('/deals');
  await button(page, /PSA 10.*\$250/).click();
  const bid = page.getByRole('dialog', { name: 'Your bid' });
  await expect(bid).toContainText('Nobody can pay online at the moment, so no seller can say yes.');
  await expect(bid).not.toContainText('is charged');
  await button(bid, 'Take it back').click();
  await expect(bid).toBeHidden();
  await shop.goto(`/deals/offers/${offer.id}`);
  await expect(
    shop.getByText('Nobody can pay online at the moment, so this offer can only end.'),
  ).toBeVisible(OPENS);
  await expect(button(shop, /^Accept/)).toBeHidden();
  await button(shop, 'No thanks').click();
  await expect(shop.getByText('You said no.')).toBeVisible();

  await shop.goto('/inventory/bids');
  await expect(shop.getByRole('heading', { level: 1, name: 'Not at the moment' })).toBeVisible(
    OPENS,
  );

  // What Stripe still has of somebody can go. The offer has ended, so nothing needs it.
  await page.goto('/account/cards');
  await expect(page.getByText(/^Visa \d{4}$/)).toBeVisible(OPENS);
  await expect(button(page, /payment card$/)).toHaveCount(0);
  await check(page);
  await button(page, 'Remove').click();
  await button(page, 'Remove it').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Not at the moment' })).toBeVisible();
});

test('a card comes back also when nobody can pay online any more', async ({ people }) => {
  const { seller, card } = await addShop(people);
  const staff = await people.addStaff(seller);
  const buyer = await people.addBuyer();
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  await ship(seller, saleId);
  await report(buyer, saleId);
  // The address of somebody else in the shop helps nobody.
  for (const [person, isOwner] of [
    [staff, false],
    [seller, true],
  ] as const) {
    const shop = await person.open('/health');
    await switchOff(shop, person);
    await shop.goto(`/deals/sales/${saleId}`);
    await button(shop, 'Take the card back').click();
    const answer = shop.getByRole('dialog', { name: 'Take the card back' });
    await answer.getByLabel(/^A word to the buyer/).fill('Please pack it well');
    await button(answer, 'Take the card back').click();
    await expect(answer.getByRole('alert')).toHaveText(
      'To get the card back, the owner of the shop has to add an address.',
    );
    await expect(answer.getByLabel('Street and number')).toBeVisible({ visible: isOwner });
    await check(shop);
    if (!isOwner) continue;
    await takePicture(shop, 'return-address');
    await answer.getByLabel('Name', { exact: true }).fill('Sam Field');
    await answer.getByLabel('Street and number').fill('9 Elm St');
    await answer.getByLabel('City').fill('Austin');
    await answer.getByLabel('State').selectOption('TX');
    await answer.getByLabel('ZIP code').fill('78701');
    await button(answer, 'Save the address').click();
    await expect(shop.getByText(/^The buyer sends it back by /)).toBeVisible();
    await expect(shop.getByText('Please pack it well')).toBeVisible();
  }
});

for (const { width, text } of [
  { width: 320, text: 100 },
  { width: 1200, text: 100 },
  { width: 390, text: 200 },
]) {
  test(`the pages of a sale fit on ${width} px with ${text}% text`, async ({ people }) => {
    const { seller, card, addCard } = await addShop(people);
    const buyer = await people.addBuyer();
    const sent = await buy(buyer, seller, card);
    const paid = await buy(buyer, seller, await addCard());
    await isNow(buyer, sent, 'paid');
    await isNow(buyer, paid, 'paid');
    await ship(seller, sent);
    for (const [person, addresses] of [
      [
        buyer,
        ['/account/address', '/account/cards', `/deals/sales/${sent}`, `/deals/sales/${paid}`],
      ],
      [seller, ['/deals', '/inventory/bids', `/deals/sales/${sent}`, `/deals/sales/${paid}`]],
    ] as const) {
      const page = await person.open('/deals');
      await page.setViewportSize({ width, height: 844 });
      for (const address of addresses) {
        await page.goto(address);
        await expect(page.locator('main')).not.toBeEmpty(OPENS);
        await expect(page.locator('.shapes')).toHaveCount(0, OPENS);
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size;
        }, `${text}%`);
        await check(page);
      }
    }
  });
}
