import { randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import AxeBuilder from '@axe-core/playwright';
import { loadConfig } from '@app/config';
import { expect, type Page, type Route, test } from '@playwright/test';
import { build, type InlineConfig, preview, type PreviewServer } from 'vite';

import {
  type Answer,
  createCall,
  type Input,
  type Route as ApiRoute,
} from '../../apps/web/src/api/call.ts';
import { repeat } from '../../apps/web/src/api/repeat.ts';
import type * as Database from '../../apps/web/src/offline/database.ts';
import { SCREENS } from '../../apps/web/src/screens.ts';

const APP =
  process.env['E2E_URL'] ??
  (JSON.parse(process.env['APP_SITES'] ?? '{"off":{}}') as { off: { appUrl: string } }).off.appUrl;
// Of the local servers, and public (compose.yaml).
const { auth, storage } = loadConfig({ APP_ENV: 'local', DATABASE_URL: 'postgres://nobody' });
const MAILS = `http://127.0.0.1:${process.env['MAIL_PORT'] ?? '54331'}/api/v1`;

const errors: string[] = [];
test.beforeEach(({ context }) => {
  context.on('console', (message) => {
    // A refusal and a lost connection are a normal day.
    const isNews = message.text().startsWith('Failed to load resource:');
    if (message.type() === 'error' && !isNews) errors.push(message.text());
  });
  context.on('weberror', (error) => errors.push(String(error.error())));
});
test.afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});

async function check(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    // It counts what a bar covers at the moment as too small. Our own rule of 44 px is stricter, see below.
    .disableRules('target-size')
    .analyze();
  expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([]);
}

// ---- The parts, without a server behind them ----

let book: PreviewServer;
let bookUrl = '';
let folder = '';
test.beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'parts-'));
  const settings: InlineConfig = {
    configFile: `${import.meta.dirname}/../../apps/web/test/parts/vite.config.ts`,
    logLevel: 'error',
    build: { outDir: folder, emptyOutDir: true },
    preview: { port: 0, proxy: { '/v1': await findApi() } },
  };
  await build(settings);
  book = await preview(settings);
  bookUrl = book.resolvedUrls?.local[0] ?? '';
});
test.afterAll(async () => {
  await book.close();
  await rm(folder, { recursive: true });
});

/** What the page of the app says about itself. */
async function findApi(): Promise<string> {
  const page = await (await fetch(`${APP}/cards`)).text();
  return /apiUrl\\?":\\?"(http[^"\\]+)/.exec(page)?.[1] ?? '';
}

const SIZES = [
  { width: 390, height: 844, text: 100 },
  { width: 320, height: 640, text: 100 },
  { width: 1200, height: 850, text: 100 },
  { width: 390, height: 844, text: 200 },
];
for (const name of ['cards', 'card', 'sell', 'parts']) {
  for (const { width, height, text } of SIZES) {
    test(`the parts of "${name}" fit on ${width} px with ${text}% text`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto(`${bookUrl}?page=${name}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await page.addStyleTag({ content: `html { font-size: ${text}% }` });
      await expect(page.locator('.tabs .count').first()).toHaveText('2');
      await check(page);
      const found = await page.evaluate(() => {
        const all = [
          ...document.querySelectorAll<HTMLElement>('a, button, input, select, textarea'),
        ];
        const small = all.filter((one) => {
          // Of these the whole line is what a finger hits.
          const target = one.closest('.choice, .switch') ?? one;
          const { width: w, height: h } = target.getBoundingClientRect();
          return w > 0 && (w < 43.9 || h < 43.9);
        });
        return {
          tooWide: document.documentElement.scrollWidth - innerWidth,
          small: small.map((one) => one.outerHTML.slice(0, 120)),
        };
      });
      expect(found).toEqual({ tooWide: 0, small: [] });
    });
  }
}

test('a sheet keeps the focus, closes in each way, and gives the focus back', async ({ page }) => {
  await page.goto(bookUrl);
  const opener = page.getByRole('button', { name: 'Open a sheet' });
  const sheet = page.getByRole('dialog', { name: 'A new card' });
  for (const close of [
    () => page.keyboard.press('Escape'),
    () => sheet.getByRole('button', { name: 'Close' }).click(),
    () => page.mouse.click(200, 10), // beside it
    () => sheet.getByRole('button', { name: 'Save' }).click(),
  ]) {
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(sheet.getByRole('heading')).toBeFocused();
    await check(page);
    await close();
    await expect(sheet).toBeHidden();
    await expect(opener).toBeFocused();
  }
  // What was typed is gone, so a new form begins with a new id.
  await opener.click();
  await sheet.getByLabel('Player').fill('Marcus Vale');
  // Round and round with the keyboard, and never on the page behind it.
  for (let steps = 0; steps < 20; steps += 1) {
    await page.keyboard.press('Tab');
    const isOutside = await page.evaluate(
      () => document.activeElement !== document.body && !document.activeElement?.closest('dialog'),
    );
    expect(isOutside).toBe(false);
  }
  await page.keyboard.press('Escape');
  await opener.click();
  await expect(sheet.getByLabel('Player')).toHaveValue('');
  await expect(sheet.getByLabel('Year')).toHaveAccessibleDescription(
    /Write the year as 2024 or 2024-25\./,
  );
});

test('asks before something is lost, and closing a question is a no', async ({ page }) => {
  await page.goto(bookUrl);
  const answer = page.getByText(/^Answer:/);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('dialog').locator('.button.main')).toHaveText('Yes, sold for $380');
  await page.keyboard.press('Escape');
  await expect(answer).toHaveText('Answer: no');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.getByRole('button', { name: 'Yes, sold for $380' }).click();
  await expect(answer).toHaveText('Answer: yes');

  await page.getByRole('button', { name: 'Ask carefully' }).click();
  await expect(page.getByRole('dialog').locator('.button.main')).toHaveText('Keep it');
  await page.getByRole('button', { name: 'End the hold' }).click();
  await expect(answer).toHaveText('Answer: yes');

  await page.getByRole('button', { name: 'Choose', exact: true }).click();
  await page.getByRole('button', { name: 'Austin Card Fair' }).click();
  await expect(answer).toHaveText('Answer: austin');
  await page.getByRole('button', { name: 'Choose', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(answer).toHaveText('Answer: closed');
});

test('an amount becomes cents or a clear message', async ({ page }) => {
  await page.goto(bookUrl);
  const field = page.getByLabel('Your offer');
  await field.fill('$1,250.5');
  await field.press('Tab');
  await expect(field).toHaveValue('1,250.50');
  await field.fill('1,25');
  await expect(field).toHaveAccessibleDescription(''); // nobody is corrected while typing
  await field.press('Tab');
  await expect(field).toHaveAccessibleDescription('Write it as 40 or 40.50.');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveValue('1,25');
  await page.getByRole('button', { name: 'Offer the full $420' }).click();
  await expect(field).toHaveValue('420');
  await field.fill('');
  await field.press('Tab');
  await expect(field).toHaveAttribute('aria-invalid', 'false');
});

test('nothing moves for somebody who does not want it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(bookUrl);
  await page.getByRole('button', { name: 'Open a sheet' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

test('a long list loads by itself, and comes back as it was', async ({ page }) => {
  await page.goto(`${bookUrl}?page=list`);
  const tiles = page.locator('.tile');
  await expect(tiles).toHaveCount(24);
  await page.mouse.wheel(0, 100_000);
  await expect(tiles).toHaveCount(48);
  await page.mouse.wheel(0, 100_000);
  await expect(tiles).toHaveCount(72);
  await expect(page.getByRole('button', { name: 'Show more' })).toBeHidden();
  await page.getByRole('heading', { name: 'Card 2-7' }).scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => scrollY);
  const asked = (await page.locator('html').getAttribute('data-asked')) ?? '';
  expect(position).toBeGreaterThan(1_000);
  await page.evaluate(() => document.querySelector<HTMLElement>('main .button')?.click());
  await expect(page.getByText('One card')).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.goBack();
  await expect(tiles).toHaveCount(72);
  expect(await page.evaluate(() => scrollY)).toBe(position);
  await expect(page.locator('html')).toHaveAttribute('data-asked', asked); // without a request
});

test('the database saves all of it or nothing, and says so only when it is on the disk', async ({
  page,
}) => {
  await page.goto(bookUrl);
  const result = await page.evaluate(async () => {
    const { database } = globalThis as unknown as { database: typeof Database }; // see main.tsx
    const { openDatabase, readAll, readOne, write } = database;
    const db = await openDatabase('test', 1, ['entries', 'files']);
    const put = (transaction: IDBTransaction, id: string) => {
      for (const store of ['entries', 'files']) transaction.objectStore(store).put({ id });
    };
    await write(db, ['entries', 'files'], (transaction) => put(transaction, 'a'));
    const refused = await write(db, ['entries', 'files'], async (transaction) => {
      put(transaction, 'b');
      const found = await readOne<{ id: string }>(transaction, 'entries', 'a');
      throw new Error(`Not after ${found?.id}`);
    }).catch((error: unknown) => String(error));
    // What is in the store is seen by a page that opens it anew.
    db.close();
    const again = await openDatabase('test', 1, ['entries', 'files']);
    const kept = [await readAll(again, 'entries'), await readAll(again, 'files')];
    again.close();
    indexedDB.deleteDatabase('test');
    return {
      refused,
      kept,
      missing: await readOne(await openDatabase('test', 1, ['x']), 'x', 'a'),
    };
  });
  expect(result).toEqual({
    refused: 'Error: Not after a',
    kept: [[{ id: 'a' }], [{ id: 'a' }]],
    missing: undefined,
  });
});

// ---- The app, with the real API and sign-in server ----

interface Person {
  id: string;
  email: string;
  session: { accessToken: string; refreshToken: string; userId: string };
  ask: <R extends ApiRoute>(route: R, input?: Input<R>) => Promise<Answer<R>>;
}
const made: string[] = [];
async function askAuth<T>(method: string, path: string, body?: object): Promise<T> {
  const answer = await fetch(auth.url + path, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${storage.secretKey}`,
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  return (await answer.json()) as T;
}
test.afterAll(async () => {
  await Promise.all(made.map((id) => askAuth('DELETE', `/admin/users/${id}`)));
});

/** Somebody who may do everything. The phone number is one that no country has. */
async function addPerson(): Promise<Person> {
  const login = { email: `m8-shell-${randomUUID()}@example.com`, password: randomUUID() };
  const { id } = await askAuth<{ id: string }>('POST', '/admin/users', {
    ...login,
    email_confirm: true,
    phone: `999${randomInt(1e11, 1e12 - 1)}`,
    phone_confirm: true,
  });
  made.push(id);
  const tokens = await askAuth<{ access_token: string; refresh_token: string }>(
    'POST',
    '/token?grant_type=password',
    login,
  );
  const call = createCall({ apiUrl: await findApi(), token: async () => tokens.access_token });
  const person: Person = {
    id,
    email: login.email,
    session: {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      userId: id,
    },
    ask: (route, input) => call<ApiRoute>(route, input) as never, // the types of `ask` say which answer it is
  };
  const handle = `s_${randomUUID().slice(0, 8)}`;
  await person.ask('POST /v1/me', { body: { handle, displayName: 'Sam Field', confirmedAge: 18 } });
  return person;
}

/** Puts a sign-in on the phone. `age`: how long ago, in hours. The API takes a token for one. */
async function signIn(page: Page, person: Person, age = 0): Promise<void> {
  const HOUR = 3_600_000;
  const at = Date.now() - age * HOUR;
  const session = { ...person.session, ...(age > 1 && { accessToken: 'too-old' }) };
  await page.goto(`${APP}/health`);
  await page.evaluate(
    (text) => localStorage.setItem('session', text),
    JSON.stringify({ ...session, renewAt: at + HOUR / 2, endsAt: at + HOUR }),
  );
}
const isKept = (page: Page, text: string) =>
  page.evaluate((wanted) => JSON.stringify([localStorage, sessionStorage]).includes(wanted), text);
/** The request arrives, and its answer gets lost. */
async function loseAnswer(route: Route): Promise<void> {
  await route.fetch();
  await route.abort();
}
const RENEW = /\/token\?grant_type=refresh_token$/;

async function readCode(email: string): Promise<string> {
  let code = '';
  await expect(async () => {
    const query = encodeURIComponent(`to:${email}`);
    const list = (await (await fetch(`${MAILS}/search?query=${query}`)).json()) as {
      messages: { ID: string }[];
    };
    const mail = await fetch(`${MAILS}/message/${list.messages[0]?.ID}`);
    code = /\b\d{8}\b/.exec(((await mail.json()) as { Text: string }).Text)?.[0] ?? '';
    expect(code).not.toBe('');
  }).toPass({ timeout: 10_000 });
  return code;
}

test('a stranger signs up with a code, also when the phone closes the app in between', async ({
  browser,
}) => {
  const email = `m8-shell-${randomUUID()}@example.com`;
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${APP}/deals?tab=pending`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in or sign up');
  await check(page);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await expect(page.getByLabel('Code')).toBeVisible();
  const phone = await context.storageState();
  await context.close();

  // The icon on the home screen opens the start page.
  const again = await browser.newContext({ storageState: phone });
  const app = await again.newPage();
  await app.goto(`${APP}/cards`);
  await app.getByLabel('Code').fill(await readCode(email));
  await app.getByRole('button', { name: 'Go on' }).click();
  await expect(app.getByRole('heading', { level: 1 })).toHaveText('Choose your name');
  await app.getByLabel('Short name').fill(`s_${randomUUID().slice(0, 8)}`);
  await app.getByLabel('Your name or the name of your shop').fill('Card Support');
  await app.getByLabel('I am 18 or older').check();
  await app.getByRole('button', { name: 'Create my account' }).click();
  await expect(app.getByLabel('Your name or the name of your shop')).toBeFocused();
  await expect(app.getByText('This name looks like one of ours.')).toBeVisible();
  await check(app);

  // They look at another app for a minute. Ours asks again who they are, and what is typed stays.
  const asked = app.waitForResponse('**/v1/me');
  await app.clock.setSystemTime(Date.now() + 60_000);
  await app.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
  await asked;
  await expect(app.getByLabel('Your name or the name of your shop')).toHaveValue('Card Support');

  // The account is made, and the phone never hears of it. The next try finds it there.
  await app.getByLabel('Your name or the name of your shop').fill('Sam Field');
  let isFirst = true;
  await app.route('**/v1/me', async (route) => {
    const isLost = route.request().method() === 'POST' && isFirst;
    if (isLost) isFirst = false;
    await (isLost ? loseAnswer(route) : route.continue());
  });
  await app.getByRole('button', { name: 'Create my account' }).click();
  await expect(app).toHaveURL(`${APP}/deals?tab=pending`);
  await expect(app.getByRole('heading', { level: 1 })).toHaveText('Deals');
  expect(await isKept(app, email)).toBe(false);
  await app.getByRole('link', { name: 'Your account' }).click();
  await expect(app.getByText('Sam Field')).toBeVisible();
  const id = await app.evaluate(
    () => (JSON.parse(localStorage.getItem('session') ?? '{}') as { userId: string }).userId,
  );
  made.push(id);
  await again.close();
});

test('every screen opens without a server, once the app is there', async ({ page, context }) => {
  const person = await addPerson();
  await signIn(page, person);
  await page.goto(`${APP}/cards`);
  await expect(page.getByRole('link', { name: 'News', exact: true })).toBeVisible();
  const files = new Set(SCREENS.map(({ load }) => String(load))).size;
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          performance.getEntriesByType('resource').filter(({ name }) => /static.*js$/.test(name))
            .length,
      ),
    )
    .toBeGreaterThan(files);
  await context.setOffline(true);
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(APP)) asked.push(request.url());
  });
  for (const name of ['Booths', 'Sell', 'Watching', 'Deals', 'Cards']) {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      name === 'Cards' ? 'All cards' : name,
    );
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await expect(page.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
    await expect(page).toHaveTitle(`${name === 'Cards' ? 'All cards' : name} · Show Floor`);
  }
  await page.getByRole('link', { name: 'Your account' }).click();
  await expect(page.getByText('Sam Field')).toBeVisible();
  await expect(page.getByText('No connection.')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  await page.goForward();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(`${APP}/cards`);
  expect(asked).toEqual([]);
});

test('each address opens for whom it is meant, and leads the others on', async ({ page }) => {
  for (const { path, who, title } of SCREENS) {
    const address = path.replace('{id}', 'some_id');
    await page.goto(APP + address);
    const heading = page.getByRole('heading', { level: 1 });
    if (who === 'anyone') {
      await expect(page).toHaveTitle(`${title} · Show Floor`);
    } else {
      await expect(page).toHaveURL(`${APP}/sign-in?next=${encodeURIComponent(address)}`);
      await expect(heading).toHaveText('Sign in or sign up');
    }
  }
  const buyer = await addPerson();
  await signIn(page, buyer);
  for (const [address, title, url = address] of [
    ['/inventory', 'Sell', '/sell'],
    ['/seller/plan', 'Sell', '/sell'],
    ['/admin/reports', 'This is not here.'],
    ['/nothing/here', 'This is not here.'],
    ['/welcome', 'All cards', '/cards'],
    ['/sign-in?next=//evil.example', 'All cards', '/cards'],
  ] as const) {
    await page.goto(APP + address);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(page).toHaveURL(APP + url);
  }
  await check(page);
});

test('somebody who is locked out reads why, whatever they open', async ({ page }) => {
  await signIn(page, await addPerson());
  await page.route('**/v1/me', (route) =>
    route.fulfill({
      status: 403,
      headers: { 'access-control-allow-origin': APP },
      json: { error: { code: 'account_suspended', message: 'Locked', requestId: 'r' } },
    }),
  );
  for (const address of ['/cards', '/deals', '/account/notices']) {
    await page.goto(APP + address);
    await expect(page).toHaveURL(`${APP}/account/notices`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Messages from us');
  }
});

test('two tabs that slept for a day renew the sign-in once, also when the answer gets lost', async ({
  page,
  context,
}) => {
  const person = await addPerson();
  await signIn(page, person, 24);
  let renewals = 0;
  await context.route(RENEW, async (route) => {
    renewals += 1;
    // It has arrived, and Supabase has given out a new one that nobody has got.
    await (renewals === 1 ? loseAnswer(route) : route.continue());
  });
  const other = await context.newPage();
  await Promise.all([page.goto(`${APP}/account`), other.goto(`${APP}/account`)]);
  for (const tab of [page, other])
    await expect(tab.getByText('Sam Field')).toBeVisible({ timeout: 30_000 });
  // One for the lost answer, and each tab may have tried once more before it saw the new one.
  expect(renewals).toBeLessThanOrEqual(3);
  await expect.poll(() => isKept(page, person.session.refreshToken)).toBe(false);
  await page.reload();
  await expect(page.getByText('Sam Field')).toBeVisible();
});

test('Supabase is away: public pages work, and nobody is signed out', async ({ page }) => {
  const person = await addPerson();
  await signIn(page, person, 24);
  await page.route(RENEW, (route) => route.fulfill({ status: 502, body: '<h1>Bad gateway</h1>' }));
  await page.goto(`${APP}/cards`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  await page.goto(`${APP}/account`);
  await expect(page.locator('main').getByRole('alert')).toContainText('It still does not work.', {
    timeout: 30_000,
  });
  expect(await isKept(page, person.session.refreshToken)).toBe(true);
  await page.unroute(RENEW);
  await page.goto(`${APP}/account`);
  await expect(page.getByText('Sam Field')).toBeVisible({ timeout: 30_000 });
});

test('after a sign-out nothing of the person is left, in any tab', async ({ page, context }) => {
  const person = await addPerson();
  await person.ask('POST /v1/seller');
  await signIn(page, person);
  await page.goto(`${APP}/account`);
  await expect(page.getByText('Sam Field')).toBeVisible();
  await page.evaluate((id) => {
    localStorage.setItem(`u:${id}:draft`, '"I can pay $380"');
    localStorage.setItem('phone:show', '"dallas"');
    const session = JSON.parse(localStorage.getItem('session') ?? '{}') as object;
    localStorage.setItem('session', JSON.stringify({ ...session, renewAt: 0 }));
  }, person.id);
  // This tab is just renewing the sign-in, and the new one arrives after the person has left.
  const other = await context.newPage();
  let answer = () => {};
  const isLeft = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await other.route(RENEW, async (route) => {
    const response = await route.fetch();
    await isLeft;
    await route.fulfill({ response }).catch(() => {}); // the page has gone, and its request with it
  });
  const asked = other.waitForRequest(RENEW);
  await other.goto(`${APP}/account`);
  await expect(other.getByText('Sam Field')).toBeVisible();
  await asked;

  await page.getByRole('button', { name: 'Sign out' }).click();
  for (const tab of [page, other]) await expect(tab).toHaveURL(`${APP}/cards`);
  answer();
  for (const tab of [page, other]) {
    await expect(tab.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
    const left = await tab.evaluate(() => Object.keys(localStorage).toSorted());
    expect(left).toEqual(['phone:show', 'settings']);
  }
  // The server has ended it too, for whoever has copied it.
  const { status } = await fetch(`${auth.url}/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: person.session.refreshToken }),
  });
  expect(status).toBe(400);
  await page.goBack();
  await expect(page.getByText('Sam Field')).toBeHidden();
});

test('the next person on this phone finds nothing, also when the last one did not sign out', async ({
  page,
}) => {
  const [first, second] = [await addPerson(), await addPerson()];
  await signIn(page, first);
  await page.goto(`${APP}/account`);
  await expect(page.getByText('Sam Field')).toBeVisible();
  await page.evaluate((id) => localStorage.setItem(`u:${id}:draft`, '"$380"'), first.id);
  await signIn(page, second);
  await page.goto(`${APP}/account`);
  await expect(page.getByText('Sam Field')).toBeVisible();
  expect(await isKept(page, first.id)).toBe(false);
  expect(await isKept(page, second.id)).toBe(true);
});

test('a stranger who taps a heart signs in, and the heart is set', async ({ page }) => {
  const [seller, buyer] = [await addSeller(), await addPerson()];
  await signIn(page, buyer);
  await page.evaluate((itemId) => {
    const step = { next: '/shows', wish: { what: 'follow', itemId }, savedAt: Date.now() };
    localStorage.setItem('signin', JSON.stringify(step));
  }, seller.item.id);
  await page.goto(`${APP}/shows`);
  await expect(async () => {
    const { follows } = await buyer.ask('GET /v1/follows/ids');
    expect(follows.map(({ itemId }) => itemId)).toEqual([seller.item.id]);
  }).toPass();
  expect(await page.evaluate(() => localStorage.getItem('signin'))).toBeNull();
});

// ---- What is sent again ----

/** Somebody with a shop and a card at a show that is on. */
async function addSeller() {
  const seller = await addPerson();
  const { sellerId } = await seller.ask('POST /v1/seller');
  const item = await seller.ask('POST /v1/items', {
    body: {
      sellerId,
      card: {
        sport: 'baseball',
        brand: 'Topps',
        year: '2024',
        setName: 'Chrome',
        cardNumber: String(randomInt(1e6)),
        player: 'Marcus Vale',
      },
      priceCents: 42_000,
      ships: false,
    },
  });
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId, itemIds: [item.id], visibility: 'live' },
  });
  return { ...seller, sellerId, item };
}

test('what is sent again after a lost answer is there once', async () => {
  const seller = await addSeller();
  const buyer = await addPerson();
  const apiUrl = await findApi();
  /** The first answer of each request gets lost. */
  async function sendTwice<R extends ApiRoute>(person: Person, route: R, input: Input<R>) {
    const real = globalThis.fetch;
    let sent = 0;
    globalThis.fetch = async (...request) => {
      const answer = await real(...request);
      sent += 1;
      if (sent === 1) throw new TypeError('The connection was lost');
      return answer;
    };
    const call = createCall({ apiUrl, token: async () => person.session.accessToken });
    try {
      return await repeat(() => call<ApiRoute>(route, input) as Promise<Answer<R>>);
    } finally {
      globalThis.fetch = real;
      expect(sent).toBe(2);
    }
  }
  const clientId = randomUUID();
  const itemId = seller.item.id;
  const { sellerId } = seller;
  const body = { clientId, sellerId, slab: { grader: 'PSA' as const, certNumber: '12345678' } };
  const added = await sendTwice(seller, 'POST /v1/items', { body });
  const { items } = await seller.ask('GET /v1/items', { query: { sellerId } });
  expect(items.map(({ id }) => id).toSorted()).toEqual([itemId, added.id].toSorted());

  const { thread } = await sendTwice(buyer, 'POST /v1/threads', {
    body: { clientId, itemId, body: 'Is it still there?' },
  });
  const path = { threadId: thread.id };
  await sendTwice(buyer, 'POST /v1/threads/{threadId}/messages', {
    path,
    body: { clientId: randomUUID(), body: 'I am at your table.' },
  });
  const { messages } = await seller.ask('GET /v1/threads/{threadId}/messages', { path });
  expect(messages.map((one) => one.body)).toEqual(['Is it still there?', 'I am at your table.']);

  await sendTwice(buyer, 'POST /v1/follows', { body: { itemId } });
  expect((await buyer.ask('GET /v1/follows/ids')).follows).toHaveLength(1);

  await sendTwice(seller, 'POST /v1/seller/expenses', {
    body: { clientId, showId: null, spentOn: '2026-12-01', amountCents: 5_000, note: 'Table' },
  });
  expect((await seller.ask('GET /v1/seller/expenses')).expenses).toHaveLength(1);

  await sendTwice(seller, 'POST /v1/items/{itemId}/mark-sold', {
    path: { itemId },
    body: { clientId: randomUUID(), priceCents: 38_000, showId: null },
  });
  const { sales } = await seller.ask('GET /v1/sales', { query: { as: 'seller', sellerId } });
  expect(sales.map(({ priceCents }) => priceCents)).toEqual([38_000]);
});

test('a form sends one offer, whatever the Wi-Fi and the finger do', async ({ page }) => {
  const seller = await addSeller();
  const buyer = await addPerson();
  const itemId = seller.item.id;
  await page.goto(`${bookUrl}?page=offer&item=${itemId}&token=${buyer.session.accessToken}`);
  const bodies: unknown[] = [];
  let isLost = true;
  await page.route('**/offers', async (route) => {
    bodies.push(route.request().postDataJSON());
    await (isLost ? loseAnswer(route) : route.continue());
  });
  await page.getByLabel('Your offer').fill('380');
  const button = page.getByRole('button', { name: 'Send offer: $380' });
  // Twice in the same moment, and once more while it is on its way.
  await page.evaluate(() => {
    const form = document.querySelector('form');
    form?.requestSubmit();
    form?.requestSubmit();
  });
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await button.click({ force: true });
  await expect(page.getByRole('alert')).toContainText('No connection.', { timeout: 30_000 });
  expect(bodies).toHaveLength(4);
  isLost = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  // No table is at a show in this test, so the API has a clear answer to each of them.
  await expect(page.getByRole('alert')).toHaveText(
    'Offers for the table are possible while the show is open.',
  );
  expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
  await button.click();
  await expect.poll(() => bodies.length).toBe(6);
  // After a clear answer it is a new offer.
  expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(2);
});
