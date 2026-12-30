import { randomInt } from 'node:crypto';

import type { Page } from '@playwright/test';

import {
  check,
  cutConnection,
  expect,
  loseAnswer,
  measure,
  readCode,
  restoreConnection,
  takePicture,
  test,
} from './person.ts';

// One account buys and sells. A small chip says which of the two it is now, and changes it with two taps.

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
/** There are two, in the menu of a computer and at the top of a page on a phone. One of them is in view. */
const chip = (page: Page) => page.getByRole('button', { name: /: switch between buying and/ });
const sheet = (page: Page) =>
  page.getByRole('dialog', { name: 'How do you use Dealt Cards right now?' });
const choice = (page: Page, name: 'I buy' | 'I sell') =>
  sheet(page).getByRole('button', { name: new RegExp(`^${name}`) });
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const entries = (page: Page) => menu(page).locator('li a').filter({ visible: true });
const says = (page: Page, text: string) =>
  expect(page.getByRole('status').filter({ hasText: text })).toBeVisible();

/** With a word for a screen reader while one is on, and the shops of these tests are at one. */
const SHOW = /^Show(?:, one is on)?$/;
const STRANGER = ['Home', 'Cards', SHOW, 'Sell', 'Watching'];
const BUYER = ['Home', 'Cards', SHOW, 'Watching', 'Collection'];
/** A phone has what waits on Home, and a computer has the page as well. */
const BUYER_WIDE = ['Home', 'Cards', SHOW, 'Watching', 'Deals', 'Collection'];
/** With a shop the page Sell is behind "Add a card" on Home (D81). */
const SELLER = ['Home', 'Inventory', 'Booths', 'Deals', 'Cards'];
const WITHOUT_SHOP = ['Sell', 'Deals', SHOW, 'Watching', 'Cards'];

/** A phone has room for five. A computer also has the deals of whoever buys, and the collection of whoever sells. */
function withMore(page: Page, five: (string | RegExp)[]): (string | RegExp)[] {
  if ((page.viewportSize()?.width ?? 0) < 900 || five === STRANGER) return five;
  return five === BUYER ? BUYER_WIDE : [...five, 'Collection'];
}

async function isBuyer(page: Page): Promise<void> {
  await expect(chip(page)).toHaveText('Buyer');
  await expect(entries(page)).toHaveText(withMore(page, BUYER));
}
async function isSeller(page: Page, menuIs: (string | RegExp)[] = SELLER): Promise<void> {
  await expect(chip(page)).toHaveText('Seller');
  await expect(entries(page)).toHaveText(withMore(page, menuIs));
}
/** Two taps. */
async function change(page: Page, name: 'I buy' | 'I sell'): Promise<void> {
  await chip(page).click();
  await choice(page, name).click();
  await expect(sheet(page)).toBeHidden();
}
const largeText = (page: Page, percent: number) =>
  page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
  }, percent);

async function signIn(page: Page, email: string): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await page.getByLabel('Code', { exact: true }).fill(await readCode(email));
  await page.getByRole('button', { name: 'Go on' }).click();
}
async function fillName(page: Page): Promise<void> {
  await expect(heading(page)).toHaveText('Choose your name');
  await page.getByLabel('Short name').fill(`p_${randomInt(1e9)}`);
  await page.getByLabel('Your name or the name of your shop').fill('Jordan Lee');
  await page.getByLabel('I am 18 or older').check();
}
const create = (page: Page) => page.getByRole('button', { name: 'Create my account' });
const newAddress = () => `side-${randomInt(1e12)}@example.com`;

test('somebody new says that they sell, and opens their shop', async ({
  page,
  people,
  phoneNumber,
}) => {
  await page.goto('/cards');
  await expect(entries(page)).toHaveText(withMore(page, STRANGER));
  await expect(chip(page)).toHaveCount(0);
  await page.getByRole('link', { name: 'Sign in, or your account' }).click();
  await signIn(page, newAddress());
  await fillName(page);
  await people.adopt(page);
  await expect(chip(page)).toHaveCount(0); // nobody is on a side before they have an account
  const question = page.getByRole('group', { name: 'What do you want to do first?' });
  await expect(question.getByRole('radio', { name: 'I mostly buy' })).toBeChecked();
  await question.getByRole('radio', { name: 'I mostly sell' }).check();
  await expect(page.getByText('You can switch at any time.')).toBeVisible();
  for (const [width, text] of [
    [320, 100],
    [390, 200],
    [1_440, 100],
    [390, 100],
  ] as const) {
    await page.setViewportSize({ width, height: 1_000 });
    await largeText(page, text);
    await check(page);
    if (text === 100) await takePicture(page, 'side-sign-up');
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // The account is made, and the phone never hears of it. The app asks again by itself.
  const { done } = await loseAnswer(page, 'POST /v1/me');
  await create(page).click();
  await done;
  await expect(page).toHaveURL('/sell');
  await isSeller(page, WITHOUT_SHOP);
  await expect(menu(page).locator('[aria-current]')).toHaveText('Sell');
  await takePicture(page, 'side-without-shop');

  await page.getByRole('button', { name: 'Open my shop' }).click();
  const confirm = page.getByRole('dialog', { name: 'Confirm it is you' });
  await confirm.getByLabel('Phone number').fill(phoneNumber);
  await confirm.getByRole('button', { name: 'Send the code' }).click();
  await confirm.getByLabel('Code').fill('123456');
  await confirm.getByRole('button', { name: 'Go on' }).click();
  await expect(page.getByRole('link', { name: 'Take a picture' })).toBeVisible();
  await expect(page).toHaveURL('/sell');
  await isSeller(page);
  await takePicture(page, 'side-with-shop');
});

test('somebody new who wanted to see a card goes there, whatever they say', async ({
  page,
  people,
}) => {
  const card = await people.addItem(await people.addSeller());
  await page.goto(`/sign-in?next=/items/${card.id}`);
  await signIn(page, newAddress());
  await fillName(page);
  await people.adopt(page);
  await page.getByRole('radio', { name: 'I mostly sell' }).check();
  await create(page).click();
  await expect(page).toHaveURL(`/items/${card.id}`);
  await page.goto('/cards');
  await isSeller(page, WITHOUT_SHOP);
});

test('nobody has to answer: then they buy, and begin at Home', async ({ page, people }) => {
  await page.goto('/sign-in');
  await signIn(page, newAddress());
  await fillName(page);
  await people.adopt(page);
  await create(page).click();
  await expect(page).toHaveURL('/home');
  await isBuyer(page);
});

for (const width of [390, 1_440])
  test(`two taps to sell, and two to buy again: ${width}`, async ({ people }) => {
    const seller = await people.addSeller();
    const card = await people.addItem(seller);
    const page = await seller.open('/deals');
    await page.setViewportSize({ width, height: 844 });
    await isSeller(page); // with a shop, before they have chosen anything

    await chip(page).click();
    await expect(choice(page, 'I sell')).toHaveAttribute('aria-pressed', 'true');
    await expect(choice(page, 'I buy')).toHaveAttribute('aria-pressed', 'false');
    await check(page);
    await takePicture(page, 'side-sheet');
    // The one that it is anyway changes nothing.
    await choice(page, 'I sell').click();
    await expect(sheet(page)).toBeHidden();
    await expect(page).toHaveURL('/deals');
    await expect(chip(page)).toBeFocused();
    await expect(page.locator('.toast')).toHaveCount(0);

    await change(page, 'I buy');
    await expect(page).toHaveURL('/home');
    await expect(heading(page)).toBeFocused();
    await says(page, 'You are buying now.');
    await isBuyer(page);
    await expect(menu(page).locator('[aria-current]')).toHaveText('Home');
    await takePicture(page, 'side-buying');
    // It is no other account: every page is still there, and none of them changes the side.
    await page.goto(`/inventory/${card.id}`);
    await expect(page.getByLabel('Asking price')).toBeVisible();
    await page.goto('/inventory');
    await expect(page.getByRole('listitem').filter({ hasText: card.player })).toBeVisible();
    await isBuyer(page);
    await expect(menu(page).locator('[aria-current]')).toHaveCount(0);
    await page.goto('/seller/tables');
    await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
    await page.goto('/shows');

    await change(page, 'I sell');
    await expect(page).toHaveURL('/home');
    await says(page, 'You are selling now.');
    await isSeller(page);
    await expect(heading(page)).toHaveText('1 card for sale');
    await expect(page.getByRole('main').getByText(card.player).first()).toBeVisible();
    await expect(menu(page).locator('[aria-current]')).toHaveText('Home');
    await takePicture(page, 'side-selling');
    await menu(page).getByRole('link', { name: 'Booths' }).click();
    await expect(heading(page)).toHaveText('My booths');
    await expect(menu(page).locator('[aria-current]')).toHaveText('Booths');
    await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
    await check(page);
    await takePicture(page, 'side-tables');
    await page.goto('/watching');
    await isSeller(page);
    await expect(menu(page).locator('[aria-current]')).toHaveCount(0);
  });

test('whoever sells and has no shop begins where they open one', async ({ people }) => {
  const page = await (await people.addPerson()).open('/cards');
  await isBuyer(page);
  await change(page, 'I sell');
  await expect(page).toHaveURL('/sell');
  await isSeller(page, WITHOUT_SHOP);
  await page.reload();
  await isSeller(page, WITHOUT_SHOP);
  await expect(page.getByRole('button', { name: 'Open my shop' })).toBeVisible();
});

test('a buyer who opens their shop is a seller, also when the answer gets lost', async ({
  people,
}) => {
  const page = await (await people.addPerson()).open('/cards');
  // They have been here before, and said that they buy.
  await change(page, 'I sell');
  await isSeller(page, WITHOUT_SHOP);
  await change(page, 'I buy');
  await isBuyer(page);
  await page.goto('/sell');
  await expect(heading(page)).toHaveText('Sell');
  await isBuyer(page); // to look at the page changes nothing
  const { done } = await loseAnswer(page, 'POST /v1/seller');
  await page.getByRole('button', { name: 'Open my shop' }).click();
  await done;
  await isSeller(page);
  await expect(page).toHaveURL('/sell');
});

test('the side is also in the account, for a page that has no chip on a phone', async ({
  people,
}) => {
  const page = await (await people.addSeller()).open('/account');
  await expect(chip(page)).toHaveCount(0);
  const row = page.getByRole('button', { name: 'Buying or selling' });
  await expect(row).toHaveText('Buying or sellingSeller');
  await check(page);
  await takePicture(page, 'side-account');
  await row.click();
  await choice(page, 'I buy').click();
  await expect(page).toHaveURL('/home');
  await isBuyer(page);
  await page.goto('/account');
  await expect(row).toHaveText('Buying or sellingBuyer');
  // The menu has the show now, and no page of it is called like their own booths.
  await expect(menu(page).getByRole('link', { name: 'Show' })).toHaveAttribute('href', '/shows');
  await expect(page.getByRole('link', { name: 'Booths', exact: true })).toHaveCount(0);
  const own = page.getByRole('main').getByRole('link', { name: 'My booths', exact: true });
  await expect(own).toHaveAttribute('href', '/seller/tables');
  await page.setViewportSize({ width: 1_440, height: 900 });
  await expect(chip(page)).toHaveText('Buyer');
  await takePicture(page, 'side-account');
});

test('with the keys: the sheet opens, closes and changes the side', async ({ people }) => {
  const page = await (await people.addPerson()).open('/shows');
  await chip(page).focus();
  await page.keyboard.press('Enter');
  await expect(sheet(page).getByRole('heading')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();
  await expect(chip(page)).toBeFocused();
  await isBuyer(page);
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab'); // Close
  await page.keyboard.press('Tab');
  await expect(choice(page, 'I buy')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(choice(page, 'I sell')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading(page)).toHaveText('Sell');
  await expect(heading(page)).toBeFocused();
  await isSeller(page, WITHOUT_SHOP);
});

test('without a connection the side changes too, and stays', async ({ people }) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await expect(page.getByRole('listitem').filter({ hasText: card.player })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await change(page, 'I buy');
  await expect(page).toHaveURL('/home');
  await expect(page.getByRole('heading', { name: 'New card' })).toBeVisible();
  await cutConnection(page);
  await expect(page.getByText('No connection.', { exact: false }).first()).toBeVisible();
  await change(page, 'I sell');
  await expect(page).toHaveURL('/home');
  await isSeller(page);
  await expect(heading(page)).toHaveText('1 card for sale');
  await expect(page.getByRole('main').getByText(card.player).first()).toBeVisible();
  await change(page, 'I buy');
  await isBuyer(page);
  await page.reload(); // from the phone, and nobody can say who this is
  await isBuyer(page);
  await restoreConnection(page);
  await page.reload();
  await isBuyer(page);
});

test('the two sides are there with the first tap, also when the connection has just gone', async ({
  people,
}) => {
  const page = await (await people.addPerson()).open('/cards');
  await isBuyer(page);
  await cutConnection(page);
  /** What the first pictures after the tap show: the choices, and nothing in their place that is higher or lower. */
  const found = await page.evaluate(async () => {
    const seen = new Set<string>();
    document.querySelector<HTMLElement>('.top .side-chip')?.click();
    for (let count = 0; count < 30; count += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const open = document.querySelector<HTMLElement>('dialog[open]');
      const choices = open?.querySelectorAll('.side-choice').length;
      if (open) seen.add(`${choices} choices, ${open.offsetHeight} px`);
    }
    return [...seen];
  });
  expect(found).toEqual([expect.stringMatching(/^2 choices, /)]);
  await choice(page, 'I sell').click();
  await expect(chip(page)).toHaveText('Seller');
});

test('a second tab changes with the first, and the next person begins on a side of their own', async ({
  page,
  people,
}) => {
  const [first, second] = [await people.addSeller(), await people.addSeller()];
  await page.goto('/sign-in');
  await signIn(page, first.email);
  await isSeller(page);
  const other = await page.context().newPage();
  await other.goto('/shows');
  await isSeller(other);
  await chip(other).click();
  await expect(choice(other, 'I sell')).toHaveAttribute('aria-pressed', 'true');

  await change(page, 'I buy');
  await isBuyer(page);
  // It stays where it is, and the sheet that is open there knows it too.
  await expect(choice(other, 'I buy')).toHaveAttribute('aria-pressed', 'true');
  await other.keyboard.press('Escape');
  await isBuyer(other);
  await expect(other).toHaveURL('/shows');

  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  for (const tab of [page, other]) {
    await expect(tab.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
    await expect(chip(tab)).toHaveCount(0);
    await expect(entries(tab)).toHaveText(withMore(tab, STRANGER));
  }
  const kept = await page.evaluate(() => Object.keys(localStorage));
  expect(kept.filter((key) => key.endsWith(':side'))).toEqual([]);

  await page.goto('/sign-in');
  await signIn(page, second.email);
  await isSeller(page);
  await isSeller(other);
});

test('whoever is locked out has no chip', async ({ people, world }) => {
  const seller = await people.addSeller();
  await world.query('update app.users set status = $1 where id = $2', ['suspended', seller.id]);
  const page = await seller.open('/cards');
  for (const width of [390, 1_440]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(heading(page)).toHaveText('Messages from us');
    await expect(chip(page)).toHaveCount(0);
  }
});

test('the chip fits on every screen, also with large letters and a long name of the app', async ({
  people,
}) => {
  test.setTimeout(120_000);
  const seller = await people.addSeller();
  const { player } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await expect(page.getByRole('listitem').filter({ hasText: player })).toBeVisible();
  for (const [side, paths] of [
    ['Seller', ['/inventory', '/seller/tables', '/deals', '/cards']],
    ['Buyer', ['/home', '/cards', '/shows', '/watching']],
  ] as const) {
    if (side === 'Buyer') await change(page, 'I buy');
    for (const path of paths) {
      await page.goto(path);
      await expect(chip(page)).toHaveText(side);
      await expect(page.locator('.shapes')).toHaveCount(0);
      for (const [width, text] of [
        [320, 100],
        [390, 100],
        [390, 200],
        [900, 100],
        [900, 200],
        [1_440, 100],
        [1_440, 200],
      ] as const) {
        await page.setViewportSize({ width, height: 844 });
        await largeText(page, text);
        await check(page);
        // One line for the title or the search field, the chip, the bell and the person.
        const top = await page.locator('.top-row').boundingBox();
        if (text === 100) expect(top?.height, `${path} ${width}`).toBeLessThanOrEqual(61);
        const name = path.slice(1).replace('/', '-');
        await takePicture(page, `side-${side}-${name}-${text}`.toLowerCase());
      }
      await largeText(page, 100);
    }
  }

  // The logo in place of the name is a little wider, and the chip still stands next to it.
  const name = page.locator('.brand-app');
  await name.evaluate((one) => {
    const logo = document.createElement('span');
    logo.style.cssText = 'display: block; width: 8.75rem; height: 24px; background: #111';
    one.replaceChildren(logo);
  });
  const line = await page.locator('.brand-line').boundingBox();
  expect(line?.height).toBeLessThanOrEqual(53);
  await takePicture(page, 'side-logo');

  // The name is a setting, and nobody knows the next one.
  await name.evaluate((one) => {
    one.textContent = 'The Marketplace for Card Shows of North Texas';
  });
  for (const text of [100, 200]) {
    await largeText(page, text);
    await check(page);
    const [above, small] = [await name.boundingBox(), await chip(page).boundingBox()];
    expect(small?.y).toBeGreaterThanOrEqual((above?.y ?? 0) + (above?.height ?? 0) - 1);
    expect(await menu(page).evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBe(0);
    await takePicture(page, `side-long-name-${text}`);
  }
  expect((await measure(page)).tooWide).toBe(0);
});

test('whoever turns a tablet while the sheet is open still has it, and can go on', async ({
  people,
}) => {
  const page = await (await people.addSeller()).open('/deals');
  const [wide, narrow] = [
    { width: 1_180, height: 820 },
    { width: 820, height: 1_180 },
  ];
  // The chip that has opened it goes out of sight each time, and the other one is there in its place.
  for (const [before, after] of [
    [wide, narrow],
    [narrow, wide],
  ] as const) {
    await page.setViewportSize(before);
    await chip(page).click();
    await page.setViewportSize(after);
    await expect(sheet(page)).toBeInViewport({ ratio: 1 });
    await check(page);
    await takePicture(page, 'side-turned');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toBeHidden();
    await expect(heading(page)).toBeFocused(); // and not nowhere
    await menu(page).getByRole('link', { name: 'Booths' }).click();
    await expect(heading(page)).toHaveText('My booths');
  }
  await page.setViewportSize(wide);
  await chip(page).click();
  await page.setViewportSize(narrow);
  await choice(page, 'I buy').click();
  await expect(page).toHaveURL('/home');
  await isBuyer(page);
});

test('what waits to be sent takes the place of the chip on a phone, so that no card moves', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { player } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  const card = page.getByRole('listitem').filter({ hasText: player });
  await expect(card).toBeVisible();
  const heights = async () => {
    const all: (number | undefined)[] = [];
    for (const width of [360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      all.push((await page.locator('.top-row').boundingBox())?.height);
    }
    return all;
  };
  const before = await heights();
  await cutConnection(page);
  await card.getByRole('button', { name: /^Sold/ }).click();
  await page.getByRole('button', { name: 'Yes, sold for $420' }).click();
  await expect(page.getByRole('link', { name: '1 waiting' })).toBeVisible();
  expect(await heights()).toEqual(before);
  await expect(chip(page)).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page);
  await takePicture(page, 'side-waiting');
  // On everything that is wider there is room for both.
  for (const width of [480, 900]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(chip(page)).toHaveText('Seller');
    expect((await page.locator('.top-row').boundingBox())?.height).toBe(before[0]);
    await takePicture(page, 'side-waiting');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await restoreConnection(page);
  await expect(chip(page)).toHaveText('Seller');
  expect(await heights()).toEqual(before);
});

test('whoever searches on a small phone sees what they type', async ({ people }) => {
  const page = await (await people.addPerson()).open('/cards');
  const field = page.getByRole('searchbox', { name: 'Search cards' });
  const bell = page.getByRole('link', { name: 'News' });
  for (const [width, words] of [
    [320, 'Marcus Vale 24'],
    [360, 'Marcus Vale 2024'],
    [390, 'Marcus Vale Prizm 24'],
  ] as const) {
    await page.setViewportSize({ width, height: 640 });
    const before = await bell.boundingBox();
    await field.tap();
    await field.fill(words);
    await expect
      .poll(() => field.evaluate((input) => input.scrollWidth - input.clientWidth), words)
      .toBe(0);
    await check(page);
    await takePicture(page, 'side-search');
    expect(await bell.boundingBox()).toEqual(before);
    // The keys still find the chip, and it comes back for them.
    await page.keyboard.press('Tab');
    await expect(chip(page)).toBeFocused();
    await expect(chip(page)).toBeInViewport({ ratio: 1 });
    await expect(chip(page)).toHaveCSS('opacity', '1');
    await takePicture(page, 'side-searched');
    // The field gets wider with the first click, and its X goes to another place. It works all the same.
    const box = await field.boundingBox();
    if (box === null) throw new Error('The field has gone');
    await page.mouse.click(box.x + box.width - 20, box.y + box.height / 2, { delay: 50 });
    await expect(field).toHaveValue('');
    await expect(field).toBeFocused();
    // A tap beside the field ends the search, and then the chip is there for the next one.
    await page.getByRole('main').tap({ position: { x: 5, y: 5 } });
    await chip(page).tap();
    await expect(choice(page, 'I sell')).toBeVisible();
    await page.keyboard.press('Escape');
  }
});

test('an admin has the dashboard in the menu of a computer on both sides', async ({ people }) => {
  const page = await (await people.addAdmin()).open('/cards');
  await page.setViewportSize({ width: 1_440, height: 900 });
  await expect(entries(page)).toHaveText([...BUYER_WIDE, 'Dashboard']);
  await change(page, 'I sell');
  await expect(entries(page)).toHaveText([...WITHOUT_SHOP, 'Collection', 'Dashboard']);
  await menu(page).getByRole('link', { name: 'Dashboard' }).click();
  await expect(heading(page)).toHaveText('Dashboard');
  await takePicture(page, 'side-admin');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(menu(page).getByRole('link', { name: 'Dashboard' })).toBeHidden();
});
