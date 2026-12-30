import type { Page } from '@playwright/test';

import { addEverything, expect, test } from './person.ts';

// Whoever cannot use a finger or see the page opens everything with the keys, and begins at the title of the new page.
// What the page loads after that must not take the focus away.

const title = (page: Page) => page.getByRole('heading', { level: 1 });

/** With the key Enter on its link. What the page asks for only comes when it is there with its title and nothing else. */
async function openWithKeys(page: Page, href: string, says: string): Promise<void> {
  const link = page.locator(`a[href="${href}"]`).first();
  // Two parts of a page can have the same link, as the dashboard has for the next show. So the first one is only known when
  // all of them are there.
  await expect(link).toBeVisible();
  await expect(page.locator('.shapes')).toHaveCount(0);
  await link.focus();
  await expect(link).toBeFocused();
  const { promise: isThere, resolve: letGo } = Promise.withResolvers<void>();
  await page.route('**/v1/**', async (route) => {
    await isThere;
    await route.fallback();
  });
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(href);
  await expect(title(page)).toBeFocused();
  letGo();
  await expect(page.locator('body')).toContainText(says);
  await expect(page.locator('.shapes')).toHaveCount(0);
  await expect(title(page)).toBeFocused();
  await page.unrouteAll({ behavior: 'wait' });
}

test.describe('with payments', () => {
  test.use({ payments: 'on' });
  test('each page that opens from a list begins at its title', async ({ people, world }) => {
    test.setTimeout(240_000); // about 30 pages, after two sales from the offer to their end
    const { addresses, ours, people: known } = await addEverything(people, world);
    const [cardId = '', boxId = ''] = ours;
    const urlOf = (path: string) => addresses.find((one) => one.path === path)?.url ?? '';
    const lists: Record<string, string> = {
      '/items/{id}': '/watching',
      '/cards/{id}': `/items/${cardId}`,
      '/boxes/{id}': `/items/${boxId}`,
      '/booths/{id}': urlOf('/shows/{id}'),
      '/sellers/{id}': urlOf('/booths/{id}'),
      '/account/address': '/account',
      '/account/cards': '/account',
      '/sold': '/account',
      '/deals/offers/{id}': '/deals',
      '/deals/sales/{id}': '/deals?tab=purchases',
      '/deals/messages/{id}': '/deals?tab=messages',
      '/inventory/{id}': '/inventory',
      '/inventory/bids': '/inventory',
      '/seller/payouts': '/account',
      '/seller/plan': '/account',
      '/seller/money': '/account',
      '/seller/team': '/account',
      '/seller/tables': '/account',
      '/admin/reports/{id}': '/admin/reports',
      '/admin/disputes/{id}': '/admin/disputes',
      '/admin/people/{id}': urlOf('/admin/items/{id}'),
      '/admin/items/{id}': urlOf('/admin/reports/{id}'),
      '/shows/{id}/manage': '/admin?shows=all',
    };
    const phones = new Map<string, Page>();
    for (const [path, list] of Object.entries(lists)) {
      const address = addresses.find((one) => one.path === path);
      if (address === undefined) throw new Error(`There is no address ${path}`);
      const { url, says = '' } = address;
      // Everybody may see what a visitor sees.
      const name =
        address.phone === 'visitor' || address.phone === 'newcomer' ? 'buyer' : address.phone;
      const page = phones.get(name) ?? (await known[name].open(list));
      phones.set(name, page);
      await test.step(path, async () => {
        await page.goto(list);
        await openWithKeys(page, url, says);
      });
    }

    // A card that is sold is not in the copy of the inventory, so its page has to wait for it.
    const { sales } = await known.owner.ask('GET /v1/sales', { query: { as: 'seller' } });
    const [sale] = sales;
    const page = phones.get('owner') ?? (await known.owner.open('/deals'));
    await page.goto(`/deals/sales/${sale?.id}`);
    await openWithKeys(page, `/inventory/${sale?.item.id}`, 'Your price');
  });
});

test('the focus goes to the title when its button or its page is gone', async ({ people }) => {
  const seller = await people.addSeller();
  const card = await people.addItem(seller);
  const buyer = await people.addPerson();
  const { id } = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: card.id },
    body: { channel: 'booth', amountCents: 38_000 },
  });
  const shop = await seller.open(`/deals/offers/${id}`);
  await shop.getByRole('button', { name: 'Accept $380' }).focus();
  await shop.keyboard.press('Enter');
  await expect(shop.getByText(/^On hold for Jordan Lee until /)).toBeVisible();
  await expect(title(shop)).toBeFocused();

  const phone = await buyer.open('/sell');
  await phone.getByRole('button', { name: 'Open my shop' }).focus();
  await phone.keyboard.press('Enter');
  await expect(phone.getByRole('link', { name: 'Type it in' })).toBeVisible();
  await expect(title(phone)).toBeFocused();

  // It was sold after the list had loaded.
  await phone.goto(`/cards?q=${card.player}`);
  const link = phone.getByRole('link', { name: card.player });
  await expect(link).toBeVisible();
  await seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId: card.id },
    body: { clientId: crypto.randomUUID(), priceCents: 38_000, showId: null },
  });
  await link.focus();
  await phone.keyboard.press('Enter');
  await expect(phone.getByText('This card is not for sale any more.')).toBeVisible();
  await expect(title(phone)).toBeFocused();
});

test('at the end of a long list the focus stays there when the next cards arrive', async ({
  people,
}) => {
  const seller = await people.addSeller();
  await Promise.all(Array.from({ length: 30 }, () => people.addItem(seller)));
  const phone = await (await people.addPerson()).open('/health');
  const { promise: mayCome, resolve: letGo } = Promise.withResolvers<void>();
  await phone.route(/\/v1\/.*[?&]after=/, async (route) => {
    await mayCome;
    await route.fallback();
  });
  await phone.goto(`/sellers/${seller.handle}`);
  const tiles = phone.locator('.tile');
  await expect(tiles.first()).toBeVisible();
  const count = await tiles.count();
  expect(count).toBeLessThan(30);
  await phone.getByRole('button', { name: 'Show more' }).focus();
  letGo();
  await expect(tiles).toHaveCount(30);
  await expect(phone.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  await expect(title(phone)).not.toBeFocused();
  // One key back is the last of the new cards, and not the top of the page.
  await phone.keyboard.press('Shift+Tab');
  expect(await tiles.last().evaluate((tile) => tile.contains(document.activeElement))).toBe(true);
});
