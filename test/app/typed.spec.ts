import type { Page } from '@playwright/test';

import { check, expect, refuse, takePicture, test } from './person.ts';

// What somebody has typed about a card and not saved is still there when they come back to it.

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
const tab = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const price = (page: Page) => page.getByLabel('Asking price');
const cost = (page: Page) => page.getByLabel('Your cost');
/** Leaves the page of a card with its arrow. */
async function lookElsewhere(page: Page): Promise<void> {
  await button(page, 'Back').click();
  await expect(heading(page)).toHaveText('Inventory');
}
const notSaved = (page: Page) => page.getByText('Not saved yet.');
/** The next changes of this card reach nobody until answer(). `isOut`: the first one has left the phone. */
async function holdSave(page: Page, itemId: string) {
  const { promise, resolve: answer } = Promise.withResolvers<void>();
  const { promise: isOut, resolve: leave } = Promise.withResolvers<void>();
  await page.route(`**/v1/items/${itemId}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      leave();
      await promise;
    }
    await route.fallback();
  });
  return { answer, isOut };
}

test('what is typed on the page of a card is there when they come back, and never on the disk', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const other = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await price(page).fill('395');
  await cost(page).fill('8765.43');
  await page.getByLabel('Serial number').fill('12/99');
  await expect(notSaved(page)).toHaveCount(0); // nobody has to be told that while they type
  await lookElsewhere(page);
  await tab(page, 'Cards').click(); // and further away
  await expect(heading(page)).toHaveText('All cards');
  await page.goBack();
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await expect(notSaved(page)).toBeVisible();
  await expect(price(page)).toHaveValue('395');
  // A buyer can stand next to them by now.
  await expect(cost(page)).toHaveCount(0);
  await button(page, 'Show').click();
  await expect(cost(page)).toHaveValue('8,765.43');
  await expect(page.getByLabel('Serial number')).toHaveValue('12/99');
  await check(page);
  await takePicture(page, 'not-saved');
  const kept = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(kept).not.toMatch(/876543|8,?765/);

  // Another card has nothing of it.
  await button(page, 'Back').click();
  await page.getByRole('link', { name: new RegExp(other.player) }).click();
  await expect(price(page)).toHaveValue('420');
  await expect(notSaved(page)).toHaveCount(0);
  await button(page, 'Back').click();

  // It is thrown away with one tap, for good.
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await button(page, 'Undo my changes').click();
  await expect(price(page)).toHaveValue('420');
  await expect(notSaved(page)).toHaveCount(0);
  await expect(button(page, 'Sold')).toBeVisible();
  await button(page, 'Back').click();
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await expect(price(page)).toHaveValue('420');
  await expect(notSaved(page)).toHaveCount(0);

  // An amount that nobody can read is not given back: an empty field would keep the rest from being saved.
  await price(page).fill('1,25');
  await page.getByLabel('Serial number').fill('13/99');
  await lookElsewhere(page);
  await page.goForward();
  await expect(page.getByLabel('Serial number')).toHaveValue('13/99');
  await expect(price(page)).toHaveValue('420');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(notSaved(page)).toHaveCount(0);
  await lookElsewhere(page);
  await page.goForward();
  await expect(page.getByLabel('Serial number')).toHaveValue('13/99');
  await expect(notSaved(page)).toHaveCount(0);
  expect(await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } })).toMatchObject({
    priceCents: 42_000,
    serial: '13/99',
  });
});

test('somebody has changed the card meanwhile: that is not overwritten without a word', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const { id, player } = await people.addItem(seller);
  const path = { itemId: id };
  const get = () => seller.ask('GET /v1/items/{itemId}', { path });
  const page = await seller.open('/inventory');
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await price(page).fill('410');
  await lookElsewhere(page);
  const { version } = await get();
  await staff.ask('PATCH /v1/items/{itemId}', { path, body: { version, priceCents: 40_000 } });
  await page.goForward();
  await expect(price(page)).toHaveValue('410');
  await button(page, 'Save').click();
  await expect(page.getByText('Now: $400')).toBeVisible();
  expect((await get()).priceCents).toBe(40_000);

  // They look something up first, and still see both.
  await lookElsewhere(page);
  await page.goForward();
  await expect(price(page)).toHaveValue('410');
  await expect(page.getByText('Now: $400')).toBeVisible();
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  expect((await get()).priceCents).toBe(41_000);
});

test('what somebody has typed long ago still counts from the card as it was then', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const { id, player } = await people.addItem(seller);
  const path = { itemId: id };
  const page = await seller.open('/inventory');
  const openIt = () => page.getByRole('link', { name: new RegExp(player) }).click();
  await page.clock.install();
  await openIt();
  await price(page).fill('410');
  await lookElsewhere(page);
  const { version } = await staff.ask('GET /v1/items/{itemId}', { path });
  await staff.ask('PATCH /v1/items/{itemId}', { path, body: { version, priceCents: 40_000 } });
  await page.clock.fastForward(11 * 60_000); // the page has forgotten by now how the card was
  await openIt();
  await expect(notSaved(page)).toBeVisible();
  await expect(button(page, /^Photos/)).toBeVisible(); // and has heard how it is
  await button(page, 'Save').click();
  await expect(page.getByText('Now: $400')).toBeVisible();
  await expect(price(page)).toHaveValue('410');
  expect((await seller.ask('GET /v1/items/{itemId}', { path })).priceCents).toBe(40_000);
});

test('nothing is unsaved any more when the answer comes after they have opened the card again', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  const openIt = () => page.getByRole('link', { name: new RegExp(player) }).click();
  const { promise, resolve: answer } = Promise.withResolvers<void>();
  await page.route(`**/v1/items/${id}`, async (route) => {
    if (route.request().method() === 'PATCH') await promise;
    await route.fallback();
  });
  await openIt();
  await price(page).fill('395');
  await page.getByRole('radio', { name: /^Coming soon/ }).check();
  await button(page, 'Save').click();
  await lookElsewhere(page);
  await openIt();
  await expect(notSaved(page)).toBeVisible(); // that is true as long as nobody has answered
  answer();
  await expect(page.getByText('Saved. Everyone sees', { exact: false })).toBeVisible();
  await expect(notSaved(page)).toHaveCount(0);
  await expect(price(page)).toHaveValue('395');
  await expect(button(page, 'Sold')).toBeVisible();
  // What they type from here on is a change of the new version.
  await price(page).fill('400');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(item).toMatchObject({ priceCents: 40_000, visibility: 'teaser' });
});

test('what is typed while the answer is on its way stays there, and is not saved yet', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await page.getByRole('link', { name: new RegExp(player) }).click();
  const { promise, resolve: answer } = Promise.withResolvers<void>();
  await page.route(`**/v1/items/${id}`, async (route) => {
    if (route.request().method() === 'PATCH') await promise;
    await route.fallback();
  });
  await price(page).fill('395');
  await button(page, 'Save').click();
  await expect(button(page, 'Save')).toHaveAttribute('aria-busy', 'true');
  await price(page).fill('380');
  answer();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(price(page)).toHaveValue('380');
  await lookElsewhere(page);
  await page.goForward();
  await expect(notSaved(page)).toBeVisible();
  await expect(price(page)).toHaveValue('380');
  await button(page, 'Save').click();
  await expect(button(page, 'Sold')).toBeVisible();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(item.priceCents).toBe(38_000);
});

test('they come back, type more and leave again before the answer: that is there, and nobody else is blamed', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  const openIt = () => page.getByRole('link', { name: new RegExp(player) }).click();
  const get = () => seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  const serial = page.getByLabel('Serial number');
  const first = await holdSave(page, id);
  await openIt();
  await price(page).fill('395');
  await button(page, 'Save').click();
  await lookElsewhere(page);
  await openIt();
  await expect(notSaved(page)).toBeVisible();
  await price(page).fill('400');
  await serial.fill('12/99');
  await lookElsewhere(page);
  first.answer();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await openIt();
  await expect(notSaved(page)).toBeVisible();
  await expect(price(page)).toHaveValue('400');
  await expect(serial).toHaveValue('12/99');
  expect(await get()).toMatchObject({ priceCents: 39_500, serial: null });

  // This time they stay. It was their own change, so the next one needs no second look.
  const second = await holdSave(page, id);
  await button(page, 'Save').click();
  await lookElsewhere(page);
  await openIt();
  await price(page).fill('410');
  await expect(page.locator('.toast')).toHaveCount(0);
  second.answer();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(price(page)).toHaveValue('410');
  await expect(page.locator('.toast')).toHaveCount(0);
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(button(page, 'Sold')).toBeVisible();
  expect(await get()).toMatchObject({ priceCents: 41_000, serial: '12/99' });
});

test('a change whose answer got lost is saved: the page says that as soon as it knows it', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await expect(button(page, /^Photos/)).toBeVisible();
  const lost = page
    .getByRole('main')
    .getByRole('alert')
    .filter({ hasText: 'No connection. Try again' });
  const old = page.getByText(/^No connection\. This is how it/);
  const loseNext = async () => {
    let isFirst = true;
    await page.route(`**/v1/items/${id}`, async (route) => {
      if (route.request().method() !== 'PATCH' || !isFirst) return route.fallback();
      isFirst = false;
      await route.fetch();
      await page.context().setOffline(true);
      return route.abort('connectionreset');
    });
  };
  await loseNext();
  await price(page).fill('395');
  await button(page, 'Save').click();
  await expect(lost).toBeVisible();
  await expect(button(page, /^Save/)).toBeVisible();
  await expect(old).toBeVisible(); // the second look did not get through either
  await page.context().setOffline(false);
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(lost).toHaveCount(0);
  await expect(button(page, 'Sold')).toBeVisible();

  // They have typed more meanwhile. It is saved with one tap, and nobody else is blamed.
  await loseNext();
  await price(page).fill('390');
  await button(page, 'Save').click();
  await expect(lost).toBeVisible();
  await expect(old).toBeVisible();
  await page.getByLabel('Serial number').fill('12/99');
  await page.context().setOffline(false);
  await expect(old).toHaveCount(0);
  await expect(lost).toHaveCount(0);
  await button(page, 'Save').click();
  await expect(button(page, 'Sold')).toBeVisible();
  await expect(page.getByText('Somebody on your team')).toHaveCount(0);
  const get = () => seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(await get()).toMatchObject({ priceCents: 39_000, serial: '12/99' });

  // They have changed their mind, and the old price is what they want.
  await loseNext();
  await price(page).fill('420');
  await button(page, 'Save').click();
  await expect(lost).toBeVisible();
  await expect(old).toBeVisible();
  await price(page).fill('390');
  await page.context().setOffline(false);
  await expect(old).toHaveCount(0);
  await expect(price(page)).toHaveValue('390');
  await button(page, 'Save').click();
  await expect(button(page, 'Sold')).toBeVisible();
  expect(await get()).toMatchObject({ priceCents: 39_000 });

  // The same for a card that is taken down, with nothing typed.
  await loseNext();
  await button(page, 'More').click();
  await button(page, 'Take it down').click();
  await expect(lost).toBeVisible();
  await expect(old).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByRole('radio', { name: /^Only my shop/ })).toBeChecked();
  await expect(lost).toHaveCount(0);
});

test('a lost answer that the app repairs by itself blames nobody, also when more is typed meanwhile', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const page = await seller.open(`/inventory/${id}`);
  await expect(button(page, /^Photos/)).toBeVisible();
  let isFirst = true;
  await page.route(`**/v1/items/${id}`, async (route) => {
    if (route.request().method() !== 'PATCH' || !isFirst) return route.fallback();
    isFirst = false;
    await route.fetch();
    return route.abort('connectionreset');
  });
  await price(page).fill('395');
  await button(page, 'Save').click();
  await expect(button(page, 'Save')).toHaveAttribute('aria-busy', 'true');
  await page.getByLabel('Serial number').fill('12/99');
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(button(page, 'Save')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByText('Somebody on your team changed this')).toHaveCount(0);
  await expect(page.getByLabel('Serial number')).toHaveValue('12/99');
  await button(page, 'Save').click();
  await expect(button(page, 'Sold')).toBeVisible();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(item).toMatchObject({ priceCents: 39_500, serial: '12/99' });
});

test('"Save" and "Take it down" one right after the other: both happen, and nobody else is blamed', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const page = await seller.open(`/inventory/${id}`);
  await expect(button(page, /^Photos/)).toBeVisible();
  const { promise, resolve: answer } = Promise.withResolvers<void>();
  let changes = 0;
  await page.route(`**/v1/items/${id}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    changes += 1;
    if (changes === 1) await promise; // the first one is the slower one
    return route.fallback();
  });
  await price(page).fill('395');
  await button(page, 'Save').click();
  await expect.poll(() => changes).toBe(1);
  await button(page, 'More').click();
  await button(page, 'Take it down').click();
  await expect(page.getByText('Only your shop sees it now.')).toBeVisible();
  answer();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(button(page, 'Sold')).toBeVisible();
  await expect(page.getByText('Somebody on your team')).toHaveCount(0);
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(item).toMatchObject({ priceCents: 39_500, visibility: 'private' });
});

test('a card is taken down in the inventory: what is typed about it is saved after that, and nobody is blamed', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  const openIt = () => page.locator(`a[href="/inventory/${id}"]`).click();
  await openIt();
  await price(page).fill('395');
  await lookElsewhere(page);
  await button(page, 'Select').click();
  await page.getByRole('main').getByRole('checkbox').check();
  await button(page, 'Take down').click();
  await button(page, 'Take them down').click();
  await expect(page.getByText('1 is taken down.')).toBeVisible();
  await openIt();
  await expect(notSaved(page)).toBeVisible();
  await expect(price(page)).toHaveValue('395');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(button(page, 'Sold')).toBeVisible();
  await expect(page.getByText('Somebody on your team')).toHaveCount(0);
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(item).toMatchObject({ priceCents: 39_500, visibility: 'private' });
});

for (const way of ['stays on the page', 'comes back to it'] as const)
  test(`the seller has shown all cards and ${way}: a new price of a colleague is still not overwritten`, async ({
    people,
  }) => {
    const seller = await people.addSeller();
    const staff = await people.addStaff(seller);
    const { id } = await people.addItem(seller); // for sale already, so "Publish" changes nothing about it
    await people.addItem(seller, { visibility: 'private' });
    const path = { itemId: id };
    const page = await seller.open('/inventory');
    const openIt = () => page.locator(`a[href="/inventory/${id}"]`).click();
    if (way === 'comes back to it') {
      await openIt();
      await price(page).fill('395');
      await lookElsewhere(page);
    }
    await button(page, 'Select').click();
    await button(page, 'Select all 2').click();
    await button(page, 'Publish 2').click();
    await button(page, 'Publish 2 cards').click();
    await expect(page.getByText('2 are published now.')).toBeVisible();
    if (way === 'stays on the page') {
      await openIt();
      await price(page).fill('395');
    }
    const { version } = await staff.ask('GET /v1/items/{itemId}', { path });
    await staff.ask('PATCH /v1/items/{itemId}', { path, body: { version, priceCents: 45_000 } });
    if (way === 'comes back to it') {
      await openIt();
      await expect(notSaved(page)).toBeVisible();
    }
    await button(page, 'Save').click();
    await expect(page.getByText('Somebody on your team changed this')).toBeVisible();
    await expect(page.getByText('Now: $450')).toBeVisible();
    await expect(price(page)).toHaveValue('395');
    expect((await seller.ask('GET /v1/items/{itemId}', { path })).priceCents).toBe(45_000);
  });

for (const how of ['wanted the same', 'was quicker than the next try'] as const)
  test(`a colleague ${how} and has set another price: that is not overwritten without a word`, async ({
    people,
  }) => {
    const seller = await people.addSeller();
    const staff = await people.addStaff(seller);
    const { id } = await people.addItem(seller);
    const path = { itemId: id };
    const page = await seller.open(`/inventory/${id}`);
    await expect(button(page, /^Photos/)).toBeVisible();
    await price(page).fill('395');
    const change = async (body: { priceCents: number } | { visibility: 'private' }) => {
      const { version } = await staff.ask('GET /v1/items/{itemId}', { path });
      await staff.ask('PATCH /v1/items/{itemId}', { path, body: { version, ...body } });
    };
    if (how === 'wanted the same') {
      await change({ priceCents: 45_000 });
      await change({ visibility: 'private' });
    } else {
      let isFirst = true;
      await page.route(`**/v1/items/${id}`, async (route) => {
        if (route.request().method() !== 'PATCH' || !isFirst) return route.fallback();
        isFirst = false;
        await route.fetch();
        await change({ priceCents: 45_000 });
        return route.abort('connectionreset');
      });
    }
    await button(page, 'More').click();
    await button(page, 'Take it down').click();
    await expect(page.getByText('Somebody on your team changed this')).toBeVisible();
    await expect(page.getByText('Now: $450')).toBeVisible();
    await expect(price(page)).toHaveValue('395');
    const get = () => seller.ask('GET /v1/items/{itemId}', { path });
    expect(await get()).toMatchObject({ priceCents: 45_000, visibility: 'private' });
    // Now they know it, and it is their choice.
    await button(page, 'Save').click();
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
    expect(await get()).toMatchObject({ priceCents: 39_500, visibility: 'private' });
  });

test('two things are saved at once, and a colleague changes the second one in between: both are asked', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const { id } = await people.addItem(seller);
  const path = { itemId: id };
  const page = await seller.open(`/inventory/${id}`);
  await expect(button(page, /^Photos/)).toBeVisible();
  await price(page).fill('395');
  await page.getByRole('radio', { name: /^At my next show/ }).check();
  let isFirst = true;
  await page.route(`**/v1/items/${id}`, async (route) => {
    if (route.request().method() !== 'PATCH' || !isFirst) return route.fallback();
    isFirst = false;
    await route.fetch();
    const { version } = await staff.ask('GET /v1/items/{itemId}', { path });
    const body = { version, visibility: 'private' } as const;
    await staff.ask('PATCH /v1/items/{itemId}', { path, body });
    return route.abort('connectionreset');
  });
  await button(page, 'Save').click();
  await expect(page.getByText('Now: Only my shop')).toBeVisible();
  const item = await seller.ask('GET /v1/items/{itemId}', { path });
  expect(item).toMatchObject({ priceCents: 39_500, visibility: 'private' });
});

test('the API says "not now" when they come back: what was typed is still there after that', async ({
  people,
  errors,
}) => {
  const seller = await people.addSeller();
  const { id } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  let isBusy = true;
  await page.route(`**/v1/items/${id}`, (route) => {
    if (route.request().method() !== 'GET' || !isBusy) return route.fallback();
    const headers = { 'access-control-allow-origin': new URL(page.url()).origin };
    const error = { code: 'too_many_requests', message: 'Too many', requestId: 'r' };
    return route.fulfill({ status: 429, headers, json: { error } });
  });
  // The list knows the card, so it is there before the API has answered.
  await page.locator(`a[href="/inventory/${id}"]`).click();
  await price(page).fill('395');
  await expect(price(page)).toHaveCount(0, { timeout: 30_000 });
  isBusy = false;
  await button(page, 'Try again').click();
  await expect(notSaved(page)).toBeVisible();
  await expect(price(page)).toHaveValue('395');
  errors.splice(0); // the browser names each 429
});

for (const how of ['Save', 'Take it down'] as const)
  test(`the old price is typed again while "${how}" is on its way: that is what they want`, async ({
    people,
  }) => {
    const seller = await people.addSeller();
    const { id } = await people.addItem(seller);
    const page = await seller.open('/inventory');
    const openIt = () => page.locator(`a[href="/inventory/${id}"]`).click();
    const send = async () => {
      if (how === 'Take it down') await button(page, 'More').click();
      await button(page, how).click();
    };
    const done = page.locator('.toast');
    await openIt();
    await price(page).fill('395');
    const { answer, isOut } = await holdSave(page, id);
    await send();
    await isOut;
    await lookElsewhere(page);
    await openIt();
    await price(page).fill('420');
    await lookElsewhere(page); // and they are gone once more before the answer
    answer();
    await expect(done).toBeVisible();
    await openIt();
    await expect(price(page)).toHaveValue('420');
    // "Take it down" has not saved the price, so there is nothing left to do.
    const isLeft = how === 'Save';
    await expect(notSaved(page)).toHaveCount(isLeft ? 1 : 0);
    await expect(button(page, isLeft ? 'Save' : 'Sold')).toBeVisible();
    if (isLeft) await button(page, 'Save').click();
    await expect(button(page, 'Sold')).toBeVisible();
    const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
    expect(item.priceCents).toBe(42_000);
  });

test('the cost of a sold card is there when they come back, and nothing else that was typed', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { id, player } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  await page.getByRole('link', { name: new RegExp(player) }).click();
  await price(page).fill('395');
  await lookElsewhere(page);
  const row = page.getByRole('listitem').filter({ hasText: player });
  await row.getByRole('button', { name: /^Sold/ }).click();
  await button(page, /^Yes, sold/).click();
  await expect(row).toHaveCount(0);
  await tab(page, 'Deals').click();
  await page.getByRole('link', { name: /^Sales/ }).click();
  await page.getByRole('link', { name: new RegExp(player) }).click();
  const openIt = () => page.getByRole('link', { name: 'What it cost' }).click();
  await openIt();
  await expect(page.getByText('Only your cost can be changed now.')).toBeVisible();
  await cost(page).fill('250');
  await page.goBack();
  await openIt();
  await expect(notSaved(page)).toBeVisible();
  await button(page, 'Show').click();
  await expect(cost(page)).toHaveValue('250');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(item).toMatchObject({ priceCents: 42_000, costCents: 25_000 });
});

test('another card is chosen: it stays until it is saved, whatever else happens to the card', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const shop = await people.addSeller();
  const [one, two] = [await people.addItem(shop), await people.addItem(shop)];
  const { id } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  const openIt = () => page.locator(`a[href="/inventory/${id}"]`).click();
  const choose = async (next: string) => {
    await button(page, 'It is another one').click();
    await page.getByRole('searchbox').fill(next);
    await page.getByRole('searchbox').press('Enter');
    await button(page, new RegExp(next)).click();
  };
  const title = (text: string) => page.getByRole('main').getByText(text).first();
  await openIt();
  await choose(one.player);
  await button(page, 'More').click();
  await button(page, 'Take it down').click();
  await expect(page.getByText('Only your shop sees it now.')).toBeVisible();
  await expect(button(page, 'Save')).toBeVisible();
  await lookElsewhere(page);
  await openIt();
  await expect(notSaved(page)).toBeVisible();
  await expect(title(one.player)).toBeVisible();

  // It is saved while they are away. That is all, so nothing is unsaved any more.
  const first = await holdSave(page, id);
  await button(page, 'Save').click();
  await first.isOut;
  await lookElsewhere(page);
  await openIt();
  await expect(notSaved(page)).toBeVisible();
  first.answer();
  await expect(button(page, 'Sold')).toBeVisible();
  await expect(notSaved(page)).toHaveCount(0);
  await expect(title(one.player)).toBeVisible();

  // The next time they choose a third one before the answer.
  await price(page).fill('395');
  const second = await holdSave(page, id);
  await button(page, 'Save').click();
  await second.isOut;
  await lookElsewhere(page);
  await openIt();
  await choose(two.player);
  second.answer();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(title(two.player)).toBeVisible();
  await lookElsewhere(page);
  await openIt();
  await expect(notSaved(page)).toBeVisible();
  await expect(price(page)).toHaveValue('395');
  await button(page, 'Save').click();
  await expect(button(page, 'Sold')).toBeVisible();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(item).toMatchObject({ priceCents: 39_500, card: { player: two.player } });
});

test('another card is chosen while "Save" is on its way: it is there afterwards, and not saved yet', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const shop = await people.addSeller();
  const [one, two] = [await people.addItem(shop), await people.addItem(shop)];
  const { id } = await people.addItem(seller);
  const page = await seller.open(`/inventory/${id}`);
  const choose = async (next: string) => {
    await button(page, 'It is another one').click();
    await page.getByRole('searchbox').fill(next);
    await page.getByRole('searchbox').press('Enter');
    await button(page, new RegExp(next)).click();
  };
  const get = () => seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  const title = (text: string) => page.getByRole('main').getByText(text).first();
  await price(page).fill('395');
  const first = await holdSave(page, id);
  await button(page, 'Save').click();
  await first.isOut;
  await choose(one.player);
  first.answer();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(title(one.player)).toBeVisible();

  // The same when a name is on its way already.
  const second = await holdSave(page, id);
  await button(page, 'Save').click();
  await second.isOut;
  await button(page, 'Not this one').click();
  await choose(two.player);
  second.answer();
  await expect.poll(async () => (await get()).card?.player).toBe(one.player);
  await expect(button(page, 'Save')).toHaveAttribute('aria-busy', 'false');
  await expect(title(two.player)).toBeVisible();
  await button(page, 'Save').click();
  await expect(button(page, 'Sold')).toBeVisible();
  expect(await get()).toMatchObject({ priceCents: 39_500, card: { player: two.player } });
});

test('another card is chosen, and they leave while the old one is taken down: the choice stays', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const known = await people.addItem(await people.addSeller());
  const { id, player } = await people.addItem(seller);
  const page = await seller.open('/inventory');
  const openIt = () => page.locator(`a[href="/inventory/${id}"]`).click();
  await openIt();
  await button(page, 'It is another one').click();
  await page.getByRole('searchbox').fill(known.player);
  await page.getByRole('searchbox').press('Enter');
  await button(page, new RegExp(known.player)).click();
  const { answer, isOut } = await holdSave(page, id);
  await button(page, 'More').click();
  await button(page, 'Take it down').click();
  await isOut;
  await lookElsewhere(page);
  answer();
  await expect(page.getByText(`Only your shop sees ${player} now.`)).toBeVisible();
  await openIt();
  await expect(notSaved(page)).toBeVisible();
  await expect(page.getByRole('main').getByText(known.player).first()).toBeVisible();
  await button(page, 'Save').click();
  await expect(button(page, 'Sold')).toBeVisible();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(item).toMatchObject({ visibility: 'private', card: { player: known.player } });
});

test('the name of a card is saved and its answer lost: that nobody sees it yet is still said', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const known = await people.addItem(await people.addSeller());
  const add = async (certNumber: string) => {
    const slab = { grader: 'PSA', certNumber, grade: '9' } as const;
    const body = { sellerId: seller.sellerId, slab, priceCents: 5_000, ships: false };
    return (await seller.ask('POST /v1/items', { body })).id;
  };
  const [second, first] = [await add('10000116'), await add('10000124')];
  const page = await seller.open(`/inventory/${first}`);
  const everyone = page.getByRole('radio', { name: /^Everyone, for sale now/ });
  const name = async () => {
    await page.getByRole('searchbox').fill(known.player);
    await page.getByRole('searchbox').press('Enter');
    await button(page, new RegExp(known.player)).click();
  };
  await name();
  await everyone.check();
  await button(page, 'Save, and the next one').click();
  await expect(page).toHaveURL(`/inventory/${second}`);
  await name();
  await expect(everyone).toBeChecked();
  await expect(page.locator('.toast')).toHaveCount(0);
  let isFirst = true;
  await page.route(`**/v1/items/${second}`, async (route) => {
    if (route.request().method() !== 'PATCH' || !isFirst) return route.fallback();
    isFirst = false;
    await route.fetch();
    await page.context().setOffline(true);
    return route.abort('connectionreset');
  });
  await button(page, 'Save').click();
  await expect(page.getByText(/^No connection\. This is how it/)).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByText(/^No connection\. This is how it/)).toHaveCount(0);
  await expect(everyone).toBeChecked();
  await button(page, 'Save').click();
  await expect(page.getByText('Saved. Everyone sees it now.')).toBeVisible();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: second } });
  expect(item).toMatchObject({ visibility: 'live', card: { player: known.player } });
});

test('a card that gets its name and is shown with the last choice: both answers count', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const known = await people.addItem(await people.addSeller());
  const add = async (certNumber: string) => {
    const slab = { grader: 'PSA', certNumber, grade: '9' } as const;
    const body = { sellerId: seller.sellerId, slab, priceCents: 5_000, ships: false };
    return (await seller.ask('POST /v1/items', { body })).id;
  };
  const [second, first] = [await add('10000082'), await add('10000074')];
  const page = await seller.open(`/inventory/${first}`);
  const everyone = page.getByRole('radio', { name: /^Everyone, for sale now/ });
  const name = async () => {
    await page.getByRole('searchbox').fill(known.player);
    await page.getByRole('searchbox').press('Enter');
    await button(page, new RegExp(known.player)).click();
  };
  // They are gone before the answer, which knows the new name of the card.
  await name();
  await everyone.check();
  const one = await holdSave(page, first);
  await button(page, 'Save').click();
  await one.isOut;
  await lookElsewhere(page);
  one.answer();
  await expect(page.getByText(`Saved. Everyone sees ${known.player} now.`)).toBeVisible();

  // Nobody has touched the choice this time. The name is saved, and the API refuses to show the card.
  await page.getByRole('link', { name: /10000082/ }).click();
  await name();
  await expect(everyone).toBeChecked();
  const refused = page.waitForResponse((answer) => answer.status() === 409);
  await refuse(page, 'PATCH /v1/items/{itemId}', { status: 409, code: 'plan_limit' });
  const { promise, resolve: answerName } = Promise.withResolvers<void>();
  let isFirst = true;
  await page.route(`**/v1/items/${second}`, async (route) => {
    if (route.request().method() !== 'PATCH' || !isFirst) return route.fallback();
    isFirst = false;
    await promise;
    return route.continue();
  });
  await expect(page.locator('.toast')).toHaveCount(0);
  await button(page, 'Save').click();
  await lookElsewhere(page);
  await page.getByRole('link', { name: /10000082/ }).click();
  await expect(notSaved(page)).toBeVisible();
  answerName();
  await refused;
  // The page that they had left has asked for it, so it does not say it in the middle of this one.
  const told = page.getByRole('dialog', { name: 'It was not saved' });
  await expect(told).toContainText('10000082: ');
  await told.getByRole('button', { name: 'All right' }).click();
  await expect(page.getByRole('main').getByText(known.player).first()).toBeVisible();
  await expect(notSaved(page)).toBeVisible();
  await expect(everyone).toBeChecked();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: second } });
  expect(item).toMatchObject({ visibility: 'private', card: { player: known.player } });
  await button(page, 'Save').click();
  await expect(page.getByText('Saved. Everyone sees it now.')).toBeVisible();
  await expect(notSaved(page)).toHaveCount(0);
});

test('a card that somebody types in waits too, until it is saved or thrown away, and for nobody else', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell');
  const typeIn = () => page.getByRole('link', { name: 'Type it in' }).click();
  const isEmpty = async () => {
    await expect(button(page, 'It is not in the list')).toBeVisible();
    await expect(notSaved(page)).toHaveCount(0);
    await expect(button(page, 'Save')).toBeDisabled();
  };
  const fill = async (player: string) => {
    await button(page, 'It is not in the list').click();
    await page.getByLabel('Sport').selectOption('Baseball');
    await page.getByLabel('Player').fill(player);
    await page.getByLabel('Year').fill('2025');
    await page.getByLabel('Brand').fill('Topps');
    await page.getByLabel('Set', { exact: true }).fill('Chrome');
    await price(page).fill('60');
    await cost(page).fill('20');
  };
  await typeIn();
  await fill('Jalen Cross');
  await button(page, 'Close').click();
  await expect(heading(page)).toHaveText('Sell');
  await typeIn();
  await expect(notSaved(page)).toBeVisible();
  await expect(page.getByLabel('Sport')).toHaveValue('baseball');
  await expect(page.getByLabel('Player')).toHaveValue('Jalen Cross');
  await button(page, 'Show').click();
  await expect(cost(page)).toHaveValue('20');
  await check(page);
  await button(page, 'Start again').click();
  await isEmpty();

  await fill('Ty Reed');
  await button(page, 'Save').click();
  await expect(page.getByText(/^Saved\./).first()).toBeVisible();
  await button(page, 'Back').click();
  await typeIn();
  await isEmpty();

  // They sign out with something typed. Nobody gets it afterwards, not even they themselves.
  await fill('Dre Holloway');
  const session = await seller.signIn();
  const become = (next: string | null) =>
    page.evaluate((text) => {
      if (text === null) localStorage.removeItem('session');
      else localStorage.setItem('session', text);
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    }, next);
  await become(null);
  await expect(page).toHaveURL(/\/cards$/);
  await become(JSON.stringify(session));
  await tab(page, 'Home').click();
  await page.getByRole('link', { name: 'Add a card', exact: true }).click();
  await typeIn();
  await isEmpty();
});

test('an answer that comes late takes nobody away from the page where they are by then', async ({
  people,
}) => {
  const seller = await people.addSeller();
  await people.addItem(seller);
  const [id] = await Promise.all(
    ['10000041', '10000058'].map(async (certNumber) => {
      const slab = { grader: 'PSA', certNumber, grade: '9' } as const;
      const body = { sellerId: seller.sellerId, slab, ships: false };
      return (await seller.ask('POST /v1/items', { body })).id;
    }),
  );
  const page = await seller.open(`/inventory/${id}`);
  /** The answer to the next request of this kind comes when it is let through. */
  const hold = async (method: string) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    await page.route(`**/v1/items/${id}`, async (route) => {
      if (route.request().method() !== method) return route.fallback();
      await promise;
      return route.continue();
    });
    return resolve;
  };
  const answerSave = await hold('PATCH');
  await button(page, 'Same card as the last one').click();
  await button(page, 'Save, and the next one').click();
  await lookElsewhere(page);
  answerSave();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(page).toHaveURL('/inventory');
  await expect(heading(page)).toHaveText('Inventory');

  await page.locator(`a[href="/inventory/${id}"]`).click();
  const answerDelete = await hold('DELETE');
  await button(page, 'More').click();
  await button(page, 'Delete').click();
  await button(page, 'Delete it').click();
  await lookElsewhere(page);
  await tab(page, 'Cards').click();
  await expect(heading(page)).toHaveText('All cards');
  answerDelete();
  await expect(page.getByText('Deleted.')).toBeVisible();
  await expect(page).toHaveURL('/cards');
});

test('the cost of a card on hold is saved, and what else is typed stays for later', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const buyer = await people.addPerson();
  const { id } = await people.addItem(seller);
  const page = await seller.open(`/inventory/${id}`);
  await price(page).fill('500');
  const { id: offerId } = await buyer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: id },
    body: { amountCents: 38_000, channel: 'booth' },
  });
  const { hold } = await seller.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
  await button(page, 'Save').click();
  await expect(page.getByText('Only your cost can be changed now.')).toBeVisible();
  await cost(page).fill('200');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  await seller.ask('POST /v1/reservations/{reservationId}/cancel', {
    path: { reservationId: hold?.id ?? '' },
  });
  // They look at the page once more a minute later.
  await page.evaluate(() => {
    const { now } = Date;
    Date.now = () => now() + 60_000;
    dispatchEvent(new Event('visibilitychange'));
  });
  await expect(price(page)).toHaveValue('500');
  await expect(button(page, 'Save')).toBeVisible();
  const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId: id } });
  expect(item).toMatchObject({ priceCents: 42_000, costCents: 20_000 });
});
