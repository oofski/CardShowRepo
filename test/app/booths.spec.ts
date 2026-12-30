import type { Page } from '@playwright/test';

import { check, expect, type People, takePicture, test } from './person.ts';

// The booths of a show: a list on a phone, and beside each other on a computer, without a box around them. The number is
// large, because somebody looks for it among hundreds (D71).

interface Booth {
  id: string;
  tableNumber: string | null;
  isConfirmed: boolean;
  seller: { handle: string; displayName: string };
  itemCount: number;
}
/** What people really type: long names, long numbers, and no number yet. */
const NUMBERS = ['3', '7', '14', '214-216', 'A12, A13', '1264, 1265, 1266, 1267', 'Lobby', null];
const NAMES = [
  'Lot 3 Collectibles',
  'Bartholomew Featherstonehaugh Collectibles and Son',
  'W'.repeat(50),
];
/** Without digits, because the field looks at names too. */
const letters = (index: number) =>
  index.toString(26).replaceAll(/\d/g, (digit) => 'qrstuvwxyz'.charAt(Number(digit)));
const boothsOf = (count: number): Booth[] =>
  Array.from({ length: count }, (_, index) => ({
    id: crypto.randomUUID(),
    tableNumber: index < NUMBERS.length ? (NUMBERS[index] ?? null) : String(300 + index),
    isConfirmed: true,
    seller: {
      handle:
        index === 1 ? `bartholomew_featherstonehaugh_${'w'.repeat(5)}` : `seller_${letters(index)}`,
      displayName: NAMES[index % 5] ?? `Seller ${letters(index)}`,
    },
    itemCount: index === 0 ? 1 : 1_234,
  }));

/** The page of a show with as many booths as the test wants. */
async function openShow(people: People, page: Page, booths: readonly Booth[]): Promise<void> {
  const { showId } = await people.addSeller({ table: '14' });
  await page.context().route(`**/v1/shows/${showId}/booths`, (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { booths },
    }),
  );
  await page.goto(`/shows/${showId}`);
  await expect(boxes(page)).toHaveCount(booths.length);
}
const boxes = (page: Page) => page.locator('.booths > .rows > li');
const placesOf = (page: Page) =>
  boxes(page).evaluateAll((all) =>
    all.map((one) => {
      const { left, top, width, height } = one.getBoundingClientRect();
      const link = one.querySelector('a')?.getBoundingClientRect();
      const sizeOf = (part: string) =>
        Number.parseFloat(getComputedStyle(one.querySelector(part) ?? one).fontSize);
      return {
        left: Math.round(left),
        top: Math.round(top),
        height: Math.round(height),
        // Apart from its line all of its place opens the booth.
        isAllLink: link !== undefined && link.width > width - 14 && link.height > height - 3,
        isNumberLarge: sizeOf('b') > 1.4 * sizeOf('span span'),
        isWhole: [...one.querySelectorAll<HTMLElement>('*')].every(
          (part) => part.scrollWidth <= part.clientWidth + 1 || part.clientWidth === 0,
        ),
      };
    }),
  );
async function resize(page: Page, width: number, percent = 100): Promise<void> {
  await page.setViewportSize({ width, height: width < 900 ? 844 : 900 });
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}%`;
  }, percent);
}

for (const count of [1, 4, 300]) {
  test(`a show with ${count} of them has them beside each other on a computer and below each other on a phone`, async ({
    people,
    page,
  }) => {
    test.setTimeout(180_000);
    await openShow(people, page, boothsOf(count));
    for (const [width, columns, percent] of [
      [320, 1, 100],
      [320, 1, 200],
      [390, 1, 100],
      [899, 1, 100],
      [900, 2, 100],
      [900, 1, 200],
      [1_200, 3, 100],
      [1_440, 3, 100],
      [1_920, 3, 100],
    ] as const) {
      const at = `${width} px, ${percent}%`;
      await resize(page, width, percent);
      const places = await placesOf(page);
      expect(new Set(places.map(({ left }) => left)).size, at).toBe(Math.min(columns, count));
      for (const { isAllLink, isNumberLarge, isWhole } of places) {
        expect({ isAllLink, isNumberLarge, isWhole }, at).toEqual({
          isAllLink: true,
          isNumberLarge: true,
          isWhole: true,
        });
      }
      for (const [index, place] of places.entries()) {
        const before = places[index - 1];
        if (before === undefined) continue;
        // In the order in which a keyboard and a screen reader go through them.
        const isNext = place.top === before.top ? place.left > before.left : place.top > before.top;
        expect(isNext, `${at}, box ${index}`).toBe(true);
        if (place.top === before.top) expect(place.height, at).toBe(before.height);
      }
      if (percent === 100) await takePicture(page, `booths-${count}`);
      // A look at all rules takes long with hundreds of boxes, and they are all the same.
      if (count < 300 || width === 320 || width === 1_200) await check(page);
    }
  });
}

test('a show without one says so, on a phone and on a computer', async ({ people, page }) => {
  await page.goto(`/shows/${await people.addShow()}`);
  await expect(page.getByText('No seller has added a booth yet.')).toBeVisible();
  for (const width of [320, 1_200]) {
    await resize(page, width);
    await check(page);
  }
});

test('the field finds a booth among hundreds, with the word of the app or of the show', async ({
  people,
  page,
}) => {
  await openShow(people, page, boothsOf(300));
  await resize(page, 1_200);
  const field = page.getByRole('searchbox', { name: 'Find a booth or seller' });
  for (const typed of ['215', 'Booth 214', 'table 214', 'booth #216']) {
    await field.fill(typed);
    await expect(boxes(page)).toHaveCount(1);
    await expect(boxes(page).getByRole('link')).toHaveAccessibleName(/^Booths 214-216 /);
  }
  // It is as wide as every other one, and not as wide as the page.
  expect((await boxes(page).first().boundingBox())?.width).toBeLessThan(400);
  await field.fill('nobody');
  await expect(page.getByText('No booth fits.')).toBeVisible();

  // From the field the keyboard goes along the first row, and Enter opens the booth.
  await field.fill('');
  await field.focus();
  for (const name of [/^Booth 3 Lot 3/, /^Booth 7 /, /^Booth 14 /]) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name })).toBeFocused();
  }
  await takePicture(page, 'booths-focus');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/booths\/[\w-]+$/);
});
