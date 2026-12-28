import type { Page } from '@playwright/test';

import { addEverything, expect as quickExpect, test } from './person.ts';

// While nobody can pay online, no page says a word about it. New pages are looked at by themselves, from screens.ts.
test.describe.configure({ mode: 'parallel' });
// A slow machine can need longer to open a page: the app starts, and then asks who somebody is, and then for the page.
const expect = quickExpect.configure({ timeout: 20_000 });

/** Shipping, bids, plan prices, payment cards and payouts. */
const WORDS =
  /\bship\w*|\bbids?\b|\bbidd\w+|\bpayouts?\b|\bpayment cards?\b|\b(?:a|per) month\b|\$(?:30|100)(?![\d,.])/i;

/** Everything that somebody reads, sees in the list of tabs or hears from a screen reader. `ours`: cards of this test. */
const wordsOf = (page: Page, ours: readonly string[] = []) =>
  page.evaluate((ids) => {
    // Other tests sell cards at the same time, and one of them can cost as much as a plan.
    for (const tile of document.querySelectorAll('.tile')) {
      const href = tile.querySelector('a')?.getAttribute('href') ?? '';
      if (ids.some((id) => href.endsWith(id))) continue;
      tile.querySelector<HTMLElement>('.price')?.style.setProperty('display', 'none');
    }
    const names = ['aria-label', 'alt', 'placeholder', 'title'];
    const hidden = names.flatMap((name) =>
      Array.from(document.querySelectorAll(`[${name}]`), (one) => one.getAttribute(name)),
    );
    const options = Array.from(document.querySelectorAll('option'), (one) => one.textContent);
    return [document.title, document.body.innerText, ...hidden, ...options].join('\n');
  }, ours);

for (const name of ['visitor', 'buyer', 'owner', 'staff', 'admin'] as const) {
  test(`no page says a word about paying online to: ${name}`, async ({ people, page: visitor }) => {
    test.setTimeout(300_000); // about 50 pages, and a slow machine needs some seconds for each
    const { addresses, ours, people: known } = await addEverything(people);
    const page = name === 'visitor' ? visitor : await known[name].open('/cards');
    const found: string[] = [];
    for (const { url: path } of addresses) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      // Some parts of a page come after the rest, and a page that has not come says nothing about anything.
      await page.waitForLoadState('networkidle');
      await expect(page.locator('.shapes')).toHaveCount(0);
      const words = await wordsOf(page, ours);
      // Nor is anybody asked to agree to a text that no lawyer has written yet.
      const word = (WORDS.exec(words) ?? /\bagree/i.exec(words))?.[0];
      if (word !== undefined) found.push(`${path}: ${word}`);
    }
    expect(found).toEqual([]);
  });
}

test('the same words are there as soon as people can pay online', async ({ people, page }) => {
  // Or the pattern above finds nothing at all.
  const seller = await people.addSeller();
  await page.context().route('**/v1/settings', async (route) => {
    const answer = await route.fetch();
    const settings = (await answer.json()) as object;
    await route.fulfill({ response: answer, json: { ...settings, onlinePayments: true } });
  });
  const owner = await seller.open('/account');
  await owner.context().route('**/v1/settings', async (route) => {
    const answer = await route.fetch();
    const settings = (await answer.json()) as object;
    await route.fulfill({ response: answer, json: { ...settings, onlinePayments: true } });
  });
  for (const [path, words] of [
    ['/account', 'Payouts'],
    ['/seller/plan', '$30 a month'],
    ['/seller/payouts', 'Start the check'],
  ] as const) {
    await owner.goto(path);
    await expect(owner.getByText(words).first()).toBeVisible();
    expect(await wordsOf(owner)).toMatch(WORDS);
  }
});
