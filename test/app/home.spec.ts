import type { Locator, Page, Request } from '@playwright/test';

import type { Listing, Waiting } from '../../apps/web/src/api/schema.ts';
import { addBusyDay, addHall, busyDay, createScene, goToShow, wantedFrom } from './home-scene.ts';
import {
  check,
  cutConnection,
  expect as hasty,
  type Person,
  refuse,
  restoreConnection,
  takePicture,
  test,
} from './person.ts';
import { studioPicture } from './pictures.ts';

// Home: where a buyer begins, and somebody who only looks around (D77).
test.describe.configure({ timeout: 150_000 });

const expect = hasty.configure({ timeout: 15_000 });
/** The page looks every ten seconds while something runs at a booth. */
const SOON = { timeout: 25_000 };

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const tab = (page: Page, name: string) => menu(page).getByRole('link', { name });
const sheet = (page: Page) => page.getByRole('dialog');
const button = (page: Page | Locator, name: RegExp) => page.getByRole('button', { name });
const waits = (page: Page) => page.locator('.home-waits li');
const favorites = (page: Page) => page.locator('.home-favorite');
const says = (page: Page, text: string) =>
  expect(page.getByRole('status').filter({ hasText: text })).toBeVisible();

/** The page hears of another width with the next picture, and draws its other form with the one after it. */
const isDrawn = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
async function resize(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
  await isDrawn(page);
}
async function largeText(page: Page, percent: number): Promise<void> {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
  }, percent);
  await isDrawn(page);
}
/** All of it has come. */
async function isThere(page: Page): Promise<void> {
  await expect(page.locator('.shapes')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.guess')).toHaveCount(0);
}
/** On every width that the page has a form for, and with letters twice as large. */
async function checkSizes(page: Page, name: string): Promise<void> {
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [768, 100],
    [1_024, 100],
    [1_280, 100],
    [1_440, 100],
    [320, 200],
    [390, 200],
    [768, 200],
  ] as const) {
    await resize(page, width);
    await largeText(page, text);
    await isThere(page);
    await test.step(`${width} px, ${text}%`, () => check(page));
    await takePicture(page, `${name}${text === 100 ? '' : `-${text}`}`);
  }
  await largeText(page, 100);
  await resize(page, 390);
}

/** New cards are the newest of all sellers, and other tests add some at the same time. So here only those of this one. */
async function onlyCardsOf(page: Page, handle: string): Promise<void> {
  await page.context().route('**/v1/listings?*', async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('seller', handle);
    await route.continue({ url: url.href });
  });
}

/** Changes what the API says about what waits, before the page gets it. */
async function changeWaiting(page: Page, change: (known: Waiting) => Partial<Waiting>) {
  await page.context().route('**/v1/me/waiting', async (route) => {
    const answer = await route.fetch();
    const known = (await answer.json()) as Waiting;
    await route.fulfill({ response: answer, json: { ...known, ...change(known) } });
  });
}
/** What people want, made of these. The API has none before we have told people that we count. */
async function changeWanted(page: Page, listings: readonly Listing[], counts: readonly number[]) {
  await page.context().route('**/v1/cards/wanted', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: wantedFrom(listings, counts) });
  });
}

test('a busy day in one look: what ends first is large, and the favorites are below it', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/home');
  await expect(heading(page)).toHaveText('5 waiting for you');
  await expect(page).toHaveTitle('Home · Dealt Cards');
  await isThere(page);
  await expect(tab(page, 'Home')).toHaveAccessibleName('Home , 5 for you');
  await expect(tab(page, 'Home')).toHaveAttribute('aria-current', 'page');

  // A phone has the first three, and says how much more there is.
  await expect(waits(page)).toHaveText([
    /6 min left\s*Bryce YoungNorthside Cards asks \$80, you offered \$75Accept \$80/,
    /^Rui HachimuraBooth 7, 18 min left\s*Show the seller/,
    /^Nils ArkenbergSam Field, 23 h left\s*Accept \$180/,
  ]);
  await expect(page.getByRole('link', { name: '2 more, and your 2 offers' })).toHaveAttribute(
    'href',
    '/deals',
  );
  // What has moved most since they watch it comes first. Each says its own price, and what all copies cost.
  await expect(favorites(page)).toHaveText([
    /^LeBron JamesPSA 9, Booth 14\$44Up from \$403 for sale from \$42$/,
    /^James HardenPSA 10, Booth 31\$250Down from \$2752 for sale from \$240$/,
    /^Bryce YoungPSA 10, Booth 22\$85Down from \$902 for sale from \$85$/,
    /^Rui HachimuraPSA 8, Booth 7\$22On hold for you1 for sale from \$26$/,
  ]);
  // The first three are whole in the first view of a phone, above the bar.
  const bar = await menu(page).boundingBox();
  const third = await favorites(page).nth(2).locator('.cut').boundingBox();
  expect((third?.y ?? 0) + (third?.height ?? 0)).toBeLessThanOrEqual(bar?.y ?? 0);
  // Two slabs in lines below each other are two cards, and not one tall thing: a line has some room above and below its own.
  const slab = page.locator('.home-wait').first();
  const [line, photo] = [await slab.boundingBox(), await slab.locator('.cut').boundingBox()];
  expect((line?.height ?? 0) - (photo?.height ?? 0)).toBeGreaterThanOrEqual(6);
  // Cheaper is good news, and dearer is no mistake.
  await expect(page.getByText('Down from $275')).toHaveCSS('color', 'rgb(11, 112, 56)');
  await expect(page.getByText('Up from $40')).toHaveCSS('color', 'rgb(15, 29, 77)');
  await expect(page.getByRole('link', { name: /Lakeport Card Show open until/ })).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/high bid|sold prices|ship|bid/i);
  // One button of the page is solid.
  await expect(page.locator('main .button.main')).toHaveCount(1);

  await resize(page, 1_440);
  await isThere(page);
  await expect(waits(page)).toHaveText([
    /6 min left/,
    /^Rui HachimuraOn hold at Booth 718 min left\s*Show the seller/,
    /^Nils ArkenbergSam Field offers \$18023 h left\s*Accept \$180/,
    /^LeBron JamesSecond Row Cards: “Still here\. Ask for Dana\.”2 newRead/,
    /^Bryce YoungSold to Maya Patel, \$125 days left\s*It is done/,
  ]);
  await expect(page.locator('.home-own')).toHaveText(
    /^Waiting on 2 answers\s*James Harden \$225, 24 min left\s*Mickey Mantle \$34,000, 28 min left/,
  );
  // All prices are in the first view of a computer, and a booth is a link of its own.
  for (const price of await page.locator('.home-price').all()) {
    await expect(price).toBeInViewport({ ratio: 1 });
  }
  await expect(page.locator('.home-favorite dl').first()).toHaveText(
    /^At the show\s*Booth 14\s*For sale\s*3 from \$42$/,
  );
  await expect(page.locator('main').getByRole('link', { name: 'Booth 31' })).toHaveAttribute(
    'href',
    /^\/booths\//,
  );
  const foot = menu(page).locator('.show-foot');
  await expect(foot).toHaveText(/^Lakeport Card ShowOpen until .+ [AP]MSee the booths$/);
  await expect(page.locator('main .show-line')).toBeHidden();
  await checkSizes(page, 'home-busy');
});

test('a yes is never one tap: the sheet says what it does, and then the card is on hold', async ({
  people,
  world,
}) => {
  const { open, offers } = await busyDay(people, world);
  const page = await open('/home');
  const sent: string[] = [];
  page.on('request', (request: Request) => {
    if (request.method() === 'POST') sent.push(new URL(request.url()).pathname);
  });
  await button(page, /^Accept \$80 ?, Bryce Young$/).click();
  await expect(sheet(page)).toHaveAccessibleName('Accept $80?');
  await expect(sheet(page)).toContainText(
    'Northside Cards holds it for you for 30 minutes. You pay at Booth 22.',
  );
  expect(sent).toEqual([]);
  for (const [width, text] of [
    [320, 100],
    [390, 200],
    [1_440, 100],
    [390, 100],
  ] as const) {
    await resize(page, width);
    await largeText(page, text);
    await check(page);
    if (text === 100) await takePicture(page, 'home-accept');
  }
  // The no is far from the yes.
  const [yes, no] = [button(sheet(page), /^Accept/), button(sheet(page), /^Decline/)];
  const [above, below] = [await yes.boundingBox(), await no.boundingBox()];
  expect((below?.y ?? 0) - (above?.y ?? 0) - (above?.height ?? 0)).toBeGreaterThanOrEqual(12);
  await yes.click();
  await says(page, 'You agreed on $80.');
  await expect(sheet(page)).toBeHidden();
  expect(sent).toEqual([`/v1/offers/${offers.counter}/accept`]);
  // It waits still, as a hold, and is the last of the two that end soon.
  await expect(waits(page).first()).toContainText('Rui Hachimura');
  await expect(waits(page).nth(1)).toHaveText(
    /^Bryce YoungBooth 22, 30 min left\s*Show the seller/,
  );
  await expect(favorites(page).filter({ hasText: 'Bryce Young' })).toContainText(
    '$80On hold for you',
  );
});

test('from the same sheet somebody asks for another price, or says no', async ({
  people,
  world,
}) => {
  const { open, buyer, offers } = await busyDay(people, world);
  const page = await open('/home');
  await button(page, /^Accept \$80/).click();
  await button(sheet(page), /^Counter$/).click();
  await expect(sheet(page)).toHaveAccessibleName('Another price');
  await sheet(page).getByLabel('Your offer').fill('78');
  await button(sheet(page), /^Send/).click();
  await says(page, 'Your answer is sent.');
  await expect(heading(page)).toHaveText('4 waiting for you');
  await expect(page.getByRole('link', { name: '1 more, and your 3 offers' })).toBeVisible();

  // An offer for a card of the own collection. Nobody pays through us there, and the sheet says so.
  await button(page, /^Accept \$180/).click();
  await expect(sheet(page)).toContainText('It is on hold for Sam Field for 7 days.');
  await expect(sheet(page)).toContainText('the money does not go through the app');
  await button(sheet(page), /^Decline$/).click();
  await says(page, 'You said no.');
  await expect(heading(page)).toHaveText('3 waiting for you');
  const { status } = await buyer.ask('GET /v1/offers/{offerId}', {
    path: { offerId: offers.asked },
  });
  expect(status).toBe('declined');
});

test('nobody says yes to something else than they have read', async ({ people, world }) => {
  const { open, hall, offers } = await busyDay(people, world);
  const page = await open('/home');
  await button(page, /^Accept \$80/).click();
  await expect(sheet(page)).toBeVisible();
  // The seller takes it back while the sheet is open.
  await hall.northside.ask('POST /v1/offers/{offerId}/withdraw', {
    path: { offerId: offers.counter },
  });
  await expect(sheet(page).getByText('This offer has changed.')).toBeVisible(SOON);
  await expect(button(sheet(page), /^Accept/)).toBeDisabled();
  await expect(button(sheet(page), /^Decline/)).toBeDisabled();
  await button(sheet(page), /^Close$/).click();
  await expect(heading(page)).toHaveText('4 waiting for you');
});

test('a buyer shows the seller what is on hold, with the booth as large as the price', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/home');
  await button(page, /^Show the seller/).click();
  await expect(sheet(page)).toHaveAccessibleName('On hold for Riley Chen');
  await expect(sheet(page)).toContainText(/Booth\s*7\s*\$22/);
  await expect(sheet(page)).toContainText(/18 min left at Seventh Inning/);
  for (const [width, text] of [
    [320, 100],
    [320, 200],
    [390, 100],
    [1_440, 100],
  ] as const) {
    await resize(page, width);
    await largeText(page, text);
    await check(page);
    await takePicture(page, `home-hold${text === 100 ? '' : '-200'}`);
  }
  await sheet(page).getByRole('link', { name: 'Message seller' }).click();
  await expect(page).toHaveURL(/\/deals\/messages\//);
});

test('a hold at a booth that nobody knows says whom to ask', async ({ people, world }) => {
  const { open } = await busyDay(people, world);
  const page = await open('/health');
  await changeWaiting(page, ({ offers }) => ({
    offers: offers.map((offer) => ({ ...offer, booth: null })),
  }));
  await page.goto('/home');
  await expect(waits(page).nth(1)).toContainText('Seventh Inning, 18 min left');
  await button(page, /^Show the seller/).click();
  await expect(sheet(page)).toContainText('at Seventh Inning. Ask them where they are.');
  await check(page);
});

test('"It is done" asks first, and the card leaves the collection', async ({ people, world }) => {
  const { open } = await busyDay(people, world);
  const page = await open('/health');
  await resize(page, 1_440);
  await page.goto('/home');
  await button(page, /^It is done/).click();
  await expect(sheet(page)).toHaveAccessibleName('Does Maya Patel have the card?');
  await button(sheet(page), /^Not yet$/).click();
  await expect(heading(page)).toHaveText('5 waiting for you');
  await button(page, /^It is done/).click();
  await button(sheet(page), /^It is done$/).click();
  await expect(heading(page)).toHaveText('4 waiting for you');
  await expect(button(page, /^It is done/)).toHaveCount(0);
});

test('a message is read on its own page, and then it waits no more', async ({ people, world }) => {
  const { open, threadId } = await busyDay(people, world);
  const page = await open('/health');
  await resize(page, 1_440);
  await page.goto('/home');
  await page.getByRole('link', { name: 'Read , LeBron James' }).click();
  await expect(page).toHaveURL(`/deals/messages/${threadId}`);
  await expect(page.getByText('Still here. Ask for Dana.')).toBeVisible();
  await expect(tab(page, 'Home')).toHaveAccessibleName('Home , 4 for you', SOON);
  await page.goBack();
  await expect(heading(page)).toHaveText('4 waiting for you');
  await expect(page.getByRole('link', { name: /^Read/ })).toHaveCount(0);
});

test('a whole line opens what it is about, also with the keys, and the way back is the page as it was', async ({
  people,
  world,
}) => {
  const { open, offers, items } = await busyDay(people, world);
  const page = await open('/cards');
  await tab(page, 'Home').click();
  await expect(heading(page)).toHaveText('5 waiting for you');
  // A screen reader begins there, although the title was another one until the answer came.
  await expect(heading(page)).toBeFocused();
  // The words beside the photo, and not only the photo.
  const words = await page.getByText('Northside Cards asks').boundingBox();
  await page.mouse.click((words?.x ?? 0) + 20, (words?.y ?? 0) + 10);
  await expect(page).toHaveURL(`/deals/offers/${offers.counter}`);
  await page.goBack();
  await expect(heading(page)).toHaveText('5 waiting for you');
  await waits(page).nth(1).getByRole('link').focus();
  await page.keyboard.press('Tab');
  await expect(button(page, /^Show the seller/)).toBeFocused();
  await favorites(page).nth(1).getByRole('link').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/items/${items.harden}`);
});

test('the buttons of what waits stay where they are while the details of the cards come', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/health');
  // The name of the card in parts, and what this person had offered before. In a full hall each of them takes a while.
  const [name, offered] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  for (const [what, { promise }] of [
    [/\/v1\/(?:follows|listings|items)/, name],
    [/\/v1\/offers\//, offered],
  ] as const) {
    await page.context().route(what, async (route) => {
      await promise;
      await route.fallback();
    });
  }
  await page.goto('/home');
  const buttons = [/^Accept \$80/, /^Show the seller/, /^Accept \$180/].map((one) =>
    button(page, one),
  );
  const places = () => Promise.all(buttons.map((one) => one.boundingBox()));
  await expect(button(page, /^Accept \$80/)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const before = await places();
  expect(before).not.toContain(null);
  const first = page.locator('.home-first');
  name.resolve();
  await expect(first.locator('.home-name')).toHaveText('Bryce Young');
  await expect(waits(page).nth(2).locator('.home-name')).toHaveText('Nils Arkenberg');
  expect(await places()).toEqual(before);
  offered.resolve();
  await expect(first).toContainText('Northside Cards asks $80, you offered $75');
  expect(await places()).toEqual(before);
});

test('the name of a card that we cannot load stays, also while the app asks again', async ({
  people,
  errors,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const buyer = await people.addPerson();
  const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: card.id },
    body: { channel: 'booth', amountCents: 30_000 },
  });
  await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: offer.id } });
  const page = await buyer.open('/health');
  // As for a card that we have taken down: the hold goes on.
  let asked = 0;
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.context().route(`**/v1/listings/${card.id}`, async (route) => {
    asked += 1;
    if (asked > 1) await promise;
    const error = { code: 'not_found', message: 'There is no such listing.' };
    await route.fulfill({ status: 404, json: { error } });
  });
  await page.clock.install();
  await page.goto('/home');
  const name = page.locator('.home-first .home-name');
  await expect(name).toContainText(card.player);
  await expect.poll(() => asked).toBe(1);
  await expect(name).not.toHaveClass(/guess/);
  await page.clock.runFor(60_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
  await expect.poll(() => asked).toBe(2);
  await expect(name).not.toHaveClass(/guess/);
  resolve();
  errors.splice(0); // the browser writes each 404 down
});

test('a card without a photo has its number for a screen reader too, where no words say it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const own = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: card.id } });
  const buyer = await people.addPerson();
  // One alone has all of its words beside it.
  for (const { id: itemId } of [await people.addItem(seller), card]) {
    await buyer.ask('POST /v1/follows', { body: { itemId } });
  }
  const page = await buyer.open('/home');
  const number = `#${own.card?.cardNumber}`;
  const favorite = favorites(page).filter({ hasText: card.player });
  await expect(favorite.getByRole('link')).toHaveAccessibleName(
    new RegExp(`^${number} .*${card.player}`),
  );
  // And once where they do.
  await page.goto(`/cards?q=${card.player.split(' ')[1]}`);
  const tile = page.getByRole('link', { name: new RegExp(card.player) });
  await expect(tile).toHaveAccessibleName(new RegExp(`^(?!.*${number}.*${number}).*${number}`));
});

test('what waits and what somebody watches come first, and nothing is asked twice', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/health');
  const asked: string[] = [];
  page.on('request', (request: Request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith('/v1/')) asked.push(pathname + search);
  });
  await page.goto('/home');
  await isThere(page);
  const at = (part: string) => asked.findIndex((one) => one.startsWith(part));
  for (const first of ['/v1/me/waiting', '/v1/follows?']) {
    expect(at(first)).toBeGreaterThanOrEqual(0);
    expect(at(first)).toBeLessThan(at('/v1/cards/wanted'));
  }
  expect(at('/v1/cards/wanted')).toBeLessThan(at('/v1/listings?'));
  expect(asked.filter((one, index) => asked.indexOf(one) !== index)).toEqual([]);
  // The menu takes its number from the same answer, and the names of these cards are in the list of favorites.
  expect(asked.filter((one) => one.startsWith('/v1/deals'))).toEqual([]);
  expect(asked.filter((one) => /^\/v1\/(?:listings|items)\//.test(one)).length).toBeLessThanOrEqual(
    1,
  );
});

test('one part that does not come says so in one line, and the rest is there', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/health');
  await refuse(page, 'GET /v1/follows', { status: 500, code: 'internal', times: 9 });
  await page.goto('/home');
  await expect(heading(page)).toHaveText('5 waiting for you');
  await expect(page.locator('main .note')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'New cards' })).toBeVisible();
  await expect(favorites(page)).toHaveCount(0);
  await check(page);
  await takePicture(page, 'home-problem');
  await page.context().unrouteAll({ behavior: 'ignoreErrors' });
  await button(page, /^Try again$/).click();
  await expect(favorites(page)).toHaveCount(4);
  await expect(page.locator('main .note')).toHaveCount(0);
});

test('without a connection the page says so once, keeps what it knows, and comes back by itself', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/home');
  await isThere(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await cutConnection(page);
  await expect(page.locator('.no-connection')).toBeVisible();
  await expect(heading(page)).toHaveText('5 waiting for you');
  await button(page, /^Accept \$80/).click();
  await expect(button(sheet(page), /^Accept/)).toBeDisabled();
  await expect(sheet(page)).toContainText('Needs a connection');
  await page.keyboard.press('Escape');

  // Opened without one, there is one line and not one for each part.
  await page.reload();
  await expect(heading(page)).toHaveText('Home');
  await expect(page.locator('main .note')).toHaveCount(1);
  await check(page);
  await restoreConnection(page);
  await expect(heading(page)).toHaveText('5 waiting for you', SOON);
  // All of it, and nobody has to tap for the rest.
  await expect(favorites(page)).toHaveCount(4);
  await expect(page.locator('main .note')).toHaveCount(0);
});

test('more than five wait: the rest is in one line, and long names and amounts fit', async ({
  people,
  world,
}) => {
  const { open } = await busyDay(people, world);
  const page = await open('/health');
  await changeWaiting(page, ({ offers: [first, ...offers], threads: [thread] }) => ({
    count: 12,
    offers: first
      ? [
          {
            ...first,
            itemId: null,
            photo: null,
            title:
              '2013-14 Panini National Treasures Giannis Antetokounmpo Logoman RC #130 1/1, PSA 10',
            amountCents: 3_600_000,
            other: { ...first.other, displayName: 'Midwest Vintage Sports Cards & Collectibles' },
          },
          ...offers,
        ]
      : [],
    threads: thread?.lastMessage
      ? [
          {
            ...thread,
            lastMessage: {
              ...thread.lastMessage,
              body: 'I can hold it until four, but then I have to pack up, because my flight goes at six.',
            },
          },
        ]
      : [],
  }));
  await page.goto('/home');
  await expect(heading(page)).toHaveText('12 waiting for you');
  await expect(page.getByRole('link', { name: '9 more, and your 2 offers' })).toBeVisible();
  await expect(tab(page, 'Home').locator('.count')).toHaveText('12');
  await resize(page, 1_440);
  await expect(page.getByRole('link', { name: '7 more, and your 2 offers' })).toBeVisible();
  // The number of the card stands where its photo would.
  await expect(waits(page).first().locator('.none')).toContainText('#130');
  await checkSizes(page, 'home-many');
});

// ---- Quiet days ----

test('nothing waits, and one card is watched: it is large, and says what it was', async ({
  people,
  world,
}) => {
  const scene = createScene(world);
  const hall = await addHall(people);
  const buyer = await people.addPerson();
  const harden = await scene.sell(hall.ramsey, 'harden', 27_500);
  await scene.sell(hall.second, 'harden', 24_000);
  await scene.watch(buyer, harden);
  await scene.change(hall.ramsey, harden, 25_000);
  const page = await buyer.open('/home');
  await expect(heading(page)).toHaveText('You’re watching');
  await isThere(page);
  const main = page.locator('main');
  await expect(main).toContainText('Down from $275 since you began to watch');
  await expect(main).toContainText('Ramsey Row');
  await expect(main).not.toContainText(/waiting|\b0 /);
  await expect(tab(page, 'Home')).toHaveAccessibleName('Home');
  await checkSizes(page, 'home-one');
  await button(page, /^Add price alert$/).click();
  await expect(sheet(page)).toHaveAccessibleName('Tell me when one is for sale');
  await expect(sheet(page).getByLabel('Grade', { exact: true })).toHaveValue('10');
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'See 2 for sale' }).click();
  await expect(page).toHaveURL(/\/cards\/[\w-]+\?grader=PSA&grade=10$/);
  await expect(page.getByRole('status').filter({ hasText: '2 copies' })).toBeVisible();
});

test('nothing waits, and several are watched: they begin the page, and one that is gone says so', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: '214-216' });
  const elsewhere = await people.addSeller({ table: null });
  const [here, gone, soon, away] = [
    await people.addItem(seller, { priceCents: 4_000 }),
    await people.addItem(seller),
    await people.addItem(seller, { visibility: 'teaser' }),
    await people.addItem(elsewhere, { priceCents: null }),
  ];
  const buyer = await people.addPerson();
  for (const { id } of [here, gone, soon, away]) {
    await buyer.ask('POST /v1/follows', { body: { itemId: id } });
  }
  // New cards below them, with what takes the most room: a long price, and words in its place.
  await people.addItem(seller, { hasPhoto: true, priceCents: 3_650_050 });
  await people.addItem(seller, { hasPhoto: true, visibility: 'teaser' });
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: [gone.id], visibility: 'private' },
  });
  const page = await buyer.open('/home');
  await expect(heading(page)).toHaveText('Your favorites');
  await isThere(page);
  const row = (player: string) => favorites(page).filter({ hasText: player });
  await expect(row(here.player)).toContainText('PSA 10, Booths 214-216');
  await expect(row(here.player)).toContainText('Same price');
  await expect(row(soon.player)).toContainText('Coming soon');
  await expect(row(soon.player)).not.toContainText('$');
  await expect(row(away.player)).toContainText('Ask me');
  await expect(row(gone.player)).toContainText('Not for sale any more');
  await expect(row(gone.player).getByRole('link')).toHaveCount(0);
  await resize(page, 1_440);
  // Beside cards that are there, a gap has words.
  await expect(row(away.player)).toContainText('Not here');
  await checkSizes(page, 'home-favorites');
});

test('a new account sees new cards, and the page stays as it is while somebody taps hearts', async ({
  people,
}) => {
  const seller = await people.addSeller();
  // With what takes the most room beside a heart: a long price, and words in its place.
  const cards = [
    await people.addItem(seller, { hasPhoto: true, priceCents: 3_650_050 }),
    await people.addItem(seller, { hasPhoto: true, visibility: 'teaser' }),
    await people.addItem(seller, { hasPhoto: true }),
  ];
  const buyer = await people.addPerson();
  const page = await buyer.open('/health');
  await onlyCardsOf(page, seller.handle);
  await page.goto('/home');
  await expect(heading(page)).toHaveText('New cards');
  await isThere(page);
  await expect(page.getByText('Tap a heart to follow its price.')).toBeVisible();
  const heart = (player: string) => button(page, new RegExp(`^Follow ${player}`));
  /** On the page, and not in the window: the browser moves that to what is tapped. */
  const placeOf = async (what: Locator) => {
    const { x = 0, y = 0 } = (await what.boundingBox()) ?? {};
    return { x, y: Math.round(y + (await page.evaluate(() => scrollY))) };
  };
  for (const { player } of cards) {
    const before = await placeOf(heart(player));
    await heart(player).click();
    await expect(heart(player)).toHaveAttribute('aria-pressed', 'true');
    await page.waitForLoadState('networkidle');
    expect(await placeOf(heart(player))).toEqual(before);
  }
  await expect(heading(page)).toHaveText('New cards');
  await checkSizes(page, 'home-new');

  // The next time these are the favorites.
  await tab(page, 'Cards').click();
  await expect(heading(page)).toHaveText('All cards');
  await tab(page, 'Home').click();
  await expect(heading(page)).toHaveText('Your favorites');
  await expect(favorites(page)).toHaveCount(3);
  // And they are no new cards any more.
  await isThere(page);
  for (const { player } of cards) {
    await expect(page.locator('.home-shelf').getByText(player)).toHaveCount(0);
  }
});

test('somebody who looks for one card says which one', async ({ people }) => {
  const seller = await people.addSeller();
  await people.addItem(seller);
  const page = await (await people.addPerson()).open('/home');
  await button(page, /^Tell us which one$/).click();
  await expect(sheet(page)).toHaveAccessibleName('Tell me when one is for sale');
  await check(page);
});

test('a stranger sees new cards, and a heart leads to the sign-in and back', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { player } = await people.addItem(seller, { hasPhoto: true });
  await people.addItem(seller, { hasPhoto: true });
  await onlyCardsOf(page, seller.handle);
  await page.goto('/home');
  await expect(heading(page)).toHaveText('New cards');
  await isThere(page);
  await expect(page.getByText('Sign in to watch a card or make an offer.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open a shop, it’s free' })).toHaveAttribute(
    'href',
    '/sell',
  );
  // No chip and no bell, and the way in says what it is.
  await expect(page.locator('.side-chip, .icon-button[aria-label^="News"]')).toHaveCount(0);
  await expect(page.locator('.top .sign-in')).toHaveText('Sign in');
  await checkSizes(page, 'home-stranger');
  await button(page, new RegExp(`^Follow ${player}`)).click();
  await expect(page).toHaveURL('/sign-in?next=%2Fhome');
});

test('the search on a phone opens All cards, and the scanner is one tap away', async ({
  people,
}) => {
  const page = await (await people.addPerson()).open('/home');
  const search = page.getByRole('searchbox', { name: 'Search cards' });
  await search.press('Enter');
  await expect(page).toHaveURL('/home');
  // Whoever types gets the whole field, also on a small phone, and the keys still find the link.
  await page.setViewportSize({ width: 320, height: 640 });
  await search.fill('Marcus Vale Prizm 24');
  expect(await search.evaluate((input) => input.scrollWidth - input.clientWidth)).toBe(0);
  await page.keyboard.press('Tab');
  const scanner = page.getByRole('link', { name: 'Look up a slab' });
  await expect(scanner).toBeFocused();
  await expect(scanner).toHaveCSS('opacity', '1');
  await search.fill('Marcus Vale');
  await search.press('Enter');
  await expect(page).toHaveURL('/cards?q=Marcus+Vale');
  await page.goBack();
  await expect(scanner).toHaveAttribute('href', '/look-up');
});

test('nothing is for sale at all: only the want list and the show', async ({ people }) => {
  const showId = await people.addShow({ name: 'Fairview Card Show' });
  const page = await (await people.addPerson()).open('/health');
  await page.context().route('**/v1/listings?*', async (route) => {
    const answer = await route.fetch();
    const known = (await answer.json()) as object;
    const json = { ...known, listings: [], total: { count: 0, isMore: false }, next: null };
    await route.fulfill({ response: answer, json });
  });
  await changeWaiting(page, ({ shows }) => ({ shows: shows.filter(({ id }) => id === showId) }));
  await page.goto('/home');
  await expect(heading(page)).toHaveText('Home');
  await isThere(page);
  await expect(page.locator('main')).toHaveText(
    /^Search cardsLook up a slabHomeLooking for one card\? Tell us which oneFairview Card Show open until/,
  );
  await checkSizes(page, 'home-nothing');
});

// ---- What people want ----

async function listingsOf(person: Person, ids: readonly string[]): Promise<Listing[]> {
  const all = [];
  for (const itemId of ids) {
    all.push(await person.ask('GET /v1/listings/{itemId}', { path: { itemId } }));
  }
  return all;
}

test('what people want says a step and never who, and leaves out what somebody watches', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const items = [];
  for (let count = 0; count < 8; count += 1) {
    // The large one and the first small one have a long price.
    const how = {
      hasPhoto: count !== 1,
      ...(count < 2 && { priceCents: 3_650_050 }),
      ...(count === 0 && { slab: null, picture: await studioPicture('card') }),
    };
    items.push(await people.addItem(seller, how));
  }
  const buyer = await people.addPerson();
  const listings = await listingsOf(
    buyer,
    items.map(({ id }) => id),
  );
  const [first, second] = items;
  const fresh = await buyer.open('/health');
  await changeWanted(fresh, listings, [50, 40, 30, 20, 20, 15, 10, 10]);
  await fresh.goto('/home');
  await expect(heading(fresh)).toHaveText('What people want');
  await isThere(fresh);
  await expect(fresh.locator('.home-wanted')).toHaveText([
    'Wanted by 50+',
    'Wanted by 40+',
    'Wanted by 30+',
    'Wanted by 20+',
    'Wanted by 20+',
    'Wanted by 15+',
  ]);
  await checkSizes(fresh, 'home-wanted');
  // The large one stands in the middle, with a case or without one.
  const large = await fresh
    .locator('.home-wanted')
    .first()
    .locator('xpath=ancestor::li')
    .locator('.cut')
    .boundingBox();
  const { width: phone } = fresh.viewportSize() ?? { width: 0 };
  expect(Math.abs((large?.x ?? 0) * 2 + (large?.width ?? 0) - phone)).toBeLessThanOrEqual(2);
  // There is no other page with them, so all of them open here.
  await button(fresh, /^See all$/).click();
  await expect(fresh.locator('.home-wanted')).toHaveCount(8);
  await expect(button(fresh, /^See all$/)).toHaveCount(0);

  await buyer.ask('POST /v1/follows', { body: { itemId: first?.id ?? '' } });
  await fresh.reload();
  await expect(heading(fresh)).toHaveText('You’re watching');
  const shelf = fresh.locator('.home-shelf');
  await expect(shelf.getByRole('heading')).toHaveText('What people want');
  await expect(shelf.locator('li:visible')).toHaveCount(3);
  await expect(shelf.locator('li').first()).toContainText(`${second?.player}PSA 10Wanted by 40+`);
  await expect(shelf.getByText(first?.player ?? '')).toHaveCount(0);
  // Six of them stand in one row or in two, and none stands alone.
  for (const [width, rows] of [
    [640, 2],
    [900, 2],
    [768, 2],
    [1_024, 2],
    [1_280, 1],
    [1_440, 1],
  ] as const) {
    await resize(fresh, width);
    await expect(shelf.locator('li')).toHaveCount(6);
    const tops = await shelf
      .locator('li')
      .evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().top)));
    const inRows = [...new Set(tops)].map((top) => tops.filter((one) => one === top).length);
    expect(inRows, `${width}`).toEqual(rows === 1 ? [6] : [3, 3]);
  }
});

test('with too few of them the new cards stand there', async ({ people }) => {
  const seller = await people.addSeller();
  const items = [await people.addItem(seller), await people.addItem(seller)];
  const buyer = await people.addPerson();
  const listings = await listingsOf(
    buyer,
    items.map(({ id }) => id),
  );
  const page = await buyer.open('/health');
  await changeWanted(page, listings, [20, 10]);
  await page.goto('/home');
  await expect(heading(page)).toHaveText('New cards');
  await isThere(page);
  await expect(page.locator('main')).not.toContainText(/wanted by/i);
});

// ---- The menu and the show ----

test('the number of what waits stands at Home for a buyer, and at Deals for a seller', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const buyer = await people.addPerson();
  await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: id },
    body: { amountCents: 38_000, channel: 'booth' },
  });
  const page = await seller.open('/inventory');
  await expect(tab(page, 'Deals')).toHaveAccessibleName('Deals , 1 for you');
  await expect(tab(page, 'Home')).toHaveAccessibleName('Home'); // their own one (D81), without a number

  // As a buyer the same person has nothing waiting. The shop is one line, so that nobody forgets it.
  await page.getByRole('button', { name: /: switch between buying and/ }).click();
  await button(sheet(page), /^I buy/).click();
  await expect(page).toHaveURL('/home');
  await expect(tab(page, 'Home')).toHaveAccessibleName('Home');
  await expect(page.getByRole('link', { name: '1 waiting in your shop' })).toHaveAttribute(
    'href',
    '/deals',
  );
  await expect(page.locator('main')).not.toContainText('waiting for you');
  // Nobody buys from themselves.
  await isThere(page);
  await expect(page.locator('main').locator(`a[href="/items/${id}"]`)).toHaveCount(0);
});

/** With a word for a screen reader while one is on. */
const SHOW = /^Show(?:, one is on)?$/;
test('a phone has five entries, and the deals of a buyer are two taps away', async ({ people }) => {
  const page = await (await people.addPerson()).open('/account');
  const entries = menu(page).locator('li a').filter({ visible: true });
  await expect(entries).toHaveText(['Home', 'Cards', SHOW, 'Watching', 'Collection']);
  await page.locator('main').getByRole('link', { name: 'Deals' }).click();
  await expect(heading(page)).toHaveText('Deals');
  await expect(tab(page, 'Home')).toHaveAttribute('aria-current', 'page');
  await resize(page, 1_200);
  await expect(entries).toHaveText(['Home', 'Cards', SHOW, 'Watching', 'Deals', 'Collection']);
  await expect(tab(page, 'Deals')).toHaveAttribute('aria-current', 'page');
});

const HOUR = 60 * 60_000;
test('the show says whether it is open, when it opens, or that there are several', async ({
  people,
}) => {
  const page = await (await people.addPerson()).open('/health');
  const now = Date.now();
  const at = (hours: number) => new Date(now + hours * HOUR);
  const day = (from: number, to: number) => ({
    opensAt: at(from).toISOString(),
    closesAt: at(to).toISOString(),
  });
  const first = await people.addShow({ name: 'Lakeport Card Show' });
  const second = await people.addShow({ name: 'Elm Street Card Show' });
  const night = await people.addShow({
    name: 'Two Day Show',
    startsAt: at(-12),
    endsAt: at(12),
    days: [day(-12, -4), day(4, 12)],
  });
  const next = await people.addShow({
    name: 'Fairview Card Show',
    startsAt: at(10 * 24),
    endsAt: at(10 * 24 + 8),
  });
  let shown: string[] = [];
  await changeWaiting(page, ({ shows }) => {
    const known = shows.filter(({ id }) => shown.includes(id));
    return { shows: known };
  });
  const line = page.locator('.show-line');
  const open = async (...ids: string[]) => {
    shown = ids;
    await page.goto('/home');
    await isThere(page);
  };
  await open(first);
  await expect(line).toHaveText(/^Lakeport Card Show open until \d+:\d\d [AP]M$/);
  await expect(line).toHaveAttribute('href', '/shows'); // where the menu leads too
  await open(night);
  await expect(line).toHaveText(/^Two Day Show closed, opens to(?:day|morrow) at \d+:\d\d [AP]M$/);
  await expect(line.locator('.ring')).toBeVisible();
  await open(first, second);
  await expect(line).toHaveText('2 shows are on');
  await expect(line).toHaveAttribute('href', '/shows');
  // Whoever has opened one of them is there, and the phone keeps that.
  await goToShow(page, second);
  await open(first, second);
  await expect(line).toHaveText(/^Elm Street Card Show open until/);
  // The API gives the next one only while none is on.
  await page.context().unrouteAll({ behavior: 'ignoreErrors' });
  const { shows } = await (await people.addPerson()).ask('GET /v1/shows');
  const coming = shows.find(({ id }) => id === next);
  if (coming === undefined) throw new Error('The next show is missing');
  await changeWaiting(page, () => ({ shows: [coming] }));
  await page.goto('/home');
  await expect(line).toHaveText(/^Fairview Card Show \w{3}, \w{3} \d+$/);
  await resize(page, 1_440);
  await expect(menu(page).locator('.show-foot')).toHaveText(
    /^Fairview Card Show\w{3}, \w{3} \d+See who’s coming$/,
  );
});

test('a public page stays as the web server has drawn it, and the show comes into the menu with the next one', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const { card } = await seller.ask('GET /v1/listings/{itemId}', { path: { itemId: id } });
  const path = `/cards/${card?.id}`;
  await addHall(people);
  const shows: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/v1/shows') shows.push(request.url());
  });
  await resize(page, 1_440);
  // On a busy machine the web server does not wait for all answers, and then draws only the frame.
  await expect(async () => {
    expect(await (await page.goto(path))?.text()).toContain('1 copy');
  }).toPass();
  await expect(page.locator('button.heart, button.heart-top').first()).toBeVisible(); // the app has taken over
  await page.waitForTimeout(4_000); // by now the app has loaded what it does without at first
  const foot = menu(page).locator('.show-foot');
  await expect(foot).toHaveCount(0);
  expect(shows).toEqual([]);
  await tab(page, 'Home').click();
  await expect(foot).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(path);
  await expect(foot).toBeVisible();
});

test('nothing moves for whoever does not want it', async ({ people, world }) => {
  const { open } = await busyDay(people, world);
  const page = await open('/health');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await resize(page, 1_440);
  await page.goto('/home');
  await isThere(page);
  const photo = favorites(page).first().locator('.cut');
  await photo.hover();
  await expect(photo).toHaveCSS('transform', 'none');
});

// ---- With payments ----

test.describe('while people can pay online', () => {
  test.use({ payments: 'on' });

  test('the favorites have the high bid, and a yes to an offer online says what it costs', async ({
    people,
    world,
  }) => {
    const scene = createScene(world);
    const hall = await addHall(people);
    for (const seller of [hall.northside, hall.seventh, hall.second, hall.ramsey]) {
      await people.allowPayouts(seller);
    }
    const buyer = await people.addBuyer();
    const { items } = await addBusyDay(people, scene, hall, { buyer, ships: true });
    const bidder = await people.addBuyer();
    const { paymentMethods } = await bidder.ask('GET /v1/me/payment-methods');
    const paymentMethodId = paymentMethods[0]?.id ?? '';
    const { card } = await bidder.ask('GET /v1/listings/{itemId}', {
      path: { itemId: items.james },
    });
    await bidder.ask('POST /v1/bids', {
      body: {
        cardId: card?.id ?? '',
        slab: { grader: 'PSA', grade: '9' },
        amountCents: 3_700,
        isAnonymous: true,
        paymentMethodId,
      },
    });
    // Others only see it from the next full hour on.
    await world.query(
      `update app.bids set created_at = created_at - interval '2 hours' where buyer_id = $1`,
      [bidder.id],
    );
    const page = await buyer.open('/home');
    await expect(heading(page)).toHaveText('5 waiting for you');
    await isThere(page);
    await expect(favorites(page).first()).toContainText('3 for sale from $42, high bid $37');
    await resize(page, 1_440);
    await expect(favorites(page).first().locator('dl')).toHaveText(
      /At the show\s*Booth 14\s*For sale\s*3 from \$42\s*High bid\s*\$37$/,
    );
    await expect(favorites(page).nth(1)).toContainText('No bids yet');
    await checkSizes(page, 'home-paid');

    // An offer online. The sheet says that it charges the card at once.
    const cards = await buyer.ask('GET /v1/me/payment-methods');
    const other = await scene.sell(hall.ramsey, 'morrell', 5_000, null, { ships: true });
    const online = await buyer.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId: other },
      body: {
        channel: 'online',
        amountCents: 4_000,
        shippingPaidBy: 'seller',
        paymentMethodId: cards.paymentMethods[0]?.id ?? '',
      },
    });
    await hall.ramsey.ask('POST /v1/offers/{offerId}/counter', {
      path: { offerId: online.id },
      body: { amountCents: 4_500, shippingPaidBy: 'seller' },
    });
    await page.reload();
    await expect(heading(page)).toHaveText('6 waiting for you');
    await page.goto('/deals');
    await expect(page.getByText('John Morrell')).toBeVisible();
    await changeWaiting(page, ({ offers }) => ({
      offers: offers.filter(({ channel }) => channel === 'online'),
      threads: [],
    }));
    await page.goto('/home');
    const buy = button(page, /^Buy it for \$45/);
    await expect(waits(page).first()).toContainText(
      'Ramsey Row asks $45, shipping included, you offered $40',
    );
    await buy.click();
    await expect(sheet(page)).toHaveAccessibleName('Buy it');
    await expect(sheet(page)).toContainText(/Your Visa \d{4} is charged \$45 now\./);
    await check(page);
  });
});
