import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

import { loadConfig } from '@app/config';
import { makeTestAccounts } from '@app/providers';
import type { Page, Route } from '@playwright/test';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';

import { SCREENS } from '../../apps/web/src/screens.ts';
import { phoneText } from '../../apps/web/src/screens/people/contact.ts';
import { LAWYERS_TEXT, test as withFront } from './front.ts';
import {
  check,
  codeOf,
  cutConnection,
  expect,
  loseAnswer,
  type Person,
  readCode,
  refuse,
  reopen,
  restoreConnection,
  takePicture,
  test as base,
  type World,
} from './person.ts';

// Signing in, and everything about the person. people-news.spec.ts has the news.

const OURS = 'm8-people-';
const newAddress = () => `${OURS}${randomUUID()}@example.com`;

/**
 * Notes who asks for a code on this phone, and gives the way to take them out of the sign-in server afterwards. It knows
 * them from the first code on, also when nobody types it.
 */
function watchSignUps(page: Page, authUrl: string): () => Promise<void> {
  const addresses = new Set<string>();
  const ids = new Set<string>();
  page.context().on('request', (request) => {
    if (request.url() !== `${authUrl}/otp`) return;
    const { email } = request.postDataJSON() as { email?: string };
    if (email?.startsWith(OURS)) addresses.add(email);
  });
  page.context().on('response', async (response) => {
    if (response.url() !== `${authUrl}/verify` || !response.ok()) return;
    const answer: unknown = await response.json().catch(() => null); // the test can be over by then
    if (answer !== null) ids.add((answer as { user: { id: string } }).user.id);
  });
  return async () => {
    const { storage } = loadConfig({ APP_ENV: 'local', DATABASE_URL: 'postgres://nobody' }); // public
    const headers = { authorization: `Bearer ${storage.secretKey}` };
    for (const email of addresses) {
      const found = await fetch(`${authUrl}/admin/users?filter=${email}`, { headers });
      const { users } = (await found.json()) as { users: { id: string }[] };
      for (const { id } of users) ids.add(id);
    }
    for (const id of ids) {
      await fetch(`${authUrl}/admin/users/${id}`, { method: 'DELETE', headers });
    }
  };
}
/** The phone of somebody who signs up in this test. */
const stranger = async (
  { page, world }: { page: Page; world: World },
  use: (page: Page) => Promise<void>,
) => {
  const forget = watchSignUps(page, world.authUrl);
  await use(page);
  await forget();
};
const test = base.extend<{ stranger: Page }>({ stranger });
const withHost = withFront.extend<{ stranger: Page }>({ stranger });

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const goOn = (page: Page) => page.getByRole('button', { name: 'Go on' });
const codeField = (page: Page) => page.getByLabel('Code', { exact: true });
/** What the page says is wrong. Next has one of its own, which is always empty. */
const problem = (page: Page) => page.locator('.note.bad');
const CODE_IS_NO_GOOD =
  'This code is not right, too old, or used already. Take the newest one, or ask for another.';
/** For a step that has to wait for several servers, one after the other. The app gives each of them as long. */
const SEVERAL = { timeout: 15_000 };
/** What stands anywhere on this phone. */
const isKept = (page: Page, text: string) =>
  page.evaluate((wanted) => JSON.stringify([localStorage, sessionStorage]).includes(wanted), text);

/** The inventory on this phone. */
const copyOn = (page: Page) =>
  page.evaluate(async () => {
    const answer = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Not read'));
      });
    const database = await answer(indexedDB.open('copy'));
    const items = database.transaction('items').objectStore('items');
    const rows = await answer<unknown[]>(items.getAll());
    database.close();
    return rows;
  });

async function askForCode(page: Page, email: string): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await expect(codeField(page)).toBeFocused(SEVERAL); // the server answers when the mail is on its way
}
async function typeCode(page: Page, code: string): Promise<void> {
  await codeField(page).fill(code);
  await goOn(page).click();
}
/**
 * The server wants a real second between two codes, and the app has waited for a minute that did not pass. `before`: what
 * each try needs.
 */
const sendAgain = (page: Page, authUrl: string, before = async () => {}) =>
  expect(async () => {
    await before();
    const [answer] = await Promise.all([
      page.waitForResponse(`${authUrl}/otp`),
      page.getByRole('button', { name: 'Send it again', exact: true }).click(),
    ]);
    expect(answer.status()).toBe(200);
  }).toPass();
/** The clock of the phone goes on by a minute, and the app is opened again. */
async function waitAMinute(page: Page): Promise<void> {
  await page.clock.install({ time: Date.now() + 61_000 });
  await page.reload();
}
/** The sign-in server says yes, its answer gets lost, and nobody reaches it until the connection is back. */
async function loseYes(page: Page, authUrl: string): Promise<{ comeBack: () => void }> {
  let state: 'before' | 'away' | 'back' = 'before';
  await page.route(`${authUrl}/**`, async (route) => {
    if (state === 'away') return route.abort();
    if (state === 'back' || route.request().url() !== `${authUrl}/verify`) return route.fallback();
    state = 'away';
    await route.fetch();
    return route.abort();
  });
  return { comeBack: () => (state = 'back') };
}
/** What the sign-in server answers when it says no. */
const refusal = (status: number, code: string) => ({
  status,
  headers: { 'access-control-allow-origin': '*' },
  json: { error_code: code },
});
/** Requests wait until the test lets them go. */
function hold() {
  const { promise, resolve } = Promise.withResolvers<void>();
  const wait = async (route: Route) => {
    await promise;
    await route.fallback().catch(() => {}); // the page can be gone by then
  };
  return { wait, letGo: resolve };
}
async function chooseName(page: Page, handle = `p_${randomInt(1e9)}`): Promise<string> {
  await expect(heading(page)).toHaveText('Choose your name');
  await page.getByLabel('Short name').fill(handle);
  await page.getByLabel('Your name or the name of your shop').fill('Jordan Lee');
  await page.getByLabel('I am 18 or older').check();
  await page.getByRole('button', { name: 'Create my account' }).click();
  return handle;
}
/** The sign-in server has ended it, and the API has not heard of it. */
async function signOutElsewhere(person: Person, authUrl: string): Promise<void> {
  const headers = { authorization: `Bearer ${(await person.signIn()).accessToken}` };
  const answer = await fetch(`${authUrl}/logout?scope=global`, { method: 'POST', headers });
  expect(answer.ok).toBe(true);
}
const levelOf = async (person: Person) => (await person.ask('GET /v1/me')).verificationLevel;

test('somebody signs up with a phone number and confirms an email address, which is nobody else’s', async ({
  stranger: page,
  people,
  phoneNumber,
  world,
}) => {
  const other = await people.addPerson();
  await page.goto('/sign-in?next=/account');
  await page.getByRole('button', { name: 'Use my phone number' }).click();
  await page.getByLabel('Phone number').fill('555-0100');
  await page.getByRole('button', { name: 'Send the code' }).click();
  await expect(page.getByLabel('Phone number')).toHaveAccessibleDescription(
    'Write the number with its area code, such as 202 555 0100.',
  );
  await page.getByLabel('Phone number').fill(phoneNumber.replace('+1', ''));
  await page.getByRole('button', { name: 'Send the code' }).click();
  await expect(page.getByText(/^Type the numbers that we sent to/)).toHaveText(
    `Type the numbers that we sent to the phone number that ends in ${phoneNumber.slice(-4)}.`,
  );
  await typeCode(page, '123456');
  await chooseName(page);

  // From there somebody only wants to sign in, so a new buyer begins at Home.
  await expect(page).toHaveURL('/home');
  await page.goto('/account');
  const note = page.locator('.note', { hasText: 'Confirm an email address too' });
  await note.getByRole('button', { name: 'Confirm it' }).click();
  const sheet = page.getByRole('dialog', { name: 'Confirm it is you' });
  await expect(sheet).toContainText(
    'To make offers, write messages and sell, confirm an email address too. It keeps out fake offers and shops. Other buyers and sellers do not see it.',
  );
  await sheet.getByLabel('Email').fill(other.email);
  await sheet.getByRole('button', { name: 'Send the code' }).click();
  await expect(sheet.getByLabel('Email')).toHaveAccessibleDescription(
    'This email address belongs to another account. Sign in with it instead.',
  );
  await expect(sheet.getByLabel('Email')).toBeFocused();
  await check(page);

  const email = newAddress();
  await askForCode(page, email);
  // They look for the code in their mail, and the phone closes the app.
  const again = await reopen(page);
  await again.getByRole('button', { name: 'Confirm it' }).click();
  const { comeBack } = await loseYes(again, world.authUrl);
  await typeCode(again, await readCode(email));
  await expect(problem(again)).toContainText('No connection.');
  comeBack();
  // It is theirs, so the server sends no other code, and the app does not say that one comes.
  await waitAMinute(again);
  await again.getByRole('button', { name: 'Confirm it' }).click();
  await again.getByRole('button', { name: 'Send it again', exact: true }).click();
  await expect(again.getByRole('dialog')).toBeHidden(SEVERAL);
  await expect(again.getByText('A new code is on its way.')).toBeHidden();
  await expect(again.getByRole('button', { name: 'Confirm it' })).toBeHidden();
  expect(await isKept(again, email)).toBe(false);
  await again.getByRole('link', { name: 'My name' }).click();
  await expect(again.getByText(email)).toBeVisible();
  await expect(again.getByRole('button', { name: 'Confirm it' })).toBeHidden();
});

test('somebody who came with an email address confirms a phone number, and a second account cannot have it', async ({
  people,
  phoneNumber,
  world,
}) => {
  const typed = phoneNumber.replace('+1', '');
  const [person, second] = [
    await people.addPerson({ hasPhone: false }),
    await people.addPerson({ hasPhone: false }),
  ];
  expect(await levelOf(person)).toBe(0);
  const page = await person.open('/account');
  await page.getByRole('button', { name: 'Confirm it' }).click();
  // The server uses this name when nobody gets one any more. They have used their email already.
  await page.route(
    `${world.authUrl}/user`,
    (route) => route.fulfill(refusal(429, 'over_sms_send_rate_limit')),
    { times: 1 },
  );
  await page.getByLabel('Phone number').fill(typed);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await expect(problem(page)).toContainText(
    'We cannot send text messages right now. Try again later.',
  );
  await page.getByRole('button', { name: 'Send the code' }).click();
  await typeCode(page, '000000');
  await expect(codeField(page)).toHaveAccessibleDescription(CODE_IS_NO_GOOD);
  await expect(codeField(page)).toHaveValue('000000');
  // The code is used, and the API does not hear of it at once.
  await refuse(page, 'GET /v1/me', { status: 503, times: 1 });
  await typeCode(page, '123456');
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Confirm it' })).toBeHidden();
  expect(await levelOf(person)).toBe(1);

  const other = await second.open('/account');
  await other.getByRole('button', { name: 'Confirm it' }).click();
  await other.getByLabel('Phone number').fill(typed);
  await other.getByRole('button', { name: 'Send the code' }).click();
  await expect(other.getByLabel('Phone number')).toHaveAccessibleDescription(
    'This number belongs to another account. Sign in with it instead.',
  );
  expect(await levelOf(second)).toBe(0);
});

test('the answer to the right code gets lost, and the phone number counts all the same', async ({
  people,
  phoneNumber,
  world,
}) => {
  const person = await people.addPerson({ hasPhone: false });
  const page = await person.open('/account');
  await page.getByRole('button', { name: 'Confirm it' }).click();
  await page.getByLabel('Phone number').fill(phoneNumber);
  await page.getByRole('button', { name: 'Send the code' }).click();
  const { comeBack } = await loseYes(page, world.authUrl);
  await typeCode(page, '123456');
  await expect(problem(page)).toContainText('No connection.');
  expect(await levelOf(person)).toBe(0); // the API hears it with the next token
  comeBack();
  // The code is used up.
  await goOn(page).click();
  await expect(page.getByRole('dialog')).toBeHidden(SEVERAL);
  await expect(page.getByRole('button', { name: 'Confirm it' })).toBeHidden();
  await page.getByRole('link', { name: 'My name' }).click();
  await expect(page.getByText(phoneText(phoneNumber))).toBeVisible();
  expect(await isKept(page, phoneNumber)).toBe(false);
});

test('the sheet waits half an hour for a code, and keeps a number that has to be corrected', async ({
  people,
}) => {
  const person = await people.addPerson({ hasPhone: false });
  const page = await person.open('/account');
  const note = page.locator('.note.warn');
  await expect(note).toContainText(
    'Confirm your phone number too to make offers, write messages and sell.',
  );
  const askedBefore = async (minutes: number) => {
    await page.evaluate(
      ([key, ago]) => {
        const step = { to: { phone: '+12025550142' }, sentAt: Date.now() - ago * 60_000 };
        localStorage.setItem(key, JSON.stringify(step));
      },
      [`u:${person.id}:confirming`, minutes] as const,
    );
    await page.reload();
    await page.getByRole('button', { name: 'Confirm it' }).click();
  };
  await askedBefore(29);
  await expect(codeField(page)).toBeVisible();
  await page.getByRole('button', { name: 'Use another number' }).click();
  await expect(page.getByLabel('Phone number')).toHaveValue('(202) 555-0142');
  await expect(page.getByLabel('Phone number')).toBeFocused();
  await askedBefore(31);
  await expect(page.getByLabel('Phone number')).toHaveValue('');

  // The phone does not keep which of the two is there, so without an answer it does not say it.
  const { wait, letGo } = hold();
  await page.route('**/v1/me', wait);
  await page.reload();
  await expect(note).toContainText(
    'Your email or your phone number is not confirmed yet. Confirm it to make offers, write messages and sell.',
  );
  letGo();
  await expect(note).toContainText('Confirm your phone number too');
});

test('nobody learns from the sign-in whether an address has an account', async ({
  stranger: page,
  people,
}) => {
  const known = await people.addPerson();
  const said: string[] = [];
  for (const email of [known.email, newAddress()]) {
    await page.goto('/sign-in');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await askForCode(page, email);
    await typeCode(page, '00000000');
    await expect(codeField(page)).toHaveAttribute('aria-invalid', 'true');
    const text = await page.locator('main').innerText();
    said.push(text.replace(/[a-z]\*{3}/, 'x***').replace(/\d:\d\d/, '0:00')); // it begins with 1:00
  }
  expect(said[0]).toBe(said[1]);
  expect(said[0]).not.toContain(known.email);
});

test.describe('on a phone without a service worker', () => {
  // Behind one, Safari does not show a test what a page asks for.
  test.use({ serviceWorkers: 'block' });
  test('a code that is on its way is not lost with the answer @iphone', async ({
    stranger: page,
    world,
  }) => {
    const email = newAddress();
    await page.goto('/sign-in?next=/account/profile');
    await expect(page.getByLabel('Email')).not.toBeFocused(); // or a phone hides half of the page
    await check(page);
    await page.getByLabel('Email').fill('sam@example');
    await page.getByRole('button', { name: 'Send the code' }).click();
    await expect(page.getByLabel('Email')).toHaveAccessibleDescription(
      'This is not an email address.',
    );
    let isLost = true;
    await page.route(`${world.authUrl}/otp`, async (route) => {
      if (!isLost || route.request().method() !== 'POST') return route.continue();
      isLost = false;
      await route.fetch();
      return route.abort();
    });
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send the code' }).click();
    await expect(problem(page)).toContainText('No connection.');
    await page.getByRole('button', { name: 'I have a code' }).click();
    await expect(codeField(page)).toBeFocused();
    await expect(problem(page)).toBeHidden(); // that was about the step before
    await expect(page.getByRole('button', { name: /^Send it again in 0:\d\d$/ })).toBeDisabled();
    await check(page);

    // It went to the wrong address, or never came.
    await typeCode(page, '00000000');
    await expect(codeField(page)).toHaveAttribute('aria-invalid', 'true');
    await page.getByRole('button', { name: 'Use another address' }).click();
    await expect(page.getByLabel('Email')).toHaveValue(email);
    await expect(page.getByLabel('Email')).toBeFocused();
    await expect(problem(page)).toBeHidden();
    await askForCode(page, email);
    const first = await readCode(email);
    await waitAMinute(page);
    await sendAgain(page, world.authUrl);
    await expect(page.getByText('A new code is on its way.')).toBeVisible();
    let newest = first;
    await expect(async () => {
      newest = await readCode(email);
      expect(newest).not.toBe(first);
    }).toPass();
    await typeCode(page, `${newest.slice(0, 4)} ${newest.slice(4)}`); // as some mail apps copy it
    await chooseName(page);
    await expect(heading(page)).toHaveText('My name');
  });
});

test('the first code is good while the next one is asked for, and nobody forgets what they came for', async ({
  stranger: page,
  world,
}) => {
  const itemId = randomUUID();
  const wish = { what: 'offer', itemId, amountCents: 38_000 };
  await page.goto('/health');
  await page.evaluate(
    (step) => localStorage.setItem('signin', JSON.stringify({ ...step, savedAt: Date.now() })),
    { next: `/items/${itemId}`, wish },
  );
  const email = newAddress();
  await page.goto(`/sign-in?next=/items/${itemId}`);
  await askForCode(page, email);
  const code = await readCode(email);
  await waitAMinute(page);
  const { wait, letGo } = hold();
  await page.route(`${world.authUrl}/otp`, wait);
  const again = page.getByRole('button', { name: 'Send it again', exact: true });
  await again.click();
  await expect(again).toHaveAttribute('aria-busy', 'true');
  await typeCode(page, code);
  await expect(heading(page)).toHaveText('Choose your name');
  const answered = page.waitForResponse(`${world.authUrl}/otp`);
  letGo();
  await answered;
  await chooseName(page);
  await expect(page).toHaveURL(new RegExp(`/items/${itemId}$`));
  const kept = await page.evaluate(() => localStorage.getItem('signin'));
  expect(JSON.parse(kept ?? '{}')).toEqual({
    next: `/items/${itemId}`,
    wish,
    savedAt: expect.any(Number),
  });
});

test('nobody reads that the right code is wrong when the answer to it got lost', async ({
  page,
  people,
  world,
}) => {
  const person = await people.addPerson();
  await page.goto('/sign-in');
  await askForCode(page, person.email);
  const { comeBack } = await loseYes(page, world.authUrl);
  await typeCode(page, await readCode(person.email));
  await expect(problem(page)).toContainText('No connection.');
  comeBack();
  await goOn(page).click(); // the server has used it up
  await expect(codeField(page)).toHaveAccessibleDescription(CODE_IS_NO_GOOD);
});

test('says what becomes of what somebody wanted to do, until they have a name', async ({
  stranger: page,
}) => {
  const itemId = randomUUID();
  const next = `/items/${itemId}`;
  const wishes = [
    [
      { what: 'offer', itemId, amountCents: 38_000 },
      'Your offer is not sent yet. It is filled in again after this.',
    ],
    [
      { what: 'message', itemId, text: 'Hello' },
      'Your message is not sent yet. It is filled in again after this.',
    ],
    [
      { what: 'want', itemId },
      'Nothing was added to your want list yet. You go on with it after this.',
    ],
    // From a search that found nothing.
    [{ what: 'want' }, 'Nothing was added to your want list yet. You go on with it after this.'],
    [{ what: 'follow', itemId }, 'The heart is set after this.'],
  ] as const;
  const note = page.locator('main .note');
  for (const [wish, text] of wishes) {
    await page.goto('/health');
    await page.evaluate(
      (step) => localStorage.setItem('signin', JSON.stringify({ ...step, savedAt: Date.now() })),
      { next, wish },
    );
    await page.goto('/sign-in?next=/account');
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(note).toHaveCount(0); // it was about another page
    await page.goto(`/sign-in?next=${next}`);
    await expect(note).toHaveText(text);
  }
  await check(page);
  const email = newAddress();
  await askForCode(page, email);
  await expect(note).toHaveText('The heart is set after this.');
  await typeCode(page, await readCode(email));
  await expect(heading(page)).toHaveText('Choose your name');
  await expect(note).toHaveText('The heart is set after this.');
  await expect(page.getByText('You have to confirm this to go on.')).toBeVisible();
  await check(page);
});

test('the heart of a stranger is not set for whoever signs in next on this phone', async ({
  page,
  people,
}) => {
  const [seller, owner] = [await people.addSeller(), await people.addPerson()];
  const card = await people.addItem(seller);
  await page.goto(`/items/${card.id}`);
  await page.getByRole('button', { name: `Follow ${card.player}` }).click();
  await expect(heading(page)).toHaveText('Sign in or sign up');
  await page.goto('/cards');
  await page.getByRole('link', { name: 'Sign in, or your account' }).click();
  await askForCode(page, owner.email);
  expect(await isKept(page, card.id)).toBe(false);
  await typeCode(page, await readCode(owner.email));
  await expect(page.getByText(`@${owner.handle}`)).toBeVisible();
  expect((await owner.ask('GET /v1/follows/ids')).follows).toEqual([]);
});

test('nor when the stranger had asked for a code already, and the app opens where they were', async ({
  stranger: page,
  people,
}) => {
  const [seller, owner] = [await people.addSeller(), await people.addPerson()];
  const card = await people.addItem(seller);
  await page.goto(`/items/${card.id}`);
  await page.getByRole('button', { name: `Follow ${card.player}` }).click();
  await askForCode(page, newAddress());
  await expect(codeField(page)).toBeVisible();
  await page.goto('/cards');
  await expect(codeField(page)).toBeVisible();
  const note = page.getByText('The heart is set after this.');
  await expect(note).toBeVisible();
  await page.getByRole('button', { name: 'Use another address' }).click();
  await askForCode(page, owner.email);
  await expect(codeField(page)).toBeVisible();
  await expect(note).toBeHidden();
  await typeCode(page, await readCode(owner.email));
  await expect(page).toHaveURL(`/items/${card.id}`);
  const heart = page.getByRole('button', { name: `Follow ${card.player}` });
  await expect(heart).toHaveAttribute('aria-pressed', 'false');
  expect((await owner.ask('GET /v1/follows/ids')).follows).toEqual([]);
});

test('a code to the wrong address comes too late to take away what somebody types now', async ({
  page,
  world,
}) => {
  const step = { next: '/cards', to: { email: 'wrong@example.com' }, sentAt: Date.now() - 61_000 };
  await page.goto('/health');
  await page.evaluate(
    (kept) => localStorage.setItem('signin', JSON.stringify({ ...kept, savedAt: Date.now() })),
    step,
  );
  await page.goto('/sign-in');
  const { wait, letGo } = hold();
  await page.route(`${world.authUrl}/otp`, (route) =>
    route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: {} }),
  );
  await page.route(`${world.authUrl}/otp`, wait);
  await page.getByRole('button', { name: 'Send it again', exact: true }).click();
  await page.getByRole('button', { name: 'Use another address' }).click();
  await page.getByLabel('Email').fill('right@example.com');
  const send = page.getByRole('button', { name: 'Send the code' });
  await expect(send).toHaveAttribute('aria-busy', 'true');
  letGo();
  await expect(send).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByLabel('Email')).toHaveValue('right@example.com');
});

test('the texts of the sign-in server, where they can be read', async ({ page, world }) => {
  await page.goto('/sign-in');
  let code: string | undefined = 'over_email_send_rate_limit';
  await page.route(`${world.authUrl}/otp`, (route) =>
    code === undefined ? route.abort() : route.fulfill(refusal(429, code)),
  );
  const send = page.getByRole('button', { name: 'Send the code' });
  await page.getByLabel('Email').fill(newAddress());
  await send.click();
  await expect(problem(page)).toContainText(
    'We cannot send another mail right now. Try again in a minute.',
  );
  code = 'over_sms_send_rate_limit';
  await page.getByRole('button', { name: 'Use my phone number' }).click();
  await expect(page.getByLabel('Phone number')).toBeFocused();
  await expect(problem(page)).toBeHidden(); // it was about the mail
  await page.getByLabel('Phone number').fill('202 555 0100');
  await send.click();
  await expect(problem(page)).toContainText(
    'We cannot send text messages right now. Use your email.',
  );
  await check(page);
  // The answer gets lost. The server has the same name for "once a minute", and the message is on their phone by now.
  code = undefined;
  await send.click();
  await expect(problem(page)).toContainText('No connection.');
  code = 'over_sms_send_rate_limit';
  await send.click();
  await expect(problem(page)).toContainText(
    'A code may be on its way already. You can ask for another one in a minute.',
  );
  await expect(page.getByRole('button', { name: 'I have a code' })).toBeVisible();
  await page.getByRole('button', { name: 'Use my email' }).click();
  await expect(page.getByLabel('Email')).toBeFocused();
});

test('nobody makes an account before the age is known', async ({ stranger: page }) => {
  let minimumAge: number | undefined;
  await page.route('**/v1/settings', async (route) => {
    if (minimumAge === undefined) return route.abort();
    const response = await route.fetch();
    const settings = (await response.json()) as object;
    return route.fulfill({ response, json: { ...settings, minimumAge } });
  });
  const email = newAddress();
  await page.goto('/sign-in');
  await askForCode(page, email);
  await typeCode(page, await readCode(email));
  await expect(heading(page)).toHaveText('Choose your name');
  await page.getByLabel('Short name').fill('@Jordan');
  await expect(page.getByLabel('Short name')).toHaveValue('jordan');
  const create = page.getByRole('button', { name: 'Create my account' });
  await expect(create).toBeDisabled();
  const again = page.getByRole('button', { name: 'Try again' });
  await expect(again).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  minimumAge = 18;
  await again.click({ timeout: 2_000 }).catch(() => {}); // the app may have been faster
  await expect(page.getByLabel('I am 18 or older')).toBeVisible();
  await expect(create).toBeDisabled();
  await check(page);

  // The API wants another age by now. Nobody has said yet that they have it.
  await page.getByLabel('Your name or the name of your shop').fill('Jordan Lee');
  await page.getByLabel('I am 18 or older').check();
  minimumAge = 21;
  await refuse(page, 'POST /v1/me', { status: 400, code: 'invalid_request' });
  await create.click();
  await expect(page.getByLabel('I am 21 or older')).not.toBeChecked();
  await expect(create).toBeDisabled();
  minimumAge = 18;
  await page.reload();

  // The names of others are said below the field, and what was typed stays.
  const handle = await chooseName(page);
  await expect(page).toHaveURL('/home');
  await page.getByRole('link', { name: 'Your account', exact: true }).click();
  await expect(page.getByText(`@${handle}`)).toBeVisible();
});

test('a short name that somebody has already is said below the field', async ({
  stranger: page,
  people,
  world,
}) => {
  const other = await people.addPerson();
  const email = newAddress();
  await page.goto('/sign-in');
  await askForCode(page, email);
  await typeCode(page, await readCode(email));
  await chooseName(page, other.handle);
  await expect(page.getByLabel('Short name')).toHaveAccessibleDescription(
    /^Somebody has this name, or one that looks the same\. Try another one\./,
  );
  await expect(page.getByLabel('Short name')).toBeFocused();
  await expect(problem(page)).toHaveCount(0); // it is said once
  // They came with the wrong address. The Wi-Fi is full, and the app gives the server a moment.
  const { wait, letGo } = hold();
  await page.route(`${world.authUrl}/logout**`, wait);
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  const signOut = page.getByRole('button', { name: 'Sign out' });
  const asked = page.waitForRequest(`${world.authUrl}/logout**`); // the moment begins with it
  await signOut.click();
  await expect(signOut).toHaveAttribute('aria-busy', 'true');
  await asked;
  await page.clock.resume();
  await page.clock.fastForward(3_000);
  await expect(heading(page)).toHaveText('All cards');
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
  letGo();
});

// ---- The second step of an admin ----

/** What an app for codes gets when somebody holds a phone in front of it. */
async function scan(picture: Buffer): Promise<string | undefined> {
  const file = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
  const wasmBinary = new Uint8Array(await readFile(file)).buffer; // or it asks a server for it
  await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
  const [found] = await readBarcodes(new Uint8Array(picture), { formats: ['QRCode'] });
  return found?.text;
}

test('an admin sets up the second step, and is asked for it at the next sign-in', async ({
  people,
  world,
}) => {
  const admin = await people.addPerson();
  await world.query('update app.users set is_admin = true where id = $1', [admin.id]);
  const page = await admin.open('/admin/code');
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole('button', { name: 'Set it up' }).click();
  // The field for the code has the focus, and the page does not run away to it.
  await expect(
    page.getByRole('img', { name: /^A code for your authenticator app/ }),
  ).toBeInViewport({ ratio: 1 });
  await expect(codeField(page)).toBeFocused();
  await check(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const unfinished = await page.locator('.key').innerText();
  // The first try is left alone. Its key is good for nothing any more.
  await page.reload();
  const [made] = await Promise.all([
    page.waitForResponse(`${world.authUrl}/factors`),
    page.getByRole('button', { name: 'Set it up' }).click(),
  ]);
  const { totp } = (await made.json()) as { totp: { uri: string } };
  const secret = (await page.locator('.key').innerText()).replaceAll(' ', '');
  expect(secret).not.toBe(unfinished.replaceAll(' ', ''));
  expect(await scan(await page.locator('.qr').screenshot())).toBe(totp.uri);
  expect(new URL(totp.uri).searchParams.get('secret')).toBe(secret);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy the key' }).click();
  await expect(page.getByText('Copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);
  await check(page);
  await takePicture(page, 'second-step');
  await typeCode(page, '000000');
  await expect(codeField(page)).toHaveAccessibleDescription(
    'This code is not right. Type the one that your app shows now.',
  );
  await typeCode(page, codeOf(secret));
  await expect(page.getByText('Your authenticator app is set up.')).toBeVisible(SEVERAL);
  await expect(
    page.getByText('Keep it on a second phone too, in case you lose this one.'),
  ).toBeVisible();

  // Whoever has the key can make the codes.
  expect(await isKept(page, secret)).toBe(false);
  expect(await page.content()).not.toContain(secret);
  expect([...asked, page.url(), await page.title()].join(' ')).not.toContain(secret);

  // On another phone the API wants the code, and what they wanted to do goes on.
  const other = await admin.open('/account');
  await refuse(other, 'GET /v1/blocks', { status: 403, code: 'second_factor_required' });
  await other.getByRole('link', { name: 'Blocked people' }).click();
  const sheet = other.getByRole('dialog', { name: 'Type the code from your authenticator app' });
  await expect(sheet).toBeVisible();
  await check(other);
  await typeCode(other, codeOf(secret));
  await expect(sheet).toBeHidden(SEVERAL);
  await expect(other.getByText('You have not blocked anybody.')).toBeVisible();
  const hasSecondFactor = await other.evaluate(async (apiUrl) => {
    const { accessToken } = JSON.parse(localStorage.getItem('session') ?? '{}') as {
      accessToken: string;
    };
    const headers = { authorization: `Bearer ${accessToken}` };
    const me = (await (await fetch(`${apiUrl}/v1/me`, { headers })).json()) as object;
    return Reflect.get(me, 'hasSecondFactor') as unknown;
  }, world.apiUrl);
  expect(hasSecondFactor).toBe(true);

  // On a third one they begin with the page of the second step. It asks for the code once.
  const third = await admin.open('/admin/code');
  await expect(third.getByText('Type the code from your authenticator app.')).toBeVisible();
  await typeCode(third, codeOf(secret));
  await expect(third.getByText('Your authenticator app is set up.')).toBeVisible(SEVERAL);
});

test('the page of the second step goes on after an error of the server, and ends with the sign-in', async ({
  people,
  world,
}) => {
  const admin = await people.addPerson();
  await world.query('update app.users set is_admin = true where id = $1', [admin.id]);
  const page = await admin.open('/account');
  let isBroken = true;
  await page.route(`${world.authUrl}/user`, (route) =>
    isBroken ? route.fulfill(refusal(500, 'unexpected_failure')) : route.fallback(),
  );
  await page.getByRole('link', { name: 'Second step' }).click();
  await expect(problem(page)).toContainText('That did not work. Try again.');
  isBroken = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('button', { name: 'Set it up' })).toBeVisible();

  await page.getByRole('button', { name: 'Back' }).click();
  await signOutElsewhere(admin, world.authUrl);
  await page.getByRole('link', { name: 'Second step' }).click();
  await expect(heading(page)).toHaveText('All cards');
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
});

test('the time that somebody needs for the code is not called slow afterwards', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/account/profile');
  const words = page.locator('small', { hasText: 'This takes longer than usual.' });
  const save = page.getByRole('button', { name: 'Save' });
  const { wait, letGo } = hold();
  await page.context().route('**/v1/me', async (route) => {
    if (route.request().method() === 'PATCH') await wait(route);
    else await route.fallback();
  });
  await refuse(page, 'PATCH /v1/me', { status: 403, code: 'second_factor_required' });
  await page.getByLabel('Your name or the name of your shop').fill('Northside Cards');
  await page.clock.install();
  await save.click();
  await expect(codeField(page)).toBeVisible();
  // They have to look for their phone for codes. From here on only this test lets the time go on.
  await page.clock.fastForward(9_000);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  await expect(words).toHaveCount(1);
  const sent = page.waitForRequest((request) => request.method() === 'PATCH');
  await typeCode(page, admin.secondCode());
  await sent;
  await expect(codeField(page)).toBeHidden();
  await expect(save).toHaveAttribute('aria-busy', 'true');
  await expect(words).toHaveCount(0);
  await page.clock.runFor(8_000);
  await expect(words).toHaveCount(1);
  await page.clock.resume();
  letGo();
  await expect(page.getByText('Saved.')).toBeVisible();
});

test('an admin without an authenticator app is led to where they get one', async ({
  people,
  world,
}) => {
  const admin = await people.addPerson();
  await world.query('update app.users set is_admin = true where id = $1', [admin.id]);
  const page = await admin.open('/account');
  await refuse(page, 'GET /v1/blocks', { status: 403, code: 'second_factor_required', times: 3 });
  await page.getByRole('link', { name: 'Blocked people' }).click();
  // Nobody is asked for a code that they cannot have.
  const sheet = page.getByRole('dialog', { name: 'Set up your second step' });
  const setUp = sheet.getByRole('button', { name: 'Set it up' });
  await expect(setUp).toBeFocused();
  await expect(sheet.getByText(/^You decide about other people here/)).toBeVisible();
  await expect(codeField(page)).toHaveCount(0);
  await check(page);
  await takePicture(page, 'second-step-first');
  await setUp.click();
  await expect(page).toHaveURL(/\/admin\/code$/);
  await expect(page.getByRole('dialog')).toBeHidden();

  // The sign-in server does not say whether they have one. Then a code that they type helps.
  await page.goBack();
  await page.route(`${world.authUrl}/user`, (route) =>
    route.fulfill(refusal(500, 'unexpected_failure')),
  );
  await page.getByRole('button', { name: 'Go on' }).click();
  await expect(codeField(page)).toBeVisible();
  await page.unroute(`${world.authUrl}/user`);
  await typeCode(page, '123456');
  await expect(problem(page)).toHaveText('You have no authenticator app yet. Set it up first.');
  await page.getByRole('button', { name: 'Set it up' }).click();
  await expect(page).toHaveURL(/\/admin\/code$/);
});

// ---- The account ----

const ACCOUNT = ['/account', '/account/profile', '/account/blocked', '/account/notices'];

test('the account has what fits the person, and every link leads to a page', async ({
  people,
  world,
}) => {
  const seller = await people.addSeller({ table: null });
  const [buyer, staff, admin] = [
    await people.addPerson(),
    await people.addStaff(seller),
    await people.addAdmin(),
  ];
  const linksOf = async (person: Person) => {
    const page = await person.open('/account');
    await expect(page.getByText(`@${person.handle}`)).toBeVisible();
    await expect(page.getByRole('link', { name: 'help@example.com' })).toHaveAttribute(
      'href',
      'mailto:help@example.com',
    );
    const links = page.locator('main .rows a');
    return {
      page,
      links: await links.evaluateAll((all) => all.map((one) => one.getAttribute('href'))),
    };
  };
  const forAll = [
    '/account/profile',
    '/collection',
    '/watching',
    '/deals',
    '/account/blocked',
    '/account/notices',
  ];
  expect((await linksOf(buyer)).links).toEqual(forAll);
  expect((await linksOf(staff)).links).toEqual([...forAll, '/seller/tables']);
  expect((await linksOf(admin)).links).toEqual([...forAll, '/admin', '/admin/code']);
  const { page, links } = await linksOf(seller);
  const shop = ['tables', 'team', 'money', 'plan'].map((name) => `/seller/${name}`);
  expect(links).toEqual([...forAll, ...shop]);
  for (const link of links) expect(SCREENS.map(({ path }) => path)).toContain(link);
  // Nobody can pay here.
  await expect(page.locator('main')).not.toContainText(/payment|payout|address/i);
  // But whoever could before still gets to their money.
  await world.query('update app.seller_accounts set payouts_enabled = true where id = $1', [
    seller.sellerId,
  ]);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Payouts' })).toHaveAttribute(
    'href',
    '/seller/payouts',
  );
  await expect(page.getByText(/^Dealt Cards, version \d+\.\d+\.\d+ \(\w+\)/)).toBeVisible();
});

test.describe('with payments', () => {
  test.use({ payments: 'on' });
  test('the account also has the address, the payment cards and the payouts', async ({
    people,
  }) => {
    const seller = await people.addSeller({ table: null });
    const page = await seller.open('/account');
    for (const [name, address] of [
      ['Address', '/account/address'],
      ['Payment cards', '/account/cards'],
      ['Payouts', '/seller/payouts'],
    ] as const) {
      await expect(page.getByRole('link', { name })).toHaveAttribute('href', address);
    }
  });
});

test('somebody changes their name, and takes a block back', async ({ people }) => {
  const seller = await people.addSeller();
  const item = await people.addItem(seller);
  const rude = `Rude <b>Buyer</b>${'W'.repeat(33)}`;
  const buyer = await people.addPerson({ displayName: rude });
  const { thread } = await buyer.ask('POST /v1/threads', {
    body: { itemId: item.id, body: 'You are a fool' },
  });
  await seller.ask('POST /v1/blocks', { body: { threadId: thread.id } });

  const page = await seller.open('/account');
  await page.getByRole('link', { name: 'Blocked people' }).click();
  await expect(page.getByText(rude).first()).toBeVisible(); // as a text
  await check(page);
  await takePicture(page, 'blocked');
  await refuse(page, 'DELETE /v1/blocks/{blockId}', { status: 500, code: 'internal_error' });
  const unblock = page.getByRole('button', { name: /^Unblock/ });
  await unblock.click();
  await expect(problem(page)).toBeVisible();
  await unblock.click();
  await expect(page.getByText('You have not blocked anybody.')).toBeVisible();
  expect((await seller.ask('GET /v1/blocks')).blocks).toEqual([]);

  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('link', { name: 'My name' }).click();
  await expect(page.getByText(seller.email)).toBeVisible();
  const field = page.getByLabel('Your name or the name of your shop');
  const save = page.getByRole('button', { name: 'Save' });
  await expect(save).toBeDisabled();
  await field.fill('Official Card Support');
  await save.click();
  await expect(field).toHaveAccessibleDescription(/^This name looks like one of ours\./);
  await field.fill('Northside Cards');
  await save.click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByText('Northside Cards')).toBeVisible();
});

test('"Sign out on all my phones" ends it everywhere at once, or says that it did not', async ({
  people,
  world,
}) => {
  const person = await people.addSeller();
  const { player } = await people.addItem(person, { costCents: 87_654_321 });
  const [lost, mine] = [await person.open('/inventory'), await person.open('/account')];
  await expect(lost.getByText(player).first()).toBeVisible();
  const signOut = mine.getByRole('button', { name: 'Sign out on all my phones' });
  await expect(signOut).toBeVisible();
  const failure = 'That did not work, so your phones may still be signed in.';
  await cutConnection(mine);
  await signOut.click();
  await expect(problem(mine)).toHaveText(`${failure} Try again when you have a connection.`, {
    timeout: 20_000,
  });
  await restoreConnection(mine);
  // The API is there, and does not reach the sign-in server.
  await refuse(mine, 'POST /v1/me/sign-out', { status: 503, retryAfter: 61 });
  await Promise.all([mine.waitForResponse('**/v1/me/sign-out'), signOut.click()]);
  await expect(problem(mine)).toHaveText(`${failure} Try again in a minute.`);
  await expect(mine.getByText(person.handle)).toBeVisible();
  await lost.goto('/inventory');
  await expect(lost.getByText(player).first()).toBeVisible();

  const token = await lost.evaluate(
    () =>
      (JSON.parse(localStorage.getItem('session') ?? '{}') as { accessToken: string }).accessToken,
  );
  await signOut.click();
  await expect(mine.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();

  // Nothing about the lost phone has changed: its sign-in is good for an hour, as the sign-in server has given it.
  const headers = { authorization: `Bearer ${token}` };
  expect((await fetch(`${world.apiUrl}/v1/me`, { headers })).status).toBe(401);
  await lost.goto('/inventory');
  await expect(heading(lost)).toHaveText('All cards');
  await expect(lost.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
  for (const text of [person.id, person.handle, player, '87654321']) {
    expect(await isKept(lost, text)).toBe(false);
  }
  expect(await copyOn(lost)).toEqual([]);
});

test('after "Sign out on all my phones" nobody reads that it failed when only the answer got lost', async ({
  people,
}) => {
  const person = await people.addPerson();
  const page = await person.open('/account');
  const { done } = await loseAnswer(page, 'POST /v1/me/sign-out');
  await page.getByRole('button', { name: 'Sign out on all my phones' }).click();
  await done;
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible(SEVERAL);
  expect(await isKept(page, person.id)).toBe(false);
});

test('a sign-in that has ended on another phone ends here as soon as somebody does something with it', async ({
  people,
  world,
}) => {
  const person = await people.addPerson({ hasPhone: false });
  const page = await person.open('/account');
  await page.getByRole('button', { name: 'Confirm it' }).click();
  await signOutElsewhere(person, world.authUrl);
  await page.getByLabel('Phone number').fill('202 555 0142');
  await page.getByRole('button', { name: 'Send the code' }).click();
  await expect(heading(page)).toHaveText('All cards');
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
  expect(await isKept(page, person.id)).toBe(false);
});

test('without a connection somebody can still sign out on this phone', async ({ people }) => {
  const person = await people.addPerson();
  const page = await person.open('/account');
  await expect(page.getByText('Jordan Lee')).toBeVisible();
  await page.waitForFunction(
    () => navigator.serviceWorker.controller?.state === 'activated', // so that the next page opens
  );
  await cutConnection(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible({
    timeout: 20_000,
  });
  expect(await isKept(page, person.id)).toBe(false);
});

test('somebody who is locked out sees the notices and nothing else, answers once, and is let in again', async ({
  people,
}) => {
  const [admin, person] = [await people.addAdmin(), await people.addPerson()];
  await people.addPerson();
  const page = await person.open('/account');
  await expect(page.getByText('Jordan Lee')).toBeVisible();
  await admin.ask('PATCH /v1/admin/users/{handle}', {
    path: { handle: person.handle },
    body: { status: 'suspended', reason: 'scam', note: 'You took money\nand sent <b>no card</b>.' },
  });
  await page.goto('/cards');
  await expect(heading(page)).toHaveText('Messages from us');
  for (const address of ['/news', '/account', '/deals', '/account/profile']) {
    await page.goto(address);
    await expect(page).toHaveURL(/\/account\/notices$/);
  }
  const main = page.locator('main');
  await expect(main).toContainText('We have locked your account.');
  await expect(main).toContainText('Somebody was cheated, or nearly.');
  await expect(main).toContainText('and sent <b>no card</b>.');
  await expect(page.getByRole('navigation')).toBeHidden(); // no way to pages that are closed
  await expect(page.getByRole('button', { name: 'Back' })).toBeHidden();
  await check(page);
  await takePicture(page, 'locked');
  await page.setViewportSize({ width: 1_200, height: 850 });
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByRole('navigation')).toBeHidden();
  await check(page);
  await takePicture(page, 'locked');
  await page.setViewportSize({ width: 390, height: 844 });

  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') sent.push(new URL(request.url()).pathname);
  });
  await page.getByRole('button', { name: 'Answer' }).click();
  await page.getByLabel('What do you want to tell us?').fill('I sent it on Monday.\nHere is why.');
  await check(page);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Go on writing' }).click();
  expect(sent).toEqual([]);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Send it' }).click();
  await expect(main).toContainText('I sent it on Monday.');
  await expect(main).toContainText('We read your answer and decide.');
  await expect(page.getByRole('button', { name: 'Answer' })).toBeHidden();
  expect(sent).toHaveLength(1);

  const [notice] = (await admin.ask('GET /v1/admin/notices')).notices.filter(
    ({ person: whose }) => whose.handle === person.handle,
  );
  expect(notice?.answer?.text).toBe('I sent it on Monday.\nHere is why.');
  await admin.ask('POST /v1/admin/notices/{noticeId}/decision', {
    path: { noticeId: notice?.id ?? '' },
    body: { decision: 'withdraw', note: 'You are right.' },
  });
  await page.reload();
  await expect(main).toContainText('We have taken this back. Your account is open again.');
  await expect(main).toContainText('You are right.');
  await page.goto('/account');
  await expect(page.getByText('Jordan Lee')).toBeVisible();
});

test('somebody who is locked out can sign out', async ({ people, world }) => {
  const [admin, person] = [await people.addAdmin(), await people.addPerson()];
  await admin.ask('PATCH /v1/admin/users/{handle}', {
    path: { handle: person.handle },
    body: { status: 'suspended', reason: 'spam', note: 'Too many messages.' },
  });
  const page = await person.open('/cards');
  await expect(page.getByText('Too many messages.')).toBeVisible();
  const { wait, letGo } = hold();
  await page.route(`${world.authUrl}/logout**`, wait);
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await signOut.click();
  await expect(signOut).toHaveAttribute('aria-busy', 'true');
  letGo();
  await page.clock.resume();
  await expect(heading(page)).toHaveText('All cards');
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
  expect(await isKept(page, person.id)).toBe(false);
});

test('all pages about the person fit on each screen, with a long name and a long address', async ({
  people,
  page: visitor,
  openPhone,
  world,
}) => {
  test.slow();
  const seller = await people.addSeller({ table: null, displayName: 'W'.repeat(50) });
  await world.query('update app.users set is_admin = true where id = $1', [seller.id]);
  const page = await seller.open('/account');
  const email = 'northside.sportscards.dallas@outlook.com';
  await page.route('**/v1/me', async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as object;
    await route.fulfill({ response, json: { ...me, email } });
  });
  // Two people who are not done with it yet.
  const [half, newcomer] = await Promise.all(
    [await seller.signIn(), await seller.signIn()].map(async (session) =>
      (await openPhone(session)).newPage(),
    ),
  );
  if (half === undefined || newcomer === undefined) throw new Error('No phones');
  await half.route('**/v1/me', async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as object;
    await route.fulfill({ response, json: { ...me, phone: null, verificationLevel: 0 } });
  });
  await newcomer.goto('/health');
  await refuse(newcomer, 'GET /v1/me', { status: 403, code: 'account_required', times: Infinity });
  const code = { next: '/cards', to: { email }, sentAt: Date.now(), savedAt: Date.now() };

  for (const { width, height, text } of [
    { width: 390, height: 844, text: 100 },
    { width: 320, height: 640, text: 100 },
    { width: 1_200, height: 850, text: 100 },
    { width: 390, height: 844, text: 200 },
  ]) {
    const look = async (phone: Page, name: string) => {
      await phone.evaluate((size) => (document.documentElement.style.fontSize = size), `${text}%`);
      await check(phone);
      await takePicture(phone, text === 100 ? name : `${name}-large`);
    };
    const visit = async (phone: Page, address: string, name: string) => {
      await phone.setViewportSize({ width, height });
      await phone.goto(address);
      await expect(heading(phone)).toBeVisible();
      await expect(phone.locator('main').getByText('Loading')).toBeHidden();
      // The phone does not keep it, so it comes a moment later than the rest.
      if (address === '/account/profile') await expect(phone.getByText(email)).toBeVisible();
      await look(phone, name);
    };
    await visit(visitor, '/sign-in', 'sign-in');
    await visitor.evaluate((step) => localStorage.setItem('signin', JSON.stringify(step)), code);
    await visit(visitor, '/sign-in', 'sign-in-code');
    await visitor.evaluate(() => localStorage.removeItem('signin'));
    await visit(newcomer, '/welcome', 'welcome');
    await expect(newcomer.getByLabel('Short name')).toBeVisible();
    for (const address of [...ACCOUNT, '/admin/code']) {
      await visit(page, address, address.slice(1).replace('/', '-'));
    }
    await visit(page, '/news', 'no-news');
    await visit(half, '/account', 'account-half');
    await half.getByRole('button', { name: 'Confirm it' }).click();
    await expect(half.getByLabel('Phone number')).toBeVisible();
    await look(half, 'confirm');
  }
});

// ---- The check against bots ----

/** In place of Cloudflare, which nobody can reach from here. It gives a new proof each time. */
const STAND_IN = `
  let round = 0;
  globalThis.turnstile = {
    render(place, { sitekey, callback }) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'I am a person';
      button.style.minHeight = '44px';
      button.onclick = () => callback(sitekey + ' proof ' + ++round);
      place.replaceChildren(button);
      return 'one';
    },
    remove() {},
  };`;

/** The check is on at the sign-in server, which can also refuse a good proof. Gives what it was sent. */
async function checkProofs(page: Page, authUrl: string, believes = () => true) {
  const proofs: (string | undefined)[] = [];
  await page.route(`${authUrl}/otp`, async (route) => {
    const { gotrue_meta_security: security } = route.request().postDataJSON() as {
      gotrue_meta_security?: { captcha_token: string };
    };
    const proof = security?.captcha_token;
    proofs.push(proof);
    if (proof !== undefined && believes()) return route.continue();
    return route.fulfill(refusal(400, 'captcha_failed'));
  });
  return proofs;
}
const believer = (page: Page) => page.getByRole('button', { name: 'I am a person' });
/** Cloudflare is asked, and nobody else. */
const onlyCloudflare = (errors: string[]) => {
  const others = new Set(errors.splice(0).filter((one) => !one.includes('ERR_FAILED')));
  expect([...others]).toEqual(['A request to https://challenges.cloudflare.com']);
};

withHost.describe('without a service worker, so that each page comes from the server', () => {
  withHost.use({ serviceWorkers: 'block' });
  withHost(
    'the check against bots is switched on while a phone has the app',
    async ({ host, stranger: page, errors, world }) => {
      const proofs = await checkProofs(page, world.authUrl);
      let isAway = true;
      await page.route('https://challenges.cloudflare.com/**', (route) =>
        isAway ? route.abort() : route.fulfill({ contentType: 'text/javascript', body: STAND_IN }),
      );
      await host.deploy({});
      await page.goto('/sign-in?next=/shows');
      await expect(page.getByLabel('Email')).toBeVisible();
      expect(errors).toEqual([]); // without the key nobody asks Cloudflare for anything

      await host.deploy({ settings: { TURNSTILE_SITE_KEY: '0x1' } });
      const email = newAddress();
      await page.getByLabel('Email').fill(email);
      const send = page.getByRole('button', { name: 'Send the code' });
      await send.click();
      // The new version is here, and the address is still there.
      await expect(page.getByText('The check that you are a person did not load.')).toBeVisible();
      await expect(page.getByLabel('Email')).toHaveValue(email);
      await expect(send).toBeDisabled();
      isAway = false;
      await page.getByRole('button', { name: 'Try again' }).click();
      await believer(page).click();
      await send.click();
      await typeCode(page, await readCode(email));
      await expect(heading(page)).toHaveText('Choose your name');
      expect(proofs).toEqual([undefined, '0x1 proof 1']); // the first came from the old version
      onlyCloudflare(errors);
    },
  );
});

withHost(
  'the check against bots: each code needs a proof of its own, and a refusal does not take the code away',
  async ({ host, stranger: page, errors, world }) => {
    let isRefused = false;
    const proofs = await checkProofs(page, world.authUrl, () => !isRefused);
    await page.route('https://challenges.cloudflare.com/**', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: STAND_IN }),
    );
    await host.deploy({ settings: { TURNSTILE_SITE_KEY: '0x1' } });
    await page.clock.install();
    await page.goto('/sign-in?next=/shows');
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    const email = newAddress();
    await believer(page).click();
    await askForCode(page, email);
    const again = page.getByRole('button', { name: /^Send it again/ });
    await page.clock.fastForward(61_000);
    await expect(again).toHaveText('Send it again');
    await expect(again).toBeDisabled(); // the proof is used up
    await sendAgain(page, world.authUrl, () => believer(page).click());
    await expect(page.getByText('A new code is on its way.')).toBeVisible();
    expect(new Set(proofs).size).toBe(proofs.length);

    // Cloudflare does not believe it. There is no newer version, and then nobody can tell because the Wi-Fi is full.
    isRefused = true;
    for (const isStuck of [false, true]) {
      host.front.isStuck = isStuck;
      await page.clock.fastForward(61_000);
      await believer(page).click();
      await again.click();
      await expect(async () => {
        if (isStuck) await page.clock.fastForward(10_000); // the app gives up
        await expect(problem(page)).toContainText('We could not check that you are a person.', {
          timeout: 1_000,
        });
      }).toPass();
      await expect(codeField(page)).toBeVisible();
    }
    host.front.isStuck = false;
    onlyCloudflare(errors);
    await typeCode(page, await readCode(email));
    await expect(heading(page)).toHaveText('Choose your name');
  },
);

withHost('the terms are named as soon as they hold', async ({ host, page }) => {
  await host.deploy({
    legal: { 'terms/2026-02-01.md': LAWYERS_TEXT, 'privacy/2999-01-01.md': LAWYERS_TEXT },
  });
  await page.goto('/sign-in');
  const terms = page.getByRole('link', { name: 'our terms' });
  await expect(terms).toHaveAttribute('href', '/terms');
  await expect(page.locator('p', { has: terms })).toHaveText('Please read our terms.');
  await check(page);
});

withHost(
  'a test version that sends nothing asks for a test number at once, and never for an email address',
  async ({ host, stranger: page, phoneNumber, world }) => {
    await host.deploy({ settings: { MAIL_CODES: 'off', WEBSITE: 'open' } });
    // They had asked for a mail before, and it never came.
    await page.goto('/health');
    await page.evaluate(
      (step) => localStorage.setItem('signin', JSON.stringify({ ...step, savedAt: Date.now() })),
      { next: '/cards', to: { email: 'sam@example.com' }, sentAt: Date.now() - 61_000 },
    );
    await page.goto('/');
    await page.getByRole('banner').getByRole('link', { name: 'Sign in' }).click();
    const field = page.getByLabel('Phone number');
    await expect(field).toHaveValue('');
    await expect(page.locator('main')).toContainText(
      'This is a test version. Sign in with a test number and its code. No message is sent.',
    );
    await expect(page.locator('main')).not.toContainText(/email|we send/i);
    await expect(page.getByRole('button', { name: /email|send/i })).toHaveCount(0);
    await check(page);
    await takePicture(page, 'sign-in-without-mails');

    await page.route(
      `${world.authUrl}/otp`,
      (route) => route.fulfill(refusal(422, 'sms_send_failed')),
      { times: 1 },
    );
    await field.fill('202 555 0109');
    await goOn(page).click();
    await expect(problem(page)).toHaveText(
      'This is not a test number, or its time is over. Nothing was sent.',
    );
    await field.fill(phoneNumber.replace('+1', ''));
    await goOn(page).click();
    await expect(codeField(page)).toBeFocused(SEVERAL);
    await expect(page.locator('main')).toContainText(
      `Type the code of the phone number that ends in ${phoneNumber.slice(-4)}.`,
    );
    await expect(page.getByRole('button', { name: /send/i })).toHaveCount(0); // it would be the same code
    await typeCode(page, '000000');
    await expect(codeField(page)).toHaveAccessibleDescription(
      'This code does not fit the number, or you waited too long. Type it again, or tap “Use another number”.',
    );
    await check(page);
    await typeCode(page, '123456');
    await chooseName(page);
    await expect(heading(page)).toHaveText('All cards');

    // Nobody has made an account with an address for this number, and here it cannot get one.
    await page.goto('/account');
    const note = page.locator('.note.warn');
    await expect(note).toContainText(
      'This account has no confirmed email address, so it cannot make offers, write messages or sell.',
    );
    await note.getByRole('button', { name: 'What to do' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.locator('p')).toHaveText([
      /This test version sends no mails, so you cannot confirm one here\.$/,
      /^Sign out and in again, because it can have one by now\./,
    ]);
    await expect(sheet.getByRole('textbox')).toHaveCount(0);
    await expect(sheet.getByRole('link', { name: 'help@example.com' })).toBeVisible();
    await check(page);
    await takePicture(page, 'no-address-without-mails');

    // The founder clicks the button of the set-up, and from the next sign-in on nothing is missing.
    const { storage } = loadConfig({ APP_ENV: 'local', DATABASE_URL: 'postgres://nobody' }); // public
    const options = { authUrl: world.authUrl, secretKey: storage.secretKey };
    expect(await makeTestAccounts([phoneNumber.replace('+', '')], options)).toEqual({
      made: 0,
      repaired: 1,
    });
    await sheet.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('link', { name: 'Sign in, or your account' }).click(SEVERAL);
    await field.fill(phoneNumber);
    await goOn(page).click();
    await typeCode(page, '123456');
    await expect(heading(page)).toHaveText('Your account');
    await expect(page.getByRole('link', { name: 'My name' })).toBeVisible();
    await expect(note).toHaveCount(0);
  },
);
