import type { FakePhone } from '@app/providers/testing';
import type { Page } from '@playwright/test';

import { pictureOf } from '../../apps/web/test/capture-camera.ts';
import { rawCard } from '../../apps/worker/test/slab/draw.ts';
import {
  addEverything,
  askStandIn,
  check,
  cutConnection,
  expect as quickExpect,
  findOnPhone,
  messagesTo,
  restoreConnection,
  takePicture,
  talkNonsense,
  test,
  type World,
} from './person.ts';

// Testing mode (docs/DECISIONS.md, D73): an admin uses the app as a test buyer or a test seller. The rules of the border on
// the server are in apps/api/test/test-world.test.ts, and those of the phone in apps/web/test/world.test.ts.

/** A picture is read by the phone and by the worker, and the test world asks for some jobs only every half a minute. */
const expect = quickExpect.configure({ timeout: 30_000 });
const SOON = { timeout: 90_000 };
test.describe.configure({ timeout: 300_000 });

const title = (page: Page) => page.getByRole('heading', { level: 1 });
/** There are two: the bar at the top of each page of the test world, and the part of the dashboard. */
const bar = (page: Page) => page.locator('body > section');
const box = (page: Page) => page.getByRole('main').getByRole('region', { name: 'Testing mode' });
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
/** The one in the list. A sheet that is open over it has another one. */
const rowOf = (page: Page, text: string) =>
  page.getByRole('listitem').filter({ hasText: text }).first();
const chip = (page: Page) => button(page, /: switch between buying and/);

async function begin(page: Page, who: 'buyer' | 'seller'): Promise<void> {
  await button(page, `Be a ${who}`).click();
  await isTesting(page, who);
}
const isStillTesting = (page: Page, who: 'buyer' | 'seller') =>
  expect(bar(page)).toContainText(`Testing as a ${who}`);
async function isTesting(page: Page, who: 'buyer' | 'seller'): Promise<void> {
  await isStillTesting(page, who);
  await expect(page).toHaveURL('/home');
  const main = page.getByRole('main');
  // Every admin of this run has a shop there, so nobody knows which cards come first for a buyer. Only that one leads to it.
  // A seller has offers there, or the own cards once all of them are answered (D81).
  const card =
    who === 'buyer'
      ? main.locator('a[href^="/items/"]')
      : main.locator('.desk :is(a[href^="/deals/offers/"], a[href^="/inventory/"])');
  await expect(card.first()).toBeVisible();
}
/** The cards of the own test shop. All tests in here share the test world, as our team does, and each admin has one. */
async function openShop(page: Page): Promise<void> {
  const code = await page.evaluate(() => {
    const { seller = '' } = JSON.parse(localStorage.getItem('testing') ?? '{}') as {
      seller?: string;
    };
    return seller.slice(0, 6);
  });
  await page.goto(`/sellers/test_shop_${code}`);
  await expect(page.getByRole('link', { name: /Mickey Mantle/ })).toBeVisible();
}
/** From the one to the other. */
async function be(page: Page, who: 'buyer' | 'seller'): Promise<void> {
  await bar(page)
    .getByRole('button', { name: `Be the ${who}` })
    .click();
  await isTesting(page, who);
}
/** All cards of the test shop. */
async function openInventory(page: Page): Promise<void> {
  await page.goto('/inventory');
  await expect(rowOf(page, 'Mickey Mantle')).toBeVisible();
}
async function isOneself(page: Page): Promise<void> {
  await expect(box(page)).toBeVisible();
  await expect(page).toHaveURL('/admin');
  await expect(bar(page)).toHaveCount(0);
}
async function stop(page: Page): Promise<void> {
  await bar(page).getByRole('button', { name: 'Stop testing' }).click();
  await isOneself(page);
}

/** Every request that this phone sends from now on, but for the files of the app. */
function writeDown(page: Page, { appUrl }: World): string[] {
  const sent: string[] = [];
  page.context().on('request', (request) => {
    const url = request.url();
    if (/^https?:/.test(url) && !url.startsWith(appUrl)) sent.push(`${request.method()} ${url}`);
  });
  return sent;
}

/** What may leave the phone while testing, and nothing else (R8). */
function reachesOnlyTheTestWorld(sent: string[], { apiUrl, authUrl, storageUrl }: World): void {
  const person = '[\\da-f]{8}-[\\da-f-]{27}';
  const isOfTestWorld = new RegExp(`^${apiUrl}/v1/testing/${person}/`);
  const others = sent.filter((one) => {
    const url = one.slice(one.indexOf(' ') + 1);
    if (url.startsWith(`${authUrl}/token?grant_type=refresh_token`)) return false;
    if (url.startsWith(storageUrl)) return !new URL(url).pathname.includes('/testing/');
    return !isOfTestWorld.test(url);
  });
  expect(others).toEqual([]);
}

test('the whole way: a buyer finds a card and holds it, a seller sells it, and nobody real hears of it', async ({
  people,
  world,
}) => {
  const real = await people.addSeller({ displayName: 'Northside Cards' });
  const card = await people.addItem(real);
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await expect(box(page)).toContainText('No customer sees what you do there.');
  await expect(box(page)).toContainText('It has only a few example cards.');
  await begin(page, 'buyer');
  const sent = writeDown(page, world);

  // The buyer finds a card. Nothing of a real shop is there.
  await expect(page.getByText(card.player)).toHaveCount(0);
  await expect(chip(page)).toHaveCount(0);
  const search = page.getByRole('searchbox').first();
  await search.fill('Harden');
  await search.press('Enter');
  await expect(page.getByRole('link', { name: /James Harden/ }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: /Mickey Mantle/ })).toHaveCount(0);
  await openShop(page);
  await page.getByRole('link', { name: /James Harden/ }).click();
  await expect(page.getByText('$240').first()).toBeVisible();
  const harden = new URL(page.url()).pathname;
  // They watch it, and want to hear when it costs less.
  await button(page, /^Follow James Harden/).click();
  await button(page, 'Add price alert').click();
  await page.getByLabel('Up to').fill('200');
  await button(page, 'Tell me').click();
  await expect(page.getByText('We tell you when one is for sale.', { exact: true })).toBeVisible();
  await button(page, 'Message seller').click();
  await page.getByLabel('Your message').fill('Can you hold it until two?');
  await button(page, 'Send').click();
  await expect(page).toHaveURL(/\/deals\/messages\//);
  await expect(page.locator('.message')).toHaveText(/Can you hold it until two\?/);
  const talk = new URL(page.url()).pathname;
  // And they offer something for another one, at the booth.
  await openShop(page);
  await page.getByRole('link', { name: /Bryce Young/ }).click();
  await button(page, 'Make offer').click();
  await page.getByLabel('Your offer').fill('50');
  await button(page, 'Send offer: $50').click();
  await expect(page.getByText(/^Offer sent: \$50\./)).toBeVisible();

  // The sign-in of the admin is renewed in between, and stays theirs.
  await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('session') ?? '{}') as object;
    localStorage.setItem('session', JSON.stringify({ ...session, renewAt: 0 }));
  });
  await expect
    .poll(() => sent.filter((one) => one.includes('/token?grant_type=refresh_token')).length)
    .toBeGreaterThan(0);

  // The seller answers, says yes, and sells it at the booth.
  await be(page, 'seller');
  await page.goto('/deals?tab=messages');
  await page.getByRole('link', { name: /Can you hold it until two\?/ }).click();
  await page.getByLabel(/^Message to/).fill('Yes, come to the booth.');
  await button(page, 'Send').click();
  await expect(page.locator('.message')).toHaveCount(2);
  await page.goto('/deals');
  await page.getByRole('link', { name: /Bryce Young/ }).click();
  await button(page, 'Accept $50').click();
  await expect(page.getByText(/^On hold for .+'s Test Buyer until /)).toBeVisible();
  await button(page, 'Sold for $50').click();
  await button(page, 'Yes, sold for $50').click();
  await expect(page.getByText(/^Sold to .+'s Test Buyer for \$50\.$/)).toBeVisible();
  await page.goto('/seller/money');
  await expect(page.getByRole('main')).toContainText('$12'); // it had cost $38

  // A card of their own, with a photo. It goes out before the page of the seller ends, so the buyer finds it.
  await page.goto('/sell/photo');
  const sheet = page.getByRole('dialog');
  const buffer = await pictureOf(rawCard(90, 330));
  const file = { name: 'photo.jpg', mimeType: 'image/jpeg', buffer };
  await sheet.getByLabel('Your photos').setInputFiles(file);
  await button(page, 'Looks good').click();
  await sheet.getByRole('button', { name: 'Leave it out' }).click();
  await expect(sheet).toHaveCount(0);
  await button(page, 'It is not in the list').click();
  await page.getByLabel('Sport').selectOption('Basketball');
  await page.getByLabel('Player').fill('Theo Marsh');
  await page.getByLabel('Year').fill('2023-24');
  await page.getByLabel('Brand').fill('Panini');
  await page.getByLabel('Set', { exact: true }).fill('Prizm');
  await page.getByLabel('Asking price').fill('45');
  await page.getByRole('radio', { name: /^Everyone/ }).check();
  await button(page, 'Save').click();
  await expect(page.getByText('Saved. Everyone sees it now.')).toBeVisible();
  await page.goto('/inventory');
  await expect(rowOf(page, 'Theo Marsh')).toBeVisible();
  // And one costs less from now on.
  await page.getByRole('link', { name: /James Harden/ }).click();
  await page.getByLabel('Asking price').fill('190');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

  await be(page, 'buyer');
  await openShop(page);
  const own = page.getByRole('link', { name: /Theo Marsh/ });
  await expect(own).toBeVisible();
  await own.click();
  const front = page.getByRole('img', { name: /^Front of/ });
  await expect(async () => {
    await page.reload();
    await expect(front).toBeVisible({ timeout: 3_000 });
  }).toPass(SOON); // the worker of the test world has made it
  expect(await front.getAttribute('src')).toContain('/testing/');
  // The price alert, the card that they follow, and what the seller has written.
  await expect(async () => {
    await page.goto('/news');
    // By the address too, because the neighbors have made news of the same kind (D80).
    for (const [text, address] of [
      ['We found a card on your want list', harden],
      ['A card that you follow has a new price', harden],
      ['You have a new message', talk],
    ] as const) {
      const row = page.getByRole('main').locator(`a[href="${address}"]`).filter({ hasText: text });
      await expect(row).toBeVisible({ timeout: 3_000 });
    }
  }).toPass(SOON);

  // They join the shop. Then they are on both sides, and stay a buyer until they say something else.
  await be(page, 'seller');
  await page.goto('/seller/team');
  const hint = await page.getByText(/^Your test buyer has buyer-/).innerText();
  const email = /buyer-\w+@example\.com/.exec(hint)?.[0] ?? '';
  await page.getByLabel('Their email address').fill(email);
  await button(page, 'Invite').click();
  await expect(page.getByText(`Tell them to sign up with ${email}.`)).toBeVisible();
  await be(page, 'buyer');
  await page.goto('/sell');
  await button(page, 'Join').click();
  await expect(chip(page)).toHaveText('Buyer');
  await expect(bar(page)).toContainText('Testing as a buyer');
  await be(page, 'seller');
  await expect(chip(page)).toHaveCount(0);
  await be(page, 'buyer');
  await expect(chip(page)).toHaveText('Buyer');

  const whileTesting = sent.slice();
  reachesOnlyTheTestWorld(whileTesting, world);
  for (const part of ['/object/upload/', '/object/sign/', '/token?', 'POST ', 'PATCH ']) {
    expect(whileTesting.join('\n')).toContain(part); // or nothing was looked at
  }

  // They are themselves again, and nobody real has heard of anything.
  await stop(page);
  await page.goto('/cards');
  const all = page.getByRole('searchbox').first();
  await all.fill(card.player);
  await all.press('Enter');
  await expect(page.getByText(card.player).first()).toBeVisible();
  await all.fill('Theo Marsh');
  await all.press('Enter');
  await expect(page.getByText('Theo Marsh', { exact: true })).toHaveCount(0);
  expect((await admin.ask('GET /v1/me')).id).toBe(admin.id);
  expect((await real.ask('GET /v1/notifications/count')).unread).toBe(0);
});

test('nobody has to do anything first: neighbors, offers, hearts and a want list are there (D80)', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await begin(page, 'buyer');
  const main = page.getByRole('main');
  /** The rest can come after the first page, and a page that is open does not ask again by itself. */
  const finds = (path: string, look: () => Promise<void>) =>
    expect(async () => {
      await page.goto(path);
      await look();
    }).toPass(SOON);
  const now = { timeout: 5_000 };

  await finds('/watching', async () => {
    await expect(main.getByRole('link', { name: /Booth (?:7|14|31|38)$/ })).toHaveCount(5, now);
  });
  await finds('/watching?tab=wants', async () => {
    await expect(main.getByRole('link', { name: /Tamarack.*Foil/ }).first()).toBeVisible(now);
  });
  await finds('/deals', async () => {
    await expect(main.getByText('The seller asks $240.')).toBeVisible(now);
    await expect(main.getByText('Offer sent: $75.')).toBeVisible(now);
  });
  await finds('/deals?tab=messages', async () => {
    // The same price as in the offer, because the conversation does not show that one.
    await expect(main.getByText(/^The best I can do is \$240\./)).toBeVisible(now);
  });
  await finds('/shows', async () => {
    for (const name of ['Paper Heron Cards', 'Tin Lantern Cards', 'Night Ferry Cards']) {
      // Beside the list of all booths, in what the buyer looks for too.
      await expect(main.getByText(name).first()).toBeVisible(now);
    }
  });

  // The page of a card says something to the seller: an offer, and others who have it.
  await be(page, 'seller');
  await finds('/deals', async () => {
    await expect(main.getByText(/offers \$405\./)).toBeVisible(now);
    await expect(main.getByText(/offers \$190\./)).toBeVisible(now);
  });
  await main.getByRole('link', { name: /James Harden/ }).click();
  await expect(button(page, 'Accept $190')).toBeVisible();

  // Whoever answers both and changes the person finds new ones, also with the bar.
  for (const price of ['$190', '$405']) {
    await page.goto('/deals');
    await main.getByRole('link', { name: new RegExp(`offers \\${price}\\.`) }).click();
    await button(page, 'No thanks').click();
    await expect(button(page, `Accept ${price}`)).toHaveCount(0);
  }
  await be(page, 'buyer');
  await be(page, 'seller');
  await finds('/deals', async () => {
    await expect(main.getByText(/offers \$\d+\./)).toHaveCount(2, now);
  });
});

/** What this phone keeps under names of its own, to the last letter. The sign-in and the clock may change by themselves. */
const ownThings = (page: Page) =>
  page.evaluate(async () => {
    const places = Object.entries(localStorage)
      .filter(([key]) => !/^(testing|session$|phone:ahead$)/.test(key))
      .map(([key, text]) => [key, String(text)]);
    const answer = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Not read'));
      });
    for (const name of ['copy', 'waiting']) {
      const database = await answer(indexedDB.open(name));
      for (const store of database.objectStoreNames) {
        const rows = await answer(database.transaction(store).objectStore(store).getAll());
        places.push([`${name}/${store}`, JSON.stringify(rows)]);
      }
      database.close();
    }
    return Object.fromEntries(places) as Record<string, string>;
  });

test('nothing of the one is on the phone of the other, and the own things are as they were', async ({
  people,
  world,
}) => {
  const admin = await people.addSeller({ displayName: 'Kim Quartermain', isAdmin: true });
  const [kept, sold] = [
    await people.addItem(admin, { priceCents: 7_331_331, costCents: 6_114_477 }),
    await people.addItem(admin, { priceCents: 5_252_525 }),
  ];
  const buyer = await people.addPerson();
  const { thread } = await buyer.ask('POST /v1/threads', {
    body: { itemId: kept.id, body: 'Would you take less?', clientId: crypto.randomUUID() },
  });
  const mine = [
    kept.player,
    sold.player,
    admin.sellerId,
    'Quartermain',
    '7331331',
    '73,313',
    '6114477',
    '61,144',
    'I can do 350',
  ];
  const page = await admin.open('/inventory');
  // A sale waits, because nobody at our API answers this one question.
  const isSale = (url: URL) => url.pathname.endsWith('/mark-sold');
  await page.context().route(isSale, (route) => route.abort());
  await rowOf(page, sold.player).getByRole('button', { name: /^Sold/ }).click();
  await button(page, /^Yes, sold for/).click();
  await expect(rowOf(page, sold.player)).toContainText('Sold, waiting');
  await page.goto(`/deals/messages/${thread.id}`);
  await page.getByLabel(/^Message to/).fill('I can do 350');
  // The address of this phone for news, as the browser has given it.
  await page.evaluate(
    ([id]) =>
      localStorage.setItem(
        `u:${id}:device`,
        JSON.stringify({ id: 'd', endpoint: 'https://push/one', pushKey: 'k', sentAt: 1 }),
      ),
    [admin.id],
  );
  const other = await page.context().newPage();
  await other.goto('/inventory');
  await expect(rowOf(other, kept.player)).toBeVisible();

  await page.goto('/admin');
  await expect(box(page)).toContainText(
    '1 sale is not sent yet. It goes out when you stop testing.',
  );
  await begin(page, 'buyer');
  // The other tab has followed, and shows nothing of the shop any more.
  await expect(bar(other)).toContainText('Testing as a buyer');
  await expect(other).toHaveURL('/cards');
  const before = await ownThings(page);
  expect(Object.keys(before)).toEqual(
    expect.arrayContaining([`u:${admin.id}:device`, `u:${admin.id}:me`, 'waiting/entries']),
  );
  const isInRoom = (place: string) => /^(the page|\w+ testing|testing-)/.test(place);
  const strayed = async (words: string[], from = page) =>
    (await findOnPhone(from, words)).filter(isInRoom);

  await openShop(page);
  await page.getByRole('link', { name: /James Harden/ }).click();
  await button(page, 'Message seller').click();
  await page.getByLabel('Your message').fill('Is it real?');
  await button(page, 'Send').click();
  await page.getByLabel(/^Message to/).fill('I come at a quarter to nine');
  for (const from of [page, other]) expect(await strayed(mine, from)).toEqual([]);
  expect(await strayed(['I come at a quarter to nine'])).not.toEqual([]);

  await be(page, 'seller');
  await expect(bar(other)).toContainText('Testing as a seller');
  // What a card has cost is on the phone of a seller. It is that of the example shop.
  await expect.poll(() => strayed(['"costCents":3800'])).not.toEqual([]);
  // And the card that only the shop knows. A neighbor sells the same one (D80), so its name says nothing.
  await openInventory(page);
  const own = await page.getByRole('link', { name: /Tamarack/ }).getAttribute('href');
  const secret = own?.split('/').at(-1) ?? '';
  expect(secret).toMatch(/^[\da-f-]{36}$/);
  await expect.poll(() => strayed([secret])).not.toEqual([]);
  const theirs = ['I come at a quarter to nine', 'test_buyer_'];
  for (const path of ['/inventory', '/deals', '/account', '/seller/money', '/waiting', '/news']) {
    await page.goto(path);
    await expect(title(page)).toBeVisible();
    await expect(page.locator('.shapes')).toHaveCount(0);
    const isOfDeal = path === '/deals' || path === '/news'; // the two write to each other
    expect(await strayed([...mine, ...(isOfDeal ? [] : theirs)]), path).toEqual([]);
  }
  await be(page, 'buyer');
  expect(await strayed(['"costCents"', secret, 'test_seller_', ...mine])).toEqual([]);
  expect(await ownThings(page)).toEqual(before);

  await stop(page);
  const after = await ownThings(page);
  // The page of the dashboard has asked for these again, and the sale tries to go out.
  for (const name of Object.keys(before)) {
    if (name !== 'waiting/entries') expect(after[name], name).toBe(before[name]);
  }
  await expect(bar(other)).toHaveCount(0);
  await expect(other).toHaveURL('/cards');
  const left = await page.evaluate(async () => [
    ...Object.keys(localStorage),
    ...Object.keys(sessionStorage),
    ...(await indexedDB.databases()).map(({ name }) => name ?? ''),
  ]);
  expect(left.filter((name) => name.startsWith('testing'))).toEqual([]);
  expect(await findOnPhone(page, [...theirs, 'test_seller_', 'Tamarack', 'Harden'])).toEqual([]);

  // What waited goes out in the right name, once somebody answers.
  const sales = () =>
    world.query('select item_id as id, sold_by as by from app.sales where seller_id = $1', [
      admin.sellerId,
    ]);
  expect(await sales()).toEqual([]);
  await page.context().unroute(isSale);
  await expect.poll(sales).toEqual([{ id: sold.id, by: admin.id }]);
  await page.goto(`/deals/messages/${thread.id}`);
  await expect(page.getByLabel(/^Message to/)).toHaveValue('I can do 350');
});

test('what a tester has just made goes out before they go on, and without a connection nobody waits', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await begin(page, 'seller');
  await openInventory(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  // A sale whose first try gets lost, so that it waits for the next one.
  const isSale = (url: URL) => url.pathname.endsWith('/mark-sold');
  let tries = 0;
  await page.context().route(isSale, async (route) => {
    tries += 1;
    if (tries === 1) return route.abort();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    return route.continue();
  });
  const sell = async (player: string) => {
    await rowOf(page, player).getByRole('button', { name: /^Sold/ }).click();
    await button(page, /^Yes, sold for/).click();
    await expect(rowOf(page, player)).toContainText('Sold, waiting');
  };
  await sell('Bryce Young');
  await bar(page).getByRole('button', { name: 'Be the buyer' }).click();
  await expect(bar(page).getByRole('button', { name: 'Sending.' })).toBeVisible();
  await expect(bar(page)).toContainText('Testing as a buyer');
  await openShop(page);
  await expect(page.getByRole('link', { name: /Bryce Young/ })).toHaveCount(0);

  await be(page, 'seller'); // the page of the shop has that card too
  await openInventory(page);
  await expect(rowOf(page, 'Rui Hachimura')).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await cutConnection(page);
  await sell('Rui Hachimura');
  const from = Date.now();
  await bar(page).getByRole('button', { name: 'Be the buyer' }).click();
  await expect(bar(page)).toContainText('Testing as a buyer');
  expect(Date.now() - from).toBeLessThan(5_000);
  await expect(page.getByText('No connection.', { exact: false }).first()).toBeVisible();
  // It waits in the room of the test world, for the one whose it is.
  await bar(page).getByRole('button', { name: 'Be the seller' }).click();
  await restoreConnection(page);
  await expect(page.getByText('1 waiting')).toHaveCount(0);
  await openInventory(page);
  await expect(rowOf(page, 'Rui Hachimura')).toHaveCount(0);
  await cutConnection(page);
  await bar(page).getByRole('button', { name: 'Stop testing' }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page).toHaveURL('/admin');
});

test('a link to something real is not there, and one tap opens it', async ({ people }) => {
  const { addresses } = await addEverything(people);
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await begin(page, 'seller');
  const NOT_HERE = 'It may also be something real, outside the test world.';
  const open = button(page, 'Stop testing and open it');
  const ofOthers = addresses.filter(({ path }) => path.includes('{id}') && !/admin/.test(path));
  expect(ofOthers.length).toBeGreaterThan(10);
  for (const { path, url, says = '' } of ofOthers) {
    await page.goto(url);
    await expect(page.getByText(NOT_HERE), path).toBeVisible();
    await expect(open, path).toBeVisible();
    await expect(page.getByText(says), path).toHaveCount(0);
  }

  for (const path of ['/admin', '/admin/people', '/portal', '/admin/code']) {
    await page.goto(path);
    await expect(title(page)).toHaveText('You are testing.');
    await expect(bar(page)).toBeVisible();
  }
  await check(page);

  const item = addresses.find(({ path }) => path === '/items/{id}');
  await page.goto(item?.url ?? '');
  await check(page);
  await takePicture(page, 'testing-not-here');
  await open.click();
  await expect(page.getByText(item?.says ?? '').first()).toBeVisible();
  await expect(page).toHaveURL(item?.url ?? '');
  await expect(bar(page)).toHaveCount(0);

  await page.goto('/admin');
  await begin(page, 'buyer');
  await page.goto('/portal');
  await button(page, 'Stop testing and open the dashboard').click();
  await isOneself(page);
});

test('the pages say what is different while testing', async ({ people }) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await begin(page, 'seller');
  await page.goto('/account');
  await expect(title(page)).toHaveText('Your account');
  await expect(page.getByText(/Test Shop$/)).toBeVisible();
  for (const name of [/^Sign out/, /^Buying or selling/, 'Confirm it']) {
    await expect(button(page, name)).toHaveCount(0);
  }
  await expect(page.getByText('News on this phone')).toHaveCount(0);
  await page.setViewportSize({ width: 1_200, height: 900 });
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Dealt Cards' })
    .click();
  await expect(page).toHaveURL('/cards');
  await expect(bar(page)).toContainText('Testing as a seller');
  await page.goto('/seller/tables');
  await button(page, 'QR code for my booth').click();
  await expect(
    page.getByText('Do not print this. The test shop is only in testing mode.'),
  ).toBeVisible();
  await page.goto('/account');
  await page.getByRole('main').getByRole('button', { name: 'Stop testing' }).click();
  await isOneself(page);
});

test('real news opens as oneself, whether the app is open or not', async ({ people, world }) => {
  const admin = await people.addSeller({ displayName: 'Kim Quartermain', isAdmin: true });
  const card = await people.addItem(admin);
  const customer = await people.addPerson({ displayName: 'Robin Vale' });
  // The API takes only addresses of the real services, so the phone gets on its list here.
  const phone = await askStandIn<FakePhone>(world, 'addPhone');
  await world.query(
    'insert into app.push_devices (user_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)',
    [admin.id, phone.endpoint, phone.p256dh, phone.auth],
  );
  const page = await admin.open('/admin');
  await begin(page, 'buyer');
  await customer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: card.id },
    body: { channel: 'booth', amountCents: 38_000 },
  });
  await quickExpect(async () => {
    await world.runJob('news.send');
    expect(await messagesTo(world, phone)).toHaveLength(1);
  }).toPass();
  const { navigate = '' } = (await messagesTo(world, phone))[0]?.notification ?? {};
  const isTheOffer = async () => {
    await expect(page.getByText(/^Robin Vale offers \$380/)).toBeVisible();
    await expect(page).toHaveURL(/\/deals\/offers\/[\w-]+$/);
    await expect(bar(page)).toHaveCount(0);
  };
  // Safari opens the address in the message by itself, and our service worker never hears of it.
  await page.goto(navigate);
  await isTheOffer();

  // Then nothing loads, when they are on that page already.
  await page.goto('/admin');
  await begin(page, 'buyer');
  await page.goto('/news');
  await expect(bar(page)).toBeVisible();
  const { hash } = new URL(navigate);
  await page.evaluate((address) => location.assign(address), `/news${hash}`);
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('You have a new offer');
  await expect(page).toHaveURL('/news');

  // In other browsers the service worker says it to the open app (start.spec.ts).
  await page.goto('/admin');
  await begin(page, 'buyer');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.evaluate(
    (open) => {
      navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open } }));
    },
    new URL(navigate).pathname + new URL(navigate).search,
  );
  await isTheOffer();
});

test('somebody who tests hears that real news has come, and one tap leads there', async ({
  people,
}) => {
  const admin = await people.addSeller({ isAdmin: true });
  const card = await people.addItem(admin);
  const page = await admin.open('/admin');
  await begin(page, 'seller');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  const news = bar(page).getByRole('button', { name: 'You have real news.' });
  await expect(news).toHaveCount(0);
  const customer = await people.addPerson();
  await customer.ask('POST /v1/items/{itemId}/offers', {
    path: { itemId: card.id },
    body: { channel: 'booth', amountCents: 38_000 },
  });
  // The phone makes no sound for an app that is open, because the app shows the news itself.
  await page.evaluate(() => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: 'news' }));
  });
  await expect(news).toBeVisible();
  await isBelowBar(page);
  await check(page);
  await takePicture(page, 'testing-real-news');
  await news.click();
  await expect(page).toHaveURL('/news');
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('You have a new offer');
});

test('nothing that somebody has typed and not saved is gone without a question', async ({
  people,
}) => {
  const admin = await people.addSeller({ isAdmin: true });
  const card = await people.addItem(admin);
  const question = (page: Page) =>
    page.getByRole('dialog', { name: 'You have not saved what you typed.' });
  const answer = async (page: Page, name: 'Stay' | 'Go on') => {
    await expect(question(page)).toBeVisible();
    await question(page).getByRole('button', { name, exact: true }).click();
    await expect(question(page)).toHaveCount(0);
  };
  const price = (page: Page) => page.getByLabel('Asking price');
  const page = await admin.open('/inventory');
  // Another tab, with a card of their own.
  const other = await page.context().newPage();
  await other.goto(`/inventory/${card.id}`);
  await price(other).fill('999');
  // And one that they begin to type here.
  await page.goto('/sell');
  await page.getByRole('link', { name: 'Type it in' }).click();
  await button(page, 'It is not in the list').click();
  await page.getByLabel('Player').fill('Theo Marsh');
  await page.goBack();
  await page.getByRole('link', { name: 'Your account' }).click();
  await page.getByRole('link', { name: 'Owner dashboard' }).click();

  await button(page, 'Be a buyer').click();
  await check(page);
  await takePicture(page, 'testing-not-saved');
  await answer(page, 'Stay');
  await expect(box(page)).toBeVisible();
  await expect(other.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('testing'))).toBeNull();
  await button(page, 'Be a seller').click();
  await answer(page, 'Go on');
  await isTesting(page, 'seller');

  // The other tab does not follow before they say so. It still saves in the real world.
  await expect(question(other)).toContainText('in another tab');
  await takePicture(other, 'testing-not-saved-other-tab');
  await answer(other, 'Stay');
  await expect(price(other)).toHaveValue('999');
  await expect(bar(other)).toHaveCount(0);
  await button(other, 'Save').click();
  await expect(other.getByText('Saved.', { exact: true })).toBeVisible();
  const saved = await admin.ask('GET /v1/items/{itemId}', { path: { itemId: card.id } });
  expect(saved.priceCents).toBe(99_900);
  // With nothing to lose it follows, as soon as they come back to it.
  await other.evaluate(() => dispatchEvent(new Event('pageshow')));
  await expect(bar(other)).toContainText('Testing as a seller');
  await other.close();

  // The same for the test people.
  await openInventory(page);
  await page.getByRole('link', { name: /Bryce Young/ }).click();
  await price(page).fill('123');
  await bar(page).getByRole('button', { name: 'Be the buyer' }).click();
  await answer(page, 'Stay');
  await expect(price(page)).toHaveValue('123');
  await bar(page).getByRole('button', { name: 'Stop testing' }).click();
  await answer(page, 'Stay');
  await isStillTesting(page, 'seller');
  await bar(page).getByRole('button', { name: 'Stop testing' }).click();
  await answer(page, 'Go on');
  await isOneself(page);
});

test('a test buyer who opens a shop stays a buyer until they choose', async ({ people }) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await begin(page, 'buyer');
  await page.goto('/sell');
  await button(page, 'Open my shop').click();
  await expect(chip(page)).toHaveText('Buyer');
  await expect(bar(page)).toContainText('Testing as a buyer');
  const menu = page.getByRole('navigation', { name: 'Main' });
  await expect(menu.getByRole('link', { name: 'Watching' })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Inventory' })).toHaveCount(0);
  await chip(page).click();
  await button(page, /^I sell/).click();
  await expect(menu.getByRole('link', { name: 'Inventory' })).toBeVisible();
});

test('something of the test world that is not for everybody is not called something real', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await begin(page, 'seller');
  await openInventory(page);
  const id = await page
    .getByRole('link', { name: /Tamarack/ })
    .getAttribute('href')
    .then((href) => href?.split('/').at(-1) ?? '');
  await page.goto('/seller/team');
  const hint = await page.getByText(/^Your test buyer has buyer-/).innerText();
  await page.getByLabel('Their email address').fill(/buyer-\w+@example\.com/.exec(hint)?.[0] ?? '');
  await button(page, 'Invite').click();
  await expect(page.getByText(/^Tell them to sign up with/)).toBeVisible();
  await be(page, 'buyer');
  const open = button(page, 'Stop testing and open it');
  // A card that only its shop sees.
  await page.goto(`/items/${id}`);
  await expect(page.getByText('This card is not for sale any more.')).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'All cards' })).toBeVisible();
  await expect(open).toBeVisible(); // nobody knows whether it is a real one
  // Staff see neither the team nor the money of a shop. That is the same in the real world.
  await page.goto('/sell');
  await button(page, 'Join').click();
  await expect(chip(page)).toBeVisible();
  for (const path of ['/seller/team', '/seller/money', '/cards/no/such/page']) {
    await page.goto(path);
    await expect(title(page), path).toHaveText('This is not here.');
    await expect(page.getByText('The address is wrong, or it is only for others.')).toBeVisible();
    await expect(page.getByRole('main').getByRole('link', { name: 'All cards' })).toBeVisible();
    await expect(open, path).toHaveCount(0);
  }
  await expect(page.getByText(/test world/)).toHaveCount(0);
});

test('the bar works with one tap over a large photo and over a sheet', async ({ people }) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await begin(page, 'buyer');
  await openShop(page);
  await page.getByRole('link', { name: /James Harden/ }).click();
  /** With a finger, on what is there at this place. */
  const tap = async (name: string) => {
    const place = await bar(page).locator('button', { hasText: name }).boundingBox();
    if (place === null) throw new Error('The bar has no such button');
    await page.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
  };
  await button(page, 'Add price alert').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await tap('Be the seller');
  await isTesting(page, 'seller');
  await be(page, 'buyer');
  await openShop(page);
  await page.getByRole('link', { name: /James Harden/ }).click();
  await button(page, 'Front, show it large').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await tap('Stop testing');
  await isOneself(page);
});

test('Share says that a link into the test world is only for testing', async ({ people }) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.context().addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
  });
  await begin(page, 'buyer');
  await openShop(page);
  const share = async () => {
    await button(page, 'More').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Share' }).click();
  };
  await share();
  await expect(page.getByText('The link is copied. It only opens in testing mode.')).toBeVisible();
  // The list of apps of a phone.
  await page.evaluate(() => {
    const share = async () => {
      document.title = document.querySelector('.toast')?.textContent ?? 'nothing';
    };
    Object.defineProperty(navigator, 'share', { value: share });
  });
  await expect(page.locator('.toast')).toHaveCount(0);
  await share();
  await expect(page.getByText('This link only opens in testing mode.')).toBeVisible();
});

test.describe('testing ends by itself', () => {
  const ENDED = 'Testing has ended.';
  async function hasEnded(page: Page): Promise<void> {
    await expect(page.getByText(ENDED)).toBeVisible();
    await expect(page).toHaveURL('/admin?testing=over');
    await expect(bar(page)).toHaveCount(0);
  }

  test('after 12 hours, and when the server says so', async ({ people }) => {
    const admin = await people.addAdmin();
    const page = await admin.open('/admin');
    await begin(page, 'seller');
    await page.evaluate(() => {
      const record = JSON.parse(localStorage.getItem('testing') ?? '{}') as { since: number };
      const since = record.since - 12 * 60 * 60_000;
      localStorage.setItem('testing', JSON.stringify({ ...record, since }));
    });
    await page.goto('/inventory');
    await hasEnded(page);
    await expect(box(page)).toBeVisible();
    await button(page, '7 days').click();
    await expect(page.getByText(ENDED)).toHaveCount(0);

    await begin(page, 'seller');
    await page.context().route('**/v1/testing/**', (route) =>
      route.fulfill({
        status: 403,
        headers: { 'access-control-allow-origin': new URL(page.url()).origin },
        json: { error: { code: 'testing_over', message: 'Testing has ended', requestId: 'r' } },
      }),
    );
    await page.getByRole('navigation').getByRole('link', { name: 'Booths' }).click();
    await hasEnded(page);
  });

  test('for whoever is taken off the team, and for whoever signs out elsewhere', async ({
    people,
    world,
  }) => {
    const [former, admin] = [await people.addAdmin(), await people.addAdmin()];
    const gone = await former.open('/admin');
    await begin(gone, 'buyer');
    await world.query('update app.users set is_admin = false where id = $1', [former.id]);
    // The app can lead away before the page has loaded, and then this visit counts as given up.
    await gone.goto('/watching').catch(() => {});
    await expect(gone).toHaveURL('/admin?testing=over');
    await expect(title(gone)).toHaveText('This is not here.');
    await expect(gone.getByText(ENDED)).toBeVisible();
    await expect(bar(gone)).toHaveCount(0);

    const page = await admin.open('/admin');
    await begin(page, 'buyer');
    await admin.ask('POST /v1/me/sign-out');
    await page.goto('/watching').catch(() => {});
    await expect(page).toHaveURL('/sign-in?next=%2Fadmin%3Ftesting%3Dover');
    await expect(bar(page)).toHaveCount(0);
    expect(await page.evaluate(() => Object.keys(localStorage))).not.toContain('testing');
    // They sign in again, and are themselves.
    const session = JSON.stringify(await admin.signIn());
    await page.evaluate((text) => localStorage.setItem('session', text), session);
    await page.reload();
    await hasEnded(page);
  });
});

test('a page that breaks at each start has a way out', async ({ people, errors }) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  await begin(page, 'buyer');
  await talkNonsense(page);
  await page.reload();
  await expect(title(page)).toHaveText('This page did not open.');
  await check(page);
  await takePicture(page, 'testing-broken');
  await page.unroute('**/v1/**');
  await button(page, 'Stop testing').click();
  await isOneself(page);
  expect(errors.splice(0).length).toBeGreaterThan(0);
});

/** Everything that stands at the upper edge, below the bar and not under it. */
async function isBelowBar(page: Page): Promise<void> {
  const height = (await bar(page).boundingBox())?.height ?? 0;
  expect(height).toBeGreaterThan(40);
  const top = page.locator('.top');
  await expect
    .poll(async () => {
      const row = await top.locator('.top-row').boundingBox();
      return (row?.y ?? 0) >= height - 1 && (row?.y ?? 0) <= height + 66;
    })
    .toBe(true);
}

test('the bar and the box fit on every screen, also with large letters and with the keyboard', async ({
  people,
}) => {
  const admin = await people.addAdmin();
  const page = await admin.open('/admin');
  const sizes = [
    [320, 100],
    [344, 100],
    [360, 100],
    [375, 100],
    [390, 100],
    [900, 100],
    [1_200, 100],
    [1_440, 100],
    [320, 200],
    [390, 200],
  ] as const;
  const setSize = async ([width, text]: (typeof sizes)[number]) => {
    await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
  };
  await expect(button(page, 'Be a buyer')).toBeVisible();
  for (const size of sizes) {
    await setSize(size);
    await box(page).scrollIntoViewIfNeeded();
    await check(page);
    await takePicture(page, `testing-box-${size[1]}`);
  }
  await setSize([390, 100]);
  await begin(page, 'buyer');
  for (const [who, paths] of [
    ['buyer', ['/home', '/cards', '/shows', '/account']],
    ['seller', ['/home', '/inventory', '/sell/scan', '/admin']],
  ] as const) {
    if (who === 'seller') await be(page, who);
    for (const path of paths) {
      await setSize([390, 100]);
      await page.goto(path);
      await expect(bar(page)).toBeVisible();
      await expect(page.locator('.shapes')).toHaveCount(0);
      for (const size of sizes) {
        await setSize(size);
        await isBelowBar(page);
        // One line, or two where that is not enough.
        const { height = 0 } = (await bar(page).boundingBox()) ?? {};
        const isNarrow = size[0] === 320 || size[1] === 200;
        expect(height, String(size)).toBeLessThan(isNarrow ? 130 : 50);
        await check(page);
        const name = path.slice(1).replaceAll('/', '-');
        await takePicture(page, `testing-${who}-${name}-${size[1]}`);
        await page.mouse.wheel(0, 1_000);
        await isBelowBar(page);
        await page.mouse.wheel(0, -1_000);
      }
    }
  }

  // The keyboard comes to it first.
  await setSize([390, 100]);
  await page.goto('/home');
  await isTesting(page, 'seller');
  const order: string[] = [];
  for (let step = 0; step < 2; step += 1) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => document.activeElement?.textContent ?? ''));
  }
  expect(order).toEqual(['Be the buyer', 'Stop testing']);
  await page.keyboard.press('Enter');
  await isOneself(page);
});

test.describe('on a server without a test world', () => {
  test.use({ payments: 'on' });
  test('the dashboard says it, and has no button', async ({ people }) => {
    const admin = await people.addAdmin();
    const page = await admin.open('/admin');
    await expect(box(page)).toContainText('Testing mode is not switched on yet.');
    await expect(box(page).getByRole('button')).toHaveCount(0);
  });
});
