import type { Page } from '@playwright/test';

import { test } from './front.ts';
import { expect } from './person.ts';

/**
 * Why the browser would not offer the app. The small browser of the other tests finds nothing wrong, whatever the page and
 * its manifest say, so it has to be that of a realPhone().
 */
async function expectInstallable(page: Page): Promise<void> {
  const devtools = await page.context().newCDPSession(page);
  await expect
    .poll(async () => (await devtools.send('Page.getInstallabilityErrors')).installabilityErrors)
    .toEqual([]);
}

test('the browser offers to install the app, with its name, its icons and a start at Home', async ({
  host,
  realPhone,
}) => {
  await host.deploy({ settings: { APP_NAME: 'Card Hall' } });
  await (await fetch(`${host.front.url}/cards`)).text(); // somebody was here before, see below
  const page = await (await realPhone()).switchOn('/cards');
  await expectInstallable(page);

  const address = (await page.locator('link[rel=manifest]').getAttribute('href')) ?? '';
  const manifest = (await (await page.request.get(address)).json()) as {
    start_url: string;
    icons: { src: string; sizes: string; purpose?: string }[];
  };
  expect(manifest).toMatchObject({
    id: '/',
    name: 'Card Hall',
    short_name: 'Card Hall',
    start_url: '/home',
    display: 'standalone',
  });
  // An iPhone takes the name from the page.
  await expect(page.locator('meta[name=apple-mobile-web-app-title]')).toHaveAttribute(
    'content',
    'Card Hall',
  );
  expect(manifest.icons.map(({ purpose }) => purpose)).toContain('maskable');
  const touch = (await page.locator('link[rel=apple-touch-icon]').getAttribute('href')) ?? '';
  const icons = [...manifest.icons, { src: touch, sizes: '180x180' }];
  for (const { src, sizes } of icons) {
    const size = await page.evaluate(async (from) => {
      const { width, height } = await createImageBitmap(await (await fetch(from)).blob());
      return `${width}x${height}`;
    }, src);
    expect(size).toBe(sizes);
  }
  await page.goto(manifest.start_url);
  await expect(page.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('also for the first one who opens it after a start of the web server', async ({
  host,
  realPhone,
}) => {
  await host.deploy({});
  const page = await (await realPhone()).switchOn('/cards');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  await expect(page.locator('head > link[rel=manifest]')).toHaveCount(1); // no browser looks for it in the body
  await expectInstallable(page);
});
