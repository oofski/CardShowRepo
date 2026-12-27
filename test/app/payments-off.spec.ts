import type { Page } from '@playwright/test';

import { SCREENS } from '../../apps/web/src/screens.ts';
import { expect as quickExpect, type People, type Person, test } from './person.ts';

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

/** One of everything that has a page: a card, a box, a show, an offer, a sale, a message and a report. */
async function addWorld(people: People) {
  const seller = await people.addSeller({ displayName: 'Northside Cards' });
  const staff = await people.addStaff(seller);
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
  const admin = await people.addAdmin();
  // Cards that were sold online too, before payments were switched off.
  const [card, sold] = [
    await people.addItem(seller, { hasPhoto: true, costCents: 20_000 }),
    await people.addItem(seller, { costCents: 20_000 }),
  ];
  const { id: boxItemId } = await seller.ask('POST /v1/items', {
    body: {
      sellerId: seller.sellerId,
      sealedProduct: {
        sport: 'golf',
        brand: 'Upper Deck',
        year: '2001',
        boxType: 'hobby_box',
        name: `Golf ${crypto.randomUUID().slice(0, 8)}`,
      },
      priceCents: 12_500,
      ships: false,
    },
  });
  await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: [boxItemId], visibility: 'live' },
  });
  const offer = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: card.id },
    body: { amountCents: 38_000, channel: 'booth' },
  });
  const accepted = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: sold.id },
    body: { amountCents: 38_000, channel: 'booth' },
  });
  await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId: accepted.id } });
  const sale = await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId: sold.id },
    body: {
      clientId: crypto.randomUUID(),
      priceCents: 38_000,
      showId: seller.showId,
      offerId: accepted.id,
    },
  });
  const { thread } = await buyer.ask('POST /v1/threads', {
    body: { itemId: card.id, body: 'Is it real?', clientId: crypto.randomUUID() },
  });
  await buyer.ask('POST /v1/reports', { body: { itemId: card.id, reason: 'fake' } });
  const { cases } = await admin.ask('GET /v1/admin/reports', { query: { limit: 100 } });
  const { booths } = await seller.ask('GET /v1/seller/booths');
  const [item, box] = await Promise.all(
    [card.id, boxItemId].map((itemId) =>
      seller.ask('GET /v1/items/{itemId}', { path: { itemId } }),
    ),
  );
  /** What stands in the place of {id}, by the address in screens.ts. */
  const ids: Record<string, string | undefined> = {
    '/items/{id}': card.id,
    '/cards/{id}': item?.card?.id,
    '/boxes/{id}': box?.sealedProduct?.id,
    '/shows/{id}': seller.showId,
    '/shows/{id}/manage': seller.showId,
    '/booths/{id}': booths[0]?.id,
    '/sellers/{id}': seller.handle,
    '/inventory/{id}': card.id,
    '/deals/offers/{id}': offer.id,
    '/deals/sales/{id}': sale.id,
    '/deals/messages/{id}': thread.id,
    '/admin/reports/{id}': cases.find(({ about }) => about.handle === seller.handle)?.reportId,
    '/admin/disputes/{id}': crypto.randomUUID(), // there can be none
    '/admin/people/{id}': seller.handle,
    '/admin/items/{id}': card.id,
    '/admin/cards/{id}': item?.card?.id,
  };
  const paths = SCREENS.map(({ path }) => {
    const id = ids[path];
    if (path.includes('{id}') && id === undefined) throw new Error(`Which ${path}?`);
    return path.replace('{id}', id ?? '');
  });
  return {
    paths,
    ours: [card.id, boxItemId],
    people: { buyer, owner: seller, staff, admin } satisfies Record<string, Person>,
  };
}

for (const name of ['visitor', 'buyer', 'owner', 'staff', 'admin'] as const) {
  test(`no page says a word about paying online to: ${name}`, async ({ people, page: visitor }) => {
    test.setTimeout(300_000); // about 50 pages, and a slow machine needs some seconds for each
    const { paths, ours, people: known } = await addWorld(people);
    const page = name === 'visitor' ? visitor : await known[name].open('/cards');
    const found: string[] = [];
    for (const path of paths) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      // Some parts of a page come after the rest, and a page that has not come says nothing about anything.
      await page.waitForLoadState('networkidle');
      await expect(page.locator('.shapes')).toHaveCount(0);
      const word = WORDS.exec(await wordsOf(page, ours))?.[0];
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
