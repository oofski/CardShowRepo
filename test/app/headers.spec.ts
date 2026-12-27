import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { Page } from '@playwright/test';

import { test as hosted } from './front.ts';
import { check, expect, test } from './person.ts';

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
  const found = await page.evaluate(async (otherUrl) => {
    const ran: string[] = [];
    Object.assign(window, { ran });
    const div = document.createElement('div');
    div.innerHTML = `<img src="data:," onerror="ran.push('handler')"><p style="color: rgb(1, 2, 3)">x</p>`;
    document.body.append(div);
    const script = document.createElement('script');
    script.setAttribute('type', 'text/javascript');
    div.innerHTML += '<script>ran.push("text")</' + 'script>';
    const link = document.createElement('a');
    link.href = 'javascript:ran.push("link")';
    document.body.append(link);
    link.click();
    // Not eval() itself: what a test runs in a page may use it.
    // oxlint-disable-next-line typescript/no-implied-eval -- it has to fail
    setTimeout('ran.push("eval")');
    const answer = await fetch(otherUrl).then(
      () => 'answered',
      () => 'blocked',
    );
    const frame = document.createElement('iframe');
    frame.src = otherUrl;
    document.body.append(frame);
    const color = getComputedStyle(div.querySelector('p') ?? div).color;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { ran, answer, color };
  }, 'https://thief.example.com/');
  expect(found).toEqual({
    ran: [],
    answer: 'blocked',
    color: expect.not.stringContaining('1, 2, 3'),
  });
  const breaches = errors.splice(0);
  for (const part of ['script-src', 'style-src', 'connect-src', 'default-src']) {
    expect(breaches.join('\n')).toContain(part);
  }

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

/** An answer that no version of the API gives, to everything that this phone asks for. */
const talkNonsense = (page: Page) =>
  page.route('**/v1/**', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': new URL(page.url()).origin },
      json: { displayName: 'Marcus Vale $380' },
    }),
  );

test('a screen that breaks says so, in our look and with a way on', async ({ people, errors }) => {
  const page = await (await people.addPerson()).open('/cards');
  await talkNonsense(page);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page did not open.');
  await check(page);
  await page.unroute('**/v1/**');
  await page.getByRole('button', { name: 'Load again' }).click();
  await expect(page.getByText('This page did not open.')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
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
    for (const part of ['Marcus', 'Vale', '380', 'Jordan', buyer.id, buyer.email, 'q=']) {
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

test('search engines stay out until there is a website', async ({ request }) => {
  expect(await (await request.get('/robots.txt')).text()).toBe('User-agent: *\nDisallow: /\n');
});
