import { SCREENS } from '../../apps/web/src/screens.ts';
import { LAWYERS_TEXT, test as hosted } from './front.ts';
import { check, expect, takePicture, test } from './person.ts';

// The frame that all pages of the website have.

for (const WEBSITE of ['coming-soon', 'open'])
  hosted(
    `it fits on every screen, also with a long name and large text: ${WEBSITE}`,
    async ({ host, page }) => {
      const isOpen = WEBSITE === 'open';
      await host.deploy({
        settings: {
          WEBSITE,
          APP_NAME: 'Lone Star Sports Card Exchange', // the longest that there can be
          SUPPORT_EMAIL: 'help@lonestarsportscardexchange.com',
        },
        legal: { 'terms/2026-02-01.md': LAWYERS_TEXT, 'privacy/2999-01-01.md': LAWYERS_TEXT },
      });
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.getByRole('contentinfo').getByRole('link')).toHaveText([
        ...(isOpen ? ['Cards', 'Shows'] : []),
        'For sellers',
        'For buyers',
        'Pricing',
        isOpen ? 'Sign up' : 'Join the waitlist',
        'Terms',
        'Privacy',
        ...(isOpen ? [] : ['Open the app']),
        'Team sign in',
        'help@lonestarsportscardexchange.com',
      ]);
      const head = page.getByRole('banner').getByRole('link');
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
        await expect(head).toHaveText([
          'Lone Star Sports Card Exchange',
          ...(isOpen ? ['Cards'] : []),
          'For sellers',
          'For buyers',
          'Pricing',
          ...(isOpen ? ['Sign in', 'Sign up'] : ['Join the waitlist']),
        ]);
        await check(page);
        await takePicture(page, `site-frame-${WEBSITE}-${text}`);
      }
    },
  );

test('it says nothing of texts that nobody has written, and leaves nothing on the phone', async ({
  page,
}) => {
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  const pages = ['/', '/for-sellers', '/for-buyers', '/pricing'];
  for (const path of pages) {
    await page.goto(path, { waitUntil: 'networkidle' });
    await expect(page.getByRole('contentinfo')).not.toContainText(/terms|privacy/i);
  }
  const kept = await page.evaluate(async () => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
    databases: (await indexedDB.databases()).map(({ name }) => name),
    caches: await caches.keys(),
    workers: (await navigator.serviceWorker.getRegistrations()).length,
  }));
  expect(kept).toEqual({ local: [], session: [], databases: [], caches: [], workers: 0 });
  expect(await page.context().cookies()).toEqual([]);
  // Nor does it ask the API, or load a page before somebody wants it.
  expect(asked.filter((path) => !/^\/(?:_next\/static|site)\//.test(path))).toEqual(pages);
});

test('while it is coming soon, one link leads into the app, for those who test it, and one to the door of our team', async ({
  page,
}) => {
  await page.goto('/');
  const places = await page
    .getByRole('link')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
  expect(places.filter((place) => SCREENS.some(({ path }) => path === place))).toEqual([
    '/cards',
    '/portal',
  ]);
  await page.getByRole('link', { name: 'Open the app' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
});

hosted(
  'when it is open, whoever is signed in goes on into the app at once',
  async ({ host, page, people }) => {
    await host.deploy({ settings: { WEBSITE: 'open' } });
    await page.goto('/');
    await page.getByRole('link', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in or sign up');
    await page.goBack();
    await expect(page.getByRole('contentinfo')).toBeVisible();

    const phone = await (await people.addPerson()).open('/');
    await expect(phone.getByRole('contentinfo')).toBeVisible();
    await phone.getByRole('link', { name: 'Sign in', exact: true }).click();
    await expect(phone).toHaveURL('/home');
    await expect(phone.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await phone.goto('/sign-in?next=/');
    await expect(phone).toHaveURL('/home');

    await page.goto('/nothing');
    await expect(page.getByRole('link', { name: 'All cards' })).toHaveAttribute('href', '/cards');
  },
);
