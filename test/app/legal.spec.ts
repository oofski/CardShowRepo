import { randomInt, randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import { legalDay } from '../../apps/web/src/legal.ts';
import { LAWYERS_TEXT, test } from './front.ts';
import {
  check,
  cutConnection,
  expect,
  loseAnswer,
  type People,
  readCode,
  refuse,
  reopen,
  restoreConnection,
  takePicture,
  type World,
} from './person.ts';

// The terms and what we do with data: the pages of the website, and the yes of a person in the app.

const [OLD, HOLDS, TO_COME] = ['2026-02-01', '2026-03-01', '2999-01-01'];
const terms = (...days: string[]) =>
  Object.fromEntries(days.map((day) => [`terms/${day}.md`, LAWYERS_TEXT]));
const PRIVACY = { 'privacy/2026-03-01.md': LAWYERS_TEXT };

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const create = (page: Page) => page.getByRole('button', { name: 'Create my account' });
/** The words below it are read out with it. */
const yes = (page: Page, day = 'March 1, 2026') =>
  page.getByRole('checkbox', { name: `I agree to the terms Those of ${day}.`, exact: true });
const news = (page: Page) => page.locator('.note', { hasText: 'We have new terms.' });
/** The account is made. Whoever buys and was on the way to nothing else begins at Home. */
async function isAtHome(page: Page): Promise<void> {
  await expect(page).toHaveURL('/home');
  await expect(page.getByRole('link', { name: 'News', exact: true })).toBeVisible();
}

const DAY_MS = 24 * 60 * 60_000;
/** The day in so many days, in UTC. */
const dayIn = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);

/** Up to the point where somebody chooses their name. */
async function signIn(page: Page, people: People): Promise<void> {
  const email = `m9-legal-${randomUUID()}@example.com`;
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await page.getByLabel('Code', { exact: true }).fill(await readCode(email));
  await page.getByRole('button', { name: 'Go on' }).click();
  await expect(heading(page)).toHaveText('Choose your name');
  await people.adopt(page);
}
async function typeName(page: Page): Promise<string> {
  const handle = `p_${randomInt(1e9)}`;
  await page.getByLabel('Short name').fill(handle);
  await page.getByLabel('Your name or the name of your shop').fill('Jordan Lee');
  await page.getByLabel('I am 18 or older').check();
  return handle;
}

/** What the database has of somebody: the version, whether there is a time, and every yes in the history. */
async function keptOf(world: World, handle: string) {
  const [row] = await world.query(
    `select terms_agreed as version, now() - terms_agreed_at < interval '5 minutes' as "isNow",
            (select json_agg(json_build_object('action', action, 'version', after->>'termsAgreed')
                             order by created_at)
               from app.audit_log
              where entity_id = users.id and action in ('user.created', 'user.terms_agreed')) as history
       from app.users where handle = $1`,
    [handle],
  );
  return row;
}

async function checkAllSizes(page: Page, name: string): Promise<void> {
  for (const { width, text } of [
    { width: 390, text: 100 },
    { width: 320, text: 100 },
    { width: 1_200, text: 100 },
    { width: 390, text: 200 },
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
    await takePicture(page, `legal/${name}-${text}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
}

const robotsOf = (page: Page) =>
  page.evaluate(() => ({
    robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? null,
    canonical: new URL(document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? '')
      .pathname,
  }));

test('without a text the pages say so, and nobody is asked for anything', async ({
  host,
  page,
  people,
  world,
}) => {
  test.slow(); // about 20 pages, one after the other
  await host.deploy({ settings: { SEARCH_ENGINES: 'on', SUPPORT_EMAIL: 'ask@example.com' } });
  const seen: string[] = [];
  /** Once all has come. */
  const read = async (on: Page, path: string) => {
    await on.goto(path);
    await expect(heading(on)).toHaveCount(1);
    await on.waitForLoadState('networkidle');
    await expect(on.locator('.shapes')).toHaveCount(0);
    seen.push(`${path} ${await on.evaluate(() => document.title + document.body.innerText)}`);
  };
  await read(page, '/terms');
  await expect(page.getByRole('article')).toHaveText(
    'TermsWe have no terms yet. When we have some, they stand here, and the app tells you.',
  );
  expect(await robotsOf(page)).toEqual({ robots: 'noindex', canonical: '/terms' });
  await checkAllSizes(page, 'none');
  await read(page, '/privacy');
  await expect(page.getByRole('article')).toHaveText(
    'PrivacyWe have not written this page yet. When we have, it stands here. Do you have a question ' +
      'about your data? Write to ask@example.com.',
  );
  expect(await robotsOf(page)).toEqual({ robots: 'noindex', canonical: '/privacy' });
  await checkAllSizes(page, 'none-privacy');
  for (const path of ['/', '/cards', '/sign-in']) await read(page, path);

  await signIn(page, people);
  await expect(page.getByRole('checkbox')).toHaveCount(1); // for the age
  await read(page, '/welcome');
  const handle = await typeName(page);
  await create(page).click();
  await isAtHome(page);
  expect(await keptOf(world, handle)).toEqual({
    version: null,
    isNow: null,
    history: [{ action: 'user.created', version: null }],
  });
  for (const path of ['/cards', '/account', '/account/terms']) await read(page, path);
  await expect(page.getByText('We have no terms yet.')).toBeVisible();
  expect(seen.filter((text) => /\bagree/i.test(text))).toEqual([]);
  expect(seen.filter((text) => /\bterms\b|\bprivacy\b/i.test(text)).map((one) => one.split(' ')[0]))
    // Their own pages, which nothing leads to.
    .toEqual(['/terms', '/privacy', '/account/terms']);
});

test('each text has an address of its own, and says whether it holds', async ({ host, page }) => {
  const [first, second] = [`${LAWYERS_TEXT}\nThe first words.`, `${LAWYERS_TEXT}\nBetter words.`];
  await host.deploy({
    settings: { SEARCH_ENGINES: 'on' },
    legal: {
      [`terms/${OLD}.md`]: first,
      [`terms/${HOLDS}.md`]: second,
      [`terms/${TO_COME}.md`]: LAWYERS_TEXT,
      [`privacy/${TO_COME}.md`]: LAWYERS_TEXT,
    },
  });
  const article = page.getByRole('article');
  await page.goto('/terms');
  await expect(page).toHaveTitle('Terms · Dealt Cards');
  await expect(article).toContainText(
    'A new version takes effect on January 1, 2999. Read it.In force since March 1, 2026.1. The first one',
  );
  await expect(article).toContainText('Better words.Older versions: February 1, 2026.');
  await expect(article).not.toContainText('Reviewed by');
  expect(await robotsOf(page)).toEqual({ robots: null, canonical: '/terms' });

  await article.getByRole('link', { name: 'February 1, 2026' }).click();
  await expect(page).toHaveURL(`/terms/${OLD}`);
  await expect(page).toHaveTitle('Terms from February 1, 2026 · Dealt Cards');
  await expect(article).toContainText(
    'This version is not in force any more. It was from February 1, 2026 to March 1, 2026. ' +
      'Read the present one.',
  );
  await expect(article).toContainText('The first words.');
  expect(await robotsOf(page)).toEqual({ robots: 'noindex', canonical: `/terms/${OLD}` });

  await article.getByRole('link', { name: 'Read the present one' }).click();
  await article.getByRole('link', { name: 'Read it' }).click();
  await expect(page).toHaveURL(`/terms/${TO_COME}`);
  await expect(article).toContainText(
    'This version is not in force yet. It takes effect on January 1, 2999. Read the present one.',
  );
  expect((await robotsOf(page)).robots).toBe('noindex');

  await page.goto(`/terms/${HOLDS}`);
  await expect(article).toContainText('TermsIn force since March 1, 2026.1. The first one');
  await expect(article).not.toContainText('Older versions');
  // One text, and one address for search engines.
  expect(await robotsOf(page)).toEqual({ robots: null, canonical: '/terms' });

  await page.goto('/privacy');
  await expect(article).toHaveText(
    'PrivacyOur first text takes effect on January 1, 2999. Read it.',
  );
  expect((await robotsOf(page)).robots).toBe('noindex');

  for (const path of ['/terms/2026-02-02', '/terms/README', '/terms/..%2FREADME', '/privacy/x']) {
    expect((await page.request.get(path)).status(), path).toBe(404);
  }
});

test('a long text is easy to read on every screen, and is only ever text', async ({
  host,
  page,
}) => {
  const long = [
    'Reviewed by a lawyer: 2026-01-01',
    '## 1. Who we are',
    'We are “Dealt Cards”. Write to a-very-long-name-of-somebody@a-very-long-name-of-a-company.example.com or see https://example.com/a/very/long/address/that/does/not/fit/on/a/phone?with=more.',
    'help@example.com',
    '**You** means whoever uses it, & 1 < 2.\nA line of its own.',
    '### 1.1 What you may do',
    '- Look at cards\n- **Buy** a card. The seller hands it to you at the table, and you pay the seller there. We take no part in it, and we take no fee for it\n- https://example.com',
    '(a)   You pay the seller at the table.\n(b)   You look at the card first.',
    `## 2. ${'Verylongwordwithoutanyend'.repeat(6)}`,
    'You pay the seller at the table, and we take no fee. '.repeat(40),
    'x'.repeat(600),
  ].join('\r\n\r\n');
  await host.deploy({
    settings: { APP_NAME: 'Lone Star Sports Card Exchange' },
    legal: {
      [`terms/${OLD}.md`]: LAWYERS_TEXT,
      [`terms/${HOLDS}.md`]: `\uFEFF${long}`,
      [`privacy/${HOLDS}.md`]: long,
    },
  });
  await page.goto('/terms');
  const article = page.getByRole('article');
  await expect(article.getByRole('heading')).toHaveText([
    'Terms',
    '1. Who we are',
    '1.1 What you may do',
    /^2\. Verylong/,
  ]);
  await expect(article.getByRole('listitem')).toHaveText([
    'Look at cards',
    /^Buy a card\./,
    'https://example.com',
  ]);
  await expect(article.locator('strong')).toHaveText(['You', 'Buy']);
  expect(
    await article
      .getByRole('link')
      .evaluateAll((all) => all.map((one) => one.getAttribute('href'))),
  ).toEqual([
    'mailto:a-very-long-name-of-somebody@a-very-long-name-of-a-company.example.com',
    'https://example.com/a/very/long/address/that/does/not/fit/on/a/phone?with=more',
    'mailto:help@example.com',
    'https://example.com',
    `/terms/${OLD}`,
  ]);
  await checkAllSizes(page, 'text');
  await page.goto('/privacy');
  await expect(article.getByRole('listitem')).toHaveCount(3);
  await checkAllSizes(page, 'text-privacy');
});

test('a text can be read without a script, and while the API is away', async ({
  host,
  browser,
  page,
  errors,
}) => {
  const legal = { ...terms(HOLDS), ...PRIVACY };
  await host.deploy({ settings: { API_URL: 'http://127.0.0.1:9' }, legal }); // nobody is there
  const context = await browser.newContext({ javaScriptEnabled: false });
  const reader = await context.newPage();
  for (const path of ['/terms', `/terms/${HOLDS}`, '/privacy']) {
    const answer = await reader.goto(host.front.url + path);
    expect(answer?.status()).toBe(200);
    await expect(heading(reader)).toHaveText(path === '/privacy' ? 'Privacy' : 'Terms');
    await expect(reader.getByRole('article')).toContainText('You pay the seller at the table');
  }
  await context.close();

  // It leaves nothing behind, and asks nobody.
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  await page.goto('/terms', { waitUntil: 'networkidle' });
  expect(asked.filter((path) => !path.startsWith('/_next/static/'))).toEqual(['/terms']);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  expect(await page.context().cookies()).toEqual([]);
  expect(errors).toEqual([]);
});

test.describe('in the app', () => {
  // Each version of the app comes from the server at once.
  test.use({ serviceWorkers: 'block' });

  test('nobody makes an account without a yes to the terms @iphone', async ({
    host,
    page,
    people,
    world,
  }) => {
    await host.deploy({ legal: { ...terms(OLD, HOLDS, TO_COME), ...PRIVACY } });
    await signIn(page, people);
    await expect(yes(page)).not.toBeChecked();
    const handle = await typeName(page);
    await expect(create(page)).toBeDisabled();
    await page.getByLabel('Short name').press('Enter');
    await expect(heading(page)).toHaveText('Choose your name');
    await checkAllSizes(page, 'welcome');

    // They read it in a tab of its own, and what they have typed stays.
    const read = page.getByRole('link', { name: 'Read the terms' });
    const [tab] = await Promise.all([page.waitForEvent('popup'), read.click()]);
    await expect(tab).toHaveURL(`/terms/${HOLDS}`);
    await expect(tab.getByRole('article')).toContainText('In force since March 1, 2026.');
    await tab.close();
    await expect(page.getByRole('link', { name: 'What we do with your data' })).toHaveAttribute(
      'href',
      '/privacy',
    );
    await expect(page.getByLabel('Short name')).toHaveValue(handle);

    await yes(page).check();
    await page.getByLabel('I am 18 or older').uncheck();
    await expect(create(page)).toBeDisabled();
    await page.getByLabel('I am 18 or older').check();
    await refuse(page, 'POST /v1/me', { status: 500, code: 'internal_error' });
    await create(page).click();
    await expect(page.locator('.note.bad')).toBeVisible();
    // Whoever comes back is asked again.
    await page.reload();
    await expect(yes(page)).not.toBeChecked();
    await typeName(page);
    await page.getByLabel('Short name').fill(handle);
    await yes(page).check();
    await create(page).click();
    await isAtHome(page);
    expect(await keptOf(world, handle)).toEqual({
      version: HOLDS,
      isNow: true,
      history: [{ action: 'user.created', version: HOLDS }],
    });
    await expect(news(page)).toHaveCount(0);
    await page.goto('/account/terms');
    await expect(page.getByText('You have agreed to them.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'I agree' })).toHaveCount(0);
  });

  test('only a text about data asks for no yes', async ({ host, page, people }) => {
    await host.deploy({ legal: { ...terms(TO_COME), ...PRIVACY } });
    await signIn(page, people);
    await expect(page.getByRole('checkbox')).toHaveCount(1);
    await expect(page.getByText('Please read what we do with your data.')).toBeVisible();
    await typeName(page);
    await create(page).click();
    await isAtHome(page);
    await expect(news(page)).toHaveCount(0);
  });

  test('somebody from before sees a note until they say yes, and nothing is locked', async ({
    host,
    people,
    world,
  }) => {
    test.slow(); // it looks 12 times for what breaks a rule
    await host.deploy({ legal: { ...terms(HOLDS), ...PRIVACY } });
    const seller = await people.addSeller();
    const card = await people.addItem(seller);
    const buyer = await people.addPerson();
    const phone = await buyer.open('/cards');
    await expect(news(phone)).toBeVisible();
    // Where a buyer begins, it stands too.
    await phone.goto('/home');
    await expect(news(phone)).toBeVisible();
    const other = await buyer.open('/cards');
    await expect(news(other)).toBeVisible();
    await checkAllSizes(phone, 'note');
    const again = await reopen(phone);
    await expect(news(again)).toBeVisible();
    // Without a yes they do what they came for.
    await again.goto(`/items/${card.id}`);
    await expect(again.getByText(card.player).first()).toBeVisible();
    await buyer.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId: card.id },
      body: { amountCents: 30_000, channel: 'booth' },
    });

    await again.goto('/account');
    await checkAllSizes(again, 'account');
    await news(again).getByRole('link', { name: 'Look at them' }).click();
    await expect(again).toHaveURL('/account/terms');
    await expect(again.getByText('In force since March 1, 2026.')).toBeVisible();
    await expect(again.getByRole('link', { name: 'Read the terms' })).toHaveAttribute(
      'href',
      `/terms/${HOLDS}`,
    );
    await expect(again.getByText(/^You agreed to those/)).toHaveCount(0);
    await expect(again.getByText('You do not agree? Write to help@example.com.')).toBeVisible();
    await checkAllSizes(again, 'agree');

    const agree = again.getByRole('button', { name: 'I agree' });
    await cutConnection(again);
    await agree.click();
    await expect(again.locator('.note.bad')).toContainText('No connection.');
    await expect(agree).toBeEnabled();
    await restoreConnection(again);
    await agree.click();
    await agree.click({ force: true, timeout: 2_000 }).catch(() => {}); // it may be gone by now
    await expect(again.getByText('You have agreed to them.')).toBeVisible();
    await again.getByRole('button', { name: 'Back' }).click();
    await expect(heading(again)).toHaveText('Your account');
    await expect(news(again)).toHaveCount(0);
    await again.goto('/cards');
    await expect(heading(again)).toHaveText('All cards');
    await expect(news(again)).toHaveCount(0);
    // Their other phone hears of it when the app starts there again.
    const started = await reopen(other);
    await expect(started.getByRole('link', { name: 'Your account', exact: true })).toBeVisible();
    await started.waitForLoadState('networkidle');
    await expect(news(started)).toHaveCount(0);
    expect(await keptOf(world, buyer.handle)).toEqual({
      version: HOLDS,
      isNow: true,
      history: [
        { action: 'user.created', version: null },
        { action: 'user.terms_agreed', version: HOLDS },
      ],
    });
  });

  test('a phone keeps the version that somebody has seen, and hears of a newer one later', async ({
    host,
    page,
    people,
    world,
  }) => {
    await host.deploy({ legal: terms(OLD) });
    await signIn(page, people);
    const handle = await typeName(page);
    await yes(page, 'February 1, 2026').check();
    // The new terms are out while the page is open, and this phone does not know them yet.
    await host.deploy({ legal: terms(OLD, HOLDS) });
    const read = page.getByRole('link', { name: 'Read the terms' });
    const [tab] = await Promise.all([page.waitForEvent('popup'), read.click()]);
    await expect(tab.getByRole('article')).toContainText('This version is not in force any more.');
    await tab.close();
    await create(page).click();
    await isAtHome(page);
    expect((await keptOf(world, handle))?.['version']).toBe(OLD);
    await expect(news(page)).toHaveCount(0);

    await page.reload();
    await news(page).getByRole('link', { name: 'Look at them' }).click();
    await expect(page.getByText('You agreed to those of February 1, 2026.')).toBeVisible();
    await page.getByRole('button', { name: 'I agree' }).click();
    await expect(page.getByText('You have agreed to them.')).toBeVisible();
    expect((await keptOf(world, handle))?.['version']).toBe(HOLDS);

    // Back to the version before, for a mistake in the app. Nobody is asked for less than they have said.
    await host.deploy({ legal: terms(OLD) });
    await page.goto('/cards');
    await expect(page.getByRole('link', { name: 'Your account', exact: true })).toBeVisible();
    await expect(news(page)).toHaveCount(0);
  });

  test('a tick counts only for the version that it was made for', async ({
    host,
    people,
    world,
    page,
  }) => {
    const next = dayIn(1);
    await host.deploy({ legal: terms(HOLDS, next) });
    await signIn(page, people);
    const handle = await typeName(page);
    await yes(page).check();
    await expect(create(page)).toBeEnabled();
    // Noon passes while they still type.
    await page.clock.setFixedTime(`${next}T12:01:00Z`);
    await page.getByLabel('Your name or the name of your shop').fill('Jordan Li');
    await expect(yes(page, legalDay(next))).not.toBeChecked();
    await expect(page.getByRole('link', { name: 'Read the terms' })).toHaveAttribute(
      'href',
      `/terms/${next}`,
    );
    await expect(create(page)).toBeDisabled();
    await yes(page, legalDay(next)).check();
    await create(page).click();
    await isAtHome(page);
    expect((await keptOf(world, handle))?.['version']).toBe(next);
  });

  test('a tick that is gone again keeps nobody out', async ({ host, people, world, page }) => {
    const next = dayIn(1);
    await host.deploy({ legal: terms(next) });
    const taken = (await people.addPerson()).handle;
    await signIn(page, people);
    const handle = await typeName(page);
    // This phone is a day ahead, and learns of it with the next answer.
    await page.clock.setFixedTime(`${next}T12:01:00Z`);
    await page.getByLabel('Short name').fill(taken);
    await yes(page, legalDay(next)).check();
    await create(page).click();
    await expect(page.getByText('Somebody has this name')).toBeVisible();
    await page.getByLabel('Short name').fill(handle);
    await expect(page.getByRole('checkbox')).toHaveCount(1);
    await create(page).click();
    await isAtHome(page);
    expect((await keptOf(world, handle))?.['version']).toBeNull();
  });

  test('a phone whose clock is days ahead asks for the terms of today', async ({
    host,
    people,
    world,
    page,
  }) => {
    await host.deploy({ legal: terms(HOLDS, dayIn(2)) });
    await page.clock.install({ time: Date.now() + 5 * DAY_MS });
    await signIn(page, people);
    const handle = await typeName(page);
    await yes(page).check();
    await create(page).click();
    await isAtHome(page);
    expect((await keptOf(world, handle))?.['version']).toBe(HOLDS);
    await page.reload();
    await isAtHome(page);
    await page.waitForLoadState('networkidle');
    await expect(news(page)).toHaveCount(0);
  });

  test('an API that knows no terms yet asks nobody, and a lost answer is no second yes', async ({
    host,
    people,
    world,
  }) => {
    await host.deploy({ legal: terms(HOLDS) });
    const person = await people.addPerson();
    const phone = await person.open('/health');
    let isOldApi = true;
    await phone.route('**/v1/me', async (route) => {
      const response = await route.fetch();
      const { termsAgreed, ...me } = (await response.json()) as { termsAgreed: unknown };
      return route.fulfill({ response, json: isOldApi ? me : { ...me, termsAgreed } });
    });
    await phone.goto('/account/terms');
    await expect(phone.getByText('In force since March 1, 2026.')).toBeVisible();
    await expect(phone.getByRole('button', { name: 'I agree' })).toHaveCount(0);
    await phone.goto('/cards');
    await expect(phone.getByRole('link', { name: 'Your account', exact: true })).toBeVisible();
    await phone.waitForLoadState('networkidle');
    await expect(news(phone)).toHaveCount(0);

    isOldApi = false;
    await phone.goto('/account/terms');
    const { done } = await loseAnswer(phone, 'POST /v1/me/terms');
    await phone.getByRole('button', { name: 'I agree' }).click();
    await done;
    await expect(phone.getByText('You have agreed to them.')).toBeVisible();
    expect((await keptOf(world, person.handle))?.['history']).toEqual([
      { action: 'user.created', version: null },
      { action: 'user.terms_agreed', version: HOLDS },
    ]);
  });

  test('the ways from the app to the website', async ({ host, page, people }) => {
    await host.deploy({});
    await page.goto('/sign-in');
    const what = page.getByText('New here? See what Dealt Cards is.');
    await expect(what.getByRole('link')).toHaveAttribute('href', '/');
    await checkAllSizes(page, 'sign-in');
    await what.getByRole('link').click();
    await expect(heading(page)).toHaveText('The convenient marketplace for card shows.');
    await page.goBack();
    await expect(heading(page)).toHaveText('Sign in or sign up');

    const phone = await (await people.addPerson()).open('/account');
    const help = phone.locator('section', { has: phone.getByRole('heading', { name: 'Help' }) });
    await expect(help.getByRole('link', { name: 'For sellers' })).toHaveAttribute(
      'href',
      '/for-sellers',
    );
    await expect(help.getByRole('link', { name: 'Prices' })).toHaveAttribute('href', '/pricing');
    await help.getByRole('link', { name: 'Prices' }).scrollIntoViewIfNeeded();
    await takePicture(phone, 'legal/help');
  });

  test('whoever is locked out reads why, and no note about terms', async ({
    host,
    people,
    world,
  }) => {
    await host.deploy({ legal: terms(HOLDS) });
    const person = await people.addPerson();
    await world.query("update app.users set status = 'suspended' where id = $1", [person.id]);
    const phone = await person.open('/account/terms');
    await expect(phone).toHaveURL('/account/notices');
    await expect(heading(phone)).toHaveText('Messages from us');
    await expect(news(phone)).toHaveCount(0);
  });
});
