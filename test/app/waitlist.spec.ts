import { readFile } from 'node:fs/promises';

import type { Page, Request } from '@playwright/test';
import sharp from 'sharp';

import { LAWYERS_TEXT, test as hosted } from './front.ts';
import {
  check,
  cutConnection,
  expect,
  letters,
  loseAnswer,
  refuse,
  restoreConnection,
  takePicture,
  test,
  type World,
} from './person.ts';

// Whoever wants to hear when the app opens, and the admin who writes to them. All tests share one list, so nothing here
// counts everybody on it.

const JOIN = 'POST /v1/waitlist';
const HELP = 'help@example.com';

const WRONG = 'This is not a whole email address. Look for a typing mistake.';
const PLACE_WRONG = 'We cannot save this. Type only the name of the city or the show.';
const SILENT = `No answer came. Are you online? You can send it again: nobody is on the list twice. Or write to ${HELP}.`;
const OURS = `This did not work, and it is not your fault. Try again in a minute, or write to ${HELP}.`;
const FULL = (time: string) =>
  `Too many people are joining at this moment. Try again in ${time}, or write to ${HELP}.`;

const newEmail = () => `${letters()}@example.com`;
const emailField = (page: Page) => page.getByLabel('Your email');
const placeField = (page: Page) => page.getByLabel(/^Your city/);
const button = (page: Page) => page.getByRole('main').getByRole('button');
const alert = (page: Page) => page.getByRole('main').getByRole('alert');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });

const rowsOf = (world: World, email: string) =>
  world.query('select sells, buys, runs_shows, place from app.waitlist where email = $1', [email]);

/** The requests with which somebody joins. */
function countJoins(page: Page): Request[] {
  const joins: Request[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/v1/waitlist') && request.method() === 'POST') joins.push(request);
  });
  return joins;
}

/** Fills in everything. */
async function fill(page: Page, email: string): Promise<void> {
  await emailField(page).fill(email);
  await page.getByLabel('I sell at shows').check();
  await placeField(page).fill('Plano, Texas');
}
async function expectKept(page: Page, email: string): Promise<void> {
  await expect(emailField(page)).toHaveValue(email);
  await expect(page.getByLabel('I sell at shows')).toBeChecked();
  await expect(placeField(page)).toHaveValue('Plano, Texas');
}

/** Everything that the phone has kept of this page. */
const keptOnPhone = (page: Page) =>
  page.evaluate(async () => ({
    cookies: document.cookie,
    storage: [...Object.keys(localStorage), ...Object.keys(sessionStorage)],
    databases: (await indexedDB.databases()).map(({ name }) => name),
    caches: await caches.keys(),
    workers: (await navigator.serviceWorker.getRegistrations()).length,
  }));
const NOTHING = { cookies: '', storage: [], databases: [], caches: [], workers: 0 };

test('somebody joins, and their email is in our list and nowhere else @iphone', async ({
  page,
  world,
}) => {
  const email = newEmail();
  const joins = countJoins(page);
  const others: string[] = [];
  page.on('request', (request) => {
    const all = [request.url(), JSON.stringify(request.headers()), request.postData()].join(' ');
    if (!joins.includes(request)) others.push(all);
  });
  await page.goto('/waitlist#selling'); // as the links on the page for sellers
  await expect(page).toHaveTitle('Join the waitlist · Dealt Cards');
  await expect(page.getByLabel('I sell at shows')).toBeChecked();
  await expect(page.getByLabel('I buy')).not.toBeChecked();
  await emailField(page).fill(` ${email.toUpperCase()}`);
  await placeField(page).fill('Plano, Texas');
  await placeField(page).press('Enter');
  await expect(heading(page)).toHaveText('You are on the list.');
  await expect(heading(page)).toBeFocused();
  await expect(page.getByRole('main')).toContainText(
    `We write to ${email.toUpperCase()} when Dealt Cards opens.`,
  );
  await expect(emailField(page)).toHaveCount(0);
  expect(await rowsOf(world, email)).toEqual([
    { sells: true, buys: false, runs_shows: false, place: 'Plano, Texas' },
  ]);
  expect(joins).toHaveLength(1);
  expect(joins[0]?.url()).not.toContain('?');
  expect(others.filter((one) => one.toLowerCase().includes(email))).toEqual([]);
  expect(new URL(page.url()).search).toBe('');
  expect(await keptOnPhone(page)).toEqual(NOTHING);

  // Back to it from another page: nothing goes out again, whether the browser has kept the page or loads it anew.
  await page.getByRole('link', { name: 'Dealt Cards' }).click();
  await expect(page).toHaveURL('/');
  await page.goBack();
  await expect(page).toHaveURL('/waitlist');
  await expect(heading(page)).toBeVisible();
  expect(joins).toHaveLength(1);
});

test('the same email a second time gets the same words, and only adds', async ({ page, world }) => {
  const email = newEmail();
  for (const label of ['I buy', 'I run shows']) {
    await page.goto('/waitlist');
    await page.getByLabel(label).check();
    await emailField(page).fill(email);
    await button(page).click();
    await expect(page.getByRole('main')).toContainText(
      `We write to ${email} when Dealt Cards opens.`,
    );
  }
  // The next one at this table can join.
  await page.getByRole('contentinfo').getByRole('link', { name: 'Join the waitlist' }).click();
  await expect(emailField(page)).toHaveValue('');
  await expect(page.getByLabel('I run shows')).not.toBeChecked();
  await expect(button(page)).toBeEnabled();
  expect(await rowsOf(world, email)).toEqual([
    { sells: false, buys: true, runs_shows: true, place: null },
  ]);
});

test('several taps make one request, and the page says that it works', async ({ page, world }) => {
  const email = newEmail();
  const { promise: isLetGo, resolve: letGo } = Promise.withResolvers<void>();
  await page.route('**/v1/waitlist', async (route) => {
    await isLetGo;
    await route.continue();
  });
  const joins = countJoins(page);
  await page.goto('/waitlist');
  await fill(page, email);
  await button(page).dblclick();
  await expect(button(page)).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByRole('main').getByRole('status')).toHaveText('One moment, please.');
  await button(page).click({ force: true });
  await emailField(page).press('Enter');
  await check(page);
  await takePicture(page, 'waitlist-sending');
  letGo();
  await expect(heading(page)).toHaveText('You are on the list.');
  expect(joins).toHaveLength(1);
  expect(await rowsOf(world, email)).toHaveLength(1);
});

test('a wrong field says what is wrong, and gets the focus', async ({ page, world }) => {
  const joins = countJoins(page);
  await page.goto('/waitlist');
  const says = async (field: typeof emailField, text: string) => {
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(field(page)).toHaveAccessibleDescription(text);
  };
  await button(page).click();
  await says(emailField, 'Type your email address.');
  await fill(page, 'sam.example.com');
  await button(page).click();
  await says(emailField, WRONG);
  // The same mistake again leads there again.
  await button(page).click();
  await says(emailField, WRONG);
  await expectKept(page, 'sam.example.com');
  await check(page);
  expect(joins).toHaveLength(0);

  // A browser finds nothing wrong with these two, and the API does.
  await emailField(page).fill('sam@example');
  await button(page).click();
  await expect.poll(() => joins.length).toBe(1);
  await says(emailField, WRONG);
  const email = newEmail();
  await emailField(page).fill(email);
  await placeField(page).fill('\u202eonalP');
  await button(page).click();
  await says(placeField, PLACE_WRONG);
  await expect(emailField(page)).toHaveAttribute('aria-invalid', 'false');
  await check(page);
  expect(await rowsOf(world, email)).toEqual([]);
  await placeField(page).fill('Plano');
  await button(page).click();
  await expect(heading(page)).toHaveText('You are on the list.');
});

test('whoever sends it from the first field, far above the button, sees what happens', async ({
  page,
}) => {
  for (const [width, height] of [
    [375, 667],
    [390, 508], // what is left above the keyboard
    [1_366, 650],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/waitlist');
    const { promise: isOver, resolve: end } = Promise.withResolvers<void>();
    await page.route('**/v1/waitlist', async (route) => {
      await isOver;
      await route.abort();
    });
    await emailField(page).fill(newEmail());
    await emailField(page).press('Enter');
    await expect(button(page)).toHaveAttribute('aria-busy', 'true');
    await expect(button(page)).toBeInViewport({ ratio: 1 });
    await expect(button(page)).toBeFocused(); // which closes the keyboard of a phone
    end();
    await expect(alert(page)).toHaveText(SILENT);
    await expect(alert(page)).toBeInViewport({ ratio: 1 });
    await expect(button(page)).toBeInViewport({ ratio: 1 });
    await takePicture(page, `waitlist-low-window-${width}`);
    await page.unrouteAll();
  }
});

test('what went wrong does not push the button out of the window', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 500 });
  await page.goto('/waitlist');
  await emailField(page).fill(newEmail());
  await button(page).evaluate((node) => node.scrollIntoView({ block: 'end' }));
  await cutConnection(page);
  await button(page).click();
  await expect(alert(page)).toBeInViewport({ ratio: 1 });
  await expect(button(page)).toBeInViewport({ ratio: 1 });
});

test('a wrong field that has the focus already is read out, each time', async ({ page }) => {
  await page.goto('/waitlist');
  await emailField(page).fill('sam.example.com');
  await emailField(page).press('Enter');
  await expect(alert(page)).toHaveText(WRONG);
  // A screen reader only says what is new. The same words again have to be new too.
  const said = await alert(page).elementHandle();
  await emailField(page).fill('sam.example');
  await emailField(page).press('Enter');
  await expect.poll(() => said?.evaluate((node) => node.isConnected)).toBe(false);
  await expect(alert(page)).toHaveText(WRONG);
  await expect(emailField(page)).toBeFocused();

  // The API finds these two.
  await emailField(page).fill('sam@example');
  await emailField(page).press('Enter');
  await expect(emailField(page)).toBeFocused();
  await expect(alert(page)).toHaveText(WRONG);
  await emailField(page).fill(newEmail());
  await placeField(page).fill('\u202eonalP');
  await placeField(page).press('Enter');
  await expect(alert(page)).toHaveText(PLACE_WRONG);
  await expect(placeField(page)).toBeFocused();
});

test('a tick from the address is set once, and not again after going back', async ({
  page,
  world,
}) => {
  const email = newEmail();
  await page.goto('/waitlist#selling');
  await page.getByLabel('I sell at shows').uncheck();
  await page.getByLabel('I buy').check();
  await emailField(page).fill(email);
  await page.getByRole('link', { name: 'Dealt Cards' }).click();
  await expect(page).toHaveURL('/');
  await page.goBack();
  await expect(emailField(page)).toHaveValue(email);
  await expect(button(page)).toBeEnabled();
  await button(page).click();
  await expect(heading(page)).toHaveText('You are on the list.');
  expect(await rowsOf(world, email)).toEqual([
    { sells: false, buys: true, runs_shows: false, place: null },
  ]);
});

/** What a Wi-Fi answers that wants somebody to sign in first. */
const signInFirst = (page: Page) =>
  page.route('**/v1/waitlist', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Welcome</h1>' }),
  );
for (const [what, prepare, text] of [
  ['without a connection', cutConnection, SILENT],
  ['when the answer is lost', (page) => loseAnswer(page, JOIN), SILENT],
  ['when no answer comes for 20 seconds', (page) => page.route('**/v1/waitlist', () => {}), SILENT],
  ['on a Wi-Fi with a page to sign in', signInFirst, OURS],
  [
    'when too many join',
    (page) => refuse(page, JOIN, { status: 429, retryAfter: 87 }),
    FULL('2 minutes'),
  ],
  [
    'when some more join',
    (page) => refuse(page, JOIN, { status: 429, retryAfter: 2 }),
    FULL('a minute'),
  ],
  ['when the API has a mistake', (page) => refuse(page, JOIN, { status: 500 }), OURS],
  ['when the database is away', (page) => refuse(page, JOIN, { status: 503 }), OURS],
] satisfies [string, (page: Page) => Promise<unknown>, string][])
  test(`it says what happened, and keeps what was typed: ${what}`, async ({ page, world }) => {
    // The 20 seconds are over sooner here.
    await page.addInitScript(() => {
      const wait = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms) => wait(ms === 20_000 ? 1_000 : 0);
    });
    const email = newEmail();
    await page.goto('/waitlist');
    await fill(page, email);
    await prepare(page);
    await button(page).click();
    await expect(alert(page)).toHaveText(text);
    await expect(button(page)).toBeFocused();
    await expectKept(page, email);
    await check(page);
    // Whoever tries it again gets there.
    await page.unrouteAll();
    await restoreConnection(page);
    await button(page).click();
    await expect(heading(page)).toHaveText('You are on the list.');
    await expect(alert(page)).toHaveCount(0);
    expect(await rowsOf(world, email)).toHaveLength(1);
  });

test('while the script is on its way nothing is sent, and what was typed stays', async ({
  page,
  world,
}) => {
  const { promise: isThere, resolve: arrive } = Promise.withResolvers<void>();
  await page.route('**/_next/static/**/*.js', async (route) => {
    await isThere;
    await route.continue();
  });
  const email = newEmail();
  const sent: string[] = [];
  await page.goto('/waitlist#buying', { waitUntil: 'commit' });
  await fill(page, email);
  await expect(button(page)).toBeDisabled();
  page.on('request', (request) => {
    if (request.resourceType() !== 'script' && request.resourceType() !== 'image')
      sent.push(request.url());
  });
  await emailField(page).press('Enter');
  await placeField(page).press('Enter');
  await button(page).click({ force: true });
  await takePicture(page, 'waitlist-before-script');
  await expect(page).toHaveURL('/waitlist#buying');
  expect(sent.filter((url) => !url.includes('/_next/static/'))).toEqual([]);
  arrive();
  await expect(button(page)).toBeEnabled();
  await expectKept(page, email);
  await expect(page.getByLabel('I buy')).toBeChecked();
  await button(page).click();
  await expect(heading(page)).toHaveText('You are on the list.');
  expect(await rowsOf(world, email)).toEqual([
    { sells: true, buys: true, runs_shows: false, place: 'Plano, Texas' },
  ]);
});

test.describe('without scripts', () => {
  test.use({ javaScriptEnabled: false });
  test('it names the help address, and sends nothing', async ({ page }) => {
    const email = newEmail();
    await page.goto('/waitlist');
    await expect(heading(page)).toHaveText('Join the waitlist.');
    const note = page.locator('noscript p');
    await expect(note).toBeVisible();
    await expect(note).toHaveText(
      `This form needs JavaScript. You can also write to ${HELP}, and we add you.`,
    );
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      'content',
      'Dealt Cards is coming soon. It is the convenient marketplace for card shows. Leave your email, and we write to you when it opens.',
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/waitlist$/);
    await emailField(page).fill(email);
    await emailField(page).press('Enter');
    await expect(button(page)).toBeDisabled();
    await expect(page).toHaveURL('/waitlist');
    await takePicture(page, 'waitlist-no-script');
  });
});

const SIZES = [
  { width: 390, text: 100 },
  { width: 320, text: 100 },
  { width: 1_200, text: 100 },
  { width: 390, text: 200 },
];
/** In every size, because a page that fits on one phone can be too wide for another. */
async function checkSizes(page: Page, name: string): Promise<void> {
  for (const { width, text } of SIZES) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
    await takePicture(page, text === 100 ? name : `${name}-large-text`);
  }
}

hosted(
  'it fits on every screen, also with long names, large text and a mistake',
  async ({ host, page }) => {
    const [APP_NAME, SUPPORT_EMAIL] = [
      'Lone Star Sports Card Exchange', // the longest that there can be
      'help@lonestarsportscardexchange.com',
    ];
    const legal = { 'privacy/2026-02-01.md': LAWYERS_TEXT };
    await host.deploy({ settings: { APP_NAME, SUPPORT_EMAIL }, legal });
    await page.goto('/waitlist');
    const main = page.getByRole('main');
    await expect(main).toContainText(`${APP_NAME} is coming soon.`);
    await expect(main).toContainText('We take you off the list after 365 days. To leave earlier,');
    await expect(main).toContainText('You have to be 18 or older.');
    await expect(main.getByRole('link')).toHaveText([SUPPORT_EMAIL, 'What we do with your data']);
    await checkSizes(page, 'waitlist');
    await emailField(page).fill('sam@');
    await button(page).click();
    await expect(emailField(page)).toBeFocused();
    await checkSizes(page, 'waitlist-wrong');
    const email = `${'sam'.repeat(20)}@${letters()}.example.com`;
    await emailField(page).fill(email);
    await cutConnection(page);
    await button(page).click();
    await expect(alert(page)).toContainText(SUPPORT_EMAIL);
    await checkSizes(page, 'waitlist-no-answer');
    await restoreConnection(page);
    await button(page).click();
    await expect(heading(page)).toBeFocused();
    await expect(main).toContainText(email);
    await checkSizes(page, 'waitlist-done');
  },
);

test('the picture ends in the colour of the page and not in an edge', async ({ page }) => {
  for (const width of [900, 1_440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/waitlist');
    const picture = page.locator('.pic');
    await picture.scrollIntoViewIfNeeded();
    await expect
      .poll(() => picture.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    const box = await picture.boundingBox();
    if (box === null) throw new Error('No picture');
    const lowestLine = await page.screenshot({
      clip: { x: box.x, y: box.y + box.height - 2, width: box.width, height: 1 },
    });
    // Of 255. The picture itself has light and shadow there, about 20.
    const { channels } = await sharp(lowestLine).stats();
    expect(Math.max(...channels.map(({ min, max }) => max - min)), `${width}`).toBeLessThan(5);
  }
});

hosted('it leaves out the numbers of an API that has never answered', async ({ host, page }) => {
  host.front.detour = (path) => (path.startsWith('/v1/') ? null : undefined);
  await host.deploy({});
  await page.goto('/waitlist');
  const main = page.getByRole('main');
  await expect(main).toContainText('To leave the list, write to');
  expect(await main.innerText()).not.toMatch(/\d/);
  await expect(main.getByRole('link')).toHaveText([HELP]); // no text about data
  await expect(button(page)).toBeEnabled();
});

hosted(
  'it leads to the sign-up while the website is open, and only for now',
  async ({ host, request }) => {
    await host.deploy({ settings: { WEBSITE: 'open' } });
    const answer = await request.get(`${host.front.url}/waitlist`, { maxRedirects: 0 });
    expect(answer.status()).toBe(307);
    expect(answer.headers()).toMatchObject({
      location: '/sign-up',
      'cache-control': expect.stringContaining('no-store'),
    });
  },
);

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });

test('an admin counts them, downloads the list, and takes somebody off', async ({
  people,
  world,
}) => {
  const admin = await people.addAdmin();
  const email = newEmail();
  const place = '=1+1';
  await admin.ask(JOIN, { body: { email, sells: true, buys: false, runsShows: false, place } });
  const phone = await admin.open('/admin');
  await phone.getByRole('link', { name: /^Waitlist/ }).click();
  await expect(heading(phone)).toHaveText('Waitlist');
  for (const label of ['Everybody', 'Sell at shows', 'Buy', 'Run shows']) {
    const number = phone.locator('dl > div').filter({ hasText: label }).getByRole('definition');
    await expect(number.first()).toHaveText(/^[\d,]+$/);
  }
  expect(await phone.locator('body').innerText()).not.toContain('@');
  await checkSizes(phone, 'admin-waitlist');
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.evaluate(() => document.documentElement.removeAttribute('style'));

  await phone.getByRole('button', { name: 'Download the list' }).click();
  await check(phone);
  await takePicture(phone, 'admin-waitlist-file');
  const sheet = dialog(phone, 'The whole list');
  const [download] = await Promise.all([
    phone.waitForEvent('download'),
    sheet.getByRole('button', { name: /^Download [\d,]+ address(es)?$/ }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^waitlist-\d{4}-\d\d-\d\d\.csv$/);
  const file = await readFile(await download.path(), 'utf8');
  expect(file).toContain(`"${email}","yes","","","'=1+1"`);
  await sheet.getByRole('button', { name: 'Close' }).click();

  await phone.getByRole('button', { name: 'Take somebody off' }).click();
  const off = dialog(phone, 'Take somebody off');
  const field = off.getByLabel('Their whole address');
  await field.fill('nobody');
  await field.press('Enter');
  await expect(field).toHaveAccessibleDescription(/^This is not an email address/);
  await field.fill(email.toUpperCase());
  await off.getByRole('button', { name: 'Take them off' }).click();
  await expect(off.getByRole('status')).toContainText(`${email.toUpperCase()} is off the list.`);
  await check(phone);
  await takePicture(phone, 'admin-waitlist-off');
  expect(await rowsOf(world, email)).toEqual([]);
});

test('an admin whose answer got lost still hears about the files', async ({ people, world }) => {
  const admin = await people.addAdmin();
  const email = newEmail();
  await admin.ask(JOIN, { body: { email, sells: false, buys: false, runsShows: false } });
  const phone = await admin.open('/admin/waitlist');
  await phone.getByRole('button', { name: 'Take somebody off' }).click();
  const off = dialog(phone, 'Take somebody off');
  await off.getByLabel('Their whole address').fill(email);
  // The app sends it once more by itself, and then the row has gone already.
  await loseAnswer(phone, 'POST /v1/admin/waitlist/removal');
  await off.getByRole('button', { name: 'Take them off' }).click();
  await expect(off.getByRole('status')).toHaveText(
    `${email} is not on the list, or not any more. Is it in a file that you have downloaded? Take it out there too.`,
  );
  expect(await rowsOf(world, email)).toEqual([]);
});

test('an iPhone with the app on its home screen saves the list with its list of apps', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const email = newEmail();
  await admin.ask(JOIN, { body: { email, sells: false, buys: false, runsShows: false } });
  const phone = await admin.open('/admin');
  await phone.addInitScript(() => {
    const shared: File[] = [];
    Object.assign(window, { shared });
    Object.assign(navigator, {
      standalone: true,
      canShare: () => true,
      share: async ({ files }: { files: File[] }) => {
        if (!navigator.userActivation.isActive) throw new DOMException('', 'NotAllowedError');
        shared.push(...files);
      },
    });
  });
  await phone.goto('/admin/waitlist');
  await phone.getByRole('button', { name: 'Download the list' }).click();
  await phone.getByRole('button', { name: /^Download [\d,]+ address/ }).click();
  await phone.getByRole('button', { name: 'Save the file' }).click();
  const [name, text] = await phone.evaluate(async () => {
    const [file] = (window as unknown as { shared: File[] }).shared;
    return [file?.name, await file?.text()];
  });
  expect(name).toMatch(/^waitlist-.*\.csv$/);
  expect(text).toContain(`"${email}"`);
});
