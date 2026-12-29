import { randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import { check, expect as hasty, type Item, type People, type Person, test } from './person.ts';

// What each row of the list of deals says at a glance: the amount, the card, and how far it is.
test.describe.configure({ mode: 'parallel', timeout: 120_000 });
const expect = hasty.configure({ timeout: 20_000 });

const rowOf = (page: Page, { player }: Item) =>
  page.getByRole('main').getByRole('link', { name: player });

async function scene(people: People) {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const card = await people.addItem(seller);
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
  return { seller, card, buyer };
}
const makeOffer = (buyer: Person, { id: itemId }: Item, dollars: number) =>
  buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId },
    body: { channel: 'booth', amountCents: dollars * 100 },
  });
const accept = (person: Person, offerId: string) =>
  person.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
const sell = (seller: Person, { id: itemId }: Item, dollars: number, offerId?: string) =>
  seller.ask('POST /v1/items/{itemId}/mark-sold', {
    path: { itemId },
    body: {
      clientId: randomUUID(),
      priceCents: dollars * 100,
      showId: null,
      ...(offerId !== undefined && { offerId }),
    },
  });

/** How far a row says that a deal is: for ears, and then the green parts and the bold names for eyes. */
async function readRow(row: Locator) {
  return row.locator('.step-bar').evaluate((bar) => {
    const textOf = (selector: string) =>
      Array.from(bar.querySelectorAll(selector), (one) => one.textContent);
    return {
      heard: textOf('.sr').join(),
      green: bar.querySelectorAll('.step-parts > .done').length,
      parts: bar.querySelectorAll('.step-parts > *').length,
      names: textOf('.step-names > *'),
      done: textOf('.step-names > .done'),
    };
  });
}
/** Opens a row, and looks whether its page has the same steps. Then goes back to the list. */
async function expectSameOnPage(page: Page, row: Locator, words: string): Promise<void> {
  const list = page.url();
  await expect(row.locator('.step-bar .sr')).toHaveText(words);
  const said = await readRow(row);
  await row.click();
  await expect(page.locator('.steps')).toBeVisible();
  const circles = page.locator('.steps li');
  const names = await circles.evaluateAll((all) =>
    all.map((one) => one.lastElementChild?.previousSibling?.textContent ?? ''),
  );
  const done = await page.locator('.steps .dot.done').count();
  expect(names).toEqual(said.names);
  expect([done, names.length]).toEqual([said.green, said.parts]);
  expect(`Step ${done} of ${names.length}: ${names[done - 1]}`).toBe(words);
  expect(said.done).toEqual(names.slice(0, done));
  await page.goto(list);
}

test('a row begins with the amount, and says the same step as the page of the deal', async ({
  people,
}) => {
  const { seller, card, buyer } = await scene(people);
  const { id } = await makeOffer(buyer, card, 380);
  const shop = await seller.open('/deals');
  const row = rowOf(shop, card);
  // One link, and one name for it, with each thing once.
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAccessibleName(
    new RegExp(
      `^(No photo yet )?Offer · \\$380 .*${card.player}.* Jordan Lee @\\S+ ` +
        'Jordan Lee offers \\$380\\. You ask \\$420\\. Step 1 of 3: Sent$',
    ),
  );
  await expect(row.getByRole('timer')).toHaveText(/^\d+ min left$/); // a browser leaves a clock out of a name
  await expect(row.locator('b').first()).toHaveText('Offer · $380');
  await expectSameOnPage(shop, row, 'Step 1 of 3: Sent');

  await accept(seller, id);
  await shop.reload();
  await expectSameOnPage(shop, row, 'Step 2 of 3: Accepted');
  const page = await buyer.open('/deals');
  await expect(rowOf(page, card).locator('b').first()).toHaveText('Offer · $380');
  await expectSameOnPage(page, rowOf(page, card), 'Step 2 of 3: Accepted');

  // At the table the two agree on less.
  await sell(seller, card, 370, id);
  await page.goto('/deals?tab=purchases');
  await expect(rowOf(page, card)).toHaveAccessibleName(
    /Purchase · \$370 .* You bought it\. \w+ \d+ Step 3 of 3: Sold at the table$/,
  );
  await expectSameOnPage(page, rowOf(page, card), 'Step 3 of 3: Sold at the table');
  await shop.goto('/deals?tab=sales');
  await expect(rowOf(shop, card)).toHaveAccessibleName(
    /Sale · \$370 .* Sold to Jordan Lee\. \w+ \d+ Step 3 of 3: Sold at the table$/,
  );
  await expectSameOnPage(shop, rowOf(shop, card), 'Step 3 of 3: Sold at the table');
});

test('a sale without a buyer has the step that there was, and what came to nothing has none', async ({
  people,
}) => {
  const { seller, card, buyer } = await scene(people);
  const declined = await people.addItem(seller);
  await sell(seller, card, 300);
  const { id } = await makeOffer(buyer, declined, 100);
  await seller.ask('POST /v1/offers/{offerId}/decline', { path: { offerId: id } });

  const shop = await seller.open('/deals?tab=sales');
  await expect(rowOf(shop, card)).toHaveAccessibleName(/Sale · \$300 .* Sold\. \w+ \d+ Step/);
  await expectSameOnPage(shop, rowOf(shop, card), 'Step 1 of 1: Sold at the table');

  await shop.goto('/deals?tab=closed');
  await expect(rowOf(shop, declined)).toHaveAccessibleName(/Offer · \$100 .* You said no\.$/);
  await expect(rowOf(shop, declined).locator('.step-bar')).toHaveCount(0);
});

/** Whether a name that somebody sees is cut off, or runs into the one next to it or out of the row. */
const findCrowded = (page: Page) =>
  page.locator('.step-names').evaluateAll((all) =>
    all.flatMap((names) => {
      const row = names.closest('.row')?.getBoundingClientRect();
      const seen = Array.from(names.children).filter((one) => one.getClientRects().length > 0);
      const boxes = seen.map((one) => {
        const text = document.createRange();
        text.selectNodeContents(one);
        return text.getBoundingClientRect();
      });
      return boxes.flatMap((box, at) => {
        const next = boxes[at + 1]?.left ?? row?.right ?? 0;
        return box.right + 2 > next ? [seen[at]?.textContent] : [];
      });
    }),
  );
for (const { width, text, seen } of [
  { width: 390, text: 100, seen: 'all' },
  { width: 1200, text: 100, seen: 'all' },
  { width: 320, text: 100, seen: 'reached' },
  { width: 320, text: 200, seen: 'reached' },
]) {
  test.describe(`on ${width} px with ${text}% text`, () => {
    test.use({ payments: 'on' });
    test('the names of the steps have room, also of five', async ({ people }) => {
      const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
      await people.allowPayouts(seller);
      const [online, booth] = [
        await people.addItem(seller, { ships: true, hasPhoto: true, priceCents: 1_250_050 }),
        await people.addItem(seller, { hasPhoto: true }),
      ];
      const buyer = await people.addBuyer();
      const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
      await buyer.ask('POST /v1/items/{itemId}/offers', {
        path: { itemId: online.id },
        body: {
          channel: 'online',
          amountCents: 1_200_050,
          shippingPaidBy: 'buyer',
          shippingCents: 500,
          paymentMethodId: paymentMethods[0]?.id ?? '',
        },
      });
      await accept(seller, (await makeOffer(buyer, booth, 380)).id);
      const page = await seller.open('/deals');
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, `${text}%`);
      const [five, three] = [rowOf(page, online), rowOf(page, booth)];
      await expect(five.locator('.step-bar .sr')).toHaveText('Step 1 of 5: Sent');
      const names = (row: Locator) => row.locator('.step-names > :visible').allTextContents();
      expect(await names(five)).toEqual(
        seen === 'all' ? ['Sent', 'Accepted', 'Paid', 'Shipped', 'Complete'] : ['Sent'],
      );
      expect(await names(three)).toEqual(
        seen === 'all' ? ['Sent', 'Accepted', 'Sold at the table'] : ['Accepted'],
      );
      expect(await findCrowded(page)).toEqual([]);
      await check(page);
    });
  });
}

test.describe('online', () => {
  test.use({ payments: 'on' });
  test('the list and the page say the same, and nothing of it once nobody can pay online', async ({
    people,
  }) => {
    const seller = await people.addSeller({ displayName: 'Northside Cards' });
    await people.allowPayouts(seller);
    const add = () => people.addItem(seller, { ships: true, hasPhoto: true });
    const [paid, open] = [await add(), await add()];
    const buyer = await people.addBuyer();
    const { paymentMethods } = await buyer.ask('GET /v1/me/payment-methods');
    const offer = async ({ id: itemId }: Item) =>
      buyer.ask('POST /v1/items/{itemId}/offers', {
        path: { itemId },
        body: {
          channel: 'online',
          amountCents: 38_000,
          shippingPaidBy: 'buyer',
          shippingCents: 500,
          paymentMethodId: paymentMethods[0]?.id ?? '',
        },
      });
    const accepted = await accept(seller, (await offer(paid)).id);
    const saleId = accepted.sale?.id ?? '';
    await offer(open);
    await expect
      .poll(async () => (await buyer.ask('GET /v1/sales/{saleId}', { path: { saleId } })).state)
      .toBe('sold');

    const page = await buyer.open('/deals');
    await expect(rowOf(page, open)).toHaveAccessibleName(
      /Offer · \$380 .* Offer sent: \$380 and \$5 for shipping\. Step 1 of 5: Sent$/,
    );
    await expectSameOnPage(page, rowOf(page, open), 'Step 1 of 5: Sent');
    const shop = await seller.open('/deals');
    await expect(rowOf(shop, paid)).toHaveAccessibleName(
      /Sale · \$380 .* Paid\. Send it by [^.]+ [AP]M\. Step 3 of 5: Paid$/,
    );
    for (const [who, tab, amount] of [
      [buyer, 'pending', 'Purchase · $385'],
      [buyer, 'purchases', 'Purchase · $385'],
      [seller, 'pending', 'Sale · $380'],
      [seller, 'sales', 'Sale · $380'],
    ] as const) {
      const phone = await who.open(`/deals?tab=${tab}`);
      await expect(rowOf(phone, paid).locator('b').first()).toHaveText(amount);
      await expectSameOnPage(phone, rowOf(phone, paid), 'Step 3 of 5: Paid');
      await phone.close();
    }

    // An offer from before can only end, so neither the list nor its page speaks of paying and sending.
    const settings = await buyer.ask('GET /v1/settings');
    await page.context().route('**/v1/settings', (route) =>
      route.fulfill({
        headers: { 'access-control-allow-origin': new URL(page.url()).origin },
        json: { ...settings, onlinePayments: false },
      }),
    );
    await page.goto('/deals');
    await expect(rowOf(page, open)).toBeVisible();
    await expect(rowOf(page, open).locator('.step-bar')).toHaveCount(0);
    await rowOf(page, open).click();
    await expect(page.getByText(/^Nobody can pay online at the moment/)).toBeVisible();
    await expect(page.locator('.steps')).toHaveCount(0);
  });
});
