import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { LAWYERS_TEXT, test } from './front.ts';
import { expect, readCode } from './person.ts';

// What the milestone is for, from the first tap to what the database has in the end: somebody finds the website and wants
// to hear when it opens, the founder has their address on that day, and then people sign up. And search engines are led
// to pages that are there.

/** Many steps, one after the other. */
test.describe.configure({ timeout: 180_000 });

test('from the first look at the website to an account on the day of the opening', async ({
  host,
  page,
  people,
  world,
}) => {
  await host.deploy({});
  const main = page.getByRole('main');
  const email = `m9-${randomUUID()}@example.com`;

  // Coming soon. A seller reads, and leaves their address.
  await page.goto('/');
  await expect(main).toContainText('Coming soon.');
  await main.getByRole('link', { name: 'More for sellers' }).click();
  await expect(page).toHaveURL('/for-sellers');
  await main.getByRole('link', { name: 'Join the waitlist' }).first().click();
  await expect(page).toHaveURL('/waitlist');
  await expect(page.getByLabel('I sell at shows')).toBeChecked();
  await expect(page.getByLabel('I buy')).not.toBeChecked();
  await page.getByLabel('Your email').fill(email);
  await main.getByRole('button', { name: 'Join the waitlist' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('You are on the list.');
  expect(
    await world.query('select sells, buys from app.waitlist where email = $1', [email]),
  ).toEqual([{ sells: true, buys: false }]);

  // The founder has everybody in a file.
  const admin = await people.addAdmin();
  const desk = await admin.open('/admin/waitlist');
  await desk.getByRole('button', { name: 'Download the list' }).click();
  const [download] = await Promise.all([
    desk.waitForEvent('download'),
    desk
      .getByRole('dialog', { name: 'The whole list' })
      .getByRole('button', { name: /^Download [\d,]+ address/ })
      .click(),
  ]);
  expect(await readFile(await download.path(), 'utf8')).toContain(`"${email}","yes"`);

  // The day of the opening. The address in the mail or in a chat is still that of the waitlist.
  const terms = '2026-03-01';
  await host.deploy({
    settings: { WEBSITE: 'open' },
    legal: { [`terms/${terms}.md`]: LAWYERS_TEXT },
  });
  await page.goto('/waitlist');
  await expect(page).toHaveURL('/sign-up');
  await main.getByRole('link', { name: 'Sign up to sell' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await page.getByLabel('Code', { exact: true }).fill(await readCode(email));
  await page.getByRole('button', { name: 'Go on' }).click();
  const handle = `m_${randomUUID().slice(0, 8)}`;
  await page.getByLabel('Short name').fill(handle);
  await page.getByLabel('Your name or the name of your shop').fill('Northside Cards');
  await page.getByLabel('I am 18 or older').check();
  const create = page.getByRole('button', { name: 'Create my account' });
  await expect(create).toBeDisabled();
  await page.getByLabel('I agree to the terms').check();
  await create.click();
  await expect(page).toHaveURL('/sell');
  await people.adopt(page);
  expect(
    await world.query('select terms_agreed as terms from app.users where handle = $1', [handle]),
  ).toEqual([{ terms }]);
});

for (const website of ['coming-soon', 'open']) {
  test(`every page of the website that search engines are told of is there: ${website}`, async ({
    host,
    request,
  }) => {
    await host.deploy({
      settings: { WEBSITE: website, SEARCH_ENGINES: 'on' },
      legal: { 'terms/2026-03-01.md': LAWYERS_TEXT, 'privacy/2026-03-01.md': LAWYERS_TEXT },
    });
    let map = '';
    await expect(async () => {
      const answer = await request.get('/sitemap.xml');
      expect(answer.status()).toBe(200);
      map = await answer.text();
    }).toPass();
    const all = Array.from(map.matchAll(/<loc>([^<]+)<\/loc>/g), ([, url = '']) => new URL(url));
    expect(new Set(all.map(({ origin }) => origin))).toEqual(new Set([host.front.url]));
    // Cards, boxes, collections and shows belong to the other tests, which sell or hide them meanwhile. public.spec.ts looks at those.
    const pages = all.filter(
      ({ pathname }) => !/^\/(cards|boxes|collections|shows)\//.test(pathname),
    );
    expect(pages.map(({ pathname }) => pathname).toSorted()).toEqual(
      [
        '/',
        '/for-buyers',
        '/for-sellers',
        '/pricing',
        '/privacy',
        '/terms',
        ...(website === 'open' ? ['/shows', '/sign-up'] : ['/waitlist']),
      ].toSorted(),
    );
    for (const { href } of pages) {
      await expect(async () => {
        const answer = await request.get(href, { maxRedirects: 0 });
        const html = await answer.text();
        expect({
          status: answer.status(),
          isHidden: html.includes('noindex') || 'x-robots-tag' in answer.headers(),
          canonical: /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1],
        }).toEqual({ status: 200, isHidden: false, canonical: href.replace(/\/$/, '') });
      }).toPass();
    }
  });
}
