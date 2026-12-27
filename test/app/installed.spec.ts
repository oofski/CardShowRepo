import { expect, test } from './person.ts';

test('the browser offers to install the app, with its name, its icons and a start at All cards', async ({
  page,
  browserName,
}) => {
  await page.goto('/cards');
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (browserName === 'chromium') {
    const devtools = await page.context().newCDPSession(page);
    const { installabilityErrors } = await devtools.send('Page.getInstallabilityErrors');
    // A page without a window is never offered.
    const known = ['in-incognito', 'not-from-secure-origin'];
    expect(installabilityErrors.filter(({ errorId }) => !known.includes(errorId))).toEqual([]);
  }

  const address = (await page.locator('link[rel=manifest]').getAttribute('href')) ?? '';
  const manifest = (await (await page.request.get(address)).json()) as {
    icons: { src: string; sizes: string; purpose?: string }[];
  };
  expect(manifest).toMatchObject({
    id: '/',
    name: 'Show Floor',
    short_name: 'Show Floor',
    start_url: '/cards',
    display: 'standalone',
  });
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
});
