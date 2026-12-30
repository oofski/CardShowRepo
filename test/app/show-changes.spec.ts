import { randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import { addHall, createScene } from './home-scene.ts';
import { check, expect as hasty, type Person, refuse, takePicture, test } from './person.ts';
import { addWalk } from './show-scene.ts';

// What the page of a show says when something runs out, ends or changes while somebody walks through it (D79).
test.describe.configure({ timeout: 170_000 });
test.use({ onlyOwnShows: true });

const expect = hasty.configure({ timeout: 15_000 });
/** The page looks every ten seconds while something runs at a booth. */
const SOON = { timeout: 25_000 };
/** And once a minute at the own list, for what is no news. */
const IN_A_MINUTE = { timeout: 80_000 };

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const sheet = (page: Page) => page.getByRole('dialog');
const button = (page: Page | Locator, name: RegExp | string) => page.getByRole('button', { name });
const stops = (page: Page) => page.locator('.show-now > li, .show-then > li');
const stopAt = (page: Page, shop: string) => stops(page).filter({ hasText: shop });
const cards = (page: Page) => page.locator('.show-cards > li');
const solid = (page: Page) => page.locator('main .button.main');
const field = (page: Page) =>
  page.getByRole('textbox', { name: /^(?:Booth number|Shop or card)$/ });
const search = (page: Page) => page.getByRole('searchbox', { name: 'Find a booth, shop or card' });
const seen = (page: Page, booth: string) =>
  button(page, new RegExp(String.raw`^Seen ?, Booth ${booth},`));
const boxOf = async (part: Locator) => {
  const box = await part.boundingBox();
  if (box === null) throw new Error('It is not on the page');
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
};

async function resize(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
}
const isQuiet = (page: Page) => page.waitForLoadState('networkidle');
async function largeText(page: Page, percent: number): Promise<void> {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
  }, percent);
}
const markSold = (seller: Person, itemId: string, priceCents: number, showId: string) =>
  seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId },
    body: { clientId: randomUUID(), priceCents, showId },
  });

// ---- A booth that somebody has found by its number ----

test('whoever types a number reads the same as in the list: the price for them, the time, and what to do', async ({
  people,
  world,
}) => {
  const { buyer, offers } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  await expect(stops(page).first()).toContainText('$80 for you');
  await field(page).fill('22');
  await expect(heading(page)).toHaveText('Booth 22, Northside Cards');
  await expect(cards(page)).toHaveText([
    /^\s*\$80 for you\s*Bryce Young\s*PSA 10\s*6 min left\s*Accept \$80, Bryce Young$/,
  ]);
  await expect(page.locator('main')).not.toContainText('$85');
  await expect(solid(page)).toHaveCount(1);
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [768, 100],
    [390, 200],
  ] as const) {
    await resize(page, width);
    await largeText(page, text);
    await check(page);
    await takePicture(page, `show-find-22${text === 100 ? '' : '-200'}`);
  }
  await largeText(page, 100);
  await resize(page, 390);
  await field(page).fill('7');
  await expect(heading(page)).toHaveText('Booth 7, Seventh Inning');
  // They neither watch it nor look for it, and it is on hold for them all the same.
  await expect(cards(page)).toHaveText([
    /^\s*\$22\s*Rui Hachimura\s*PSA 8\s*On hold for you, 18 min left\s*Show the seller, Rui Hachimura$/,
  ]);
  await check(page);
  await takePicture(page, 'show-find-7');
  await button(page, /^Show the seller/).click();
  await expect(sheet(page)).toHaveAccessibleName('On hold for Riley Chen');
  await expect(sheet(page)).toContainText(/Booth\s*7\s*\$22/);
  await page.keyboard.press('Escape');
  // Their own offer waits for the seller, and leads to it.
  await field(page).fill('31');
  await expect(cards(page).first()).toHaveText(/^\$250James HardenPSA 10You offered \$225$/);
  await expect(cards(page).first().getByRole('link')).toHaveAttribute(
    'href',
    `/deals/offers/${offers.own}`,
  );
  await expect(cards(page).nth(1)).toHaveText(/Victor WembanyamaPSA 10On your list$/);

  // On a computer the card stands like the others, with the button below it.
  await resize(page, 1_440);
  for (const [booth, says] of [
    ['22', /^\s*\$80 for you\s*Bryce Young\s*PSA 10\s*6 min left\s*Accept \$80/],
    ['7', /On hold for you, 1[78] min left\s*Show the seller/],
  ] as const) {
    await search(page).fill(booth);
    await expect(cards(page)).toHaveText([says]);
    await check(page);
    await takePicture(page, `show-find-${booth}`);
  }
  // The yes asks first here too, and then the card is on hold at this booth.
  await search(page).fill('22');
  await button(page, /^Accept \$80/).click();
  await expect(sheet(page)).toHaveAccessibleName('Accept $80?');
  await button(sheet(page), /^Accept/).click();
  await expect(sheet(page)).toBeHidden();
  await expect(cards(page)).toHaveText([/^\s*\$80\s*Bryce Young.*On hold for you, 30 min left/]);
});

test('a card that somebody else has on hold says so when its booth is found', async ({
  people,
  world,
  page,
}) => {
  const { hall, showId } = await addWalk(people, world);
  const other = await people.addPerson();
  const scene = createScene(world);
  const free = await scene.sell(hall.seventh, 'morrell', 1_200, null);
  // The API gives the newest first, and the free one comes first all the same.
  const taken = await scene.sell(hall.seventh, 'harden', 6_000, '9');
  const { id } = await scene.offer(other, taken, 55);
  await scene.accept(hall.seventh, id);
  await page.goto(`/shows/${showId}?from=mail`);
  await field(page).fill('7');
  await expect(cards(page)).toHaveText([
    /^\$12John MorrellRaw$/,
    /^\$(?:60|24).*On hold$/,
    /^\$(?:60|24).*On hold$/,
  ]);
  await expect(cards(page).first().getByRole('link')).toHaveAttribute('href', `/items/${free}`);
  await check(page);
  await takePicture(page, 'show-find-taken');
});

// ---- The list while nothing of this person runs ----

test('a card that somebody else has bought, and another price, are no news: the page looks by itself', async ({
  people,
  world,
}) => {
  const scene = createScene(world, { isOwn: true });
  const hall = await addHall(people);
  const buyer = await people.addPerson({ displayName: 'Riley Chen' });
  const james = await scene.sell(hall.second, 'james', 4_400, '9');
  const young = await scene.sell(hall.northside, 'young', 8_800, '10');
  await scene.watch(buyer, james);
  const { card } = await buyer.ask('GET /v1/listings/{itemId}', { path: { itemId: young } });
  await buyer.ask('POST /v1/wants', {
    body: { cardId: card?.id, copy: 'slab', grader: 'PSA', grade: '10', maxPriceCents: 9_000 },
  });
  const page = await buyer.open('/shows');
  await expect(stops(page)).toHaveText([/LeBron James.*\$44/s, /Bryce Young.*\$88/s]);
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.endsWith('/mine')) asked.push(pathname);
  });
  await markSold(hall.northside, young, 8_800, hall.showId);
  await scene.change(hall.second, james, 6_000);

  // Whoever types the number sees at once how it is there now.
  await field(page).fill('14');
  await expect(cards(page)).toHaveText([/^\$60LeBron JamesPSA 9On your list$/]);
  await field(page).fill('22');
  await expect(heading(page)).toHaveText('Booth 22, Northside Cards');
  await expect(page.getByText('No card is left at this booth.')).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  await expect(page.locator('.show.finding .shapes')).toHaveCount(0); // and nobody waits for more
  await button(page, 'Cancel').click();
  // And nobody is sent across the hall for a card that is gone.
  await expect(stops(page)).toHaveText([/LeBron James.*\$60/s], IN_A_MINUTE);
  expect(asked.length).toBeLessThanOrEqual(2);
});

// ---- What a buyer holds up ----

for (const [path, how] of [
  ['/shows', 'the seller lets it go'],
  ['/shows', 'its time runs out'],
  ['/home', 'the seller lets it go'],
] as const) {
  test(`${path}, ${how}: nobody holds up a proof of a hold that is over`, async ({
    people,
    world,
  }) => {
    const { buyer, hall, offers } = await addWalk(people, world);
    const isLate = how === 'its time runs out';
    if (isLate) {
      await world.query(
        `update app.reservations set expires_at = now() + interval '30 seconds' where offer_id = $1`,
        [offers.held],
      );
    }
    const page = await buyer.open(path);
    await button(page, /^Show the seller/).click();
    await expect(sheet(page)).toHaveAccessibleName('On hold for Riley Chen');
    if (!isLate) {
      const { hold } = await hall.seventh.ask('GET /v1/offers/{offerId}', {
        path: { offerId: offers.held },
      });
      await hall.seventh.ask('POST /v1/reservations/{reservationId}/cancel', {
        path: { reservationId: hold?.id ?? '' },
      });
    }
    await expect(sheet(page)).toHaveAccessibleName('The hold is over', { timeout: 60_000 });
    // Not a word any more that a seller could take for true.
    await expect(sheet(page)).not.toContainText(/On hold for|\$22|\bleft\b|Booth/);
    await expect(sheet(page)).toContainText(
      isLate ? /The time ran out\.|The hold is over\./ : 'The seller ended the hold.',
    );
    await expect(sheet(page).getByRole('link', { name: 'See the offer' })).toHaveAttribute(
      'href',
      `/deals/offers/${offers.held}`,
    );
    await check(page);
    await takePicture(page, isLate ? 'show-hold-late' : 'show-hold-released');
    await page.keyboard.press('Escape');
    // The list behind it says the same.
    await expect(button(page, /^Show the seller/)).toHaveCount(0);
    await expect(stopAt(page, 'Seventh Inning')).toHaveCount(0);
  });
}

// ---- Seen, and got it ----

test('what still runs at a booth that is seen stays in its line, and a tap opens it', async ({
  people,
  world,
}) => {
  const { buyer, hall, scene } = await addWalk(people, world);
  const itemId = await scene.sell(hall.seventh, 'james', 9_000, '9');
  await scene.watch(buyer, itemId);
  const page = await buyer.open('/shows');
  for (const booth of ['22', '7']) await seen(page, booth).click();
  const [northside, seventh] = [stopAt(page, 'Northside Cards'), stopAt(page, 'Seventh Inning')];
  await expect(northside).toHaveText(
    /^\s*Booth 22\s*Northside Cards\s*Seen.*Got it.*Bryce Young: \$80 for you, 6 min left$/,
  );
  await expect(seventh).toHaveText(/Rui Hachimura: On hold for you, 18 min left$/);
  for (const width of [320, 390, 1_440]) {
    await resize(page, width);
    await check(page);
    await seventh.scrollIntoViewIfNeeded();
    await takePicture(page, 'show-seen-runs');
  }
  await resize(page, 390);
  await button(northside, /\$80 for you/).click();
  await expect(sheet(page)).toHaveAccessibleName('Accept $80?');
  await page.keyboard.press('Escape');
  await button(seventh, /On hold for you/).click();
  await expect(sheet(page)).toHaveAccessibleName('On hold for Riley Chen');
  await page.keyboard.press('Escape');

  // The other card there is on hold for them now, too. They have a heart on it, and the list does not say that of a hold.
  const { id } = await scene.offer(buyer, itemId, 85);
  await scene.accept(hall.seventh, id);
  await expect(seventh).toHaveText(/LeBron JamesPSA 9On hold for you, (?:30|29) min left/, SOON);
  await seen(page, '7').click();
  await expect(button(seventh, /min left$/)).toHaveText([
    /^Rui Hachimura: On hold for you/,
    /^LeBron James: On hold for you/,
  ]);
  await check(page);
  await button(seventh, /^Got it/).click();
  await button(sheet(page), 'LeBron James, PSA 9, $85').click();
  await expect(sheet(page)).toHaveAccessibleName('Stop watching LeBron James?');
  await button(sheet(page), 'Stop watching').click();
  await expect(page.getByRole('status').filter({ hasText: 'It is off your list.' })).toBeVisible();
  // The other one still waits for them.
  await expect(button(seventh, /min left$/)).toHaveText([/Rui Hachimura: On hold for you/]);
  const { follows } = await buyer.ask('GET /v1/follows/ids');
  expect(follows.map((one) => one.itemId)).not.toContain(itemId);
});

test('two copies in the same grade differ by their price, and no answer is the likely one', async ({
  people,
  world,
}) => {
  const { buyer, hall, scene, offers } = await addWalk(people, world);
  const second = await scene.sell(hall.second, 'james', 6_500, '9');
  await scene.watch(buyer, second);
  const alike = await scene.sell(hall.seventh, 'morrell', 900, null);
  await scene.watch(buyer, alike);
  const page = await buyer.open('/shows');
  await seen(page, '14').click();
  await button(page, /^Got it ?, Booth 14/).click();
  await expect(sheet(page)).toHaveAccessibleName('Which one did you get?');
  const answers = await sheet(page).locator('.stack button').allTextContents();
  expect(answers.toSorted()).toEqual(['LeBron James, PSA 9, $44', 'LeBron James, PSA 9, $65']);
  await expect(sheet(page).locator('.button.main')).toHaveCount(0);
  await check(page);
  await takePicture(page, 'show-which');
  await button(sheet(page), /\$65$/).click();
  await button(sheet(page), 'Stop watching').click();
  await expect(page.getByRole('status').filter({ hasText: 'It is off your list.' })).toBeVisible();
  const { follows } = await buyer.ask('GET /v1/follows/ids');
  expect(follows.map(({ itemId }) => itemId)).not.toContain(second);

  // A card that is on no list has the name that it has in the list, and the price that they have agreed on.
  await seen(page, '7').click();
  await button(page, /^Got it ?, Booth 7/).click();
  await expect(sheet(page).locator('.stack button')).toHaveText([
    'Rui Hachimura, PSA 8, $22',
    'John Morrell, Raw, $9',
  ]);
  await button(sheet(page), /^Rui/).click();
  // It is on no list, so there is no other question. Its clock is gone, and the offer is as it was.
  await expect(sheet(page)).toHaveCount(0);
  await expect(button(stopAt(page, 'Seventh Inning'), /min left$/)).toHaveCount(0);
  const { status } = await buyer.ask('GET /v1/offers/{offerId}', {
    path: { offerId: offers.held },
  });
  expect(status).toBe('accepted');
});

test('"Show the seller" and "Seen" stand beside each other, below the card', async ({
  people,
  world,
}) => {
  const { buyer } = await addWalk(people, world);
  const page = await buyer.open('/shows');
  await seen(page, '22').click();
  const next = page.locator('.show-now');
  await expect(next).toContainText('Seventh Inning');
  for (const width of [320, 360, 390]) {
    await resize(page, width);
    const show = await boxOf(button(next, /^Show the seller/));
    const done = await boxOf(button(next, /^Seen/));
    expect(Math.abs(show.y - done.y), `${width}`).toBeLessThanOrEqual(1);
    expect(show.y).toBeGreaterThanOrEqual((await boxOf(next.locator('.show-photo'))).bottom);
    await takePicture(page, 'show-next-hold');
  }
});

// ---- What did not come, and who has no list ----

test('a list without their offers says what can be wrong in it, and stays while it is asked again', async ({
  people,
  world,
}) => {
  const { buyer } = await addWalk(people, world);
  const page = await buyer.open('/health');
  await refuse(page, 'GET /v1/me/waiting', { status: 500, times: 200 });
  await page.goto('/shows');
  const note = page.locator('main .note');
  await expect(note).toHaveText(
    /^Your offers did not load, so prices can be different\.\s*Try again$/,
    { timeout: 40_000 },
  );
  await expect(stopAt(page, 'Northside Cards')).toContainText('$85');
  await check(page);
  await takePicture(page, 'show-without-offers');
  // It asks again by itself every ten seconds, and nothing of the page goes away for that.
  await page.evaluate(() => {
    const lost: string[] = [];
    Object.assign(window, { lost });
    new MutationObserver(() => {
      if (document.querySelector('.show-now > li') === null) lost.push('the list');
      if (document.querySelector('main .note') === null) lost.push('the note');
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.waitForRequest(/\/me\/waiting$/, SOON);
  await page.waitForTimeout(12_000);
  expect(await page.evaluate(() => (window as unknown as { lost: string[] }).lost)).toEqual([]);
  // What is on hold comes with the list, and it counts.
  await button(page, /^Show the seller/).click();
  await expect(sheet(page)).toHaveAccessibleName('On hold for Riley Chen');
  await page.keyboard.press('Escape');

  // Whoever types a number reads it too.
  await field(page).fill('22');
  await expect(cards(page)).toHaveText([/^\$85Bryce YoungPSA 10On your list$/]);
  await expect(note).toHaveText(/^Your offers did not load/);
  await button(page, 'Cancel').click();

  await page.context().unrouteAll({ behavior: 'ignoreErrors' });
  await button(note, 'Try again').click();
  await expect(stops(page).first()).toContainText('$80 for you', SOON);
  await expect(note).toHaveCount(0);
});

test('whoever has no list yet reads how to begin one, before the show and while it is on', async ({
  people,
  world,
}) => {
  const { showId, second } = await addHall(people);
  const scene = createScene(world);
  const james = await scene.sell(second, 'james', 4_400, '9');
  const buyer = await people.addPerson();
  // The heart of a shop or of a show is no card.
  await buyer.ask('POST /v1/follows', { body: { showId } });
  const page = await buyer.open('/shows');
  await expect(page.getByText('Tap a heart on a card to see its booth here.')).toBeVisible();
  await expect(page.getByText('Nothing from your list is here.')).toHaveCount(0);
  for (const width of [320, 390, 1_440]) {
    await resize(page, width);
    await check(page);
    await takePicture(page, 'show-new');
  }
  await resize(page, 390);
  // Their want list is a page of its own, and both ask for it in another way.
  await menu(page).getByRole('link', { name: 'Watching' }).click();
  await page.getByRole('link', { name: 'Want list' }).click();
  await expect(page).toHaveURL(/tab=wants/);
  await isQuiet(page);
  await menu(page).getByRole('link', { name: 'Show' }).click();
  await expect(page.getByText('Tap a heart on a card to see its booth here.')).toBeVisible();
  await menu(page).getByRole('link', { name: 'Watching' }).click();
  await page.getByRole('link', { name: 'Want list' }).click();
  await isQuiet(page);
  await expect(page.locator('main .note.bad')).toHaveCount(0);
  await menu(page).getByRole('link', { name: 'Show' }).click();

  await button(page, 'Tell us which one').click();
  await expect(sheet(page)).toHaveAccessibleName('Tell me when one is for sale');
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'See all cards' }).click();
  await page.getByRole('button', { name: /^Follow LeBron James/ }).click();
  await page.goBack();
  await expect(stops(page)).toHaveText([/Booth 14\s*Second Row Cards.*LeBron James/s]);

  const next = await people.addShow({
    name: 'Fairview Card Show',
    startsAt: new Date(Date.now() + 40 * 60 * 60_000),
  });
  const other = await (await people.addPerson()).open(`/shows/${next}`);
  await expect(heading(other)).toHaveText('Fairview Card Show');
  await expect(other.getByText('Tap a heart on a card to see its booth here.')).toBeVisible();
  await check(other);
  await takePicture(other, 'show-new-before');
  // Somebody has a list, and only who comes is new for them.
  await scene.watch(buyer, james);
  await page.goto(`/shows/${next}`);
  await expect(heading(page)).toHaveText('Fairview Card Show');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Tap a heart on a card')).toHaveCount(0);
});

// ---- The frame ----

test('the arrow back stands at the left, and beside it whose page it is', async ({
  people,
  browser,
  world,
}) => {
  const { buyer, showId } = await addWalk(people, world);
  const person = await buyer.open(`/shows/${showId}`);
  const phone = await browser.newContext();
  const stranger = await phone.newPage();
  // Whoever comes with a printed link, and the page as the web server has drawn it.
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const drawn = await plain.newPage();
  for (const page of [stranger, drawn]) await page.goto(`${world.appUrl}/shows/${showId}`);
  for (const page of [person, stranger, drawn]) {
    const back = page.getByLabel('Back', { exact: true });
    for (const width of [320, 390]) {
      await resize(page, width);
      await expect(back).toBeVisible();
      const [arrow, logo] = [await boxOf(back), await boxOf(page.locator('.phone-top .logo'))];
      expect(arrow.x).toBeLessThanOrEqual(10);
      expect(logo.x).toBeGreaterThanOrEqual(arrow.right - 1);
      expect(logo.right).toBeLessThan(width / 2 + 30);
      expect(Math.abs(logo.y + logo.height / 2 - (arrow.y + arrow.height / 2))).toBeLessThan(3);
      const end = await boxOf(page.locator('.top-end'));
      expect(Math.round(end.right)).toBeGreaterThanOrEqual(width - 16);
      expect(end.y).toBeLessThan(arrow.bottom); // all of it on one line
    }
  }
  await check(person);
  await takePicture(person, 'show-one');
  await takePicture(stranger, 'show-one-out');
  await takePicture(drawn, 'show-one-drawn');
  await person.getByLabel('Back', { exact: true }).click();
  await expect(person).toHaveURL('/shows');
  await phone.close();
  await plain.close();
});

test('when the last show is over the menu says nothing about one any more', async ({ people }) => {
  const now = Date.now();
  await people.addShow({
    name: 'Short Card Show',
    startsAt: new Date(now - 60 * 60_000),
    endsAt: new Date(now + 40_000),
  });
  const buyer = await people.addPerson();
  const [page, watching] = [await buyer.open('/shows'), await buyer.open('/watching')];
  const mark = (one: Page) => menu(one).locator('.show-dot');
  for (const one of [page, watching]) await expect(mark(one)).toBeVisible();
  for (const one of [page, watching]) {
    await expect(mark(one)).toHaveCount(0, { timeout: 60_000 });
    await expect(menu(one).getByRole('link', { name: 'Show' })).toHaveAccessibleName('Show');
  }
});

test('the field keeps its words whole: with letters, while somebody types, and twice as large', async ({
  people,
}) => {
  await addHall(people);
  const page = await (await people.addPerson()).open('/shows');
  await expect(field(page)).toBeVisible();
  const look = () =>
    page.locator('.show-field .search').evaluate((ground) => {
      const input = ground.querySelector('input');
      const words = ground.querySelector('.show-letters');
      if (!input || !words) throw new Error('No field');
      const { font, paddingLeft } = getComputedStyle(input);
      const canvas = document.createElement('canvas').getContext('2d');
      if (canvas) canvas.font = font;
      const [outside, inside] = [ground.getBoundingClientRect(), words.getBoundingClientRect()];
      const range = document.createRange();
      range.selectNodeContents(words);
      return {
        missing: Math.max(
          0,
          (canvas?.measureText(input.placeholder).width ?? 0) -
            (input.getBoundingClientRect().width - 2 - Number.parseFloat(paddingLeft)),
        ),
        lines: new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size,
        isInside:
          inside.top >= outside.top - 1 &&
          inside.bottom <= outside.bottom + 1 &&
          inside.right <= outside.right + 1,
      };
    });
  const whole = { lines: 1, isInside: true };
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [390, 150],
    [390, 200],
    [320, 200],
  ] as const) {
    await resize(page, width);
    await largeText(page, text);
    const found = await look();
    expect(found, `${width} px, ${text}%`).toMatchObject(whole);
    // On the smallest phone with the largest letters no row is as wide as these two words.
    if (text < 200 || width > 320) expect(found.missing, `${width} px, ${text}%`).toBe(0);
    await check(page);
    await takePicture(page, `show-field-${text}`);
  }
  await largeText(page, 100);
  await resize(page, 390);
  await field(page).click();
  expect(await look()).toEqual({ missing: 0, ...whole });
  await button(page, 'Shop or card').click();
  await expect(button(page, 'Number')).toBeVisible();
  expect(await look()).toEqual({ missing: 0, ...whole });
  await takePicture(page, 'show-field-letters');
  await button(page, 'Number').click();
  await expect(field(page)).toHaveAttribute('inputmode', 'numeric');
  for (const [width, text] of [
    [320, 100],
    [390, 200],
  ] as const) {
    await resize(page, width);
    await largeText(page, text);
    expect(await look(), `${width} px, ${text}%`).toMatchObject(whole);
    await check(page);
    await takePicture(page, `show-field-typing-${text}`);
  }
});

test.describe('while people can pay online', () => {
  test.use({ payments: 'on' });
  test('an offer that runs online stands below the price of the booth, and leads to the offer', async ({
    people,
    world,
  }) => {
    const buyer = await people.addBuyer();
    const { hall, scene } = await addWalk(people, world, { ships: true, buyer });
    const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
    const itemId = await scene.sell(hall.second, 'mantle', 8_500, '9', { ships: true });
    await scene.watch(buyer, itemId);
    const first = await buyer.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId },
      body: {
        channel: 'online',
        amountCents: 7_500,
        shippingPaidBy: 'seller',
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    const page = await buyer.open('/shows');
    const line = stopAt(page, 'Second Row Cards').locator('.show-item').first();
    await expect(line).toHaveText(/^Mickey MantlePSA 9You offered \$75 online\$85$/);
    const { id } = await hall.second.ask('POST /v1/offers/{offerId}/counter', {
      path: { offerId: first.id },
      body: { amountCents: 8_000, shippingPaidBy: 'seller' },
    });
    await expect(line).toHaveText(/^Mickey MantlePSA 9They ask \$80 online\$85$/, SOON);
    await expect(line.getByRole('link')).toHaveAttribute('href', `/deals/offers/${id}`);
    // At the booth it costs what it costs there, so nothing can be accepted here.
    await expect(button(line, /Accept/)).toHaveCount(0);
    for (const booth of ['22', '7', '3']) await seen(page, booth).click();
    const next = page.locator('.show-now');
    await expect(next).toContainText('Mickey Mantle, PSA 9');
    await expect(next.getByRole('link', { name: 'They ask $80 online' })).toHaveAttribute(
      'href',
      `/deals/offers/${id}`,
    );
    for (const width of [390, 1_440]) {
      await resize(page, width);
      await check(page);
      await takePicture(page, 'show-online');
    }
    await resize(page, 390);
    await field(page).fill('14');
    await expect(cards(page).first()).toHaveText(/^\$85Mickey MantlePSA 9They ask \$80 online$/);
  });
});
