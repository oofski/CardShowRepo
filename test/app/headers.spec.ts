import { once } from 'node:events';
import { createServer, get, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { APIRequestContext, Page } from '@playwright/test';

import { test as hosted } from './front.ts';
import { check, expect, talkNonsense, test } from './person.ts';

// The policy of the page is what keeps a script of somebody else away from the sign-in in localStorage.

test('each page has a policy of its own, and nothing in it allows a script or a style by its text', async ({
  page,
  request,
}) => {
  // One of the app, one of the website, and one that is not there.
  for (const path of ['/cards', '/', '/nothing']) {
    const [one, two] = [await request.get(path), await request.get(path)];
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
    expect(one.headers()['set-cookie']).toBeUndefined();
  }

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
    '/index',
    '/index.html',
    '/CARDS',
    '/cards%2Fan-id',
    '/v1/settings',
    '/_next/static/chunks/gone.js',
    '/icons/gone.png',
  ]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
  await page.goto('/nothing');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This is not here.');
  await expect(page.getByRole('link')).toHaveText(['To the home page']);
  await expect(page.getByRole('link')).toHaveAttribute('href', '/');
  await check(page);
});

test('nobody keeps the answer of /health: it would say that a dead server is well', async ({
  request,
}) => {
  const { 'cache-control': kept } = (await request.get('/health')).headers();
  expect(kept).toBe('no-store');
});

/** What a page says about itself in its first bytes, for whoever runs no script. */
async function headOf(request: APIRequestContext, path: string) {
  const page = await (await request.get(path)).text();
  const [head = ''] = page.split('</head>');
  const find = (pattern: RegExp) => Array.from(head.matchAll(pattern), ([, value]) => value);
  return {
    titles: find(/<title>([^<]*)</g),
    robots: new Set(find(/<meta name="robots" content="([^"]*)"/g)),
    versions: find(/<meta name="version" content="([^"]*)"/g),
    canonicals: find(/<link rel="canonical" href="([^"]*)"/g),
    pictures: find(/<meta property="og:image" content="([^"]*)"/g),
  };
}
const ROBOTS_TXT = 'User-Agent: *\nDisallow: /v1/\nDisallow: /*?\n\n';

test('every page asks search engines to leave it out, and they may read that', async ({
  request,
  world,
}) => {
  expect(await (await request.get('/robots.txt')).text()).toBe(ROBOTS_TXT);
  expect((await request.get('/sitemap.xml')).status()).toBe(404);
  const { versions } = await headOf(request, '/shell');
  expect(versions).toEqual([expect.stringMatching(/^[0-9a-f]{16}$/)]);
  for (const path of ['/', '/cards', '/sign-in', '/shell', '/nothing']) {
    const head = await headOf(request, path);
    expect(head, path).toMatchObject({
      titles: [
        path === '/' ? 'Dealt Cards: The convenient marketplace for card shows' : 'Dealt Cards',
      ],
      robots: new Set(['noindex']),
      versions,
      canonicals: path === '/' ? [world.appUrl] : [], // the page of the app is for every address
      pictures: [world.appUrl + (path === '/' ? '/site/preview.jpg' : '/icons/icon-512.png')],
    });
  }
});

hosted(
  'with SEARCH_ENGINES=on only a page that says so can be found',
  async ({ host, request }) => {
    const appUrl = 'https://cards.example.com';
    await host.deploy({ settings: { SEARCH_ENGINES: 'on', APP_URL: appUrl } });
    const at = (path: string) => host.front.url + path;
    const text = await (await request.get(at('/robots.txt'))).text();
    expect(text).toBe(`${ROBOTS_TXT.trimEnd()}\n\nSitemap: ${appUrl}/sitemap.xml\n`);
    // Whatever address the request came to.
    expect(await headOf(request, at('/'))).toMatchObject({
      robots: new Set(),
      canonicals: [appUrl],
      pictures: [`${appUrl}/site/preview.jpg`],
    });
    for (const path of ['/cards', '/sign-in', '/account', '/shell', '/nothing']) {
      expect((await headOf(request, at(path))).robots, path).toEqual(new Set(['noindex']));
    }
  },
);

hosted(
  'www leads to our own address, and nothing else that a request says does',
  async ({ host }) => {
    await host.deploy({ settings: { APP_URL: 'https://cards.example.com' } });
    const { port } = new URL(host.front.app ?? '');
    /** The status, and where it leads. The address goes out as it is written here. */
    const ask = (name: string, path: string) =>
      new Promise<string>((resolve, reject) => {
        const headers = { host: name, 'x-forwarded-host': 'evil.example' };
        get({ host: '127.0.0.1', port, path, headers }, (answer) => {
          answer.resume();
          resolve([answer.statusCode, answer.headers.location ?? ''].join(' ').trim());
        }).on('error', reject);
      });
    const ours = 'https://cards.example.com';
    for (const [path, location] of [
      ['/', `${ours}/`],
      ['/cards?grade=9.5&q=vale', `${ours}/cards?grade=9.5&q=vale`],
      ['/@evil.example', `${ours}/@evil.example`],
      ['/%2F%2Fevil.example', `${ours}/%2F%2Fevil.example`],
      // Next takes the second slash away first, on the same address.
      ['//evil.example', '/evil.example'],
      ['/\\evil.example', '/evil.example'],
      ['/a/..//evil.example?b=//c', '/evil.example?b=//c'],
      ['/evil.example', `${ours}/evil.example`],
    ] as const) {
      expect(await ask('www.cards.example.com', path), path).toBe(`308 ${location}`);
    }
    expect(await ask('WWW.Cards.Example.COM', '/shows')).toBe(`308 ${ours}/shows`);
    for (const name of [
      'cards.example.com',
      'www.',
      'www.example.com',
      'www.cards.example.com:8080',
      'www.cards.example.com.evil.example',
      'www.evil.example',
      'evil.example',
    ]) {
      expect(await ask(name, '/cards'), name).toBe('200');
    }
  },
);

hosted('www also leads to an address with a port', async ({ host }) => {
  await host.deploy({ settings: { APP_URL: 'http://cards.example.com:8080' } });
  const { port } = new URL(host.front.app ?? '');
  const headers = { host: 'www.cards.example.com:8080' };
  const [answer] = (await once(
    get({ host: '127.0.0.1', port, path: '/pricing', headers }),
    'response',
  )) as [IncomingMessage];
  answer.resume();
  expect(answer.headers.location).toBe('http://cards.example.com:8080/pricing');
});

/** The one in the menu where the page is. The title of a show is its name. */
const entry = (page: Page) => page.getByRole('navigation').locator('[aria-current="page"]');

test('Back to an address that is no screen of the app any more loads what is there now', async ({
  page,
}) => {
  await page.goto('/shows');
  await expect(entry(page)).toHaveText(/^Show/);
  // The app of before began at "/", and the phone still has that step.
  await page.evaluate(() => history.replaceState(history.state, '', '/'));
  await page.getByRole('link', { name: 'Cards', exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('marketplace');
});

for (const isLoaded of [true, false])
  test(`Back leads out of a page that did not open, to one that ${isLoaded ? 'the browser' : 'the app'} has opened`, async ({
    page,
    errors,
  }) => {
    const title = page.getByRole('heading', { level: 1 });
    const open = (name: string) => page.getByRole('link', { name, exact: true }).first().click();
    await page.goto(isLoaded ? '/shows' : '/sold');
    if (!isLoaded) await open('Show');
    await expect(entry(page)).toHaveText(/^Show/);
    // An answer that no version of the API gives.
    await page.route('**/v1/listings?*', async (route) =>
      route.fulfill({ response: await route.fetch(), json: { listings: 'none' } }),
    );
    await open('Cards');
    await expect(title).toHaveText('This page did not open.');
    await page.goBack();
    await expect(entry(page)).toHaveText(/^Show/);
    await expect(title).not.toHaveText('This page did not open.');
    await page.waitForLoadState('networkidle');
    expect(errors.splice(0).length).toBeGreaterThan(0);
  });
