import type { Page } from '@playwright/test';

import type { Routes } from '../../apps/web/src/api/schema.ts';
import { money } from '../../apps/web/src/text/money.ts';
import {
  check,
  expect as quickExpect,
  letters,
  loseAnswer,
  measure,
  type People,
  refuse,
  takePicture,
  test,
} from './person.ts';

// The dashboard of the owner. All tests share one database, so the numbers that a test compares come from the test, in
// place of the API. What the API counts is in apps/api/test/admin-dashboard.test.ts.

// A slow machine can need longer to open a page, and nothing here loads again by itself.
const expect = quickExpect.configure({ timeout: 20_000 });
test.describe.configure({ timeout: 120_000 });

type Business = Routes['GET /v1/admin/business']['answer'];
type Operations = Routes['GET /v1/admin/operations']['answer'];

const DAY = 24 * 60 * 60_000;
const DATE = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' });
const daysAgo = (days: number) => DATE.format(new Date(Date.now() - days * DAY));

const ROW = [
  2, 0, 3, 1, 4, 6, 2, 1, 5, 3, 7, 4, 2, 6, 9, 5, 3, 4, 8, 6, 2, 5, 11, 7, 4, 6, 14, 9, 5, 8,
];
/** A good month. `cards` are more, and the last day has none yet. */
function businessOf(days: 7 | 30 | 90, more: Partial<Business> = {}): Business {
  const step = days === 90 ? 7 : 1;
  const count = Math.ceil(days / step);
  const slots = Array.from({ length: count }, (_, index) => {
    const last = (count - 1 - index) * step;
    const n = (ROW[(index * 7 + 5) % 30] ?? 0) + index;
    return {
      from: daysAgo(Math.min(last + step, days) - 1),
      to: daysAgo(last),
      newPeople: ROW.at(index - count) ?? 0,
      newShops: index % 5 === 0 ? 1 : 0,
      listed: 4 * n + 6,
      offers: index % 9 === 4 ? 0 : n % 13,
      sales: index === count - 1 ? 0 : n % 5,
      salesCents: index === count - 1 ? 0 : (n % 5) * 18_450,
    };
  });
  const sum = (name: 'newPeople' | 'newShops' | 'listed' | 'offers' | 'sales' | 'salesCents') =>
    slots.reduce((total, slot) => total + slot[name], 0);
  const period = {
    newPeople: sum('newPeople'),
    newShops: sum('newShops'),
    listed: sum('listed'),
    offers: sum('offers'),
    sales: sum('sales'),
    salesCents: sum('salesCents'),
  };
  return {
    from: slots[0]?.from ?? '',
    to: slots.at(-1)?.to ?? '',
    period,
    before: {
      newPeople: period.newPeople - 12,
      newShops: 0,
      listed: period.listed + 31,
      offers: period.offers,
      sales: period.sales - 9,
      salesCents: period.salesCents - 125_000,
    },
    slots,
    now: {
      forSale: { count: 1_284, askCents: 8_430_000, withoutPrice: 31 },
      people: 412,
      shops: 38,
      waitlist: 267,
    },
    topShops: [
      ['Northside Cards', 14, 412_500],
      ['Lone Star Slabs', 9, 287_000],
      ['Dallas Cards and Collectibles', 6, 96_400],
      ['Sam Field', 3, 41_000],
      ['Plano Wax', 1, 2_500],
    ].map(([displayName, sales, salesCents]) => ({
      handle: String(displayName).toLowerCase().replaceAll(' ', '_').slice(0, 20),
      displayName: String(displayName),
      sales: Number(sales),
      salesCents: Number(salesCents),
    })),
    show: null,
    ...more,
  };
}

const FINE: Operations = {
  status: { database: 'ok', worker: 'ok', jobs: 'ok' },
  photos: { working: 0, oldestAt: null, refused: 2, storedBytes: 412_300_000 },
};

const answer = (page: Page, path: string, make: (url: URL) => unknown) =>
  page.context().route(
    (url) => url.pathname === path,
    (route) => {
      const { origin } = new URL(page.url());
      return route.fulfill({
        headers: { 'access-control-allow-origin': origin },
        json: make(new URL(route.request().url())),
      });
    },
  );
const showBusiness = (page: Page, more?: Partial<Business>) =>
  answer(page, '/v1/admin/business', (url) =>
    businessOf(Number(url.searchParams.get('days')) as 7 | 30 | 90, more),
  );

const tile = (page: Page, name: string) =>
  page
    .locator('.dash-tiles > div')
    .filter({ has: page.getByRole('term').filter({ hasText: new RegExp(`^${name}$`) }) });
const chart = (page: Page, name: string) => page.getByRole('figure', { name, exact: true });
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' });

/** A thumb on the glass that moves the page up, and is lifted then. Only Chromium has this. */
async function swipeUp(page: Page, { x, y }: { x: number; y: number }): Promise<void> {
  const devtools = await page.context().newCDPSession(page);
  const touch = (
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    touchPoints: { x: number; y: number }[],
  ) => devtools.send('Input.dispatchTouchEvent', { type, touchPoints });
  await touch('touchStart', [{ x, y }]);
  for (let step = 1; step <= 12; step += 1) await touch('touchMove', [{ x, y: y - 20 * step }]);
  await touch('touchEnd', []);
  await devtools.detach();
  // The page goes on for a moment. A tap during that time only stops it, on a real phone too.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let [last, since] = [scrollY, performance.now()];
        const look = () => {
          if (scrollY !== last) [last, since] = [scrollY, performance.now()];
          if (performance.now() - since > 200) resolve();
          else requestAnimationFrame(look);
        };
        look();
      }),
  );
}

/** The whole page at once, for a person to look at. */
async function takeWholePicture(page: Page, name: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width, height });
  await takePicture(page, name);
  await page.setViewportSize({ width, height: 900 });
}

/** Some things on the list, of which each has another state. */
async function addWishes(people: People) {
  const admin = await people.addAdmin();
  const add = (text: string, place: 'phone' | 'computer' | 'both') =>
    admin.ask('POST /v1/admin/changes', {
      body: { clientId: crypto.randomUUID(), text, place },
    });
  const word = letters();
  const [live, later, doing, fresh] = [
    await add(`Show the price of a card larger ${word}`, 'phone'),
    await add(`A dark look for the evening ${word}`, 'both'),
    await add(`Put the pictures of a card side by side ${word}`, 'computer'),
    await add(`The button for a new card has to be easier to find ${word}`, 'both'),
  ];
  const change = (
    changeId: string,
    body: Routes['PATCH /v1/admin/changes/{changeId}']['input']['body'],
  ) => admin.ask('PATCH /v1/admin/changes/{changeId}', { path: { changeId }, body });
  await change(live.id, {
    state: 'live',
    version: '1.2.0',
    answer: 'It is a third larger now, on phones only.',
  });
  await change(later.id, {
    state: 'later',
    answer: 'A dark page is hard to read in a bright hall. We come back to it.',
  });
  await change(doing.id, { state: 'doing' });
  return { admin, word, live, later, doing, fresh, change };
}

test('the owner sees how the business does, on a phone and on a computer', async ({ people }) => {
  const { admin } = await addWishes(people);
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const show = await admin.ask('GET /v1/shows/{showId}', { path: { showId: seller.showId } });
  const page = await admin.open('/health');
  await showBusiness(page, { show });
  await answer(page, '/v1/admin/operations', () => FINE);
  // Who the newest are is in admin-people.spec.ts.
  await answer(page, '/v1/admin/people/search', () => ({ people: [], count: 0, next: null }));
  await page.goto('/admin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');

  await expect(tile(page, 'New people')).toContainText('152');
  await expect(tile(page, 'New people')).toContainText('12 more (9%) than the 30 days before');
  await expect(tile(page, 'New shops')).toContainText('6 more than the 30 days before');
  await expect(tile(page, 'Cards put up for sale')).toContainText('31 fewer (');
  await expect(tile(page, 'Offers made')).toContainText('The same as the 30 days before');
  await expect(tile(page, 'Value of the sales')).toContainText('$1,250 more (');
  await expect(tile(page, 'Cards for sale')).toContainText(
    'They ask $84,300 together, 31 without a price',
  );
  await expect(tile(page, 'Waitlist')).toContainText('267');
  await expect(page.getByRole('listitem').filter({ hasText: 'Lone Star Slabs' })).toContainText(
    '$2,870',
  );
  await expect(page.getByRole('link', { name: /^Northside Cards/ })).toHaveAttribute(
    'href',
    '/admin/people/northside_cards',
  );
  await expect(page.getByRole('heading', { name: 'On now' })).toBeVisible();
  await expect(page.getByText('1 booth', { exact: true })).toBeVisible();

  const isRunning = page.getByRole('heading', { name: 'Is everything running?' }).locator('..');
  await expect(isRunning).toHaveText('Is everything running?Yes');

  for (const [width, text] of [
    [390, 100],
    [320, 100],
    [768, 100],
    [1_440, 100],
    [390, 200],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
  }
  await page.evaluate(() => document.documentElement.removeAttribute('style'));
  await takeWholePicture(page, 'dashboard', 390);
  await takeWholePicture(page, 'dashboard', 1_440);
});

test('the days are chosen above the numbers, and stand in the address', async ({ people }) => {
  const page = await (await people.addAdmin()).open('/health');
  const asked: (string | null)[][] = [];
  const { promise: mayCome, resolve: letGo } = Promise.withResolvers<void>();
  await page.route('**/v1/admin/business*', async (route) => {
    const { searchParams } = new URL(route.request().url());
    asked.push([searchParams.get('days'), searchParams.get('zone')]);
    if (searchParams.get('days') === '7') await mayCome;
    await route.fallback();
  });
  await showBusiness(page);
  await page.goto('/admin');
  const chip = (days: number) => page.getByRole('button', { name: `${days} days` });
  await expect(chip(30)).toHaveAttribute('aria-pressed', 'true');
  await expect(chart(page, 'New people').getByRole('img')).toHaveCount(30);

  await chip(7).click();
  await expect(page).toHaveURL('/admin?days=7');
  await expect(chip(7)).toHaveAttribute('aria-pressed', 'true');
  // The numbers from before stay until the new ones are there.
  await expect(chart(page, 'New people').getByRole('img')).toHaveCount(30);
  await expect(tile(page, 'New people')).toContainText('than the 30 days before');
  letGo();
  await expect(chart(page, 'New people').getByRole('img')).toHaveCount(7);
  await expect(tile(page, 'New people')).toContainText('than the 7 days before');

  await chip(90).click();
  await expect(chart(page, 'Offers made')).toContainText('each week');
  await expect(chart(page, 'Offers made').getByRole('img')).toHaveCount(13);
  await page.getByRole('link', { name: /^Reports/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reports');
  await page.goBack();
  await expect(chip(90)).toHaveAttribute('aria-pressed', 'true');
  expect(asked).toEqual(['30', '7', '90'].map((days) => [days, 'America/Chicago']));
});

test('each bar says its day and its number, to a mouse, a finger and the keys', async ({
  people,
}) => {
  const page = await (await people.addAdmin()).open('/health');
  await showBusiness(page);
  await page.goto('/admin?days=7');
  await page.setViewportSize({ width: 1_440, height: 900 });
  const value = chart(page, 'Value of the sales');
  const bars = value.getByRole('img');
  const tip = value.locator('.dash-tip');
  await expect(bars).toHaveCount(7);
  await expect(tip).toHaveCount(0);

  const { slots } = businessOf(7);
  const third = money(slots[2]?.salesCents ?? 0);
  // The whole place of the bar, also far above it.
  await value.scrollIntoViewIfNeeded();
  const box = await bars.nth(2).boundingBox();
  await page.mouse.move((box?.x ?? 0) + 2, (box?.y ?? 0) + 3);
  await expect(tip).toContainText(third);
  await expect(bars.nth(2)).toHaveAccessibleName(new RegExp(`^\\w{3}, \\w{3} \\d+: \\${third}`));
  await takePicture(page, 'dashboard-tooltip');
  await page.mouse.move(2, 2);
  await expect(tip).toHaveCount(0);

  // One stop for the key Tab, and the arrows go from bar to bar.
  await bars.last().focus();
  await expect(tip).toContainText('$0');
  await page.keyboard.press('ArrowLeft');
  await expect(bars.nth(5)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(bars.first()).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(bars.first()).toBeFocused();
  await expect(tip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(value.getByText('Show as a table')).toBeFocused();

  await page.keyboard.press('Enter');
  const table = value.getByRole('table');
  await expect(table.getByRole('row')).toHaveCount(8);
  await expect(table.getByRole('row').nth(3)).toContainText(third);
  await check(page);
  await takePicture(page, 'dashboard-table');

  await page.setViewportSize({ width: 390, height: 844 });
  await bars.nth(4).tap({ position: { x: 5, y: 5 } });
  await expect(tip).toBeVisible();
  await check(page);
  await page.getByRole('heading', { level: 2, name: 'Business' }).tap();
  await expect(tip).toHaveCount(0);
});

test('a finger that scrolls over a chart leaves nothing on it', async ({ people }) => {
  const page = await (await people.addAdmin()).open('/health');
  await showBusiness(page);
  await page.goto('/admin?days=7');
  const newPeople = chart(page, 'New people');
  const bars = newPeople.getByRole('img');
  const tip = page.locator('.dash-tip');
  await expect(bars).toHaveCount(7);
  const top = () => page.evaluate(() => scrollY);
  const middleOf = async (index: number) => {
    await newPeople.scrollIntoViewIfNeeded();
    const { x, y, width, height } = (await bars.nth(index).boundingBox()) ?? {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    };
    return { x: x + width / 2, y: y + height / 2 };
  };

  const before = await top();
  await swipeUp(page, await middleOf(3));
  await expect.poll(top).toBeGreaterThan(before);
  await expect(tip).toHaveCount(0);

  // What a tap has shown goes too, wherever the thumb begins.
  await bars.nth(3).tap();
  await expect(tip).toBeVisible();
  await swipeUp(page, await middleOf(5));
  await expect(tip).toHaveCount(0);
  await bars.nth(3).tap();
  await expect(tip).toBeVisible();
  const title = await newPeople.getByRole('heading').boundingBox();
  await swipeUp(page, { x: (title?.x ?? 0) + 5, y: (title?.y ?? 0) + 5 });
  await expect(tip).toHaveCount(0);
});

test('the charts can be read with letters twice as large, also before our letters are there', async ({
  people,
}) => {
  const page = await (await people.addAdmin()).open('/health');
  await page.context().route(/\.woff2/, (route) => route.abort()); // the others are a little wider
  const { slots } = businessOf(90);
  await showBusiness(page, {
    slots: slots.map((slot, index) => ({ ...slot, salesCents: 103_703_040 + index * 1_000_000 })),
  });
  await page.goto('/admin?days=90');
  const names = ['New people', 'Cards put up for sale', 'Offers made', 'Value of the sales'];
  await expect(chart(page, 'New people').getByRole('img')).toHaveCount(13);
  for (const [width, percent] of [
    [320, 200],
    [360, 200],
    [390, 200],
    [360, 150],
    [390, 100],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}%`;
    }, percent);
    for (const name of names) {
      const where = `${name} at ${width} px and ${percent} %`;
      const figure = chart(page, name);
      // The words below the bars are apart from each other.
      const below = figure.locator('.dash-day');
      await expect(below.last(), where).toHaveText('Today');
      await expect
        .poll(async () => {
          const boxes = await below.evaluateAll((all) =>
            all
              .map((one) => one.getBoundingClientRect())
              .map(({ left, right }) => ({ left, right })),
          );
          const [first, last] = [boxes[0], boxes.at(-1)];
          return boxes.length < 2 || (last?.left ?? 0) - (first?.right ?? 0) >= 8;
        }, where)
        .toBe(true);
      // And all words are whole: what is beyond the sides of the drawing is cut off.
      await expect
        .poll(
          () =>
            figure.locator('svg').evaluate((svg) => {
              const { left, right } = svg.getBoundingClientRect();
              return Array.from(svg.querySelectorAll('text'))
                .map((one) => ({ text: one.textContent, box: one.getBoundingClientRect() }))
                .filter(({ box }) => box.left < left - 0.5 || box.right > right + 0.5)
                .map(({ text }) => text);
            }),
          where,
        )
        .toEqual([]);
      // A tooltip stays above its own chart, however long its words are.
      const bars = figure.getByRole('img');
      for (const index of [0, 6, 12]) {
        await bars.nth(index).focus();
        const tip = figure.locator('.dash-tip');
        await expect(tip).toBeVisible();
        const [box, plot] = [
          await tip.boundingBox(),
          await figure.locator('.dash-plot').boundingBox(),
        ];
        if (box === null || plot === null) throw new Error('It is not there');
        expect(box.x, where).toBeGreaterThanOrEqual(plot.x - 0.5);
        expect(box.x + box.width, where).toBeLessThanOrEqual(plot.x + plot.width + 0.5);
        const title = await figure.getByRole('heading').boundingBox();
        expect(box.y, where).toBeGreaterThanOrEqual((title?.y ?? 0) + (title?.height ?? 0));
        expect((await measure(page)).tooWide, where).toBe(0);
      }
    }
    await takePicture(page, `dashboard-large-${percent}`);
  }
  await check(page);
});

test('before anything has happened the page says so', async ({ people }) => {
  const page = await (await people.addAdmin()).open('/health');
  const none = { newPeople: 0, newShops: 0, listed: 0, offers: 0, sales: 0, salesCents: 0 };
  await answer(page, '/v1/admin/business', () => {
    const { slots, ...rest } = businessOf(30);
    const now = {
      forSale: { count: 0, askCents: 0, withoutPrice: 0 },
      people: 1,
      shops: 0,
      waitlist: 0,
    };
    return {
      ...rest,
      period: none,
      before: none,
      slots: slots.map(({ from, to }) => ({ from, to, ...none })),
      now,
      topShops: [],
    };
  });
  await page.goto('/admin');
  await expect(page.getByText('Nothing yet')).toHaveCount(4);
  await expect(tile(page, 'Sales')).toContainText('None in the 30 days before either');
  await expect(page.getByText('Nobody has sold anything in these 30 days.')).toBeVisible();
  await expect(page.getByText('None is planned.')).toBeVisible();
  await check(page);
  await takePicture(page, 'dashboard-empty');
});

test('the numbers of the API are on the page, and a sale is in them', async ({ people }) => {
  const [admin, seller] = [await people.addAdmin(), await people.addSeller()];
  const { id } = await people.addItem(seller);
  await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId: id },
    body: { clientId: crypto.randomUUID(), priceCents: 38_000, showId: seller.showId },
  });
  const page = await admin.open('/admin?days=7');
  for (const name of ['New people', 'New shops', 'Cards put up for sale', 'Sales', 'People']) {
    await expect(tile(page, name).locator('.dash-number')).toHaveText(/^[1-9][\d,]*$/);
  }
  await expect(tile(page, 'Value of the sales').locator('.dash-number')).toHaveText(/^\$[1-9]/);
  await expect(chart(page, 'Value of the sales').getByRole('img').last()).toHaveAccessibleName(
    /: \$[1-9]/,
  );
  await expect(page.getByRole('heading', { name: 'Is everything running?' })).toBeVisible();
  await expect(page.getByText(/^1\.\d+\.\d+, build /)).toBeVisible();
});

test('the owner sees what does not work, and since when a photo waits', async ({ people }) => {
  const page = await (await people.addAdmin()).open('/health');
  const work: Operations = {
    status: { database: 'read_only', worker: 'ok', jobs: 'late' },
    photos: {
      working: 3,
      oldestAt: new Date(Date.now() - 40 * 60_000).toISOString(),
      refused: 2,
      storedBytes: 412_300_000,
    },
  };
  await answer(page, '/v1/admin/operations', () => work);
  await page.goto('/admin');
  const running = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Is everything running?' }) })
    .last(); // the inner one
  await expect(running).toContainText('No');
  for (const words of [
    'Nearly full, so nobody can save',
    'One is late by more than ten minutes',
    /3, the oldest since .*\d:\d\d/,
    '412 MB',
  ]) {
    await expect(running).toContainText(words);
  }
  await expect(running.getByRole('link', { name: "What's new in this version" })).toHaveAttribute(
    'href',
    '/whats-new',
  );
  // All that this page has always led to.
  for (const [name, href] of [
    [/^Reports/, '/admin/reports'],
    [/^Answers to our messages/, '/admin/answers'],
    [/^Problems with sales/, '/admin/disputes'],
    [/^Cards that nobody has checked/, '/admin/cards'],
    [/^Waitlist.*when we open$/, '/admin/waitlist'],
    ['Add a show', '/admin/shows/new'],
  ] as const) {
    await expect(page.getByRole('link', { name })).toHaveAttribute('href', href);
  }
  await expect(page.getByText(/^Your network: /)).toBeVisible();
  await running.scrollIntoViewIfNeeded();
  await check(page);
  await takePicture(page, 'dashboard-trouble');
});

test('what the owner wants to be different is on the list once, and can be corrected', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  const word = letters();
  const field = page.getByLabel('In your own words');
  const button = page.getByRole('button', { name: 'Put it on the list' });
  await expect(page.getByLabel('Both')).toBeChecked();
  await expect(button).toBeDisabled();
  await expect(page.getByText('We read this list each time we work on the app.')).toBeVisible();
  await field.fill(`A larger buton ${word}\nand a bell`);
  await page.getByLabel('Phone', { exact: true }).check();

  // What is typed is still there after a look at something else.
  await page.getByRole('link', { name: 'Waitlist', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Waitlist');
  await page.goBack();
  await expect(field).toHaveValue(`A larger buton ${word}\nand a bell`);
  await expect(page.getByLabel('Phone', { exact: true })).toBeChecked();

  // The app sends it again by itself, and it is the same one.
  await loseAnswer(page, 'POST /v1/admin/changes');
  await button.click();
  await expect(page.getByText('It is on the list.')).toBeVisible();
  await expect(field).toHaveValue('');
  const mine = page.getByRole('listitem').filter({ hasText: word });
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText('New');
  await expect(mine).toContainText(/Phone · (?:\w{3} \d+)/);

  await mine.getByRole('button', { name: /^Change/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Change it' });
  await sheet.getByLabel('In your own words').fill(`A larger button ${word}`);
  await sheet.getByLabel('Computer').check();
  await check(page);
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();
  await expect(mine).toContainText(`A larger button ${word}`);
  await expect(mine).toContainText('Computer');

  // Somebody begins with it while the page is open.
  const { changes } = await admin.ask('GET /v1/admin/changes');
  const path = { changeId: changes.find(({ text }) => text.includes(word))?.id ?? '' };
  await admin.ask('PATCH /v1/admin/changes/{changeId}', { path, body: { state: 'doing' } });
  await mine.getByRole('button', { name: /^Delete/ }).click();
  await page.getByRole('button', { name: 'Delete it' }).click();
  await expect(mine).toContainText('In work');
  await expect(mine).toContainText('We have begun with this already');
  await expect(mine.getByRole('button')).toHaveCount(0);

  await admin.ask('PATCH /v1/admin/changes/{changeId}', { path, body: { state: 'new' } });
  await page.reload();
  await mine.getByRole('button', { name: /^Delete/ }).click();
  await page.getByRole('button', { name: 'Keep it' }).click();
  await mine.getByRole('button', { name: /^Delete/ }).click();
  await page.getByRole('button', { name: 'Delete it' }).click();
  await expect(mine).toHaveCount(0);
});

test('words that were added after a lost answer are on the list too', async ({ people }) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  const word = letters();
  const field = page.getByLabel('In your own words');
  const button = page.getByRole('button', { name: 'Put it on the list' });
  const again = page.getByRole('button', { name: 'Try again' });
  const list = async () => {
    const { changes } = await admin.ask('GET /v1/admin/changes');
    return changes
      .filter(({ text }) => text.includes(word))
      .map(({ text, place }) => [text, place]);
  };
  /** Only the last try of the app arrives, and its answer does not come back. */
  const sendIntoTheDark = async () => {
    const { done } = await loseAnswer(page, 'POST /v1/admin/changes');
    await refuse(page, 'POST /v1/admin/changes', { status: 503, times: 3 });
    await button.click();
    await done;
    await expect(again).toBeVisible();
  };

  await field.fill(`A larger button ${word}`);
  await sendIntoTheDark();
  await field.fill(`A larger button ${word} and a bell\n`);
  await page.getByLabel('Phone', { exact: true }).check();
  await button.click();
  await expect(page.getByText('It is on the list.')).toBeVisible();
  await expect(field).toHaveValue('');
  await expect(again).toHaveCount(0);
  expect(await list()).toEqual([[`A larger button ${word} and a bell`, 'phone']]);

  // Something else is the next thing, and does not take the place of the first.
  await field.fill(`A dark look ${word}`);
  await sendIntoTheDark();
  await field.fill(`A page for prices ${word}`);
  await button.click();
  await expect(field).toHaveValue('');
  expect(await list()).toEqual([
    [`A page for prices ${word}`, 'both'],
    [`A dark look ${word}`, 'both'],
    [`A larger button ${word} and a bell`, 'phone'],
  ]);

  // Somebody has begun with the first words, so they stay as they are.
  await field.fill(`Bigger pictures ${word}`);
  await sendIntoTheDark();
  const { changes } = await admin.ask('GET /v1/admin/changes');
  const path = { changeId: changes.find(({ text }) => text.startsWith('Bigger'))?.id ?? '' };
  await admin.ask('PATCH /v1/admin/changes/{changeId}', { path, body: { state: 'doing' } });
  await field.fill(`Bigger pictures ${word} in the search`);
  await button.click();
  await expect(field).toHaveValue('');
  await expect(page.getByText('We have begun with this already')).toHaveCount(0);
  expect((await list()).slice(0, 2)).toEqual([
    [`Bigger pictures ${word} in the search`, 'both'],
    [`Bigger pictures ${word}`, 'both'],
  ]);
});

test('what is typed while a change is on its way stays, and is added to it', async ({ people }) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  const word = letters();
  const field = page.getByLabel('In your own words');
  const button = page.getByRole('button', { name: 'Put it on the list' });
  const { promise: mayGo, resolve: letGo } = Promise.withResolvers<void>();
  await page.route('**/v1/admin/changes', async (route) => {
    if (route.request().method() === 'POST') await mayGo;
    await route.fallback();
  });
  await field.fill(`A larger button ${word}`);
  await button.click();
  await field.fill(`A larger button ${word} and a bell`);
  letGo();
  await expect(page.getByText('It is on the list.')).toBeVisible();
  await expect(field).toHaveValue(`A larger button ${word} and a bell`);
  await button.click();
  await expect(field).toHaveValue('');
  const mine = page.getByRole('listitem').filter({ hasText: word });
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText('and a bell');
});

test('the list says how far each change is, and what we answer', async ({ people }) => {
  const { admin, word } = await addWishes(people);
  const page = await admin.open('/admin');
  const wish = (text: string) => page.getByRole('listitem').filter({ hasText: `${text} ${word}` });
  await expect(wish('easier to find')).toContainText('New');
  await expect(wish('side by side')).toContainText('In work');
  await expect(wish('larger')).toContainText(/Live.*in version 1\.2\.0/);
  await expect(wish('larger')).toContainText('Our answer: It is a third larger now');
  await expect(wish('for the evening')).toContainText('Not now');
  await expect(wish('side by side').getByRole('button')).toHaveCount(0);
  const order = await page.getByRole('listitem').filter({ hasText: word }).allInnerTexts();
  expect(order.map((text) => /New|In work|Live|Not now/.exec(text)?.[0])).toEqual([
    'New',
    'In work',
    'Not now',
    'Live',
  ]);
  await wish('easier to find').scrollIntoViewIfNeeded();
  await check(page);
  await takePicture(page, 'dashboard-changes');
});

test('the way there is in the menu of a computer, and under the account on a phone', async ({
  people,
}) => {
  const [admin, buyer] = [await people.addAdmin(), await people.addPerson()];
  const page = await admin.open('/cards');
  const entries = menu(page).getByRole('listitem');
  await expect(entries).toHaveCount(5);
  await expect(menu(page).getByRole('link', { name: 'Dashboard' })).toHaveCount(0); // not for a screen reader either
  // The menu of the web server is that of a stranger. While the app puts its own in place, an entry can go.
  await expect(menu(page).getByRole('link', { name: 'Collection' })).toBeVisible();
  const boxes = await entries.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().y));
  expect(new Set(boxes).size).toBe(1); // all in one line
  await page.goto('/account');
  await page.getByRole('link', { name: 'Owner dashboard' }).click();
  await expect(page).toHaveURL('/admin');

  // Home and the five others of a buyer, and this one.
  await page.setViewportSize({ width: 1_280, height: 800 });
  await expect(entries).toHaveCount(7);
  const link = menu(page).getByRole('link', { name: 'Dashboard' });
  await expect(link).toHaveAttribute('aria-current', 'page');
  await menu(page).getByRole('link', { name: 'Cards', exact: true }).click();
  await expect(link).not.toHaveAttribute('aria-current');
  await link.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');

  const other = await buyer.open('/admin');
  await other.setViewportSize({ width: 1_280, height: 800 });
  await expect(other.getByRole('heading', { level: 1 })).toHaveText('This is not here.');
  await expect(menu(other).getByRole('listitem')).toHaveCount(6);
  await expect(other.getByText('Dashboard')).toHaveCount(0);
});
