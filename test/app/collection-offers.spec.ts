import { randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import {
  check,
  expect as hasty,
  type People,
  type Person,
  readCode,
  takePicture,
  test,
  type World,
} from './person.ts';

// Offers for a card that its owner only shows in their collection: no shop, no price, no table, and no money of ours.
test.describe.configure({ mode: 'parallel', timeout: 150_000 });

const expect = hasty.configure({ timeout: 15_000 });
/** The app looks every ten seconds. */
const SOON = { timeout: 25_000 };

const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const sheet = (page: Page) => page.getByRole('dialog');
const NO_MONEY = 'the money does not go through the app, and we do not hold it for you.';

/** On a small phone, on a computer and with large letters. */
async function checkSizes(page: Page, name: string): Promise<void> {
  for (const { width, text } of [
    { width: 390, text: 100 },
    { width: 320, text: 100 },
    { width: 1_440, text: 100 },
    { width: 390, text: 200 },
  ]) {
    await page.setViewportSize({ width, height: width > 1_000 ? 900 : 844 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
    await takePicture(page, `${name}${text === 100 ? '' : `-${text}`}`);
  }
  await page.evaluate(() => document.documentElement.removeAttribute('style'));
  await page.setViewportSize({ width: 390, height: 844 });
}

const cardOf = (player: string) => ({
  body: {
    card: {
      sport: 'basketball' as const,
      brand: 'Panini',
      year: '2023-24',
      setName: 'Prizm',
      player,
    },
    slab: { grader: 'PSA' as const, grade: '9' },
  },
});
/** Somebody without a shop, with these cards, and somebody who likes one of them. */
async function scene(people: People, ...players: string[]) {
  const casey = await people.addPerson({ displayName: 'Casey Fox' });
  const robin = await people.addPerson({ displayName: 'Robin Vale' });
  const cards: { id: string; player: string }[] = [];
  for (const player of players) {
    const { id } = await casey.ask('POST /v1/me/collection', cardOf(player));
    for (const side of ['front', 'back'] as const) await people.addPhoto(id, side);
    cards.push({ id, player });
  }
  return { casey, robin, cards };
}
const hrefOf = ({ handle }: Person, cardId?: string) =>
  `/collections/${handle}${cardId === undefined ? '' : `?card=${cardId}`}`;
const offer = (who: Person, itemId: string, dollars: number) =>
  who.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId },
    body: { channel: 'booth', inCollection: true, amountCents: dollars * 100 },
  });
/** The owner says yes at once. */
async function held(owner: Person, buyer: Person, itemId: string, dollars: number) {
  const { id } = await offer(buyer, itemId, dollars);
  await owner.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: id } });
  return `/deals/offers/${id}`;
}
/** The seven days are over. */
const runOut = (world: World, itemId: string) =>
  world.query(
    `update app.reservations set expires_at = now() - interval '1 minute' where item_id = $1`,
    [itemId],
  );
/** A shop with somebody who works there, and cards that it only shows. */
async function shopScene(people: People, count = 1) {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const staff = await people.addStaff(seller);
  const robin = await people.addPerson({ displayName: 'Robin Vale' });
  const cards: { id: string; player: string }[] = [];
  for (let index = 0; index < count; index += 1) {
    const card = await people.addItem(seller, { visibility: 'private', hasPhoto: true });
    const path = { itemId: card.id };
    const { version } = await seller.ask('GET /v1/items/{itemId}', { path });
    await seller.ask('PATCH /v1/items/{itemId}', { path, body: { version, inCollection: true } });
    cards.push(card);
  }
  await seller.ask('POST /v1/me/collection/show');
  return { seller, staff, robin, cards };
}
/** The web server keeps a page for five seconds. */
const reloadUntil = (page: Page, look: () => Promise<void>) =>
  expect(async () => {
    await page.reload();
    await look();
  }).toPass({ timeout: 40_000 });

test('two people agree on a card that is only shown, write to each other, and it is done @iphone', async ({
  people,
  page: stranger,
}) => {
  const { casey, robin, cards } = await scene(people, 'Theo Marsh', 'Marcus Vale');
  const [card] = cards;

  // Before it becomes public, the sheet says that people can make offers and that no money goes through us.
  const page = await casey.open('/collection');
  await expect(page.getByRole('switch', { name: /^Take offers/ })).toBeChecked();
  await checkSizes(page, 'offers-own-private');
  await button(page, 'Show it to everyone').click();
  await expect(sheet(page).getByRole('heading', { name: 'Offers' })).toBeVisible();
  await expect(sheet(page)).toContainText('People can make you an offer for a card.');
  await expect(sheet(page)).toContainText(NO_MONEY);
  await checkSizes(page, 'offers-ask');
  await button(sheet(page), 'Show it to everyone').click();
  await expect(page.getByRole('heading', { name: 'Everyone can see it' })).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByText('Everyone can see your collection now.')).toBeHidden(SOON);
  await checkSizes(page, 'offers-own-shown');

  // Somebody else opens the card. There is no price anywhere.
  const phone = await robin.open(hrefOf(casey));
  await phone.getByRole('link', { name: /Theo Marsh/ }).click();
  const large = phone.getByRole('dialog', { name: 'Theo Marsh' });
  await expect(large.getByText('It has no price. You can make an offer.')).toBeVisible();
  await expect(phone.locator('body')).not.toContainText('$');
  await checkSizes(phone, 'offers-card');
  await button(large, 'Make offer').click();
  const form = phone.getByRole('dialog', { name: 'Send a private offer' });
  await expect(form).toContainText('They have 48 hours to answer');
  await expect(form).toContainText('the card is held for you for 7 days');
  await expect(form).toContainText(NO_MONEY);
  await phone.getByLabel('Your offer').fill('120');
  await checkSizes(phone, 'offers-form');
  await button(form, 'Send offer: $120').click();
  await expect(phone).toHaveURL(/\/deals\/offers\//);
  await expect(
    phone.getByText(/^Offer sent: \$120\. They have until .+ Nothing is held yet\.$/),
  ).toBeVisible();
  await expect(phone.getByText('Offer sent.', { exact: true })).toBeHidden(SOON);
  await checkSizes(phone, 'offers-sent');

  // The owner hears of it, although they have no shop, and names another price.
  await page.goto('/deals');
  await expect(page.getByRole('heading', { name: 'Your turn' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Pending (1)' })).toBeVisible();
  await page.goto('/news');
  await page.getByText('You have a new offer').click();
  await expect(page).toHaveURL(/\/deals\/offers\//);
  await expect(page.getByText(/^Robin Vale offers \$120\. You have until /)).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(/table|booth|seller/i);
  await checkSizes(page, 'offers-answer');
  await button(page, 'Other price').click();
  await expect(sheet(page)).toContainText('Robin Vale then has 48 hours to answer.');
  await page.getByLabel('You ask for').fill('150');
  await button(page, 'Send: $150').click();
  await expect(page.getByText(/^You asked for \$150\. Robin Vale has until /)).toBeVisible();

  await expect(phone.getByText(/^Casey Fox asks \$150\./)).toBeVisible(SOON);
  await button(phone, 'Accept $150').click();
  await expect(
    phone.getByText(/^It is held for you until .+ You agreed on \$150\. /),
  ).toBeVisible();
  await expect(phone.getByText(NO_MONEY)).toBeVisible();
  await expect(phone.getByRole('main')).not.toContainText(/table|booth|sold|buy/i);
  await checkSizes(phone, 'offers-held-buyer');

  // Nobody else can make an offer now, and nobody reads why.
  await stranger.goto(hrefOf(casey, card?.id));
  await reloadUntil(stranger, async () => {
    await expect(stranger.getByText('It is only shown here, and not for sale.')).toBeVisible({
      timeout: 3_000,
    });
  });
  await expect(button(stranger, 'Make offer')).toHaveCount(0);
  await expect(stranger.locator('body')).not.toContainText(/\$|hold|offer|Robin/);

  // They write to each other.
  await phone.getByRole('link', { name: 'Write to Casey Fox' }).last().click();
  await phone.getByLabel('Message to Casey Fox').fill('Can we meet on Saturday?');
  await button(phone, 'Send').click();
  await expect(phone.getByText('Can we meet on Saturday?')).toBeVisible();
  await expect(page.getByText(/^On hold for Robin Vale until /)).toBeVisible(SOON);
  await checkSizes(page, 'offers-held-owner');
  await page.goto('/deals?tab=messages');
  await expect(page.getByRole('link', { name: 'Messages (1)' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'About my cards (1)' })).toBeVisible();
  await checkSizes(page, 'offers-messages');
  await page.getByRole('link', { name: 'To sellers' }).click();
  await expect(page.getByText('No messages yet.')).toBeVisible();
  await page.getByRole('link', { name: 'About my cards (1)' }).click();
  await page.getByRole('link', { name: /Can we meet on Saturday\?/ }).click();
  await page.getByLabel('Message to Robin Vale').fill('Yes, at noon');
  await button(page, 'Send').click();
  await expect(phone.getByText('Yes, at noon')).toBeVisible(SOON);
  // The card leads to its own page, where it cannot be changed now.
  await page
    .getByRole('main')
    .getByRole('link', { name: /Theo Marsh/ })
    .click();
  await expect(page).toHaveURL(`/collection/${card?.id}`);
  await expect(page.getByText(/^Somebody has it on hold\./)).toBeVisible();
  await expect(page.getByRole('switch', { name: /offers/ })).toHaveCount(0);
  // It has no price, and with a shop they could not give it one now.
  await expect(page.getByRole('main')).not.toContainText(/Your price|Ask me/);
  await expect(button(page, 'Sell this card')).toHaveCount(0);
  await check(page);

  await page.goto('/deals');
  await page.getByRole('link', { name: /Theo Marsh/ }).click();
  await button(page, 'It is done').click();
  const question = page.getByRole('dialog', { name: 'Does Robin Vale have the card?' });
  await expect(question).toContainText('It then leaves your collection for good.');
  await expect(question).toContainText('You cannot take this back.');
  await expect(question).not.toContainText(/shop|sales|Sold/); // they have none
  await check(page);
  await takePicture(page, 'offers-done-ask');
  await button(question, 'It is done').click();
  await expect(page.getByText('Done. Robin Vale has the card.')).toBeVisible();
  await checkSizes(page, 'offers-done-owner');
  await phone.goto('/deals?tab=closed');
  await phone.getByRole('link', { name: /Theo Marsh/ }).click();
  await expect(phone.getByText('Done. Casey Fox says that you have the card.')).toBeVisible();
  await check(phone);
  await takePicture(phone, 'offers-done-buyer');

  // It has left the collection, for its owner and for everybody.
  await page.goto('/collection');
  await expect(page.getByText('1 card', { exact: true })).toBeVisible();
  await expect(page.getByText('Theo Marsh')).toHaveCount(0);
  await stranger.goto(hrefOf(casey));
  await reloadUntil(stranger, async () => {
    await expect(stranger.getByText('Marcus Vale')).toBeVisible({ timeout: 3_000 });
    await expect(stranger.getByText('Theo Marsh')).toHaveCount(0, { timeout: 1_000 });
  });
  // No sale, so no price that anybody could read, and no number.
  for (const who of [casey, robin]) {
    const { sales } = await who.ask('GET /v1/sales', { query: { as: 'buyer' } });
    expect(sales).toEqual([]);
  }
});

test('offers are switched off for one card and for all of them, and open ones end', async ({
  people,
}) => {
  const { casey, robin, cards } = await scene(people, 'Theo Marsh', 'Marcus Vale');
  const [first = { id: '' }, second = { id: '' }] = cards;
  await casey.ask('POST /v1/me/collection/show');
  const made = [await offer(robin, first.id, 40), await offer(robin, second.id, 50)];
  const statusOf = async (index: number) =>
    (await robin.ask('GET /v1/offers/{offerId}', { path: { offerId: made[index]?.id ?? '' } }))
      .status;

  const page = await casey.open(`/collection/${first.id}`);
  const forCard = page.getByRole('switch', { name: /^Take offers for this card/ });
  await expect(forCard).toBeChecked();
  await expect(
    page.getByText(/^Everyone sees this card in your collection\. It is not/),
  ).toBeVisible();
  await forCard.scrollIntoViewIfNeeded();
  await checkSizes(page, 'offers-own-card');
  await forCard.uncheck();
  await expect(forCard).not.toBeChecked();
  await expect.poll(() => statusOf(0)).toBe('expired');
  expect(await statusOf(1)).toBe('open');

  await page.goto('/collection');
  const forAll = page.getByRole('switch', { name: /^Take offers/ });
  await forAll.uncheck();
  await expect(
    page.getByText('Your collection takes no offers now. Open ones have ended.'),
  ).toBeVisible();
  await expect(forAll).not.toBeChecked();
  expect(await statusOf(1)).toBe('expired');
  await page.goto(`/collection/${second.id}`);
  await expect(
    page.getByText('You take no offers for your whole collection at the moment.'),
  ).toBeVisible();

  // The other side reads that it is over, and finds no button any more.
  const phone = await robin.open(`/deals/offers/${made[1]?.id}`);
  await expect(
    phone.getByText('This card takes no offers in the collection any more.'),
  ).toBeVisible();
  await check(phone);
  await phone.goto(hrefOf(casey, second.id));
  await reloadUntil(phone, async () => {
    await expect(phone.getByText('It is only shown here, and not for sale.')).toBeVisible({
      timeout: 3_000,
    });
  });
  await expect(button(phone, 'Make offer')).toHaveCount(0);
});

test('either of the two can end it, and a card with an offer can be taken out', async ({
  people,
}) => {
  const { casey, robin, cards } = await scene(people, 'Theo Marsh');
  const [card = { id: '' }] = cards;
  await casey.ask('POST /v1/me/collection/show');
  const { id: offerId } = await offer(robin, card.id, 40);
  const page = await casey.open(`/deals/offers/${offerId}`);
  await button(page, 'Accept $40').click();
  const phone = await robin.open(`/deals/offers/${offerId}`);
  await button(phone, 'Let it go').click();
  await expect(sheet(phone)).toContainText('An offer that is over does not come back.');
  await expect(sheet(phone)).not.toContainText('others can'); // its owner can have switched that off
  await button(sheet(phone), 'Let it go').click();
  await expect(phone.getByText('You let it go.')).toBeVisible();
  await expect(page.getByText('Robin Vale let it go.')).toBeVisible(SOON);
  // Only a new offer holds it again, so there is a way to the card.
  await phone.getByRole('link', { name: 'See the collection' }).click();
  await expect(phone).toHaveURL(hrefOf(casey));

  // It cannot be deleted any more, because both have to find what was offered.
  const again = await offer(robin, card.id, 45);
  await page.goto(`/collection/${card.id}`);
  await button(page, 'More').click();
  await button(sheet(page), 'Delete').click();
  await button(sheet(page), 'Delete it').click();
  const question = page.getByRole('dialog', { name: 'Take it out of your collection?' });
  await expect(question).toContainText('Somebody has made an offer for it');
  await check(page);
  await takePicture(page, 'offers-take-out');
  await button(question, 'Take it out').click();
  await expect(page).toHaveURL('/collection');
  await expect(page.getByText('Theo Marsh is not in your collection any more.')).toBeVisible();
  await phone.goto(`/deals/offers/${again.id}`);
  await expect(
    phone.getByText('This card takes no offers in the collection any more.'),
  ).toBeVisible();
});

test('when the seven days are over, the owner can still say that it is done', async ({
  people,
  world,
}) => {
  const { casey, robin, cards } = await scene(people, 'Theo Marsh');
  const [card = { id: '' }] = cards;
  await casey.ask('POST /v1/me/collection/show');
  const address = await held(casey, robin, card.id, 40);
  const [page, phone] = [await casey.open(address), await robin.open(address)];
  await expect(button(page, 'End the hold')).toBeVisible();
  await expect(button(phone, 'Let it go')).toBeVisible();
  await runOut(world, card.id);
  await expect(
    page.getByText(
      'The time ran out, and it is not held any more. If Robin Vale has the card, say here that it is done.',
    ),
  ).toBeVisible(SOON);
  await expect(button(page, 'End the hold')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Write to Robin Vale' }).last()).toBeVisible();
  await checkSizes(page, 'offers-late-owner');
  await expect(
    phone.getByText(
      'The time ran out, and it is not held any more. If you have paid for it already, write to Casey Fox.',
    ),
  ).toBeVisible(SOON);
  await expect(button(phone, 'It is done')).toHaveCount(0);
  await checkSizes(phone, 'offers-late-buyer');
  await phone.getByRole('link', { name: 'See the collection' }).click();
  await expect(phone).toHaveURL(hrefOf(casey));

  await button(page, 'It is done').click();
  await button(sheet(page), 'It is done').click();
  await expect(page.getByText('Done. Robin Vale has the card.')).toBeVisible();
  await expect(button(page, 'It is done')).toHaveCount(0);
  await phone.goto(address);
  await expect(phone.getByText('Done. Casey Fox says that you have the card.')).toBeVisible();
  await expect(phone.getByRole('link', { name: 'See the collection' })).toHaveCount(0);
});

test('two who cannot write to each other any more are not sent to their messages', async ({
  people,
}) => {
  const { casey, robin, cards } = await scene(people, 'Theo Marsh');
  const [card = { id: '' }] = cards;
  await casey.ask('POST /v1/me/collection/show');
  const address = await held(casey, robin, card.id, 40);
  const page = await casey.open(address);
  await expect(page.getByRole('link', { name: 'Write to Robin Vale' })).toHaveCount(2);
  const offerId = address.split('/').at(-1) ?? '';
  const { threadId } = await robin.ask('GET /v1/offers/{offerId}', { path: { offerId } });
  await robin.ask('POST /v1/blocks', { body: { threadId: threadId ?? '' } });
  await expect(
    page.getByText(/You cannot write to each other any more\. You can end the hold\./),
  ).toBeVisible(SOON);
  await expect(page.getByText(/in your messages/)).toHaveCount(0);
  // Only the small one at the top stays: they can still read what was written.
  await expect(page.getByRole('link', { name: 'Write to Robin Vale' })).toHaveCount(1);
  await check(page);
  await takePicture(page, 'offers-held-blocked');
  await button(page, 'End the hold').click();
  await button(sheet(page), 'End the hold').click();
  await expect(page.getByText('You ended the hold.')).toBeVisible();
});

test('the page of the collection knows it when a card takes no offers any more', async ({
  people,
}) => {
  const { seller, robin, cards } = await shopScene(people, 3);
  const [first = { id: '' }, second = { id: '' }, third = { id: '' }] = cards;
  const phone = await robin.open(hrefOf(seller));
  const form = phone.getByRole('dialog', { name: 'Send a private offer' });
  /** Somebody is typing, and only then the owner changes something. */
  async function tryOffer(card: { id: string; player?: string }, change: () => Promise<unknown>) {
    await phone.getByRole('link', { name: new RegExp(card.player ?? '') }).click();
    await button(sheet(phone), 'Make offer').click();
    await phone.getByLabel('Your offer').fill('10');
    await change();
    await button(form, 'Send offer: $10').click();
  }
  const path = { itemId: first.id };
  const { version } = await seller.ask('GET /v1/items/{itemId}', { path });

  await tryOffer(first, () =>
    seller.ask('PATCH /v1/items/{itemId}', { path, body: { version, visibility: 'live' } }),
  );
  await expect(form).toContainText('This card is for sale now. Close this and look at its price.');
  await button(form, 'Close').click();
  await expect(phone.getByRole('link', { name: 'For sale: see the price' })).toBeVisible();
  await expect(button(phone, 'Make offer')).toHaveCount(0);
  await check(phone);
  await button(sheet(phone), 'Close').click();

  await tryOffer(second, () =>
    seller.ask('PATCH /v1/me/collection/cards/{itemId}', {
      path: { itemId: second.id },
      body: { takesOffers: false },
    }),
  );
  await expect(form).toContainText('The owner takes no offers for this card at the moment.');
  await button(form, 'Close').click();
  await expect(phone.getByText('It is only shown here, and not for sale.')).toBeVisible();
  await expect(button(phone, 'Make offer')).toHaveCount(0);
  await button(sheet(phone), 'Close').click();

  // One that is not there any more. They read that before it goes.
  await tryOffer(third, async () => {
    const one = { itemId: third.id };
    const now = await seller.ask('GET /v1/items/{itemId}', { path: one });
    await seller.ask('PATCH /v1/items/{itemId}', {
      path: one,
      body: { version: now.version, inCollection: false },
    });
  });
  await expect(phone.getByText('2 cards')).toBeVisible();
  await expect(form).toContainText('This is not here any more.');
  await button(form, 'Close').click();
  await expect(sheet(phone)).toHaveCount(0);
});

test('a shop reads that "It is done" is not in its books, and finds the offer afterwards', async ({
  people,
}) => {
  const { seller, staff, robin, cards } = await shopScene(people, 2);
  const [card = { id: '' }, other = { id: '' }] = cards;
  const page = await seller.open(await held(seller, robin, card.id, 500));
  await button(page, 'It is done').click();
  const question = page.getByRole('dialog', { name: 'Does Robin Vale have the card?' });
  await expect(question).toContainText(
    'It then leaves your collection for good. You cannot take this back. It does not count in the sales of your shop or under “Money”. If you want it there, tap “Sold” on the card instead.',
  );
  await checkSizes(page, 'offers-done-shop');
  await button(question, 'Open the card').click();
  await expect(page).toHaveURL(`/inventory/${card.id}`);
  await button(page, 'Sold').click();
  await expect(sheet(page).getByRole('radio', { name: /^Robin Vale/ })).toBeChecked();
  await button(sheet(page), 'Close').click();
  await page.goBack();
  await button(page, 'It is done').click();
  await button(question, 'It is done').click();
  await expect(page.getByText('Done. Robin Vale has the card.')).toBeVisible();

  // The card has no sale, so nobody is sent to the sales.
  await page.goto(`/inventory/${card.id}`);
  await expect(
    page.getByText('This card was handed over after an offer. Only your cost can be changed now.'),
  ).toBeVisible();
  await expect(page.getByText('This card is sold')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'My sales' })).toHaveCount(0);
  await check(page);
  await takePicture(page, 'offers-handed-over');
  await page.getByRole('link', { name: 'See the offer' }).click();
  await expect(page.getByText('Done. Robin Vale has the card.')).toBeVisible();

  // Whoever works there reads whose collection it is.
  const second = await staff.open('/deals');
  const { promise, resolve } = Promise.withResolvers<void>();
  await second.route(`**/v1/items/${other.id}`, async (route) => {
    await promise;
    await route.continue();
  });
  const answer = second.waitForResponse(`**/v1/items/${other.id}`);
  await second.goto(await held(seller, robin, other.id, 300));
  // The card says whose it is. Whoever is faster than that reads nothing wrong.
  await button(second, 'It is done').click();
  await expect(sheet(second)).toContainText('It then leaves the collection for good.');
  await button(sheet(second), 'Not yet').click();
  resolve();
  await answer;
  await expect(async () => {
    await button(second, 'It is done').click();
    const words = sheet(second).getByText('It then leaves the collection of the owner for good.');
    await expect(words).toBeVisible({ timeout: 500 });
  }).toPass();
});

test('whoever works in a shop makes no offers there, and cannot take a card out', async ({
  people,
}) => {
  const { seller, staff, robin, cards } = await shopScene(people);
  const [card = { id: '' }] = cards;
  const page = await staff.open(hrefOf(seller, card.id));
  await expect(page.getByText('It has no price. Others can make you an offer here.')).toBeVisible();
  await expect(button(page, 'Make offer')).toHaveCount(0);
  await expect(button(page, 'Report this card')).toHaveCount(0);

  const { id: offerId } = await offer(robin, card.id, 40);
  await page.goto(`/inventory/${card.id}`);
  await button(page, 'More').click();
  await button(sheet(page), 'Delete').click();
  await button(sheet(page), 'Delete it').click();
  const refusal = page.getByRole('dialog', { name: 'It was not deleted' });
  await expect(refusal).toContainText(
    'Somebody has made an offer for it. Only the owner can take it out of the collection.',
  );
  await check(page);
  await takePicture(page, 'offers-staff-delete');
  await button(refusal, 'All right').click();
  await expect(sheet(page)).toHaveCount(0);
  const { status } = await robin.ask('GET /v1/offers/{offerId}', { path: { offerId } });
  expect(status).toBe('open');
});

test('a shop is asked before a card with an open offer is put up for sale', async ({ people }) => {
  const { seller, robin, cards } = await shopScene(people);
  const [card = { id: '' }] = cards;
  await offer(robin, card.id, 500); // more than the price of the shop, which nobody sees
  const page = await seller.open(`/inventory/${card.id}`);
  await expect(page.getByRole('switch', { name: /^Take offers for this card/ })).toBeChecked();
  await page.getByRole('radio', { name: /^Everyone, for sale now/ }).check();
  await button(page, 'Save').click();
  await expect(sheet(page)).toContainText('1 person has an open offer. It ends for them.');
  await button(sheet(page), 'Save it').click();
  await expect(page.getByText('Saved. Everyone sees it now.')).toBeVisible();
  // From now on the way is that of a card for sale.
  const phone = await robin.open(hrefOf(seller, card.id));
  await reloadUntil(phone, async () => {
    await expect(phone.getByRole('link', { name: 'For sale: see the price' })).toBeVisible({
      timeout: 3_000,
    });
  });
  await expect(button(phone, 'Make offer')).toHaveCount(0);
});

test('a stranger types an amount, signs up, and finds it there again', async ({ page, people }) => {
  const { casey, cards } = await scene(people, 'Theo Marsh');
  const [card = { id: '' }] = cards;
  await casey.ask('POST /v1/me/collection/show');
  const address = hrefOf(casey, card.id);
  await page.goto(address);
  await button(page, 'Make offer').click();
  await page.getByLabel('Your offer').fill('95');
  await button(page, 'Send offer: $95').click();
  await expect(page).toHaveURL(`/sign-in?next=${encodeURIComponent(address)}`);
  const email = `offers-${randomUUID()}@example.com`;
  await page.getByLabel(/^Email/).fill(email);
  await button(page, 'Send the code').click();
  await page.getByLabel('Code', { exact: true }).fill(await readCode(email));
  await button(page, 'Go on').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Choose your name');
  await people.adopt(page);
  await page.getByLabel('Short name').fill(`d_${randomUUID().slice(0, 8)}`);
  await page.getByLabel('Your name or the name of your shop').fill('Casey Moore');
  await page.getByLabel('I am 18 or older').check();
  await button(page, 'Create my account').click();
  await expect(page.getByLabel('Your offer')).toHaveValue('95');
  // They tap once more, and only then the app asks for the phone number.
  await button(page, 'Send offer: $95').click();
  await expect(page.getByRole('dialog', { name: 'Confirm it is you' })).toBeVisible();
  expect((await casey.ask('GET /v1/deals', { query: { tab: 'pending' } })).deals).toEqual([]);
});
