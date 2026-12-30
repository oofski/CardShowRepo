import type { Locator, Page } from '@playwright/test';

import { holdCamera, labelInView, pictureOf } from '../../apps/web/test/capture-camera.ts';
import { createScene } from './home-scene.ts';
import {
  check,
  cutConnection,
  expect as hasty,
  type Person,
  refuse,
  restoreConnection,
  takePicture,
  test,
  type World,
} from './person.ts';
import {
  addSales,
  bidFor,
  type Booth,
  busyBooth,
  daysAgo,
  WEEK,
  wantThese,
} from './seller-home-scene.ts';

// Home of somebody who sells and has a shop (D81). What it works out by itself: apps/web/test/shop-day.test.ts. The money
// of today: apps/api/test/sold-lately.test.ts.
test.describe.configure({ timeout: 150_000 });

const expect = hasty.configure({ timeout: 15_000 });
/** The page looks for offers every 30 seconds, and for sales of a colleague every minute. */
const SOON = { timeout: 45_000 };

const main = (page: Page) => page.getByRole('main');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const sheet = (page: Page) => page.getByRole('dialog');
const button = (page: Page | Locator, name: RegExp | string) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const today = (page: Page) => page.locator('.desk-today');
const offers = (page: Page) => page.locator('.desk-offer');
const have = (page: Page) => page.locator('.desk-have li');
const week = (page: Page) => page.locator('.desk-day');
const fact = (page: Page, name: string) =>
  page.locator('.desk-stock div').filter({ hasText: name }).locator('dd');
const solid = (page: Page) => main(page).locator('.button.main');
const says = (page: Page, text: string) =>
  expect(page.getByRole('status').filter({ hasText: text })).toBeVisible();

const isDrawn = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
async function isThere(page: Page): Promise<void> {
  await expect(page.locator('.shapes')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
}
const SIZES = [
  [320, 700, 100],
  [390, 844, 100],
  [390, 664, 100],
  [768, 1_024, 100],
  [1_024, 768, 100],
  [1_280, 800, 100],
  [1_440, 900, 100],
  [320, 700, 200],
  [390, 844, 200],
  [768, 1_024, 200],
  [1_280, 800, 200],
  [1_440, 900, 200],
] as const;
const placeOf = async (one: Locator) =>
  (await one.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
/** Words that lie over other words or over a photo. */
const overlaps = (page: Page) =>
  page.locator('.desk').evaluate((desk) => {
    const things: { from: Node; name: string; box: DOMRect }[] = [];
    const words = document.createTreeWalker(desk, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = words.nextNode(); node !== null; node = words.nextNode()) {
      const name = (node.textContent ?? '').trim();
      const around = node.parentElement;
      // Words for a screen reader are one pixel large.
      if (name === '' || around === null || around.closest('.sr, .desk-head') !== null) continue;
      if (around.getBoundingClientRect().width <= 1) continue;
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) things.push({ from: node, name, box });
    }
    for (const photo of desk.querySelectorAll('.desk-stand')) {
      things.push({ from: photo, name: 'a photo', box: photo.getBoundingClientRect() });
    }
    // The box of a line is higher than its letters.
    const isOver = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.35 * Math.min(a.height, b.height);
    return things.flatMap((a, index) =>
      things
        .slice(index + 1)
        .filter((b) => a.from !== b.from && isOver(a.box, b.box))
        .map((b) => `${a.name} / ${b.name}`),
    );
  });
/** On every width that the page has a form for, and with letters twice as large. */
async function checkSizes(page: Page, name: string): Promise<void> {
  for (const [width, height, percent] of SIZES) {
    await test.step(`${width} x ${height}, ${percent}%`, async () => {
      await page.setViewportSize({ width, height });
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`;
      }, percent);
      await isDrawn(page);
      await isThere(page);
      // One thing to do. Everything else is quieter.
      await expect(solid(page)).toHaveCount(1);
      expect(await overlaps(page)).toEqual([]);
      await check(page);
      await page.evaluate(() => scrollTo(0, 0));
      await takePicture(page, `${name}-${height}${percent === 100 ? '' : `-${percent}`}`);
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await isDrawn(page);
}
/** At the show of this seller, whatever else is on at the same time. */
async function openHome({ seller }: Pick<Booth, 'seller'>): Promise<Page> {
  const page = await seller.open('/health');
  await page.evaluate(
    (id) => localStorage.setItem('phone:show', JSON.stringify(id)),
    seller.showId,
  );
  await page.goto('/home');
  return page;
}
const setPlan = (world: World, seller: Person, plan: string) =>
  world.query('update app.seller_accounts set plan = $2 where id = $1', [seller.sellerId, plan]);
const isKept = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');

test('a busy day in one look: the money of today, the offers by their end, and the week', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  await addSales(world, booth.seller, WEEK);
  const page = await openHome(booth);
  await expect(heading(page)).toHaveText('3 offers waiting');
  await expect(page).toHaveTitle('Home · Dealt Cards');
  await isThere(page);
  const home = menu(page).getByRole('link', { name: 'Home' });
  await expect(home).toHaveAttribute('aria-current', 'page');
  await expect(menu(page).getByRole('link', { name: 'Deals' })).toHaveAccessibleName(
    'Deals , 3 for you',
  );

  await expect(today(page).getByRole('heading')).toHaveText('Booth 214');
  await expect(today(page)).toContainText(/Lakeport Card Show, open until \d+:\d\d [AP]M/);
  await expect(today(page).locator('.desk-money')).toHaveText('$1,240');
  await expect(today(page)).toContainText('9 cards sold today');
  await expect(offers(page)).toHaveText([
    /5 min left.*Bryce Young.*PSA 10.*Offer.*\$80.*You ask.*\$88.*From.*Sam Field/s,
    /1[12] min left.*LeBron James.*PSA 9.*\$40.*\$45.*Maya Patel/s,
    /2[89] min left.*James Harden.*PSA 10.*\$215.*\$240.*Jordan Lee/s,
  ]);
  await expect(page.locator('.desk-sum')).toHaveText('$4,815');
  await expect(week(page)).toHaveCount(7);
  await expect(week(page).last()).toHaveText('$1,240Today');
  // The day without a sale has nothing in its place, and says so to whoever cannot see that.
  await expect(week(page).nth(2)).toContainText('nothing');
  await expect(week(page).nth(2).locator('i')).toHaveCount(0);
  await expect(fact(page, 'Cards for sale')).toHaveText('4');
  await expect(fact(page, 'Total asking price')).toHaveText('$398');

  // The first offer can be answered without scrolling, and what a thumb presses all day is above the bar.
  const thumb = page.locator('.desk-thumb');
  const last = await placeOf(button(page, /^Decline , Bryce Young/));
  const pressed = await placeOf(thumb);
  expect(last.y + last.height).toBeLessThanOrEqual(pressed.y);
  expect(pressed.y + pressed.height).toBeLessThanOrEqual((await placeOf(menu(page))).y + 1);
  await expect(button(page.locator('.desk-thumb'), 'Sold at booth')).toBeInViewport({ ratio: 1 });
  // Nothing about what nobody can do now, and nothing about cost before somebody asks for it.
  await expect(main(page)).not.toContainText(/\bbid|ship|online|last sale|profit today|cost/i);
  await checkSizes(page, 'seller-home');

  // On a computer all of the first row is in the first view.
  await page.setViewportSize({ width: 1_440, height: 900 });
  await isDrawn(page);
  for (const name of [/^Decline , James Harden/, 'Sold at booth']) {
    await expect(button(page, name)).toBeInViewport({ ratio: 1 });
  }
  await expect(page.locator('.desk-thumb')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open inventory' })).toBeInViewport({ ratio: 1 });

  // As high as the page of a browser on many phones: the first offer can still be accepted without scrolling.
  await page.setViewportSize({ width: 390, height: 664 });
  await isDrawn(page);
  const yes = await placeOf(button(page, /^Accept \$80 , Bryce Young/));
  expect(yes.y + yes.height).toBeLessThanOrEqual((await placeOf(page.locator('.desk-thumb'))).y);
});

test('what one sees first is asked first', async ({ people, world }) => {
  const booth = await busyBooth(people, world);
  const page = await booth.seller.open('/health');
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname, search } = new URL(request.url());
    if (request.method() === 'GET' && pathname.startsWith('/v1/')) asked.push(pathname + search);
  });
  await page.goto('/home');
  await expect(offers(page)).toHaveCount(3);
  await isThere(page);
  const at = (path: string) => asked.findIndex((one) => one.startsWith(path));
  const wanted = at('/v1/cards/wanted');
  expect(at('/v1/seller/sold-lately')).toBeGreaterThanOrEqual(0);
  expect(at('/v1/seller/sold-lately')).toBeLessThan(wanted);
  expect(asked.findIndex((one) => /^\/v1\/deals\?.*as=seller/.test(one))).toBeLessThan(wanted);
  // Nobody asks for the profit before somebody wants to see it, and nothing of the page of a buyer.
  expect(asked.filter((one) => /pnl|me\/waiting|\/follows\?/.test(one))).toEqual([]);
});

test('accept, another price and no: each asks first, and the page knows the answer at once', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  const { seller, items } = booth;
  const page = await openHome(booth);
  await button(page, /^Accept \$80 , Bryce Young/).click();
  await expect(sheet(page)).toHaveAccessibleName('Accept $80?');
  await expect(sheet(page)).toContainText('The card is held for Sam Field for 30 minutes.');
  await expect(sheet(page)).toContainText('They pay at your booth. Other offers for it end.');
  await check(page);
  await takePicture(page, 'seller-home-accept');
  await page.keyboard.press('Escape');
  await expect(offers(page)).toHaveCount(3); // one tap is no yes
  await expect(button(page, /^Accept \$80 , Bryce Young/)).toBeFocused();

  await button(page, /^Accept \$80 , Bryce Young/).click();
  await button(sheet(page), 'Accept $80').click();
  await says(page, 'You agreed on $80.');
  await expect(heading(page)).toHaveText('2 offers waiting');
  await expect(offers(page).filter({ hasText: 'Bryce Young' })).toHaveCount(0);
  const quiet = page.getByRole('link', { name: '1 on hold' });
  await expect(quiet).toHaveAttribute('href', '/deals');
  const [young] = await seller
    .ask('GET /v1/deals', { query: { tab: 'pending', as: 'seller' } })
    .then(({ deals }) => deals.filter(({ itemId }) => itemId === items.young));
  expect(young).toMatchObject({ status: 'accepted', hold: { isActive: true } });

  await button(page, /^Counter , LeBron James/).click();
  await expect(sheet(page)).toHaveAccessibleName('Another price');
  await sheet(page).getByLabel('You ask for').fill('42');
  await check(page);
  await button(sheet(page), /^Send/).click();
  await expect(sheet(page)).toBeHidden();
  await expect(heading(page)).toHaveText('1 offer waiting');
  await expect(page.getByRole('link', { name: '1 on hold, waiting on 1 answer' })).toBeVisible();

  await button(page, /^Decline , James Harden/).click();
  await expect(sheet(page)).toHaveAccessibleName('Decline $215?');
  await button(sheet(page), 'Not now').click();
  await expect(offers(page)).toHaveCount(1);
  await button(page, /^Decline , James Harden/).click();
  await button(sheet(page), 'Decline').click();
  await says(page, 'You said no.');
  // Nobody waits any more, so the page is about what this shop has.
  await expect(heading(page)).toHaveText('4 cards for sale');
  await expect(heading(page)).toBeFocused();
  await expect(menu(page).getByRole('link', { name: 'Deals' })).toHaveAccessibleName('Deals');
});

test('one offer stands beside its card, and more than three lead to all of them', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  const { scene, seller, items, buyers, offers: made } = booth;
  for (const { id: offerId } of [made.maya, made.jordan]) {
    await seller.ask('POST /v1/offers/{offerId}/decline', { path: { offerId } });
  }
  const page = await openHome(booth);
  await expect(heading(page)).toHaveText('1 offer waiting');
  await expect(page.getByRole('link', { name: 'See all' })).toHaveCount(0);
  await checkSizes(page, 'seller-home-one-offer');

  for (const buyer of [buyers.maya, buyers.jordan]) {
    await scene.offer(buyer, items.hachimura, 20);
    await scene.offer(buyer, items.young, 60);
  }
  await page.reload();
  await expect(heading(page)).toHaveText('5 offers waiting');
  await expect(offers(page)).toHaveCount(3);
  await expect(offers(page).first()).toContainText('Bryce Young'); // it ends first
  await expect(page.getByRole('link', { name: 'See all' })).toHaveAttribute('href', '/deals');
});

test('an offer that is gone cannot be accepted, and a new one comes by itself', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  const { scene, buyers, items, offers: made } = booth;
  const page = await openHome(booth);
  await button(page, /^Accept \$80 , Bryce Young/).click();
  await buyers.sam.ask('POST /v1/offers/{offerId}/withdraw', { path: { offerId: made.sam.id } });
  // Either the page has heard of it by now, or the API says it to whoever taps.
  await expect(async () => {
    const yes = button(sheet(page), 'Accept $80');
    if (await yes.isEnabled()) await yes.click({ timeout: 1_000 });
    await expect(sheet(page)).toContainText('This offer has changed.', { timeout: 2_000 });
  }).toPass(SOON);
  await expect(button(sheet(page), 'Accept $80')).toBeDisabled();
  await expect(sheet(page).getByRole('link', { name: 'See what happened' })).toHaveAttribute(
    'href',
    `/deals/offers/${made.sam.id}`,
  );
  await page.keyboard.press('Escape');
  await expect(heading(page)).toHaveText('2 offers waiting', SOON);

  await scene.offer(buyers.sam, items.hachimura, 21);
  await expect(heading(page)).toHaveText('3 offers waiting', SOON);
  await expect(offers(page).filter({ hasText: 'Rui Hachimura' })).toContainText('$21');
});

test('sold at the booth: first which card, then what was paid, and the money of today grows', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  const { scene, seller, items, offers: made } = booth;
  await scene.accept(seller, made.sam.id);
  const page = await openHome(booth);
  await expect(today(page)).toContainText('Nothing sold today');
  await expect(today(page)).toContainText('When you sell a card in person, tap Sold at booth.');
  await button(page, 'Sold at booth').click();
  await expect(sheet(page)).toHaveAccessibleName('Which card did you sell?');
  // Whoever has a card on hold comes to the booth and pays, so that one is the first.
  const rows = sheet(page).getByRole('listitem');
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText('Bryce Young');
  await expect(rows.first()).toContainText('On hold for Sam Field, $80');
  await check(page);
  await takePicture(page, 'seller-home-find');
  await sheet(page).getByLabel('Search your cards').fill('hachi 8');
  await expect(rows).toHaveCount(1);
  await sheet(page).getByLabel('Search your cards').fill('nobody has this');
  await expect(sheet(page)).toContainText('No card fits. Try fewer words.');
  await sheet(page).getByLabel('Search your cards').fill('hachi');
  await rows.getByRole('button').click();
  await expect(sheet(page)).toHaveAccessibleName('Sold');
  await sheet(page).getByLabel('Sold for').fill('22');
  await button(sheet(page), /^Yes, sold for \$22/).click();
  await says(page, 'Sold for $22.');
  await expect(sheet(page)).toBeHidden();
  await expect(today(page).locator('.desk-money')).toHaveText('$22');
  await expect(today(page)).toContainText('1 card sold today');
  await expect(fact(page, 'Cards for sale')).toHaveText('3');

  // The one on hold: the sheet knows for whom, and what the two have agreed on.
  await button(page, 'Sold at booth').click();
  await rows.first().getByRole('button').click();
  await expect(sheet(page).getByLabel('Sam Field')).toBeChecked();
  await button(sheet(page), /^Yes, sold for \$80/).click();
  await expect(today(page).locator('.desk-money')).toHaveText('$102');
  await expect(page.getByRole('link', { name: /on hold/ })).toHaveCount(0);
  const { sales } = await seller.ask('GET /v1/sales', { query: { as: 'seller' } });
  expect(new Map(sales.map(({ item, priceCents }) => [item.id, priceCents]))).toEqual(
    new Map([
      [items.hachimura, 2_200],
      [items.young, 8_000],
    ]),
  );
});

test('the slab in front of the camera says which card it is, and one that this shop does not have', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const slab = { grader: 'PSA' as const, certNumber: '41852963', grade: '10' };
  const { player } = await people.addItem(seller, { slab });
  const page = await seller.open('/health');
  const camera = await holdCamera(page);
  await page.goto('/home');
  await expect(heading(page)).toHaveText('1 card for sale');
  await button(page, 'Sold at booth').click();
  await button(sheet(page), 'Scan the slab').click();
  await expect(sheet(page)).toContainText('Hold the code of the slab in the frame.');
  await camera.show(await pictureOf(labelInView('52963074')), 0);
  await expect(sheet(page)).toContainText(/(PSA )?52963074 is not in your inventory\./);
  await check(page);
  await camera.show(await pictureOf(labelInView('41852963')), 0); // the other one does not lie there any more
  await button(sheet(page), 'Scan the slab').click();
  await expect(sheet(page)).toHaveAccessibleName('Sold');
  await expect(sheet(page)).toContainText(player);
  await expect(sheet(page).getByLabel('Sold for')).toHaveValue('420');
});

test('without a camera the search is back by itself, and one line says why', async ({ people }) => {
  const seller = await people.addSeller();
  const { player } = await people.addItem(seller);
  const page = await seller.open('/home');
  await expect(heading(page)).toHaveText('1 card for sale');
  await button(page, 'Sold at booth').click();
  await button(sheet(page), 'Scan the slab').click(); // no computer of these tests has a camera
  await expect(sheet(page)).toContainText('We cannot find a camera here.');
  await expect(sheet(page)).not.toContainText('Hold the code');
  await expect(button(sheet(page), 'Try again')).toHaveCount(0);
  await expect(sheet(page).getByLabel('Search your cards')).toBeVisible();
  await expect(sheet(page).getByRole('listitem')).toContainText(player);
  await expect(button(sheet(page), 'Scan the slab')).toBeVisible();
  await check(page);
});

test('without a connection a card is sold all the same, and the page says what is not sent yet', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  await addSales(world, booth.seller, [[0, 100]]);
  const page = await openHome(booth);
  await expect(today(page).locator('.desk-money')).toHaveText('$100');
  await isThere(page);
  await isKept(page);
  await cutConnection(page);
  await page.reload();
  // The cards and the booth are on this phone. Nobody says what was sold when nobody knows it.
  await expect(today(page).getByRole('heading')).toHaveText('Booth 214');
  await expect(heading(page)).toHaveText('4 cards for sale');
  await expect(today(page)).not.toContainText(/Nothing sold|\$/);
  await expect(main(page).getByText(/^No connection/)).toHaveCount(1);
  await check(page);
  await takePicture(page, 'seller-home-offline');
  await button(page, 'Sold at booth').click();
  await sheet(page).getByLabel('Search your cards').fill('hachi');
  await expect(sheet(page).getByRole('listitem')).toHaveCount(1);
  await sheet(page).getByRole('listitem').getByRole('button').click();
  await button(sheet(page), /^Yes, sold for \$25/).click();
  await says(page, 'Saved on this phone.');
  await expect(page.getByRole('link', { name: '1 sale not sent yet' })).toHaveAttribute(
    'href',
    '/waiting',
  );
  await expect(heading(page)).toHaveText('3 cards for sale');
  await restoreConnection(page);
  await expect(today(page).locator('.desk-money')).toHaveText('$125', SOON);
  await expect(page.getByRole('link', { name: /not sent yet/ })).toHaveCount(0);
  await expect(heading(page)).toHaveText('3 offers waiting', SOON);
});

test('the profit is only for the owner, only after a tap, and not for a buyer who looks on', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  const { seller } = booth;
  await addSales(world, seller, [
    [0, 100, 60],
    [0, 40, 50],
    [0, 20],
    [1, 500, 100],
  ]);
  const staff = await people.addStaff(seller);
  const theirs = await staff.open('/home');
  await expect(today(theirs).locator('.desk-money')).toHaveText('$160');
  await expect(button(theirs, /profit/i)).toHaveCount(0);

  // The report belongs to a larger plan, as on the page Money. While nobody can buy one, a button would lead nowhere.
  const page = await openHome(booth);
  await expect(today(page)).toContainText('3 cards sold today');
  await isThere(page);
  await expect(button(page, /profit/i)).toHaveCount(0);
  await setPlan(world, seller, 'team');
  await page.reload();
  await expect(today(page)).toContainText('3 cards sold today');
  await expect(today(page)).not.toContainText('Profit today');
  await button(page, 'Show profit').click();
  await expect(today(page)).toContainText('Profit today $30');
  await expect(today(page)).toContainText('1 card has no cost and is not counted.');
  await check(page);
  await takePicture(page, 'seller-home-profit');
  await button(page, 'Hide profit').click();
  await expect(today(page)).not.toContainText('Profit today');
  await button(page, 'Show profit').click();
  await menu(page).getByRole('link', { name: 'Inventory' }).click();
  await expect(heading(page)).toHaveText('Inventory'); // before that Home never went away
  await page.goBack();
  await expect(button(page, 'Show profit')).toBeVisible(); // it is gone with the page
});

test('the profit is always the one of the money beside it, also when a colleague sells meanwhile', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  const { seller } = booth;
  await setPlan(world, seller, 'team');
  await addSales(world, seller, [[0, 100, 60]]);
  const page = await seller.open('/health');
  await page.clock.install();
  await page.goto('/home');
  const money = today(page).locator('.desk-money');
  const profit = today(page).locator('.desk-profit');
  await expect(money).toHaveText('$100');
  // The report is newer than the money, so the page asks for the money again, and the clock stands still.
  await addSales(world, seller, [[0, 50, 20]]);
  await button(page, 'Show profit').click();
  await expect(profit).toContainText('Profit today $70');
  await expect(money).toHaveText('$150');
  // The money is newer than the report. At no moment one of them stands beside the other one of before.
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(globalThis, { seen });
    const note = () => {
      const [sum, rest] = ['.desk-money', '.desk-profit'].map(
        (one) => document.querySelector(one)?.textContent,
      );
      if (rest && rest !== 'One moment.') seen.push(`${sum} ${rest}`);
    };
    new MutationObserver(note).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  await addSales(world, seller, [[0, 900, 100]]);
  await page.clock.fastForward(70_000);
  await expect(money).toHaveText('$1,050', SOON);
  await expect(profit).toContainText('Profit today $870');
  const seen = await page.evaluate(() => (globalThis as unknown as { seen: string[] }).seen);
  expect(
    new Set(seen).difference(new Set(['$150 Profit today $70', '$1,050 Profit today $870'])),
  ).toEqual(new Set());
});

test('you have what people want: how many is a step, and an offer that waits leads', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  const { seller, items } = booth;
  const { young, james, harden, hachimura } = items;
  const page = await openHome(booth);
  await expect(offers(page)).toHaveCount(3);
  await isThere(page);
  await expect(have(page)).toHaveCount(0); // too few people look for any
  await wantThese(page, seller, [
    [young, 30],
    [james, 20],
    [hachimura, 15],
    [harden, 50],
  ]);
  await page.goto('/home');
  await expect(have(page)).toHaveCount(3);
  await expect(have(page)).toHaveText([
    /James Harden.*PSA 10.*Wanted by.*50\+.*You ask.*\$240.*Offer \$215 waiting/s,
    /Bryce Young.*PSA 10.*30\+.*\$88.*Offer \$80 waiting/s,
    /LeBron James.*PSA 9.*20\+.*\$45.*Offer \$40 waiting/s,
  ]);
  await button(page, 'See all').click();
  await expect(have(page)).toHaveCount(4);
  await expect(have(page).last()).toContainText('See the market');
  await expect(main(page)).not.toContainText(/\bbid|sell for/i);
  await checkSizes(page, 'seller-home-wanted');
  // Lists stand in two columns from a small computer on, as the offers do.
  await page.setViewportSize({ width: 1_024, height: 768 });
  await isDrawn(page);
  const [left, right, below] = [
    await placeOf(have(page).nth(0)),
    await placeOf(have(page).nth(1)),
    await placeOf(have(page).nth(2)),
  ];
  expect(right.y).toBe(left.y);
  expect(right.x).toBeGreaterThan(left.x + left.width);
  expect(below).toMatchObject({ x: left.x });
  await page.setViewportSize({ width: 390, height: 844 });
  await isDrawn(page);

  await button(have(page).nth(1), /^Offer \$80 waiting/).click();
  await expect(sheet(page)).toHaveAccessibleName('Accept $80?');
  await expect(sheet(page)).toContainText('Bryce Young');
  await page.keyboard.press('Escape');
  await have(page).last().getByRole('link', { name: 'See the market , Rui Hachimura' }).click();
  await expect(page).toHaveURL(/\/cards\/[\w-]+\?grader=PSA&grade=8$/);
});

test('the quiet day: one card alone, the way to a booth, and how more cards come in', async ({
  people,
  world,
}) => {
  const scene = createScene(world);
  const seller = await people.addSeller({ table: null });
  const itemId = await scene.sell(seller, 'morrell', 20_000, null);
  const page = await seller.open('/home');
  await expect(heading(page)).toHaveText('1 card for sale');
  await isThere(page);
  await expect(today(page).getByRole('heading')).toHaveText('Nothing sold today');
  const one = page.locator('.desk-only');
  await expect(one).toContainText(/John Morrell.*1888 Allen & Ginter.*Raw.*\$200/s);
  await expect(one).toContainText('Add your booth so buyers can find it.');
  await expect(one.getByRole('link', { name: 'Add my booth' })).toHaveAttribute(
    'href',
    '/seller/tables',
  );
  await expect(page.locator('.desk-more')).toContainText(
    /Take a picture.*Scan a slab.*Add a list/s,
  );
  // A part without data is not there: no week, no sum, no list of what people want.
  await expect(page.locator('.desk-week, .desk-stock, .desk-have')).toHaveCount(0);
  await checkSizes(page, 'seller-home-quiet');

  await button(page, 'Change my price').click();
  await sheet(page).getByLabel('My price').fill('180');
  await button(sheet(page), 'Save').click();
  await says(page, 'Your price is $180 now.');
  await expect(one).toContainText('$180');
  expect(await seller.ask('GET /v1/items/{itemId}', { path: { itemId } })).toMatchObject({
    priceCents: 18_000,
  });
});

test('a card on hold says for whom, for how much and how long, and is free again when that is over', async ({
  people,
  world,
}) => {
  const scene = createScene(world);
  const seller = await people.addSeller({ table: '7' });
  const itemId = await scene.sell(seller, 'morrell', 20_000, null);
  const sam = await people.addPerson({ displayName: 'Sam Field' });
  const { id: offerId } = await scene.offer(sam, itemId, 150);
  const page = await openHome({ seller });
  await button(page, /^Accept \$150 , John Morrell/).click();
  await button(sheet(page), 'Accept $150').click();
  await says(page, 'You agreed on $150.');
  await expect(heading(page)).toHaveText('1 card on hold');
  const one = page.locator('.desk-only');
  const whom = one.getByText(/^For Sam Field at \$150, (30|29) min left$/);
  await expect(whom).toBeInViewport({ ratio: 1 });
  await expect(one.locator('.price-page')).toHaveText('$150');
  await expect(one.getByRole('link', { name: 'Open the offer' })).toHaveAttribute(
    'href',
    `/deals/offers/${offerId}`,
  );
  // It is not to be had, its price cannot be changed, and the line about the rest does not say it once more.
  await expect(one).not.toContainText(/\$200|for sale|find it|booth/i);
  await expect(button(page, 'Change my price')).toHaveCount(0);
  await expect(page.locator('.desk-quiet')).toHaveCount(0);
  await checkSizes(page, 'seller-home-hold');

  // Beside others: where the price stands there is no price that nobody can have. The copy on this phone is some minutes old.
  await scene.sell(seller, 'james', 4_500, '9');
  const other = await openHome({ seller });
  await expect(heading(other)).toHaveText('2 cards for sale');
  const row = other.locator('.desk-own li');
  await expect(row.filter({ hasText: 'John Morrell' })).toContainText('On hold');
  await expect(row.filter({ hasText: 'John Morrell' })).not.toContainText('$');
  await expect(row.filter({ hasText: 'LeBron James' })).toContainText('$45');
  await expect(other.getByRole('link', { name: '1 on hold' })).toBeVisible();
  await check(other);

  const { hold } = await seller.ask('GET /v1/offers/{offerId}', { path: { offerId } });
  await seller.ask('POST /v1/reservations/{reservationId}/cancel', {
    path: { reservationId: hold?.id ?? '' },
  });
  await expect(row.filter({ hasText: 'John Morrell' })).toContainText('$200', SOON);
  await expect(other.getByRole('link', { name: '1 on hold' })).toHaveCount(0);
});

test('the last card is sold: the money of today comes first, and nobody is told to add a first one', async ({
  people,
  world,
}) => {
  const scene = createScene(world);
  const seller = await people.addSeller({ table: '7' });
  await scene.sell(seller, 'morrell', 20_000, null);
  const page = await openHome({ seller });
  await expect(heading(page)).toHaveText('1 card for sale');
  await page.evaluate(() => {
    const titles: string[] = [];
    Object.assign(globalThis, { titles });
    const note = () => titles.push(document.querySelector('h1')?.textContent ?? '');
    new MutationObserver(note).observe(document.body, { childList: true, subtree: true });
  });
  await button(page, 'Sold at booth').click();
  await sheet(page).getByRole('listitem').getByRole('button').click();
  await button(sheet(page), /^Yes, sold for \$200/).click();
  await says(page, 'Sold for $200.');
  await expect(heading(page)).toHaveText('All sold');
  await expect(today(page).locator('.desk-money')).toHaveText('$200');
  // Not for a moment, while the sum is on its way.
  const titles = await page.evaluate(() => (globalThis as unknown as { titles: string[] }).titles);
  expect(titles).not.toContain('Add your first card');
  const money = await placeOf(today(page).locator('.desk-money'));
  expect(money.y).toBeLessThan((await placeOf(heading(page))).y);
  await expect(page.getByRole('heading', { name: /^Add/ })).toHaveCount(0); // the ways stand once
  await expect(page.getByRole('link', { name: 'Take a picture' })).toBeVisible();
  // There is nothing left to sell, so the way to the next card is the one thing to do.
  await expect(solid(page)).toHaveText('Add a card');
  await checkSizes(page, 'seller-home-all-sold');
  await button(page, 'Sold at booth').click();
  await expect(sheet(page)).toContainText('You have no cards to sell right now.');
  await page.keyboard.press('Escape');

  // A week later the money is not what the page is about, and it was not a first card then either.
  await world.query(
    `update app.sales set sold_at = now() - interval '9 days' where seller_id = $1`,
    [seller.sellerId],
  );
  const later = await seller.open('/home'); // another phone, which knows nothing of the sale
  await expect(heading(later)).toHaveText('Add more cards');
  await expect(solid(later)).toHaveText('Add a card');
  await check(later);
});

test('the last card is sold without a connection', async ({ people, world }) => {
  const scene = createScene(world);
  const seller = await people.addSeller({ table: '7' });
  await scene.sell(seller, 'morrell', 20_000, null);
  const page = await openHome({ seller });
  await expect(heading(page)).toHaveText('1 card for sale');
  await isThere(page);
  await isKept(page);
  await cutConnection(page);
  await button(page, 'Sold at booth').click();
  await sheet(page).getByRole('listitem').getByRole('button').click();
  await button(sheet(page), /^Yes, sold for \$200/).click();
  await says(page, 'Saved on this phone.');
  await expect(heading(page)).toHaveText('All sold');
  await expect(main(page)).not.toContainText(/0 cards|first card/);
  await expect(page.getByRole('link', { name: '1 sale not sent yet' })).toBeVisible();
  await button(page, 'Sold at booth').click();
  await expect(sheet(page)).toContainText('You have no cards to sell right now.');
});

test('two cards and no booth: the way to a booth stands with its reason', async ({
  people,
  world,
}) => {
  const scene = createScene(world);
  const seller = await people.addSeller({ table: null });
  await scene.sell(seller, 'morrell', 20_000, null);
  await scene.sell(seller, 'james', 4_500, '9');
  const page = await seller.open('/home');
  await expect(heading(page)).toHaveText('2 cards for sale');
  await isThere(page);
  const why = page.getByText('Add your booth so buyers can find them.');
  const add = page.getByRole('link', { name: 'Add my booth' });
  for (const [width, height] of [
    [390, 844],
    [1_024, 768],
    [1_440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await isDrawn(page);
    const [text, press] = [await placeOf(why), await placeOf(add)];
    // Below it, or in one line with it.
    expect(press.y - (text.y + text.height)).toBeLessThanOrEqual(16);
    expect(press.y + press.height).toBeGreaterThan(text.y);
    expect(press.x - (text.x + text.width)).toBeLessThanOrEqual(32);
  }
  await checkSizes(page, 'seller-home-no-booth');
});

test('a shop without a card: the way to the first one is the one thing to do', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: null });
  const page = await seller.open('/home');
  await expect(heading(page)).toHaveText('Add your first card');
  await expect(solid(page)).toHaveText('Add a card');
  await checkSizes(page, 'seller-home-empty');
  await button(page, 'Sold at booth').click();
  await expect(sheet(page)).toContainText('You have no cards to sell right now.');
  await page.keyboard.press('Escape');
  await solid(page).click();
  await expect(page).toHaveURL('/sell');
  await menu(page).getByRole('link', { name: 'Home' }).click();
  await expect(page).toHaveURL('/home');
});

test('cards that nobody can buy yet are counted, and a booth of a later show is there too', async ({
  people,
}) => {
  const startsAt = new Date(Date.now() + 9 * 86_400_000);
  const showId = await people.addShow({ name: 'Winter Show', startsAt });
  const seller = await people.addSeller({ table: '7', showId });
  await people.addItem(seller, { visibility: 'private' });
  await people.addItem(seller, { visibility: 'teaser' });
  const page = await seller.open('/home');
  await expect(heading(page)).toHaveText('No cards for sale');
  await expect(main(page)).toContainText('You have 2 cards that buyers cannot buy yet.');
  await expect(today(page).getByRole('heading')).toHaveText('Booth 7');
  await expect(today(page)).toContainText(/Winter Show, \w{3}, \w{3} \d+/);
  await check(page);
});

test('a request that fails says so in one line, and the rest of the page stays', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  await addSales(world, booth.seller, [[1, 300]]);
  const page = await booth.seller.open('/health');
  await refuse(page, 'GET /v1/seller/sold-lately', {
    status: 500,
    code: 'internal_error',
    times: 9,
  });
  await page.goto('/home');
  await expect(heading(page)).toHaveText('3 offers waiting');
  await expect(main(page).getByRole('alert')).toHaveCount(1);
  await expect(today(page).getByRole('heading')).toHaveText('Booth 214');
  await expect(today(page)).not.toContainText(/Nothing sold|\$/);
  await expect(fact(page, 'Cards for sale')).toHaveText('4');
  await check(page);

  // A phone that has the cards already. The offers are asked for with them.
  const other = await booth.seller.open('/inventory');
  await expect(main(other).getByRole('listitem')).toHaveCount(4);
  await other.waitForLoadState('networkidle');
  await refuse(other, 'GET /v1/deals', { status: 500, code: 'internal_error', times: 99 });
  await other.goto('/home');
  await expect(heading(other)).toHaveText('4 cards for sale');
  await expect(main(other).getByRole('alert')).toHaveCount(1);
  await expect(other.locator('.desk-sum')).toHaveText('$300');

  // Without a booth and without the money there is nothing to say about today, so there is no heading either.
  const nowhere = await people.addSeller({ table: null });
  await people.addItem(nowhere);
  const third = await nowhere.open('/health');
  await refuse(third, 'GET /v1/seller/sold-lately', {
    status: 500,
    code: 'internal_error',
    times: 99,
  });
  await third.goto('/home');
  await expect(heading(third)).toHaveText('1 card for sale');
  await expect(main(third).getByRole('alert')).toHaveCount(1);
  await expect(main(third).getByRole('heading', { name: 'Today' })).toHaveCount(0);
  // And no room where nothing is.
  const alert = await placeOf(main(third).getByRole('alert'));
  expect((await placeOf(heading(third))).y - alert.y - alert.height).toBeLessThanOrEqual(48);
  await third.setViewportSize({ width: 1_440, height: 900 });
  await expect(button(third, 'Sold at booth')).toBeVisible();
  await expect(main(third).getByRole('heading', { name: 'Today' })).toHaveCount(0);
  await check(third);
});

test('nothing moves under a thumb when the money comes after the offers', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  const accept = /^Accept \$80 , Bryce Young/;
  for (const sales of [[], [[2, 300]], [[0, 90]]] as const) {
    await addSales(world, booth.seller, sales);
    const page = await booth.seller.open('/health');
    let bring = () => {};
    const isAsked = new Promise<void>((resolve) => {
      bring = resolve;
    });
    await page.context().route('**/v1/seller/sold-lately?*', async (route) => {
      await isAsked;
      await route.continue();
    });
    await page.goto('/home');
    await expect(button(page, accept)).toBeVisible();
    await isDrawn(page);
    const before = await placeOf(button(page, accept));
    bring();
    await expect(today(page)).toContainText(sales[0]?.[0] === 0 ? '$90' : 'Nothing sold today');
    await isDrawn(page);
    const after = await placeOf(button(page, accept));
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
    await page.context().close();
  }
});

test('a sale of a colleague shows by itself', async ({ people, world }) => {
  const booth = await busyBooth(people, world);
  const page = await booth.seller.open('/health');
  await page.clock.install();
  await page.goto('/home');
  await expect(today(page)).toContainText('Nothing sold today');
  await addSales(world, booth.seller, [[0, 90]]);
  await page.clock.fastForward(70_000);
  await expect(today(page).locator('.desk-money')).toHaveText('$90', SOON);
});

test('a buyer has their Home as before, and the switch of sides changes the page in its place', async ({
  people,
  world,
}) => {
  const scene = createScene(world);
  const seller = await people.addSeller({ table: '214' });
  await scene.sell(seller, 'james', 4_500, '9');
  const page = await seller.open('/home');
  await expect(heading(page)).toHaveText('1 card for sale');
  const chip = page.getByRole('button', { name: /: switch between buying and/ });
  await chip.click();
  await button(sheet(page), /^I buy/).click();
  await expect(chip).toHaveText('Buyer');
  await expect(page).toHaveURL('/home');
  await expect(page.locator('.desk')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /New cards?/ })).toBeVisible();
  await expect(button(page, 'Sold at booth')).toHaveCount(0);
  await chip.click();
  await button(sheet(page), /^I sell/).click();
  await expect(heading(page)).toHaveText('1 card for sale');

  // Whoever sells and has no shop yet has the page of before.
  const newcomer = await (await people.addPerson()).open('/home');
  await expect(newcomer.locator('.home-fresh, .home-one').first()).toBeVisible();
  await newcomer.getByRole('button', { name: /: switch between buying and/ }).click();
  await button(sheet(newcomer), /^I sell/).click();
  await expect(newcomer).toHaveURL('/sell');
});

test('with the keys: every answer can be reached, and nothing stands behind the bar', async ({
  people,
  world,
}) => {
  const booth = await busyBooth(people, world);
  const page = await openHome(booth);
  await expect(offers(page)).toHaveCount(3);
  await isThere(page);
  await button(page, /^Accept \$215 , James Harden/).focus();
  const focused = await placeOf(button(page, /^Accept \$215 , James Harden/));
  expect(focused.y + focused.height).toBeLessThanOrEqual(
    (await placeOf(page.locator('.desk-thumb'))).y,
  );
  await page.keyboard.press('Tab');
  await expect(button(page, /^Counter , James Harden/)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button(page, /^Decline , James Harden/)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet(page)).toHaveAccessibleName('Decline $215?');
  await page.keyboard.press('Escape');
  await expect(button(page, /^Decline , James Harden/)).toBeFocused();
});

test.describe('while people can pay online', () => {
  test.use({ payments: 'on' });

  test('the profit leads to the larger plan that has it', async ({ people, world }) => {
    const booth = await busyBooth(people, world);
    await addSales(world, booth.seller, [[0, 100, 60]]);
    const page = await openHome(booth);
    await button(page, 'Show profit').click();
    await expect(today(page)).toContainText('This report is part of a larger plan.');
    await expect(today(page).getByRole('link', { name: 'See the plan' })).toHaveAttribute(
      'href',
      '/seller/plan',
    );
  });

  test('a bid that one of the own cards can go to leads, each row with its own', async ({
    people,
    world,
  }) => {
    const booth = await busyBooth(people, world, { ships: true });
    const { seller, items } = booth;
    const { young, james, hachimura } = items;
    const page = await seller.open('/health');
    await wantThese(page, seller, [
      [young, 50, 78],
      [james, 30, 43],
      [hachimura, 15, 19],
    ]);
    await bidFor(page, seller, [
      [young, 78],
      [james, 43],
      [hachimura, 19],
    ]);
    await page.goto('/home');
    await expect(have(page)).toHaveText([
      /Bryce Young.*50\+.*\$88.*High bid.*\$78.*Offer \$80 waiting/s, // more than the bid
      /LeBron James.*30\+.*\$45.*\$43.*Sell for \$43/s, // the offer is $40
      /Rui Hachimura.*15\+.*\$25.*\$19.*Sell for \$19/s,
    ]);
    await checkSizes(page, 'seller-home-payments');
    // The three numbers of a card stand in one line, also where the list has two columns.
    await page.setViewportSize({ width: 1_024, height: 768 });
    await isDrawn(page);
    const numbers = have(page).first().locator('dd');
    expect((await placeOf(numbers.last())).y).toBe((await placeOf(numbers.first())).y);
    await page.setViewportSize({ width: 390, height: 844 });
    await isDrawn(page);

    let sent = '';
    await page.context().route('**/v1/bids/*/accept', async (route) => {
      sent = route.request().postData() ?? '';
      await route.abort();
    });
    await button(have(page).last(), /^Sell for \$19/).click();
    await expect(sheet(page)).toHaveAccessibleName('Sell for $19?');
    await button(sheet(page), 'Not now').click();
    expect(sent).toBe(''); // it is a question
    await button(have(page).last(), /^Sell for \$19/).click();
    await button(sheet(page), 'Sell for $19').click();
    await expect.poll(() => sent).toContain(hachimura);
  });

  test('an offer online says what follows before the yes', async ({ people, world }) => {
    const booth = await busyBooth(people, world, { ships: true });
    const buyer = await people.addBuyer();
    const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
    const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId: booth.items.hachimura },
      body: {
        channel: 'online',
        amountCents: 2_100,
        shippingPaidBy: 'seller',
        paymentMethodId: paymentMethods[0]?.id ?? '',
      },
    });
    await booth.scene.endsIn(offer.id, 3);
    const page = await openHome(booth);
    await expect(offers(page).first()).toContainText('Rui Hachimura');
    await button(page, /^Accept \$21 , Rui Hachimura/).click();
    await expect(sheet(page)).toContainText('at once, and you send the card.');
    await expect(sheet(page)).toContainText(/You get \$[\d.]+ after fees, before the postage\./);
  });
});

test('the money goes by the days of the phone', async ({ people, world }) => {
  const booth = await busyBooth(people, world);
  await addSales(world, booth.seller, [[0, 90]]);
  const asked: string[] = [];
  const page = await booth.seller.open('/health');
  page.on('request', (request) => asked.push(request.url()));
  await page.goto('/home');
  await expect(today(page).locator('.desk-money')).toHaveText('$90');
  const url = asked.find((one) => one.includes('/v1/seller/sold-lately')) ?? '';
  expect(new URL(url).searchParams.get('timeZone')).toBe('America/Chicago');
  expect(daysAgo(0).getTime()).toBeLessThanOrEqual(Date.now());
});
