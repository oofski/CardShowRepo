import type { Page, Request } from '@playwright/test';

import type { Routes } from '../../apps/web/src/api/schema.ts';
import { check, expect as quickExpect, letters, takePicture, test } from './person.ts';

// The lists of people in the dashboard. All tests share one database, so a test that counts gets its people from the
// test, in place of the API. What the API finds is in apps/api/test/admin-people.test.ts.

const expect = quickExpect.configure({ timeout: 20_000 });
test.describe.configure({ timeout: 120_000 });

const PEOPLE = 'POST /v1/admin/people/search';
const WAITLIST = 'POST /v1/admin/waitlist/search';
type Person = Routes[typeof PEOPLE]['answer']['people'][number];
type Waiting = Routes[typeof WAITLIST]['answer']['people'][number];

const HOUR = 60 * 60_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const phoneOf = (n: number) => `+1202555${String(100 + (n % 100)).padStart(4, '0')}`;
const NAMES =
  'Jordan Lee,Sam Field,Dallas Cards,Casey Fox,Pat Rivera,Lone Star Slabs,Kim Park'.split(',');
/** As long as an email, a name and a short name can be. */
const LONG = {
  email: `${'bartholomew.featherstonehaugh.'.repeat(2)}cards@${'collectibles-of-north-texas.'.repeat(5)}example.com`,
  displayName: 'Bartholomew Featherstonehaugh-Cholmondeley Cards X',
  handle: 'featherstonehaugh_20',
};

function makePeople(count: number): Person[] {
  return Array.from({ length: count }, (_, n) => {
    const name = NAMES[n % NAMES.length] ?? '';
    const hasShop = n % 3 === 2;
    return {
      handle: `${name.toLowerCase().replaceAll(' ', '_')}_${n}`,
      displayName: name,
      email: n % 6 === 5 ? null : `${name.toLowerCase().replaceAll(' ', '.')}${n}@example.com`,
      phone: n % 4 === 3 ? null : phoneOf(n),
      status: n % 9 === 4 ? 'suspended' : 'active',
      hasShop,
      cardsForSale: hasShop ? n * 7 : 0,
      createdAt: ago(n * 31),
      ...(n === 2 && LONG),
    } as const;
  });
}
function makeWaiting(count: number): Waiting[] {
  return makePeople(count).map(({ email, phone, createdAt }, n) => {
    const said = n % 5 === 3;
    return {
      email: email ?? `somebody${n}@example.com`,
      phone,
      sells: said,
      buys: false,
      runsShows: said,
      place: said ? 'Plano, Texas' : null,
      hasAccount: n % 4 === 1,
      createdAt,
    };
  });
}

/** Answers in place of the API, page after page. `asked`: what each request had in its body. */
async function answer<T>(page: Page, path: string, people: T[]) {
  const asked: { q?: string; show?: string; after?: string; limit?: number }[] = [];
  await page.context().route(
    (url) => url.pathname === path,
    (route) => {
      const body = route.request().postDataJSON() as (typeof asked)[number];
      asked.push(body);
      const from = Number(body.after ?? 0);
      const to = from + (body.limit ?? 30);
      return route.fulfill({
        headers: { 'access-control-allow-origin': new URL(page.url()).origin },
        json: {
          people: people.slice(from, to),
          count: people.length,
          next: to < people.length ? String(to) : null,
        },
      });
    },
  );
  return asked;
}
const [PEOPLE_PATH, WAITLIST_PATH] = [PEOPLE, WAITLIST].map((route) => route.split(' ')[1] ?? '');
const showPeople = (page: Page, count: number) =>
  answer(page, PEOPLE_PATH ?? '', makePeople(count));
/** `all`: whoever is taken out of it later is gone from the answers after that. */
async function showWaiting(page: Page, count: number, all = makeWaiting(count)) {
  const said = { sells: 0, buys: 0, runsShows: 0 };
  await page.context().route('**/v1/admin/waitlist', (route) => {
    const withPhone = all.filter(({ phone }) => phone !== null).length;
    return route.fulfill({
      headers: { 'access-control-allow-origin': new URL(page.url()).origin },
      json: { all: all.length, withPhone, ...said },
    });
  });
  return answer(page, WAITLIST_PATH ?? '', all);
}

const section = (page: Page, name: string) =>
  page
    .locator('section section')
    .filter({ has: page.getByRole('heading', { level: 3, name, exact: true }) });
/** Without the line with the names of the columns. */
const rows = (page: Page) =>
  page.getByRole('row').filter({ hasNot: page.getByRole('columnheader') });
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
/** Those of one list. The dashboard has three: whoever waits, everybody with an account, and our own team. */
const listed = (page: Page, list?: string) =>
  (list === undefined ? page : section(page, list))
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader') });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });

const SIZES = [
  [390, 100],
  [320, 100],
  [1_200, 100],
  [1_440, 100],
  [390, 200],
  [320, 200],
  [1_200, 200],
] as const;
/** On every screen, with a picture of the whole page. No text goes beyond the sides of its list. */
async function checkSizes(page: Page, name: string): Promise<void> {
  for (const [width, text] of SIZES) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = percent === 100 ? '' : `${percent}%`;
    }, text);
    await check(page);
    const cut = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('.people :is(th, td:not(.people-off))'))
        .filter((cell) => {
          const box = cell.closest('.people')?.getBoundingClientRect();
          const { left, right, width: wide } = cell.getBoundingClientRect();
          return (
            wide > 1 &&
            (cell.scrollWidth > cell.clientWidth + 1 ||
              left < (box?.left ?? 0) - 0.5 ||
              right > (box?.right ?? 0) + 0.5)
          );
        })
        .map((cell) => cell.outerHTML.slice(0, 160)),
    );
    expect(cut, `${name} at ${width} px and ${text} %`).toEqual([]);
    if (process.env['PEOPLE_PICTURES'] !== undefined) {
      const height = await page.evaluate(async () => {
        await document.fonts.ready;
        return document.documentElement.scrollHeight;
      });
      await page.setViewportSize({ width, height });
      await page.screenshot({
        path: `${process.env['PEOPLE_PICTURES']}/${name}-${width}${text === 100 ? '' : '-large'}.png`,
        animations: 'disabled',
        scale: 'css',
      });
    }
  }
  await page.evaluate(() => document.documentElement.removeAttribute('style'));
  await page.setViewportSize({ width: 390, height: 844 });
}

test('the dashboard shows who is new, and leads to everybody', async ({ people }) => {
  const page = await (await people.addAdmin()).open('/health');
  const [asked, waiting] = [await showPeople(page, 60), await showWaiting(page, 60)];
  await page.goto('/admin');
  const titles = page.getByRole('heading', { level: 2 });
  await expect(titles).toHaveText(['Business', 'Testing mode', 'People', 'Operations', 'Changes']);

  const list = section(page, 'Waitlist');
  await expect(list).toContainText('60 people');
  await expect(listed(page, 'Waitlist')).toHaveCount(5);
  await expect(listed(page, 'Everybody with an account')).toHaveCount(5);
  await expect(list.getByRole('row', { name: /^jordan\.lee0@example\.com/ })).toContainText(
    '(202) 555-0100',
  );
  await expect(list.getByRole('button')).toHaveCount(0); // taking somebody off is a page further
  const accounts = section(page, 'Everybody with an account');
  await expect(accounts).toContainText('60 people');
  const first = accounts.getByRole('row', { name: /^Jordan Lee/ });
  await expect(first).toContainText('@jordan_lee_0');
  await expect(first).toContainText('jordan.lee0@example.com');
  await expect(first).toContainText('(202) 555-0100');
  await expect(accounts.getByText('Shop', { exact: true })).toHaveCount(1);
  await expect(accounts.getByText('Locked', { exact: true })).toHaveCount(1);
  expect([asked, waiting]).toEqual([[{ limit: 5 }], [{ limit: 5 }]]);
  await expect(page.getByLabel('Find a person')).toHaveCount(0); // the search of the list has its place

  // The numbers of the business lead there too.
  for (const [name, href] of [
    ['People', '/admin/people'],
    ['New people', '/admin/people'],
    ['Waitlist', '/admin/waitlist'],
  ] as const) {
    const link = page.getByRole('term').getByRole('link', { name, exact: true });
    await expect(link).toHaveAttribute('href', href);
    // With a keyboard the frame goes around the tile, and not through its number.
    await page.keyboard.press('Tab');
    await link.focus();
    const frame = await link.evaluate((element) => [
      getComputedStyle(element).outlineStyle,
      getComputedStyle(element, '::after').outlineStyle,
      getComputedStyle(element, '::after').outlineWidth,
    ]);
    expect(frame).toEqual(['none', 'solid', '3px']);
  }
  await first.click();
  await expect(page).toHaveURL('/admin/people/jordan_lee_0');
  await page.goBack();
  await page.getByRole('link', { name: 'See all with an account' }).click();
  await expect(page).toHaveURL('/admin/people');
  await page.goBack();
  await page.getByRole('link', { name: 'See all on the waitlist' }).click();
  await expect(page).toHaveURL('/admin/waitlist');
});

test('the lists say so when nobody is there', async ({ people }) => {
  const page = await (await people.addAdmin()).open('/health');
  await showPeople(page, 0);
  await showWaiting(page, 0);
  await page.goto('/admin');
  await expect(section(page, 'Waitlist')).toContainText('Nobody has joined yet.');
  await expect(section(page, 'Everybody with an account')).toContainText(
    'Nobody has an account yet.',
  );
  await expect(page.getByRole('link', { name: /^See all/ })).toHaveCount(0);
  await page.goto('/admin/waitlist');
  await expect(page.getByText('Nobody has joined yet.')).toBeVisible();
  await page.goto('/admin/people?show=locked');
  await expect(page.getByText('Nobody is locked out.')).toBeVisible();
  await page.getByRole('button', { name: 'Shops' }).click();
  await expect(page.getByText('Nobody has a shop yet.')).toBeVisible();
  await page.getByLabel('Search people').fill('zzz');
  await page.getByLabel('Search people').press('Enter');
  await expect(page.getByText(/^Nobody fits\./)).toBeVisible();
});

for (const count of [0, 1, 5, 60]) {
  test(`everything is easy to read with ${count} people`, async ({ people }) => {
    const page = await (await people.addAdmin()).open('/health');
    await showPeople(page, count);
    await showWaiting(page, count);
    for (const [path, name, more] of [
      ['/admin', 'dashboard', undefined],
      ['/admin/people', 'people', 'Show more'],
      ['/admin/waitlist', 'waitlist', 'Show more'],
    ] as const) {
      await page.goto(path);
      if (more && count > 30) await expect(rows(page)).not.toHaveCount(0);
      // The next page comes by itself before somebody is at the end.
      if (more && count > 30) await rows(page).last().scrollIntoViewIfNeeded();
      if (path !== '/admin') await expect(listed(page)).toHaveCount(count);
      else {
        for (const list of ['Waitlist', 'Everybody with an account']) {
          await expect(listed(page, list)).toHaveCount(Math.min(count, 5));
        }
        await expect(listed(page, 'Your team')).not.toHaveCount(0);
        await expect(page.getByRole('heading', { name: 'Is everything running?' })).toBeVisible();
      }
      await checkSizes(page, `${name}-${count}`);
    }
  });
}

test('an admin finds somebody by their number, opens their page and comes back to the search', async ({
  people,
}) => {
  const [admin, seller] = [
    await people.addAdmin(),
    await people.addSeller({ displayName: 'Sam Field' }),
  ];
  for (let n = 0; n < 2; n += 1) await people.addItem(seller);
  const { phone } = await admin.ask('GET /v1/admin/users/{handle}', {
    path: { handle: seller.handle },
  });
  const page = await admin.open('/admin/people');
  const requests: Request[] = [];
  page.on('request', (request) => requests.push(request));
  const field = page.getByLabel('Search people');

  // As somebody would read it from a paper.
  const typed = (phone ?? '').replace(/^\+(\d{3})(\d{3})(\d+)$/, '+$1 ($2) $3');
  expect(typed).toContain('(');
  await field.fill(typed);
  await field.press('Enter');
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByRole('status').filter({ hasText: '1 person' })).toBeVisible();
  await expect(row(page, 'Sam Field')).toContainText(seller.email);
  await expect(row(page, 'Sam Field')).toContainText('Shop');
  await expect(row(page, 'Sam Field').getByRole('cell', { name: /^2/ })).toHaveCount(1);
  await expect(page).toHaveURL('/admin/people');

  for (const words of [seller.email.toUpperCase(), `@${seller.handle}`]) {
    await field.fill(words);
    await field.press('Enter');
    await expect(rows(page)).toHaveCount(1);
    await expect(row(page, 'Sam Field')).toBeVisible();
  }
  await page.getByRole('button', { name: 'Locked' }).click();
  await expect(page.getByText(/^Nobody fits\./)).toBeVisible();
  await expect(page).toHaveURL('/admin/people?show=locked');
  await page.getByRole('button', { name: 'Shops' }).click();
  await row(page, 'Sam Field').click();
  await expect(page).toHaveURL(`/admin/people/${seller.handle}`);
  const about = page.locator('dl > div');
  await expect(about.filter({ hasText: /^Email/ })).toHaveText(`Email${seller.email} Confirmed`);
  await expect(about.filter({ hasText: /^Phone/ })).toHaveText(`Phone number${phone} Confirmed`);
  // With figures of equal width a hyphen is so wide that it looks as if there were spaces around it.
  for (const text of [seller.email, phone ?? ''])
    await expect(about.getByText(text)).toHaveCSS('font-variant-numeric', 'normal');
  await check(page);
  await takePicture(page, 'admin-person-contacts');

  await page.goBack();
  await expect(field).toHaveValue(`@${seller.handle}`);
  await expect(page.getByRole('button', { name: 'Shops' })).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page)).toHaveCount(1);
  // Whoever comes to the list anew begins anew.
  await page.getByRole('button', { name: 'Back' }).click();
  await page.goto('/admin/people');
  await expect(field).toHaveValue('');

  // Servers between us write addresses down.
  const digits = (phone ?? '').slice(-6);
  const addresses = requests.map((request) => decodeURIComponent(request.url()));
  for (const secret of [seller.email, seller.email.split('@')[0] ?? '', digits])
    expect(addresses.filter((url) => url.toLowerCase().includes(secret))).toEqual([]);
  expect(requests.some((request) => request.postData()?.includes(digits))).toBe(true);
});

for (const [name, link, label] of [
  ['people', 'See all with an account', 'Search people'],
  ['waitlist', 'See all on the waitlist', 'Search the waitlist'],
] as const) {
  test(`the way back leads to the ${name} as they were, with their search and never with another one`, async ({
    people,
  }) => {
    const page = await (await people.addAdmin()).open('/health');
    await page.setViewportSize({ width: 1_200, height: 800 });
    await showPeople(page, 60);
    await showWaiting(page, 60);
    await page.goto('/admin');
    const field = page.getByLabel(label);
    const dashboard = page.getByRole('link', { name: 'Dashboard' });
    const seeAll = page.getByRole('link', { name: link });
    const isOpen = () => expect(rows(page)).not.toHaveCount(0);

    await seeAll.click();
    await field.fill('sam');
    await field.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: '60 people' })).toBeVisible();
    await dashboard.click();
    await seeAll.click();
    await expect(field).toHaveValue(''); // whoever opens the list anew begins anew
    await isOpen();
    await rows(page).nth(20).scrollIntoViewIfNeeded();
    const place = await page.evaluate(() => scrollY);
    expect(place).toBeGreaterThan(0);

    await (name === 'people' ? rows(page).nth(20) : dashboard).click();
    await expect(heading(page)).toHaveText(name === 'people' ? 'Person' : 'Dashboard');
    await page.goBack();
    await expect(field).toHaveValue('');
    await isOpen();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(place);

    // Further back is the list with the search.
    await page.goBack();
    await expect(heading(page)).toHaveText('Dashboard');
    await page.goBack();
    await expect(field).toHaveValue('sam');
    await isOpen();
    await page.goForward();
    await expect(heading(page)).toHaveText('Dashboard');
    await page.goForward();
    await expect(field).toHaveValue('');
  });
}

test('somebody without a second contact has none on their page', async ({ people }) => {
  const [admin, person] = [await people.addAdmin(), await people.addPerson({ hasPhone: false })];
  const page = await admin.open(`/admin/people/${person.handle}`);
  const about = page.locator('dl > div');
  await expect(about.filter({ hasText: /^Phone/ })).toHaveText(
    'Phone numberNone that is confirmed',
  );
  await expect(about.filter({ hasText: /^Email/ })).toContainText(person.email);
});

test('an admin finds somebody on the waitlist, and takes them off from their row', async ({
  people,
  world,
}) => {
  const admin = await people.addAdmin();
  const name = letters();
  const [email, other] = [`${name}.a@example.com`, `${name}.b@example.com`];
  const member = await people.addPerson();
  await admin.ask('POST /v1/waitlist', {
    body: { email, phone: '+12025550100', sells: true, place: 'Plano' },
  });
  for (const one of [other, member.email])
    await admin.ask('POST /v1/waitlist', { body: { email: one } });
  const page = await admin.open('/admin/waitlist');
  const addresses: string[] = [];
  page.on('request', (request) => addresses.push(request.url()));
  const field = page.getByLabel('Search the waitlist');
  await field.fill(member.email);
  await field.press('Enter');
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, member.email)).toContainText('Has an account');
  await field.fill(name.toUpperCase());
  await field.press('Enter');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole('status').filter({ hasText: '2 people' })).toBeVisible();
  await expect(row(page, email)).toContainText('(202) 555-0100');
  await expect(row(page, email)).toContainText('Sells cards · Plano');
  await expect(row(page, email)).not.toContainText('Has an account');
  await expect(row(page, other)).not.toContainText('·');
  await expect(page).toHaveURL('/admin/waitlist');

  await page.getByRole('button', { name: `Take ${email} off the list` }).click();
  const sheet = dialog(page, 'Take somebody off');
  await expect(sheet.getByLabel('Their whole address')).toHaveValue(email);
  await check(page);
  await sheet.getByRole('button', { name: 'Take them off' }).click();
  await expect(sheet.getByRole('status')).toContainText(`${email} is off the list.`);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, other)).toBeVisible();
  const left = await world.query('select email from app.waitlist where email like $1', [
    `${name}%`,
  ]);
  expect(left).toEqual([{ email: other }]);
  // The button above the list knows nobody.
  await page.getByRole('button', { name: 'Take somebody off' }).click();
  await expect(sheet.getByLabel('Their whole address')).toHaveValue('');
  expect(addresses.filter((url) => url.toLowerCase().includes(name))).toEqual([]);
});

test('whoever was taken off is gone at once, also on slow Wi-Fi, and the numbers are new', async ({
  people,
}) => {
  const page = await (await people.addAdmin()).open('/health');
  const all = makeWaiting(60);
  await showPeople(page, 0);
  await showWaiting(page, 60, all);
  await page.context().route('**/v1/admin/waitlist/removal', (route) => {
    all.splice(1, 1);
    return route.fulfill({
      headers: { 'access-control-allow-origin': new URL(page.url()).origin },
      json: { wasThere: true },
    });
  });
  let asked = 0;
  page.on('request', (request) => {
    if (request.url().includes('/v1/admin/business')) asked += 1;
  });
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Right now' })).toBeVisible();
  expect(asked).toBe(1);
  await page.getByRole('link', { name: 'See all on the waitlist' }).click();
  const field = page.getByLabel('Search the waitlist');
  await field.fill('example');
  await field.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: '60 people' })).toBeVisible();
  await rows(page).last().scrollIntoViewIfNeeded();
  await expect(rows(page)).toHaveCount(60);

  // From now on no list arrives before the test says so.
  const wifi = Promise.withResolvers<void>();
  let isWaiting = false;
  await page.context().route(
    (url) => url.pathname === WAITLIST_PATH,
    async (route) => {
      isWaiting = true;
      await wifi.promise;
      return route.fallback();
    },
  );
  const { email = '' } = all[1] ?? {};
  await page.getByRole('button', { name: `Take ${email} off the list` }).click();
  const sheet = dialog(page, 'Take somebody off');
  // As somebody can also type it.
  await sheet.getByLabel('Their whole address').fill(` ${email.toUpperCase()} `);
  await sheet.getByRole('button', { name: 'Take them off' }).click();
  await expect(sheet.getByRole('status')).toContainText('is off the list.');
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(row(page, email)).toHaveCount(0, { timeout: 2_000 });
  await expect(rows(page)).toHaveCount(59);
  await expect(page.getByRole('status').filter({ hasText: '59 people' })).toBeVisible();
  expect(isWaiting).toBe(true);
  wifi.resolve();
  await expect(rows(page)).toHaveCount(59);

  // The tile and the box of the dashboard say the same.
  await page.goBack();
  await expect(section(page, 'Waitlist')).toContainText('59 people');
  await expect.poll(() => asked).toBe(2);
});

/** Everything that the browser has kept on the phone, as one text. */
const keptOnPhone = (page: Page) =>
  page.evaluate(async () => {
    const files = await Promise.all(
      (await caches.keys()).map(async (cacheName) => {
        const cache = await caches.open(cacheName);
        const answers = await Promise.all(
          (await cache.keys()).map(async (request) => {
            const answer = await cache.match(request);
            const isText = !/\.(?:woff2|wasm|png)$/.test(request.url);
            return request.url + (isText ? await answer?.text() : '');
          }),
        );
        return answers.join('\n');
      }),
    );
    const open = (name: string) =>
      new Promise<IDBDatabase>((resolve, reject) => {
        const asked = indexedDB.open(name);
        asked.addEventListener('success', () => resolve(asked.result));
        asked.addEventListener('error', () => reject(new Error(String(asked.error))));
      });
    const read = (store: IDBObjectStore) =>
      new Promise<unknown[]>((resolve, reject) => {
        const asked = store.getAll();
        asked.addEventListener('success', () => resolve(asked.result));
        asked.addEventListener('error', () => reject(new Error(String(asked.error))));
      });
    const databases = await Promise.all(
      (await indexedDB.databases()).map(async ({ name = '' }) => {
        const database = await open(name);
        const stores = [...database.objectStoreNames];
        if (stores.length === 0) return '';
        const work = database.transaction(stores);
        const all = await Promise.all(stores.map((store) => read(work.objectStore(store))));
        database.close();
        return JSON.stringify(all);
      }),
    );
    const storage = JSON.stringify([
      Object.entries(localStorage),
      Object.entries(sessionStorage),
      history.state,
    ]);
    return [document.cookie, storage, ...files, ...databases].join('\n').toLowerCase();
  });

test('nobody of the lists stays on the phone, also not without a connection or after signing out', async ({
  people,
}) => {
  const [admin, person] = [
    await people.addAdmin(),
    await people.addPerson({ displayName: `Quill ${letters()}` }),
  ];
  const waiting = `${letters()}@example.com`;
  await admin.ask('POST /v1/waitlist', { body: { email: waiting } });
  const page = await admin.open('/admin/waitlist');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await expect(row(page, waiting)).toBeVisible();
  await page.goto('/admin/people');
  const field = page.getByLabel('Search people');
  await field.fill(person.email);
  await field.press('Enter');
  await expect(rows(page)).toHaveCount(1);
  await page.goto('/admin');
  await expect(section(page, 'Waitlist').getByRole('row').first()).toBeVisible();
  const expectNothing = async () => {
    const kept = await keptOnPhone(page);
    expect(kept).toContain('/shell'); // it does read what the app has kept
    for (const secret of [person.email, waiting]) expect(kept).not.toContain(secret);
  };
  await expectNothing();

  await page.context().setOffline(true);
  await page.goto('/admin/people');
  await expect(heading(page)).toHaveText('People');
  await expect(page.getByText(/No connection/).first()).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('@');
  await page.context().setOffline(false);

  await page.goto('/admin/people');
  await expect(rows(page)).not.toHaveCount(0);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL('/cards');
  await expectNothing();
  await page.goBack();
  await page.goto('/admin/people');
  await expect(heading(page)).not.toHaveText('People');
  await expect(page.locator('body')).not.toContainText('@');
});

test('whoever is no admin gets none of these pages', async ({ people }) => {
  const seller = await people.addSeller();
  const page = await seller.open('/account');
  await expect(heading(page)).toHaveText('Your account');
  for (const path of ['/admin/people', '/admin/waitlist']) {
    await page.goto(path);
    await expect(heading(page)).not.toHaveText(/^(People|Waitlist)$/);
    await expect(page.getByRole('table')).toHaveCount(0);
  }
  for (const route of [PEOPLE, WAITLIST] as const)
    await expect(seller.ask(route, { body: {} })).rejects.toThrow(/403 .*forbidden/);
});
