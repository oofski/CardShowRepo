import { randomInt } from 'node:crypto';

import type { Page } from '@playwright/test';

import { check, expect, letters, test } from './person.ts';

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });

/** What the open sheet asks for. */
async function chosen(page: Page) {
  const sheet = dialog(page, 'Tell me when one is for sale');
  await expect(sheet).toBeVisible();
  const kind = await sheet.getByRole('radio', { checked: true }).evaluate((one) => {
    return one.closest('label')?.textContent;
  });
  const lists = await sheet
    .getByRole('combobox')
    .evaluateAll((all) => all.map((one) => (one as HTMLSelectElement).value));
  await expect(sheet.getByLabel('Up to')).toHaveValue(''); // our price would look like advice
  return [kind, ...lists];
}

test('an alert begins with the grade that somebody looks at', async ({ people }) => {
  const seller = await people.addSeller();
  const card = {
    sport: 'basketball' as const,
    brand: 'Panini',
    year: '2024-25',
    setName: 'Prizm',
    cardNumber: letters(8),
    player: `Marcus ${letters()}`,
  };
  const ids: string[] = [];
  for (const slab of [
    { grader: 'PSA' as const, grade: '9', certNumber: String(randomInt(1e7, 1e8)) },
    { grader: 'BGS' as const, grade: '9.5', certNumber: `00${randomInt(1e7, 1e8)}` },
    undefined,
  ]) {
    const { id } = await seller.ask('POST /v1/items', {
      body: {
        sellerId: seller.sellerId,
        card,
        ...(slab && { slab }),
        priceCents: 42_000,
        ships: false,
      },
    });
    ids.push(id);
  }
  const { refused } = await seller.ask('POST /v1/items/bulk', {
    body: { sellerId: seller.sellerId, itemIds: ids, visibility: 'live' },
  });
  expect(refused).toEqual([]);
  const buyer = await people.addPerson();
  const page = await buyer.open('/cards');
  const [nine, other, raw] = ids;

  for (const [id, expected] of [
    [nine, ['In a slab', 'PSA', '9']],
    [other, ['In a slab', 'BGS', '9.5']],
    [raw, ['Not graded']],
  ] as const) {
    await page.goto(`/items/${id}`);
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'Tell me about others like this one' }).click();
    expect(await chosen(page)).toEqual(expected);
  }

  // All copies of the card: the grade is in the address, and another one can be chosen.
  const { card: listed } = await buyer.ask('GET /v1/listings/{itemId}', {
    path: { itemId: nine ?? '' },
  });
  const all = `/cards/${listed?.id}`;
  const tell = page.getByRole('button', { name: 'Tell me when one is for sale' });
  const close = dialog(page, 'Tell me when one is for sale').getByRole('button', { name: 'Close' });
  await page.goto(all);
  await tell.click();
  expect(await chosen(page)).toEqual(['Any copy']);
  await close.click();
  await page.getByRole('button', { name: /^PSA 9 / }).click();
  await tell.click();
  expect(await chosen(page)).toEqual(['In a slab', 'PSA', '9']);
  await check(page);
  await close.click();
  await page.getByRole('button', { name: /^Raw / }).click();
  await tell.click();
  expect(await chosen(page)).toEqual(['Not graded']);
  // It is only where the form begins.
  await dialog(page, 'Tell me when one is for sale').getByText('Any copy').click();
  expect(await chosen(page)).toEqual(['Any copy']);

  // A grade that nobody has, one that does not exist, and a grader that does not exist.
  for (const [query, expected] of [
    ['?grader=CGC&grade=8.5', ['In a slab', 'CGC', '8.5']],
    ['?grader=PSA&grade=77', ['In a slab', 'PSA', 'any']],
    ['?grader=NOBODY&grade=9', ['Any copy']],
  ] as const) {
    await page.goto(`${all}${query}`);
    await tell.click();
    expect(await chosen(page), query).toEqual(expected);
  }
});

test('the grade is still chosen after signing in', async ({ people, openPhone }) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const buyer = await people.addPerson();
  const { card } = await buyer.ask('GET /v1/listings/{itemId}', { path: { itemId: id } });
  const page = await (await openPhone()).newPage();
  await page.goto(`/cards/${card?.id}?grader=PSA&grade=10`);
  await page.getByRole('button', { name: 'Tell me when one is for sale' }).click();
  // They have typed their code. The words for that belong to another test.
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in or sign up');
  const session = JSON.stringify(await buyer.signIn());
  await page.evaluate((text) => localStorage.setItem('session', text), session);
  await page.reload();
  await expect(page).toHaveURL(`/cards/${card?.id}?grader=PSA&grade=10`);
  expect(await chosen(page)).toEqual(['In a slab', 'PSA', '10']);
});
