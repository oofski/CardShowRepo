import { expect, type Locator, type Page } from '@playwright/test';

import { openAt } from './home-scene.ts';
import { type People, type Person, test } from './person.ts';
import { check } from './phone.ts';

const letters = () => crypto.randomUUID().replaceAll(/[\d-]/g, '');
const at = (hours: number) => new Date(Date.now() + hours * 3_600_000);

/** The first page of shows has room for one, as if a hundred others came before the one that somebody looks for. */
async function openWithLongList(person: Person, address: string, showId?: string): Promise<Page> {
  // Other tests can have a show that is on at the same time, and then nobody would know at which one this phone is.
  const page = showId ? await openAt(person, showId, '/account') : await person.open('/account');
  await page.context().route(/\/v1\/shows(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has('after')) url.searchParams.set('limit', '1');
    return route.fallback({ url: url.href });
  });
  await page.goto(address);
  return page;
}

const comesLater = async (people: People) => {
  const present = await people.addShow(); // is on, so it comes first
  const name = `Plano Card Show ${letters()}`;
  return {
    name,
    present,
    showId: await people.addShow({ name, startsAt: at(48), endsAt: at(56) }),
  };
};

/** Somebody goes down until they see it, as in every other list. */
async function goDownTo(page: Page, name: string): Promise<Locator> {
  const row = page.getByRole('listitem').filter({ hasText: name });
  await expect(async () => {
    await page.keyboard.press('End');
    await expect(row).toBeVisible({ timeout: 500 });
  }).toPass();
  return row;
}

test('a buyer finds a show that comes after many others', async ({ people }) => {
  const { name, showId, present } = await comesLater(people);
  const page = await openWithLongList(await people.addPerson(), '/shows', present);
  await expect(page.getByRole('heading', { name: 'All booths' })).toBeVisible();
  const row = await goDownTo(page, name);
  await check(page);
  await row.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/shows/${showId}$`));
});

test('a seller chooses a show that comes after many others', async ({ people }) => {
  const { name, showId } = await comesLater(people);
  const seller = await people.addSeller({ table: null });
  const page = await openWithLongList(seller, '/seller/tables');
  await page.getByRole('button', { name: 'Add a show' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a show' });
  await sheet.getByLabel('Show', { exact: true }).selectOption({ value: showId });
  await sheet.getByLabel('Booth number').fill('214');
  await check(page);
  await sheet.getByRole('button', { name: 'I will be there' }).click();
  await expect(page.getByText(name)).toBeVisible();
});

test('an admin finds a show that comes after many others', async ({ people }) => {
  const { name } = await comesLater(people);
  const page = await openWithLongList(await people.addAdmin(), '/admin');
  // The page has more below them, so only the first ones are there until somebody wants all.
  await page.getByRole('button', { name: 'All shows' }).click();
  await expect(async () => {
    await page.getByRole('link', { name: 'Add a show' }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('link', { name })).toBeVisible({ timeout: 500 });
  }).toPass();
  await check(page);
});
