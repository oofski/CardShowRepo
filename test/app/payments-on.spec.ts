import type { Page } from '@playwright/test';
import sharp from 'sharp';

import {
  check,
  expect as quickExpect,
  type People,
  type Person,
  refuse,
  reopen,
  takePicture,
  test as base,
  type World,
} from './person.ts';

// Plans, payouts and sales that an admin has to decide, against the stand-in for Stripe. Nothing here has met the real one.
const test = base.extend({ payments: 'on' });
// Nothing on these pages loads again by itself. So a longer wait hides nothing, and a slow machine can need one to open a
// page: the app starts, and then asks who somebody is, and then for the page.
const expect = quickExpect.configure({ timeout: 20_000 });
// Each of these waits several times for what Stripe tells us, and for the worker. A slow machine needs a minute for that.
test.describe.configure({ timeout: 120_000 });

const SOON = { timeout: 25_000 };
const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name });
/** What somebody has begun at Stripe, by our own tables. */
async function refOf(world: World, person: Person, sql: string): Promise<string> {
  const [row] = await world.query(sql, [person.sellerId]);
  const ref = row?.['ref'];
  if (typeof ref !== 'string') throw new Error('Nothing was begun at Stripe');
  return ref;
}
const CHECKOUT = `select provider_checkout_id as ref from app.subscriptions
  where seller_id = $1 order by created_at desc limit 1`;
const ACCOUNT = 'select provider_account_id as ref from app.seller_accounts where id = $1';

test('a plan counts once Stripe says so, and an address never does', async ({ people, world }) => {
  const seller = await people.addSeller();
  const page = await seller.open('/seller/plan');
  await expect(page.getByText('0 of 50 cards are shown.')).toBeVisible();
  await expect(page.getByText('$30 a month')).toBeVisible();
  await expect(page.getByText('4% of the price')).toBeVisible();
  await check(page);
  await takePicture(page, 'plan');
  await page.getByRole('button', { name: 'Choose the Seller plan' }).click();
  await expect(page.getByRole('heading', { name: 'A page of Stripe' })).toBeVisible();
  const secret = page.url();
  expect(secret).toMatch(/^https:\/\/checkout\.example\.com\//);

  // Whoever writes the address themselves has not paid.
  await page.goto('/seller/plan?checkout=done');
  await expect(page.getByText('Stripe has told us nothing about a payment yet.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Free plan' }).first()).toBeVisible();
  await expect(page.getByText(/^You have the/)).toHaveCount(0);
  await expect(page).toHaveURL('/seller/plan');
  await check(page);
  // The page of Stripe opens private data, so it is nowhere on this phone.
  const kept = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(kept).not.toContain('checkout.example.com');

  await world.stripe('payCheckout', await refOf(world, seller, CHECKOUT));
  await page.getByRole('button', { name: 'Look again' }).click();
  await expect(page.getByText('You have the Seller plan now.')).toBeVisible(SOON);
  await expect(page.getByText('$30 a month.')).toBeVisible();
  await expect(page.getByText('There is no limit.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Choose the/ })).toHaveCount(0);
  await check(page);

  // The way to Stripe and back asks there again, without any word in the address.
  await page.getByRole('button', { name: 'Change the plan or the card' }).click();
  await expect(page.getByRole('heading', { name: 'A page of Stripe' })).toBeVisible();
  const [asked] = await Promise.all([
    page.waitForRequest((request) => request.url().endsWith('/v1/seller/refresh')),
    page.goto('/seller/plan'),
  ]);
  expect(asked.method()).toBe('POST');

  await page.getByRole('button', { name: 'Cancel the plan' }).click();
  const question = dialog(page, 'Cancel the Seller plan?');
  await expect(
    question.getByText('After that you can show 50 cards at the same time.'),
  ).toBeVisible();
  await question.getByRole('button', { name: 'Keep it' }).click();
  expect((await seller.ask('GET /v1/subscriptions')).subscription?.endsAt).toBeNull();
  await page.getByRole('button', { name: 'Cancel the plan' }).click();
  await question.getByRole('button', { name: 'Cancel the plan' }).click();
  await expect(page.getByText('It is cancelled, and ends on')).toBeVisible(SOON);
  await expect(page.getByRole('button', { name: 'Cancel the plan' })).toHaveCount(0);
});

test('the check for payouts goes on after a link that was too old', async ({ people, world }) => {
  const seller = await people.addSeller();
  const page = await seller.open('/account');
  await page.getByRole('link', { name: 'Payouts' }).click();
  await expect(page.getByText('Stripe first checks who you are')).toBeVisible();
  await check(page);
  await page.getByRole('button', { name: 'Start the check' }).click();
  await expect(page.getByRole('heading', { name: 'A page of Stripe' })).toBeVisible();

  await page.goto('/seller/payouts?link=expired');
  await expect(page.getByText('That page was open for too long.')).toBeVisible();
  await expect(page.getByText('Stripe needs something more from you.')).toBeVisible(SOON);
  await expect(page).toHaveURL('/seller/payouts');
  await check(page);
  await page.getByRole('button', { name: 'Go on with the check' }).click();
  await expect(page.getByRole('heading', { name: 'A page of Stripe' })).toBeVisible();

  const account = await refOf(world, seller, ACCOUNT);
  await world.stripe('changeSeller', account, { enabled: false, need: 'review' });
  await page.goto('/seller/payouts');
  await expect(page.getByText('Stripe looks at what you have sent.')).toBeVisible(SOON);
  // Stripe tells us by itself, and only the page that somebody opens after that shows it.
  const hears = (state: { enabled: boolean; need: 'support' | null }) =>
    expect.poll(() => seller.ask('GET /v1/seller/onboarding'), SOON).toMatchObject(state);
  await world.stripe('changeSeller', account, { enabled: true, need: null });
  await hears({ enabled: true, need: null });
  const ready = await reopen(page);
  await expect(ready.getByText('All is set up.')).toBeVisible();
  await check(ready);

  // Only a person can help with a closed account.
  await world.stripe('closeSeller', account);
  await hears({ enabled: false, need: 'support' });
  await ready.reload();
  await expect(ready.getByText('Please write to us.')).toBeVisible();
  await expect(ready.getByRole('main').getByRole('button')).toHaveCount(0);
  await expect(ready.getByRole('link', { name: 'help@example.com' })).toBeVisible();
  const admin = await people.addAdmin();
  const office = await admin.open('/admin');
  await expect(
    office.getByRole('heading', { name: 'Stripe has closed their account' }),
  ).toBeVisible();
  await expect(office.getByText(`@${seller.handle}`)).toBeVisible();
});

test('we ask Stripe what has happened there until we know it, and only for the page that asked', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/seller/payouts');
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/v1/seller/refresh')) asked.push(request.method());
  });
  // Whoever goes on to another page while Stripe is slow stays there.
  const { promise: hasArrived, resolve: arrive } = Promise.withResolvers<void>();
  await page.route('**/v1/seller/onboarding', async (route) => {
    if (route.request().method() === 'POST') await hasArrived;
    await route.fallback();
  });
  const answer = page.waitForResponse(
    (response) =>
      response.url().endsWith('/v1/seller/onboarding') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Start the check' }).click();
  const tabs = page.getByRole('navigation', { name: 'Main' });
  await tabs.getByRole('link', { name: 'Cards' }).click();
  await expect(page.getByRole('searchbox')).toBeVisible();
  arrive();
  await (await answer).finished();
  await tabs.getByRole('link', { name: 'Booths' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Booths');

  await page.goto('/seller/payouts');
  await page.getByRole('main').getByRole('button').click();
  await expect(page.getByRole('heading', { name: 'A page of Stripe' })).toBeVisible();
  // Back in the hall, where the Wi-Fi is full. So long that the app does not wait for it.
  await refuse(page, 'POST /v1/seller/refresh', { status: 503, retryAfter: 120 });
  await page.goto('/seller/payouts');
  await expect(page.getByText('It still does not work. Try again.')).toBeVisible();
  expect(asked).toHaveLength(1);
  // They give up, and open it again later. How it stood before Stripe was asked takes longer to arrive, and is old then.
  const isOld = Promise.withResolvers<void>();
  const isSeen = Promise.withResolvers<void>();
  const isAsked = Promise.withResolvers<void>();
  await page.route(
    '**/v1/seller/onboarding',
    async (route) => {
      const response = await route.fetch();
      isOld.resolve();
      await isAsked.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.route('**/v1/seller/refresh', async (route) => {
    await Promise.all([isOld.promise, isSeen.promise]);
    await route.fallback();
  });
  await page.reload();
  await expect.poll(() => asked.length).toBe(2);
  const moment = page.getByText('One moment. We ask Stripe.');
  await expect(moment).toBeVisible();
  isSeen.resolve();
  await expect(moment).toHaveCount(0);
  isAsked.resolve();
  await expect(page.getByText('Stripe needs something more from you.')).toBeVisible(SOON);
  await expect(page.getByText('It still does not work.')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Stripe needs something more from you.')).toBeVisible();
  expect(asked).toHaveLength(2); // there was an answer
});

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

test('a plan and payouts that have begun stay when payments are switched off', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller();
  await seller.ask('POST /v1/subscriptions', { body: { plan: 'team' } });
  await world.stripe('payCheckout', await refOf(world, seller, CHECKOUT));
  await people.allowPayouts(seller);
  const page = await seller.open('/account');
  await switchOff(page, seller);
  await page.goto('/seller/plan');
  await expect(page.getByRole('heading', { name: 'Team plan' })).toBeVisible();
  await expect(page.getByText('$100 a month.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel the plan' })).toBeVisible();
  // Also when the first request finds no way through the hall.
  await refuse(page, 'GET /v1/seller/onboarding', { status: 503, retryAfter: 30 });
  await page.goto('/seller/payouts');
  await page.getByRole('main').getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('All is set up.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'See my payouts' })).toBeVisible();

  // Somebody else has begun nothing, and reads nothing about it.
  const other = await people.addSeller();
  const phone = await other.open('/account');
  await switchOff(phone, other);
  await phone.goto('/seller/plan');
  await expect(phone.getByRole('heading', { name: 'Free plan' })).toBeVisible();
  expect(await phone.getByRole('main').innerText()).not.toMatch(/\$|month/);
  await phone.goto('/seller/payouts');
  await expect(phone.getByRole('heading', { name: 'Not at the moment' })).toBeVisible();
});

/** A sale that was paid and has arrived, and the two do not agree about the card. */
async function addDispute(people: People, seller: Person, buyer: Person) {
  const item = await people.addItem(seller, { ships: true, hasPhoto: true });
  const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
  const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: item.id },
    body: {
      channel: 'online',
      amountCents: 38_000,
      shippingPaidBy: 'buyer',
      shippingCents: 500,
      paymentMethodId: paymentMethods[0]?.id ?? '',
    },
  });
  const { sale } = await seller.ask('POST /v1/offers/{offerId}/accept', {
    path: { offerId: offer.id },
  });
  const path = { saleId: sale?.id ?? '' };
  const state = async () => (await seller.ask('GET /v1/sales/{saleId}', { path })).state;
  await expect.poll(state, SOON).toBe('sold');
  await seller.ask('POST /v1/sales/{saleId}/shipment', {
    path,
    body: { carrier: 'usps', trackingNumber: '9400111899223197428497' },
  });
  await buyer.ask('POST /v1/sales/{saleId}/received', { path });
  const jpeg = await sharp({
    create: { width: 900, height: 700, channels: 3, background: '#884422' },
  })
    .jpeg()
    .toBuffer();
  const { photo, upload } = await buyer.ask('POST /v1/sales/{saleId}/evidence', {
    path,
    body: { contentType: 'image/jpeg', bytes: jpeg.length },
  });
  await fetch(upload.url, {
    method: upload.method,
    headers: upload.headers,
    body: new Uint8Array(jpeg),
  });
  await buyer.ask('POST /v1/sales/{saleId}/evidence/{evidenceId}/uploaded', {
    path: { ...path, evidenceId: photo.id },
  });
  // The page for admins does not look again by itself.
  const photoState = async () =>
    (await buyer.ask('GET /v1/sales/{saleId}', { path })).photos.map(({ status }) => status);
  await expect.poll(photoState, SOON).toEqual(['ready']);
  const { dispute } = await buyer.ask('POST /v1/sales/{saleId}/dispute', {
    path,
    body: { reason: 'damaged', note: 'A corner is <i>bent</i>.' },
  });
  await seller.ask('POST /v1/disputes/{disputeId}/answer', {
    path: { disputeId: dispute?.id ?? '' },
    body: { answer: 'contest', note: 'It was fine when I sent it.' },
  });
  return { ...path, disputeId: dispute?.id ?? '', player: item.player };
}

test('an admin reads both sides and gives the money back, and nobody decides about their own sale', async ({
  people,
  world,
}) => {
  test.setTimeout(240_000); // two sales from the offer to the problem, and six looks for what breaks a rule
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  await people.allowPayouts(seller);
  const buyer = await people.addBuyer();
  const { saleId, disputeId, player } = await addDispute(people, seller, buyer);
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await page.getByRole('link', { name: /^Problems with sales/ }).click();
  await check(page);
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await expect(page.getByText('A corner is <i>bent</i>.')).toBeVisible(); // as text and nothing else
  await expect(page.getByText('It was fine when I sent it.')).toBeVisible();
  await expect(page.getByText('The buyer is in Dallas, TX 75201.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'USPS 9400111899223197428497' })).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  await expect(page.getByRole('button', { name: /show it large/ })).toBeVisible(SOON);
  for (const [width, text] of [
    [320, 100],
    [1200, 100],
    [390, 200],
    [390, 100],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
  }
  await takePicture(page, 'dispute');

  await page.getByRole('button', { name: 'Money back' }).click();
  const sheet = dialog(page, 'Money back');
  await expect(sheet.getByText('$385.')).toBeVisible();
  await expect(sheet.getByText('keeps the card. This is final.')).toBeVisible();
  await expect(
    sheet.getByText(`Both @${buyer.handle} and @${seller.handle} read exactly this.`),
  ).toBeVisible();
  const act = sheet.getByRole('button', { name: 'Money back' });
  await expect(act).toBeDisabled(); // money never moves with one tap
  await sheet.getByLabel('Why?').fill('The photo shows the bent corner.');
  await check(page);
  await act.click();
  await expect(page.getByText('The buyer got the money back.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What do we do?' })).toHaveCount(0);
  const { dispute } = await seller.ask('GET /v1/sales/{saleId}', { path: { saleId } });
  expect(dispute).toMatchObject({
    decision: 'refunded',
    decisionNote: 'The photo shows the bent corner.',
  });

  // It is no sale any more, and the seller reads why it is missing in the sum.
  await world.query(
    `update app.seller_accounts set granted_plan = 'team', plan = 'team' where id = $1`,
    [seller.sellerId],
  );
  const phone = await seller.open('/seller/money?days=all');
  await expect(phone.getByText('1 sale for $385 was paid back, and is not counted.')).toBeVisible();
  await expect(phone.getByText('0 sales')).toBeVisible();

  // An admin who works for the seller reads one sentence, and nothing of the two sides.
  const next = await addDispute(people, seller, buyer);
  await world.query(
    `insert into app.seller_members (id, seller_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'staff')`,
    [seller.sellerId, admin.id],
  );
  await page.goto(`/admin/disputes/${next.disputeId}`);
  await expect(
    page.getByText('You are part of this deal. Another admin has to look at it.'),
  ).toBeVisible();
  expect(await page.getByRole('main').innerText()).not.toMatch(/\bbent\b|\bfine\b|Dallas/);
  expect(next.disputeId).not.toBe(disputeId);
});
