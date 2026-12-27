import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';

// With the page of a card, which opens the sheets. inApp is the app as it is built, with its strict policy.
import { test as withCardPage } from '../../apps/web/test/deals-app/stand-in.ts';
import {
  check,
  cutConnection,
  expect,
  type Item,
  loseAnswer,
  type People,
  type Person,
  reopen,
  takePicture,
  test as base,
  type World,
} from './person.ts';

// Purchases that are paid online, against the stand-in for Stripe. Nothing here has met the real one.
const test = withCardPage.extend({ payments: 'on' });
const inApp = base.extend({ payments: 'on' });
test.describe.configure({ mode: 'parallel' });

const SOON = { timeout: 25_000 };
const button = (page: Page | Locator, name: string | RegExp) => page.getByRole('button', { name });
const TRACKING = '9400111899223197428490'; // a good number of USPS
const HOME = {
  name: 'Sam Field',
  line1: '9 Elm St',
  city: 'Austin',
  region: 'TX',
  postalCode: '78701',
};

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
  await expect(page.getByText(/^Offer sent: \$400 and \$5 for shipping\./)).toBeVisible();

  const shop = await seller.open('/deals');
  await shop.getByRole('link', { name: card.player }).click();
  // What the API says, and not what the app has worked out.
  await expect(shop.getByText(/you send the card\. You get \$389 after fees\.$/)).toBeVisible();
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
  await shop.getByRole('textbox', { name: 'Tracking number' }).fill(TRACKING.replace(/0$/, '1'));
  await button(shop, 'Save the number').click();
  await expect(shop.getByText('Look at this number again. It does not look right.')).toBeVisible();
  await button(shop, 'Correct the number').click();
  await shop.getByRole('textbox', { name: 'Tracking number' }).fill(TRACKING);
  await button(shop, 'Save the number').click();
  await expect(shop.getByRole('link', { name: TRACKING })).toHaveAttribute('rel', /noreferrer/);
  await expect(shop.getByText(/^On its way\. Without a word from the buyer /)).toBeVisible();

  await page.getByRole('link', { name: 'See the purchase' }).click(SOON);
  await expect(
    page.getByText(
      /^On its way\. Tell us when it is here\. Without a word it counts as delivered on /,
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
  expect((await seller.ask('GET /v1/sales/{saleId}', { path: { saleId } })).isAnonymous).toBe(
    false,
  );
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
});

inApp('a card that is refused, once, twice, and then another one', async ({ people, world }) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer('declined');
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'failed');
  const page = await buyer.open('/deals');
  await expect(page.getByRole('link', { name: 'Pending (1)' })).toBeVisible();
  await page.getByRole('link', { name: /Your card was refused\. Choose another one by / }).click();
  await check(page);
  await button(page, 'Pay $385').click();
  await payWith(page, 'declined', 'Pay $385');
  await expect(page.getByText('Your card was declined.')).toBeVisible();
  await takePicture(page, 'pay-again');

  // They look for another card, and the phone closes the app meanwhile. Nothing of the payment is kept on it.
  const again = await reopen(page);
  const kept = await again.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage, location.href]),
  );
  expect(kept).not.toContain('_secret');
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

inApp('a bank that wants to ask, and a payment that takes a while', async ({ people, world }) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer('needsBuyer');
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'failed');
  const page = await buyer.open(`/deals/sales/${saleId}`);
  await expect(page.getByText(/^Your bank wants to ask you\. Do it by /)).toBeVisible();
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

inApp(
  'says yes to a price online: what is charged is said before, and it is one purchase',
  async ({ people, world }) => {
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
    ).toBeVisible();
    await button(page, 'Buy it for $397').click();
    const sheet = page.getByRole('dialog', { name: 'Buy it' });
    await expect(sheet.getByText(/^Your \w+ \d{4} is charged \$397 now\.$/)).toBeVisible();
    expect(
      (await world.stripe('payments')).filter(({ amountCents }) => amountCents === 39_700),
    ).toEqual([]);
    await check(page);
    await takePicture(page, 'accept-online');
    await loseAnswer(page, 'POST /v1/offers/{offerId}/accept');
    await button(sheet, 'Buy it for $397').dblclick();
    await expect(page).toHaveURL(/\/deals\/sales\//, SOON);
    await expect(page.getByText(/^Paid\. The seller sends it by /)).toBeVisible(SOON);
    const mine = (await world.stripe('payments')).filter(
      ({ amountCents }) => amountCents === 39_700,
    );
    expect(mine).toMatchObject([{ status: 'paid' }]);
  },
);

/** A photo as a phone takes it. */
const photo = async (color: string) => ({
  name: 'photo.jpg',
  mimeType: 'image/jpeg',
  buffer: await sharp({ create: { width: 900, height: 700, channels: 3, background: color } })
    .jpeg()
    .toBuffer(),
});

inApp(
  'a problem with a photo, the card goes back, and so does the money',
  async ({ people, world }) => {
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
    await report
      .getByLabel('Tell the seller about it')
      .fill('The case is broken.\nSee the corner.');
    await button(report, 'Send it to the seller').click();
    await expect(report.getByText('Please choose one.')).toBeVisible();
    await report.getByLabel('It is damaged').check();
    await button(report, 'Send it to the seller').click();
    await expect(report.getByRole('alert')).toHaveText('Add a photo that shows the problem first.');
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
    await expect(shop.getByText('The case is broken.\nSee the corner.')).toBeVisible();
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
    await answer.getByRole('link', { name: 'Add my address' }).click();
    await expect(shop.getByRole('heading', { level: 1, name: 'Address' })).toBeVisible();
    await seller.ask('PUT /v1/me/address', { body: HOME });
    await shop.goto(`/deals/sales/${saleId}`);
    await button(shop, 'Take the card back').click();
    await button(answer, 'Take the card back').click();
    await expect(shop.getByText(/^The buyer sends it back by /)).toBeVisible();

    await expect(page.getByText(/^Send the card back by /)).toBeVisible(SOON);
    await expect(page.locator('address').first()).toHaveText('Sam Field9 Elm StAustin, TX 78701');
    await button(page, 'Add the tracking number').click();
    await page.getByLabel('Who brings it?').selectOption('usps');
    await page.getByRole('textbox', { name: 'Tracking number' }).fill(TRACKING);
    await button(page, 'Save the number').click();
    await expect(page.getByText(/^On its way back\./)).toBeVisible();

    await button(shop, 'It is here').click(SOON);
    await expect(shop.getByText('The buyer then gets all the money back.')).toBeVisible();
    await button(shop.getByRole('dialog'), 'It is here').click();
    await expect(shop.getByText(/^The buyer (got|gets) the money back\./).first()).toBeVisible(
      SOON,
    );
    await expect(page.getByText(/^You got your money back\./).first()).toBeVisible(SOON);
    // An address and a number are of no use to anybody any more.
    for (const one of [page, shop]) await expect(one.locator('address')).toHaveCount(0);
    const payments = await world.stripe('payments');
    expect(payments.find((one) => one.saleId === saleId)).toMatchObject({ refundedCents: 38_500 });
  },
);

inApp('a seller who does not agree, and a buyer who takes it back', async ({ people }) => {
  const { seller, card } = await addShop(people);
  const buyer = await people.addBuyer();
  const saleId = await buy(buyer, seller, card);
  await isNow(buyer, saleId, 'paid');
  await ship(seller, saleId);
  const page = await buyer.open(`/deals/sales/${saleId}`);
  await button(page, 'Report a problem').click();
  await page.getByLabel('It is a fake').check();
  await page.getByLabel('Tell the seller about it').fill('The label looks wrong');
  await page.getByLabel('Add a photo').setInputFiles(await photo('#224488'));
  await expect(button(page, 'Photo 1, show it large')).toBeVisible(SOON);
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
});

inApp(
  'a parcel that never came, and a purchase that nobody wants any more',
  async ({ people, world }) => {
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
    await button(page, 'Send it to the seller').click();
    const shop = await seller.open(`/deals/sales/${saleId}`);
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
    await expect(question.locator('.button.main')).toHaveText('Keep it');
    await button(question, 'Cancel it').click();
    await expect(phone.getByText(/^You cancelled it\./)).toBeVisible();
    await expect(phone.getByText('You cancelled it. Nothing was charged.')).toBeVisible(SOON);
    await expect(button(phone, /^Pay/)).toBeHidden();
  },
);

test('a bid with a saved card, that card, and the bid taken back', async ({ people }) => {
  const { card } = await addShop(people);
  const bidder = await people.addBuyer();
  const page = await bidder.open(`/items/${card.id}`);
  await button(page, 'Place bid').click();
  const sheet = page.getByRole('dialog', { name: /^(Place|Change your) bid$/ });
  await sheet.getByLabel('Your bid').fill('385');
  await button(sheet, 'Place bid: $385').click();
  await expect(sheet.getByText('Please choose one.')).toBeVisible(); // nobody chooses the name for them
  await sheet.getByLabel(/^Only the seller/).check();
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

inApp(
  'a seller takes a bid, and reads before what counts against them',
  async ({ people, world }) => {
    const { seller, card } = await addShop(people);
    const bidder = await people.addBuyer();
    const { card: product, slab } = await seller.ask('GET /v1/items/{itemId}', {
      path: { itemId: card.id },
    });
    const { paymentMethods } = await bidder.ask('GET /v1/me/payment-methods');
    const bid = await bidder.ask('POST /v1/bids', {
      body: {
        cardId: product?.id ?? '',
        slab: { grader: slab?.grader ?? 'PSA', grade: slab?.grade ?? '10' },
        amountCents: 41_000,
        isAnonymous: true,
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    // Others only see it from the next full hour on.
    await world.query(
      `update app.bids set created_at = created_at - interval '2 hours' where id = $1`,
      [bid.id],
    );
    const shop = await seller.open('/inventory/bids');
    await expect(shop.getByText('Anonymous')).toBeVisible();
    await expect(shop.locator('main')).not.toContainText('Jordan');
    await expect(
      shop.getByText(/^You get \$\d+(\.\d\d)? after fees, before the postage\.$/),
    ).toBeVisible();
    await check(shop);
    await takePicture(shop, 'bids-for-me');
    await button(shop, 'Sell for $410').click();
    const question = shop.getByRole('dialog', { name: 'Sell for $410?' });
    await expect(question).toContainText('If you do not sell it to them, it counts against you.');
    await button(question, 'Not now').click();
    expect((await seller.ask('GET /v1/deals', { query: { tab: 'pending' } })).deals).toEqual([]);
    await button(shop, 'Sell for $410').click();
    await button(question, 'Sell for $410').click();
    await expect(shop.getByText(/^Paid\. Send it by /)).toBeVisible(SOON);
    await expect(shop.getByText('Jordan Lee').first()).toBeVisible();

    await button(shop, 'Cancel the sale').click();
    const cancel = shop.getByRole('dialog', { name: 'Cancel the sale?' });
    await expect(cancel).toContainText('It counts against you.');
    await expect(cancel.locator('.button.main')).toHaveText('Keep the sale');
    await button(cancel, 'Cancel it').click();
    await expect(
      shop.getByText(/^The buyer (got|gets) the money back\. You cancelled it\.$/),
    ).toBeVisible(SOON);
  },
);

inApp(
  'payment cards are saved in the form of Stripe, which only loads when it opens',
  async ({ people, errors }) => {
    const buyer = await people.addPerson();
    const page = await buyer.open('/account/cards');
    let loaded = 0;
    page.context().on('request', (request) => {
      if (request.url().startsWith('https://js.stripe.com/')) loaded += 1;
    });
    await expect(page.getByText('No payment card yet.')).toBeVisible();
    expect(loaded).toBe(0);
    await button(page, 'Add a payment card').click();
    await payWith(page, 'works', 'Save this card');
    await expect(page.getByText(/^Good until \d\d\/20\d\d$/)).toBeVisible(SOON);
    expect(loaded).toBe(1);
    await button(page, 'Use another payment card').click();
    await payWith(page, 'works', 'Save this card');
    await expect(page.getByText(/^Good until /)).toHaveCount(2, SOON);
    expect(loaded).toBe(1);

    // Without a connection it says so, and works again afterwards.
    const other = await buyer.open('/account/cards');
    await expect(other.getByText(/^Good until /)).toHaveCount(2);
    await other.context().route('https://js.stripe.com/**', (route) => route.abort(), { times: 1 });
    await button(other, 'Use another payment card').click();
    await button(other, 'Try again').click();
    await expect(other.getByLabel('Test card')).toBeVisible();
    await other.keyboard.press('Escape');
    await cutConnection(other);
    await expect(button(other, /Use another payment card/)).toBeDisabled();
    errors.splice(0, errors.length, ...errors.filter((text) => !text.includes('js.stripe.com')));
  },
);

inApp('half an address is still there after a look into another app', async ({ people }) => {
  const buyer = await people.addPerson();
  const page = await buyer.open('/account/address');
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

inApp('what has begun goes on when payments are switched off', async ({ people }) => {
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
  const shop = await seller.open('/health');
  const settings = await seller.ask('GET /v1/settings');
  await shop.context().route('**/v1/settings', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': new URL(shop.url()).origin },
      json: { ...settings, onlinePayments: false },
    }),
  );
  await shop.goto('/deals');
  await shop.getByRole('link', { name: /^.*Paid\. Send it by / }).click();
  await button(shop, 'Add the tracking number').click();
  await shop.getByLabel('Who brings it?').selectOption('usps');
  await shop.getByRole('textbox', { name: 'Tracking number' }).fill(TRACKING);
  await button(shop, 'Save the number').click();
  await expect(shop.getByText(/^On its way\./)).toBeVisible();

  // An open offer can only end.
  await shop.goto(`/deals/offers/${offer.id}`);
  await expect(
    shop.getByText('Nobody can pay online at the moment, so this offer can only end.'),
  ).toBeVisible();
  await expect(button(shop, /^Accept/)).toBeHidden();
  await button(shop, 'No thanks').click();
  await expect(shop.getByText('You said no.')).toBeVisible();

  await shop.goto('/inventory/bids');
  await expect(shop.getByRole('heading', { level: 1, name: 'Not at the moment' })).toBeVisible();
});

for (const { width, text } of [
  { width: 320, text: 100 },
  { width: 1200, text: 100 },
  { width: 390, text: 200 },
]) {
  inApp(`the pages of a sale fit on ${width} px with ${text}% text`, async ({ people }) => {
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
        await expect(page.locator('main')).not.toBeEmpty();
        await expect(page.locator('.shapes')).toHaveCount(0);
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size;
        }, `${text}%`);
        await check(page);
      }
    }
  });
}
