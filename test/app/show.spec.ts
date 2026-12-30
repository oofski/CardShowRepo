import { readFile } from 'node:fs/promises';

import type { Locator, Page, Request } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import type { Waiting } from '../../apps/web/src/api/schema.ts';
import { holdCamera, pictureOf, slabInView } from '../../apps/web/test/capture-camera.ts';
import { code } from '../../apps/worker/test/slab/draw.ts';
import { addHall } from './home-scene.ts';
import {
  check,
  cutConnection,
  expect as hasty,
  findOnPhone,
  refuse,
  restoreConnection,
  takePicture,
  test,
} from './person.ts';
import { addWalk, changeBooths } from './show-scene.ts';

// The show, for a buyer who walks through it with the phone in one hand (D79).
test.describe.configure({ timeout: 150_000 });

const expect = hasty.configure({ timeout: 15_000 });
/** The page looks every ten seconds while something runs at a booth. */
const SOON = { timeout: 25_000 };
const HOUR = 60 * 60_000;
/** The web server keeps its list of shows for 5 seconds, and draws nothing for this one. So a stranger has the list of now. */
const FRESH = '/shows?from=mail';

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const sheet = (page: Page) => page.getByRole('dialog');
const button = (page: Page | Locator, name: RegExp | string) => page.getByRole('button', { name });
/** The next one is large, then the others, and what is seen at the end. */
const stops = (page: Page) => page.locator('.show-now > li, .show-then > li');
const booths = (page: Page) => page.locator('.show-booths > li');
const field = (page: Page) =>
  page.getByRole('textbox', { name: /^(?:Booth number|Shop or card)$/ });
const search = (page: Page) => page.getByRole('searchbox', { name: 'Find a booth, shop or card' });
const seen = (page: Page, booth: string) =>
  button(page, new RegExp(String.raw`^Seen ?, Booth ${booth},`));
const toGo = (page: Page) => page.locator('.show-walk .show-part p');

async function resize(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
}
async function largeText(page: Page, percent: number): Promise<void> {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
  }, percent);
}
async function isThere(page: Page): Promise<void> {
  await expect(page.locator('.shapes')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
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
/** What goes out that changes something. Whoever opens the page of a show has read the news about it. */
function watchSent(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (request: Request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== 'GET' && /^\/v1\/(?!notifications)/.test(pathname))
      sent.push(`${request.method()} ${pathname}`);
  });
  return sent;
}
/** Everything that the page asks the API for, without the ids. */
function watchAsked(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (request: Request) => {
    const { pathname, search: query } = new URL(request.url());
    if (request.method() === 'GET' && pathname.startsWith('/v1/'))
      asked.push(pathname.replaceAll(/[\da-f]{8}-[\da-f-]{27}/g, '{id}') + query);
  });
  return asked;
}

type Shows = Answer<'GET /v1/shows'>['shows'];
/** Changes what the API says about the shows, for the times of a day at which no test can wait. */
async function changeShows(page: Page, change: (shows: Shows) => Shows): Promise<void> {
  await page.context().route(/\/v1\/(?:shows(?:\?.*)?|me\/waiting)$/, async (route) => {
    const answer = await route.fetch();
    const known = (await answer.json()) as Waiting | Answer<'GET /v1/shows'>;
    await route.fulfill({ response: answer, json: { ...known, shows: change(known.shows) } });
  });
}
const hours = (from: number, to: number) => {
  const [opensAt, closesAt] = [from, to].map((one) => new Date(Date.now() + one * HOUR));
  return { opensAt: opensAt?.toISOString() ?? '', closesAt: closesAt?.toISOString() ?? '' };
};

test('the walk in one look: where a clock runs first, then by number, and what one does at the thumb', async ({
  people,
  world,
}) => {
  const { buyer, showId, items } = await addWalk(people, world);
  const page = await buyer.open('/health');
  const asked = watchAsked(page);
  await page.goto('/shows');
  await expect(heading(page)).toHaveText('Lakeport Card Show');
  await expect(page).toHaveTitle(/ · Dealt Cards$/);
  await expect(page.getByText(/^Open until \d+:\d\d [AP]M$/)).toBeVisible();
  await expect(stops(page)).toHaveText([
    /^\s*Booth 22\s*Northside Cards\s*Bryce Young, PSA 10\s*\$80 for you\s*6 min left\s*Accept \$80/,
    /^\s*Booth 7\s*Seventh Inning.*Rui HachimuraPSA 8On hold for you, 18 min left\$22\s*Show the seller/,
    /^\s*Booth 3\s*Lot 3 Collectibles.*John MorrellRawAsk me$/,
    /^\s*Booth 14\s*Second Row Cards.*LeBron JamesPSA 9\$44$/,
    /^\s*Booth 31\s*Ramsey Row.*James HardenPSA 10You offered \$225\$250.*Victor WembanyamaPSA 10Want list, up to \$750\$740$/,
    /^\s*Booth 214\s*Halfcourt Cards.*Bryce YoungPSA 10Want list, up to \$90\$88$/,
  ]);
  await expect(toGo(page)).toHaveText('6 booths to go');
  await expect(booths(page)).toHaveText([
    /^\s*Booth 3\s*Lot 3 Collectibles\s*1 card$/,
    /^\s*Booth 7\s*Seventh Inning\s*1 card$/,
    /^\s*Booth 14\s*Second Row Cards\s*You follow it\s*3 cards$/,
    /^\s*Booth 22\s*Northside Cards\s*You follow it\s*1 card$/,
    /^\s*Booth 31\s*Ramsey Row\s*2 cards$/,
    /^\s*Booth 214\s*Halfcourt Cards\s*1 card$/,
  ]);
  await isThere(page);
  // Each once: what waits, the list, who is there, and what the frame of every page asks for.
  expect(asked.filter((one) => one.includes('/shows/{id}') || one.endsWith('/waiting'))).toEqual(
    expect.arrayContaining(['/v1/me/waiting', '/v1/shows/{id}/mine', '/v1/shows/{id}/booths']),
  );
  expect(asked.filter((one) => /listings|deals/.test(one))).toEqual([
    // They neither watch nor look for the card that is on hold, so the page asks for its name. The one of the counteroffer
    // is on their want list, too.
    '/v1/listings/{id}',
  ]);

  // The whole of the second stop is in the first view of a phone, above what stands at the thumb.
  const dock = page.getByRole('region', { name: 'Find a booth, scan a slab or a sign' });
  const top = (await dock.boundingBox())?.y ?? 0;
  const show = await button(page, /^Show the seller/).boundingBox();
  expect((show?.y ?? 0) + (show?.height ?? 0)).toBeLessThanOrEqual(top);
  const tabs = await menu(page).boundingBox();
  const bar = await dock.boundingBox();
  expect(Math.abs((bar?.y ?? 0) + (bar?.height ?? 0) - (tabs?.y ?? 0))).toBeLessThanOrEqual(1);
  // It stays there, and one can still see the end of the page above it.
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await expect(dock).toBeInViewport({ ratio: 1 });
  const last = await page.locator('.show-facts').getByText('Lakeport, TX').boundingBox();
  expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual(
    (await dock.boundingBox())?.y ?? 0,
  );
  await page.evaluate(() => scrollTo(0, 0));

  await expect(page.locator('main .button.main')).toHaveCount(1); // one button is solid
  await expect(menu(page).getByRole('link', { name: 'Show' })).toHaveAccessibleName(
    'Show , one is on',
  );
  await expect(menu(page).getByRole('link', { name: 'Show' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.locator('main')).not.toContainText(
    /high bid|last sale|sold here|ship|\bbids?\b/i,
  );

  await resize(page, 1_440);
  await expect(dock).toBeHidden();
  await expect(search(page)).toHaveAttribute('placeholder', 'Booth, shop or card');
  // On a computer all but the booths is in the first view.
  for (const stop of await stops(page).all()) await expect(stop).toBeInViewport({ ratio: 1 });
  // Three columns, each of them read from the top to the bottom.
  const places = await booths(page).evaluateAll((all) =>
    all.map((one) => {
      const { left, top: y } = one.getBoundingClientRect();
      return [Math.round(left), Math.round(y)];
    }),
  );
  expect(places).toEqual(places.toSorted(([a = 0, b = 0], [c = 0, d = 0]) => a - c || b - d));
  expect(new Set(places.map(([left]) => left)).size).toBe(3);
  await checkSizes(page, 'show');

  // The way to a card, and to a booth.
  await page.getByRole('link', { name: 'LeBron James' }).click();
  await expect(page).toHaveURL(`/items/${items.james}`);
  await page.goBack();
  await stops(page)
    .nth(3)
    .getByRole('link', { name: /^Booth 14/ })
    .click();
  await expect(page).toHaveURL(/\/booths\//);
  await expect(heading(page)).toHaveText('Booth 14');
  await button(page, /^Back$/).click();
  await expect(page).toHaveURL('/shows');
  await page.getByRole('link', { name: 'See all cards' }).click();
  await expect(page).toHaveURL(`/cards?showId=${showId}`);
});

test('a yes is never one tap, and then the card is on hold at that booth', async ({
  people,
  world,
}) => {
  const { buyer, offers } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  const sent = watchSent(page);
  await button(page, /^Accept \$80/).click();
  await expect(sheet(page)).toHaveAccessibleName('Accept $80?');
  await expect(sheet(page)).toContainText('You pay at Booth 22.');
  expect(sent).toEqual([]);
  await check(page);
  await takePicture(page, 'show-accept');
  await button(sheet(page), /^Accept/).click();
  await expect(sheet(page)).toBeHidden();
  expect(sent).toEqual([`POST /v1/offers/${offers.counter}/accept`]);
  // The hold at booth 7 ends first now, so that is where to go.
  await expect(stops(page).first()).toContainText('Seventh Inning');
  await expect(stops(page).nth(1)).toHaveText(
    /Northside Cards.*Bryce YoungPSA 10On hold for you, 30 min left\$80\s*Show the seller/,
  );
});

test('a buyer shows the seller what is on hold', async ({ people, world }) => {
  const { buyer } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  await button(page, /^Show the seller/).click();
  await expect(sheet(page)).toHaveAccessibleName('On hold for Riley Chen');
  await expect(sheet(page)).toContainText(/Booth\s*7\s*\$22/);
  await expect(sheet(page)).toContainText(/18 min left at Seventh Inning/);
  for (const width of [320, 390, 1_440]) {
    await resize(page, width);
    await check(page);
    await takePicture(page, 'show-hold');
  }
  await expect(sheet(page).getByRole('link', { name: 'Message seller' })).toBeVisible();
});

test('what is seen goes to the end, stays on this phone, and goes with the sign-out', async ({
  people,
  world,
}) => {
  const { buyer, showId } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  const sent = watchSent(page);
  await seen(page, '22').click();
  await expect(toGo(page)).toHaveText('5 booths to go');
  await expect(stops(page).first()).toContainText('Seventh Inning');
  await expect(stops(page).last()).toHaveText(/Booth 22\s*Northside Cards.*Seen.*Got it/);
  // The large one has the next clock, and its button is the solid one now.
  await expect(page.locator('main .button.main')).toHaveText(/^Show the seller/);
  for (const booth of ['31', '3']) await seen(page, booth).click();
  // By number, and not in the order of the taps.
  await expect(stops(page)).toHaveText([
    /Seventh/,
    /Second Row/,
    /Halfcourt/,
    /Lot 3/,
    /Northside/,
    /Ramsey/,
  ]);
  await expect(seen(page, '3')).toHaveAttribute('aria-pressed', 'true');
  await checkSizes(page, 'show-seen');

  await page.reload();
  await expect(toGo(page)).toHaveText('3 booths to go');
  await seen(page, '31').click(); // takes it back
  await expect(toGo(page)).toHaveText('4 booths to go');
  for (const booth of ['7', '14', '31', '214']) await seen(page, booth).click();
  await expect(toGo(page)).toHaveText('All seen');
  await expect(page.locator('.show-now')).toHaveCount(0);
  await check(page);
  await takePicture(page, 'show-all-seen');
  await resize(page, 1_440);
  await check(page);
  await takePicture(page, 'show-all-seen');
  await resize(page, 390);
  // Nobody but this phone knows it.
  expect(sent).toEqual([]);
  const kept = `u:${buyer.id}:show-marks`;
  expect(await findOnPhone(page, [kept])).toEqual([`localStorage ${kept}: ${kept}`]);
  await page.goto('/account');
  await button(page, /^Sign out$/).click();
  await expect(page.getByRole('link', { name: /^Sign in/ }).first()).toBeVisible();
  await expect.poll(() => findOnPhone(page, [kept, `"${showId}":{`])).toEqual([]);
});

test('a booth that is seen comes back when its seller makes an offer', async ({
  people,
  world,
}) => {
  const { buyer, hall, offers } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  await seen(page, '31').click();
  await expect(stops(page).last()).toContainText('Ramsey Row');
  await hall.ramsey.ask('POST /v1/offers/{offerId}/counter', {
    path: { offerId: offers.own },
    body: { amountCents: 24_000 },
  });
  await expect(toGo(page)).toHaveText('6 booths to go', SOON);
  const stop = stops(page).filter({ hasText: 'Ramsey Row' });
  await expect(stop).toContainText('$240 for you, ');
  await expect(button(stop, /^Accept \$240/)).toBeVisible();
});

test('"Got it" asks which one, and offers to take it off the lists. It is no purchase', async ({
  people,
  world,
}) => {
  const { buyer, items } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  const sent = watchSent(page);
  // One card that they watch.
  await seen(page, '14').click();
  await button(page, /^Got it ?, Booth 14/).click();
  await expect(sheet(page)).toHaveAccessibleName('Stop watching LeBron James?');
  await check(page);
  await takePicture(page, 'show-got-it');
  await button(sheet(page), 'Keep watching').click();
  const second = stops(page).filter({ hasText: 'Second Row Cards' });
  await expect(second).toContainText('Got it');
  await expect(button(second, /^Seen/)).toHaveCount(0);
  expect(sent).toEqual([]);
  // A tap on it takes it back, and the same question comes again.
  await button(second, /^Got it/).click();
  await button(second, /^Got it/).click();
  await button(sheet(page), 'Stop watching').click();
  await expect(page.getByRole('status').filter({ hasText: 'It is off your list.' })).toBeVisible();
  // Nothing of the list is there any more, and what they have done stays.
  await expect(second).toHaveText(/^\s*Booth 14\s*Second Row Cards\s*Got it/);

  // Two at one booth. One of them is on the want list.
  await seen(page, '31').click();
  await button(page, /^Got it ?, Booth 31/).click();
  await expect(sheet(page)).toHaveAccessibleName('Which one did you get?');
  await button(sheet(page), 'Victor Wembanyama, PSA 10').click();
  await expect(sheet(page)).toHaveAccessibleName('Take Victor Wembanyama off your want list?');
  await button(sheet(page), 'Take it off').click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'It is off your list.' })).toBeVisible();

  expect(sent.map((one) => one.replace(/[\da-f-]{36}/, '{id}'))).toEqual([
    'DELETE /v1/follows/{id}',
    'DELETE /v1/wants/{id}',
  ]);
  const { wants } = await buyer.ask('GET /v1/wants');
  expect(wants.map(({ title }) => title)).toEqual([expect.stringContaining('Bryce Young')]);
  const { follows } = await buyer.ask('GET /v1/follows/ids');
  expect(follows.map(({ itemId }) => itemId)).not.toContain(items.james);
  expect((await buyer.ask('GET /v1/sales', { query: { as: 'buyer' } })).sales).toEqual([]);
});

test('"Got it" that does not go out says so, and the check stays', async ({ people, world }) => {
  const { buyer } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  await seen(page, '14').click();
  await refuse(page, 'DELETE /v1/follows/{followId}', { status: 409, code: 'conflict', times: 9 });
  await button(page, /^Got it ?, Booth 14/).click();
  await button(sheet(page), 'Stop watching').click();
  const second = stops(page).filter({ hasText: 'Second Row Cards' });
  await expect(second.locator('.note')).toBeVisible();
  await expect(second).toContainText('Got it');
  await check(page);
});

test('14 shows booth 14 at once, with the own card first', async ({ people, world }) => {
  const { buyer, items } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  await expect(stops(page).first()).toBeVisible();
  const asked = watchAsked(page);
  await expect(field(page)).toHaveAttribute('inputmode', 'numeric');
  await field(page).click();
  await expect(field(page)).toBeFocused();
  // Everything but the field gives way, and the page has all booths until somebody types.
  await expect(menu(page)).toBeHidden();
  await expect(heading(page)).toHaveText('All booths');
  await expect(booths(page)).toHaveCount(6);
  await page.keyboard.type('14');
  await expect(heading(page)).toHaveText('Booth 14, Second Row Cards');
  await expect(field(page)).toBeFocused();
  const cards = page.locator('.show-cards > li');
  await expect(cards).toHaveCount(3);
  await expect(cards.first()).toHaveText(/^\$44LeBron JamesPSA 9On your list$/);
  await expect(cards.first().getByRole('link')).toHaveAttribute('href', `/items/${items.james}`);
  await expect(page.getByText('On your list')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'More booths with 14' })).toBeVisible();
  await expect(booths(page)).toHaveText([/^\s*Booth 214\s*Halfcourt Cards/]);
  // The 1 on the way to 14 has asked for nothing.
  expect(asked.filter((one) => one.startsWith('/v1/listings'))).toHaveLength(1);
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [390, 200],
  ] as const) {
    await resize(page, width);
    await largeText(page, text);
    await check(page);
    await takePicture(page, `show-find${text === 100 ? '' : '-200'}`);
  }
  await resize(page, 390);
  await largeText(page, 100);

  // Whoever compares a few booths does not type it again.
  await page.getByRole('link', { name: /^See all 3/ }).click();
  await expect(heading(page)).toHaveText('Booth 14');
  await page.goBack();
  await expect(field(page)).toHaveValue('14');
  await expect(heading(page)).toHaveText('Booth 14, Second Row Cards');
  await button(page, 'Cancel').click();
  await expect(heading(page)).toHaveText('Lakeport Card Show');
  await expect(field(page)).toHaveValue('');
  await expect(menu(page)).toBeVisible();
  // The key Enter opens the one that it is, and Escape ends it.
  await field(page).fill('214');
  await field(page).press('Enter');
  await expect(heading(page)).toHaveText('Booth 214');
  await button(page, /^Back$/).click();
  await field(page).press('Escape');
  await expect(heading(page)).toHaveText('Lakeport Card Show');
});

test('no digit gets lost while the app takes over the page of the web server', async ({
  people,
  world,
}) => {
  const { buyer, showId } = await addWalk(people, world);
  const page = await buyer.open('/health');
  const scripts = Promise.withResolvers<void>();
  const answers = Promise.withResolvers<void>();
  await page.context().route(/\/_next\/static\/.*\.js/, async (route) => {
    await scripts.promise;
    await route.continue();
  });
  await page.context().route(/\/v1\/shows(?:\/[\da-f-]{36})?(?:\?.*)?$/, async (route) => {
    await answers.promise;
    await route.continue();
  });
  // The web server has drawn the show for a stranger, with the field. Nothing of the app is there.
  await page.goto(`/shows/${showId}`, { waitUntil: 'commit' });
  await field(page).click();
  await page.keyboard.type('1');
  scripts.resolve();
  // Now the app has the page, and asks for the show.
  await expect(page.locator('.show.finding')).toBeAttached();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type('4');
  await expect(field(page)).toHaveValue('14');
  answers.resolve();
  await expect(heading(page)).toHaveText('Booth 14, Second Row Cards');
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('14');
});

test('what is typed and is not there, letters for a shop, and cards only after Enter', async ({
  people,
  world,
}) => {
  const { buyer, showId } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  await field(page).fill('15');
  await expect(page.getByText('No booth 15 here.')).toBeVisible();
  await expect(heading(page)).toHaveText('All booths');
  await expect(booths(page)).toHaveCount(6);
  await check(page);
  await field(page).fill('');

  // The same field with other keys, and it keeps the focus.
  await field(page).evaluate((one) => one.setAttribute('data-same', 'yes'));
  await button(page, 'Shop or card').click();
  await expect(field(page)).toHaveAttribute('inputmode', 'text');
  await expect(field(page)).toHaveAttribute('data-same', 'yes');
  await expect(field(page)).toBeFocused();
  const asked = watchAsked(page);
  await page.keyboard.type('row');
  await expect(booths(page)).toHaveText([/Second Row Cards/, /Ramsey Row/]);
  await expect(heading(page)).toHaveText('Booths with “row”');
  await check(page);
  await takePicture(page, 'show-find-letters');
  await field(page).fill('LeBron');
  await expect(page.getByText('No shop with “LeBron” here.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Search cards for “LeBron”' })).toBeVisible();
  expect(asked.filter((one) => one.startsWith('/v1/listings'))).toEqual([]);
  await field(page).press('Enter');
  await expect(page).toHaveURL(`/cards?q=LeBron&showId=${showId}`);
  await expect(page.getByRole('link', { name: /LeBron James/ })).toBeVisible();
});

test('on a computer the search above the page finds the booths, and goes on with the keys', async ({
  people,
  world,
}) => {
  const { buyer, showId } = await addWalk(people, world);
  const page = await buyer.open('/health');
  await resize(page, 1_440);
  await page.goto('/shows');
  await expect(stops(page).first()).toBeVisible();
  await search(page).fill('14');
  await expect(heading(page)).toHaveText('Booth 14, Second Row Cards');
  await expect(search(page)).toBeFocused();
  await expect(page.locator('.show-cards > li')).toHaveCount(3);
  await check(page);
  await takePicture(page, 'show-find');
  await search(page).press('Enter');
  await expect(page).toHaveURL(/\/booths\//);
  await page.goBack();
  await expect(search(page)).toHaveValue('14');
  await expect(heading(page)).toHaveText('Booth 14, Second Row Cards');
  await search(page).fill('');
  await expect(heading(page)).toHaveText('Lakeport Card Show');
  await search(page).fill('Bryce Young');
  await search(page).press('Enter');
  await expect(page).toHaveURL(`/cards?q=Bryce+Young&showId=${showId}`);
  await expect(page.getByRole('link', { name: /Bryce Young/ })).toHaveCount(2);
});

test('two shops at one booth are both there, and a number inside of 214-216 counts', async ({
  people,
  world,
}) => {
  const { buyer } = await addWalk(people, world);
  const page = await buyer.open('/health');
  await changeBooths(page, (all) =>
    all.map((one) =>
      one.tableNumber === '31'
        ? { ...one, tableNumber: '14' }
        : one.tableNumber === '214'
          ? { ...one, tableNumber: '214-216' }
          : one,
    ),
  );
  await page.goto('/shows');
  await field(page).fill('14');
  await expect(page.locator('.show-found :is(h1, h2)')).toHaveText([
    'Booth 14, Second Row Cards',
    'Booth 14, Ramsey Row',
  ]);
  await expect(page.locator('.show-found').nth(1).locator('.show-cards > li')).toHaveCount(2);
  await check(page);
  await field(page).fill('215');
  await expect(heading(page)).toHaveText('Booths 214-216, Halfcourt Cards');
});

test('the field stands right above the keys of an iPhone, which lie over the page', async ({
  people,
  world,
}) => {
  const { buyer } = await addWalk(people, world);
  const page = await buyer.open('/health');
  // There the window keeps its height, and only this says how much of it one can see.
  await page.addInitScript(() => {
    const view = Object.assign(new EventTarget(), { height: 508, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: view });
  });
  await page.goto('/shows');
  await field(page).click();
  const lowest = async () => {
    const box = await field(page).boundingBox();
    return (box?.y ?? 0) + (box?.height ?? 0);
  };
  await expect.poll(lowest).toBeLessThanOrEqual(508);
  expect(await lowest()).toBeGreaterThan(480);
  await field(page).fill('14');
  await expect(page.locator('.show-cards > li').first().getByText('On your list')).toBeVisible();
  await takePicture(page, 'show-find-keys');
  // The keys give way, and the field goes down.
  await page.evaluate(() => {
    Object.assign(window.visualViewport ?? {}, { height: innerHeight });
    window.visualViewport?.dispatchEvent(new Event('resize'));
  });
  await expect.poll(lowest).toBeGreaterThan(800);
});

test('the sign of a booth opens that booth, and no other code opens anything', async ({
  people,
  world,
}) => {
  const { buyer, showId, hall } = await addWalk(people, world);
  const elsewhere = await people.addSeller({ displayName: 'Elm Street Cards', table: null });
  const page = await buyer.open('/health');
  const camera = await holdCamera(page);
  await page.goto('/shows');
  const sent: string[] = [];
  page.context().on('request', (request) => sent.push(request.url()));
  await page.getByRole('link', { name: 'Scan a booth' }).click();
  await expect(page).toHaveURL(`/shows/${showId}/scan`);
  await expect(heading(page)).toHaveText('Scan a booth');
  await button(page, 'Open the camera').click();
  await check(page);
  await takePicture(page, 'show-scan');
  /** `frames`: none for one that opens a page, because the camera is given back at once. */
  const hold = async (text: string, frames?: number) => {
    const sign = code({ type: 'qrcode', text, x: 380, y: 5 });
    await camera.show(await pictureOf(slabInView(sign, 'code')), frames);
  };
  for (const text of [
    'WIFI:T:WPA;S:Hall;P:hidden-word;;',
    `https://hidden-word.example/sellers/${hall.second.handle}`,
  ]) {
    const since = (await camera.read()).length;
    await hold(text);
    await expect
      .poll(
        async () => (await camera.read()).slice(since).filter((one) => one.includes(text)).length,
      )
      .toBeGreaterThan(3);
    await expect(page).toHaveURL(`/shows/${showId}/scan`);
  }
  expect([await page.content(), ...sent].join(' ')).not.toContain('hidden-word');

  // A shop that is not here.
  await hold(`${world.appUrl}/sellers/${elsewhere.handle}`);
  await expect(page.getByText(`@${elsewhere.handle} has no booth at this show.`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'See the shop' })).toHaveAttribute(
    'href',
    `/sellers/${elsewhere.handle}`,
  );
  await check(page);
  await hold(`${world.appUrl}/sellers/${hall.second.handle}`, 0);
  await expect(heading(page)).toHaveText('Booth 14');
  await button(page, /^Back$/).click();
  await expect(page).toHaveURL('/shows');
});

test('signed out: all booths and what one does at the thumb, and a way to a list of their own', async ({
  people,
  page,
}) => {
  await addHall(people);
  const asked = watchAsked(page);
  await page.goto(FRESH);
  await expect(heading(page)).toHaveText('Lakeport Card Show');
  await expect(booths(page)).toHaveCount(4);
  await expect(page.getByRole('heading', { name: 'Your list' })).toHaveCount(0);
  await expect(page.locator('main .button.main')).toHaveCount(0);
  expect(asked.filter((one) => /mine|waiting|follows/.test(one))).toEqual([]);
  await checkSizes(page, 'show-out');
  await field(page).fill('7');
  await expect(heading(page)).toHaveText('Booth 7, Seventh Inning');
  await expect(page.getByText('No cards are at this booth yet.')).toBeVisible();
  await button(page, 'Cancel').click();
  await page.getByRole('link', { name: 'Sign in to make your list' }).click();
  await expect(page).toHaveURL('/sign-in?next=%2Fshows');
});

test('the day before a show: when and where, a reminder, who comes, and what of the list', async ({
  people,
  world,
}) => {
  const { buyer, showId } = await addWalk(people, world);
  const [first, second] = [hours(10 * 24, 10 * 24 + 8), hours(11 * 24, 11 * 24 + 6)];
  await world.query(
    `update app.shows set name = 'Fairview Card Show', venue = 'Fairview Hall', city = 'Fairview',
       starts_at = $2, ends_at = $3, days = $4 where id = $1`,
    [showId, first.opensAt, second.closesAt, JSON.stringify([first, second])],
  );
  const later = await people.addShow({
    name: 'Harbor Card Fair',
    city: 'Harbor City',
    startsAt: new Date(Date.now() + 40 * 24 * HOUR),
  });
  const page = await buyer.open('/shows');
  await expect(heading(page)).toHaveText('Fairview Card Show');
  const day = page.locator('.show-day');
  await expect(day).toContainText(
    /\w{3}, \w{3} \d+In 10 days, \d+:\d\d [AP]M to \d+:\d\d [AP]M\w{3}, \w{3} \d+, \d+:\d\d/,
  );
  await expect(day).toContainText('Fairview Hall, Fairview, TX');
  await expect(page.getByRole('heading', { name: 'Who’s coming' })).toBeVisible();
  await expect(booths(page)).toHaveCount(6);
  const plan = page.locator('.show-walk');
  await expect(plan.locator('.show-part')).toHaveText(/^From your list\d cards$/);
  await expect(button(plan, /^Seen/)).toHaveCount(0);
  await expect(page.locator('.show-now, .show-dock')).toHaveCount(0);
  await expect(page.locator('main .button.main')).toHaveCount(1);
  await expect(page.locator('.show-others')).toHaveText(
    /^After thatHarbor Card FairHarbor City, TX\w{3}, \w{3} \d+$/,
  );
  // A ring that is always there would say nothing, so a phone has a mark only while a show is on.
  await expect(menu(page).locator('.show-dot')).toHaveCount(0);
  await checkSizes(page, 'show-next');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Remind me' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('Fairview Card Show.ics');
  const file = await readFile(await download.path(), 'utf8');
  expect(file).toMatch(/^BEGIN:VCALENDAR\r\n/);
  expect(file.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  expect(file.replaceAll('\r\n ', '')).toContain(`URL:${world.appUrl}/shows/${showId}`);

  // The search of this page is the one for all cards, as on Home.
  await page.getByRole('searchbox', { name: 'Search cards' }).fill('Bryce');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/cards?q=Bryce');
  await page.goto(`/shows/${later}`);
  await expect(heading(page)).toHaveText('Harbor Card Fair');
  await expect(page.getByText('No seller has added a booth yet.')).toBeVisible();
  await expect(page.locator('.show-others h2')).toHaveText('Other shows');
});

test('an iPhone passes the reminder on, because it downloads nothing for an app on its home screen', async ({
  people,
}) => {
  await people.addShow({
    name: 'Fairview Card Show',
    startsAt: new Date(Date.now() + 30 * HOUR),
  });
  const page = await (await people.addPerson()).open('/health');
  await page.addInitScript(() => {
    const shared: string[] = [];
    Object.assign(window, { shared });
    Object.defineProperties(Navigator.prototype, {
      standalone: { value: true },
      canShare: { value: () => true },
      share: {
        value: async ({ files }: { files: File[] }) => {
          for (const one of files) shared.push(`${one.name} ${one.type} ${await one.text()}`);
        },
      },
    });
  });
  await page.goto('/shows');
  await page.getByRole('link', { name: 'Remind me' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { shared: string[] }).shared.join()))
    .toMatch(/^Fairview Card Show\.ics text\/calendar BEGIN:VCALENDAR/);
});

test('two shows at once: the phone asks once and keeps the answer', async ({ people, page }) => {
  await people.addShow({ name: 'Lakeport Card Show', city: 'Lakeport' });
  const second = await people.addShow({ name: 'Harbor Card Fair', city: 'Harbor City' });
  await people.addSeller({ displayName: 'Dockside Cards', table: '5', showId: second });
  await page.goto(FRESH);
  await expect(heading(page)).toHaveText('Which show are you at?');
  await expect(page.locator('.show-which li')).toHaveText([
    /^Lakeport Card ShowLakeport, open until \d+:\d\d [AP]M$/,
    /^Harbor Card FairHarbor City, open until \d+:\d\d [AP]M$/,
  ]);
  await checkSizes(page, 'show-two');
  await page.getByRole('link', { name: /^Harbor Card Fair/ }).click();
  await expect(page).toHaveURL(FRESH);
  await expect(heading(page)).toHaveText('Harbor Card Fair');
  await expect(heading(page)).toBeFocused();
  await expect(booths(page)).toHaveText([/Dockside Cards/]);
  await page.reload();
  await expect(heading(page)).toHaveText('Harbor Card Fair');
  // The other one is one tap away.
  await page
    .locator('.show-others')
    .getByRole('link', { name: /^Lakeport Card Show/ })
    .click();
  await expect(heading(page)).toHaveText('Lakeport Card Show');
  await menu(page).getByRole('link', { name: 'Show' }).click();
  await expect(page).toHaveURL('/shows');
  await expect(heading(page)).toHaveText('Lakeport Card Show');
});

test('the last hour, and the night between two days', async ({ people, world }) => {
  const { buyer, showId } = await addWalk(people, world);
  const page = await buyer.open('/health');
  let days = [hours(-6, 0.66)];
  await changeShows(page, (shows) =>
    shows.map((show) =>
      show.id === showId
        ? {
            ...show,
            days: days.map((day) => ({
              ...day,
              date: '2027-01-09',
              opens: '10:00',
              closes: '18:00',
            })),
          }
        : show,
    ),
  );
  await page.goto('/shows');
  await expect(page.getByText(/^Closes in (?:39|40) min$/)).toHaveCSS('font-weight', '600');
  await takePicture(page, 'show-last-hour');
  days = [hours(-12, -4), hours(8, 16)];
  await page.reload();
  await expect(page.getByText(/^Closed, opens .+ at 10:00 AM$/)).toBeVisible();
  await expect(page.locator('.show-open .ring')).toBeVisible();
  await expect(menu(page).locator('.show-dot.ring')).toBeVisible();
  // The list stays, for whoever plans the next day.
  await expect(stops(page)).toHaveCount(6);
  await check(page);
  await takePicture(page, 'show-night');
});

test('nothing of the list is here: all booths come up', async ({ people }) => {
  await addHall(people);
  const buyer = await people.addPerson();
  // They have a list. Whoever has none reads how to begin one (show-changes.spec.ts).
  const { id: itemId } = await people.addItem(await people.addSeller({ table: null }));
  await buyer.ask('POST /v1/follows', { body: { itemId } });
  const page = await buyer.open('/shows');
  await expect(page.getByText('Nothing from your list is here.')).toBeVisible();
  await expect(page.locator('.show-walk')).toHaveCount(0);
  await expect(booths(page).first()).toBeInViewport({ ratio: 1 });
  await checkSizes(page, 'show-nothing');
});

test('a request that fails says so in one line, and the rest of the page stays', async ({
  people,
  world,
}) => {
  const { buyer } = await addWalk(people, world);
  const page = await buyer.open('/health');
  await refuse(page, 'GET /v1/shows/{showId}/mine', { status: 500, times: 4 });
  await page.goto('/shows');
  await expect(booths(page)).toHaveCount(6);
  const again = button(page.locator('main'), 'Try again');
  await expect(again).toHaveCount(1);
  await check(page);
  await takePicture(page, 'show-failed');
  await expect(async () => {
    if (await again.isVisible()) await again.click();
    await expect(stops(page)).toHaveCount(6, { timeout: 2_000 });
  }).toPass();
  await expect(again).toHaveCount(0);

  // Without who is there the own list still leads the way.
  await refuse(page, 'GET /v1/shows/{showId}/booths', { status: 500, times: 50 });
  await page.reload();
  await expect(stops(page)).toHaveCount(6);
  await expect(button(page.locator('.show-all'), 'Try again')).toBeVisible();
});

test('without a connection the page stays as it was, and what this phone knows goes on', async ({
  people,
  world,
}) => {
  const { buyer } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  await expect(stops(page)).toHaveCount(6);
  await isThere(page);
  // The sheet comes a moment later than the page.
  await button(page, /^Accept \$80/).click();
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await cutConnection(page);
  await seen(page, '3').click();
  await expect(toGo(page)).toHaveText('5 booths to go');
  await button(page, /^Accept \$80/).click();
  await expect(button(sheet(page), /^Accept \$80/)).toBeDisabled(); // it says why
  await page.keyboard.press('Escape');
  await field(page).fill('22');
  await expect(heading(page)).toHaveText('Booth 22, Northside Cards');
  await button(page, 'Cancel').click();
  await expect(stops(page)).toHaveCount(6);
  await restoreConnection(page);
});

test('long names, long numbers, much money and many booths', async ({ people, world }) => {
  const { buyer, scene, hall } = await addWalk(people, world);
  await scene.watch(buyer, await scene.sell(hall.northside, 'mantle', 3_650_000, '2'));
  await world.query(`update app.booths set table_number = '214-216' where seller_id = $1`, [
    hall.northside.sellerId,
  ]);
  await world.query(`update app.booths set table_number = 'Lobby' where seller_id = $1`, [
    hall.seventh.sellerId,
  ]);
  await world.query(`update app.booths set table_number = null where seller_id = $1`, [
    hall.lot3.sellerId,
  ]);
  await world.query(`update app.users set display_name = $2 where id = any($1::uuid[])`, [
    [hall.northside.id, hall.seventh.id],
    'Midwest Vintage Sports Cards & Collectibles',
  ]);
  const page = await buyer.open('/health');
  await changeBooths(page, (all) => [
    ...all,
    ...Array.from({ length: 32 }, (_, index) => ({
      ...(all[0] as (typeof all)[number]),
      id: crypto.randomUUID(),
      tableNumber:
        index === 5 ? '1264, 1265, 1266, 1267' : index === 9 ? 'Ballroom B' : `${300 + index}`,
      seller: {
        handle: `s${index}`,
        displayName: index === 7 ? 'W'.repeat(50) : `Seller ${index}`,
      },
      itemCount: 1_234,
    })),
  ]);
  await page.goto('/shows');
  await expect(stops(page).first()).toContainText('214-216');
  await expect(stops(page).first()).toContainText('$36,500');
  await expect(stops(page).last()).toContainText('Booth not known yet');
  await expect(booths(page)).toHaveCount(38);
  await checkSizes(page, 'show-hard');
  await button(page, /^Show the seller/).click();
  await expect(sheet(page)).toContainText(/At\s*Lobby\s*\$22/);
  await check(page);
});

test('a phone says on every page that a show is on, and nothing when none is', async ({
  people,
  page,
}) => {
  const buyer = await people.addPerson();
  await people.addShow({ name: 'Lakeport Card Show' });
  const phone = await buyer.open('/watching');
  const entry = menu(phone).getByRole('link', { name: 'Show' });
  await expect(entry).toHaveAccessibleName('Show , one is on');
  await expect(entry.locator('.show-dot')).toBeVisible();
  // A stranger too. On a computer the show stands at the foot of the menu instead.
  await page.goto('/cards');
  await expect(menu(page).getByRole('link', { name: 'Show' })).toHaveAccessibleName(
    'Show , one is on',
  );
  await resize(page, 1_440);
  await expect(menu(page).locator('.show-foot')).toContainText('Lakeport Card Show');
  await expect(menu(page).getByRole('link', { name: 'Show', exact: true })).toBeVisible();
});

test.describe('while people can pay online', () => {
  test.use({ payments: 'on' });
  test('the walk is the same: at a booth nobody pays in the app', async ({ people, world }) => {
    const { buyer } = await addWalk(people, world, { ships: true });
    const page = await buyer.open('/shows');
    await expect(stops(page)).toHaveCount(6);
    await expect(stops(page).first()).toContainText('$80 for you');
    await expect(page.locator('main .button.main')).toHaveCount(1);
    await button(page, /^Accept \$80/).click();
    await expect(sheet(page)).toContainText('You pay at Booth 22.');
    await page.keyboard.press('Escape');
    await checkSizes(page, 'show-paid');
  });
});
