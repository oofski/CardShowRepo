import { randomInt, randomUUID } from 'node:crypto';

import { loadConfig } from '@app/config';
import type { Page } from '@playwright/test';

import { SCREENS } from '../../apps/web/src/screens.ts';
import { test as withHost } from './front.ts';
import {
  check,
  codeOf,
  cutConnection,
  expect,
  type Person,
  readCode,
  refuse,
  reopen,
  restoreConnection,
  takePicture,
  test as base,
} from './person.ts';

// Signing in, and everything about the person. people-news.spec.ts has the news.

/** Notes who signs up on this phone, and gives the way to take them out of the sign-in server afterwards. */
function watchSignUps(page: Page, authUrl: string): () => Promise<void> {
  const made = new Set<string>();
  page.context().on('response', async (response) => {
    if (response.url() !== `${authUrl}/verify` || !response.ok()) return;
    const { user } = (await response.json()) as { user: { id: string } };
    made.add(user.id);
  });
  return async () => {
    const { storage } = loadConfig({ APP_ENV: 'local', DATABASE_URL: 'postgres://nobody' }); // public
    const headers = { authorization: `Bearer ${storage.secretKey}` };
    for (const id of made) {
      await fetch(`${authUrl}/admin/users/${id}`, { method: 'DELETE', headers });
    }
  };
}
const test = base.extend<{ stranger: Page }>({
  /** The phone of somebody who signs up in this test. */
  stranger: async ({ page, world }, use) => {
    const forget = watchSignUps(page, world.authUrl);
    await use(page);
    await forget();
  },
});

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const newAddress = () => `m8-people-${randomUUID()}@example.com`;
const goOn = (page: Page) => page.getByRole('button', { name: 'Go on' });
const codeField = (page: Page) => page.getByLabel('Code', { exact: true });
/** What the page says is wrong. Next has one of its own, which is always empty. */
const problem = (page: Page) => page.locator('.note.bad');
/** What stands anywhere on this phone. */
const isKept = (page: Page, text: string) =>
  page.evaluate((wanted) => JSON.stringify([localStorage, sessionStorage]).includes(wanted), text);

async function askForCode(page: Page, email: string): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await expect(codeField(page)).toBeFocused();
}
async function typeCode(page: Page, code: string): Promise<void> {
  await codeField(page).fill(code);
  await goOn(page).click();
}
async function chooseName(page: Page, handle = `p_${randomInt(1e9)}`): Promise<string> {
  await expect(heading(page)).toHaveText('Choose your name');
  await page.getByLabel('Short name').fill(handle);
  await page.getByLabel('Your name or the name of your shop').fill('Jordan Lee');
  await page.getByLabel('I am 18 or older').check();
  await page.getByRole('button', { name: 'Create my account' }).click();
  return handle;
}
const levelOf = async (person: Person) => (await person.ask('GET /v1/me')).verificationLevel;

test('somebody signs up with a phone number and confirms an email address, which is nobody else’s', async ({
  stranger: page,
  people,
  phoneNumber,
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

  await expect(page).toHaveURL(/\/account$/);
  const note = page.locator('.note', { hasText: 'Confirm an email address too' });
  await note.getByRole('button', { name: 'Confirm it' }).click();
  const sheet = page.getByRole('dialog', { name: 'Confirm it is you' });
  await expect(sheet).toContainText(
    'To make offers and write messages, confirm an email address too. It keeps out fake offers. Nobody else sees it.',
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
  await typeCode(again, await readCode(email));
  await expect(again.getByRole('dialog')).toBeHidden();
  await expect(again.getByRole('button', { name: 'Confirm it' })).toBeHidden();
  expect(await isKept(again, email)).toBe(false);
  await again.getByRole('link', { name: 'My name' }).click();
  await expect(again.getByText(email)).toBeVisible();
  await expect(again.getByRole('button', { name: 'Confirm it' })).toBeHidden();
});

test('somebody who came with an email address confirms a phone number, and a second account cannot have it', async ({
  people,
  phoneNumber,
}) => {
  const typed = phoneNumber.replace('+1', '');
  const [person, second] = [
    await people.addPerson({ hasPhone: false }),
    await people.addPerson({ hasPhone: false }),
  ];
  expect(await levelOf(person)).toBe(0);
  const page = await person.open('/account');
  await page.getByRole('button', { name: 'Confirm it' }).click();
  await page.getByLabel('Phone number').fill(typed);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await typeCode(page, '000000');
  await expect(codeField(page)).toHaveAccessibleDescription(
    'This code is not right, or too old. The newest one counts.',
  );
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

test('nobody learns from the sign-in whether an address has an account', async ({
  page,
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
    said.push(text.replace(/[a-z]\*{3}/, 'x***').replace(/0:\d\d/, '0:00'));
  }
  expect(said[0]).toBe(said[1]);
  expect(said[0]).not.toContain(known.email);
});

test('a code that is on its way is not lost with the answer @iphone', async ({
  stranger: page,
  world,
}) => {
  const email = newAddress();
  await page.goto('/sign-in?next=/account/profile');
  await check(page);
  await page.getByLabel('Email').fill('sam@example');
  await page.getByRole('button', { name: 'Send the code' }).click();
  await expect(page.getByLabel('Email')).toHaveAccessibleDescription(
    'This is not an email address.',
  );
  let isLost = true;
  await page.route(`${world.authUrl}/otp`, async (route) => {
    if (!isLost) return route.continue();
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
  await expect(problem(page)).toBeHidden();
  await askForCode(page, email);
  const first = await readCode(email);
  await page.clock.install({ time: Date.now() + 61_000 });
  await page.reload();
  await expect(async () => {
    await page.getByRole('button', { name: 'Send it again', exact: true }).click();
    // The server wants a real second between two mails. The app has waited for a minute that did not pass.
    await expect(page.getByText('A new code is on its way.')).toBeVisible({ timeout: 1_000 });
  }).toPass();
  let newest = first;
  await expect(async () => {
    newest = await readCode(email);
    expect(newest).not.toBe(first);
  }).toPass();
  await typeCode(page, `${newest.slice(0, 4)} ${newest.slice(4)}`); // as some mail apps copy it
  await chooseName(page);
  await expect(heading(page)).toHaveText('My name');
});

test('the texts of the sign-in server, where they can be read', async ({ page, world }) => {
  await page.goto('/sign-in');
  let refusal = { status: 429, code: 'over_email_send_rate_limit' };
  await page.route(`${world.authUrl}/otp`, (route) =>
    route.fulfill({
      status: refusal.status,
      headers: { 'access-control-allow-origin': '*' },
      json: { error_code: refusal.code },
    }),
  );
  const send = page.getByRole('button', { name: 'Send the code' });
  await page.getByLabel('Email').fill(newAddress());
  await send.click();
  await expect(problem(page)).toContainText(
    'We cannot send another mail right now. Try again in a minute.',
  );
  refusal = { status: 429, code: 'over_sms_send_rate_limit' };
  await page.getByRole('button', { name: 'Use my phone number' }).click();
  await expect(problem(page)).toBeHidden(); // it was about the mail
  await page.getByLabel('Phone number').fill('202 555 0100');
  await send.click();
  await expect(problem(page)).toContainText(
    'We cannot send text messages right now. Use your email.',
  );
  await check(page);
  await page.getByRole('button', { name: 'Use my email' }).click();
  await expect(page.getByLabel('Email')).toBeVisible();
});

test('nobody makes an account before the age is known', async ({ stranger: page }) => {
  const isUp = { settings: false };
  await page.route('**/v1/settings', async (route) => {
    if (isUp.settings) await route.continue();
    else await route.abort();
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
  isUp.settings = true;
  await again.click();
  await expect(page.getByLabel('I am 18 or older')).toBeVisible();
  await expect(create).toBeDisabled();
  await check(page);

  // The names of others are said below the field, and what was typed stays.
  const handle = await chooseName(page);
  await expect(heading(page)).toHaveText('All cards');
  await page.getByRole('link', { name: 'Your account', exact: true }).click();
  await expect(page.getByText(`@${handle}`)).toBeVisible();
});

test('a short name that somebody has already is said below the field', async ({
  stranger: page,
  people,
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
  // They came with the wrong address.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(heading(page)).toHaveText('All cards');
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
});

// ---- The second step of an admin ----

test('an admin sets up the second step, and is asked for it at the next sign-in', async ({
  people,
  world,
}) => {
  const admin = await people.addPerson();
  await world.query('update app.users set is_admin = true where id = $1', [admin.id]);
  const page = await admin.open('/admin/code');
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  await page.getByRole('button', { name: 'Set it up' }).click();
  await expect(page.getByRole('img', { name: /^A code for your authenticator app/ })).toBeVisible();
  const unfinished = await page.locator('.key').innerText();
  // The first try is left alone. Its key is good for nothing any more.
  await page.reload();
  await page.getByRole('button', { name: 'Set it up' }).click();
  const secret = (await page.locator('.key').innerText()).replaceAll(' ', '');
  expect(secret).not.toBe(unfinished.replaceAll(' ', ''));
  await check(page);
  await takePicture(page, 'second-step');
  await typeCode(page, '000000');
  await expect(codeField(page)).toHaveAccessibleDescription(
    'This code is not right. Type the one that your app shows now.',
  );
  await typeCode(page, codeOf(secret));
  await expect(page.getByText('Your authenticator app is set up.')).toBeVisible();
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
  await expect(sheet).toBeHidden();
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
});

test('an admin without an authenticator app is led to where they get one', async ({
  people,
  world,
}) => {
  const admin = await people.addPerson();
  await world.query('update app.users set is_admin = true where id = $1', [admin.id]);
  const page = await admin.open('/account');
  await refuse(page, 'GET /v1/blocks', { status: 403, code: 'second_factor_required', times: 2 });
  await page.getByRole('link', { name: 'Blocked people' }).click();
  await typeCode(page, '123456');
  await expect(problem(page)).toHaveText('You have no authenticator app yet. Set it up first.');
  await page.getByRole('button', { name: 'Set it up' }).click();
  await expect(page).toHaveURL(/\/admin\/code$/);
  await expect(page.getByRole('dialog')).toBeHidden();
});

// ---- The account ----

const ACCOUNT = ['/account', '/account/profile', '/account/blocked', '/account/notices'];

test('the account has what fits the person, and every link leads to a page', async ({ people }) => {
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
  const forAll = ['/account/profile', '/watching', '/account/blocked', '/account/notices'];
  expect((await linksOf(buyer)).links).toEqual(forAll);
  expect((await linksOf(staff)).links).toEqual([...forAll, '/seller/tables']);
  expect((await linksOf(admin)).links).toEqual([...forAll, '/admin', '/admin/code']);
  const { page, links } = await linksOf(seller);
  const shop = ['tables', 'team', 'money', 'plan'].map((name) => `/seller/${name}`);
  expect(links).toEqual([...forAll, ...shop]);
  for (const link of links) expect(SCREENS.map(({ path }) => path)).toContain(link);
  // Nobody can pay here.
  await expect(page.locator('main')).not.toContainText(/payment|payout|address/i);
  await expect(page.getByText(/^Show Floor, version \w+$/)).toBeVisible();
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
  const buyer = await people.addPerson({ displayName: 'Rude <b>Buyer</b>' });
  const { thread } = await buyer.ask('POST /v1/threads', {
    body: { itemId: item.id, body: 'You are a fool' },
  });
  await seller.ask('POST /v1/blocks', { body: { threadId: thread.id } });

  const page = await seller.open('/account');
  await page.getByRole('link', { name: 'Blocked people' }).click();
  await expect(page.getByText('Rude <b>Buyer</b>').first()).toBeVisible(); // as a text
  await check(page);
  await page.getByRole('button', { name: /^Unblock/ }).click();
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

test('"Sign out on all my phones" ends it everywhere, or says that it did not', async ({
  people,
  world,
}) => {
  const person = await people.addPerson();
  const [lost, mine] = [await person.open('/account'), await person.open('/account')];
  await expect(lost.getByText('Jordan Lee')).toBeVisible();
  const signOut = mine.getByRole('button', { name: 'Sign out on all my phones' });
  await expect(signOut).toBeVisible();
  await cutConnection(mine);
  await signOut.click();
  await expect(problem(mine)).toHaveText(
    'That did not work, so you are still signed in on all your phones. Try again when you have a connection.',
    { timeout: 15_000 },
  );
  await expect(mine.getByText('Jordan Lee')).toBeVisible();
  await restoreConnection(mine);
  await signOut.click();
  await expect(mine.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();

  // The other phone learns it when it renews its sign-in. Whoever has it then finds nothing.
  await lost.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('session') ?? '{}') as object;
    localStorage.setItem('session', JSON.stringify({ ...session, renewAt: 0 }));
  });
  await lost.goto('/account');
  await expect(lost.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
  await expect(lost.getByText('Jordan Lee')).toBeHidden();
  expect(await isKept(lost, person.id)).toBe(false);
  expect(await isKept(lost, person.handle)).toBe(false);
  expect(world.appUrl).toBe(new URL(lost.url()).origin);
});

test('a sign-in that has ended on another phone ends here as soon as somebody does something with it', async ({
  people,
  world,
}) => {
  const person = await people.addPerson({ hasPhone: false });
  const page = await person.open('/account');
  await page.getByRole('button', { name: 'Confirm it' }).click();
  const { accessToken } = await person.signIn();
  const answer = await fetch(`${world.authUrl}/logout?scope=global`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(answer.ok).toBe(true);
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
    ({ answer }) => answer?.text.startsWith('I sent it on Monday.') === true,
  );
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

test('somebody who is locked out can sign out', async ({ people }) => {
  const [admin, person] = [await people.addAdmin(), await people.addPerson()];
  await admin.ask('PATCH /v1/admin/users/{handle}', {
    path: { handle: person.handle },
    body: { status: 'suspended', reason: 'spam', note: 'Too many messages.' },
  });
  const page = await person.open('/cards');
  await expect(page.getByText('Too many messages.')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(heading(page)).toHaveText('All cards');
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
  expect(await isKept(page, person.id)).toBe(false);
});

test('all pages about the person fit on each screen', async ({ people, page: visitor, world }) => {
  const seller = await people.addSeller({ table: null });
  await world.query('update app.users set is_admin = true where id = $1', [seller.id]);
  const page = await seller.open('/account');
  for (const { width, height, text } of [
    { width: 390, height: 844, text: 100 },
    { width: 320, height: 640, text: 100 },
    { width: 1_200, height: 850, text: 100 },
    { width: 390, height: 844, text: 200 },
  ]) {
    const visit = async (phone: Page, address: string, name: string) => {
      await phone.setViewportSize({ width, height });
      await phone.goto(address);
      await expect(heading(phone)).toBeVisible();
      await expect(phone.locator('main').getByText('Loading')).toBeHidden();
      await phone.evaluate((size) => (document.documentElement.style.fontSize = size), `${text}%`);
      await check(phone);
      if (text === 100) await takePicture(phone, name);
    };
    await visit(visitor, '/sign-in', 'sign-in');
    for (const address of [...ACCOUNT, '/admin/code']) {
      await visit(page, address, address.slice(1).replace('/', '-'));
    }
    await visit(page, '/news', 'no-news');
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

withHost(
  'the check against bots: switched on while a phone has the app, each code needs a proof of its own',
  async ({ host, page, errors, world }) => {
    const proofs: unknown[] = [];
    let isRefused = false;
    const forget = watchSignUps(page, world.authUrl);
    await page.route(`${world.authUrl}/otp`, async (route) => {
      const { gotrue_meta_security: security } = route.request().postDataJSON() as {
        gotrue_meta_security?: { captcha_token: string };
      };
      proofs.push(security?.captcha_token);
      if (security !== undefined && !isRefused) return route.continue();
      return route.fulfill({
        status: 400,
        headers: { 'access-control-allow-origin': '*' },
        json: { error_code: 'captcha_failed' },
      });
    });
    await page.clock.install();
    let isAway = true;
    await page.route('https://challenges.cloudflare.com/**', (route) =>
      isAway ? route.abort() : route.fulfill({ contentType: 'text/javascript', body: STAND_IN }),
    );
    await host.deploy({});
    await page.goto('/sign-in?next=/shows');
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    expect(errors).toEqual([]); // without the key nobody asks Cloudflare for anything

    await host.deploy({ settings: { TURNSTILE_SITE_KEY: '0x1' } });
    const email = newAddress();
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send the code' }).click();
    // The new version is here, and the address is still there.
    await expect(page.getByText('The check that you are a person did not load.')).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveValue(email);
    const send = page.getByRole('button', { name: 'Send the code' });
    await expect(send).toBeDisabled();
    isAway = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    const person = page.getByRole('button', { name: 'I am a person' });
    await person.click();
    await send.click();
    await expect(codeField(page)).toBeVisible();
    const again = page.getByRole('button', { name: /^Send it again/ });
    await page.clock.fastForward(61_000);
    await expect(again).toHaveText('Send it again');
    await expect(again).toBeDisabled(); // the proof is used up
    await expect(async () => {
      await person.click();
      await again.click(); // the server wants a real second in between
      await expect(page.getByText('A new code is on its way.')).toBeVisible({ timeout: 1_000 });
    }).toPass();
    // The first came from the old version. Then a new one for each.
    expect(proofs.slice(0, 3)).toEqual([undefined, '0x1 proof 1', '0x1 proof 2']);
    expect(new Set(proofs).size).toBe(proofs.length);

    // Cloudflare does not believe it, and there is no newer version. The code in the mail is still good.
    isRefused = true;
    await page.clock.fastForward(61_000);
    await person.click();
    await again.click();
    await expect(problem(page)).toContainText('We could not check that you are a person.');
    await expect(codeField(page)).toBeVisible();
    const others = new Set(errors.splice(0).filter((one) => !one.includes('ERR_FAILED')));
    expect([...others]).toEqual(['A request to https://challenges.cloudflare.com']);

    await typeCode(page, await readCode(email));
    await expect(heading(page)).toHaveText('Choose your name');
    await forget();
  },
);

withHost('the terms are named as soon as there are some', async ({ host, page }) => {
  await host.deploy({ settings: { TERMS_URL: 'https://example.com/terms' } });
  await page.goto('/sign-in');
  const terms = page.getByRole('link', { name: 'our terms' });
  await expect(terms).toHaveAttribute('href', 'https://example.com/terms');
  await expect(page.locator('p', { has: terms })).toHaveText('Please read our terms.');
  await check(page);
});
