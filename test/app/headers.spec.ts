import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { test as hosted } from './front.ts';
import { check, expect, talkNonsense, test } from './person.ts';

// The policy of the page is what keeps a script of somebody else away from the sign-in in localStorage.

test('each page has a policy of its own, and nothing in it allows a script or a style by its text', async ({
  page,
  request,
}) => {
  const [one, two] = [await request.get('/cards'), await request.get('/cards')];
  const policy = one.headers()['content-security-policy'] ?? '';
  expect(policy).not.toContain('unsafe-inline');
  expect(policy).not.toContain(`'unsafe-eval'`);
  expect(policy).toMatch(
    /script-src 'self' 'nonce-[\w+/=]{24}' 'strict-dynamic' 'wasm-unsafe-eval';/,
  );
  expect(policy).toContain(`frame-ancestors 'none'`);
  expect(two.headers()['content-security-policy']).not.toBe(policy);
  expect(one.headers()).toMatchObject({
    'cache-control': expect.stringContaining('no-store'),
    'permissions-policy': expect.stringContaining('camera=(self)'),
    'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'strict-transport-security': 'max-age=31536000',
  });
  expect(one.headers()['x-powered-by']).toBeUndefined();

  // A worker has the policy of its file.
  await page.goto('/cards');
  const file = await page.locator('script[src]').first().getAttribute('src');
  for (const path of [file ?? '', '/sw.js']) {
    const { 'content-security-policy': own } = (await request.get(path)).headers();
    expect(own).toBe(`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'`);
  }
});

test('a foreign script, style, address and frame are blocked', async ({ page, errors, world }) => {
  await page.goto('/cards');
  await page.evaluate((otherUrl) => {
    const ran: string[] = [];
    const blocked: string[] = [];
    Object.assign(window, { ran, blocked });
    document.addEventListener('securitypolicyviolation', ({ effectiveDirective }) =>
      blocked.push(effectiveDirective),
    );
    const div = document.createElement('div');
    div.innerHTML = `<img src="data:," onerror="ran.push('handler')"><p id="red" style="color: rgb(1, 2, 3)">x</p>`;
    const link = document.createElement('a');
    link.href = 'javascript:ran.push("link")';
    const frame = document.createElement('iframe');
    frame.src = otherUrl;
    document.body.append(div, link, frame);
    link.click();
    // Not eval() itself: what a test runs in a page may use it.
    // oxlint-disable-next-line typescript/no-implied-eval -- it has to fail
    setTimeout('ran.push("eval")');
    fetch(otherUrl).then(
      () => ran.push('request'),
      () => {},
    );
  }, 'https://thief.example.com/');
  const read = (name: string) =>
    page.evaluate((key) => (Reflect.get(window, key) as string[]).toSorted(), name);
  await expect
    .poll(() => read('blocked'))
    .toEqual([
      'connect-src',
      'frame-src',
      'script-src',
      'script-src-attr',
      'script-src-elem',
      'style-src-attr',
    ]);
  expect(await read('ran')).toEqual([]);
  await expect(page.locator('#red')).not.toHaveCSS('color', 'rgb(1, 2, 3)');
  errors.splice(0);

  // Nobody may show our page in a frame and put their own buttons on top, also when it comes from the phone.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const thief = createServer((_, answer) => {
    answer.setHeader('content-type', 'text/html');
    answer.end(`<iframe src="${world.appUrl}/cards"></iframe>`);
  }).listen(0, '127.0.0.1');
  await once(thief, 'listening');
  await page.goto(`http://127.0.0.1:${(thief.address() as AddressInfo).port}/`);
  await expect.poll(() => errors.splice(0).join()).toContain('frame-ancestors');
  await expect(page.frameLocator('iframe').locator('main')).toHaveCount(0);
  thief.closeAllConnections();
  thief.close();
});

test('a screen that breaks says so, in our look and with a way on', async ({ people, errors }) => {
  const page = await (await people.addPerson()).open('/cards');
  await talkNonsense(page);
  await page.reload();
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveText('This page did not open.');
  await check(page);
  await expect(page.getByRole('link', { name: 'All cards' })).toHaveAttribute('href', '/cards');

  // The phone has kept those answers, and shows them until there are others. So the second tap has to forget them.
  await page.unroute('**/v1/**');
  for (const _tap of [1, 2]) {
    const loaded = page.waitForEvent('load');
    await page.getByRole('button', { name: 'Load again' }).click();
    await loaded;
    await expect(title).toBeVisible();
    if ((await title.textContent()) !== 'This page did not open.') break;
  }
  await expect(title).not.toHaveText('This page did not open.');
  expect(errors.length).toBeGreaterThan(0);
  expect(errors.splice(0).join('\n')).not.toContain('Content Security Policy');
});

hosted(
  'we learn that a screen is broken, and nothing about the person',
  async ({ host, people, errors }) => {
    const address = new URL(host.front.url);
    address.username = 'key';
    await host.deploy({ settings: { SENTRY_DSN: `${address.href}42` } });
    const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
    const page = await buyer.open('/cards');
    await talkNonsense(page);
    const reports: string[] = [];
    await page.route('**/api/42/envelope/?*', (route) => {
      reports.push(route.request().postData() ?? '');
      return route.fulfill({ json: {} });
    });
    await page.goto('/cards?q=Marcus+Vale');
    await expect.poll(() => reports.length).toBeGreaterThan(0);
    expect(reports[0]).toContain('/_next/static/chunks/');
    expect(JSON.parse(reports[0]?.split('\n')[2] ?? '')).toMatchObject({
      exception: { values: [{ type: 'TypeError' }] },
      contexts: { browser: { name: 'Chrome' } },
    });
    for (const part of ['Marcus', 'Vale', '$380', 'Jordan', buyer.id, buyer.email, 'q=']) {
      expect(reports.join()).not.toContain(part);
    }
    expect(errors.splice(0).join()).not.toContain('Content Security Policy');
  },
);

test('an address that the app does not have is no page of the app', async ({ page, request }) => {
  for (const path of [
    '/nothing',
    '/v1/settings',
    '/_next/static/chunks/gone.js',
    '/icons/gone.png',
  ]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
  await page.goto('/nothing');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This is not here.');
  await check(page);
});

test('nobody keeps the answer of /health: it would say that a dead server is well', async ({
  request,
}) => {
  const { 'cache-control': kept } = (await request.get('/health')).headers();
  expect(kept).toBe('no-store');
});

test('search engines stay out until there is a website', async ({ request }) => {
  expect(await (await request.get('/robots.txt')).text()).toBe('User-agent: *\nDisallow: /\n');
});
