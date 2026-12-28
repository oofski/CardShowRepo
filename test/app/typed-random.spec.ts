import type { Locator, Page } from '@playwright/test';

import { throwDice } from './dice.ts';
import { expect, type Item, type People, test } from './person.ts';

/**
 * Sellers type, choose another card, save, take down, leave the page and come back in any order. Answers come late, get
 * lost or never get there, and a colleague changes the same card. In the end the page shows what the seller wanted last,
 * it says so when the API has something else, and it blames nobody who has done nothing.
 *
 *   RANDOM_SEED=7 npx playwright test test/app/typed-random.spec.ts      the same dice again, from this one on
 *   RANDOM_TIMES=10 npx playwright test test/app/typed-random.spec.ts    ten times as many sellers
 */
const SEED = Number(process.env['RANDOM_SEED'] ?? 1);
const SELLERS = 8 * Number(process.env['RANDOM_TIMES'] ?? 1);
const STEPS = 16;
const LANES = 2;
test.describe.configure({ mode: 'parallel' });

const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });

async function play(
  people: People,
  others: readonly Item[],
  seed: number,
  say: (what: string) => void,
): Promise<void> {
  const seller = await people.addSeller();
  const staff = await people.addStaff(seller);
  const card = await people.addItem(seller);
  const path = { itemId: card.id };
  const get = () => seller.ask('GET /v1/items/{itemId}', { path });
  const page = await seller.open('/inventory');
  page.setDefaultTimeout(15_000);
  const random = throwDice(seed);
  const pick = <T>(...all: [T, ...T[]]): T => all[Math.floor(random() * all.length)] ?? all[0];

  // What did not work is said over the page where they are by then. One message can follow the other.
  const read = async (one: Locator) => {
    say('reads that it did not work');
    await one.click();
  };
  await page.addLocatorHandler(button(page, 'All right'), read, { noWaitAfter: true });
  let onTheWay = 0;
  let late: (() => void)[] = [];
  const answer = () => {
    for (const go of late) go();
    late = [];
  };
  let isCalm = false;
  let hasReception = true;
  await page.route(`**/v1/items/${card.id}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const luck = isCalm ? 'good' : pick('good', 'late', 'late', 'lost', 'gone', 'never there');
    say(`(${luck})`);
    onTheWay += 1;
    if (luck === 'late') await new Promise<void>((resolve) => late.push(resolve));
    if (luck === 'lost' || luck === 'gone') await route.fetch();
    if (luck === 'gone') {
      hasReception = false; // so the app cannot repair it by itself
      await page.context().setOffline(true);
    }
    if (luck === 'good' || luck === 'late') await route.fulfill({ response: await route.fetch() });
    else await route.abort('connectionreset');
    onTheWay -= 1;
    return undefined;
  });
  const findReception = async () => {
    hasReception = true;
    await page.context().setOffline(false);
    await page.waitForTimeout(300);
  };

  const isAlone = random() < 0.7;
  const wanted = { price: '420', name: card.player };
  let hasColleague = false;
  const isOpen = async () => (await heading(page).innerText()) === 'My card';
  const open = async () => {
    await page.locator(`a[href="/inventory/${card.id}"]`).click();
    await expect(heading(page)).toHaveText('My card');
  };
  const leave = async () => {
    await button(page, 'Back').click();
    await expect(heading(page)).toHaveText('Inventory');
  };
  const colleague = async () => {
    hasColleague = true;
    const { version } = await get();
    const serial = `${1 + Math.floor(random() * 90)}/99`;
    await staff.ask('PATCH /v1/items/{itemId}', { path, body: { version, serial } });
  };
  const steps = {
    price: async () => {
      wanted.price = pick('420', '395', '380');
      await page.getByLabel('Asking price').fill(wanted.price);
    },
    choose: async () => {
      if (!hasReception || !(await button(page, 'It is another one').isVisible())) return;
      const next = pick(others[0], ...others.slice(1))?.player ?? wanted.name;
      await button(page, 'It is another one').click();
      await page.getByRole('searchbox').fill(next);
      await page.getByRole('searchbox').press('Enter');
      const found = button(page, new RegExp(next));
      // "Save" can lose the reception in the middle of the search.
      await expect.poll(async () => !hasReception || (await found.isVisible())).toBe(true);
      if (await found.isVisible()) {
        await found.click();
        wanted.name = next;
      } else await button(page, 'Leave it as it was').click();
    },
    save: async () => {
      const save = button(page, 'Save');
      // It can go in this moment, with an answer or with the reception.
      if (await save.isVisible()) await save.click({ timeout: 2_000 }).catch(() => {});
      // Or it has become "Sold" by then, which only asks.
      const sold = page.getByRole('dialog', { name: 'Sold', exact: true });
      if (await sold.isVisible()) await button(sold, 'No').click();
      await page.waitForTimeout(150);
    },
    'take down': async () => {
      await button(page, 'More').click();
      const menu = page.getByRole('dialog', { name: 'More' });
      const down = menu.getByRole('button', { name: 'Take it down' });
      // It is not there for a card that is down already, and an earlier answer can come at any time.
      if (await down.isVisible()) await down.click({ timeout: 2_000 }).catch(() => {});
      if (await menu.isVisible()) await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    },
    leave,
    open,
    answer: async () => {
      answer();
      await page.waitForTimeout(300);
    },
    colleague,
    'find reception': findReception,
  };
  for (let step = 0; step < STEPS; step += 1) {
    const what = pick<keyof typeof steps>(
      'answer',
      ...((await isOpen())
        ? (['price', 'price', 'price', 'choose', 'save', 'save', 'take down', 'leave'] as const)
        : (['open', 'open', 'open'] as const)),
      ...(hasReception ? [] : (['find reception', 'find reception'] as const)),
      ...(isAlone ? [] : (['colleague'] as const)),
    );
    say(what);
    await steps[what]();
  }

  // Everything has its answer. The app tries again by itself for some seconds.
  isCalm = true;
  await findReception();
  await expect
    .poll(
      async () => {
        answer();
        await page.waitForTimeout(1_500);
        return onTheWay;
      },
      { timeout: 20_000 },
    )
    .toBe(0);
  const blame = page.getByText('Somebody on your team changed this');
  const look = async () => {
    if (!(await isOpen())) await open();
    await expect(page.locator('.bar [aria-busy="true"]')).toHaveCount(0);
    await expect(button(page, /^Photos/)).toBeVisible(); // the API has said how the card is
    await page.waitForLoadState('networkidle');
    return {
      price: await page.getByLabel('Asking price').inputValue(),
      isNamed: await page.getByRole('main').getByText(wanted.name).first().isVisible(),
      isLive: await page.getByRole('radio', { name: /^Everyone, for sale now/ }).isChecked(),
      isChosen: await button(page, 'Not this one').isVisible(),
      hasSave: await button(page, 'Save').isVisible(),
    };
  };
  let shown = await look();
  await expect(async () => {
    shown = await look();
    const { priceCents, card: named, visibility } = await get();
    const isSame =
      priceCents === Number(wanted.price) * 100 &&
      named?.player === wanted.name &&
      (visibility === 'live') === shown.isLive;
    // Whoever chooses the card that it is already can save that, too.
    const hasSave = !isSame || shown.isChosen;
    expect(shown).toMatchObject({ price: wanted.price, isNamed: true, hasSave });
  }).toPass({ timeout: 15_000 });
  if (!hasColleague) await expect(blame).toHaveCount(0);
  await leave();
  await open();
  expect(await look()).toEqual(shown);

  // With "Save" the API has it. After a colleague was quicker they look at it once and save again.
  for (let taps = 0; taps < 2 && (await button(page, 'Save').isVisible()); taps += 1) {
    await button(page, 'Save').click();
    await expect(page.locator('.bar [aria-busy="true"]')).toHaveCount(0);
  }
  await expect(button(page, 'Sold')).toBeVisible();
  const saved = { priceCents: Number(wanted.price) * 100, card: { player: wanted.name } };
  expect(await get()).toMatchObject(saved);
  await page.unrouteAll({ behavior: 'wait' });
  await page.context().close();
}

for (let lane = 0; lane < LANES; lane += 1)
  test(`whatever a seller does on the page of a card, it ends as they wanted it (${lane + 1})`, async ({
    people,
  }) => {
    test.setTimeout(60_000 * SELLERS);
    const shop = await people.addSeller();
    const others = [await people.addItem(shop), await people.addItem(shop)];
    for (let seed = SEED + lane; seed < SEED + SELLERS; seed += LANES) {
      const story: string[] = [];
      await play(people, others, seed, (what) => story.push(what)).catch((error: unknown) => {
        const why = error instanceof Error ? error.message : String(error);
        throw new Error(`RANDOM_SEED=${seed}: ${story.join(', ')}\n${why}`, { cause: error });
      });
    }
  });
