import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import {
  addEverything,
  type Address,
  check,
  expect,
  type People,
  readCode,
  takePicture,
  test,
} from './person.ts';

// Every address of screens.ts, with something real on it: it fits on small and large screens and with large letters, a
// finger can hit all of it, and a screen reader can read it. The pictures are for a person to look at.

/** A dozen pages for each of these, each in four sizes. A slow machine needs some seconds for one of them. */
test.describe.configure({ mode: 'parallel', timeout: 240_000 });

const SIZES = [
  { width: 390, text: 100 },
  { width: 320, text: 100 },
  { width: 1_200, text: 100 },
  { width: 390, text: 200 },
];

/** Until nothing more comes, also no photo of those in view. */
async function isThere(page: Page, says: string | undefined): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  if (says !== undefined) await expect(page.locator('body')).toContainText(says);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.shapes')).toHaveCount(0);
  await page.waitForFunction(() =>
    [...document.images].every(
      (one) => one.complete || one.getBoundingClientRect().top > innerHeight,
    ),
  );
}

/** '/shows/{id}/manage' is the pictures shows-id-manage-390.png and shows-id-manage-1200.png. */
const nameOf = ({ path }: Address) => path.slice(1).replaceAll(/[{}]/g, '').replaceAll('/', '-');

async function look(page: Page, address: Address, folder: string): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address.url);
  await isThere(page, address.says);
  // It is the page that was asked for, and not another one that the app leads to.
  expect(new URL(page.url()).pathname).toBe(address.url);
  if (!address.says) await expect(page.getByText(/^This is not here/)).toHaveCount(0);
  for (const { width, text } of SIZES) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await check(page);
    if (width !== 320 && text === 100) await takePicture(page, `${folder}/${nameOf(address)}`);
  }
}

/** Somebody who has typed the code and has no name yet. */
async function signUp(page: Page, people: People): Promise<void> {
  const email = `m8-screens-${randomUUID()}@example.com`;
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the code' }).click();
  await page.getByLabel('Code', { exact: true }).fill(await readCode(email));
  await page.getByRole('button', { name: 'Go on' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Choose your name');
  await people.adopt(page);
}

for (const payments of ['off', 'on'] as const) {
  test.describe(`payments ${payments}`, () => {
    test.use({ payments });
    for (const phone of ['visitor', 'buyer', 'owner', 'admin'] as const) {
      test(`every page for ${phone}, payments ${payments}`, async ({
        people,
        page: visitor,
        world,
      }) => {
        const { addresses, people: known } = await addEverything(
          people,
          payments === 'on' ? world : undefined,
        );
        const page = phone === 'visitor' ? visitor : await known[phone].open('/health');
        // Whoever is new here looks at everything first, and signs up at the end.
        const mine = addresses.filter((one) => one.phone === phone);
        if (phone === 'visitor') mine.push(...addresses.filter((one) => one.phone === 'newcomer'));
        for (const address of mine) {
          if (address.phone === 'newcomer') await signUp(page, people);
          await test.step(address.path, () => look(page, address, `payments-${payments}`));
        }
      });
    }
  });
}
