import type { Page } from '@playwright/test';

import { expect, readCode, test } from './person.ts';

// Where the app begins (D77, D81): Home for whoever buys and for whoever has a shop, from its icon and after a sign-in that
// leads to nothing else.

/** From its icon, as an iPhone says it. The ones from before there was a Home lead to All cards. */
const fromIcon = (page: Page) =>
  page.addInitScript(() => Object.assign(navigator, { standalone: true }));
const tab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });

test('from its icon the app begins on Home for a buyer, and from there everything is as before', async ({
  people,
}) => {
  const buyer = await people.addPerson();
  const page = await buyer.open('/account');
  await fromIcon(page);
  for (const path of ['/cards', '/home']) {
    await page.goto(path);
    await expect(page, path).toHaveURL('/home');
  }
  await tab(page, 'Cards').click();
  await expect(page).toHaveURL('/cards');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  // What a link is about stays, also in the installed app.
  await page.goto('/cards?sport=baseball');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  await expect(page).toHaveURL('/cards?sport=baseball');
});

test('from its icon the app begins on their own Home for a seller, and never on the page of a buyer', async ({
  people,
}) => {
  const seller = await people.addSeller();
  await people.addItem(seller);
  const page = await seller.open('/account');
  await fromIcon(page);
  for (const path of ['/cards', '/home']) {
    await page.goto(path);
    await expect(page, path).toHaveURL('/home');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('1 card for sale');
    await expect(page.getByRole('button', { name: 'Sold at booth' })).toBeVisible();
  }
  await tab(page, 'Cards').click();
  await expect(page).toHaveURL('/cards');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  await page.goto('/cards?sport=baseball');
  await expect(page).toHaveURL('/cards?sport=baseball');
});

test('whoever sells and has no shop yet begins as before', async ({ people }) => {
  const page = await (await people.addPerson()).open('/cards');
  await page.getByRole('button', { name: /: switch between buying and/ }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^I sell/ })
    .click();
  await expect(page).toHaveURL('/sell');
  await fromIcon(page);
  await page.goto('/cards');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  await expect(page).toHaveURL('/cards');
  await page.goto('/home');
  await expect(page).toHaveURL('/sell');
});

test('in a browser All cards stays what it is for a buyer', async ({ people }) => {
  const page = await (await people.addPerson()).open('/cards');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('All cards');
  await expect(tab(page, 'Cards')).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL('/cards');
});

test('a seller comes to their Home after a sign-in', async ({ people, page }) => {
  const seller = await people.addSeller();
  await people.addItem(seller);
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(seller.email);
  await page.getByRole('button', { name: 'Send the code', exact: true }).click();
  await page.getByLabel('Code', { exact: true }).fill(await readCode(seller.email));
  await page.getByRole('button', { name: 'Go on', exact: true }).click();
  await expect(page).toHaveURL('/home');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('1 card for sale');
});

test('whoever buys comes to Home after a sign-in, and to what they wanted if they wanted something', async ({
  people,
  page,
}) => {
  const { id } = await people.addItem(await people.addSeller());
  for (const [path, end] of [
    ['/sign-in', '/home'],
    ['/sign-in?next=/cards', '/home'],
    [`/sign-in?next=/items/${id}`, `/items/${id}`],
  ] as const) {
    const { email } = await people.addPerson(); // the same address gets no second code so soon
    await page.goto('/cards');
    await page.evaluate(() => localStorage.clear());
    await page.goto(path);
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send the code', exact: true }).click();
    await page.getByLabel('Code', { exact: true }).fill(await readCode(email));
    await page.getByRole('button', { name: 'Go on', exact: true }).click();
    await expect(page, path).toHaveURL(end);
  }
});
