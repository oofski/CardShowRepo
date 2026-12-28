import type { Page } from '@playwright/test';

import type { SaleEntry } from '../../apps/web/src/offline/entries.ts';
import { readEntries } from '../../apps/web/test/stock-waiting.ts';
import {
  cutConnection,
  expect,
  type Person,
  readCode,
  restoreConnection,
  test,
  type World,
} from './person.ts';

// Two people use one phone at a show, one after the other. Everything in here goes through the pages, as they would do it.

/** Two people sign in by code, three times in all, and each of them opens several pages. */
test.describe.configure({ timeout: 120_000 });
/** What waits is sent after some seconds, and after a try that failed the next one comes only after five. */
const SENT = { timeout: 30_000 };
const SOON = { timeout: 20_000 };

/** Where one of these texts stands on the phone: 'localStorage: 380'. In all databases, and in all that the worker keeps. */
const findOnPhone = (page: Page, words: readonly string[]): Promise<string[]> =>
  page.evaluate(async (all) => {
    const places: [string, string][] = [
      ['localStorage', JSON.stringify(Object.entries(localStorage))],
      ['sessionStorage', JSON.stringify(Object.entries(sessionStorage))],
      ['cookies', document.cookie],
      ['the page', document.documentElement.outerHTML],
    ];
    const answer = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Not read'));
      });
    for (const { name = '' } of await indexedDB.databases()) {
      const database = await answer(indexedDB.open(name));
      for (const store of database.objectStoreNames) {
        const rows = await answer(database.transaction(store).objectStore(store).getAll());
        places.push([`${name}/${store}`, JSON.stringify(rows)]);
      }
      database.close();
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const kept = await cache.match(request);
        places.push([`cache: ${request.url}`, `${request.url} ${await kept?.text()}`]);
      }
    }
    return places.flatMap(([place, text]) =>
      all.filter((word) => text.includes(word)).map((word) => `${place}: ${word}`),
    );
  }, words);

const usedCodes = new Map<string, string>();
async function signIn(page: Page, person: Person): Promise<void> {
  await page.getByLabel('Email').fill(person.email);
  const old = usedCodes.get(person.email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  const field = page.getByLabel('Code', { exact: true });
  await field.waitFor();
  await expect(async () => {
    const code = await readCode(person.email); // of the newest mail, and the next one can still be on its way
    expect(code).not.toBe(old);
    usedCodes.set(person.email, code);
  }).toPass(SOON);
  await field.fill(usedCodes.get(person.email) ?? '');
  await page.getByRole('button', { name: 'Go on' }).click();
}
const signOut = (page: Page) => page.getByRole('button', { name: 'Sign out', exact: true });
const rowOf = (page: Page, text: string) => page.getByRole('listitem').filter({ hasText: text });
async function sell(page: Page, player: string, price: string): Promise<void> {
  await rowOf(page, player).getByRole('button', { name: /^Sold/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Sold', exact: true });
  await sheet.getByLabel('Sold for').fill(price);
  await sheet.getByRole('button', { name: /^Yes, sold for/ }).click();
  await expect(sheet).toBeHidden();
}
const salesOf = (world: World, { sellerId }: Person) =>
  world.query(
    `select item_id as "itemId", price_cents as "priceCents", sold_by as "soldBy"
       from app.sales where seller_id = $1`,
    [sellerId],
  );

test('after a sign-out only what waits is left, and the next person neither sees nor sends it', async ({
  people,
  page,
  world,
}) => {
  // Nothing of the first person is public, so whatever the second one can read of it comes from this phone.
  const first = await people.addSeller({ displayName: 'Kim Quartermain', table: null });
  const second = await people.addSeller({ displayName: 'Sam Field', table: null });
  const isPrivate = { visibility: 'private' } as const;
  const [kept, sold] = [
    await people.addItem(first, { ...isPrivate, priceCents: 7_331_331, costCents: 6_114_477 }),
    await people.addItem(first, { ...isPrivate, priceCents: 5_252_525, costCents: 4_141_441 }),
  ];
  const own = await people.addItem(second, isPrivate);
  const shown = await people.addItem(first);
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });
  const { thread } = await buyer.ask('POST /v1/threads', {
    body: { itemId: shown.id, body: 'Would you take less for two?', clientId: crypto.randomUUID() },
  });
  await first.ask('POST /v1/items/bulk', {
    body: { sellerId: first.sellerId, itemIds: [shown.id], visibility: 'private' },
  });
  const words = [
    first.id,
    first.sellerId,
    first.handle,
    first.email,
    'Quartermain',
    thread.id,
    'Would you take less',
    'I can do 350 for both',
    ...[kept, sold, shown].flatMap(({ id, player }) => [id, player]),
    // What they ask, and what they have paid, as the API writes it and as people do.
    ...[7_331_331, 6_114_477, 5_252_525, 4_141_441].flatMap((cents) => [
      String(cents),
      (cents / 100).toLocaleString('en-US'),
    ]),
  ];

  await page.goto('/sign-in?next=/inventory');
  await signIn(page, first);
  await expect(rowOf(page, kept.player)).toContainText('$73,313.31');
  await page.goto(`/inventory/${kept.id}`);
  await page.getByRole('button', { name: 'Show' }).click();
  await expect(page.getByLabel('Your cost')).toHaveValue('61,144.77');
  await page.goto(`/deals/messages/${thread.id}`);
  await expect(page.getByText('Would you take less for two?')).toBeVisible();
  await page.getByLabel(/^Message to/).fill('I can do 350 for both');
  await page.goto('/inventory');
  await expect(rowOf(page, sold.player)).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await expect
    .poll(() => findOnPhone(page, words))
    .toEqual(expect.arrayContaining([`copy/items: ${kept.player}`, 'copy/items: 6114477']));
  expect(await findOnPhone(page, words)).toContain('localStorage: I can do 350 for both');

  // The hall has no reception when they sell one, and none when they give the phone to the next person.
  await cutConnection(page);
  await sell(page, sold.player, '50000');
  await page.goto('/account');
  await signOut(page).click();
  const question = page.getByRole('dialog', { name: '1 sale is not sent yet.' });
  await question.getByRole('button', { name: 'Sign out and keep them on this phone' }).click();
  await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
  // The one sale with what it needs, and nothing else.
  const [sale, ...others] = await readEntries(page);
  expect(others).toEqual([]);
  expect(sale).toMatchObject({ kind: 'sale', userId: first.id, item: { itemId: sold.id } });
  expect((sale as SaleEntry).body.priceCents).toBe(5_000_000);
  const mayStay = new Set(
    [first.id, first.sellerId, sold.id, sold.player, '5252525'].map(
      (word) => `waiting/entries: ${word}`,
    ),
  );
  const leftOf = async (some: readonly string[]) =>
    (await findOnPhone(page, some)).filter((place) => !mayStay.has(place));
  expect(await leftOf(words)).toEqual([]);

  // The next person signs in there, and there is a connection again.
  await restoreConnection(page);
  const sent: string[] = [];
  page.context().on('request', (request) => {
    sent.push(`${request.method()} ${request.url()} ${request.postData() ?? ''}`);
  });
  await page.goto('/sign-in?next=/inventory');
  await signIn(page, second);
  await expect(rowOf(page, own.player)).toBeVisible();
  // Their own things go out, so the queue has had its turn.
  await sell(page, own.player, '400');
  await expect
    .poll(() => salesOf(world, second), SENT)
    .toEqual([{ itemId: own.id, priceCents: 40_000, soldBy: second.id }]);
  for (const [path, text] of [
    ['/waiting', 'Something of another person waits on this phone.'],
    ['/inventory', 'Nothing here yet.'],
    [`/inventory/${kept.id}`, 'This is not here any more.'],
    [`/deals/messages/${thread.id}`, 'This is not here any more.'],
    ['/deals?tab=messages', 'Messages'],
    ['/news', 'News'],
    ['/account', 'Sam Field'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByText(text).first()).toBeVisible();
    await expect(page.locator('.shapes')).toHaveCount(0);
    // Two of the addresses have an id of the first person in them, as in a link that somebody has got.
    expect(await leftOf(words.filter((word) => !path.includes(word))), path).toEqual([]);
  }
  const { id: saleId } = sale as SaleEntry;
  expect(
    sent.filter((one) => [saleId, sold.id, first.sellerId].some((id) => one.includes(id))),
  ).toEqual([]);
  expect(await salesOf(world, first)).toEqual([]);

  // Nothing of theirs waits, so nobody asks them. The first one comes back, and the sale goes out in the right name.
  await signOut(page).click();
  await expect(page.getByText('Something waits on this phone.')).toBeVisible();
  await page.getByRole('link', { name: 'Sign in again to send it.' }).click();
  await signIn(page, first);
  await expect(page.getByRole('heading', { name: 'Sent today' })).toBeVisible(SENT);
  expect(await salesOf(world, first)).toEqual([
    { itemId: sold.id, priceCents: 5_000_000, soldBy: first.id },
  ]);
  expect(await salesOf(world, second)).toHaveLength(1);
});

/** Safari keeps a page for the way back from another website, and that one hears of nothing in the meantime. */
for (const [how, tell] of [
  [
    'comes back with the back button',
    () => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
  ],
  [
    'is looked at again',
    () => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  ],
] as const) {
  test(`a page that ${how} shows nothing of somebody who has signed out elsewhere`, async ({
    people,
  }) => {
    const first = await people.addSeller();
    const { id } = await people.addItem(first, { costCents: 6_114_477 });
    const page = await first.open(`/inventory/${id}`);
    await page.getByRole('button', { name: 'Show' }).click();
    await expect(page.getByLabel('Your cost')).toHaveValue('61,144.77');
    // A page never hears what it writes itself.
    await page.evaluate(() => localStorage.removeItem('session'));
    await page.evaluate(tell);
    await expect(page).toHaveURL(/\/cards$/);
    await expect(page.getByRole('link', { name: 'Sign in, or your account' })).toBeVisible();
    expect(await findOnPhone(page, [first.id, first.sellerId, '6114477', '61,144'])).toEqual([]);

    // And when somebody else has signed in there, the page is theirs.
    const session = await (await people.addPerson()).signIn();
    await page.evaluate((next) => localStorage.setItem('session', JSON.stringify(next)), session);
    await page.evaluate(tell);
    await expect(page.getByRole('link', { name: 'Your account', exact: true })).toBeVisible();
  });
}
