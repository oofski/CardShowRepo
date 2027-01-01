import type { Page } from '@playwright/test';

import { check, expect as hasty, type Person, takePicture, test } from './person.ts';
import { keepOn, saleOf } from '../../apps/web/test/stock-waiting.ts';

// How the inventory, Sell and Team look on a phone and on a computer. What they do is in stock.spec.ts, capture.spec.ts
// and shop.spec.ts.
test.describe.configure({ mode: 'parallel', timeout: 120_000 });
/** A page asks several things one after the other before it shows something. */
const expect = hasty.configure({ timeout: 15_000 });

const COST = 87_654_321;
const main = (page: Page) => page.getByRole('main');
const rowOf = (page: Page, text: string) =>
  main(page).getByRole('listitem').filter({ hasText: text });
const unsold = (page: Page) => main(page).getByText(/^Unsold cards/);
const addItem = (page: Page) => main(page).getByRole('link', { name: 'Add item' });

async function look(page: Page, width: number, percent = 100): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
    scrollTo(0, 0);
  }, percent);
}
async function boxOf(one: ReturnType<Page['locator']>) {
  const box = await one.boundingBox();
  if (box === null) throw new Error('It is not on the page');
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}
/** Texts whose letters end outside of the box that they stand in, or outside of the window. */
const cutOff = (page: Page) =>
  main(page).evaluate((all) =>
    Array.from(all.querySelectorAll<HTMLElement>('p, b, a, button, li, h2, span'))
      .filter((one) => {
        if (one.closest('.sr') || getComputedStyle(one).display === 'inline') return false;
        // The ground around a card is cut off on purpose, see cut-cards.spec.ts.
        if (one.matches('.cut')) return false;
        const { left, right } = one.getBoundingClientRect();
        const isWide = one.scrollWidth > one.clientWidth + 1 && one.clientWidth > 0;
        return isWide || left < 0 || right > document.documentElement.clientWidth + 1;
      })
      .map((one) => one.outerHTML.slice(0, 160)),
  );

/** Cards with a short, a long, a very long and no price, a long name, and one that nobody sees yet. */
async function addCards(people: { addItem: AddItem }, seller: Person) {
  const [short, long, asked, hidden] = [
    await people.addItem(seller, { hasPhoto: true, costCents: COST }),
    await people.addItem(seller, {
      player: 'Alexandros Papadopoulos-Montgomery Jr.',
      priceCents: 128_999_950,
    }),
    await people.addItem(seller, { priceCents: null }),
    await people.addItem(seller, { visibility: 'private', priceCents: 12_500_050 }),
  ];
  return { short, long, asked, hidden };
}
type AddItem = (
  seller: Person,
  values?: {
    player?: string;
    visibility?: 'private' | 'live';
    hasPhoto?: boolean;
    priceCents?: number | null;
    costCents?: number;
  },
) => Promise<{ id: string; player: string }>;

test('above the list stand the number of unsold cards, very large, and a way to the next card', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: '214' });
  const { short, hidden } = await addCards(people, seller);
  const page = await seller.open('/health');
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  await page.goto('/inventory');
  await expect(unsold(page)).toHaveText('Unsold cards 4');
  const letters = await unsold(page)
    .getByText('4', { exact: true })
    .evaluate((one) => Number.parseFloat(getComputedStyle(one).fontSize));
  expect(letters).toBeGreaterThanOrEqual(40);
  await expect(main(page).getByText('3 of 50 cards published')).toBeVisible();
  await expect(main(page).getByText(/^As of \d+:\d\d [AP]M$/)).toBeVisible();

  // A buyer often sees the screen: neither what a card has cost nor the profit stands on the page, and it does not ask for
  // the reports. The phone of the owner knows the costs, see KEEPS_COST in copy.ts, and says them on the page of a card.
  expect(await page.content()).not.toMatch(/876,?543|87654321|\bcost\b|profit/i);
  expect(asked.filter((path) => /pnl|expenses/.test(path))).toEqual([]);

  // A search or a filter changes the list, and not how many there are.
  await page.getByRole('searchbox').fill(short.player);
  await expect(rowOf(page, hidden.player)).toBeHidden();
  await expect(unsold(page)).toHaveText('Unsold cards 4');
  await page.getByRole('searchbox').fill('');

  // One that is sold on this phone is not unsold, also before we know of it.
  await expect(rowOf(page, hidden.player)).toBeVisible();
  await page.context().setOffline(true);
  await keepOn(page, [saleOf(seller, { itemId: short.id }, { title: short.player })]);
  await expect(rowOf(page, short.player)).toContainText('Sold, waiting');
  await expect(unsold(page)).toHaveText('Unsold cards 3');
  await page.context().setOffline(false);

  await addItem(page).click();
  await expect(page).toHaveURL(/\/sell$/);
  await expect(main(page).getByRole('link', { name: /^Take a picture/ })).toBeVisible();
});

test('a shop without a card reads 0, and somebody on the team sees the number too', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/inventory');
  await expect(main(page).getByText('Nothing here yet.')).toBeVisible();
  await expect(unsold(page)).toHaveText('Unsold cards 0');
  await expect(addItem(page)).toBeVisible();
  await check(page);

  const staff = await people.addStaff(seller);
  await people.addItem(seller);
  const theirs = await staff.open('/inventory');
  await expect(unsold(theirs)).toHaveText('Unsold cards 1');
  await expect(main(theirs).getByText(/cards published/)).toHaveCount(0);
});

test('on a phone the number and the button share a line, and each card has its button beside it', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: '214' });
  const { short, long } = await addCards(people, seller);
  const page = await seller.open('/inventory');
  for (const width of [390, 360]) {
    await look(page, width);
    const row = rowOf(page, short.player);
    const sell = row.getByRole('button', { name: `Sold at booth ${short.player}` });
    await expect(sell).toBeVisible();
    const [box, add] = [await boxOf(unsold(page)), await boxOf(addItem(page))];
    expect(add.x).toBeGreaterThanOrEqual(box.right);
    expect(add.y).toBeLessThan(box.bottom);
    // The first card begins in the upper half of the page, also with the bar at its top.
    const first = await boxOf(main(page).getByRole('listitem').first());
    expect(first.y).toBeLessThan(422 - 60);
    // The price stays below the name.
    const [name, price] = [
      await boxOf(row.getByText(short.player, { exact: true })),
      await boxOf(row.getByText('$420')),
    ];
    expect(price.y).toBeGreaterThan(name.y);
    expect(Math.abs(price.x - name.x)).toBeLessThan(2);
    const [button, line] = [await boxOf(sell), await boxOf(row)];
    expect(button.x).toBeGreaterThan(price.right);
    // Beside the card, and not below it.
    expect(Math.abs(button.y + button.height / 2 - (line.y + line.height / 2))).toBeLessThan(8);
    expect(await cutOff(page)).toEqual([]);
    await check(page);
    await takePicture(page, 'look-inventory');
  }
  // Also on the smallest phone the way to the next card costs no line of its own.
  await look(page, 320);
  expect((await boxOf(addItem(page))).y).toBeLessThan((await boxOf(unsold(page))).bottom);
  // With letters twice as large the button goes below the card, and nothing is cut off.
  for (const [width, percent] of [
    [320, 100],
    [320, 200],
    [390, 200],
  ] as const) {
    await look(page, width, percent);
    await expect(
      rowOf(page, long.player).getByRole('button', { name: /^Sold at booth/ }),
    ).toBeVisible();
    expect(await cutOff(page), `${width} px and ${percent}%`).toEqual([]);
    await check(page);
    await takePicture(page, `look-inventory-${percent}`);
  }
  await look(page, 320, 200);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: 'Select all 4' }).click();
  expect(await cutOff(page), 'while they choose').toEqual([]);
  await check(page);
  await takePicture(page, 'look-inventory-select-200');
});

for (const [width, least] of [
  [1100, 740],
  [1200, 840],
  [1440, 1_080],
] as const) {
  test(`at ${width} px the list is as wide as the page, and the prices end in one line`, async ({
    people,
  }) => {
    const seller = await people.addSeller({ table: '214' });
    const { short, long, asked, hidden } = await addCards(people, seller);
    const page = await seller.open('/inventory');
    await look(page, width);
    await expect(rowOf(page, short.player)).toBeVisible();
    const list = await boxOf(main(page).getByRole('list').first());
    expect(list.width).toBeGreaterThanOrEqual(least);
    expect(list.width).toBeLessThanOrEqual(1_200);

    /** Where the price of each card ends. */
    const ends = async () => {
      const prices = [];
      for (const [{ player }, text] of [
        [short, '$420'],
        [long, '$1,289,999.50'],
        [asked, 'Ask me'],
        [hidden, '$125,000.50'],
      ] as const) {
        const row = rowOf(page, player);
        const price = await boxOf(row.getByText(text, { exact: true }));
        const name = await boxOf(row.getByText(player, { exact: true }));
        const line = await boxOf(row);
        expect(price.x).toBeGreaterThan(name.right);
        expect(Math.abs(price.y + price.height / 2 - (line.y + line.height / 2))).toBeLessThan(8);
        prices.push(Math.round(price.right));
      }
      return [...new Set(prices)];
    };
    expect(await ends()).toHaveLength(1);
    const [end = 0] = await ends();
    const button = await boxOf(rowOf(page, short.player).getByRole('button'));
    expect(button.x - end).toBeGreaterThan(0);
    expect(button.x - end).toBeLessThan(40);
    expect(await cutOff(page)).toEqual([]);
    await check(page);
    await takePicture(page, 'look-inventory');

    // A card without a button keeps its price in the same line.
    await page.context().setOffline(true);
    await keepOn(page, [saleOf(seller, { itemId: hidden.id }, { title: hidden.player })]);
    await expect(rowOf(page, hidden.player)).toContainText('Sold, waiting');
    await expect(rowOf(page, hidden.player).getByRole('button')).toHaveCount(0);
    expect(await ends()).toEqual([end]);
    await page.context().setOffline(false);

    // While somebody chooses cards the whole line is there to tap.
    await expect(rowOf(page, hidden.player)).toBeHidden();
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    const line = await boxOf(rowOf(page, short.player));
    await page.mouse.click(line.right - 20, line.y + 20);
    await expect(rowOf(page, short.player).getByRole('checkbox')).toBeChecked();
    await expect(page.getByRole('button', { name: 'Publish 1', exact: true })).toBeEnabled();
    await check(page);
    await takePicture(page, 'look-inventory-select');
  });
}

test('on a computer with letters twice as large nothing of the list is cut off', async ({
  people,
}) => {
  const seller = await people.addSeller({ table: '214' });
  const { long } = await addCards(people, seller);
  const page = await seller.open('/inventory');
  await look(page, 1_200, 200);
  await expect(rowOf(page, long.player)).toBeVisible();
  expect(await cutOff(page)).toEqual([]);
  await check(page);
  await takePicture(page, 'look-inventory-200');
});

test('the two scans are round soft buttons without a frame, higher than a finger, and all ways keep their order', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/sell');
  const ways = main(page).getByRole('link');
  await expect(ways).toHaveText([
    /^Take a picture/,
    /^Scan a slab\s*Reads the certificate number of a graded card$/,
    /^Scan a sealed box\s*Reads the barcode on the box$/,
    /^Type it in/,
    /^Add a list/,
    /^Look up a slab/,
  ]);
  for (const [width, percent] of [
    [320, 100],
    [320, 200],
    [390, 200],
    [390, 100],
    [1200, 100],
    [1440, 100],
  ] as const) {
    await look(page, width, percent);
    for (const name of [/^Scan a slab/, /^Scan a sealed box/]) {
      const area = main(page).getByRole('link', { name });
      const { frame, colour } = await area.evaluate((one) => {
        const { borderTopColor, backgroundColor } = getComputedStyle(one);
        return { frame: borderTopColor, colour: backgroundColor };
      });
      expect([frame, colour]).toEqual(['rgba(0, 0, 0, 0)', 'rgb(234, 240, 254)']);
      const { height, width: wide } = await boxOf(area);
      expect(height).toBeGreaterThanOrEqual(68);
      // On a phone below each other and as wide as the page, on a computer beside each other.
      expect(wide).toBeGreaterThanOrEqual(width < 900 ? width - 2 * 16 : 270);
    }
    // Beside each other both begin at the same height, however long their words are.
    const [slab, box] = [
      await boxOf(ways.filter({ hasText: 'Scan a slab' }).locator('svg')),
      await boxOf(ways.filter({ hasText: 'Scan a sealed box' }).locator('svg')),
    ];
    if (width >= 900) expect(Math.abs(slab.y - box.y)).toBeLessThan(1);
    expect(await cutOff(page), `${width} px and ${percent}%`).toEqual([]);
    await check(page);
    await takePicture(page, `look-sell-${percent}`);
  }
  // A tap at its edge is a tap on it.
  await look(page, 390);
  const area = await boxOf(main(page).getByRole('link', { name: /^Scan a sealed box/ }));
  await page.mouse.click(area.x + 12, area.bottom - 12);
  await expect(page).toHaveURL(/\/sell\/scan\?what=box$/);
});

test('a box says in one line for each role what they may do', async ({ people }) => {
  const seller = await people.addSeller();
  await people.addStaff(seller);
  const page = await seller.open('/seller/team');
  const roles = main(page)
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Roles' }) });
  await expect(roles.getByRole('listitem')).toHaveText([
    'Owner: everything, including the plan, the team, costs and profit.',
    'Staff: add cards, set prices, answer offers and messages, and sell. They never see what a card cost, your profit or this page.',
  ]);
  for (const role of ['Owner:', 'Staff:']) {
    const weight = await roles
      .getByText(role, { exact: true })
      .evaluate((one) => Number(getComputedStyle(one).fontWeight));
    expect(weight).toBeGreaterThanOrEqual(600);
  }
  await expect(main(page).getByText(/^Your team can add cards/)).toHaveCount(0);
  for (const [width, percent] of [
    [320, 200],
    [390, 100],
    [1200, 100],
    [1440, 100],
  ] as const) {
    await look(page, width, percent);
    expect(await cutOff(page), `${width} px and ${percent}%`).toEqual([]);
    await check(page);
    await takePicture(page, `look-team-${percent}`);
  }
});
