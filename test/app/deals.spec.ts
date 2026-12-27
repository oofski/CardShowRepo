import { randomUUID } from 'node:crypto';

import { loadConfig } from '@app/config';
import type { Locator, Page } from '@playwright/test';

// With the page of a card, which opens the sheets. inApp is the app as it is built.
import { test } from '../../apps/web/test/deals-app/stand-in.ts';
import type { Routes } from '../../apps/web/src/api/schema.ts';
import {
  check,
  expect,
  type Item,
  loseAnswer,
  type People,
  type Person,
  readCode,
  refuse,
  takePicture,
  test as inApp,
  type World,
} from './person.ts';

// Between a buyer and a seller while nobody can pay online: offers, holds and messages.
test.describe.configure({ mode: 'parallel' });

/** The app looks every ten seconds, and a hall is slow. */
const SOON = { timeout: 25_000 };

const button = (page: Page | Locator, name: string | RegExp) => page.getByRole('button', { name });
const sheet = (page: Page) => page.getByRole('dialog');

async function makeOffer(buyer: Person, { id: itemId }: Item, dollars: number) {
  return buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId },
    body: { channel: 'booth', amountCents: dollars * 100 },
  });
}
const accept = (person: Person, offerId: string) =>
  person.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });

/** Everything that this phone sends for a route, such as 'POST /v1/threads'. */
function sentFrom(page: Page, route: keyof Routes): { clientId?: string }[] {
  const [method, path = ''] = route.split(' ');
  const pattern = new RegExp(`^${path.replaceAll(/\{\w+\}/g, '[^/]+')}$`);
  const bodies: { clientId?: string }[] = [];
  page.context().on('request', (request) => {
    if (request.method() !== method || !pattern.test(new URL(request.url()).pathname)) return;
    bodies.push((request.postDataJSON() ?? {}) as { clientId?: string });
  });
  return bodies;
}

async function scene(people: People) {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const card = await people.addItem(seller);
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
  return { seller, card, buyer };
}

test('an offer from both sides until it is sold', { tag: '@iphone' }, async ({ people }) => {
  const { seller, card, buyer } = await scene(people);
  await people.addPhoto(card.id);

  const page = await buyer.open(`/items/${card.id}`);
  await button(page, 'Make offer').click();
  await takePicture(page, 'offer-sheet');
  await page.getByLabel('Your offer').fill('360');
  await button(page, 'Send offer: $360').click();
  await expect(
    page.getByText(/^Offer sent: \$360\. They have until .+ Nothing is held yet\.$/),
  ).toBeVisible();
  await takePicture(page, 'offer-sent');

  const shop = await seller.open('/deals');
  await expect(shop.getByRole('heading', { name: 'Your turn' })).toBeVisible();
  await expect(shop.getByRole('link', { name: 'Pending (1)' })).toBeVisible();
  await expect(shop.getByText(/^For now this phone tells you nothing while/)).toBeVisible();
  await takePicture(shop, 'deals');
  await shop.getByRole('link', { name: card.player }).click();
  await expect(shop.getByText(/^Jordan Lee offers \$360\. You ask \$420\./)).toBeVisible();
  await takePicture(shop, 'offer-answer');
  // They have seen it, so it is no news any more.
  await expect
    .poll(async () => (await seller.ask('GET /v1/notifications/count')).unread, SOON)
    .toBe(0);
  await button(shop, 'Other price').click();
  await shop.getByLabel('You ask for').fill('380');
  await button(shop, 'Send: $380').click();
  await expect(shop.getByText(/^You asked for \$380\. Jordan Lee has until /)).toBeVisible();

  // The page of the buyer is still open, and nobody has touched it.
  await button(page, 'Accept $380').click(SOON);
  await expect(
    page.getByText(/^It is yours until .+ Pay \$380 at Table 214 and show this page\.$/),
  ).toBeVisible();
  await takePicture(page, 'hold-buyer');

  await expect(shop.getByText(/^On hold for Jordan Lee until /)).toBeVisible(SOON);
  await takePicture(shop, 'hold-seller');
  await button(shop, 'Sold for $380').click();
  await button(shop, 'Yes, sold for $380').click();
  await expect(shop.getByText('Sold to Jordan Lee for $380.')).toBeVisible(SOON);
  await expect(page.getByText('You bought it for $380.')).toBeVisible(SOON);

  const { sales } = await buyer.ask('GET /v1/sales', { query: { as: 'buyer' } });
  expect(sales).toMatchObject([{ priceCents: 38_000, channel: 'booth' }]);
});

test('a hold runs out on both phones', async ({ people, world }) => {
  const { seller, card, buyer } = await scene(people);
  const { id } = await makeOffer(buyer, card, 380);
  await accept(seller, id);
  const phones = [
    await buyer.open(`/deals/offers/${id}`),
    await seller.open(`/deals/offers/${id}`),
  ];
  const [page, shop] = phones as [Page, Page];
  await expect(page.getByText(/^It is yours until /)).toBeVisible();
  await expect(shop.getByText(/^On hold for Jordan Lee until /)).toBeVisible();
  for (const one of phones) await expect(one.getByRole('timer')).toHaveText(/^(29|30) min left$/);

  // Half an hour later. The phones only hear of it from the API.
  await world.query(
    `update app.reservations set expires_at = now() + interval '3 seconds' where offer_id = $1`,
    [id],
  );
  await expect(page.getByText('The time ran out.')).toBeVisible(SOON);
  await expect(shop.getByText('Jordan Lee did not come in time.')).toBeVisible(SOON);
  await expect(button(shop, 'Sold for $380')).toBeHidden();
  await expect(button(page, 'Let it go')).toBeHidden();
  await expect(page.getByRole('link', { name: 'Look at the card' })).toBeVisible();
});

test('each way to say no, as the other side reads it', async ({ people }) => {
  const { seller, buyer } = await scene(people);
  /** What one side taps, and what stands on both phones afterwards. */
  async function end({
    who,
    isHeld = false,
    tap,
    sure,
    buyerReads,
    sellerReads,
  }: {
    who: 'buyer' | 'seller';
    isHeld?: boolean;
    tap: string;
    sure?: string;
    buyerReads: string;
    sellerReads: string;
  }) {
    const card = await people.addItem(seller);
    const { id } = await makeOffer(buyer, card, 300);
    if (isHeld) await accept(seller, id);
    const [me, other] = who === 'buyer' ? [buyer, seller] : [seller, buyer];
    const mine = await me.open(`/deals/offers/${id}`);
    await button(mine, tap).click();
    if (sure !== undefined) {
      // The careful answer is the main one, and closing the question changes nothing.
      await expect(sheet(mine).locator('.button.main')).toHaveText('Keep it');
      await mine.keyboard.press('Escape');
      await expect(button(mine, tap)).toBeEnabled();
      await button(mine, tap).click();
      await button(sheet(mine), sure).click();
    }
    const [here, there] = who === 'buyer' ? [buyerReads, sellerReads] : [sellerReads, buyerReads];
    await expect(mine.getByText(here, { exact: true })).toBeVisible();
    const theirs = await other.open(`/deals/offers/${id}`);
    await expect(theirs.getByText(there, { exact: true })).toBeVisible();
    await Promise.all([mine.context().close(), theirs.context().close()]);
  }
  await end({
    who: 'seller',
    tap: 'No thanks',
    buyerReads: 'They said no.',
    sellerReads: 'You said no.',
  });
  await end({
    who: 'buyer',
    tap: 'Take it back',
    buyerReads: 'You took it back.',
    sellerReads: 'They took it back.',
  });
  await end({
    who: 'buyer',
    isHeld: true,
    tap: 'Let it go',
    sure: 'Let it go',
    buyerReads: 'You let it go.',
    sellerReads: 'Jordan Lee let it go.',
  });
  await end({
    who: 'seller',
    isHeld: true,
    tap: 'End the hold',
    sure: 'End the hold',
    buyerReads: 'The seller ended the hold.',
    sellerReads: 'You ended the hold.',
  });
});

test('one offer, whatever the Wi-Fi and the finger do', async ({ people }) => {
  const { seller, card, buyer } = await scene(people);
  const page = await buyer.open(`/items/${card.id}`);
  const sent = sentFrom(page, 'POST /v1/items/{itemId}/offers');
  await refuse(page, 'POST /v1/items/{itemId}/offers', { status: 503 });
  await loseAnswer(page, 'POST /v1/items/{itemId}/offers');
  await button(page, 'Make offer').click();
  await page.getByLabel('Your offer').fill('380');
  // Two taps at the same moment, and one more while it is on its way.
  await page.evaluate(() => {
    const form = document.querySelector<HTMLFormElement>('dialog form');
    form?.requestSubmit();
    form?.requestSubmit();
  });
  await button(page, 'Send offer: $380').click({ force: true });
  await expect(page).toHaveURL(/\/deals\/offers\//, SOON);
  expect(sent.length).toBeGreaterThanOrEqual(3);
  expect(new Set(sent.map(({ clientId }) => clientId)).size).toBe(1);
  const { deals } = await seller.ask('GET /v1/deals', { query: { tab: 'pending' } });
  expect(deals).toMatchObject([{ amountCents: 38_000, status: 'open' }]);
});

test('two tabs make one offer, and the second one finds it', async ({ people }) => {
  const { seller, card, buyer } = await scene(people);
  const page = await buyer.open(`/items/${card.id}`);
  const other = await page.context().newPage();
  await other.goto(`/items/${card.id}`);
  for (const [tab, amount] of [
    [page, '380'],
    [other, '350'],
  ] as const) {
    await button(tab, 'Make offer').click();
    await tab.getByLabel('Your offer').fill(amount);
  }
  await button(page, 'Send offer: $380').click();
  await expect(page).toHaveURL(/\/deals\/offers\//);
  await button(other, 'Send offer: $350').click();
  await expect(sheet(other).getByRole('alert')).toHaveText(
    'You have an open offer for this card already.',
  );
  await check(other);
  await other.getByRole('link', { name: 'Open your offer' }).click();
  await expect(other.getByText(/^Offer sent: \$380\./)).toBeVisible();
  const { deals } = await seller.ask('GET /v1/deals', { query: { tab: 'pending' } });
  expect(deals).toHaveLength(1);
});

test('says what has changed before an offer is sent', async ({ people }) => {
  const { seller, card, buyer } = await scene(people);
  const path = { itemId: card.id };
  const page = await buyer.open(`/items/${card.id}`);
  const sent = sentFrom(page, 'POST /v1/items/{itemId}/offers');
  await button(page, 'Make offer').click();
  await button(page, 'Offer the full $420').click();
  const { version } = await seller.ask('GET /v1/items/{itemId}', { path });
  await seller.ask('PATCH /v1/items/{itemId}', { path, body: { version, priceCents: 40_000 } });
  await button(page, 'Send offer: $420').click();
  await expect(
    sheet(page).getByText('The price has changed: $400 now, $420 before.'),
  ).toBeVisible();
  await expect(page.getByLabel('Your offer')).toHaveAccessibleDescription(
    'The price is $400. An offer cannot be higher.',
  );
  await expect(button(page, 'Send offer: $420')).toBeDisabled();
  expect(sent).toEqual([]);
  await check(page);
  await takePicture(page, 'price-changed');

  // Somebody else was faster.
  const { id } = await makeOffer(await people.addPerson(), card, 390);
  await accept(seller, id);
  await page.getByLabel('Your offer').fill('395');
  await expect(sheet(page).getByText(/^Somebody has this card on hold right now\./)).toBeVisible(
    SOON,
  );
  await expect(button(page, /^Send offer/)).toBeHidden();
  await expect(page.getByLabel('Your offer')).toHaveValue('395');
  expect(sent).toEqual([]);

  // And lets it go again.
  const { hold } = await seller.ask('GET /v1/offers/{offerId}', { path: { offerId: id } });
  await seller.ask('POST /v1/reservations/{reservationId}/cancel', {
    path: { reservationId: hold?.id ?? '' },
  });
  await button(page, 'Send offer: $395').click(SOON);
  await expect(page.getByText(/^Offer sent: \$395\./)).toBeVisible();
});

test('the other side ends an offer while somebody types an answer', async ({ people }) => {
  const { seller, card, buyer } = await scene(people);
  const { id } = await makeOffer(buyer, card, 300);
  const shop = await seller.open(`/deals/offers/${id}`);
  const sent = sentFrom(shop, 'POST /v1/offers/{offerId}/counter');
  await button(shop, 'Other price').click();
  await shop.getByLabel('You ask for').fill('400');
  await buyer.ask('POST /v1/offers/{offerId}/withdraw', { path: { offerId: id } });
  await expect(
    sheet(shop).getByText('This offer has changed. Close this and look at it again.'),
  ).toBeVisible(SOON);
  await expect(shop.getByLabel('You ask for')).toHaveValue('400');
  await expect(button(shop, 'Send: $400')).toBeDisabled();
  await check(shop);
  await shop.keyboard.press('Escape');
  await expect(shop.getByText('They took it back.')).toBeVisible();
  expect(sent).toEqual([]);
});

test('whoever works for two shops sells for the right one', async ({ people, world }) => {
  const [first, { seller, card, buyer }] = [await people.addSeller(), await scene(people)];
  const staff = await people.addStaff(first);
  await world.query(
    `insert into app.seller_members (id, seller_id, user_id, role, created_at)
       values (gen_random_uuid(), $1, $2, 'staff', now() + interval '1 minute')`,
    [seller.sellerId, staff.id],
  );
  const { id } = await makeOffer(buyer, card, 380);
  const shop = await staff.open(`/deals/offers/${id}`);
  await button(shop, 'Accept $380').click();
  await button(shop, 'Sold for $380').click();
  await button(shop, 'Yes, sold for $380').click();
  await expect(shop.getByText('Sold to Jordan Lee for $380.')).toBeVisible(SOON);
  const { sales } = await seller.ask('GET /v1/sales', { query: { as: 'seller' } });
  expect(sales).toMatchObject([{ priceCents: 38_000, soldBy: { displayName: 'Sam Field' } }]);
});

test('a button is only there when the API says so', async ({ people }) => {
  const { seller, card, buyer } = await scene(people);
  const { id } = await makeOffer(buyer, card, 380);
  const shop = await seller.open('/cards');
  // Nothing else is different from an offer that waits for an answer.
  await shop.route(`**/v1/offers/${id}`, async (route) => {
    const answer = await route.fetch();
    const offer = (await answer.json()) as { turns: object[] };
    const turns = offer.turns.map((turn) => ({ ...turn, isYourTurn: false }));
    await route.fulfill({ response: answer, json: { ...offer, turns } });
  });
  await shop.goto(`/deals/offers/${id}`);
  await expect(button(shop, 'Take it back')).toBeVisible();
  for (const name of [/^Accept/, 'Other price', 'No thanks'])
    await expect(button(shop, name)).toBeHidden();
  await shop.unrouteAll({ behavior: 'ignoreErrors' }); // it looks again and again
});

/** Whoever signs up in a test belongs to the sign-in server of everybody. */
async function forgetPerson(world: World, page: Page): Promise<void> {
  const { storage } = loadConfig({ APP_ENV: 'local', DATABASE_URL: 'postgres://nobody' }); // public
  const id = await page.evaluate(
    () => (JSON.parse(localStorage.getItem('session') ?? '{}') as { userId?: string }).userId,
  );
  await fetch(`${world.authUrl}/admin/users/${id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${storage.secretKey}` },
  });
}

test('a stranger types an amount, signs up, and finds it there again', async ({
  page,
  people,
  world,
  phoneNumber,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const email = `m8-deals-${randomUUID()}@example.com`;
  await page.goto(`/items/${card.id}`);
  await button(page, 'Make offer').click();
  await page.getByLabel('Your offer').fill('365');
  await button(page, 'Send offer: $365').click();
  await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent(`/items/${card.id}`)}`);
  await page.getByLabel(/^Email/).fill(email);
  await button(page, 'Send the code').click();
  await page.getByLabel('Code', { exact: true }).fill(await readCode(email));
  await button(page, 'Go on').click();
  await page.getByLabel('Short name').fill(`d_${randomUUID().slice(0, 8)}`);
  await page.getByLabel('Your name or the name of your shop').fill('Casey Moore');
  await page.getByLabel('I am 18 or older').check();
  await button(page, 'Create my account').click();

  // Nothing was sent. They tap once more, and only then the app asks for the phone number.
  await expect(page.getByLabel('Your offer')).toHaveValue('365');
  await button(page, 'Send offer: $365').click();
  const confirm = page.getByRole('dialog', { name: 'Confirm it is you' });
  await confirm.getByLabel(/phone number/i).fill(phoneNumber);
  await button(confirm, 'Send the code').click();
  await confirm.getByLabel('Code', { exact: true }).fill('123456');
  await button(confirm, 'Go on').click();
  await expect(page.getByText(/^Offer sent: \$365\./)).toBeVisible(SOON);
  const { deals } = await seller.ask('GET /v1/deals', { query: { tab: 'pending' } });
  expect(deals).toMatchObject([{ amountCents: 36_500, other: { displayName: 'Casey Moore' } }]);
  await forgetPerson(world, page);
});

/** Older messages than anybody would type in a test. The buyer has written the odd ones. */
async function addMessages(world: World, threadId: string, count: number): Promise<void> {
  await world.query(
    `insert into app.messages (id, thread_id, sender_id, number, body, created_at)
       select gen_random_uuid(), t.id,
         case when n % 2 = 1 then t.buyer_id else s.owner_user_id end,
         n, 'Message ' || n, now() - interval '1 day' + n * interval '1 minute'
       from app.threads t join app.seller_accounts s on s.id = t.seller_id,
         generate_series(1, $2::int) n
       where t.id = $1`,
    [threadId, count],
  );
  await world.query(
    'update app.threads set message_count = $2, last_message_at = now() where id = $1',
    [threadId, count],
  );
}
const write = (person: Person, threadId: string, body: string) =>
  person.ask('POST /v1/threads/{threadId}/messages', { path: { threadId }, body: { body } });

test('a message to a seller, and the answer while the next one is being typed', async ({
  people,
}) => {
  const { seller, card, buyer } = await scene(people);
  const page = await buyer.open(`/items/${card.id}`);
  const sent = sentFrom(page, 'POST /v1/threads');
  await loseAnswer(page, 'POST /v1/threads');
  await button(page, 'Message the seller').click();
  // Text of others is only ever text.
  const text = 'Is it still there?\nSee <b>my shop</b> at https://evil.example/x or +12025550143';
  await page.getByLabel('Your message').fill(text);
  await check(page);
  await button(page, 'Send').click();
  await expect(page).toHaveURL(/\/deals\/messages\//, SOON);
  expect(new Set(sent.map(({ clientId }) => clientId)).size).toBe(1);
  const bubble = page.locator('.words');
  await expect(bubble).toHaveText([text], { useInnerText: true });
  await expect(page.locator('main .messages a, main .messages b')).toHaveCount(0);

  const threadId = page.url().split('/').at(-1) ?? '';
  const field = page.getByLabel('Message to Northside Cards');
  await field.fill('I can come at');
  await write(seller, threadId, 'Yes, table 214.');
  await expect(bubble).toHaveText([text, 'Yes, table 214.'], { useInnerText: true, ...SOON });
  await expect(field).toHaveValue('I can come at');
  await expect(field).toBeFocused();
  await check(page);
  await takePicture(page, 'conversation');

  // The phone closes the app, and what was typed is still there.
  await page.goto(`/deals/messages/${threadId}`);
  await expect(field).toHaveValue('I can come at');
  await loseAnswer(page, 'POST /v1/threads/{threadId}/messages');
  await field.fill('I can come at 2.');
  await button(page, 'Send').click();
  await expect(field).toHaveValue('', SOON);
  await expect(bubble).toHaveCount(3);
  const { messages } = await seller.ask('GET /v1/threads/{threadId}/messages', {
    path: { threadId },
  });
  expect(messages.map(({ body }) => body)).toEqual([text, 'Yes, table 214.', 'I can come at 2.']);

  // A second message from the page of the card goes into the same conversation.
  await page.goto(`/items/${card.id}`);
  await button(page, 'Message the seller').click();
  await expect(page).toHaveURL(`/deals/messages/${threadId}`);

  const shop = await seller.open('/deals?tab=messages');
  await expect(shop.getByRole('link', { name: 'Messages (1)' })).toBeVisible();
  await check(shop);
  await takePicture(shop, 'messages');
  await shop.getByRole('link', { name: /Not answered: Jordan Lee/ }).click();
  await expect(shop.locator('.words')).toHaveCount(3);
});

test('what somebody goes on typing while a message is on its way is not lost', async ({
  people,
}) => {
  const { seller, card, buyer } = await scene(people);
  const { thread } = await buyer.ask('POST /v1/threads', { body: { itemId: card.id, body: 'Hi' } });
  const page = await seller.open(`/deals/messages/${thread.id}`);
  let arrive = () => {};
  const onItsWay = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route('**/messages', async (route) => {
    if (route.request().method() === 'POST') await onItsWay;
    await route.continue();
  });
  const field = page.getByLabel('Message to Jordan Lee');
  await field.fill('Yes.');
  await button(page, 'Send').click();
  await expect(button(page, 'Send')).toHaveAttribute('aria-busy', 'true');
  await field.press('End');
  await field.pressSequentially(' Come by');
  arrive();
  await expect(page.locator('.words')).toHaveText(['Hi', 'Yes.']);
  await expect(field).toHaveValue('Come by');
});

test('a long conversation loads what is older without a jump', async ({ people, world }) => {
  const { seller, card, buyer } = await scene(people);
  const { thread } = await buyer.ask('POST /v1/threads', { body: { itemId: card.id, body: '1' } });
  await world.query('delete from app.messages where thread_id = $1', [thread.id]);
  await addMessages(world, thread.id, 100);
  const page = await buyer.open('/deals?tab=messages');
  let arrive = () => {};
  const isTime = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route(/before=\d/, async (route) => {
    await isTime;
    await route.continue();
  });
  await page.getByRole('link', { name: /Northside Cards/ }).click();
  const all = page.locator('.message');
  await expect(all).toHaveCount(30);
  await expect(page.getByText('Message 100', { exact: true })).toBeInViewport();

  // Somebody reads further up while the older ones are on their way.
  await page.getByText('Message 75', { exact: true }).evaluate((one) => one.scrollIntoView());
  const place = async () =>
    (await page.getByText('Message 75', { exact: true }).boundingBox())?.y ?? NaN;
  const before = await place();
  arrive();
  await expect(all).toHaveCount(60);
  expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);

  // Something new does not pull them down. It says so, and a tap leads there.
  await page.unroute(/before=\d/);
  await write(seller, thread.id, 'One more');
  await expect(button(page, 'New message')).toBeVisible(SOON);
  await check(page);
  await button(page, 'New message').click();
  await expect(page.getByText('One more', { exact: true })).toBeInViewport();
  await expect(button(page, 'New message')).toBeHidden();

  // Up to the very first one, and each of them once.
  await expect(async () => {
    await page.evaluate(() => scrollTo(0, 0));
    await expect(all).toHaveCount(101, { timeout: 500 });
  }).toPass();
  const texts = await page.locator('.words').allTextContents();
  expect(texts).toEqual([...Array.from({ length: 100 }, (_, n) => `Message ${n + 1}`), 'One more']);
});

test('the field for a message stays above the keyboard', async ({ people, world }) => {
  const { card, buyer } = await scene(people);
  const { thread } = await buyer.ask('POST /v1/threads', { body: { itemId: card.id, body: '1' } });
  await world.query('delete from app.messages where thread_id = $1', [thread.id]);
  await addMessages(world, thread.id, 25);
  const page = await buyer.open(`/deals/messages/${thread.id}`);
  const field = page.getByLabel('Message to Northside Cards');
  await field.fill('One\ntwo\nthree\nfour');
  // As on an iPhone: the page is as high as before, and only this object says that less of it can be seen.
  await page.evaluate(() => {
    const view = globalThis.visualViewport;
    if (view === null) throw new Error('This browser has none');
    Object.defineProperty(view, 'height', { value: innerHeight - 336, configurable: true });
    view.dispatchEvent(new Event('resize'));
  });
  const visible = 844 - 336;
  const lowerEnd = async (one: Locator) => {
    const box = await one.boundingBox();
    return box ? box.y + box.height : NaN;
  };
  await expect.poll(() => lowerEnd(field)).toBeLessThanOrEqual(visible);
  await expect.poll(() => lowerEnd(button(page, 'Send'))).toBeLessThanOrEqual(visible);
  // The last message stands above it, and not under it.
  const last = page.getByText('Message 25', { exact: true });
  const top = (await field.boundingBox())?.y ?? NaN;
  expect(await lowerEnd(last)).toBeLessThanOrEqual(top);
});

test('the 21st new conversation shows when it goes on', async ({ people }) => {
  const { seller, card, buyer } = await scene(people);
  for (let count = 0; count < 20; count += 1) {
    // Each call counts, also about the same card.
    await buyer.ask('POST /v1/threads', { body: { itemId: card.id, body: `Hi ${count}` } });
  }
  const next = await people.addItem(seller);
  const page = await buyer.open(`/items/${next.id}`);
  await button(page, 'Message the seller').click();
  await page.getByLabel('Your message').fill('Is this one still there?');
  await button(page, 'Send').click();
  await expect(sheet(page).getByRole('alert')).toContainText(
    /^That was a lot in a short time\. You can go on at \d{1,2}:\d\d [AP]M\./,
  );
  await expect(page.getByLabel('Your message')).toHaveValue('Is this one still there?');
  await check(page);
});

test('blocks somebody, and nobody is told why', async ({ people }) => {
  const { seller, card, buyer } = await scene(people);
  const { thread } = await buyer.ask('POST /v1/threads', {
    body: { itemId: card.id, body: 'x'.repeat(2_000) }, // one word that does not end
  });
  await makeOffer(buyer, card, 300);
  const shop = await seller.open(`/deals/messages/${thread.id}`);
  await expect(shop.locator('.words')).toHaveCount(1);
  await check(shop);
  await button(shop, 'More').click();
  await check(shop);
  await button(shop, 'Report a message').click();
  await button(shop, 'Report this one').click();
  await expect(shop.getByRole('dialog', { name: 'Report' })).toBeVisible();
  await shop.keyboard.press('Escape');
  await button(shop, 'More').click();
  await button(shop, 'Block Jordan Lee').click();
  const question = shop.getByRole('dialog', { name: 'Block Jordan Lee?' });
  await expect(question).toContainText('Open offers between you end. A hold stays.');
  await button(question, 'Block').click();
  await expect(shop.getByText('You have blocked Jordan Lee.')).toBeVisible();
  await expect(shop.getByLabel('Message to Jordan Lee')).toBeHidden();
  const { deals } = await buyer.ask('GET /v1/deals', { query: { tab: 'pending' } });
  expect(deals).toEqual([]);

  const page = await buyer.open(`/deals/messages/${thread.id}`);
  await expect(page.getByText('You cannot write to each other any more.')).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/block/i);
});

/** A deal of each kind between the two, and the pages that show them. */
async function addDeals(people: People) {
  const { seller, card, buyer } = await scene(people);
  await people.addPhoto(card.id);
  const [held, sold, asked] = [
    await people.addItem(seller),
    await people.addItem(seller),
    await people.addItem(seller, { player: `Maximiliano ${'Featherstonehaugh'.repeat(2)}` }),
  ];
  const open = await makeOffer(buyer, card, 380);
  const hold = await makeOffer(buyer, held, 390);
  await accept(seller, hold.id);
  const gone = await makeOffer(buyer, sold, 400);
  await accept(seller, gone.id);
  const sale = await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId: sold.id },
    body: {
      clientId: randomUUID(),
      priceCents: 39_500,
      showId: seller.showId,
      offerId: gone.id,
    },
  });
  const over = await makeOffer(buyer, asked, 100);
  await seller.ask('POST /v1/offers/{offerId}/decline', { path: { offerId: over.id } });
  const { thread } = await buyer.ask('POST /v1/threads', {
    body: { itemId: card.id, body: 'Is it still there?' },
  });
  await write(seller, thread.id, 'Yes, come by.');
  const pages = [
    '/deals',
    '/deals?tab=closed',
    '/deals?tab=purchases',
    '/deals?tab=sales',
    '/deals?tab=messages',
    '/deals?tab=messages&side=buying',
    `/deals/offers/${open.id}`,
    `/deals/offers/${hold.id}`,
    `/deals/offers/${gone.id}`,
    `/deals/offers/${over.id}`,
    `/deals/sales/${sale.id}`,
    `/deals/messages/${thread.id}`,
    '/account/address',
    '/account/cards',
  ];
  return { seller, buyer, pages };
}
/** Until the page has its answers, whatever they are. */
const settled = async (page: Page) => {
  await expect(page.locator('main')).not.toBeEmpty();
  await expect(page.locator('.shapes')).toHaveCount(0);
};

for (const { width, text, first } of [
  { width: 390, text: 100, first: 'buyer' },
  { width: 320, text: 100, first: 'seller' },
  { width: 1200, text: 100, first: 'seller' },
  { width: 390, text: 200, first: 'buyer' },
]) {
  inApp(`every page of a deal fits on ${width} px with ${text}% text`, async ({ people }) => {
    const { seller, buyer, pages } = await addDeals(people);
    const phones = [];
    for (const person of first === 'buyer' ? [buyer, seller] : [seller, buyer]) {
      const page = await person.open('/deals');
      await page.setViewportSize({ width, height: 844 });
      phones.push(page);
    }
    // In turns, so that over all sizes each side has seen each page.
    for (const [index, address] of pages.entries()) {
      const page = phones[index % 2] as Page; // there are two
      await page.goto(address);
      await settled(page);
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, `${text}%`);
      await check(page);
    }
  });
}

/** Nobody can use any of it while payments are off. */
const ONLINE = /\b(ship|bid|parcel|deliver|postage|address|tracking|payment card|your card)/i;
/** What stands on a page, for eyes, for ears and in the list of open windows. */
const wordsOf = (page: Page) =>
  page.evaluate(() =>
    [
      document.title,
      document.body.innerText,
      ...[...document.querySelectorAll('[aria-label], [placeholder]')].map(
        (one) => `${one.getAttribute('aria-label')} ${one.getAttribute('placeholder')}`,
      ),
    ].join('\n'),
  );

inApp('without payments no page has a word about them', async ({ people }) => {
  const { seller, buyer, pages } = await addDeals(people);
  for (const [person, addresses] of [
    [buyer, pages],
    [seller, [...pages, '/inventory/bids']],
  ] as const) {
    const page = await person.open('/deals');
    for (const address of addresses) {
      await page.goto(address);
      await settled(page);
      expect(await wordsOf(page), address).not.toMatch(ONLINE);
    }
  }
});
