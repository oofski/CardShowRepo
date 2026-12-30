import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import type { Session } from '../../apps/web/src/auth/session.ts';
import {
  check,
  codeOf,
  cutConnection,
  expect as quickExpect,
  measure,
  type People,
  type Person,
  restoreConnection,
  takePicture,
  test,
  type World,
} from './person.ts';

// The door for our team. The sign-in server of this machine does not know Microsoft, so the test stands in for it: what
// it sends back is a real sign-in of somebody. The whole way with a real one was tried by hand (docs/DECISIONS.md, D72),
// and who gets the rights is in apps/api/test/team.test.ts.

const expect = quickExpect.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 120_000 });

const title = (page: Page) => page.getByRole('heading', { level: 1 });
/** Not role="alert": Next has one of its own on every page, out of sight. */
const mistake = (page: Page) => page.locator('.note.bad');
const microsoft = (page: Page) => page.getByRole('button', { name: 'Sign in with Microsoft' });

interface AtMicrosoft {
  /** What stands behind /portal when somebody comes back. */
  back?: string;
  /** Or where else they come to. */
  elsewhere?: string;
  /** So long they are there. */
  isThere?: Promise<unknown>;
  /** Who it is. Without it the code is refused with this. */
  session?: Session;
  refusal?: string;
  waitMs?: number;
}
/** Everything that was asked: the way there, and the code with its secret. */
async function standIn(page: Page, world: World, answer: AtMicrosoft) {
  const asked: { there: URLSearchParams[]; codes: unknown[] } = { there: [], codes: [] };
  const { origin } = new URL(world.authUrl);
  await page.context().route(
    (url) => url.origin === origin && url.pathname.endsWith('/authorize'),
    async (route) => {
      const { searchParams } = new URL(route.request().url());
      asked.there.push(searchParams);
      const back = `${searchParams.get('redirect_to')}${answer.back ?? '?code=a-code'}`;
      await answer.isThere;
      await route.fulfill({ status: 302, headers: { location: answer.elsewhere ?? back } });
    },
  );
  await page.context().route(
    (url) => url.origin === origin && url.searchParams.get('grant_type') === 'pkce',
    async (route) => {
      asked.codes.push(route.request().postDataJSON());
      await new Promise((resolve) => setTimeout(resolve, answer.waitMs ?? 0));
      const { session, refusal = 'flow_state_not_found' } = answer;
      const headers = { 'access-control-allow-origin': '*' };
      if (session === undefined) {
        await route.fulfill({ status: 404, headers, json: { error_code: refusal } });
        return;
      }
      const { accessToken, refreshToken, userId } = session;
      const tokens = { access_token: accessToken, refresh_token: refreshToken, expires_in: 3_600 };
      await route.fulfill({ headers, json: { ...tokens, user: { id: userId } } });
    },
  );
  return asked;
}
/** In place of the API, for somebody whom Microsoft has named: a yes comes only after the code. */
async function letIn(page: Page, world: World, { id }: { id: string }) {
  await page.context().route('**/v1/me/team', async (route) => {
    const token = route.request().headers()['authorization']?.split('.')[1] ?? '';
    const { aal } = JSON.parse(Buffer.from(token, 'base64url').toString()) as { aal: string };
    const isOnTeam = aal === 'aal2';
    if (isOnTeam) await world.query('update app.users set is_admin = true where id = $1', [id]);
    const headers = { 'access-control-allow-origin': '*' };
    await route.fulfill({ headers, json: { isOnTeam, needsCode: !isOnTeam } });
  });
}
const kept = (page: Page, key: string) =>
  page.evaluate((name) => localStorage.getItem(name) ?? sessionStorage.getItem(name), key);
/** Somebody with an account at the sign-in server and none with us. */
async function addNewcomer(world: World, people: People) {
  const maker = await people.addPerson();
  const session = await maker.signIn();
  await world.query('delete from app.audit_log where entity_id = $1', [maker.id]);
  await world.query('delete from app.users where id = $1', [maker.id]);
  return { id: maker.id, session };
}
/** Until the second step is set up. */
async function setUpSecondStep(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Set it up' }).click();
  const secret = (await page.locator('.key').innerText()).replaceAll(' ', '');
  await page.getByLabel('Code', { exact: true }).fill(codeOf(secret));
  await page.getByRole('button', { name: 'Go on' }).click();
  await expect(page.getByText('Your authenticator app is set up.')).toBeVisible();
}

test('is one calm page with one thing to do, on every screen', async ({ page }) => {
  await page.goto('/portal');
  await expect(title(page)).toHaveText('Dealt Cards team');
  await expect(microsoft(page)).toBeVisible();
  await expect(page.getByText('Use your work email.')).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [1_200, 100],
    [1_440, 100],
    [320, 200],
    [390, 200],
  ] as const) {
    await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
    await takePicture(page, `portal-${text}`);
  }
});

test('works with the keyboard alone', async ({ page, world }) => {
  const asked = await standIn(page, world, { back: '?error=access_denied' });
  await page.goto('/portal');
  await expect(microsoft(page)).toBeVisible();
  const order: string[] = [];
  for (let step = 0; step < 3; step += 1) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => document.activeElement?.textContent ?? ''));
  }
  expect(order).toEqual(['Dealt Cards', 'Sign in with Microsoft', 'Use a phone number instead']);
  await microsoft(page).focus();
  await page.keyboard.press('Enter');
  await expect(mistake(page)).toContainText('You stopped at Microsoft');
  expect(asked.there).toHaveLength(1);
});

test('no search engine shows it, and the foot of the website leads to it', async ({
  page,
  request,
}) => {
  const html = await (await request.get('/portal')).text();
  expect(html).toMatch(/<meta name="robots" content="noindex/);
  await page.goto('/');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Team sign in' }).click();
  await expect(title(page)).toHaveText('Dealt Cards team');
});

test('somebody on the team is in the dashboard after Microsoft, without a stop', async ({
  page,
  world,
  people,
}) => {
  const admin = await people.addAdmin();
  const asked = await standIn(page, world, { session: await admin.signIn(), waitMs: 1_500 });
  const addresses: string[] = [];
  page.on('framenavigated', (frame) => addresses.push(frame.url()));
  await page.goto('/portal');
  await microsoft(page).click();
  // While it waits it does not look as if nobody was signed in.
  await expect.poll(() => asked.codes.length).toBe(1);
  await expect(microsoft(page)).toHaveCount(0);
  expect(new URL(page.url()).search).toBe('');
  await expect(title(page)).toHaveText('Dashboard');
  await expect(page).toHaveURL(`${world.appUrl}/admin`);

  const [there] = asked.there;
  expect(there?.get('redirect_to')).toBe(`${world.appUrl}/portal`);
  expect(there?.get('code_challenge_method')).toBe('s256');
  const [sent] = asked.codes as { auth_code: string; code_verifier: string }[];
  expect(sent?.auth_code).toBe('a-code');
  expect(sent?.code_verifier).toMatch(/^[\w-]{43}$/);
  expect(await kept(page, 'microsoft')).toBeNull();
  // Neither is anywhere in the way back.
  await page.goBack();
  expect(page.url()).not.toContain('code');
});

test('and whoever is signed in already goes straight on, also without a connection', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/portal');
  await expect(page).toHaveURL(/\/admin$/);
  await expect(title(page)).toHaveText('Dashboard');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // so that the service worker has this page
  await expect(title(page)).toHaveText('Dashboard');
  await cutConnection(page);
  await page.goto('/portal');
  await expect(page).toHaveURL(/\/admin$/);
});

test('the way back from Microsoft goes through the page that the phone keeps', async ({
  page,
  world,
  people,
}) => {
  const admin = await people.addAdmin();
  await page.goto('/portal');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  await standIn(page, world, { session: await admin.signIn() });
  // Playwright sees no request that the service worker answers.
  const askedServer: string[] = [];
  await page.context().route(
    (url) => url.pathname === '/portal',
    async (route) => {
      askedServer.push(route.request().url());
      await route.fallback();
    },
  );
  await microsoft(page).click();
  await expect(title(page)).toHaveText('Dashboard');
  expect(askedServer).toEqual([]);
});

test('somebody without an app for codes sets it up first', async ({ page, world, people }) => {
  const pat = await people.addPerson({ displayName: 'Pat Rivera' });
  await world.query('update app.users set is_admin = true where id = $1', [pat.id]);
  await standIn(page, world, { session: await pat.signIn() });
  await page.goto('/portal');
  await microsoft(page).click();
  await expect(title(page)).toHaveText('Second step');
  await expect(page.getByText(/^You decide about other people here/)).toBeVisible();
  await expect(page).toHaveURL(`${world.appUrl}/admin/code`);
});

test('somebody new chooses a name, and then goes on to the dashboard and not to the cards', async ({
  page,
  world,
  people,
}) => {
  const newcomer = await addNewcomer(world, people);
  await standIn(page, world, newcomer);
  await letIn(page, world, newcomer);
  await page.goto('/portal');
  await microsoft(page).click();
  await expect(title(page)).toHaveText('Choose your name');
  await page.getByLabel('Short name').fill(`t_${randomUUID().slice(0, 8)}`);
  await page.getByLabel('Your name or the name of your shop').fill('Pat Rivera');
  await page.getByLabel(/^I am \d+ or older/).check();
  await page.getByRole('button', { name: 'Create my account' }).click();
  // They are on the team once it is done, and not before.
  await expect(title(page)).toHaveText('Second step');
  await expect(page.getByText(/^You decide about other people here/)).toBeVisible();
  await expect(page).toHaveURL(`${world.appUrl}/portal`);
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [1_200, 100],
    [1_440, 100],
    [320, 200],
    [390, 200],
  ] as const) {
    await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
    await takePicture(page, `portal-step-${text}`);
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Set it up' }).click();
  await expect(page.locator('.qr')).toBeVisible();
  await check(page);
  await page.screenshot({ path: 'test-results/pictures/portal-step-code-390.png', fullPage: true });
  await page.reload();
  await setUpSecondStep(page);
  await check(page);
  await takePicture(page, 'portal-step-done');
  // Whoever stops here is on the team with their next visit.
  expect(await world.query('select is_admin from app.users where id = $1', [newcomer.id])).toEqual([
    { is_admin: false },
  ]);
  await page.getByRole('button', { name: 'Open the dashboard' }).click();
  await expect(title(page)).toHaveText('Dashboard');
  await expect(page).toHaveURL(`${world.appUrl}/admin`);
});

test('whoever has set up their second step and is not on the team yet types the code at the door', async ({
  page,
  world,
  people,
}) => {
  const pat = await people.addAdmin(); // with an app for codes
  await world.query('update app.users set is_admin = false where id = $1', [pat.id]);
  await letIn(page, world, pat);
  // The sign-in without the code. The password is the way that the tests have.
  const session = await pat.signIn();
  let isWeak = true;
  await page.context().route('**/v1/me/team', async (route) => {
    if (!isWeak) return route.fallback();
    isWeak = false;
    const headers = { 'access-control-allow-origin': '*' };
    await route.fulfill({ headers, json: { isOnTeam: false, needsCode: true } });
  });
  await page.context().route('**/v1/me', async (route) => {
    const answer = await route.fetch();
    const me = (await answer.json()) as object;
    await route.fulfill({ response: answer, json: { ...me, hasSecondFactor: false } });
  });
  await standIn(page, world, { session });
  await page.goto('/portal');
  await microsoft(page).click();
  await expect(page.getByText('Type the code from your authenticator app.')).toBeVisible();
  await expect(page).toHaveURL(`${world.appUrl}/portal`);
  await page.getByLabel('Code', { exact: true }).fill(pat.secondCode());
  await page.getByRole('button', { name: 'Go on' }).click();
  await expect(title(page)).toHaveText('Dashboard');
});

test('two tabs that are at Microsoft at the same moment both end in the dashboard', async ({
  page,
  world,
  people,
}) => {
  const admin = await people.addAdmin();
  let comeBack = () => {};
  const isThere = new Promise<void>((resolve) => (comeBack = resolve));
  const asked = await standIn(page, world, { session: await admin.signIn(), isThere });
  const tabs = [page, await page.context().newPage()];
  for (const tab of tabs) {
    await tab.goto('/portal');
    await microsoft(tab).click({ noWaitAfter: true });
  }
  await quickExpect.poll(() => asked.there.length).toBe(2);
  comeBack();
  for (const tab of tabs) await expect(title(tab)).toHaveText('Dashboard');
  const verifiers = (asked.codes as { code_verifier: string }[]).map((one) => one.code_verifier);
  expect(new Set(verifiers).size).toBe(2);
});

test('loading the page again while it signs in does not end without a word', async ({
  page,
  world,
  people,
}) => {
  const admin = await people.addAdmin();
  const answer: AtMicrosoft = { session: await admin.signIn(), waitMs: 60_000 };
  const asked = await standIn(page, world, answer);
  await page.goto('/portal');
  await microsoft(page).click();
  await expect.poll(() => asked.codes.length).toBe(1);
  await page.reload();
  await expect(mistake(page)).toHaveText('That did not work. Try again.');
  answer.waitMs = 0;
  await microsoft(page).click();
  await expect(title(page)).toHaveText('Dashboard');
});

test('whoever took too long there comes back to the door, and not to the start of the website', async ({
  page,
  world,
}) => {
  // Supabase has forgotten where they came from, and takes the address of the site.
  const words = 'error=invalid_request&error_code=bad_oauth_state&error_description=OAuth+state';
  await standIn(page, world, { elsewhere: `${world.appUrl}?${words}` });
  await page.goto('/portal');
  for (const isKept of [false, true]) {
    if (isKept) {
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload();
    }
    await microsoft(page).click();
    await expect(mistake(page)).toHaveText('That took too long. Start again.');
    await expect(page).toHaveURL(`${world.appUrl}/portal`);
    await expect(microsoft(page)).toBeEnabled();
  }
  // Somebody who has not begun here sees the door, and nothing else.
  await page.goto(`/?${words}`);
  await expect(page).toHaveURL(`${world.appUrl}/portal`);
  await expect(microsoft(page)).toBeVisible();
  await expect(mistake(page)).toHaveCount(0);
});

test('a login that is not on the team says so and nothing else, and leads out', async ({
  world,
  people,
}) => {
  const person = await people.addPerson({ displayName: 'Jordan Lee' });
  await people.addAdmin();
  const page = await person.open('/portal');
  await expect(title(page)).toHaveText('This login is not on the team.');
  expect(await page.locator('.portal main').innerText()).toBe(
    'This login is not on the team.\nSign out and use another one\nBack to the cards',
  );
  for (const width of [320, 390, 1_200, 1_440]) {
    await page.setViewportSize({ width, height: 844 });
    await check(page);
    await takePicture(page, 'portal-stranger');
  }
  await page.getByRole('link', { name: 'Back to the cards' }).click();
  await expect(title(page)).toHaveText('All cards');
  await page.goBack();
  await page.getByRole('button', { name: 'Sign out and use another one' }).click();
  await expect(microsoft(page)).toBeVisible();
  await expect(page).toHaveURL(`${world.appUrl}/portal`);
  expect(await kept(page, 'session')).toBeNull();
});

const MISTAKES: [what: string, answer: AtMicrosoft, text: string][] = [
  [
    'somebody stops there',
    { back: '?error=access_denied&error_description=AADSTS65004%3A+User+declined' },
    'You stopped at Microsoft, so you are not signed in.',
  ],
  [
    'the account is not one of ours',
    {
      back: '?error=access_denied&error_code=provider_email_needs_verification&error_description=x#error=access_denied&error_code=provider_email_needs_verification',
    },
    'This Microsoft account is not one of ours. Use your work email.',
  ],
  ['it took too long', { refusal: 'flow_state_expired' }, 'That took too long. Start again.'],
  [
    'something else goes wrong',
    {
      back: '?error=server_error&error_code=unexpected_failure&error_description=Unable+to+exchange+external+code%3A+0.AX',
    },
    'That did not work. Try again.',
  ],
  [
    'the account has no email address there',
    {
      back: '?error=server_error&error_code=unexpected_failure&error_description=Error+getting+user+email+from+external+provider',
    },
    'Microsoft gave us no email address for this account. Ask whoever set the account up for you.',
  ],
];
for (const [what, answer, text] of MISTAKES) {
  test(`says it in plain words when ${what}`, async ({ page, world }) => {
    await standIn(page, world, answer);
    await page.goto('/portal');
    await microsoft(page).click();
    await expect(mistake(page)).toHaveText(text);
    await expect(page).toHaveURL(`${world.appUrl}/portal`);
    await expect(microsoft(page)).toBeEnabled();
    expect(await page.locator('body').innerText()).not.toMatch(/error|AADSTS|denied|verification/i);
    expect(await kept(page, 'session')).toBeNull();
    await check(page);
    await takePicture(page, `portal-${text.split(' ', 3).join('-').toLowerCase()}`);
  });
}

test('a link with a code from somebody else signs nobody in', async ({ page, world, people }) => {
  const thief = await people.addPerson();
  const asked = await standIn(page, world, { session: await thief.signIn() });
  for (const query of [
    '?code=of-the-thief',
    '?error=access_denied&error_description=Call+me',
    // To a link without a challenge Supabase sends back the tokens of whoever has followed it.
    '#access_token=a-token&expires_in=3600&provider_token=a-token&refresh_token=a-token',
  ]) {
    await page.goto('about:blank'); // with another # alone the page would only stay
    await page.goto(`/portal${query}`);
    await expect(microsoft(page)).toBeVisible();
    await expect(page).toHaveURL(`${world.appUrl}/portal`);
    await expect(mistake(page)).toHaveCount(0);
  }
  expect(asked.codes).toEqual([]);
  expect(await kept(page, 'session')).toBeNull();
});

test('the phone number is the other way, and comes back here', async ({
  page,
  people,
  phoneNumber,
}) => {
  await page.goto('/portal');
  await page.getByRole('link', { name: 'Use a phone number instead' }).click();
  await expect(title(page)).toHaveText('Sign in or sign up');
  await page.getByLabel('Phone number').fill(phoneNumber);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await page.getByLabel('Code', { exact: true }).fill('123456');
  await page.getByRole('button', { name: 'Go on' }).click();
  await expect(title(page)).toHaveText('Choose your name');
  await people.adopt(page);
  expect(new URL(page.url()).searchParams.get('next')).toBe('/portal');
});

test('without a connection it says so, and on a slow one it waits', async ({ page, world }) => {
  await page.goto('/portal');
  await expect(microsoft(page)).toBeVisible();
  await cutConnection(page);
  await expect(page.getByRole('button', { name: /^Sign in with Microsoft/ })).toBeDisabled();
  await expect(page.getByText('Needs a connection')).toBeVisible();
  await restoreConnection(page);
  let answer = () => {};
  const isLate = new Promise<void>((resolve) => (answer = resolve));
  await page.context().route(
    (url) => url.href.startsWith(world.authUrl) && url.pathname.endsWith('/authorize'),
    async (route) => {
      await isLate;
      await route.fulfill({
        status: 302,
        headers: { location: `${world.appUrl}/portal?error=access_denied` },
      });
    },
  );
  // Playwright answers nothing itself while a page is on its way, so the page looks at itself.
  const isBusy = await page.evaluate(async () => {
    const button = document.querySelector<HTMLButtonElement>('.portal .button.main');
    button?.click();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    return button?.getAttribute('aria-busy');
  });
  expect(isBusy).toBe('true');
  answer();
  await expect(mistake(page)).toContainText('You stopped at Microsoft');
});

test.describe('where Microsoft is not switched on', () => {
  test.use({ payments: 'on' }); // the other one of the two servers, see host.ts

  test('there is only the way with a phone number', async ({ page }) => {
    await page.goto('/portal');
    const way = page.getByRole('link', { name: 'Sign in with a phone number' });
    await expect(way).toBeVisible();
    await expect(page.getByText(/Microsoft|work email/)).toHaveCount(0);
    await check(page);
    await takePicture(page, 'portal-phone');
    await way.click();
    await expect(page.getByLabel('Phone number')).toBeVisible();
  });
});

/** The list as the API gives it, for the pictures. All tests share one database, and it has admins of every test. */
const member = (values: object) => ({
  status: 'active',
  since: '2026-12-29T15:00:00.000Z',
  takenOffAt: null,
  hasSecondStep: true,
  isFromMicrosoft: true,
  isYou: false,
  ...values,
});
const TEAM = [
  member({ handle: 'alex', displayName: 'Alex Kim', email: 'alex@dealt.example', isYou: true }),
  member({
    handle: 'pat_rivera',
    displayName: 'Pat Rivera',
    email: 'pat.rivera@dealt.example',
    hasSecondStep: false,
  }),
  member({
    handle: 'featherstonehaugh_20',
    displayName: 'Bartholomew Featherstonehaugh-Cholmondeley Cards X',
    email: `${'bartholomew.featherstonehaugh.'.repeat(2)}cards@dealt.example`,
    status: 'suspended',
    since: null,
  }),
  member({
    handle: 'morgan',
    displayName: 'Morgan Diaz',
    email: 'morgan@dealt.example',
    takenOffAt: '2026-12-30T15:00:00.000Z',
  }),
];

test('the dashboard shows the team, on every screen', async ({ people }) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/account');
  await page
    .context()
    .route('**/v1/admin/team', (route) =>
      route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { team: TEAM } }),
    );
  await page.goto('/admin');
  const team = page.getByRole('region', { name: 'Your team' });
  await expect(team.getByText('3 people')).toBeVisible();
  await expect(
    team.getByRole('row').filter({ hasText: 'Alex Kim' }).getByRole('button'),
  ).toHaveCount(0);
  for (const [width, text] of [
    [320, 100],
    [390, 100],
    [1_200, 100],
    [1_440, 100],
    [320, 200],
    [390, 200],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await team.scrollIntoViewIfNeeded();
    expect(await measure(page)).toEqual({ tooWide: 0, small: [], isTitleWhole: true });
    await page.evaluate(() => {
      document.querySelector('#your-team')?.scrollIntoView();
      scrollBy(0, -130);
    });
    await takePicture(page, `team-${text}`);
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await check(page);
});

test('why somebody is still on the team stands beside them, also in a long list on a phone', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/account');
  const others = ['Casey', 'Jamie', 'Lee', 'Morgan', 'Riley', 'Sam'].map((name) =>
    member({ handle: name.toLowerCase(), displayName: `${name} Park`, email: `${name}@d.example` }),
  );
  const former = member({ handle: 'eve', displayName: 'Eve', takenOffAt: TEAM[0]?.since });
  await page.context().route('**/v1/admin/team', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { team: [TEAM[0], ...others, former] },
    }),
  );
  await page.goto('/admin');
  const team = page.getByRole('region', { name: 'Your team' });
  const row = team.getByRole('row').filter({ hasText: 'Lee Park' });
  for (const width of [390, 1_200]) {
    await page.setViewportSize({ width, height: 844 });
    const bin = row.getByRole('button', { name: 'Take Lee Park off the team' });
    await bin.scrollIntoViewIfNeeded();
    await cutConnection(page);
    await bin.click();
    await page.getByRole('button', { name: 'Take them off' }).click();
    const words = row.getByText('No connection. Try again when you are back online.');
    await expect(words).toBeInViewport({ ratio: 1 });
    await expect(team.getByRole('alert')).toHaveCount(1);
    await restoreConnection(page);
    await check(page);
    await takePicture(page, 'team-refused');
  }
});

test('the question says it when somebody can join again with another account', async ({
  people,
}) => {
  const [admin, other] = [await people.addAdmin(), await people.addAdmin()];
  const page = await admin.open('/admin'); // the two have never come from Microsoft
  await rowOf(page, other).getByRole('button').click();
  const question = page.getByRole('dialog', { name: 'Take Alex Reed off the team?' });
  await expect(question).toContainText(
    'They cannot open the dashboard any more with this login. If they have a work email, they can still join again',
  );
  await check(page);
  await takePicture(page, 'team-question-other');
  await question.getByRole('button', { name: 'Keep them' }).click();
  await page
    .context()
    .route('**/v1/admin/team', (route) =>
      route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { team: TEAM } }),
    );
  await page.reload();
  await page.getByRole('button', { name: 'Take Pat Rivera off the team' }).click();
  await expect(page.getByRole('dialog')).toContainText(
    'They cannot open the dashboard any more, also when they sign in again.',
  );
});

const rowOf = (page: Page, person: Person) =>
  page
    .getByRole('region', { name: 'Your team' })
    .getByRole('row')
    .filter({ hasText: person.handle });

test('an admin takes somebody off the team after a question, and lets them in again', async ({
  world,
  people,
}) => {
  const [admin, other] = [await people.addAdmin(), await people.addAdmin()];
  const phone = await other.open('/admin');
  await expect(title(phone)).toHaveText('Dashboard');
  const page = await admin.open('/admin');
  await rowOf(page, other).getByRole('button', { name: 'Take Alex Reed off the team' }).click();
  const question = page.getByRole('dialog', { name: 'Take Alex Reed off the team?' });
  await check(page);
  await takePicture(page, 'team-question');
  await question.getByRole('button', { name: 'Keep them' }).click();
  await expect(rowOf(page, other)).toHaveCount(1);
  await rowOf(page, other).getByRole('button').click();
  await question.getByRole('button', { name: 'Take them off' }).click();
  await expect(page.getByText('Alex Reed is off the team.')).toBeVisible();
  await expect(rowOf(page, other)).toHaveCount(0);

  await phone.goto('/portal');
  await expect(title(phone)).toHaveText('This login is not on the team.');
  await phone.goto('/admin');
  await expect(title(phone)).toHaveText('This is not here.');

  const former = page.getByRole('region', { name: 'Your team' }).getByRole('listitem');
  await former
    .filter({ hasText: other.email })
    .getByRole('button', { name: /^Let them in again/ })
    .click();
  await page
    .getByRole('dialog', { name: 'Let Alex Reed in again?' })
    .getByRole('button', { name: 'Let them in' })
    .click();
  await expect(rowOf(page, other)).toHaveCount(1);
  await phone.goto('/portal');
  await expect(phone).toHaveURL(`${world.appUrl}/admin`);
});
