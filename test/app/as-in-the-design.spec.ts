import type { Locator, Page, Request } from '@playwright/test';

import { addEverything, check, expect, type People, takePicture, test } from './person.ts';

// What the founder has chosen from their own design for All cards: a search on every page of a computer, "Ask me" as
// large as a price, a frame around the order, "Graded only", and black switches.

const cardSearch = (page: Page) =>
  page.getByRole('searchbox', { name: 'Search cards', exact: true });
/** The same field on the page of a show that is on. */
const showSearch = (page: Page) =>
  page.getByRole('searchbox', { name: 'Find a booth, shop or card', exact: true });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' });

async function resize(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
}
async function largeText(page: Page, percent: number): Promise<void> {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
  }, percent);
}
async function isThere(page: Page): Promise<void> {
  await expect(heading(page)).toHaveCount(1);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.shapes')).toHaveCount(0);
}

/** The camera fills these, or somebody goes through them step by step. */
const WITHOUT = ['/look-up', '/sell/scan', '/sell/type', '/sell/photo', '/collection/new'];
/** The door for our own team stands alone, as the waitlist does: nobody is in the app yet. */
const DOOR = '/portal';

for (const phone of ['visitor', 'buyer', 'owner', 'admin'] as const) {
  test(`every page of a computer has the search for cards in the same place: ${phone}`, async ({
    people,
    page: visitor,
  }) => {
    test.setTimeout(240_000);
    const { addresses, people: known } = await addEverything(people);
    const page = phone === 'visitor' ? visitor : await known[phone].open('/health');
    const SIZES = [900, 1_200, 1_440, 1_920];
    const places = async (search = cardSearch(page)) => {
      const all = [];
      for (const width of SIZES) {
        await resize(page, width);
        await expect(search).toBeVisible();
        all.push(await search.boundingBox());
      }
      return all;
    };
    await page.goto('/cards');
    await isThere(page);
    const wanted = await places();
    expect(wanted).not.toContain(null);
    for (const { path, url } of addresses.filter((one) => one.phone === phone)) {
      await test.step(path, async () => {
        await resize(page, 1_200);
        await page.goto(url);
        await isThere(page);
        if (path === DOOR) {
          await expect(menu(page).or(cardSearch(page))).toHaveCount(0);
          return;
        }
        await expect(menu(page)).toBeVisible();
        if (WITHOUT.includes(path)) {
          await expect(cardSearch(page)).toHaveCount(0);
          return;
        }
        // The same field finds booths and shops too on the page of a show that is on (D79). When another test has one at the
        // same time, the page asks at which one somebody is, and has the search for cards.
        const isAsking = (await page.locator('.show-which').count()) > 0;
        const isShow = ['/shows', '/shows/{id}'].includes(path) && !isAsking;
        expect(await places(isShow ? showSearch(page) : cardSearch(page)), path).toEqual(wanted);
        // Whoever cannot see them needs a name of its own for each.
        const names = await page
          .getByRole('searchbox')
          .evaluateAll((all) =>
            all.map((one) => one.ariaLabel ?? (one as HTMLInputElement).labels?.[0]?.textContent),
          );
        expect(new Set(names).size, path).toBe(names.length);
        await resize(page, 899);
        // A phone has it only where somebody looks for cards: on All cards, on Home, and before they are at a show.
        const hasSearch = ['/cards', '/home'].includes(path) || isAsking;
        await expect(cardSearch(page)).toHaveCount(hasSearch ? 1 : 0);
      });
    }
  });
}

test('the search on another page opens All cards with these words, and asks nothing before', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const { player } = await people.addItem(seller);
  const page = await (await people.addPerson()).open('/health');
  await resize(page, 1_200);
  await page.goto('/deals');
  await isThere(page);
  const asked: string[] = [];
  page.on('request', (request: Request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname === '/v1/listings') asked.push(search);
  });
  await cardSearch(page).pressSequentially(player, { delay: 20 });
  await page.waitForTimeout(1_000); // longer than any pause after typing
  expect(asked).toEqual([]);
  await expect(page).toHaveURL(/\/deals$/);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/cards?${new URLSearchParams({ q: player })}`);
  await expect(page.getByRole('link', { name: player })).toBeVisible();
  await expect(cardSearch(page)).toHaveValue(player);
  expect(asked).toHaveLength(1);

  // Back again, and without any word it leads to all of them.
  await page.goBack();
  await expect(heading(page)).toHaveText('Deals');
  await expect(cardSearch(page)).toHaveValue('');
  await cardSearch(page).press('Enter');
  await expect(page).toHaveURL(/\/cards$/);
});

test('the inventory has two searches, and nobody takes one for the other', async ({ people }) => {
  const seller = await people.addSeller();
  const [one, other] = [await people.addItem(seller), await people.addItem(seller)];
  const page = await seller.open('/inventory');
  await isThere(page);
  const own = page.getByRole('searchbox', { name: 'Search your cards' });
  // On a phone there is only that of the own cards, as before.
  await expect(page.getByRole('searchbox')).toHaveCount(1);
  await expect(own).toBeVisible();
  await expect(page.locator('h1.title')).toHaveCount(0);

  for (const width of [900, 1_200, 1_440]) {
    await resize(page, width);
    await expect(cardSearch(page)).toHaveAttribute('placeholder', /^Search all cards/);
    await expect(own).toHaveAttribute('placeholder', 'Search your cards');
    // The name of the page stands beside its own field, and below the other one.
    await expect(page.locator('h1.title')).toHaveText('Inventory');
    const [all, title, below] = await Promise.all(
      [cardSearch(page), heading(page), own].map((what) => what.boundingBox()),
    );
    if (!all || !title || !below) throw new Error('One of them has gone');
    expect(title.y).toBeGreaterThanOrEqual(all.y + all.height);
    expect(below.y).toBeGreaterThanOrEqual(all.y + all.height);
    expect(below.x).toBeGreaterThanOrEqual(title.x + 60);
    await check(page);
    await takePicture(page, 'design-inventory');
  }

  await own.fill(other.player);
  const row = (player: string) => page.locator('.rows b', { hasText: player });
  await expect(row(one.player)).toBeHidden();
  await expect(row(other.player)).toBeVisible();
  await own.press('Enter');
  await expect(page).toHaveURL(/\/inventory$/);
  await cardSearch(page).fill(one.player);
  await expect(row(other.player)).toBeVisible(); // the own list stays as it is
  await cardSearch(page).press('Enter');
  await expect(page).toHaveURL(/\/cards\?q=/);
  await expect(page.getByRole('link', { name: one.player })).toBeVisible();
});

test('the keys reach the search first, and then what the page has', async ({ people }) => {
  const seller = await people.addSeller();
  const { player } = await people.addItem(seller);
  const page = await seller.open('/health');
  await resize(page, 1_200);
  await page.goto('/cards');
  await page.getByRole('link', { name: player }).click();
  await expect(page.getByText('Certificate number')).toBeVisible();
  // A new page begins at its heading, below the search.
  await expect(heading(page)).toBeFocused();
  await cardSearch(page).focus();
  for (const name of ['Look up a slab', /^News/, 'Your account', 'Back']) {
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAccessibleName(name);
  }
  // Further down the page keeps its own line in view, as before, and nothing covers it.
  await page.evaluate(() => scrollTo(0, 200));
  await expect(cardSearch(page)).not.toBeInViewport();
  await expect(page.getByRole('button', { name: 'Back' })).toBeInViewport({ ratio: 1 });
});

test('whoever is locked out has no menu, and no search either', async ({ people, world }) => {
  const person = await people.addPerson();
  await world.query("update app.users set status = 'suspended' where id = $1", [person.id]);
  const page = await person.open('/deals');
  await expect(heading(page)).toHaveText('Messages from us');
  await resize(page, 1_200);
  await expect(menu(page)).toHaveCount(0);
  await expect(page.getByRole('searchbox')).toHaveCount(0);
});

test('the search works on a page of the web server before the app is there', async ({
  browser,
  people,
  world,
}) => {
  const showId = await people.addShow();
  const context = await browser.newContext({
    baseURL: world.appUrl,
    javaScriptEnabled: false,
    viewport: { width: 1_200, height: 900 },
  });
  const page = await context.newPage();
  // While a show is on it finds what is there (D79).
  await page.goto(`/shows/${showId}`);
  await showSearch(page).fill('Marcus Vale');
  await showSearch(page).press('Enter');
  await expect(page).toHaveURL(`/cards?q=Marcus+Vale&showId=${showId}`);
  await context.close();
});

/** Holds back what the page asks for, until open(). */
async function hold(page: Page, isHeld: (url: URL) => boolean): Promise<{ open: () => void }> {
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(isHeld, async (route) => {
    await promise;
    await route.continue();
  });
  return { open: resolve };
}

test('what somebody types while a page still loads stays in the search', async ({ people }) => {
  test.setTimeout(120_000);
  const { addresses, people: known } = await addEverything(people);
  // Each of these has another frame when its answer is there.
  for (const [path, list] of [
    ['/deals/messages/{id}', '/deals?tab=messages'],
    ['/deals/offers/{id}', '/deals'],
    ['/deals/sales/{id}', '/deals?tab=purchases'],
    ['/collection/{id}', '/collection'],
  ] as const) {
    await test.step(path, async () => {
      const { url = '', says = '' } = addresses.find((one) => one.path === path) ?? {};
      const page = await known.buyer.open('/health');
      await resize(page, 1_200);
      const open = async () => {
        await page.goto(list);
        await isThere(page);
        const { pathname } = new URL(url, page.url());
        const { open: answer } = await hold(
          page,
          (one) => one.pathname.startsWith('/v1/') && !/^\/v1\/(?:me|settings)$/.test(one.pathname),
        );
        // What is typed on the page before is not for this one, which begins at its heading.
        await cardSearch(page).fill('Theo');
        await page.locator(`main a[href="${pathname}"]`).click();
        await expect(page).toHaveURL(url);
        await expect(page.locator('.shapes')).toBeVisible();
        await expect(cardSearch(page)).toHaveValue('');
        await expect(heading(page)).toBeFocused();
        await cardSearch(page).click();
        await page.keyboard.type('Marcus');
        return answer;
      };

      let answer = await open();
      answer();
      await expect(page.locator('main').getByText(says).first()).toBeVisible();
      await expect(cardSearch(page)).toBeFocused();
      await page.keyboard.type(' Vale');
      await expect(cardSearch(page)).toHaveValue('Marcus Vale');
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL('/cards?q=Marcus+Vale');
      await expect(heading(page)).toHaveText('All cards');
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.goBack();
      await expect(page.locator('main').getByText(says).first()).toBeVisible();
      await expect(cardSearch(page)).toHaveValue('');

      // The words stay as well when the keys are somewhere else by then.
      answer = await open();
      await page.keyboard.press('Tab');
      answer();
      await expect(page.locator('main').getByText(says).first()).toBeVisible();
      await expect(cardSearch(page)).toHaveValue('Marcus');
      await expect(cardSearch(page)).not.toBeFocused();
      await page.context().close();
    });
  }
});

test('what somebody types before the app is there stays in the search', async ({
  people,
  page,
}) => {
  const showId = await people.addShow();
  await resize(page, 1_200);
  const { open } = await hold(page, ({ pathname }) => /^\/_next\/.*\.js$/.test(pathname));
  await page.goto(`/shows/${showId}`, { waitUntil: 'commit' });
  await showSearch(page).click();
  await page.keyboard.type('Marcus');
  open();
  await expect(page.locator('.new-version')).toHaveCount(0); // the web server has words there
  await expect(showSearch(page)).toBeFocused();
  await page.keyboard.type(' Vale');
  await expect(showSearch(page)).toHaveValue('Marcus Vale');
  await expect(page.getByText('No shop with “Marcus Vale” here.')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/cards?q=Marcus+Vale&showId=${showId}`);
});

test('the bell above a page that still loads asks for the news once', async ({ people }) => {
  test.setTimeout(120_000);
  const { addresses, people: known } = await addEverything(people);
  for (const [path, who] of [
    ['/inventory/{id}', 'owner'],
    ['/collection/{id}', 'buyer'],
  ] as const) {
    const { url = '', says = '' } = addresses.find((one) => one.path === path) ?? {};
    const page = await known[who].open('/health');
    await resize(page, 1_200);
    let asked = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/v1/notifications/count') asked += 1;
    });
    // On a slow connection the page has another frame by then.
    await page.route('**/v1/notifications/count', async (route) => {
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.fulfill({ response, json: { unread: 2, isMore: false } });
    });
    for (let load = 1; load <= 4; load += 1) {
      asked = 0;
      await page.goto(url);
      await expect(page.getByText(says).first()).toBeVisible();
      await expect(page.getByRole('link', { name: 'News, 2 new' })).toBeVisible();
      await isThere(page);
      expect(asked, `${path}, load ${load}`).toBe(1);
    }
    await page.context().close();
  }
});

const sizeOf = (what: Locator) => what.evaluate((one) => getComputedStyle(one).fontSize);

/** One with a price, one without, and one that is not for sale yet. */
async function addThree(people: People) {
  const seller = await people.addSeller({ table: '214' });
  const amount = await people.addItem(seller, { hasPhoto: true });
  const ask = await people.addItem(seller, { priceCents: null, hasPhoto: true });
  const soon = await people.addItem(seller, { visibility: 'teaser', hasPhoto: true });
  return { seller, amount, ask, soon, list: `/cards?seller=${seller.handle}` };
}

test('"Ask me" is as large as a price, and "Coming soon" is not', async ({ people, page }) => {
  const { seller, amount, ask, soon, list } = await addThree(people);
  const [price, words, later] = ['$420', 'Ask me', 'Coming soon'].map((text) =>
    page.locator('.tile').getByText(text, { exact: true }),
  );
  if (!price || !words || !later) throw new Error('One is missing');
  await page.goto(list);
  await expect(page.locator('.tile')).toHaveCount(3);
  for (const width of [390, 1_200, 1_440]) {
    await resize(page, width);
    await expect(price).toHaveCSS('font-size', '22px');
    await expect(words).toHaveCSS('font-size', '22px');
    await expect(later).toHaveCSS('font-size', '16px');
    await takePicture(page, 'design-cards');
  }
  // In one line and clear of the heart, also with letters twice as large.
  for (const [width, text] of [
    [320, 100],
    [320, 200],
    [390, 200],
    [1_200, 200],
  ] as const) {
    await resize(page, width);
    await largeText(page, text);
    const { lines, isClear } = await words.evaluate((one) => {
      const range = document.createRange();
      range.selectNodeContents(one);
      const box = range.getBoundingClientRect();
      const heart = one.closest('.tile')?.querySelector('.heart span')?.getBoundingClientRect();
      if (heart === undefined) throw new Error('No heart');
      return {
        lines: range.getClientRects().length,
        isClear: box.right <= heart.left || box.bottom <= heart.top,
      };
    });
    expect({ lines, isClear }, `${width} px, ${text}%`).toEqual({ lines: 1, isClear: true });
    await check(page);
    await takePicture(page, `design-cards-${text}`);
  }
  // On the page of a card the three are as they were.
  for (const [{ id }, text] of [
    [amount, '$420'],
    [ask, 'Ask me'],
    [soon, 'Coming soon'],
  ] as const) {
    await page.goto(`/items/${id}`);
    await resize(page, 390);
    await expect(page.locator('.price-page')).toHaveText(text);
    await expect(page.locator('.price-page')).toHaveCSS('font-size', '44px');
  }
  // In a list of lines both have the size of that list.
  const shop = await seller.open('/inventory');
  await expect(shop.getByText('Ask me')).toBeVisible();
  expect(await sizeOf(shop.getByText('Ask me'))).toBe(await sizeOf(shop.getByText('$420').first()));
});

test('the order of the cards is only words with an arrow', async ({ people, page }) => {
  const { list } = await addThree(people);
  await page.goto(list);
  const order = page.getByLabel('Sort');
  await expect(order).toBeVisible();
  const lookOf = (what: Locator) =>
    what.evaluate((one) => {
      const { borderTopColor, backgroundColor, fontSize } = getComputedStyle(one);
      return { borderTopColor, backgroundColor, fontSize };
    });
  for (const width of [390, 1_200, 1_440]) {
    await resize(page, width);
    expect((await order.boundingBox())?.height, `${width} px`).toBe(44);
    // At the right end of its line, in line with the cards.
    const edges = await page.evaluate(() =>
      ['select[id]', '.grid'].map(
        (one) => document.querySelector(`.line ${one}, ${one}.grid`)?.getBoundingClientRect().right,
      ),
    );
    expect(edges[0], `${width} px`).toBeCloseTo(edges[1] ?? 0, 0);
  }
  // Without the border that a field of the form beside the cards has. In high contrast both have one.
  const sport = page.getByRole('region', { name: 'Filters' }).getByLabel('Sport');
  const field = await lookOf(sport);
  expect(await lookOf(order)).toEqual({ ...field, borderTopColor: 'rgba(0, 0, 0, 0)' });
  expect(field).toMatchObject({ borderTopColor: 'rgb(118, 128, 159)', fontSize: '16px' });
  await page.emulateMedia({ forcedColors: 'active' });
  expect((await lookOf(order)).borderTopColor).not.toBe((await lookOf(order)).backgroundColor);
  await page.emulateMedia({ forcedColors: 'none' });
  for (const [width, text] of [
    [320, 100],
    [320, 200],
    [1_200, 200],
  ] as const) {
    await resize(page, width);
    await largeText(page, text);
    await check(page);
    // Its longest words are in view as a whole.
    await order.selectOption('Recommended');
    const { width: wide = 0 } = (await order.boundingBox()) ?? {};
    const needs = await order.evaluate((one) => {
      const line = document.createElement('span');
      line.style.font = getComputedStyle(one).font;
      line.style.position = 'absolute';
      line.textContent = 'Recommended';
      document.body.append(line);
      const { width: letters } = line.getBoundingClientRect();
      line.remove();
      return letters;
    });
    expect(wide, `${width} px, ${text}%`).toBeGreaterThan(needs + 20); // the arrow
  }
  await order.selectOption('Lowest price');
  await expect(page).toHaveURL(/sort=price_low/);
});

test('the filter for slabs says "Graded only", on a phone and on a computer', async ({
  people,
  page,
}) => {
  const { list } = await addThree(people);
  await page.goto(list);
  const quick = page.getByRole('button', { name: 'Graded only', exact: true });
  await quick.click();
  await expect(quick).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/graded=true/);
  await resize(page, 1_200);
  await expect(page.getByRole('switch', { name: 'Graded only', exact: true })).toBeChecked();
  await expect(page.getByText('Graded', { exact: true })).toHaveCount(0);
});

test('a switch that is on is blue, and its knob has moved', async ({ people, page }) => {
  const { list } = await addThree(people);
  await resize(page, 1_200);
  await page.goto(list);
  const one = page.getByRole('switch', { name: 'Rookies' });
  const other = page.getByRole('switch', { name: 'Autographs' });
  const look = (what: Locator) =>
    what.evaluate((input) => {
      const knob = getComputedStyle(input, '::before');
      const { backgroundColor, borderTopColor } = getComputedStyle(input);
      return {
        color: backgroundColor,
        frame: borderTopColor,
        knob: knob.backgroundColor,
        moved: knob.transform === 'none' ? 0 : new DOMMatrix(knob.transform).e,
      };
    });
  await expect(one).toBeVisible();
  const off = await look(one);
  expect(off).toMatchObject({ color: 'rgb(118, 128, 159)', moved: 0 });
  await one.click();
  await expect(one).toBeChecked();
  await expect.poll(async () => (await look(one)).moved).toBe(20);
  expect(await look(one)).toMatchObject({ color: 'rgb(29, 78, 216)', knob: 'rgb(255, 255, 255)' });
  await takePicture(page, 'design-switch');

  // In high contrast the colours are those of the computer. The frame and the knob are still there, on and off.
  await page.emulateMedia({ forcedColors: 'active' });
  const page0 = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  for (const what of [one, other]) {
    const seen = await look(what);
    expect(seen.frame).not.toBe(page0);
    expect(seen.knob).not.toBe(seen.color);
    expect(seen.knob).not.toBe('rgba(0, 0, 0, 0)');
  }
  expect((await look(one)).color).not.toBe((await look(other)).color);
  expect((await look(one)).moved).toBe(20);
  expect((await look(other)).moved).toBe(0);
  await takePicture(page, 'design-switch-contrast');
});

test('what is chosen has a line and not only a colour, also in high contrast', async ({
  people,
}) => {
  const buyer = await people.addPerson();
  const page = await buyer.open('/watching');
  await isThere(page);
  const lineAt = (what: Locator, side: '::before' | '::after') =>
    what.evaluate((one, name) => {
      const { content, borderTopWidth, borderLeftWidth, borderTopColor } = getComputedStyle(
        one,
        name,
      );
      const thick = Math.max(Number.parseFloat(borderTopWidth), Number.parseFloat(borderLeftWidth));
      return content === 'none' ? 0 : borderTopColor === 'rgba(0, 0, 0, 0)' ? 0 : thick;
    }, side);
  const word = (name: string) => page.getByRole('group').getByRole('link', { name, exact: true });
  const tab = (name: string) => menu(page).getByRole('link', { name, exact: true });
  for (const forcedColors of ['none', 'active'] as const) {
    await page.emulateMedia({ forcedColors });
    for (const width of [390, 1_200]) {
      await resize(page, width);
      expect(await lineAt(tab('Watching'), '::before'), `${width} px`).toBe(3);
      expect(await lineAt(tab('Collection'), '::before'), `${width} px`).toBe(0);
      expect(await lineAt(word('Cards'), '::after'), `${width} px`).toBe(3);
      expect(await lineAt(word('Sellers'), '::after'), `${width} px`).toBe(0);
    }
  }
});

test('the name of a seller is blue, and a finger hits it in all of its height', async ({
  people,
  page,
}) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const card = await people.addItem(seller);
  await page.goto(`/items/${card.id}`);
  const name = page.getByRole('link', { name: 'Northside Cards', exact: true });
  await expect(name).toHaveCSS('color', 'rgb(29, 78, 216)');
  await name.scrollIntoViewIfNeeded();
  const height = await name.evaluate((one) => {
    const { x, y, width, height: all } = one.getBoundingClientRect();
    let hit = 0;
    for (let at = 0.5; at < all; at += 1)
      if (document.elementFromPoint(x + width / 2, y + at) === one) hit += 1;
    return hit;
  });
  expect(height).toBeGreaterThanOrEqual(44);
});

test('on a tablet the text begins at the margin, below the title', async ({ people }) => {
  const seller = await people.addSeller();
  const page = await seller.open('/account');
  for (const path of ['/account', '/sell', '/inventory', '/deals', '/seller/money']) {
    await page.goto(path);
    await isThere(page);
    for (const width of [600, 820]) {
      await resize(page, width);
      const box = await page.locator('main .narrow').first().boundingBox();
      expect(box?.x, `${path} at ${width}`).toBe(16);
    }
  }
});
