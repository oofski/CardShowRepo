import { randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
import { check, isNormalDay, measure } from './phone.ts';

const APP =
  process.env['E2E_URL'] ??
  (JSON.parse(process.env['APP_SITES'] ?? '{"off":{}}') as { off: { appUrl: string } }).off.appUrl;
// Of the local servers, and public (compose.yaml).
const { auth, storage } = loadConfig({ APP_ENV: 'local', DATABASE_URL: 'postgres://nobody' });
const MAILS = `http://127.0.0.1:${process.env['MAIL_PORT'] ?? '54331'}/api/v1`;

const errors: string[] = [];
test.beforeEach(({ context }) => {
  context.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' && !isNormalDay(text)) errors.push(text);
  });
  context.on('weberror', (error) => errors.push(String(error.error())));
});
test.afterEach(async ({ context }) => {
  // A request that is still on its way through a test when that is over would count as a mistake of the next one.
  for (const one of [context, ...context.pages()]) {
    await one.unrouteAll({ behavior: 'ignoreErrors' });
  }
  expect(errors.splice(0)).toEqual([]);
});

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

/** What stands on globalThis of the pages in apps/web/test/parts, see main.tsx. */
interface ForTests {
  database: typeof Database;
  getStuck: () => Promise<unknown>;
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
      const top = page.locator('.top');
      const before = (await top.boundingBox())?.height ?? 0;
      await page.evaluate(() => (globalThis as unknown as ForTests).getStuck());
      await expect(page.getByRole('link', { name: '3 need you' })).toBeVisible();
      expect(await measure(page)).toEqual({ tooWide: 0, small: [], isTitleWhole: true });
      // It can take a line of its own, and no more of a small screen.
      const after = (await top.boundingBox())?.height ?? 0;
      expect(after - before).toBeLessThan(80);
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
  await field.fill('12345678'); // the number of a slab
  await field.press('Tab');
  await expect(field).toHaveAccessibleDescription('This is more than $10,000,000.');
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

test('a long list goes on when a busy phone says two things at once', async ({ page }) => {
  // That its end is far away, and that it is near by now. A browser that has other work tells of both in one call.
  await page.addInitScript(() => {
    const kept: IntersectionObserverEntry[] = [];
    Object.assign(globalThis, { kept });
    globalThis.IntersectionObserver = class extends IntersectionObserver {
      constructor(tell: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super((entries, observer) => {
          kept.push(...entries);
          if (kept.at(-1)?.isIntersecting) tell(kept.splice(0), observer);
        }, options);
      }
    };
  });
  await page.goto(`${bookUrl}?page=list`);
  const tiles = page.locator('.tile');
  await expect(tiles).toHaveCount(24);
  await page.waitForFunction(() => (globalThis as unknown as { kept: unknown[] }).kept.length > 0);
  await page.mouse.wheel(0, 100_000);
  await expect(tiles).toHaveCount(48);
});

test('the database saves all of it or nothing, and says so only when it is on the disk', async ({
  page,
}) => {
  await page.goto(bookUrl);
  const result = await page.evaluate(async () => {
    const { database } = globalThis as unknown as ForTests;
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
/** For a mail and for a session the sign-in server takes some seconds on a busy machine. The app waits as long for it. */
const SIGN_IN = { timeout: 15_000 };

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
  }).toPass(SIGN_IN);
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
  await expect(page.getByLabel('Code')).toBeVisible(SIGN_IN);
  const phone = await context.storageState();
  await context.close();

  // The icon on the home screen opens the start page.
  const again = await browser.newContext({ storageState: phone });
  const app = await again.newPage();
  await app.goto(`${APP}/cards`);
  await app.getByLabel('Code').fill(await readCode(email));
  await app.getByRole('button', { name: 'Go on' }).click();
  const heading = app.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Choose your name', SIGN_IN);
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
  // The app waits for up to a second and a half before the next try.
  await expect(app).toHaveURL(`${APP}/deals?tab=pending`, { timeout: 10_000 });
  await expect(heading).toHaveText('Deals');
  expect(await isKept(app, email)).toBe(false);
  await app.getByRole('link', { name: 'Your account' }).click();
  await expect(app.getByText('Sam Field')).toBeVisible();
  const id = await app.evaluate(
    () => (JSON.parse(localStorage.getItem('session') ?? '{}') as { userId: string }).userId,
  );
  made.push(id);
  await again.close();
});

/** The screens that a phone loads by itself, one after the other. */
const LOADED = SCREENS.filter(({ who }) => who !== 'admin');

/** The files of the app that have arrived on a page from now on. */
function watchFiles(page: Page): Set<string> {
  const files = new Set<string>();
  page.on('requestfinished', (request) => {
    if (/static.*js$/.test(request.url())) files.add(request.url());
  });
  return files;
}

/** What stands above the page of a show: without one, with one, and with several of them that other tests have. */
const ANY_SHOW = /^(?:Show|Which show are you at\?|(?!This page).*(?:Show|Fair).*)$/;

test('every screen opens without a server, once the app is there', async ({
  page,
  context,
  browser,
}) => {
  // When the last one is here, all are. Which files that is, a phone tells that opens nothing else.
  const { path = '' } = LOADED.at(-1) ?? {};
  const other = await browser.newContext();
  const scout = await other.newPage();
  const last = watchFiles(scout);
  await scout.goto(APP + path.replace('{id}', 'some_id'));
  await expect(scout.getByRole('heading', { level: 1 })).toBeVisible();
  await other.close();

  const person = await addPerson();
  await signIn(page, person);
  const files = watchFiles(page);
  await page.goto(`${APP}/cards`);
  await expect(page.getByRole('link', { name: 'News', exact: true })).toBeVisible();
  // It begins after three seconds, and on the slow machine of GitHub it takes some more.
  const missing = () => [...last].filter((file) => !files.has(file));
  await expect.poll(missing, { timeout: 30_000 }).toEqual([]);
  await context.setOffline(true);
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(APP)) asked.push(request.url());
  });
  const titles: Record<string, string> = { Cards: 'All cards', Collection: 'My collection' };
  for (const name of ['Home', 'Show', 'Watching', 'Collection', 'Cards']) {
    const title = titles[name] ?? name;
    const link = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });
    await link.click();
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(page).toHaveTitle(`${title} · Dealt Cards`);
    // The page of a show has the name of the one that is on, and another test can have one at the same time.
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText(name === 'Show' ? ANY_SHOW : title);
    await expect(heading).toBeFocused();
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
  test.slow(); // more than 60 pages, one after the other
  for (const { path, who, title } of SCREENS) {
    const address = path.replace('{id}', 'some_id');
    // The list of shows has a title of its own from the web server, and the app keeps it. Not when a mail adds something.
    await page.goto(APP + address + (path === '/shows' ? '?from=mail' : ''));
    const heading = page.getByRole('heading', { level: 1 });
    if (who === 'anyone' || who === 'stranger') {
      await expect(page).toHaveTitle(`${title} · Dealt Cards`);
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
    ['/welcome', 'Home', '/home'],
    ['/sign-in?next=//evil.example', 'Home', '/home'],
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
  // The cards of the shop are on the phone now, and this tab asks for nothing more. Otherwise it could be the one that
  // renews the sign-in.
  const copy = `u:${person.id}:copy`;
  await expect.poll(() => page.evaluate((key) => key in localStorage, copy)).toBe(true);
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

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  // The app waits for up to three seconds until the server has heard of it, and then the page loads.
  for (const tab of [page, other]) await expect(tab).toHaveURL(`${APP}/cards`, SIGN_IN);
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
    'Offers for the booth are possible while the show is open.',
  );
  expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
  await button.click();
  await expect.poll(() => bodies.length).toBe(6);
  // After a clear answer it is a new offer.
  expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(2);
});

// ---- Bad Wi-Fi, and what people do meanwhile ----

/** A small page with the real API behind it, see apps/web/test/parts/tries.tsx. */
const openTry = (page: Page, name: string, { session }: Person, ...items: { id: string }[]) =>
  page.goto(
    `${bookUrl}?page=${name}&token=${session.accessToken}${items.map(({ id }) => `&item=${id}`).join('')}`,
  );
/** As when somebody comes back to the app after a while. */
async function comeBack(page: Page, minutes = 1): Promise<void> {
  await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + minutes * 60_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
}
/** Counts the requests of one kind. `path`: how it ends. */
function count(page: Page, method: string, path: string): () => number {
  let sum = 0;
  page.on('request', (request) => {
    if (request.method() === method && new URL(request.url()).pathname.endsWith(path)) sum += 1;
  });
  return () => sum;
}

test('going back shows what was changed in the meantime', async ({ page }) => {
  const seller = await addSeller();
  await openTry(page, 'items', seller);
  await expect(page.getByRole('link', { name: '$420' })).toBeVisible();
  const asked = count(page, 'GET', '/v1/items');
  await page.getByRole('link', { name: '$420' }).click();
  await expect(page.getByText('Price: $420')).toBeVisible();
  await page.clock.setSystemTime(Date.now() + 60_000); // somebody has looked at it for a while
  await page.goBack();
  await expect(page.getByRole('link', { name: '$420' })).toBeVisible();
  await page.goForward();
  await expect(page.getByText('Price: $420')).toBeVisible();
  expect(asked()).toBe(0); // nothing has changed
  await page.getByRole('button', { name: 'Lower to $380' }).click();
  await expect(page.getByText('Price: $380')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('link', { name: '$380' })).toBeVisible();

  // It stays as it is after a minute in a pocket, and not after ten.
  const before = asked();
  await comeBack(page);
  await page.getByRole('link', { name: '$380' }).click();
  await expect(page.getByText('Price: $380')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('link', { name: '$380' })).toBeVisible();
  expect(asked()).toBe(before);
  await comeBack(page, 10);
  await expect.poll(asked).toBe(before + 1);
});

test('what may have arrived twice is never sent again, and the list shows whether it is there', async ({
  page,
}) => {
  const seller = await addSeller();
  await openTry(page, 'items', seller);
  await expect(page.getByRole('link', { name: '$420' })).toBeVisible();
  const sent = count(page, 'POST', '/v1/items/import');
  await page.route('**/items/import', loseAnswer);
  await page.getByRole('button', { name: 'Add a list' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'We do not know whether that arrived. Look at the list before you try again.',
  );
  await expect(page.getByRole('link', { name: '$55' })).toBeVisible();
  expect(sent()).toBe(1);
});

test('"Try again" begins anew, also while a request hangs', async ({ page }) => {
  // The one that hangs ends by itself after 20 seconds, and 9 of them are over by then.
  const beforeItEnds = { timeout: 10_000 };
  const seller = await addSeller();
  await page.clock.install();
  let isFull = true;
  await page.route(/\/v1\/(items|me)(\?.*)?$/, async (route) => {
    if (!isFull) await route.continue();
  });
  await openTry(page, 'items', seller);
  await expect(page.getByText('Loading')).toBeAttached();
  await page.clock.fastForward(9_000);
  await expect(page.getByText('This takes long. The Wi-Fi may be full.')).toBeVisible();
  isFull = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('link', { name: '$420' })).toBeVisible(beforeItEnds);

  // The same for a page that first has to know who somebody is.
  isFull = true;
  await signIn(page, seller);
  await page.goto(`${APP}/deals`);
  await expect(page.getByText('Loading')).toBeAttached();
  await page.clock.fastForward(9_000);
  isFull = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Nothing waits. Open a card and make an offer.')).toBeVisible(
    beforeItEnds,
  );
});

test('says from when something is, and loads it again when the connection is back', async ({
  page,
  context,
}) => {
  const seller = await addSeller();
  // At noon in Dallas. A minute after midnight, a time of the day before stands there with its weekday.
  await page.clock.setSystemTime(new Date().setUTCHours(18, 0));
  await openTry(page, 'items', seller);
  const link = page.getByRole('link', { name: '$420' });
  await expect(link).toBeVisible();
  await context.setOffline(true);
  await link.click();
  await expect(page.getByRole('alert')).toContainText('No connection.');
  await context.setOffline(false);
  await expect(page.getByText('Price: $420')).toBeVisible();

  await context.setOffline(true);
  await comeBack(page);
  const old = page.locator('.old');
  await expect(old).toContainText(/^No connection\. This is how it was at \d+:\d\d [AP]M\./);
  await expect(page.getByText('Price: $420')).toBeVisible();
  await context.setOffline(false);
  await expect(old).toBeHidden();

  // The API is there and has no answer. That is no lost connection.
  await page.route('**/v1/items/*', (route) =>
    route.fulfill({
      status: 429,
      headers: { 'retry-after': '200' },
      json: { error: { code: 'too_many_requests', message: 'Too many', requestId: 'r' } },
    }),
  );
  await comeBack(page);
  await expect(old).toContainText(
    /^This did not load again\. This is how it was at \d+:\d\d [AP]M\./,
  );
  await check(page);
  await page.unroute('**/v1/items/*');
  await old.getByRole('button', { name: 'Try again' }).click();
  await expect(old).toBeHidden();

  // A list is not loaded again each time, but it is after it could not be loaded.
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('link', { name: '$420' })).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Add a list' }).click();
  await expect(old).toContainText('No connection.');
  const asked = count(page, 'GET', '/v1/items');
  await context.setOffline(false);
  await expect(old).toBeHidden();
  expect(asked()).toBe(1);
  await context.setOffline(true);
  await comeBack(page);
  await context.setOffline(false);
  await page.getByRole('link', { name: '$420' }).click();
  await expect(page.getByText('Price: $420')).toBeVisible();
  expect(asked()).toBe(1);
});

test('when the next page of a list does not come, what is there stays', async ({ page }) => {
  const seller = await addSeller();
  let isBroken = true;
  await page.route('**/v1/items*', async (route) => {
    const isFirst = !route.request().url().includes('after=');
    const response = await route.fetch({
      url: route
        .request()
        .url()
        .replace(/after=\w+/, ''),
    });
    const { items } = (await response.json()) as { items: unknown[] };
    if (isFirst) await route.fulfill({ response, json: { items, next: 'abc' } });
    else if (isBroken)
      await route.fulfill({ status: 400, json: { error: { code: 'invalid_request' } } });
    else await route.fulfill({ response, json: { items: [], next: null } });
  });
  await openTry(page, 'items', seller);
  const again = page.getByRole('button', { name: 'Try again' });
  await expect(page.getByRole('alert')).toHaveText('That did not load.');
  await expect(page.getByRole('link', { name: '$420' })).toBeVisible();
  await expect(again).toHaveCount(1);
  isBroken = false;
  await again.click();
  await expect(again).toBeHidden();
  await expect(page.getByRole('link', { name: '$420' })).toBeVisible();
});

test('a refusal that no field shows still says something', async ({ page }) => {
  const buyer = await addPerson();
  await page.goto(
    `${bookUrl}?page=list&token=${buyer.session.accessToken}&q=${'long '.repeat(50)}`,
  );
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('We cannot search for that. Change it, or start again.');
  await expect(alert.getByRole('link', { name: 'Start again' })).toBeVisible();

  await openTry(page, 'items', await addSeller(), { id: 'not-an-id' });
  await expect(alert).toHaveText('This is not here any more.');

  await openTry(page, 'write', buyer, { id: 'not-an-id' });
  await page.getByRole('button', { name: 'Message the seller' }).click();
  await page.getByLabel('Your message').fill('Is it still there?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(alert).toHaveText('Please check what you typed.');
});

/** Every answer of the API comes this much later. */
const slowDown = (page: Page, ms: number) =>
  page.route('**/v1/**', async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fulfill({ response });
  });

test('a heart is what was tapped last, however slow the Wi-Fi is', async ({ page }) => {
  const seller = await addSeller();
  const buyer = await addPerson();
  const heart = page.getByRole('button', { name: 'Follow card 0' });
  const followed = async () => (await buyer.ask('GET /v1/follows/ids')).follows.length;
  await openTry(page, 'rows', buyer, seller.item);
  await slowDown(page, 300);
  await page.evaluate(() => {
    const shown: string[] = [];
    Object.assign(globalThis, { shown });
    const heartOf = () => document.querySelector('.heart-top')?.ariaPressed ?? 'none';
    new MutationObserver(() => shown.push(heartOf())).observe(document.body, {
      subtree: true,
      attributeFilter: ['aria-pressed'],
    });
  });
  /** What the heart was while `tap` went to the server and the list came back. */
  async function watch(tap: () => Promise<void>, lastMethod: 'POST' | 'DELETE') {
    await page.evaluate(() => (globalThis as unknown as { shown: string[] }).shown.splice(0));
    // The list that the app asks for after the last answer. One that it has asked for before can still arrive.
    let isAnswered = false;
    page.on('response', (response) => {
      if (response.request().method() === lastMethod) isAnswered = true;
    });
    const asked = page.waitForRequest(
      (request) => isAnswered && request.url().endsWith('/v1/follows/ids'),
    );
    await tap();
    await (await (await asked).response())?.finished();
    return page.evaluate(() => (globalThis as unknown as { shown: string[] }).shown);
  }
  const twice = async () => {
    await heart.click();
    await heart.click();
  };
  expect(await watch(twice, 'DELETE')).toEqual(['true', 'false']);
  expect(await followed()).toBe(0);
  expect(await watch(() => heart.click(), 'POST')).toEqual(['true']);
  expect(await followed()).toBe(1);
  expect(await watch(twice, 'POST')).toEqual(['false', 'true']);
  expect(await followed()).toBe(1);

  // Somebody has taken it off on another phone. This page hears of it.
  const [one] = (await buyer.ask('GET /v1/follows/ids')).follows;
  await buyer.ask('DELETE /v1/follows/{followId}', { path: { followId: one?.id ?? '' } });
  await comeBack(page);
  await expect(heart).toHaveAttribute('aria-pressed', 'false');
});

test('a second tap on something else is sent too', async ({ page }) => {
  const [first, second, buyer] = [await addSeller(), await addSeller(), await addPerson()];
  await openTry(page, 'rows', buyer, first.item, second.item);
  // Nothing is answered before the last tap, however slow the finger is.
  let answers = Promise.withResolvers<void>();
  await page.route('**/v1/**', async (route) => {
    const response = await route.fetch();
    await answers.promise;
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'Follow row 0' }).click();
  await page.getByRole('button', { name: 'Follow row 1' }).click();
  answers.resolve();
  await expect(page.locator('main').getByRole('status')).toHaveText(
    `${first.item.id} ${second.item.id}`,
  );
  expect((await buyer.ask('GET /v1/follows/ids')).follows).toHaveLength(2);

  // Each message has an id of its own, or the second would be taken for the first.
  const sent = page.waitForResponse((response) =>
    /still there/.test(response.request().postData() ?? ''),
  );
  answers = Promise.withResolvers<void>();
  await page.getByRole('button', { name: 'Say hello' }).click();
  await page.getByRole('button', { name: 'Say hello' }).click();
  await page.getByRole('button', { name: 'Ask for it' }).click();
  answers.resolve();
  await sent;
  expect(await messagesOf(buyer)).toEqual(['Hello', 'Is it still there?']);
});

/** What this person has written to a seller. */
async function messagesOf(buyer: Person): Promise<string[]> {
  const { threads } = await buyer.ask('GET /v1/threads', { query: { side: 'buying' } });
  const path = { threadId: threads[0]?.id ?? '' };
  const { messages } = await buyer.ask('GET /v1/threads/{threadId}/messages', { path });
  return messages.map(({ body }) => body);
}

test('a message whose answer got lost is there once, also when somebody types it again', async ({
  page,
}) => {
  const seller = await addSeller();
  const buyer = await addPerson();
  const sent: string[] = [];
  let isLost = true;
  await page.addInitScript(() => {
    Math.random = () => 0.9; // the app waits long enough to say so
  });
  await page.route('**/v1/threads', async (route) => {
    sent.push(route.request().postData() ?? '');
    await (isLost ? loseAnswer(route) : route.continue());
  });
  const write = async (text: string) => {
    await page.getByRole('button', { name: 'Message the seller' }).click();
    await page.getByLabel('Your message').fill(text);
    await page.getByRole('button', { name: 'Send' }).click();
  };
  await openTry(page, 'write', buyer, seller.item);
  await write('Is it still there?');
  // The truth, and not that the app is busy.
  await expect(page.getByRole('dialog').getByRole('status')).toContainText(
    /^No connection\. We try again/,
    { timeout: 10_000 },
  );
  await expect(page.getByRole('alert')).toContainText('No connection.', { timeout: 30_000 });
  expect(new Set(sent).size).toBe(1);

  // They close it, and the phone closes the app.
  await page.keyboard.press('Escape');
  await page.reload();
  isLost = false;
  await write('Is it still there?');
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(new Set(sent).size).toBe(1);
  // After a clear answer the same words are a new message.
  await write('Is it still there?');
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(await messagesOf(buyer)).toEqual(['Is it still there?', 'Is it still there?']);
});

test('a screen reader hears once that the app waits, and not each second', async ({ page }) => {
  const seller = await addSeller();
  await page.clock.install();
  await openTry(page, 'write', await addPerson(), seller.item);
  await page.route('**/v1/threads', (route) =>
    route.fulfill({
      status: 429,
      headers: { 'retry-after': '40' },
      json: { error: { code: 'too_many_requests', message: 'Too many', requestId: 'r' } },
    }),
  );
  await page.getByRole('button', { name: 'Message the seller' }).click();
  await page.getByLabel('Your message').fill('Hello');
  // The clock goes on only when the test says so. Each number is there for a second, and that is easily missed.
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.getByRole('button', { name: 'Send' }).click();
  const note = page.getByRole('dialog').getByRole('status');
  await expect(note).toContainText('We go on by ourselves in 40 s.');
  await page.clock.runFor(2_000);
  await expect(note).toContainText('We go on by ourselves in 38 s.');
  const said = await note.ariaSnapshot();
  expect(said).toContain('Too many at once. We go on by ourselves.');
  await page.clock.runFor(2_000);
  await expect(note).toContainText('We go on by ourselves in 36 s.');
  expect(await note.ariaSnapshot()).toBe(said);
});

test('marking text with the mouse does not close a sheet', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 850 });
  await page.goto(bookUrl);
  await page.getByRole('button', { name: 'Open a sheet' }).click();
  const field = page.getByLabel('Player');
  await field.fill('Marcus Vale');
  await field.click(); // which waits until the sheet has come to rest
  const { x = 0, y = 0 } = (await field.boundingBox()) ?? {};
  await page.mouse.move(x + 60, y + 20);
  await page.mouse.down();
  await page.mouse.move(x - 200, y + 20);
  await page.mouse.up();
  await expect(field).toHaveValue('Marcus Vale');
  await page.mouse.click(x - 200, y + 20);
  await expect(page.getByRole('dialog')).toBeHidden();
});

test('a photo that does not load asks for one new link, and comes back with the connection', async ({
  page,
}) => {
  let isThere = false;
  const asked: string[] = [];
  await page.route('**/*.jpg', async (route) => {
    asked.push(new URL(route.request().url()).pathname);
    if (isThere) await route.fulfill({ contentType: 'image/svg+xml', body: SQUARE });
    else await route.abort();
  });
  await page.goto(`${bookUrl}?page=picture`);
  await expect(page.getByText('Links: 2')).toBeVisible();
  await expect(page.getByText('No photo at the moment')).toBeVisible();
  expect(asked).toEqual(['/missing-1.jpg', '/missing-2.jpg']);
  // It was there for a while, and its link is too old again.
  await page.getByRole('button', { name: 'Good link' }).click();
  const picture = page.getByRole('img', { name: 'A card' });
  await expect
    .poll(() => picture.evaluate((one: HTMLImageElement) => one.naturalWidth))
    .not.toBe(0);
  await page.getByRole('button', { name: 'Bad link' }).click();
  await expect(page.getByText('Links: 3')).toBeVisible();
  await expect(page.getByText('No photo at the moment')).toBeVisible();

  isThere = true;
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  await expect(picture).toBeVisible();
  expect(asked.at(-1)).toBe('/missing-3.jpg');
});
const SQUARE = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';

test('nobody signs out by accident while something waits', async ({ page }) => {
  const person = await addPerson();
  await openTry(page, 'leave', person);
  await page.getByRole('button', { name: 'Sell three' }).click();
  await expect(page.getByText('Kept: 3')).toBeVisible();
  const question = page.getByRole('dialog', { name: '3 sales are not sent yet.' });
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
  for (const no of ['Stay', 'Close']) {
    await signOut.click();
    await question.getByRole('button', { name: no }).click();
    await expect(question).toBeHidden();
    expect(await isKept(page, person.id)).toBe(true);
  }
  await signOut.click();
  await question.getByRole('button', { name: 'Sign out and keep them on this phone' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('session'))).toBeNull();
  await expect(page.getByText('Kept: 3')).toBeVisible();
});

test('what is over is loaded again, once', async ({ page }) => {
  // It goes on only when the test says so.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  // The app sets its clock by the answers of the API, and this test moves that clock.
  await page.addInitScript(() => {
    const { prototype } = Headers;
    const read = Reflect.get(prototype, 'get') as typeof prototype.get;
    prototype.get = function get(name) {
      return name === 'date' ? null : read.call(this, name);
    };
  });
  await openTry(page, 'leave', await addPerson());
  await expect(page.locator('.time-left')).toHaveText('1:00 left');
  const said = page.getByText('It is over');
  await expect(said).toBeHidden();
  await page.clock.fastForward(61_000);
  await expect(said).toBeVisible();
  await page.clock.fastForward(6_000); // the words go after five seconds
  await expect(said).toBeHidden();
  await page.clock.fastForward(3_000);
  await expect(said).toBeHidden();
});

test('news come while the page is open, and bring what they are about', async ({ page }) => {
  const person = await addPerson();
  await signIn(page, person);
  await page.clock.install();
  let unread = 1;
  await page.route('**/v1/notifications/count', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { unread, isMore: false } });
  });
  const news = count(page, 'GET', '/v1/notifications/count');
  // Of a buyer: the number at Home.
  const waiting = count(page, 'GET', '/v1/me/waiting');
  await page.goto(`${APP}/cards`);
  await expect.poll(() => [news(), waiting()]).toEqual([1, 1]);
  // The app counts the time from the last answer, so that has to be here before the clock goes on.
  await expect(page.getByRole('link', { name: 'News, 1 new' })).toBeVisible();
  await page.clock.fastForward(36_000);
  await expect.poll(news).toBe(2);
  expect(waiting()).toBe(1);
  unread = 2;
  const next = page.getByRole('link', { name: 'News, 2 new' });
  await expect(async () => {
    await page.clock.fastForward(36_000);
    await expect(next).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect.poll(waiting).toBe(2);
});

test('a stranger who taps a heart chooses a name, and then it is set', async ({ page }) => {
  const seller = await addSeller();
  const email = `m8-shell-${randomUUID()}@example.com`;
  await page.goto(`${APP}/health`);
  await page.evaluate((itemId) => {
    const step = { next: '/shows', wish: { what: 'follow', itemId }, savedAt: Date.now() };
    localStorage.setItem('signin', JSON.stringify(step));
  }, seller.item.id);
  await page.goto(`${APP}/sign-in?next=%2Fshows`);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await page.getByLabel('Code').fill(await readCode(email));
  await page.getByRole('button', { name: 'Go on' }).click();
  await expect(page).toHaveURL(`${APP}/welcome?next=%2Fshows`, SIGN_IN);
  const { userId, accessToken } = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem('session') ?? '{}') as {
        userId: string;
        accessToken: string;
      },
  );
  made.push(userId);

  // They close the app here, and tap another heart later. On a bad connection that is before the app knows who they are.
  for (const isKnown of [true, false]) {
    const other = await page.context().newPage();
    const tapped = Promise.withResolvers<void>();
    await other.route('**/v1/me', async (route) => {
      if (!isKnown) await tapped.promise;
      await route.continue();
    });
    const me = isKnown && other.waitForResponse('**/v1/me');
    await other.goto(`${bookUrl}?page=rows&token=${accessToken}&item=${seller.item.id}`);
    if (me) await (await me).finished();
    await other.getByRole('button', { name: 'Follow card 0' }).click();
    await expect(other).toHaveURL(/\/sign-in\?next=/);
    expect(await isKept(other, seller.item.id)).toBe(true);
    tapped.resolve();
    await other.close();
  }

  await page.getByLabel('Short name').fill(`s_${randomUUID().slice(0, 8)}`);
  await page.getByLabel('Your name or the name of your shop').fill('Sam Field');
  await page.getByLabel('I am 18 or older').check();
  const followed = page.waitForResponse('**/v1/follows');
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page).toHaveURL(`${APP}/shows`);
  expect((await followed).status()).toBe(201);
});

test('a heart that the API refuses says why, and where to go on', async ({ page }) => {
  const seller = await addSeller();
  await openTry(page, 'rows', await addPerson(), seller.item);
  await page.route('**/v1/follows', (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'too_many_follows', message: 'Too many', requestId: 'r' } },
    }),
  );
  const heart = page.getByRole('button', { name: 'Follow card 0' });
  await heart.click();
  await page.getByRole('dialog').locator('.button.main').click();
  await expect(page).toHaveURL(/\/watching$/);
  await page.goBack();
  await expect(heart).toHaveAttribute('aria-pressed', 'false');
});

test('a screen whose file did not arrive opens with the next tap', async ({ page, context }) => {
  // Nothing brings the file before the connection is gone: no service worker, and not the app itself after three seconds.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => undefined });
  });
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.goto(`${APP}/cards`);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('All cards');
  await context.setOffline(true);
  await page.clock.resume();
  const tab = (name: string) => page.getByRole('navigation').getByRole('link', { name });
  await tab('Show').click();
  await expect(heading).toHaveText('This page did not load.');
  await tab('Cards').click();
  await expect(heading).toHaveText('All cards');
  await context.setOffline(false);
  await tab('Show').click();
  await expect(heading).toHaveText(ANY_SHOW);

  // All others come by themselves as soon as there is a connection. The clock stands still, so nothing else loads them.
  await page.clock.pauseAt(Date.now() + 300_000);
  const loaded = watchFiles(page);
  await page.reload();
  await expect(heading).toHaveText(ANY_SHOW);
  await context.setOffline(true);
  await context.setOffline(false);
  const files = new Set(LOADED.map(({ load }) => String(load))).size;
  await expect.poll(() => loaded.size).toBeGreaterThan(files);
});

test('a tap on the open tab goes to the top, and is no step back', async ({ page }) => {
  await page.goto(`${APP}/shows`);
  const tab = page.getByRole('navigation').getByRole('link', { name: 'Cards' });
  await tab.click();
  await expect(page).toHaveURL(`${APP}/cards`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards'); // it has gone to the top by itself
  await page.evaluate(() => {
    document.body.style.minHeight = '300vh';
    scrollTo(0, 500);
  });
  await tab.click();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await tab.click();
  await page.goBack();
  await expect(page).toHaveURL(`${APP}/shows`);
});

test('an older iPhone comes back to the same place after the sign-in', async ({ page }) => {
  // It came to iPhones with 17.0, and Next also supports 16.4.
  await page.addInitScript(() => Reflect.deleteProperty(URLSearchParams.prototype, 'size'));
  await page.goto(`${APP}/deals?tab=messages`);
  await expect(page).toHaveURL(`${APP}/sign-in?next=%2Fdeals%3Ftab%3Dmessages`);
});
