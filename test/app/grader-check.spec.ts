import { randomInt } from 'node:crypto';

import type { FakeCert } from '@app/providers/testing';
import type { Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import {
  check,
  cutConnection,
  expect,
  letters,
  loseAnswer,
  type People,
  type Person,
  refuse,
  restoreConnection,
  takePicture,
  test,
  type World,
} from './person.ts';

// Whether PSA knows the number of an own slab. The grader in here is invented, and it is only there with payments on. The
// other half of the tests has none, as the app online.

const CHECK = 'POST /v1/items/{itemId}/cert-check';
const COMPARE = 'A real number can be on a fake slab. Compare the slab with its record.';

const button = (page: Page, grader = 'PSA') =>
  page.getByRole('button', { name: `Check with ${grader}` });
const link = (page: Page, grader = 'PSA') =>
  page.getByRole('link', { name: `Look it up at ${grader}`, exact: true });
const save = async (page: Page) => {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
};
/** What stands below the number: the link, the button and the answer. */
const wordsOf = (page: Page) =>
  link(page)
    .locator('xpath=ancestor::*[.//input][1]')
    .evaluate((all) => (all as HTMLElement).innerText);

async function askStandIn<T>(world: World, name: string, ...args: unknown[]): Promise<T> {
  const answer = await fetch(world.controlUrl, {
    method: 'POST',
    body: JSON.stringify({ name, args }),
  });
  return ((await answer.json()) as { result: T }).result;
}
const say = (world: World, certNumber: string, answer: FakeCert) =>
  askStandIn<void>(world, 'sayAsGrader', certNumber, answer);
/** How often PSA was asked about this number. */
const askedFor = async (world: World, certNumber: string) =>
  (await askStandIn<string[]>(world, 'askedOfGrader')).filter((one) => one === certNumber).length;

const found = (grade: string | null): FakeCert => ({
  status: 'found',
  record: { year: null, brand: null, cardNumber: null, player: null, variety: null, grade },
});
/** A PSA 10 that only its seller sees. */
async function addSlab(people: People, seller: Person, grade = '10') {
  const certNumber = String(randomInt(1e7, 1e8));
  const { id } = await people.addItem(seller, {
    visibility: 'private',
    slab: { grader: 'PSA', certNumber, grade },
  });
  return { certNumber, itemId: id, path: `/inventory/${id}` };
}

test.describe('with a grader', () => {
  test.use({ payments: 'on' });

  test('a seller reads whether number and grade fit', async ({ people, world }) => {
    const seller = await people.addSeller();
    const page = await seller.open('/sell');
    const cases: [string, FakeCert, string][] = [
      ['same', found('GEM MT 10'), 'PSA knows this number, with the same grade.'],
      ['other', found('MINT 9'), 'PSA has another grade for this number: 9.'],
      // We cannot tell whether it is the same one, so the seller compares.
      ['unread', found('N1 ALTERED'), 'PSA knows this number, with the grade N1 ALTERED.'],
      ['unknown', { status: 'not_found', record: null }, 'PSA does not know this number.'],
      ['withdrawn', { status: 'inactive', record: null }, 'PSA has withdrawn this number.'],
    ];
    for (const [name, answer, text] of cases) {
      const { certNumber, path } = await addSlab(people, seller);
      await say(world, certNumber, answer);
      await page.goto(path);
      await expect(link(page)).toBeVisible();
      // Beside the link, and nobody is asked before somebody taps.
      const [left, right] = [await link(page).boundingBox(), await button(page).boundingBox()];
      expect(Math.abs((left?.y ?? 0) - (right?.y ?? 99))).toBeLessThan(5);
      expect(await askedFor(world, certNumber)).toBe(0);
      await button(page).click();
      await expect(page.getByText(text, { exact: true })).toBeVisible();
      await expect(page.getByText(COMPARE, { exact: true })).toBeVisible();
      expect(await wordsOf(page)).not.toMatch(/authentic|verified|guaranteed|!/i);
      expect(await askedFor(world, certNumber)).toBe(1);
      // Each one costs, and it would say the same again.
      await expect(button(page)).toHaveCount(0);
      for (const width of [390, 1_440]) {
        await page.setViewportSize({ width, height: width > 1_000 ? 900 : 844 });
        await link(page).evaluate((one) => one.scrollIntoView({ block: 'center' }));
        await check(page);
        await takePicture(page, `grader-check-${name}`);
      }
      await page.setViewportSize({ width: 390, height: 844 });
    }
  });

  test('without an answer it says why, and never asks again by itself', async ({
    people,
    world,
  }) => {
    const seller = await people.addSeller();
    const { certNumber, path } = await addSlab(people, seller);
    await say(world, certNumber, 'down');
    const page = await seller.open(path);
    await expect(button(page)).toBeVisible();
    // Last as the phone that goes on, and before that a small one with large letters.
    for (const [width, height, text] of [
      [320, 640, 200],
      [1_440, 900, 100],
      [390, 844, 100],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`;
      }, text);
      await button(page).evaluate((one) => one.scrollIntoView({ block: 'center' }));
      await check(page);
      await takePicture(page, 'grader-check-button');
    }
    // Our own database is busy. Nobody has asked PSA then, so nothing here is about PSA.
    await refuse(page, CHECK, { status: 503 });
    await button(page).click();
    await expect(
      page.getByText('That does not work at the moment. Try again later.'),
    ).toBeVisible();
    await expect(page.getByText('PSA does not answer.')).toHaveCount(0);

    await button(page).click();
    await expect(page.getByText('PSA does not answer. Try again later.')).toBeVisible();
    await expect(page.getByText(COMPARE)).toBeVisible();
    expect(await wordsOf(page)).not.toMatch(/authentic|verified|guaranteed|!/i);
    await check(page);
    await takePicture(page, 'grader-check-down');

    // It arrives, and only its answer gets lost.
    await say(world, certNumber, found('GEM MT 10'));
    const { done } = await loseAnswer(page, CHECK);
    await button(page).click();
    await done;
    await expect(page.getByText(/^No connection\./)).toBeVisible();
    await page.waitForTimeout(4_000); // what is sent again would be on its way by now
    expect(await askedFor(world, certNumber)).toBe(2);

    await cutConnection(page);
    await expect(button(page)).toBeDisabled();
    await restoreConnection(page);

    await world.query('update app.grader_calls set count = count + 25');
    try {
      await button(page).click();
      await expect(
        page.getByText('All checks of today are used. Look it up on the page of PSA.'),
      ).toBeVisible();
      await expect(page.getByText(COMPARE)).toBeVisible();
      expect(await wordsOf(page)).not.toMatch(/authentic|verified|guaranteed|!/i);
      await check(page);
      await takePicture(page, 'grader-check-limit');
    } finally {
      await world.query('update app.grader_calls set count = count - 25');
    }
    expect(await askedFor(world, certNumber)).toBe(2);

    // Then they try it once more themselves.
    await button(page).click();
    await expect(page.getByText('PSA knows this number, with the same grade.')).toBeVisible();
    expect(await askedFor(world, certNumber)).toBe(3);
  });

  test('the answer is gone after loading the page again, and nothing of it stays on the phone', async ({
    people,
    world,
  }) => {
    const seller = await people.addSeller();
    const { certNumber, path } = await addSlab(people, seller);
    const grade = letters().toUpperCase();
    await say(world, certNumber, found(grade));
    const page = await seller.open(path);
    await button(page).click();
    const answer = page.getByText(`PSA knows this number, with the grade ${grade}.`);
    await expect(answer).toBeVisible();
    const kept = await page.evaluate(async () => {
      const read = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error('Not read'));
        });
      const all: unknown[] = [Object.entries(localStorage), Object.entries(sessionStorage)];
      for (const { name = '' } of await indexedDB.databases()) {
        const database = await read(indexedDB.open(name));
        for (const store of database.objectStoreNames) {
          all.push(await read(database.transaction(store).objectStore(store).getAll()));
        }
        database.close();
      }
      return JSON.stringify(all);
    });
    expect(kept).toContain(certNumber); // the copy of the inventory
    expect(kept).not.toContain(grade);

    await page.reload();
    await expect(button(page)).toBeVisible();
    await expect(answer).toHaveCount(0);
    await expect(page.getByText(COMPARE)).toHaveCount(0);
    expect(await askedFor(world, certNumber)).toBe(1);
  });

  test('it is there only for a saved number that nobody is changing', async ({ people, world }) => {
    const seller = await people.addSeller();
    const { certNumber, itemId, path } = await addSlab(people, seller);
    await say(world, certNumber, found('GEM MT 10'));
    const page = await seller.open(path);
    const number = page.getByLabel('Number of the slab');
    const grade = page.getByLabel('Grade', { exact: true });
    const answer = page.getByText('PSA knows this number, with the same grade.');
    await button(page).click();
    await expect(answer).toBeVisible();

    // What it says is about the number and the grade that are saved.
    await number.fill('52963074');
    await expect(link(page)).toBeVisible();
    await expect(button(page)).toHaveCount(0);
    await expect(answer).toHaveCount(0);
    await number.fill(certNumber);
    await expect(button(page)).toBeVisible();
    await grade.selectOption('9');
    await expect(button(page)).toHaveCount(0);
    await number.fill('52963074');
    await save(page);
    await expect(button(page)).toBeVisible();
    await button(page).click();
    await expect(page.getByText('PSA does not know this number.')).toBeVisible();

    // Somebody on the team is quicker. An answer about their number says nothing about the one on this page.
    const { version } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId } });
    await page.reload();
    await expect(button(page)).toBeVisible();
    await seller.ask('PATCH /v1/items/{itemId}', {
      path: { itemId },
      body: { version, slab: { grader: 'PSA', certNumber, grade: '10' } },
    });
    await button(page).click();
    await expect(number).toHaveValue(certNumber);
    await expect(button(page)).toBeVisible();
    await expect(page.getByText(COMPARE)).toHaveCount(0);

    // Another grader, and the page for a new card.
    await page.getByLabel('Is it graded?').selectOption('CGC');
    await grade.selectOption('9');
    await number.fill('4000000001');
    await save(page);
    await expect(link(page, 'CGC')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Check with/ })).toHaveCount(0);
    await page.goto('/sell/type');
    await page.getByRole('button', { name: 'It is not in the list' }).click();
    await page.getByLabel('Is it graded?').selectOption('PSA');
    await page.getByLabel('Number of the slab').fill(certNumber);
    await expect(link(page)).toBeVisible();
    await expect(button(page)).toHaveCount(0);
    expect(await askedFor(world, certNumber)).toBe(2);
  });

  test('an answer that was compared with another grade than the one on the page never shows', async ({
    people,
    world,
  }) => {
    const seller = await people.addSeller();
    const { certNumber, itemId, path } = await addSlab(people, seller);
    await say(world, certNumber, found('MINT 9'));
    const page = await seller.open(path);
    const grade = page.getByLabel('Grade', { exact: true });
    /** By a colleague, or by the same person on another phone. */
    const saveElsewhere = async (next: string) => {
      const { version } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId } });
      await seller.ask('PATCH /v1/items/{itemId}', {
        path: { itemId },
        body: { version, slab: { grader: 'PSA', certNumber, grade: next } },
      });
    };
    /** Taps, and gives the time to show what must not be there. */
    const tapInVain = async () => {
      const answered = page.waitForResponse(`**/v1/items/${itemId}/cert-check`);
      await button(page).click();
      await (await answered).finished();
      await page.waitForTimeout(500);
      await expect(page.getByText(COMPARE)).toHaveCount(0);
      await expect(page.getByText(/^PSA (?:knows|has)/)).toHaveCount(0);
    };

    // PSA has the 9 that is saved by now, and the page still has a 10.
    await expect(button(page)).toBeVisible();
    await saveElsewhere('9');
    await expect(grade).toHaveValue('10');
    await tapInVain();
    await expect(grade).toHaveValue('9');
    await button(page).click();
    await expect(page.getByText('PSA knows this number, with the same grade.')).toBeVisible();

    // The other way round.
    await page.reload();
    await expect(button(page)).toBeVisible();
    await saveElsewhere('10');
    await expect(grade).toHaveValue('9');
    await tapInVain();
    await expect(grade).toHaveValue('10');
    await button(page).click();
    await expect(page.getByText('PSA has another grade for this number: 9.')).toBeVisible();

    // The page has the older copy of this phone, and the card itself does not come through the Wi-Fi of a hall.
    const { promise: comes, resolve: letCome } = Promise.withResolvers<void>();
    await page.route(`**/v1/items/${itemId}`, async (route) => {
      await comes;
      return route.fallback();
    });
    await page.reload();
    await expect(button(page)).toBeVisible();
    await saveElsewhere('9');
    await tapInVain();
    await expect(grade).toHaveValue('10');
    letCome();
    await expect(grade).toHaveValue('9');
  });

  test('the answer gets the focus of the button, but not while somebody types somewhere else', async ({
    people,
    world,
  }) => {
    const seller = await people.addSeller();
    const { certNumber, itemId, path } = await addSlab(people, seller);
    await say(world, certNumber, found('GEM MT 10'));
    const page = await seller.open(path);
    const answer = page.getByText('PSA knows this number, with the same grade.');
    await button(page).focus();
    await page.keyboard.press('Enter');
    await expect(answer).toBeFocused(); // and not nowhere

    const { promise: comes, resolve: letCome } = Promise.withResolvers<void>();
    await page.route(`**/v1/items/${itemId}/cert-check`, async (route) => {
      await comes;
      return route.fallback();
    });
    await page.reload();
    await button(page).click();
    const serial = page.getByLabel('Serial number');
    await serial.pressSequentially('12/');
    letCome();
    await expect(answer).toBeVisible();
    await page.keyboard.type('99');
    await expect(serial).toHaveValue('12/99');
  });

  test('a card of a collection has none, because the API checks for shops only', async ({
    people,
  }) => {
    const collector = await people.addPerson();
    const { id } = await collector.ask('POST /v1/me/collection', {
      body: {
        card: { sport: 'golf', brand: 'Upper Deck', year: '2001', setName: 'Golf', player: 'Ty W' },
        slab: { grader: 'PSA', certNumber: String(randomInt(1e7, 1e8)), grade: '9' },
      },
    });
    const page = await collector.open(`/collection/${id}`);
    await expect(link(page)).toBeVisible();
    await expect(button(page)).toHaveCount(0);
  });
});

test('without a grader, as online, there is only the link', async ({ people }) => {
  const seller = await people.addSeller();
  const { path } = await addSlab(people, seller);
  const page = await seller.open(path);
  await expect(link(page)).toBeVisible();
  await expect(page.getByLabel('Grade', { exact: true })).toHaveValue('10');
  await expect(page.getByRole('button', { name: /^Check with/ })).toHaveCount(0);
  await check(page);
  await takePicture(page, 'grader-check-off');

  // An older app has kept the settings on this phone, and they say nothing about graders.
  await page.route('**/v1/settings', async (route) => {
    const answer = await route.fetch();
    const { graderChecks, ...settings } = (await answer.json()) as Answer<'GET /v1/settings'>;
    expect(graderChecks).toEqual([]);
    await route.fulfill({ response: answer, json: settings });
  });
  await page.reload();
  await expect(link(page)).toBeVisible();
  await expect(page.getByLabel('Grade', { exact: true })).toHaveValue('10');
});
